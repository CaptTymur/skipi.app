// «Upload CV» fills the seafarer profile from his own CV file (tasks/104, owner 14.12.2026).
//
// The native command sends the file to the recognition service and returns the JSON it read. What the screen
// does with that answer is checked here: only the fields the review forms have survive, as plain strings; an
// empty or foreign answer reads as nothing; the example profile never sends a file; a refusal is said in words
// and leaves the manual review open. The command's own parsing is covered by the Rust tests in cv_import.rs.
import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import vm from 'node:vm';

const root = join(dirname(fileURLToPath(import.meta.url)), '..');
const html = readFileSync(join(root, 'dist', 'index.html'), 'utf8');
const lib = readFileSync(join(root, 'src-tauri', 'src', 'lib.rs'), 'utf8');
const mod = readFileSync(join(root, 'src-tauri', 'src', 'commands', 'mod.rs'), 'utf8');
const rust = readFileSync(join(root, 'src-tauri', 'src', 'commands', 'cv_import.rs'), 'utf8');

let pass = 0; const failures = [];
const ok = (cond, name) => { if (cond) { pass++; console.log('  ok  ' + name); } else { failures.push(name); console.log('  FAIL ' + name); } };
const section = (name) => console.log('\n# ' + name);
const grab = (re, what) => { const m = re.exec(html); if (!m) throw new Error('not found in dist/index.html: ' + what); return m[0]; };

const src = [
  grab(/var CV_IMPORT_FIELDS=\{[\s\S]*?\n\};/, 'CV_IMPORT_FIELDS'),
  grab(/function cvImportSource\(answer\)\{[\s\S]*?\n\}\n/, 'cvImportSource'),
  grab(/function cvImportRefusalWord\(error\)\{[\s\S]*?\n\}\n/, 'cvImportRefusalWord'),
].join('\n');
const box = { mobileSetupText: (en) => en };
vm.runInNewContext(src, box);

section('the answer is cut down to the fields of the review forms');
{
  const read = box.cvImportSource({
    person: { first_name: ' Ivan ', surname: 'Petrenko', rank: 'Master', height_cm: 180, password: 'x', nested: { a: 1 }, email: '' },
    language: [{ language: 'English', level: 'C1', note: 'x' }, {}, 'junk'],
    education: [{ institution: 'Odesa Maritime Academy', start: '2001-09', end: '2006-06' }],
    sea: [{ company: 'Test Shipping', position: 'Master', sign_on: '2024-01-01', vessel_name: 'MV TEST', dwt: 52000, crew: ['a'] }, { unknown: 'only' }],
    shore: [{ company: 'Port Co', position: 'Port Captain', notes: 'n'.repeat(5000) }],
    docs: [{ title: 'Passport' }],
    extra: 'ignored',
  });
  ok(JSON.stringify(read.person) === JSON.stringify({ first_name: 'Ivan', surname: 'Petrenko', rank: 'Master', height_cm: '180' }), 'person: known keys only, trimmed, a number becomes a string, an empty value and a nested object are dropped');
  ok(read.language.length === 1 && read.language[0].language === 'English' && read.language[0].level === 'C1' && !('note' in read.language[0]), 'languages: one real row, no foreign key');
  ok(read.sea.length === 1 && read.sea[0].dwt === '52000' && read.sea[0].vessel_name === 'MV TEST' && !('crew' in read.sea[0]), 'sea service: the contract with its known fields; a row of unknown keys is not a contract');
  ok(read.education.length === 1 && read.education[0].institution === 'Odesa Maritime Academy', 'education row is kept');
  ok(read.shore.length === 1 && read.shore[0].notes.length === 2000, 'shore job is kept and a long text is cut to the form limit');
  ok(box.cvImportSource({ person: { phones: ['+44 1', '+44 2', { x: 1 }] } }).person.phones === '+44 1, +44 2', 'a list of phone numbers becomes one line (seen on the live service 14.12.2026)');
  ok(Array.isArray(read.docs) && read.docs.length === 0, 'documents never come from the CV - they come from scans');
  ok(read.read === 8, 'the count of what was read: 4 personal fields + 1 language + 1 education + 1 contract + 1 shore job');
}

section('nothing readable is nothing');
{
  for (const answer of [null, undefined, 'text', [], {}, { person: 'x', sea: {} }, { person: {}, sea: [{}] }]) {
    const read = box.cvImportSource(answer);
    ok(read.read === 0 && Object.keys(read.person).length === 0 && read.sea.length === 0, 'reads as nothing: ' + JSON.stringify(answer));
  }
  ok(box.cvImportSource({ sea: Array.from({ length: 200 }, (_, i) => ({ vessel_name: 'V' + i })) }).sea.length === 80, 'a runaway list is capped at 80 rows');
}

section('a refusal is said in words');
{
  const w = box.cvImportRefusalWord;
  ok(/PDF or a photo/.test(w('unsupported_file')), 'a DOCX or a text file: choose a PDF or a photo');
  ok(/too large/.test(w('file_too_large')), 'a file over the limit');
  ok(/switched off/.test(w('HTTP 503: recognition_paused')), 'reading is paused on the server');
  ok(/daily limit/.test(w('HTTP 429: daily limit reached')), 'the daily limit');
  ok(/by hand/.test(w('cv_not_read')) && /by hand/.test(w(new Error('network'))) && /by hand/.test(w(undefined)), 'anything else: fill the sections by hand');
}

section('wiring: the screen, the command, the example');
{
  ok(/case 'cv':importFromFile\(id\);break;/.test(html), 'choosing a CV file starts the reading');
  const fn = grab(/async function importFromFile\(id\)\{[\s\S]*?\n    \}\n/, 'importFromFile');
  ok(/if\(mode!=='vault'\)return startImport\(id,false\);/.test(fn), 'the example profile never sends a file: it goes straight to the manual review');
  ok(/invoke\('cv_import_recognize',\{fileName:original\.name,dataBase64:await docIntakeReadBase64\(original\)\}\)/.test(fn), 'the file goes to the command by name and content');
  ok(/catch\(error\)\{read=null;showToast\(cvImportRefusalWord\(error\),'warn'\);\}/.test(fn) && /startImport\(id,false,read\);/.test(fn), 'a refusal is said and the review still opens, empty');
  ok(/if\(!active\(\)\|\|was!==revision\|\|at!==here\(\)\)return;/.test(fn), 'an answer that arrives after the seafarer left the screen is dropped');
  ok(!/invoke\('(set_seafarer_personal|add_work_history|update_work_history)'/.test(fn), 'reading writes nothing by itself');
  ok(/pub mod cv_import;/.test(mod) && /cv_import::cv_import_recognize,/.test(lib), 'the command is declared and registered');
  ok(/"max_tokens": MAX_TOKENS/.test(rust) && /const MAX_TOKENS: u32 = 6000;/.test(rust), 'the command asks the service for a long answer');
  ok(!/fs::write|std::fs::|db::/.test(rust), 'the command stores nothing: no file and no vault write');
}

if (failures.length) { console.error('\nFAILURES (' + failures.length + '):\n  - ' + failures.join('\n  - ')); process.exit(1); }
console.log('\nALL GREEN: ' + pass + ' checks passed');

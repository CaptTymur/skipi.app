// My Vessel («Моё судно») harness.
//
// Owner, 27.11.2026 (case 265): «моряк может зачекиниться на судне. и судно становится общим
// пространством для тех кто на нем зачекинен»; «судно будет только одно по имо номеру»;
// «базовую функцию можно сделать — доска объявлений».
//
// The screen is the vendored module @skipi/vessel (its own tests live in skipi-vessel-module).
// This checks the home's side: the pin, the scripts, the tab and the tile, and that every
// request of the module goes through a native command — run with a fake `invoke`.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const DIST = path.join(ROOT, 'dist');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');

let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass += 1; console.log('  ✓ ' + msg); } else { fail += 1; console.error('  ✗ ' + msg); } }
const tick = () => new Promise((r) => setTimeout(r, 0));

// ---- the vendored module is the pinned one --------------------------------
const pinLines = read('dist', 'VESSEL_VERSION').trim().split('\n');
const pin = Object.fromEntries(pinLines.slice(1).map((l) => l.split(': ')));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST, f))).digest('hex');
const moduleJs = read('dist', 'skipi-vessel.js');
const moduleCss = read('dist', 'skipi-vessel.css');
ok(sha('skipi-vessel.js') === pin.sha256, 'dist/skipi-vessel.js matches the VESSEL_VERSION pin');
ok(sha('skipi-vessel.css') === pin['css-sha256'], 'dist/skipi-vessel.css matches the VESSEL_VERSION pin');
ok(moduleJs.includes("var VERSION = '" + pinLines[0] + "'"), 'and the pinned version is the one the module reports (' + pinLines[0] + ')');
ok(!/token|Authorization|fetch\(|XMLHttpRequest|invoke\(/.test(moduleJs), 'the module holds no account token, makes no network calls and knows nothing of Tauri');
// 0.2.1 (owner 14.12.2026, tasks/105): the pill next to the vessel's name says «I am active crew member», not «Checked in»
ok(!moduleJs.includes("t('I am active crew member'") && !moduleJs.includes("t('Checked in'"), '0.2.8 / case 1014: the pill of 0.2.1 is gone with the rest of the explaining text');
// 0.2.2 (owner 16.12.2026, case 743): the upload line says plainly that others do not see the uploader and Skipi knows
ok(moduleJs.includes('Другие не видят, кто загрузил') && moduleJs.includes('Skipi знает') && !moduleJs.includes('не увидит никто'), '0.2.2: the upload line says «others do not see who uploaded, Skipi knows»');
// 0.2.3 (owner 15–16.12.2026, case 733-33): one tab rail for every module of Skipi; the reference is the rail of the
// Professional profile, so the profile's .sp-tabs/.sp-tab and the modules' .sk-rail/.sk-rail-tab are one set of styles.
const pageHtml = read('dist', 'index.html');
ok(moduleJs.includes('class="svm-tabs sk-rail" role="tablist"') && moduleJs.includes('class="svm-tab sk-rail-tab\'') && moduleJs.includes("aria-selected=\"' + (state.tab === id)"), '0.2.3: the tabs of My Vessel are marked as the one tab rail of Skipi');
// 0.2.4 (owner 17.12.2026, cases 862 and 863): a turning mark while a file goes up; the handshake is the one way into a file's rating
ok(moduleJs.includes('class="svm-spin" data-qa="vessel-upload-spin" role="status"') && /@keyframes svm-spin/.test(moduleCss) && /\.svm-spin\{[^}]*animation:svm-spin/.test(moduleCss),
  '0.2.4 / case 862: while a file goes up, a turning mark stands next to «Uploading»');
ok(!moduleJs.includes('vessel-file-rate') && moduleJs.includes("' type=\"button\" onclick=\"SkipiVessel.rate(' + Number(f.id) + ')\"") && /button\.svm-trust\{[^}]*min-height:36px/.test(moduleCss),
  '0.2.4 / case 863: the «Rate» link is gone; the handshake with the trust of the file is a button that opens its rating');
// 0.2.5 (owner 20.12.2026, for 0.4.228): Files opens a second rail right under the first — Drawings · Manuals · Documents —
// on the same rail of Skipi; an upload goes into the chosen section, there is no free «Section» field any more
ok(['0.2.5', '0.2.6', '0.2.7', '0.2.8', '0.2.9'].includes(pinLines[0]) && moduleJs.includes('class="svm-tabs svm-subtabs sk-rail" role="tablist" data-qa="vessel-file-tabs"') && moduleJs.includes("var FILE_SECTION = { drawings: 'Drawings', manuals: 'Manuals', documents: 'Documents' };")
  && moduleJs.includes("section: FILE_SECTION[state.fileTab]") && !moduleJs.includes('vessel-stage-section') && /\.svm-subtabs\{margin-top:-14px;\}/.test(moduleCss),
  '0.2.5: Files opens the second rail Drawings · Manuals · Documents; an upload goes into the chosen one');
// 0.2.6 (owner 21.12.2026, cases 928 and 929): each picked file shows where it is — waiting, going up with the seconds,
// saved, or not uploaded and why with «Try again»; Skipi reads no photo or scan, so nothing promises minutes of reading
ok(['0.2.6', '0.2.7', '0.2.8', '0.2.9'].includes(pinLines[0]) && moduleJs.includes('data-qa="vessel-stage-state-\' + i + \'" role="status"') && moduleJs.includes('data-qa="vessel-stage-retry-\' + i + \'"')
  && moduleJs.includes('<details class="svm-more" data-qa="vessel-rights-more">') && !moduleJs.includes('read for the assistant') && moduleJs.includes("f.text_state === 'picture'"),
  '0.2.6 / cases 928, 929: the state of each file, «Try again» for a failed one, the consent folds, no promise of reading');
// 0.2.8 (owner 28.12.2026, case 1014): the vessel opens on a scene the home draws — the sea of the home's deck scene and the
// vessel's own drawing from the Vessel DB in the home's ink («чёрный силуэт … волны как на главном экране») — and on four
// tiles with counters; the crew stands in the Crew tile as figures, one per person checked in
ok(['0.2.8', '0.2.9'].includes(pinLines[0]) && moduleJs.includes("typeof deps.scene === 'function'") && moduleJs.includes('data-qa="vessel-tiles"') && moduleJs.includes('data-qa="vessel-crew-figures"')
  && /scene: vesselSceneHtml, api: \{/.test(pageHtml), '0.2.8 / case 1014: the module asks the home for the scene, shows the tiles and the crew figures; the home gives the scene');
{
  const at = pageHtml.indexOf('function vesselSceneShip('), end = pageHtml.indexOf('function vesselSpaceMount(){');
  const src = pageHtml.slice(pageHtml.indexOf('var vesselUi='), end).replace(/if\(typeof document!=='undefined'[^\n]*\n/, '');
  const drawn = { loa: 120, big: [[0, -10, 120, 10], [10, -30, 14, 20]] };
  const env = new Function('HOME_HULL', 'homeSea', 'homeSwell', 'vdbxDrawing', 'vdbxProfile', 'vdbxPath', 'setTimeout', 'document',
    src + '; return { html: vesselSceneHtml, ship: vesselSceneShip };');
  const sea = (b, a, o, t) => 'M0,' + b + 'A' + a.toFixed(1) + 'T' + t;
  const make = (has) => env({ own: { L: 170, d: 'M0,0H170' } }, sea, () => 0, (imo) => (has && imo === '9074729' ? {} : null), () => drawn, () => 'M0,0', () => 0, { getElementById: () => null });
  const own = make(true).html({ imo: '9074729', name: 'DIAMOND A', crew: 2, me: 0 }), neutral = make(false).html({ imo: '1234567' });
  ok(at > 0 && /data-ship="own"/.test(own) && (own.match(/fill="#0B2530"/g) || []).length === 2 && /<rect x="0" y="-10" width="120" height="10" fill="#0B2530">/.test(own),
    'case 1014: the vessel of the scene is its own drawing from the Vessel DB, in the ink of the home');
  ok(/data-far="1"[^>]*fill="#8FB3C0"/.test(own) && /data-mid="1"[^>]*fill="#3F7C93"/.test(own) && /data-front="1"[^>]*fill="#004564"/.test(own) && own.indexOf('data-ship-g') > own.indexOf('data-mid') && own.indexOf('data-ship-g') < own.indexOf('data-front'),
    'case 1014: the three swells of the home, and the vessel stands between the middle one and the front one');
  ok(/data-ship="neutral"/.test(neutral) && /<path d="M0,0H170" fill="#0B2530">/.test(neutral) && !/circle/.test(own), 'case 1014: a vessel without a drawing gets the neutral hull; no figures on the scene — the crew is in its tile');
}
// 0.2.7 (owner 22-23.12.2026, case 970): the button that leaves the vessel reads «I signed off», and the home is told which
// vessel was left - it opens the review of the contract on that vessel
ok(['0.2.7', '0.2.8', '0.2.9'].includes(pinLines[0]) && moduleJs.includes("esc(t('I signed off', 'Я списался'))") && moduleJs.includes('data-qa="vessel-leave"') && !moduleJs.includes('Сойти с судна')
  && moduleJs.includes("typeof deps.afterLeave === 'function'") && /afterLeave: function\(v\)\{ if\(v&&v\.imo\)contractReviewFromImo\(v\.imo\); \}/.test(pageHtml),
  '0.2.7 / case 970: «I signed off» - and the home opens the review of the contract on the vessel that was left');
ok(/\.sp-tabs,\.sk-rail \{[^}]*overflow-x:auto[^}]*scrollbar-width:none/.test(pageHtml) && /\.sp-tab,\.sk-rail-tab \{[^}]*min-height:46px;padding:8px 12px;color:var\(--text2\);[^}]*font-size:14px;line-height:20px;font-weight:400/.test(pageHtml) && /\.sp-tab\[aria-selected=true\],\.sk-rail-tab\[aria-selected=true\] \{border-bottom-color:var\(--accent\);color:var\(--accent\)\}/.test(pageHtml), '733-33: the rail of the Professional profile and the rail of the modules are one set of styles in the page');
const vesselCss = read('dist', 'skipi-vessel.css');
ok(/\.svm-tab\{[^}]*font-size:14px;line-height:20px;font-weight:400;min-height:46px;padding:8px 12px;/.test(vesselCss) && !/\.svm-tab\{[^}]*font-weight:600/.test(vesselCss), '733-33: the module\'s own styles repeat the same look — regular weight, 46 px, 8 × 12 px');

// ---- the home loads and shows it ------------------------------------------
const html = read('dist', 'index.html');
ok(html.includes('<script src="skipi-vessel.js"></script>') && html.includes('href="skipi-vessel.css"'), 'index.html loads the module and its styles');
ok(html.includes("else if(v==='myvessel')showVesselSpace();"), 'desktop: the My Vessel tab opens the module');
ok(html.includes("if(mobileView==='myvessel')return renderMobileVesselSpace();"), 'phone: the My Vessel tile opens the module');
ok(!/showView\('myvessel'[^)]*\)[^;]*showMyVessel|v==='myvessel'\)showMyVessel|mobileView==='myvessel'\)return renderMobileMyVessel/.test(html),
  'neither of them opens the earlier «code from the ship\'s computer» screen any more');

// ---- every request of the module is a native command ----------------------
const lib = read('src-tauri', 'src', 'lib.rs');
const COMMANDS = ['vessel_space_me', 'vessel_space_lookup', 'vessel_space_checkin', 'vessel_space_leave',
  'vessel_notices_list', 'vessel_notice_post', 'vessel_notice_delete', 'vessel_notice_report'];
// 0.2.0 (tasks/105): cases, handover notes and files of the vessel
const COMMANDS_2 = ['vessel_cases_list', 'vessel_case_get', 'vessel_case_open', 'vessel_case_add', 'vessel_case_status',
  'vessel_case_delete', 'vessel_case_report', 'vessel_files_list', 'vessel_file_upload', 'vessel_file_publish',
  'vessel_file_remove', 'vessel_file_rate', 'vessel_file_report'];
const READS_2 = ['vessel_file_content', 'vessel_file_text'];
// 0.2.9 (agents-cases issue 24): «Not on board» — a mark about another crew member of the same vessel
const COMMANDS_3 = ['vessel_crew_absent'];
ok(COMMANDS.concat(COMMANDS_2, READS_2, COMMANDS_3, ['vessel_file_open']).every((c) => lib.includes('vessel_space::' + c + ',')), 'every vessel command is registered natively');

const start = html.indexOf('function vesselSpaceDeps(){');
const end = html.indexOf('function showMyVessel(){');
ok(start > 0 && end > start, 'the wiring block was located in dist/index.html');
const calls = [];
const el = { innerHTML: '', isConnected: true };
const sandbox = {
  console, Promise, Date, setTimeout,
  getUiLang: () => 'ru',
  showToast: () => {},
  show: () => {},
  mobileMainHtml: () => {},
  invoke: (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(cmd === 'vessel_space_me' ? { vessel: null } : {}); },
  document: { getElementById: (id) => (id === 'vessel-space-root' || id === 'scr-content' ? el : null) },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(moduleJs, sandbox);
vm.runInContext(html.slice(start, end), sandbox);

sandbox.showVesselSpace();
await tick();
ok(calls.length === 1 && calls[0][0] === 'vessel_space_me', 'opening the screen asks the server where the account is checked in');
ok(el.innerHTML.includes('data-qa="vessel-checkin"') && el.innerHTML.includes('Номер ИМО судна'), 'an account that is not checked in sees the check-in form, in the language of the interface');
ok(!/Scan QR|Сканировать QR|Enter code|Ввести код/.test(el.innerHTML), 'and no «Scan QR / Enter code» — the owner asked for that card to go');

const api = sandbox.vesselSpaceDeps().api;
await api.lookup('9074729'); await api.checkIn('9074729', 'TRADER'); await api.leave(); await api.notices(50);
await api.post('hello'); await api.remove(7); await api.report(8);
const sent = calls.slice(1);
ok(JSON.stringify(sent.map((c) => c[0])) === JSON.stringify(COMMANDS.slice(1)), 'each method of the module\'s contract maps to its own command');
ok(JSON.stringify(sent.map((c) => c[1])) === JSON.stringify([{ imo: '9074729' }, { imo: '9074729', name: 'TRADER' }, undefined, { offset: 50 },
  { text: 'hello' }, { noticeId: 7 }, { noticeId: 8, reason: '' }]), 'with the arguments the commands expect');
const rs = read('src-tauri', 'src', 'commands', 'vessel_space.rs');
const ALL = COMMANDS.concat(COMMANDS_2, READS_2, COMMANDS_3, ['vessel_file_open']);
{
  const before = calls.length;
  await api.absent('0123456789abcdef');
  ok(calls.length === before + 1 && calls[before][0] === 'vessel_crew_absent' && JSON.stringify(calls[before][1]) === '{"member":"0123456789abcdef"}',
    '0.2.9 / issue 24: «Not on board» goes through its own command with the key of the crew member');
  ok(/pub async fn vessel_crew_absent\([\s\S]{0,200}?valid_crew_key\(&member\)[\s\S]{0,300}?format!\("\/api\/app\/vessel\/crew\/\{\}\/absent", member\)/.test(rs)
    && /fn valid_crew_key\(key: &str\) -> bool \{\s*key\.len\(\) == 16 && key\.bytes\(\)\.all\(\|b\| b\.is_ascii_digit\(\) \|\| \(b'a'\.\.=b'f'\)\.contains\(&b\)\)/.test(rs),
    'issue 24: only a key of 16 hex digits reaches the address of the server');
  ok(moduleJs.includes("data-qa=\"vessel-absent-' + id + '\"") && moduleJs.includes("call('absent', [id]") && pinLines[0] === '0.2.9',
    'issue 24: the shipped module is 0.2.9 with the «Not on board» control');
}
ok(ALL.every((c) => rs.includes('pub async fn ' + c + '(')) && (rs.match(/token_or_err\(&state\)\?/g) || []).length === ALL.length,
  'and every command refuses without the signed-in account before it talks to the server');

// ---- 0.2.0: cases and files go through their own commands ------------------
calls.length = 0;
await api.cases(); await api.caseGet(4); await api.caseOpen('handover', '', 'note'); await api.caseAdd(4, 'upd');
await api.caseStatus(4, 'closed'); await api.caseDelete(4); await api.caseReport(5);
await api.files(); await api.fileUpload({ name: 'a.pdf', dataBase64: 'JVBE', rights: true }); await api.filePublish(9);
await api.fileRemove(9); await api.fileRate(9, -3, 'wrong row'); await api.fileReport(10);
ok(JSON.stringify(calls.map((c) => c[0])) === JSON.stringify(COMMANDS_2), '0.2.0: each new method of the module maps to its own command');
ok(JSON.stringify(calls.map((c) => c[1])) === JSON.stringify([undefined, { caseId: 4 }, { kind: 'handover', title: '', text: 'note' },
  { caseId: 4, text: 'upd' }, { caseId: 4, status: 'closed' }, { caseId: 4 }, { caseId: 5, reason: '' }, undefined,
  { body: { name: 'a.pdf', dataBase64: 'JVBE', rights: true } }, { fileId: 9 }, { fileId: 9 }, { fileId: 9, score: -3, comment: 'wrong row' },
  { fileId: 10, reason: '' }]), '0.2.0: with the arguments the commands expect');
ok(/fn send_long\(/.test(rs) && /run_long\("\/api\/app\/vessel\/files"\.to_string\(\), Some\(out\), token\)/.test(rs) && /Duration::from_secs\(200\)/.test(rs),
  '0.2.0: an upload waits long enough for the server to read a PDF (the usual requests keep their 15 s)');
ok(/if data\.len\(\) > MAX_FILE_BASE64 \{/.test(rs) && /\(-3\.\.=3\)\.contains\(&score\)/.test(rs), '0.2.0: a file over 11 MB and a rating outside −3…+3 stop before the network');
// opening a file: Skipi web — the browser; a computer — the system's program; a phone — the app shows it
for (const [platform, mobile, expected] of [['web', false, ['vessel_file_open']], ['linux', false, ['vessel_file_open']]]) {
  calls.length = 0;
  sandbox.hostPlatform = platform; sandbox.isNativeMobile = () => mobile;
  sandbox.invoke = (cmd, args) => { calls.push([cmd, args]); return Promise.resolve(cmd === 'vessel_file_content' ? { name: 'FO.xlsx', mime: 'x', data_base64: 'UEsD' } : {}); };
  await sandbox.vesselSpaceDeps().api.fileOpen(9);
  ok(JSON.stringify(calls.map((c) => c[0])) === JSON.stringify(expected), '0.2.0: a file opens on ' + platform + ' through ' + expected.join(' + '));
}
ok(/async function vesselFileOpen\(id\)\{\s*if\(isNativeMobile\(\)\)return vesselFileView\(id,1\);/.test(html) && /function vesselFileView\(id,part\)\{/.test(html) && /\/\^\(jpg\|jpeg\|png\|webp\)\$\/i\.test\(String\(head\.ext/.test(html) && /<pre class="vfv-text">/.test(html),
  '0.2.0: on a phone a photo is shown as it is and a document by the text Skipi read from it');

// a home whose module file did not load does not throw on the tab
const bare = { console, getUiLang: () => 'en', showToast() {}, show() {}, mobileMainHtml() {}, invoke() {}, document: sandbox.document };
bare.window = bare;
vm.createContext(bare);
vm.runInContext(html.slice(start, end), bare);
let threw = false; try { bare.showVesselSpace(); bare.renderMobileVesselSpace(); } catch (e) { threw = true; }
ok(!threw, 'the tab does not throw when the module script is missing');

console.log('\nmy_vessel_harness: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

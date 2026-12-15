// Chartering set of a ship in Vessel DB — tasks/039 (cases 329, 337).
//
// Owner, 29.11.2026: «fleet мы заимствовали от шипнекст, а vessel DB это наш модуль по судам... нам модуль
// fleet из шипнекста не нужен у нас есть свой. нужно только забрать полезную специфику структуры» and
// «хорошо, тогда одна база». A chartering account has one place about ships — Vessel DB: the card of the
// shared base (key: IMO number) and under it the account's own chartering set, kept in the records the
// module reads (`items/ships`). No «Fleet» tile.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass += 1; console.log('  ✓ ' + msg); } else { fail += 1; console.error('  ✗ ' + msg); } }
const tick = () => new Promise((r) => setTimeout(r, 0));
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);
// the source of one top-level function, by name (quoted strings and line comments are skipped while counting braces)
function fnSource(src, name) {
  const m = new RegExp('(^|\\n)((?:async )?function ' + name + '\\()').exec(src);
  if (!m) throw new Error('function ' + name + ' not found');
  const from = m.index + m[1].length;
  let depth = 0;
  for (let j = src.indexOf('{', from); j < src.length; j += 1) {
    const c = src[j];
    if (c === '"' || c === "'" || c === '`') { j += 1; while (j < src.length && src[j] !== c) { if (src[j] === '\\') j += 1; j += 1; } continue; }
    if (c === '/' && src[j + 1] === '/') { j = src.indexOf('\n', j); if (j < 0) break; continue; }
    if (c === '{') depth += 1;
    else if (c === '}') { depth -= 1; if (depth === 0) return src.slice(from, j + 1); }
  }
  throw new Error('function ' + name + ' has no end');
}

const html = read('dist', 'index.html');
const vdb = read('dist', 'vessel-db.js');
const moduleJs = read('dist', 'skipi-chartering.js');
const start = html.indexOf('// [chartering-vessel-set:begin]');
const end = html.indexOf('// [chartering-vessel-set:end]');
ok(start > 0 && end > start, 'the block was located in dist/index.html');

// ---- a fake page ------------------------------------------------------------
const els = {};
const el = (id) => (els[id] = els[id] || { id, innerHTML: '', value: '', checked: false, scrollIntoView() {} });
const calls = [], toasts = [];
let store = [{ id: 3, name: 'OLD TRADER', dwt: '5000', secret_field: 'kept' }];
let mobile = false, nextId = 10, refuse = '';
const sandbox = {
  console, Promise, Object, String, setTimeout,
  currentAccountType: 'broker',
  getUiLang: () => 'ru',
  showToast: (t, kind) => toasts.push([t, kind || '']),
  shouldUseMobileShell: () => mobile,
  esc: (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  escAttr: (v) => String(v || '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';'),
  normalizeImo: (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 7 ? d : ''; },
  show: () => {}, updateTabs: () => {}, mobileMainHtml: (h) => { el('mobile-main').innerHTML = h; },
  lookupVesselByImo: () => calls.push(['lookup', el('vdb-imo-input').value]),
  mobileLookupVesselByImo: () => calls.push(['mobile-lookup', el('mobile-vdb-imo').value]),
  document: { getElementById: (id) => (id in els || /^(vdb-|mobile-vdb-|ch-|scr-content)/.test(id) ? el(id) : null) },
  invoke: (cmd, args) => {
    calls.push([cmd, JSON.parse(JSON.stringify(args))]);
    if (refuse) return Promise.reject(refuse);
    if (cmd === 'chartering_items') return Promise.resolve({ items: store.slice() });
    if (cmd === 'chartering_item_save') { // the server keeps the fields a save does not name
      const b = args.body; let item = store.find((x) => x.id === b.id);
      if (!item) { item = { id: nextId++ }; store.push(item); }
      Object.assign(item, b);
      return Promise.resolve({ item, items: store.slice() });
    }
    if (cmd === 'chartering_item_remove') { store = store.filter((x) => x.id !== args.itemId); return Promise.resolve({ items: store.slice() }); }
    return Promise.reject('unknown ' + cmd);
  },
};
vm.createContext(sandbox);
vm.runInContext(html.slice(start, end), sandbox);
const run = (code) => vm.runInContext(code, sandbox);

// ---- the structure taken from the module's ship record -----------------------
{
  const keys = new Set();
  const lines = moduleJs.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const first = /^\s*ships: \{ en: 'Fleet'/.test(lines[i]), push = /^\s*KINDS\.ships\.fields\.push\(/.test(lines[i]);
    if (!first && !push) continue;
    let text = lines[i];
    while (!(first ? /cols:/.test(text) : /\);\s*$/.test(lines[i])) && i + 1 < lines.length) { i += 1; text += '\n' + lines[i]; }
    for (const m of (first ? text.split('cols:')[0] : text).matchAll(/\['([a-z_]+)',\s*'[^']*',\s*'[^']*',\s*\{/g)) keys.add(m[1]);
  }
  // the module gives every directory a «tags» field in one line for all kinds
  if (/KINDS\[k\]\.fields\.push\(\['tags',/.test(moduleJs)) keys.add('tags');
  const mine = run('CH_SHIP_GROUPS.reduce(function(a,g){ return a.concat(g.fields.map(function(f){ return f[0]; })); },[])');
  ok(keys.size >= 50 && keys.has('name') && keys.has('speed_cons') && keys.has('sanctioned'), 'the ship record of the pinned module was read (' + keys.size + ' fields)');
  const missing = [...keys].filter((k) => !mine.includes(k));
  ok(missing.length === 0, 'the chartering set in Vessel DB has every field of the module\'s ship record' + (missing.length ? ' — missing: ' + missing.join(', ') : ''));
  ok(new Set(mine).size === mine.length && mine.every((k) => keys.has(k)), 'and no field of its own or twice: the module reads the same record');
  const fit = moduleJs.match(/var FIT = (\[\[[\s\S]*?\]\]);/);
  const theirs = fit ? [...fit[1].matchAll(/\['([a-z0-9_]+)',/g)].map((m) => m[1]) : [];
  ok(theirs.length > 0 && same(theirs, run('CH_SHIP_FIT.map(function(c){ return c[0]; })')), 'the «fitted with» codes are the module\'s codes');
}

// ---- no «Fleet» tile; Vessel DB hands a chartering account over ---------------
ok(/x\.id!=='settings'&&x\.id!=='ships'/.test(html), 'the home rail and the phone home screen get no «Fleet» tile');
ok(/async function showVesselDatabase\(\)\{\n\s*if\(typeof charteringVesselRole==='function'&&charteringVesselRole\(\)\)return charteringShowVesselDb\(\);/.test(vdb)
  && /async function renderMobileVessels\(\)\{\n\s*if\(typeof charteringVesselRole==='function'&&charteringVesselRole\(\)\)return charteringShowVesselDb\(\);/.test(vdb),
  'Vessel DB opens the chartering screen for a chartering account, on a computer and on a phone');
ok(/if\(chartering\)h\+=charteringVesselBlock\(data\.imo,data\);/.test(vdb), 'the card of a ship carries the chartering block');

// ---- other profiles see nothing of it ----------------------------------------
sandbox.currentAccountType = '';
ok(run("charteringVesselBlock('9855552',{name_current:'X'})") === '' && run('charteringVesselRole()') === false, 'a seafarer gets no chartering block');
sandbox.currentAccountType = 'crewing';
ok(run("charteringVesselBlock('9855552',null)") === '', 'neither does a crewing account');
sandbox.currentAccountType = 'broker';

// ---- the screen: search, «My ships» ------------------------------------------
run('charteringShowVesselDb()'); await tick();
ok(el('scr-content').innerHTML.includes('id="vdb-imo-input"') && el('scr-content').innerHTML.includes('id="ch-my-ships"'), 'the screen has the IMO search and the «My ships» list');
ok(same(calls.map((c) => c[0]), ['chartering_items']) && calls[0][1].kind === 'ships', 'it reads the account\'s ship records — and asks for no seafarer reviews');
ok(el('ch-my-ships').innerHTML.includes('OLD TRADER') && el('ch-my-ships').innerHTML.includes('без номера ИМО'), 'a record kept by the former «Fleet» is in the list, marked as having no IMO number');

// ---- a ship of the shared base: add it with the card's data ------------------
const card = { imo: '9855552', name_current: 'NORD STAR', vessel_type: 'bulk_carrier', built_year: 2012, flag_current: 'Malta', dwt: 34000, gross_tonnage: 22000, class_society: 'DNV' };
ok(run('charteringVesselBlock').call(null, '9855552', card).includes('id="ch-ship-set"'), 'under the card stands the chartering block');
await tick(); await tick();
ok(el('ch-ship-set').innerHTML.includes('data-qa="ch-ship-add"') && el('ch-ship-set').innerHTML.includes('только ваш аккаунт'), 'a ship not yet kept offers «Add to my ships» and says who sees the data');
run('chShipEdit()');
const form = el('ch-ship-set').innerHTML;
ok(form.includes('id="chs-f-name" type="text" value="NORD STAR"') && form.includes('id="chs-f-imo" type="text" inputmode="numeric" maxlength="7" value="9855552"')
  && form.includes('value="34000"') && form.includes('value="bulk carrier"') && form.includes('id="chs-f-speed_cons"') && form.includes('id="chs-c-open_hatch"'),
  'the form opens filled from the shared card, with the chartering fields to add');
const fill = (values, checks) => {
  for (const k of run('CH_SHIP_GROUPS.reduce(function(a,g){ return a.concat(g.fields.map(function(f){ return f[0]; })); },[])')) el('chs-f-' + k).value = '';
  for (const c of run('CH_SHIP_FIT.map(function(c){ return c[0]; })')) el('chs-c-' + c).checked = (checks || []).includes(c);
  Object.entries(values).forEach(([k, v]) => { el('chs-f-' + k).value = v; });
};
fill({ name: 'NORD STAR', imo: '985555' });
calls.length = 0; toasts.length = 0; run('chShipSave()'); await tick();
ok(calls.length === 0 && toasts.length === 1 && toasts[0][1] === 'warn', 'a wrong IMO number is refused before anything is sent');
fill({ name: 'NORD STAR', imo: '9855552', dwt: '34000', holds: '5 / 5', draft: '9.8', speed_cons: 'laden: 13 kn, 24 t' }, ['open_hatch', 'grab']);
run('chShipSave()'); await tick();
const saved = calls.find((c) => c[0] === 'chartering_item_save');
ok(saved && saved[1].kind === 'ships' && saved[1].body.id === undefined && saved[1].body.imo === '9855552' && saved[1].body.holds === '5 / 5' && saved[1].body.fit === 'open_hatch,grab',
  'the set is saved as the account\'s ship record, the «fitted with» marks as the module writes them');
ok(el('ch-ship-set').innerHTML.includes('data-qa="ch-ship-edit"') && el('ch-ship-set').innerHTML.includes('5 / 5') && el('ch-ship-set').innerHTML.includes('Открытые люки, Грейферы на борту')
  && !el('ch-ship-set').innerHTML.includes('ch-ship-form'), 'after the save the block shows what is kept');
ok(el('ch-my-ships').innerHTML.includes('NORD STAR') && el('ch-my-ships').innerHTML.includes('IMO 9855552'), 'and the ship is in «My ships»');

// ---- found again by its IMO number -------------------------------------------
run("charteringVesselBlock('9855552',null)"); await tick();
ok(el('ch-ship-set').innerHTML.includes('9.8') && el('ch-ship-set').innerHTML.includes('data-qa="ch-ship-edit"'), 'the same ship looked up again shows the account\'s set: the IMO number ties them');

// ---- a record of the former «Fleet», without an IMO number --------------------
calls.length = 0; run("charteringOpenShip('3')"); await tick();
ok(!calls.some((c) => c[0] === 'lookup') && el('vdb-result').innerHTML.includes('OLD TRADER') && el('vdb-result').innerHTML.includes('id="ch-ship-set"'), 'a record with no IMO number opens as the account\'s set alone, not through the shared base');
ok(el('ch-ship-set').innerHTML.includes('5000'), 'with its data');
run('chShipEdit()'); fill({ name: 'OLD TRADER', dwt: '5200' }); run('chShipSave()'); await tick();
const patched = calls.find((c) => c[0] === 'chartering_item_save');
ok(patched && patched[1].body.id === 3 && patched[1].body.dwt === '5200' && !('secret_field' in patched[1].body) && store.find((x) => x.id === 3).secret_field === 'kept',
  'a change goes to the same record, and a field the form does not know is neither sent nor lost');
calls.length = 0; run("charteringOpenShip('10')");
ok(same(calls, [['lookup', '9855552']]) && el('vdb-imo-input').value === '9855552', 'a record with an IMO number opens through the shared base');

// ---- a refused save keeps what was typed; removal asks first ------------------
run("charteringVesselBlock('',null)"); run('chShipCtx.id=3'); await tick();
run('chShipEdit()'); fill({ name: 'OLD TRADER', dwt: '5300' }); refuse = 'offline'; toasts.length = 0; run('chShipSave()'); await tick();
ok(toasts.length === 1 && toasts[0][1] === 'warn' && run('chShipCtx.form.dwt') === '5300' && store.find((x) => x.id === 3).dwt === '5200', 'with no connection the user is told and the typed values stay in the form');
refuse = ''; run('chShipCancel()');
calls.length = 0; run('chShipAskRemove()');
ok(calls.length === 0 && el('ch-ship-set').innerHTML.includes('data-qa="ch-ship-remove-yes"'), 'removal asks first');
run('chShipRemove(true)'); await tick();
ok(same(calls, [['chartering_item_remove', { kind: 'ships', itemId: 3 }]]) && !el('ch-my-ships').innerHTML.includes('OLD TRADER'), 'and then removes the account\'s record');

// ---- phone ---------------------------------------------------------------------
mobile = true; calls.length = 0;
run('charteringShowVesselDb()'); await tick();
ok(el('mobile-main').innerHTML.includes('id="mobile-vdb-imo"') && el('mobile-main').innerHTML.includes('id="ch-my-ships"') && el('ch-my-ships').innerHTML.includes('NORD STAR'), 'on a phone the same screen: search and «My ships»');
run("charteringOpenShip('10')");
ok(calls.some((c) => c[0] === 'mobile-lookup' && c[1] === '9855552'), 'and a ship opens through the phone lookup');


// ---- case 504 (owner 04.12.2026): Vessel DB opens on the latest rated vessels of the seafarer's own type ----
{
  const from = vdb.indexOf("var VDB_RECENT_TYPES_KEY="), to = vdb.indexOf('function openVesselFromRecentReview(');
  ok(from > 0 && to > from, 'case 504: the feed block was located in dist/vessel-db.js');
  const kept = {};
  const host = { innerHTML: '' };
  const forms = { bulker: 'Bulk Carrier', bulk_carrier: 'Bulk Carrier', container: 'Container', roro: 'RoRo' };
  let personal = { preferred_vessel_types: 'bulk_carrier' };
  const feed = { console, JSON, String, Array, Number, isFinite, Promise,
    esc: (v) => String(v == null ? '' : v), escAttr: (v) => String(v == null ? '' : v), getUiLang: () => 'en', logError() {},
    normalizeImo: (v) => (/^\d{7}$/.test(String(v)) ? String(v) : ''), vdbDate: (v) => String(v).slice(0, 10), vesselRatingSampleText: () => '',
    vdbStarLine: vm.runInNewContext('(' + fnSource(vdb, 'vdbStarLine') + ')', { Number, Math, isFinite }), // issue 6: rows draw stars
    vdbLabel: (v) => String(v || '').replace(/_/g, ' ').replace(/\b\w/g, (c) => c.toUpperCase()),
    jobsVesselTypeLabel: (v) => forms[String(v).toLowerCase().replace(/[^a-z0-9]+/g, '_')] || String(v),
    localStorage: { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } },
    document: { getElementById: (id) => (id === 'vdb-recent-reviews' ? host : null) },
    invoke: async (cmd, args) => { if (cmd === 'get_seafarer_personal') return personal; if (cmd === 'fetch_recent_vessel_reviews') { feed.asked = args; return ITEMS; } throw new Error(cmd); } };
  const ITEMS = [
    { imo: 9811000, name_current: 'MAI TAI', vessel_type: 'bulker', review_count: 1, average_overall: 4 },
    { imo: 9321483, name_current: 'IRENES RAINBOW', vessel_type: 'container', review_count: 1, average_overall: 4 },
    { imo: 9074729, name_current: 'ESPERITA', vessel_type: 'bulk_carrier', review_count: 2, average_overall: 5 },
    { imo: 9855551, name_current: 'JOLLY EXPRESS', vessel_type: 'roro', review_count: 1, average_overall: 4 },
  ];
  vm.createContext(feed); vm.runInContext(vdb.slice(from, to), feed);
  const rows = () => (host.innerHTML.match(/data-qa="vdb-recent-row"/g) || []).length;
  await feed.loadRecentVesselReviews();
  ok(feed.asked && feed.asked.limit === 25, 'case 504: the feed asks for the 25 latest rated vessels');
  ok(rows() === 2 && host.innerHTML.includes('MAI TAI') && host.innerHTML.includes('ESPERITA') && !host.innerHTML.includes('IRENES RAINBOW'), 'case 504: by default only vessels of the seafarer\'s own type are shown, whatever spelling the base uses');
  ok(/Bulk Carrier · my type/.test(host.innerHTML) && /data-qa="vdb-recent-type-all"/.test(host.innerHTML), 'case 504: his type is marked, and «All types» is one tap away');
  feed.vdbRecentToggle('Container');
  ok(rows() === 3 && host.innerHTML.includes('IRENES RAINBOW') && JSON.parse(kept['skipi-vdb-recent-types-v1']).length === 2, 'case 504: another type is added by a tap and the choice is kept on the device');
  feed.vdbRecentAll();
  ok(rows() === 4, 'case 504: «All types» shows every rated vessel');
  await feed.loadRecentVesselReviews();
  ok(rows() === 4, 'case 504: the kept choice is used when the screen opens again');
  delete kept['skipi-vdb-recent-types-v1']; personal = { preferred_vessel_types: 'Tanker (Chemical)' };
  await feed.loadRecentVesselReviews();
  ok(rows() === 0 && /data-qa="vdb-recent-none"/.test(host.innerHTML) && /Reviews for other types: 4/.test(host.innerHTML) && /vdbRecentAll\(\)/.test(host.innerHTML), 'case 504: no reviews of his type - said so, with the count of the others and «Show all»');
  personal = {};
  await feed.loadRecentVesselReviews();
  ok(rows() === 4, 'case 504: a profile without a vessel type sees all of them');
  // step 2 (owner 04.12.2026): the best and the weakest section, only where the sections differ
  ITEMS[0].sections = { salary_benefits: 4.5, internet_communication: 2, food_galley: 4, vetting_pressure: 1, unknown_section: 5 };
  ITEMS[1].sections = { salary_benefits: 4, internet_communication: 4, food_galley: 4 };
  ITEMS[2].sections = { salary_benefits: 4.2, food_galley: 4 };
  feed.vdbRecentPaint();
  const details = host.innerHTML.match(/data-qa="vdb-recent-details">[^<]*/g) || [];
  ok(details.length === 1 && /Best: Salary 4\.5 · Weakest: Internet 2\.0/.test(details[0]), 'case 504: a row names the best and the weakest section; inspection pressure and unknown sections are left out');
  ok(feed.vdbRecentBestWorst(ITEMS[1].sections) === null && feed.vdbRecentBestWorst(ITEMS[2].sections) === null && feed.vdbRecentBestWorst(undefined) === null, 'case 504: equal or nearly equal sections, or none, add no line');
  // Counselor 04.12.2026: every section shown says how many reviews stand behind it - its own sample,
  // not the vessel's overall counter (which also counts old one-figure reviews)
  ITEMS[0].review_count = 6;
  ITEMS[0].section_counts = { salary_benefits: 3, internet_communication: 1, food_galley: 3 };
  feed.vdbRecentPaint();
  const sized = host.innerHTML.match(/data-qa="vdb-recent-details">[^<]*/g) || [];
  ok(sized.length === 1 && /Best: Salary 4\.5 \(3 reviews\) · Weakest: Internet 2\.0 \(1 review\)/.test(sized[0]), 'case 504: each section names its own number of reviews, not the overall counter');
  ITEMS[0].section_counts = { salary_benefits: 3, internet_communication: 'x' };
  feed.vdbRecentPaint();
  ok(/Best: Salary 4\.5 \(3 reviews\) · Weakest: Internet 2\.0</.test(host.innerHTML), 'case 504: a section without a valid count shows no count rather than a guessed one');
  delete ITEMS[0].section_counts;
  // Counselor 04.12.2026: the chosen types are applied by the server BEFORE its limit. The window of the 25
  // latest holds no bulker here, yet an older rated bulker exists - it must be found, not «no reviews».
  {
    const WINDOW = [1, 2, 3].map((i) => ({ imo: 9300000 + i, name_current: 'BOX ' + i, vessel_type: 'container', review_count: 1, average_overall: 4 }));
    const OLDER = [{ imo: 9100001, name_current: 'OLD BULKER', vessel_type: 'bulker', review_count: 1, average_overall: 3 },
      { imo: 9100002, name_current: 'OLD GAS', vessel_type: 'gas_lpg', review_count: 1, average_overall: 5 }];
    const asks = [];
    let serverDown = false;
    feed.JOBS_VESSEL_TYPE_FORMS = { 'Bulk Carrier': ['bulker', 'bulk_carrier'], Container: ['container'], 'Gas Carrier': ['gas_lpg', 'gas_carrier'] };
    forms.gas_lpg = 'Gas Carrier'; forms.gas_carrier = 'Gas Carrier';
    feed.invoke = async (cmd, args) => {
      if (cmd === 'get_seafarer_personal') return personal;
      if (cmd !== 'fetch_recent_vessel_reviews') throw new Error(cmd);
      asks.push(args);
      if (!args.vesselTypes) return WINDOW;
      if (serverDown) throw new Error('offline');
      return WINDOW.concat(OLDER).filter((x) => args.vesselTypes.indexOf(x.vessel_type) >= 0);
    };
    delete kept['skipi-vdb-recent-types-v1']; personal = { preferred_vessel_types: 'bulk_carrier' };
    await feed.loadRecentVesselReviews();
    const typed = asks.find((a) => a.vesselTypes);
    ok(typed && typed.limit === 25 && typed.vesselTypes.includes('bulker') && typed.vesselTypes.includes('bulk_carrier') && !typed.vesselTypes.includes('container'),
      'case 504: the seafarer\'s type goes to the server in every spelling the page knows');
    ok(rows() === 1 && host.innerHTML.includes('OLD BULKER') && !/data-qa="vdb-recent-none"/.test(host.innerHTML), 'case 504: a vessel of his type rated before the 25 latest is found');
    personal = { preferred_vessel_types: 'bulk_carrier, gas_lpg' };
    await feed.loadRecentVesselReviews();
    ok(rows() === 2 && host.innerHTML.includes('OLD GAS') && (host.innerHTML.match(/· my type/g) || []).length === 2, 'case 504: a profile with several vessel types sees all of them by default');
    feed.vdbRecentToggle('Container'); await tick();
    ok(rows() === 5, 'case 504: a type added by a tap is asked from the server as well');
    feed.vdbRecentAll();
    ok(rows() === 3 && host.innerHTML.includes('BOX 1') && !host.innerHTML.includes('OLD BULKER'), 'case 504: «All types» is the 25 latest of every type');
    delete kept['skipi-vdb-recent-types-v1']; personal = { preferred_vessel_types: 'reefer' };
    await feed.loadRecentVesselReviews();
    ok(rows() === 0 && /data-qa="vdb-recent-none"><div class="vdb-row-title">No reviews for the vessel types you chose yet\./.test(host.innerHTML), 'case 504: a type nobody rated is a true «no reviews»');
    serverDown = true; personal = { preferred_vessel_types: 'bulk_carrier' };
    await feed.loadRecentVesselReviews();
    ok(rows() === 0 && /data-qa="vdb-recent-none" data-window="1"><div class="vdb-row-title">None of the 25 latest rated vessels is of the types you chose\./.test(host.innerHTML) && /vdbRecentAll\(\)/.test(host.innerHTML),
      'case 504: without the server\'s answer for his type the page speaks only of the 25 latest, not of «no reviews»');
  }
  ok(/id="vdb-recent-reviews" data-qa="mobile-vdb-recent"/.test(vdb) && /mobileMainHtml\(h\);\s*loadRecentVesselReviews\(\);/.test(vdb) && /getElementById\('mobile-vdb-imo'\)&&typeof mobileLookupSpecificVessel==='function'\)\{ mobileLookupSpecificVessel\(norm\); return; \}/.test(vdb), 'case 504: the phone screen carries the same feed, and a row opens the vessel through the phone lookup');

  // ---- issue 6 (agents-cases, owner 08.12.2026): the feed draws each vessel's rating as stars from its first review ----
  feed.invoke = async (cmd) => { if (cmd === 'get_seafarer_personal') return {}; if (cmd === 'fetch_recent_vessel_reviews') return STARRED; throw new Error(cmd); };
  const STARRED = [
    { imo: 9133757, name_current: 'PROPUS', vessel_type: 'general_cargo', review_count: 1, average_overall: 3 },
    { imo: 9626118, name_current: 'ALENTEJO', vessel_type: 'bulker', review_count: 2, average_overall: 4.5 },
    { imo: 9100009, name_current: 'NOBODY RATED', vessel_type: 'bulker', review_count: 1, average_overall: null },
  ];
  delete kept['skipi-vdb-recent-types-v1'];
  await feed.loadRecentVesselReviews();
  const rowOf = (name) => (host.innerHTML.split('data-qa="vdb-recent-row"').find((r) => r.includes(name)) || '');
  ok(/data-qa="vdb-recent-stars"[^>]*>★★★☆☆</.test(rowOf('PROPUS')) && !/\/5/.test(rowOf('PROPUS')) && /1 review</.test(rowOf('PROPUS')),
    'issue 6: a vessel with one review shows its rating as stars (★★★☆☆), not as «3.0/5»; the number of reviews stays');
  ok(/data-qa="vdb-recent-stars" title="4\.5 \/ 5"[^>]*>★★★★★</.test(rowOf('ALENTEJO')), 'issue 6: an average is rounded to whole stars, the exact figure is kept in the hint');
  ok(rowOf('NOBODY RATED') && !/vdb-recent-stars/.test(rowOf('NOBODY RATED')), 'issue 6: a vessel without an average shows no stars');
}

// ---- issue 6: the Vessel DB card says «1 review», and Experience tiles show the vessel's stars ----
{
  const cardBox = vm.createContext({ Number, Math, isFinite, String, esc: (v) => String(v == null ? '' : v) });
  vm.runInContext(['vdbStarLine', 'vesselRatingLowSample', 'vesselRatingSampleHtml', 'renderVesselDbStars'].map((n) => fnSource(vdb, n)).join('\n'), cardBox);
  const one = cardBox.renderVesselDbStars({ average_overall: 3, review_count: 1, rating_access: { low_sample: true } });
  const two = cardBox.renderVesselDbStars({ average_overall: 4, review_count: 2, rating_access: {} });
  ok(/★★★☆☆/.test(one) && /3\.0\/5 · 1 review(?!s)/.test(one) && /· 2 reviews/.test(two), 'issue 6: the vessel card in Vessel DB says «1 review» (was «1 reviews»)');

  const kept = {};
  const answers = [];
  const box = vm.createContext({
    console, JSON, String, Number, Math, isFinite, Array, Object, Promise, Date,
    esc: (v) => String(v == null ? '' : v), escAttr: (v) => String(v == null ? '' : v), jsString: (v) => String(v == null ? '' : v), getUiLang: () => 'en',
    normalizeImo: (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 7 ? d : ''; },
    expShipArt: () => '<svg></svg>', expShipYears: () => '2024', expT: (en) => en, vdbLabel: (v) => String(v || ''), expContractApplyLookup() {},
    localStorage: { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = String(v); } },
    VESSEL_REVIEW_CACHE_KEY: 'skipi-vessel-reviews-cache-v2', vesselReviewCache: null,
    requestVesselProjection: (imo) => new Promise((resolve) => answers.push({ imo, resolve })),
  });
  vm.runInContext(['vesselRatingLowSample', 'vesselProjectionRatingSummary', 'readVesselReviewCache', 'writeVesselReviewCache'].map((n) => fnSource(vdb, n)).join('\n'), box);
  vm.runInContext('var expVesselLookupCache={};\n' + ['jobsStarLine', 'expShipTile', 'expShipPaintStars', 'expFleetHydrate', 'expShipApplyLookup', 'expVesselFromPayload',
    'expVesselRatingOf', 'expVesselCachedRating', 'expVesselKeep', 'expVesselForget', 'expVesselLookup'].map((n) => fnSource(html, n)).join('\n'), box);

  const o = { open: 'o' };
  ok(/data-exp-ship-stars data-qa="exp-ship-stars"><\/span>/.test(box.expShipTile({ key: 'imo9133757', imo: '9133757', name: 'PROPUS', entries: [{}] }, o))
    && !/exp-ship-stars/.test(box.expShipTile({ key: 'idx', imo: '', name: 'NO IMO', entries: [{}] }, o)), 'issue 6: a tile of a vessel with an IMO has a place for its stars; a record without an IMO has none');
  ok(/\.exp-ship-stars:empty \{ display:none; \}/.test(html), 'issue 6: an empty stars line takes no room on the tile');

  const found = box.expVesselFromPayload('9133757', { name_current: 'PROPUS', vessel_type: 'general_cargo', review_count: 1, average_overall: 3, rating_access: { low_sample: true } });
  const unrated = box.expVesselFromPayload('9133758', { name_current: 'QUIET', vessel_type: 'bulker', review_count: 0, average_overall: null });
  ok(found.rating && found.rating.value === 3 && found.rating.count === 1 && unrated.status === 'found' && unrated.rating === null, 'issue 6: the lookup keeps the vessel\'s overall rating from its first review, and none when nobody rated it');

  // a stand-in tile: its stars line, its name, nothing else
  const tile = (imo) => { const stars = { textContent: '', title: '', setAttribute(k, v) { this[k] = v; } }, name = { textContent: 'PROPUS', getAttribute: () => '1' };
    return { stars, imo, getAttribute: (k) => (k === 'data-exp-ship-imo' ? imo : null), classList: { add() {} },
      querySelector: (q) => (q === '[data-exp-ship-stars]' ? stars : (/exp-ship-name/.test(q) ? name : null)) }; };
  const t1 = tile('9133757');
  box.expShipApplyLookup(t1, found);
  const t2 = tile('9133758');
  box.expShipApplyLookup(t2, unrated);
  ok(t1.stars.textContent === '★★★☆☆' && t1.stars.title === '3.0 / 5' && t2.stars.textContent === '', 'issue 6: the tile shows ★★★☆☆ for a vessel with one review of 3, and nothing for an unrated vessel');

  // cache first: the stars kept on the device are drawn at once, the base's answer replaces them and is kept
  kept['skipi-vessel-reviews-cache-v2'] = JSON.stringify({ 9133757: { status: 'ok', imo: '9133757', payload: { name_current: 'PROPUS', review_count: 1, average_overall: 4 }, fetched_at: 1 } });
  box.vesselReviewCache = null;
  const t3 = tile('9133757');
  box.document = { querySelectorAll: (q) => (q === '[data-exp-ship-imo]' || q === '[data-exp-ship-imo="9133757"]' ? [t3] : []) };
  box.expFleetHydrate();
  const before = t3.stars.textContent;
  ok(answers.length === 1 && answers[0].imo === '9133757', 'issue 6: the tile still asks the base');
  answers[0].resolve({ status: 'ok', imo: '9133757', payload: { name_current: 'PROPUS', review_count: 2, average_overall: 5 } });
  await tick(); await tick();
  const keptNow = JSON.parse(kept['skipi-vessel-reviews-cache-v2'])['9133757'];
  ok(before === '★★★★☆' && t3.stars.textContent === '★★★★★', 'issue 6: the stars kept on the device are on the tile before the base answers, and the answer replaces them (' + before + ' → ' + t3.stars.textContent + ')');
  ok(keptNow && keptNow.payload.average_overall === 5, 'issue 6: the fresh answer is kept where Vessel DB and the vessel card read it - one rating everywhere');

  // a review just published: the next look asks the base again instead of the remembered answer
  box.expFleetHydrate();
  await tick();
  ok(answers.length === 1, 'issue 6: within a session the remembered answer is used');
  box.expVesselForget('9133757');
  ok(!('9133757' in JSON.parse(kept['skipi-vessel-reviews-cache-v2'])), 'issue 6: a published review drops the kept answer for that vessel');
  box.expFleetHydrate();
  ok(answers.length === 2, 'issue 6: after the review the tile asks the base again');
  ok(/if\(!r\.ok\)throw new Error\([^\n]*\n\s*expVesselForget\(e\.imo\);/.test(fnSource(html, 'mobileTryPublishAssessment'))
    && /throw new Error\('HTTP '\+r\.status\+': '\+body\.slice\(0,300\)\);\s*\}\s*expVesselForget\(s\.imo\);/.test(fnSource(html, 'submitReviewForm')),
    'issue 6: both ways to publish a review (phone and desktop/web) forget the vessel\'s remembered rating once the server accepted it');
}

// ---- Vessel DB on the phone: smoke 11.12.2026 (Pixel 7), cases 728 and 731 ----------------------------------------
{
  const pageEls = {};
  const pel = (id) => (pageEls[id] = pageEls[id] || { id, innerHTML: '', value: '', focus() {}, scrollIntoView() {} });
  const pending = {}, refreshCalls = [];
  const box = {
    console, Promise, String, mobileView: 'vessels',
    document: { getElementById: (id) => (id === 'mobile-vdb-imo' || id === 'mobile-vdb-result' || id === 'vdb-imo-input') ? pel(id) : null },
    normalizeImo: (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 7 ? d : ''; },
    mobileEsc: (v) => String(v), showToast() {}, logError() {},
    invoke: async () => [],
    fetchVesselReviewProjection: (imo, force) => new Promise((resolve) => { (pending[imo] = pending[imo] || []).push({ resolve, force }); }),
    mobileRenderVesselLookupResult: (entry, imo) => 'CARD ' + entry.imo + ' for ' + imo,
    lookupVesselByImo: (force) => refreshCalls.push(['desktop', force, pel('vdb-imo-input').value]),
  };
  vm.createContext(box);
  const decl = /^var mobileVesselLookupSeq=0;$/m.exec(vdb);
  ok(!!decl, '728: the lookups of the phone are numbered');
  vm.runInContext((decl ? decl[0] : '') + '\n' + fnSource(vdb, 'mobileLookupVesselByImo') + '\n' + fnSource(vdb, 'vesselDbRefresh'), box);
  const settle = async () => { for (let i = 0; i < 5; i += 1) await tick(); };
  for (const [first, second, order] of [['9451343', '9731389', 'late first'], ['9731389', '9451343', 'late first, other way'], ['9451343', '9731389', 'in order']]) {
    pel('mobile-vdb-imo').value = first; box.mobileLookupVesselByImo(false); await settle();
    pel('mobile-vdb-imo').value = second; box.mobileLookupVesselByImo(false); await settle();
    const a = pending[first].pop(), b = pending[second].pop();
    if (order === 'in order') { a.resolve({ imo: first, status: 'ok' }); await settle(); b.resolve({ imo: second, status: 'ok' }); }
    else { b.resolve({ imo: second, status: 'ok' }); await settle(); a.resolve({ imo: first, status: 'ok' }); }
    await settle();
    ok(pel('mobile-vdb-result').innerHTML === 'CARD ' + second + ' for ' + second && pel('mobile-vdb-imo').value === second,
      '728 (' + order + '): the card and the field show the last IMO asked, a late answer never replaces it');
  }
  // 731: Refresh on the card of the phone asks again for the open vessel, forcing a fresh answer
  pel('mobile-vdb-imo').value = '9451343';
  box.vesselDbRefresh('9731389'); await settle();
  const fresh = (pending['9731389'] || []).pop();
  ok(!!fresh && fresh.force === true && pel('mobile-vdb-imo').value === '9731389' && refreshCalls.length === 0,
    '731: Refresh on the phone asks the base again for the open IMO (force), not the desktop handler');
  fresh && fresh.resolve({ imo: '9731389', status: 'ok' }); await settle();
  ok(pel('mobile-vdb-result').innerHTML === 'CARD 9731389 for 9731389', '731: the fresh answer is shown');
  box.mobileView = 'vesselDb';
  box.vesselDbRefresh('9731389');
  ok(refreshCalls.length === 1 && refreshCalls[0][0] === 'desktop' && refreshCalls[0][1] === true, '731: on a computer Refresh stays with the desktop search');
  const summary = fnSource(vdb, 'renderVesselDbSummary');
  ok(/onclick="vesselDbRefresh\(\\''\+escAttr\(data\.imo\)\+'\\'\)">Refresh</.test(summary) && !/lookupVesselByImo\(true\)/.test(summary),
    '731: the card\'s Refresh names the vessel it shows');
}

console.log('chartering_vessel_set_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

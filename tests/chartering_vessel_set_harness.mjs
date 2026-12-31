// Chartering set of a ship in Vessel DB — tasks/039 (cases 329, 337).
//
// Owner, 29.11.2026: Vessel DB is our own module about ships, the separate Fleet module is not needed -
// only the useful structure of a ship record is kept;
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
ok(/else pane=chartering&&typeof charteringVesselBlock==='function'\?charteringVesselBlock\(data\.imo,data,key\):'';/.test(vdb), 'the card of a ship carries the chartering block (case 733: as the pane of the account\'s tabs)');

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
    normalizeImo: (v) => (/^\d{7}$/.test(String(v)) ? String(v) : ''), vdbDate: (v) => String(v).slice(0, 10), vesselRatingSampleText: () => ' · small sample',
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
  const metaOf = (name) => ((host.innerHTML.split('data-qa="vdb-recent-row"').find((r) => r.includes(name)) || '').split('class="vdb-row-meta">')[1] || '').split('</div>')[0];
  ok(metaOf('ESPERITA') === '2 reviews', 'case 973: with one type chosen a row does not repeat that type, and «small sample» is not said in every row — got «' + metaOf('ESPERITA') + '»');
  feed.vdbRecentToggle('Container');
  ok(rows() === 3 && host.innerHTML.includes('IRENES RAINBOW') && !('skipi-vdb-recent-types-v1' in kept)
    && /aria-pressed="true" onclick="vdbRecentToggle\('Container'\)"/.test(host.innerHTML) && /aria-pressed="true" onclick="vdbRecentToggle\('Bulk Carrier'\)"/.test(host.innerHTML) && /data-qa="vdb-recent-type-all" aria-pressed="false"/.test(host.innerHTML),
    'case 504: another type — one outside his profile — is added by a tap; case 985: the pressed filters are the types the list shows, and the choice is not written to the device');
  feed.vdbRecentAll();
  ok(rows() === 4, 'case 504: «All types» shows every rated vessel');
  ok(metaOf('JOLLY EXPRESS') === 'RoRo · 1 review' && metaOf('ESPERITA') === 'Bulk Carrier · 2 reviews', 'case 973: with all types shown each row names its type — got «' + metaOf('JOLLY EXPRESS') + '»');
  {
    const css = read('dist', 'vessel-db.css');
    const rule = (css.match(/#mobile-vdb-list \.vdb-list \.vdb-row\s*\{([^}]*)\}/) || [])[1] || '';
    ok(/border-left:\s*0/.test(rule) && /background:\s*transparent/.test(rule) && /border-bottom:\s*1px solid var\(--border\)/.test(rule),
      'case 973: on the phone the feed is a plain list — a thin line under a row, no side bar and no plate');
    ok(/#mobile-vdb-list \.vdb-section\s*\{[^}]*border:\s*0/.test(css), 'case 973: on the phone the feed has no frame around the list');
  }
  // case 985 (owner 23.12.2026): every opening starts from the vessel types of the profile — all of them
  kept['skipi-vdb-recent-types-v1'] = '[]';   // a choice an earlier version of the app kept
  personal = { preferred_vessel_types: 'bulk_carrier, RoRo' };
  await feed.loadRecentVesselReviews();
  ok(rows() === 3 && host.innerHTML.includes('MAI TAI') && host.innerHTML.includes('ESPERITA') && host.innerHTML.includes('JOLLY EXPRESS') && !host.innerHTML.includes('IRENES RAINBOW')
    && /aria-pressed="true" onclick="vdbRecentToggle\('Bulk Carrier'\)"[^>]*>Bulk Carrier · my type</.test(host.innerHTML) && /aria-pressed="true" onclick="vdbRecentToggle\('RoRo'\)"[^>]*>RoRo · my type</.test(host.innerHTML)
    && /data-qa="vdb-recent-type-all" aria-pressed="false"/.test(host.innerHTML) && !('skipi-vdb-recent-types-v1' in kept),
    'case 985: the list opens on every vessel type of the profile — a review of any of them is shown — whatever was chosen before; the old kept choice is dropped');
  feed.vdbRecentToggle('RoRo');
  ok(rows() === 2 && !host.innerHTML.includes('JOLLY EXPRESS') && /aria-pressed="false" onclick="vdbRecentToggle\('RoRo'\)"/.test(host.innerHTML), 'case 985: a type of the profile can be switched off, and the list follows');
  feed.vdbRecentKeep = true;   // what opening a vessel of the list sets
  await feed.loadRecentVesselReviews();
  ok(rows() === 2 && !host.innerHTML.includes('JOLLY EXPRESS'), 'case 985: coming back from a vessel of the list keeps the filters the person set');
  await feed.loadRecentVesselReviews();
  ok(rows() === 3 && host.innerHTML.includes('JOLLY EXPRESS'), 'case 985: the next opening starts from the profile again');
  ok(/function openVesselFromRecentReview\(imo\)\{\s*var norm=normalizeImo\(imo\);\s*if\(!norm\)return;\s*vdbRecentKeep=true;/.test(vdb), 'case 985: opening a vessel of the list marks the way back');
  feed.vdbRecentAll();
  ok(rows() === 4 && /data-qa="vdb-recent-type-all" aria-pressed="true"/.test(host.innerHTML), 'case 985: «All types» is one tap away and shows every rated vessel');
  personal = { preferred_vessel_types: 'bulk_carrier' };
  delete kept['skipi-vdb-recent-types-v1']; personal = { preferred_vessel_types: 'Tanker (Chemical)' };
  await feed.loadRecentVesselReviews();
  ok(rows() === 0 && /data-qa="vdb-recent-none"/.test(host.innerHTML) && /Reviews for other types: 4/.test(host.innerHTML) && /vdbRecentAll\(\)/.test(host.innerHTML), 'case 504: no reviews of his type - said so, with the count of the others and «Show all»');
  personal = {};
  await feed.loadRecentVesselReviews();
  ok(rows() === 4, 'case 504: a profile without a vessel type sees all of them');
  // case 839 (owner 23.12.2026, canon 4): the feed last read is kept on the device and is on the screen before anything is asked
  {
    const KEY = 'skipi-vdb-recent-kept-v1', realInvoke = feed.invoke, sets = [];
    let html = host.innerHTML; Object.defineProperty(host, 'innerHTML', { get: () => html, set: (v) => { html = v; sets.push(v); }, configurable: true });
    personal = { preferred_vessel_types: 'bulk_carrier' };
    await feed.loadRecentVesselReviews();
    const rec = JSON.parse(kept[KEY] || 'null');
    ok(rec && rec.items.length === 4 && rec.own.join() === 'Bulk Carrier' && rec.typed && rec.typed.key === 'Bulk Carrier' && rec.at > 0, '839: a feed that was read is kept on the device — the vessels, the types of the profile, the answer for those types');
    let release; feed.invoke = () => new Promise((res) => { release = res; });   // the vault and the server are silent
    sets.length = 0; const pending = feed.loadRecentVesselReviews(); await Promise.resolve();
    ok(rows() === 2 && html.includes('MAI TAI') && html.includes('ESPERITA') && !/Loading latest reviewed vessels/.test(sets.join('')), '839: the kept feed is on the screen before anything has answered — no «Loading» line');
    feed.invoke = realInvoke; release(personal); sets.length = 0; await pending;
    ok(sets.length === 0 && rows() === 2, '839: the server answered the same — nothing is painted again');
    ITEMS.push({ imo: 9605853, name_current: 'GLADIATOR', vessel_type: 'bulker', review_count: 1, average_overall: 5 });
    sets.length = 0; await feed.loadRecentVesselReviews();
    ok(rows() === 3 && html.includes('GLADIATOR') && JSON.parse(kept[KEY]).items.length === 5, '839: a new vessel in the answer is painted and kept');
    feed.invoke = async () => { throw new Error('offline'); };
    await feed.loadRecentVesselReviews();
    ok(rows() === 3 && html.includes('GLADIATOR') && !/unavailable/.test(html), '839: with no connection the kept feed stays on the screen');
    feed.invoke = realInvoke; feed.vdbRecentAll(); await feed.loadRecentVesselReviews();
    feed.vdbRecentToggle('Container'); const before = kept[KEY]; feed.vdbRecentKeep = true; await feed.loadRecentVesselReviews();
    ok(kept[KEY] === before, '839: a list narrowed by hand is not what is kept — the next opening starts from the profile');
    await feed.loadRecentVesselReviews();
    const shown = feed.document.getElementById; feed.document.getElementById = () => null;   // another screen is open
    feed.vdbRecentForget();
    ok(!(KEY in kept), '839: signing out forgets the kept feed');
    personal = { preferred_vessel_types: 'RoRo' };
    await feed.vdbRecentWarm();
    const warm = JSON.parse(kept[KEY] || 'null');
    ok(warm && warm.own.join() === 'RoRo' && warm.items.length === 5 && warm.typed.key === 'RoRo' && feed.vdbRecentOwnTypes.join() === 'Bulk Carrier', '839: the feed is read in advance for the profile and kept — what is on the screen is not touched');
    feed.asked = null; await feed.vdbRecentWarm();
    ok(feed.asked === null, '839: a feed kept a moment ago is not read again');
    feed.document.getElementById = shown; ITEMS.pop(); personal = {};
    Object.defineProperty(host, 'innerHTML', { value: html, writable: true, configurable: true });
    delete kept[KEY]; await feed.loadRecentVesselReviews();
    {
      const src = fnSource(vdb, 'renderMobileVessels');
      ok(src.indexOf('mobileMainHtml(h);') > 0 && src.indexOf('mobileMainHtml(h);') < src.indexOf("invoke('get_work_history')") && src.indexOf('vdbOwnKept()') < src.indexOf('mobileMainHtml(h);') && !/Loading vessel database/.test(src)
        && /if\(host&&own!==ownKept\)host\.innerHTML=own;/.test(src) && /vdbOwnKeep\(own\);/.test(src),
        '839: the screen of Vessel DB is drawn before the sea service is read — his vessels stand as they were last read and are painted again only if they changed');
      ok(/function vdbRecentForget\(\)\{[^}]*VDB_RECENT_KEPT_KEY[^}]*skipi-vdb-own-kept-v1/.test(vdb), '839: signing out forgets his vessels kept for the screen too');
    }
    ok(/vdbRecentWarm\(\);/.test(read('dist', 'index.html')) && /vdbRecentForget\(\);/.test(read('dist', 'index.html')), '839: the page reads the feed when the seafarer\'s bars are drawn and forgets it on signing out');
  }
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
  ok(/data-qa="vdb-recent-stars" title="3\.0 \/ 5"[^>]*><span[^>]*>★<\/span> 3\.0</.test(rowOf('PROPUS')) && !/\/ 10/.test(rowOf('PROPUS')) && /1 review</.test(rowOf('PROPUS')),
    'issue 6 / case 986 (owner 23.12.2026): a vessel with one review shows its rating — one star and the figure out of 5, as the ports do; the number of reviews stays');
  ok(/data-qa="vdb-recent-stars" title="4\.5 \/ 5"[^>]*><span[^>]*>★<\/span> 4\.5</.test(rowOf('ALENTEJO')), 'case 986: the average is shown as it is kept, out of 5 — no longer doubled');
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
  ok(/if\(!r\.ok\)throw new Error\([^\n]*\n(?:[^\n]*\n){1,6}\s*expVesselForget\(s\.entry\.imo\);/.test(fnSource(html, 'crvSend')),
    'issue 6: the review form (case 970: one form for the phone, the computer and the web) forgets the vessel\'s remembered rating once the server accepted the review');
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
  const VDB859 = 'var _mobileVesselDbOpen=false, _mobileVesselDbTopBack=null;\n' + fnSource(vdb, 'mobileVesselDbCard') + '\n' + fnSource(vdb, 'mobileVesselDbBack');
  vm.runInContext((decl ? decl[0] : '') + '\n' + VDB859 + '\n' + fnSource(vdb, 'mobileLookupVesselByImo') + '\n' + fnSource(vdb, 'vesselDbRefresh'), box);
  // cases 858 and 859 (owner 17.12.2026, iPhone): no introductory card above the search; an opened vessel has a plain way back to the base
  {
    ok(!/Search vessel intelligence by IMO|&#9872;/.test(fnSource(vdb, 'renderMobileVessels')) && /var h='<button[^']*id="mobile-vdb-back"[^']*style="display:none;[^']*min-height:44px[^']*align-items:center[^']*>&#8249; Back to Vessel DB<\/button>';\s*h\+='<div class="mobile-card" id="mobile-vdb-search"><div class="mobile-field"><label>Name or IMO number<\/label>/.test(vdb),
      'case 858: the card with the name of the section, its line and the flag is gone — the IMO search is the first thing under the top bar');
    ok(/h\+='<div id="mobile-vdb-result"><\/div><div id="mobile-vdb-list">';/.test(vdb) && /h\+='<\/div>';\s*mobileMainHtml\(h\);/.test(vdb), 'case 859: the lists of the base stand in one block, so an opened vessel can take the screen');
    const els = {}; const mk = (id) => (els[id] = { id, style: { display: '' }, innerHTML: '', value: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, scrollIntoView() { this.scrolled = true; }, focus() {} });
    ['mobile-vdb-back', 'mobile-vdb-search', 'mobile-vdb-list', 'mobile-vdb-result', 'mobile-vdb-imo', 'mobile-top-back'].forEach(mk);
    els['mobile-vdb-back'].style.display = 'none'; els['mobile-top-back'].style.display = 'none';
    const box859 = { document: { getElementById: (id) => els[id] || null }, mobileView: 'vessels', mobileVesselPendingImo: '', vesselDbPendingImo: '', normalizeImo: (v) => (/^\d{7}$/.test(String(v)) ? String(v) : ''),
      showToast() {}, logError() {}, mobileEsc: (x) => String(x), invoke: async () => [], fetchVesselReviewProjection: async (imo) => ({ imo }), mobileRenderVesselLookupResult: (r) => 'CARD ' + r.imo };
    vm.createContext(box859);
    vm.runInContext('var mobileVesselLookupSeq=0;\n' + VDB859 + '\n' + fnSource(vdb, 'mobileLookupVesselByImo'), box859);
    ok(box859.mobileVesselDbBack() === false, 'case 859: with no vessel open there is nothing to go back from');
    els['mobile-vdb-imo'].value = '9451343'; await box859.mobileLookupVesselByImo(false);
    ok(els['mobile-vdb-result'].innerHTML === 'CARD 9451343' && els['mobile-vdb-back'].style.display === 'flex' && els['mobile-vdb-search'].style.display === 'none' && els['mobile-vdb-list'].style.display === 'none' && els['mobile-top-back'].style.display === 'flex',
      'case 859: a vessel opened from the search takes the screen — «Back to Vessel DB» is above it and the arrow of the top bar is shown');
    ok(box859.mobileVesselDbBack() === true && els['mobile-vdb-result'].innerHTML === '' && els['mobile-vdb-back'].style.display === 'none' && els['mobile-vdb-search'].style.display === '' && els['mobile-vdb-list'].style.display === '' && els['mobile-vdb-imo'].value === '9451343' && els['mobile-vdb-search'].scrolled === true && els['mobile-top-back'].style.display === 'none',
      'case 859: one tap returns to the search — the same IMO in the field, the lists as they were, the arrow of the top bar as it was');
    ok(box859.mobileVesselDbBack() === false && /function mobileNavBack\(\)\{\n\s*\/\/[^\n]*\n\s*if\(mobileView==='vessels'&&typeof mobileVesselDbBack==='function'&&mobileVesselDbBack\(\)\)return true;/.test(html), 'case 859: the arrow of the top bar makes the same step back while a vessel is open');
    els['mobile-vdb-imo'].value = '9731389'; const slow = box859.mobileLookupVesselByImo(false); box859.mobileVesselDbBack(); await slow;
    ok(els['mobile-vdb-result'].innerHTML === '' && els['mobile-vdb-search'].style.display === '', 'case 859: a search still on its way does not open the vessel again after «Back»');
  }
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
  const summary = fnSource(vdb, 'vdbCardInner');
  ok(/onclick="vesselDbRefresh\(\\''\+escAttr\(data\.imo\)\+'\\'\)">Refresh</.test(summary) && !/lookupVesselByImo\(true\)/.test(summary),
    '731: the card\'s Refresh names the vessel it shows');
}

// ---- Case 733-30 «Сводка сверху» (owner 16.12.2026): the card of a vessel — head, tiles, buttons, tabs by profile ----
{
  const railSrc = (html.match(/\/\/ \[skipi-rail:begin\][\s\S]*?\/\/ \[skipi-rail:end\]/) || [''])[0];
  const pageEls = {};
  const pel = (id) => (pageEls[id] = pageEls[id] || { id, innerHTML: '', querySelector: () => null });
  const copied = [], shipCalls = [];
  let kind = 'seafarer', view = 'vessels', history = [{ id: 'w1', imo: '9123456', position: 'Chief Officer', sign_on: '2024-01-10', sign_off: '2024-07-02' }, { id: 'w2', imo: '9000001', position: 'Master' }];
  let ownTiles = [], ownLabel = '';
  const box = {
    console, Promise, Object, String, Number, Math, JSON, isFinite, setTimeout,
    getUiLang: () => 'ru', mobileView: 'vessels',
    esc: sandbox.esc, escAttr: sandbox.escAttr, normalizeImo: sandbox.normalizeImo, jsString: (v) => String(v || '').replace(/['\\]/g, '\\$&'),
    portDbProfile: () => kind, portDbCopy: (t) => copied.push(t),
    invoke: (cmd) => (cmd === 'get_work_history' ? Promise.resolve(history) : Promise.reject('x')),
    charteringVesselRole: () => kind === 'chartering',
    charteringShipTabs: () => (kind === 'chartering' ? [['ttx', 'ТТХ'], ['equipment', 'Оснащение'], ['commerce', 'Коммерция']] : []),
    charteringShipTiles: () => ownTiles, charteringShipAction: () => ownLabel, charteringShipActionRun: () => shipCalls.push('run'),
    charteringVesselBlock: (imo, card, tab) => { shipCalls.push([imo, tab]); return '<div id="ch-ship-set" data-tab="' + tab + '"></div>'; },
    document: { getElementById: (id) => (id === 'vdb-card' && pel('host').innerHTML.includes('id="vdb-card"') ? pel('vdb-card') : null) },
  };
  box.window = box; vm.createContext(box);
  vm.runInContext(vdb, box); vm.runInContext(railSrc, box);
  const DATA = { imo: '9123456', name_current: 'SKIPI <MERIDIAN>', status: 'active', vessel_type: 'bulk_carrier', vessel_subtype: 'supramax', flag_current: 'Malta', built_year: 2012, dwt: 56720, gross_tonnage: 31250, class_society: 'DNV',
    builder_yard: 'Sample Yard', builder_origin: 'China', owner_company: 'Meridian Example Shipping', operator_company: 'North Sample Management', average_overall: 3.9, review_count: 14,
    manager_epochs: [{ id: 'e1', is_current: true, manager_name: 'North Sample Management', manager_role: 'technical_manager', valid_from: '2019-03-01' }],
    reviews: { by_epoch: [{ manager_epoch_id: 'e0', n: 3, section_breakdown: [{ id: 'food_galley', avg: 1 }] }, { manager_epoch_id: 'e1', n: 14, indices: { overall: 3.9 },
      section_breakdown: [{ id: 'technical_condition', avg: 4.55, avg10: 9.1 }, { id: 'company_attitude', avg: 4.2, avg10: 8.4 }, { id: 'food_galley', avg: 4.5, avg10: 9 }, { id: 'shore_leave_welfare', avg: 2.1 }, { id: 'made_up', avg: 5, avg10: 10 }, { id: 'workload', avg: 'x' }] }],
      warning_flag_prevalence: [{ flag: 'bad_internet', count: 6, pct: 0.43 }, { flag: 'excessive_paperwork', pct: 0.21 }], recent_excerpts: [], privacy: { rating_confident_min_reviews: 3, text_excerpt_min_reviews: 5 } },
    profile: { v: 1, loa: 189.9, mini: [[0, -7, 189.9, -8, 180, 2, 8, 2]], big: [[0, -7, 189.9, -8, 180, 2, 8, 2], [4, -18, 22, 11], [40, -9, 40, -20, 1.3]] },
    sanctions: [{ list_name: 'ofac', status: 'listed', designation_date: '2020-01-01' }], events: [], facts: [] };
  const open = (data, entries) => { box.vdbCard.entries = entries === undefined ? null : entries; pel('host').innerHTML = box.renderVesselDbSummary(data); pel('vdb-card').innerHTML = pel('host').innerHTML.replace(/^<div id="vdb-card"[^>]*>/, '').replace(/<\/div>$/, ''); return pel('vdb-card').innerHTML; };
  const tabsOf = (h) => (h.match(/data-rail-tab="[a-z_]+" aria-selected="(?:true|false)"/g) || []).map((m) => m.replace(/data-rail-tab="([a-z_]+)" aria-selected="(true|false)"/, (a, k, on) => k + (on === 'true' ? '*' : '')));
  const shown = () => pel('vdb-card').innerHTML;

  // a seafarer on the phone, the vessel is in his Sea Service
  let h = open(DATA, history);
  ok(/data-qa="vdb-head"[\s\S]*?<h2>SKIPI &lt;MERIDIAN&gt;<\/h2><span class="vdb-code">IMO 9123456<[\s\S]*?data-qa="vdb-head-rating"><span class="vdbx-stars" role="img" data-qa="vdbx-stars" data-fill="78" aria-label="3,9 из 5"><span class="vdbx-stars-on" style="width:78%">★★★★★<\/span>★★★★★<\/span><small>3,9 из 5 · 14 отзывов</.test(h) && h.includes('class="vdb-sub">Bulk Carrier · Supramax · Malta · 2012 · 190 м<') && !h.includes('<MERIDIAN>'),
    '733 / 825: the head of the card is the name, the IMO, the crew rating — five stars, the figure out of 5 and the number of reviews (case 986) — and one line «type · subtype · flag · year · length»; the name is text');
  ok(/data-qa="vdbx-head-ship"[^>]*><svg class="vdbx-svg" data-own="1" data-loa="189\.9"[^>]*>(<path d="M0,-7 L189\.9,-8 L180,2 L8,2 Z" fill="currentColor"\/>)(<rect x="4" y="-18" width="22" height="11" fill="currentColor"\/>)(<line x1="40" y1="-9" x2="40" y2="-20" stroke="currentColor" stroke-width="1\.3"[^>]*\/>)<\/svg>/.test(h) && !h.includes('vdbx-card-scene'),
    '825: the calm card shows the ship\'s own drawing in the head, built from the numbers of its card; no sea outside the roadstead');
  ok(box.vdbxShipSvg({ v: 1, loa: 100, big: [[0, 0, '<img>', 1]] }).includes('data-own="0"') && box.vdbxShipSvg(null).includes('stroke-dasharray') && box.vdbxShipSvg({ v: 1, loa: 100, big: [[0, -5, 900, 2]] }).includes('data-own="0"'),
    '825: a drawing of another form is not drawn at all — the ship gets the dashed outline');
  // case 993 (owner 24.12.2026): a silhouette drawn by the crew of the ship is shown at once and says so; a checked one says nothing
  ok(!h.includes('data-qa="vdbx-by-crew"'), '993: a silhouette checked by Skipi carries no mark');
  {
    const crew = open({ ...DATA, profile: { ...DATA.profile, by: 'crew' } }, history);
    ok(/data-qa="vdbx-head-ship"[^>]*><svg class="vdbx-svg" data-own="1"[\s\S]*?<\/svg><\/span><span class="vdbx-by-crew vdbx-by-crew-head" data-qa="vdbx-by-crew">Силуэт от экипажа<\/span>/.test(crew),
      '993: the crew\'s own silhouette is drawn like any other and marked «Силуэт от экипажа» next to it');
    ok(box.vdbxCardScene({ ...DATA, profile: { ...DATA.profile, by: 'crew' } }).includes('<span class="vdbx-by-crew vdbx-by-crew-scene" data-qa="vdbx-by-crew">Силуэт от экипажа</span>') && !box.vdbxCardScene(DATA).includes('vdbx-by-crew'),
      '993: on the roadstead the mark stands in the scene of the opened ship');
    ok(box.vdbxByCrew({ profile: { v: 1, loa: 100, big: [[0, 0, '<img>', 1]], by: 'crew' } }) === '' && box.vdbxByCrew({ profile: { ...DATA.profile, by: '<b>crew</b>' } }) === '' && box.vdbxByCrew({}) === '',
      '993: no mark without a drawing that can be drawn, and nothing but the exact word «crew» makes one');
    h = open(DATA, history);
  }
  ok(!h.includes('data-qa="vdb-tiles"') && /data-qa="vdbx-main"><div data-qa="vdbx-main-technical_condition"><strong>4,55<\/strong><span class="vdbx-main-name">Состояние судна<\/span><span class="vdbx-main-sub">по словам экипажа<\/span><\/div><div data-qa="vdbx-main-company_attitude"><strong>4,2<\/strong><span class="vdbx-main-name">Компания<\/span><span class="vdbx-main-sub">отношение к людям</.test(h),
    '825: «Состояние судна» and «Компания» stand first and large, out of 5 (case 986: a mark the server sends out of 10 is halved once), under the current manager; the tiles are gone');
  ok(/data-qa="vdb-actions"[\s\S]*?data-qa="vdb-assess" onclick="mobileStartAssessment\('w1'\)">Рассказать о своём контракте<[\s\S]*?data-qa="vdb-copy"[^>]*>Скопировать ИМО</.test(h), '733: with the vessel in his Sea Service the first button assesses that contract; the second copies the IMO');
  ok(JSON.stringify(tabsOf(h)) === '["reviews*","crew","overview","mine","management","history"]' && h.includes('>Судно и компания<') && h.includes('>Что говорят<') && h.includes('>Данные<') && h.includes('>Мой стаж<') && h.indexOf('data-qa="vdb-actions"') < h.indexOf('class="sk-rail"'),
    '733 / 825: a seafarer\'s tabs are Vessel and company · What crews say · Data · My sea service · Management · History on the rail of Skipi');
  ok(/data-qa="vdb-pane-reviews"[\s\S]*?data-qa="vdbx-score">В среднем 3,9 из 5, 14 отзывов<[\s\S]*?data-qa="vdbx-bars"><li data-qa="vdbx-bar-food_galley"><span>Питание<\/span><span class="vdbx-bar" aria-hidden="true"><i style="width:90%"><\/i><\/span><strong>4,5<\/strong><\/li><li data-qa="vdbx-bar-shore_leave_welfare"><span>Сход на берег<\/span>[\s\S]*?<i style="width:42%"><\/i><\/span><strong>2,1<\/strong><\/li><\/ul>[\s\S]*?Как работает оценка/.test(h) && !h.includes('made_up') && !h.includes('vdbx-few'),
    '825: the other marks follow as bars out of 5 in the order of the mock-up (case 986: a mark on the scale of stars is taken as it is, one sent out of 10 is halved; an unknown section and a broken figure are not drawn)');
  ok(!/погод|шторм|солн|дожд|weather|storm|sunny|rain/i.test(h.replace(/SKIPI &lt;MERIDIAN&gt;/g, '')), '825: no word about weather in the card');
  box.vdbCardTab('crew');
  ok(JSON.stringify(tabsOf(shown()))  === '["reviews","crew*","overview","mine","management","history"]' && /data-qa="vdb-pane-crew"[\s\S]*?data-qa="vdbx-flag"><span>bad internet<\/span><span class="vdbx-dots" role="img" aria-label="6 из 14">(<i class="on"><\/i>){6}(<i class=""><\/i>){8}<\/span>/.test(shown()) && (shown().match(/data-qa="vdbx-flag"/g) || []).length === 2 && /aria-label="3 из 14"/.test(shown()),
    '825: «Что говорят» draws what crews marked as dots — one dot is one person (a share without a count is turned into people)');
  ok(/data-qa="vdbx-locked">Рассказов экипажа пока нет\.</.test(shown()), '825: with five reviews and no texts the pane says there are no stories yet');
  h = open(Object.assign({}, DATA, { review_count: 2, reviews: { by_epoch: [], warning_flag_prevalence: [], recent_excerpts: [] } }), history);
  box.vdbCardTab('reviews'); h = shown();   // the same vessel keeps the tab it was on
  ok(/data-qa="vdbx-score">В среднем 3,9 из 5, 2 отзыва, пока мало для вывода</.test(h) && /data-qa="vdbx-few">Подробные оценки появятся, когда рассказов о контракте будет 3\.</.test(h) && !h.includes('vdbx-main"') && !h.includes('vdbx-bars'),
    '825: until the server sends detailed marks (three reviews) the card shows the overall figure and says what is missing');
  box.vdbCardTab('crew');
  ok(/data-qa="vdbx-locked">Ещё 3 отзыва, и откроются рассказы экипажа\. До этого тексты скрыты, чтобы автора нельзя было узнать\.</.test(shown()) && shown().includes('data-qa="vdbx-flags-none"'), '825: stories are counted down to five reviews');
  h = open(Object.assign({}, DATA, { reviews: Object.assign({}, DATA.reviews, { recent_excerpts: [{ best_thing: 'Кок пёк <хлеб>', worst_thing: '', advice: 'Берите тёплое' }] }) }), history);
  box.vdbCardTab('crew');
  ok((shown().match(/data-qa="vdbx-quote"/g) || []).length === 2 && shown().includes('Кок пёк &lt;хлеб&gt;') && !shown().includes('vdbx-locked'), '825: the stories the server opened are shown as text');
  h = open(DATA, history);
  box.vdbCardTab('overview');
  ok(JSON.stringify(tabsOf(shown())) === '["reviews","crew","overview*","mine","management","history"]' && /data-qa="vdb-overview"[\s\S]*?Дедвейт<[\s\S]*?56[\s\u00a0,.]?720[\s\S]*?Владелец<[\s\S]*?Meridian Example Shipping/.test(shown()) && /Длина<[\s\S]*?190 м</.test(shown()) && shown().includes('data-qa="vdb-head"'), '733: «Данные» is the vessel data in two columns, with the length of the drawing; the head stays');
  box.vdbCardTab('mine');
  ok(/data-qa="vdb-pane-mine"[\s\S]*?data-qa="vdb-mine-row"[\s\S]*?Chief Officer[\s\S]*?2024-01-10 → 2024-07-02 · не оценено/.test(shown()) && (shown().match(/data-qa="vdb-mine-row"/g) || []).length === 1, '733: «Мой стаж» lists his own contracts on this vessel only');
  box.vdbCardTab('management');
  ok(/data-qa="vdb-pane-management"[\s\S]*?North Sample Management/.test(shown()), '733: Management is the history of managers');
  box.vdbCardTab('history');
  ok(/data-qa="vdb-pane-history"[\s\S]*?Ofac sanction: Listed/.test(shown()), '733: History is sanctions, events and facts');
  box.vdbCardCopy();
  ok(JSON.stringify(copied) === '["9123456"]', '733: «Скопировать ИМО» hands the number to the home');
  // ---- Case 825: the roadstead ----
  {
    const FLEET = [{ imo: 9123456, name_current: 'TEAL <HERON>', vessel_type: 'bulk_carrier', average_overall: 4.3, review_count: 11, latest_review_at: '2026-12-20T10:00:00+00:00' },
      { imo: 9000007, name_current: 'OLD PELICAN', vessel_type: 'psv', average_overall: null, review_count: 0, latest_review_at: '2026-12-22T10:00:00+00:00' }, { imo: 'x', name_current: 'NO IMO' }];
    box.vdbRecentTypes = [];
    let raid = box.vdbxRaidHtml(FLEET);
    ok((raid.match(/data-qa="vdbx-boat"/g) || []).length === 2 && raid.includes('<strong>TEAL &lt;HERON&gt;</strong>') && /onclick="vdbxOpen\('9123456'\)"/.test(raid) && !raid.includes('NO IMO'),
      '825: every rated ship of the feed stands on the roadstead and opens by a tap; a record without an IMO does not');
    ok(/<span>4,3, 11 отзывов<\/span>/.test(raid) && /vdbx-boat-none"><span>Пока нет оценок</.test(raid), '825 / 986: a ship carries its crew rating out of 5 and the number of reviews; a ship without a rating says «Пока нет оценок», with no star');
    const strip = raid.split('data-qa="vdbx-fresh"')[0];
    ok((strip.match(/data-own="0"/g) || []).length === 2 && (strip.match(/stroke-dasharray/g) || []).length === 6, '825: until the card of a ship is read, it stands as the dashed outline');
    {
      // case 986 (owner 23.12.2026): «Свежее с борта» — one card of one vessel at a time
      const fresh = () => raid.split('data-qa="vdbx-fresh"')[1] || '';
      ok((fresh().match(/data-qa="vdbx-fresh-card"/g) || []).length === 1 && /data-qa="vdbx-fresh-card" data-imo="9000007" data-at="1"/.test(fresh()) && /data-qa="vdbx-fresh-name">OLD PELICAN</.test(fresh()) && !fresh().includes('HERON'),
        'case 986: the block shows one vessel — the one reviewed last — and nothing of another vessel');
      ok(/data-qa="vdbx-fresh-count"[^>]*>1 из 2</.test(fresh()) && /data-qa="vdbx-fresh-prev"[^>]*disabled/.test(fresh()) && /data-qa="vdbx-fresh-next" onclick="vdbxFreshGo\(1\)" aria-label="Следующее судно"/.test(fresh())
        && /data-qa="vdbx-fresh-hint">Листайте влево, чтобы увидеть следующее судно</.test(fresh()), 'case 986: with several vessels the first card carries the arrows, the counter «1 из 2» and the words «Листайте влево, чтобы увидеть следующее судно»');
      ok(/data-qa="vdbx-fresh-last"><dt>Последний отзыв экипажа<\/dt><dd>22 дек\.?<\/dd>/.test(fresh()) && /data-qa="vdbx-fresh-average"><dt>Средняя оценка<\/dt><dd>Пока нет оценок<\/dd>/.test(fresh()) && /data-qa="vdbx-fresh-avg"><span>Пока нет оценок</.test(fresh())
        && /data-vdbx-imo="9000007"/.test(fresh()) && /data-qa="vdbx-fresh-open" onclick="openVesselFromRecentReview\('9000007'\)">Открыть OLD PELICAN</.test(fresh()),
        'case 986: the card joins the name, the drawing, the latest crew review with its day, the average — each under its own label — and the way to this vessel; no reviews reads «Пока нет оценок»');
      box.vdbxFreshGo(1); raid = box.vdbxRaidHtml(FLEET);
      ok(/data-qa="vdbx-fresh-card" data-imo="9123456" data-at="2"/.test(fresh()) && /data-qa="vdbx-fresh-name">TEAL &lt;HERON&gt;</.test(fresh()) && !fresh().includes('PELICAN') && /data-qa="vdbx-fresh-count"[^>]*>2 из 2</.test(fresh())
        && !fresh().includes('vdbx-fresh-hint') && /data-qa="vdbx-fresh-next"[^>]*disabled/.test(fresh()), 'case 986: the next card shows only the next vessel; on the last one the words about the next vessel are gone');
      ok(/data-qa="vdbx-fresh-avg"><span class="vdbx-stars" role="img" data-qa="vdbx-stars" data-fill="86" aria-label="4,3 из 5"><span class="vdbx-stars-on" style="width:86%">★★★★★<\/span>★★★★★<\/span><span>4,3 из 5 · 11 отзывов</.test(fresh())
        && /data-qa="vdbx-fresh-average"><dt>Средняя оценка<\/dt><dd>4,3 из 5 · 11 отзывов</.test(fresh()) && /Открыть TEAL &lt;HERON&gt;</.test(fresh()), 'case 986: the average stands as five stars with the figure out of 5 and the number of reviews — its own rating, its own link');
      box.vdbxFreshDown({ clientX: 100 }); box.vdbxFreshUp({ clientX: 180 }); raid = box.vdbxRaidHtml(FLEET);
      ok(/data-at="1"/.test(fresh()) && fresh().includes('OLD PELICAN'), 'case 986: a swipe to the right brings the previous vessel back');
      box.vdbxFreshDown({ clientX: 200 }); box.vdbxFreshUp({ clientX: 190 }); raid = box.vdbxRaidHtml(FLEET);
      ok(/data-at="1"/.test(fresh()), 'case 986: a touch that barely moves is not a swipe');
      box.vdbxFreshDown({ clientX: 200 }); box.vdbxFreshUp({ clientX: 120 }); raid = box.vdbxRaidHtml(FLEET);
      ok(/data-at="2"/.test(fresh()), 'case 986: a swipe to the left turns the whole card to the next vessel');
      const withLast = box.vdbxFreshCardHtml([{ imo: 9123456, name_current: 'TEAL', average_overall: 4.25, review_count: 4, latest_review_at: '2026-12-20T10:00:00+00:00', latest_overall: 4 }]);
      ok(/data-qa="vdbx-fresh-last"><dt>Последняя оценка экипажа<\/dt><dd>4,0 из 5 · 20 дек/.test(withLast) && /data-fill="85"/.test(withLast) && /4,25 из 5 · 4 отзыва/.test(withLast) && !withLast.includes('vdbx-fresh-hint'),
        'case 986: 8,5 out of 10 is 4,25 out of 5 — four whole stars and a quarter of the fifth; when the server names the latest mark it stands apart from the average; one vessel has no hint');
      ok(/class="vdbx-none"|Здесь появятся суда/.test(box.vdbxFreshBlockHtml([])) && !box.vdbxFreshBlockHtml([]).includes('vdbx-fresh-pager'), 'case 986: with no vessel there is no pager');
      box.vdbx.fresh = 0;
    }
    box.vdbx.q = 'pel'; raid = box.vdbxRaidHtml(FLEET);
    ok((raid.match(/data-qa="vdbx-boat"/g) || []).length === 1 && raid.includes('OLD PELICAN'), '825: a name typed into the search narrows the roadstead');
    box.vdbx.q = 'zzz'; ok(/data-qa="vdbx-none">Такого судна на рейде нет\./.test(box.vdbxRaidHtml(FLEET)), '825: no such name — said so');
    box.vdbx.q = '9123456'; ok((box.vdbxRaidHtml(FLEET).match(/data-qa="vdbx-boat"/g) || []).length === 2, '825: digits are an IMO being typed — the roadstead stays whole');
    box.vdbx.q = ''; ok(/data-qa="vdbx-none">На рейде пока пусто/.test(box.vdbxRaidHtml([])), '825: an empty feed is an empty roadstead, said so');
    ok(!/погод|шторм|солн|дожд|weather|storm|sunny|rain/i.test(box.vdbxRaidHtml(FLEET)), '825: no word about weather on the roadstead');
    const css = read('dist', 'vessel-db.css');
    const bar = box.vdbxBarHtml();
    ok(/data-qa="vdbx-mode-raid" aria-pressed="true" onclick="vdbxSetMode\('raid'\)">Рейд</.test(bar) && /data-qa="vdbx-mode-cabin" aria-pressed="false"[^>]*>Каюта</.test(bar), '825: the base opens as «Рейд»; «Каюта» is one tap away');
    ok(/id="vdbx-stage" data-qa="vdbx-stage"><\/div>';\s*h\+='<div id="vdb-recent-reviews" data-qa="mobile-vdb-recent"/.test(vdb) && /id="vdbx-cols" data-view="'\+vdbxMode\(\)\+'" data-open="0"><div class="vdbx-left"><div id="vdbx-stage"/.test(vdb), '825: the phone and the computer both carry the stage above the list of «Каюта»');
    ok(/\.vdbx-cols\[data-view="raid"\] #vdb-recent-reviews, #mobile-vdb-list\[data-view="raid"\] #vdb-recent-reviews \{ display:none; \}/.test(css) && /@media \(prefers-reduced-motion:reduce\)/.test(css), '825: on the roadstead the list is hidden; the styles know «reduce motion»');
    ok(/if\(!scenes\.length\|\|\(typeof document!=='undefined'&&document\.hidden\)\)return;/.test(vdb) && /if\(vdbx\.still\)\{ if\(vdbx\.raf\)\{ cancelAnimationFrame\(vdbx\.raf\)/.test(vdb), '825: the sea stops when the screen is hidden or left, and stands still with «reduce motion»');
  }
  h = open(Object.assign({}, DATA, { imo: '9000002' }), history);
  ok(JSON.stringify(tabsOf(h))[2] === 'r' && /data-qa="vdb-add-service" onclick="mobileShowExperienceForm\('',\{imo:'9000002'/.test(h) && !h.includes('vdb-assess'), '733: another vessel opens on its first tab; not in his Sea Service — the first button adds it');
  box.vdbCardTab('mine');
  ok(shown().includes('data-qa="vdb-mine-none"'), '733: and «Мой стаж» says so');
  box.mobileView = 'home';
  h = open(DATA, null);
  ok(/data-qa="vdb-write-review" onclick="openReviewFromImo\('9123456'\)">Рассказать о своём контракте</.test(h), '733: on a computer the first button writes a review');
  box.vdbCardTab('mine'); ok(shown().includes('Читаю ваш стаж'), '733: on a computer the sea service is read when the tab opens');
  await tick(); await tick();
  ok((shown().match(/data-qa="vdb-mine-row"/g) || []).length === 1, '733: and shown when it has come');
  h = open({ imo: '9000003', name_current: 'NO REVIEWS' }, []);
  ok(!h.includes('data-qa="vdb-tiles"') && !h.includes('vdb-head-rating') && h.includes('data-qa="vdb-pane-reviews"'), '733: a vessel without reviews has no tiles and no rating in the head');

  // smoke on the emulator 16.12.2026 (DA TONG YUN): a rating without sections left one lone tile that repeated the head
  h = open({ imo: '9000004', name_current: 'RATED ONLY', average_overall: 4.5, review_count: 2 }, []);
  ok(!h.includes('data-qa="vdb-tiles"') && h.includes('vdb-head-rating'), '733: a rating without sections draws no lone tile — the rating stands in the head');

  // crewing
  kind = 'crewing';
  h = open(DATA, null);
  ok(JSON.stringify(tabsOf(h)) === '["overview*","vacancies","reviews","crew","management","history"]' && h.includes('>Мои вакансии<') && !h.includes('data-qa="vdb-tiles"') && /data-qa="vdb-head-rating">[\s\S]*?3,9 из 5/.test(h),
    '733 / 825: crewing opens a vessel on «Данные»; the crew rating stands in the head, the marks in «Судно и компания»');
  ok(!h.includes('vdb-write-review') && !h.includes('vdb-assess') && h.includes('data-qa="vdb-copy"') && !h.includes('>Мой стаж<'), '733: crewing has no Sea Service buttons or tab');
  // «My vacancies» and «Hire for this vessel»: the home reads the account's requirement profiles for this vessel
  ok(!h.includes('vdb-hire'), '733: a home that cannot start a profile draws no «Нанять на судно»');
  let crewRows = null; const crewAsked = [], crewHired = [];
  box.crewVesselProfiles = (imo, done, force) => { crewAsked.push([imo, typeof done, !!force]); return crewRows; };
  box.crewVesselHire = (imo, name) => crewHired.push([imo, name]);
  h = open(DATA, null);
  ok(/data-qa="vdb-actions"[^>]*><button[^>]*data-qa="vdb-hire" onclick="vdbCardHire\(\)">Нанять на судно<\/button><button[^>]*data-qa="vdb-copy"/.test(h), '733: crewing gets «Нанять на судно» and «Скопировать ИМО»');
  box.vdbCardHire();
  ok(JSON.stringify(crewHired) === '[["9123456","SKIPI <MERIDIAN>"]]', '733: «Нанять на судно» hands the IMO and the name of the vessel to the home');
  ok(crewAsked.length === 0, '733: the profiles are not read until the tab is opened');
  box.vdbCardTab('vacancies');
  ok(shown().includes('data-qa="vdb-pane-vacancies"') && shown().includes('data-qa="vdb-vacancies-wait"') && JSON.stringify(crewAsked) === '[["9123456","function",false]]', '733: «Мои вакансии» asks the home and says it is reading');
  crewRows = false; box.vdbCardRepaint();
  ok(shown().includes('data-qa="vdb-vacancies-failed"') && shown().includes('data-qa="vdb-reload"'), '733: a failed reading says so and offers to try again');
  crewAsked.length = 0; crewRows = []; box.vdbCardReload();
  ok(crewAsked[0][2] === true && shown().includes('data-qa="vdb-vacancies-none"') && shown().includes('«Нанять на судно» создаст первый'), '733: «Повторить» reads again; no profile for this vessel — said in words with the way to the first one');
  crewRows = [{ id: "p'1", title: '2/E <tanker>', meta: 'посадка 15.01.2027 · опубликован' }, { id: 'p2', title: 'Master', meta: 'не опубликован' }]; box.vdbCardRepaint();
  ok((shown().match(/data-qa="vdb-vacancy-row"/g) || []).length === 2 && /onclick="crewVesselProfileOpen\('p\\&#39;1'\)"[^>]*><div class="vdb-row-title">2\/E &lt;tanker&gt;<\/div><div class="vdb-row-meta">посадка 15\.01\.2027 · опубликован</.test(shown()),
    '733: each profile for this vessel is a row that opens it; the texts are text');

  // chartering
  kind = 'chartering'; shipCalls.length = 0;
  h = open(DATA, null);
  ok(JSON.stringify(tabsOf(h)) === '["ttx*","equipment","commerce","positions","history","management","reviews","crew"]' && h.includes('>Позиции<') && h.includes('>Риски и история<') && /data-qa="vdb-pane-ttx"><div id="ch-ship-set" data-tab="ttx">/.test(h) && JSON.stringify(shipCalls) === '[["9123456","ttx"]]',
    '733: chartering gets the tabs of the account\'s set first — ТТХ · Оснащение · Коммерция — then Risks and history, Management, Crew reviews; the pane of a set tab is the home\'s block for that tab');
  ok(!h.includes('data-qa="vdb-tiles"') && !h.includes('vdb-own-action'), '733: nothing kept and nothing read yet — no tiles and no button of the set');
  ownTiles = [{ label: 'Дедвейт', value: '56 720 т', sub: 'осадка 12.8 м' }, { label: 'Empty', value: '' }]; ownLabel = 'Изменить данные';
  box.vdbCardRepaint();
  ok(/data-qa="vdb-tiles"[\s\S]*?Дедвейт<[\s\S]*?56 720 т<[\s\S]*?осадка 12\.8 м</.test(shown()) && (shown().match(/class="vdb-tile"/g) || []).length === 1 && /data-qa="vdb-own-action" onclick="charteringShipActionRun\(\)">Изменить данные</.test(shown()),
    '733: when the set is read the tiles and the button follow it');
  box.vdbCardTab('reviews');
  ok(shown().includes('data-qa="vdb-pane-reviews"') && !shown().includes('ch-ship-set'), '733: the crew reviews are a tab of their own for chartering too');
  // «Positions» and «Open a position»
  ok(shown().includes('data-qa="vdb-copy"') && !shown().includes('vdb-open-position'), '733: a home that cannot open a position keeps the buttons as they were');
  let posRows = null; const posAsked = [], posNew = [];
  box.charteringShipPositions = (imo, done, force) => { posAsked.push([imo, typeof done, !!force]); return posRows; };
  box.charteringShipPositionNew = (card) => posNew.push(card.imo);
  h = open(DATA, null);
  ok(/data-qa="vdb-actions"[^>]*><button[^>]*data-qa="vdb-own-action"[^>]*>Изменить данные<\/button><button[^>]*data-qa="vdb-open-position" onclick="vdbCardPosition\(\)">Открыть позицию<\/button><\/div>/.test(h),
    '733: chartering gets the two buttons of the mock-up — «Изменить данные» and «Открыть позицию»');
  box.vdbCardPosition();
  ok(JSON.stringify(posNew) === '["9123456"]' && posAsked.length === 0, '733: «Открыть позицию» hands the card to the home; the positions are not read until the tab is opened');
  box.vdbCardTab('positions');
  ok(shown().includes('data-qa="vdb-pane-positions"') && shown().includes('data-qa="vdb-positions-wait"') && !shown().includes('ch-ship-set'), '733: «Позиции» asks the home and says it is reading');
  posRows = false; box.vdbCardRepaint();
  ok(shown().includes('data-qa="vdb-positions-failed"') && shown().includes('data-qa="vdb-reload"'), '733: a failed reading of the positions says so and offers to try again');
  posAsked.length = 0; posRows = { own: [], market: [] }; box.vdbCardReload();
  ok(posAsked[0][2] === true && shown().includes('data-qa="vdb-positions-none"'), '733: no open position of this ship — said in words');
  posRows = { own: [{ id: '7', title: 'Constanta · 20.12–25.12', meta: 'На Базаре' }], market: [{ id: 'm12', title: 'Izmir · 22.12', meta: 'Sample Shipping · SK-M-0012' }] }; box.vdbCardRepaint();
  ok(/Ваши<\/div><div class="vdb-list"><div class="vdb-row vdb-row-link" data-qa="vdb-position-own"[^>]*onclick="charteringShipPositionOpen\('7'\)"[\s\S]*?Constanta · 20\.12–25\.12[\s\S]*?На Базаре<\/div><div class="vdb-list"><div class="vdb-row vdb-row-link" data-qa="vdb-position-market"[^>]*onclick="charteringShipPositionOpen\('m12'\)"[\s\S]*?Sample Shipping · SK-M-0012/.test(shown()),
    '733: the account\'s own positions come first, the market\'s after them; a row opens the position');
  posRows = { own: [], market: [{ id: 'm12', title: 'Izmir', meta: '' }] }; box.vdbCardRepaint();
  ok(!shown().includes('>Ваши<') && shown().includes('>На Базаре<'), '733: an empty half has no heading');

  // the home's side of the chartering tabs
  ok(same(run('charteringShipTabs().map(function(x){ return x[0]; })'), ['ttx', 'equipment', 'commerce']), '733: the home names the three tabs of the set');
  const all = run('CH_SHIP_GROUPS.reduce(function(a,g){ return a.concat(g.fields.map(function(f){ return f[0]; })); },[])');
  const byTab = run('CH_SHIP_TABS.reduce(function(a,t){ return a.concat(chShipTabFields(t)); },[])');
  ok(byTab.length === all.length && all.every((k) => byTab.includes(k)) && run('chShipTabFields(CH_SHIP_TABS[0])').every((k) => all.includes(k)) && run('chShipTabFields(CH_SHIP_TABS[1])').every((k) => all.includes(k)),
    '733: every field of the set is on exactly one tab, and the tabs name no field the set does not have');
}

// ---- Case 733, the home's side: the positions of a ship and «Open a position» (chartering) -------------------------
{
  let positions = [{ id: 7, imo: '9123456', status: 'open', open_place: ' Constanta ', open_from: '2026-12-20', open_to: '2026-12-25', published_at: new Date(Date.now() - 3600000).toISOString().slice(0, 16) },
    { id: 8, imo: '9123456', status: 'open', open_from: '2026-12-28', published_at: '2026-11-01T10:00' }, { id: 9, imo: '9123456', status: 'fixed', open_place: 'Fixed' }, { id: 10, imo: '9000001', status: 'open', open_place: 'Other ship' }];
  let market = [{ id: 'm12', imo: '9123456', status: 'open', open_place: 'Izmir', open_from: '2026-12-22', company: 'Sample Shipping', ref: 'SK-M-0012', shared: true }, { id: 'm13', imo: '', status: 'open', open_place: 'No IMO' }];
  let failPos = false, failMarket = false, asked = 0, painted = 0;
  const baseInvoke = sandbox.invoke;
  sandbox.invoke = (cmd, args) => {
    if (cmd === 'chartering_positions') { asked += 1; return failPos ? Promise.reject('offline') : Promise.resolve({ positions }); }
    if (cmd === 'chartering_market') return failMarket ? Promise.reject('offline') : Promise.resolve({ cargoes: [], positions: market });
    return baseInvoke(cmd, args);
  };
  sandbox.done733 = () => { painted += 1; };
  sandbox.currentAccountType = 'broker';
  failPos = true;
  ok(run("charteringShipPositions('9123456',done733)") === null, '733: the positions are being read — the home answers null');
  await tick(); await tick();
  ok(painted === 1 && run("charteringShipPositions('9123456',done733)") === false && asked === 1, '733: a failed reading answers false and is not repeated on every repaint');
  failPos = false;
  ok(run("charteringShipPositions('9123456',done733,true)") === null, '733: «Try again» reads again');
  await tick(); await tick();
  const got = run("charteringShipPositions('9123456',done733)");
  ok(painted === 2 && asked === 2 && same(got.own.map((x) => x.id), ['7', '8']) && same(got.market.map((x) => x.id), ['m12']),
    '733: the open positions of this ship only — the account\'s own and the market\'s; a fixed one, another ship and a record without IMO are left out');
  ok(got.own[0].title === 'Constanta · 20.12–25.12' && got.own[0].meta === 'На Базаре — видят аккаунты «Фрахтования»' && got.own[1].title === '28.12' && got.own[1].meta === 'Не на Базаре — видите только вы'
    && got.market[0].title === 'Izmir · 22.12' && got.market[0].meta === 'Sample Shipping · SK-M-0012', '733: a row says where and when the ship opens; an own one — whether it is on Bazar (96 hours), a market one — whose it is');
  ok(same(run("charteringShipPositions('',done733)"), { own: [], market: [] }) && asked === 2, '733: without an IMO nothing is asked');
  run('chShipPos.tried=0'); failMarket = true; run("charteringShipPositions('9123456',done733)"); await tick(); await tick();
  ok(run("charteringShipPositions('9123456',done733)").own.length === 2 && run("charteringShipPositions('9123456',done733)").market.length === 0, '733: Bazar did not answer — the account\'s own positions are still shown');
  sandbox.currentAccountType = 'crewing';
  ok(same(run("charteringShipPositions('9123456',done733)"), { own: [], market: [] }), '733: another profile gets no positions');
  sandbox.currentAccountType = 'broker';

  // into the module: the section is opened first, the step is done once when the module stands there
  const went = [], steps = []; let section = 'bazar', mounted = false;
  sandbox.charteringGo = (id) => { went.push(id); setTimeout(() => { mounted = true; section = id; }, 5); };
  els['chartering-root'] = { querySelector: (q) => (mounted && q === '.scm-shell' ? {} : null) };
  sandbox.window = { SkipiChartering: { section: () => section, newPos: (seed) => steps.push(['new', seed]), openPos: (id) => steps.push(['open', id]) } };
  const real = sandbox.setTimeout; sandbox.setTimeout = (fn, ms) => real(fn, Math.min(ms, 8));
  run("chShips=[{id:3,imo:'9123456',name:'OWN NAME',dwt:'56000',manager:'Own Manager',gear:'4 x 30 t',contact_email:'desk@example.com'}]");
  run("charteringShipPositionNew({imo:'9123456',name_current:'BASE NAME',vessel_type:'bulk_carrier',vessel_subtype:'supramax',dwt:56720,built_year:2012,flag_current:'Malta'})");
  ok(steps.length === 0 && same(went, ['circ']), '733: «Open a position» goes to «My Circulations» and waits for the module');
  await new Promise((r) => real(r, 60));
  ok(steps.length === 1 && same(steps[0], ['new', { imo: '9123456', source: 'mine', ship_name: 'OWN NAME', ship_type: 'bulk carrier / supramax', dwt: '56000', built: '2012', flag: 'Malta', company: 'Own Manager', gear: '4 x 30 t', contact_email: 'desk@example.com' }]),
    '733: the form of a new position opens once with the ship in it — the account\'s own figures first, the shared base\'s where it keeps none');
  steps.length = 0; went.length = 0; mounted = false;
  run("chShips=[]"); run("charteringShipPositionNew({imo:'9000001',name_current:'BASE NAME',dwt:null})");
  await new Promise((r) => real(r, 60));
  ok(same(steps, [['new', { imo: '9000001', source: 'mine', ship_name: 'BASE NAME' }]]), '733: a ship the account does not keep goes with what the shared base knows; nothing empty is handed over');
  steps.length = 0; went.length = 0;
  failMarket = false; run('chShipPos.tried=0'); run("charteringShipPositions('9123456',done733)"); await tick(); await tick();   // Bazar answers again
  run("charteringShipPositionOpen('m12')"); run("charteringShipPositionOpen('nope')");
  await new Promise((r) => real(r, 60));
  ok(same(went, ['bazar']) && same(steps, [['open', 'm12']]), '733: a row of «Positions» opens that position in Bazar with the id as the module gave it; an unknown id does nothing');
  steps.length = 0; run("charteringShipPositionOpen('7')"); await new Promise((r) => real(r, 60));
  ok(same(steps, [['open', 7]]), '733: an own position keeps its numeric id');
  steps.length = 0; run("charteringShipPositionNew({imo:'12'})"); await new Promise((r) => real(r, 30));
  ok(steps.length === 0, '733: no IMO — no form');
  sandbox.setTimeout = real; sandbox.invoke = baseInvoke;
  ok(/chShips=null; chShipPos\.own=null; chShipPos\.market=\[\]; chShipPos\.tried=0;/.test(html), '733: opening Vessel DB reads the positions again');
}

// ---- Case 733, the home's side: «My vacancies» and «Hire for this vessel» (crewing) --------------------------------
{
  const shown = []; let mobile733 = false, refuse = false, loads = 0, painted = 0;
  const PROFILES = [{ id: 'p1', status: 'active', name: '2/E tanker', rank: 'Second Engineer', vessel_imo: '9123456', embarkation_date: '2027-01-15', publication_state: 'published' },
    { id: 'p2', status: 'active', name: '', rank: 'Master', vessel_imo: 9123456, publication_state: 'draft' }, { id: 'p3', status: 'archived', name: 'Old', vessel_imo: '9123456' },
    { id: 'p4', status: 'active', name: 'Pool', vessel_imo: null }, { id: 'p5', status: 'active', name: 'Hidden', rank: 'Cook', vessel_imo: '9123456', publication_state: 'published', hidden: true }];
  const crew = vm.createContext({ console, Promise, String, Date, setTimeout,
    crewState: { complianceProfiles: [], complianceProfilesLoaded: false }, normalizeImo: sandbox.normalizeImo, citizenshipT: (en, ru) => ru, profileIsHidden: (p) => !!p.hidden,
    logError: () => {}, shouldUseMobileShell: () => mobile733, roleShowModule: (k) => shown.push(['module', k]), crewShowView: (v) => shown.push(['view', v]),
    cpFlagCodes: () => [], cpRender: () => shown.push(['render']), cpImoLookup: () => shown.push(['lookup']) });
  crew.refreshComplianceProfiles = () => { loads += 1; return refuse ? Promise.reject('offline') : Promise.resolve().then(() => { crew.crewState.complianceProfiles = PROFILES; crew.crewState.complianceProfilesLoaded = true; }); };
  vm.runInContext('var crewVessel={busy:false,failed:false,seed:null}; var cpW=null;\n' + ['activeComplianceProfiles', 'crewVesselProfiles', 'crewVesselProfileOpen', 'crewVesselHire', 'crewFindSeafarer', 'cpStart'].map((n) => fnSource(html, n)).join('\n'), crew);
  crew.done = () => { painted += 1; };
  const ask = (force) => vm.runInContext("crewVesselProfiles('9123456',done," + (force ? 'true' : 'false') + ')', crew);
  refuse = true;
  ok(ask() === null && ask() === null && loads === 1, '733: the profiles are read once — the home answers null meanwhile');
  await tick(); await tick();
  ok(painted === 1 && ask() === false && loads === 1, '733: a failed reading answers false and is not repeated on every repaint');
  refuse = false;
  ok(ask(true) === null && loads === 2, '733: «Try again» reads again');
  await tick(); await tick();
  const rows = ask();
  ok(painted === 2 && same(rows, [{ id: 'p1', title: '2/E tanker', meta: 'Second Engineer · посадка 15.01.2027 · опубликован' }, { id: 'p2', title: 'Master', meta: 'не опубликован' }, { id: 'p5', title: 'Hidden', meta: 'Cook · не опубликован' }]) && loads === 2,
    '733: the active profiles for this vessel — the name, the rank, the joining date, whether it is published; archived ones and profiles for no vessel are left out');
  ok(same(vm.runInContext("crewVesselProfiles('9000001',done)", crew), []) && same(vm.runInContext("crewVesselProfiles('',done)", crew), []), '733: another vessel and no IMO — no rows');
  vm.runInContext("crewVesselProfileOpen('p2')", crew);
  ok(crew.crewState.selectedComplianceProfile.id === 'p2' && same(shown, [['view', 'compliance']]), '733: on a computer a row opens that profile in «Compliance profiles»');
  shown.length = 0; mobile733 = true; vm.runInContext("crewVesselProfileOpen('p1'); crewVesselProfileOpen('nope')", crew);
  ok(crew.crewState.selectedComplianceProfile.id === 'p1' && crew.crewState.mobileOpenProfile === true && same(shown, [['module', 'compliance']]), '733: on the phone it opens the module with that profile; an unknown id does nothing');
  ok(/else if\(key==='compliance'&&crewState\.mobileOpenProfile\)\{ crewState\.mobileOpenProfile=false; crewMobileProfile\(\); \}/.test(html), '733: the phone module shows the profile it was asked for');
  // «Hire for this vessel»
  shown.length = 0; mobile733 = false; vm.runInContext("crewVesselHire('9123456','SKIPI MERIDIAN'); crewVesselHire('12','x')", crew);
  ok(same(shown, [['view', 'new_profile']]), '733: «Hire for this vessel» starts a new profile the way «Find a seafarer» does; no IMO — nothing');
  shown.length = 0; vm.runInContext('cpStart(null,false)', crew);
  let d = vm.runInContext('cpW.draft', crew);
  ok(d.search === 'vessel' && d.vessel_imo === '9123456' && d.name_imo === '9123456' && d.vessel_name === 'SKIPI MERIDIAN' && same(shown, [['render'], ['lookup']]) && vm.runInContext('crewVessel.seed', crew) === null,
    '733: the new profile opens as a search for a vessel with the IMO in it; the name and the type are then looked up in Vessel DB');
  shown.length = 0; vm.runInContext('cpStart(null,false)', crew); d = vm.runInContext('cpW.draft', crew);
  ok(d.search === '' && d.vessel_imo === '' && same(shown, [['render']]), '733: the vessel is handed over once — the next «New» is empty');
  vm.runInContext("crewVesselHire('9123456','X'); cpStart({id:'p1',name:'Kept',vessel_imo:'9000001',status:'active'},false)", crew); d = vm.runInContext('cpW.draft', crew);
  ok(d.vessel_imo === '9000001' && d.name === 'Kept' && vm.runInContext('crewVessel.seed', crew) === null, '733: an existing profile is never overwritten by the hand-over');
  vm.runInContext("crewVesselHire('9123456','X'); crewVessel.seed.at-=60000; cpStart(null,true)", crew); d = vm.runInContext('cpW.draft', crew);
  ok(d.vessel_imo === '' && d.search === '', '733: a hand-over that waited too long (the workplace did not connect) does not surprise a later «New»');
}

// ---- Case 966 (owner 22.12.2026): the card of a ship shows the publications about it - «In the news», first in «History» ----
// «Все новости про конкретные суда, идентифицированные по ИМО, нужно собирать ссылки и накапливать в базе данных судов.»
// Every link of the card is a row with the headline, the source and the dates; only an http(s) address becomes a row and
// opens, through the one door for outside pages; nothing of the server's text reaches the page as markup; a card without
// news has no block at all.
{
  const from = vdb.indexOf('function vdbNewsAddress('), to = vdb.indexOf('function renderVesselDbBiography(');
  ok(from > 0 && to > from, 'the block of the news stands right before the «History» pane');
  const opened = [];
  const box = vm.createContext({ String, Number, Array, lang: 'en', openExternalUrlSafe: (u) => { opened.push(u); } });
  vm.runInContext('function getUiLang(){return lang;}\nfunction rvText(ru,en){return getUiLang()===\'ru\'?ru:en;}\n'
    + html.slice(html.indexOf('\nfunction esc(s){'), html.indexOf('\n', html.indexOf('\nfunction esc(s){') + 1)) + '\n'
    + html.slice(html.indexOf('\nfunction escAttr(v){'), html.indexOf('\n', html.indexOf('\nfunction escAttr(v){') + 1)) + '\n'
    + fnSource(html, 'jsString') + '\n' + vdb.slice(from, to), box);
  const run = (code) => vm.runInContext(code, box);

  const ARTICLE = 'https://maritime-executive.com/article/good-samaritans-rescue-23-from-burning-product-tanker-in-bay-of-bengal';
  const EVIDENCE = 'https://www.defence.lk/Article/view_article/29497';
  box.card = { imo: 9244984, name_current: 'RAON TERESA', news: [
    { title: 'Пожар на Raon Teresa. Century Zhengzhou спас 23 человека', url: ARTICLE, source: 'maritime-executive.com', vessel_name: 'Raon Teresa', published_at: '2026-12-20', event_date: '2026-12-18' },
    { title: 'Fire <b>on board</b> "Raon Teresa"', url: EVIDENCE, source: null, vessel_name: 'Ocean Pride', published_at: '2026-12-18', event_date: '2026-12-18' },
    { title: 'A trap', url: 'javascript:alert(1)', source: 'x' },
    { title: 'Another trap', url: 'https://example.org/a\');alert(1);(\'', source: 'x' },
    { title: null, url: 'https://example.org/undated', source: null, vessel_name: null, published_at: null, event_date: null },
    null, 'text',
  ] };
  const out = run('renderVesselDbNews(card)');
  const rows = out.split('data-qa="vdb-news-row"').length - 1;
  ok(out.startsWith('<div class="vdb-section" data-qa="vdb-news"><h3>In the news</h3>'), 'the block is called «In the news»');
  ok(rows === 3, 'three links of the card are three rows; what is not an http(s) address is not a row (' + rows + ')');
  ok(out.indexOf('Пожар на Raon Teresa') < out.indexOf('Fire &lt;b&gt;on board') && out.indexOf('Fire &lt;b&gt;') < out.indexOf('example.org'), 'the order of the server is kept');
  ok(out.includes('18 Dec 2026 · maritime-executive.com · published 20 Dec 2026</div>'), 'a row names the day of the event, the source and the day of the publication');
  ok(!out.includes('then Raon Teresa'), 'the name of that day is not repeated when it is the name of the card');
  ok(out.includes('18 Dec 2026 · defence.lk · then Ocean Pride</div>'), 'no source named - the site of the page; one date is not said twice; another name of that day is shown');
  ok(out.includes('<div class="vdb-row-title">example.org <span') && out.includes('<div class="vdb-row-meta">example.org</div>'), 'a link without a headline and dates is still a row');
  ok(!out.includes('<b>') && out.includes('&quot;Raon Teresa&quot;'), 'the headline reaches the page as text');
  ok(!out.includes('javascript:') && !out.includes('alert(1)'), 'a trap of an address is not on the page');
  ok(out.includes('role="link" tabindex="0"') && out.includes("onkeydown=\"if(event.key==='Enter'){vdbNewsOpen("), 'a row opens from the keyboard too');
  run('vdbNewsOpen(' + JSON.stringify(ARTICLE) + ')'); run('vdbNewsOpen("javascript:alert(1)")'); run('vdbNewsOpen("ftp://example.org/a")'); run('vdbNewsOpen(null)');
  ok(opened.length === 1 && opened[0] === ARTICLE, 'only an http(s) address opens, through openExternalUrlSafe');
  const click = /onclick="([^"]+)"/.exec(out)[1].replace(/&#39;/g, "'").replace(/&amp;/g, '&');
  opened.length = 0; run(click);
  ok(opened[0] === ARTICLE, 'the click of a row opens exactly its address');
  ok(run('renderVesselDbNews({name_current:"X"})') === '' && run('renderVesselDbNews({news:[]})') === '' && run('renderVesselDbNews({news:"x"})') === '', 'a card without news has no block');
  box.lang = 'ru';
  ok(run('renderVesselDbNews(card)').includes('<h3>В новостях</h3>') && run('renderVesselDbNews(card)').includes('опубликовано 20 Dec 2026'), 'in Russian the block is «В новостях»');
  ok(/function renderVesselDbBiography\(data\)\{[\s\S]{0,260}var h=renderVesselDbNews\(data\)\+'<div class="vdb-section"><h3>Biography facts/.test(vdb), '«History» opens with the news, the facts follow');
  ok(read('dist', 'vessel-db.css').includes('.vdb-pane .vdb-section + .vdb-section'), 'the two blocks of «History» do not stick together');
  ok(/async function openExternalUrlSafe\(url\)/.test(html), 'the page has the one door for outside pages');
}

console.log('chartering_vessel_set_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

// Chartering («Фрахтование») harness — tasks/031.
//
// Owner, 27.11.2026 (case 280): an account of the chartering type signs in to Skipi and gets the
// chartering workplace; its records live on the server with the account.
//
// The screen is the vendored module @skipi/chartering (its own tests live in skipi-chartering).
// This checks the home's side: the pin, the scripts, the role tab, that every request of the
// module goes through a native command, and how a letter is handed to the mail program —
// run with a fake `invoke`.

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
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

// ---- the vendored module is the pinned one --------------------------------
const pinLines = read('dist', 'CHARTERING_VERSION').trim().split('\n');
const pin = Object.fromEntries(pinLines.slice(1).map((l) => l.split(': ')));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST, f))).digest('hex');
const moduleJs = read('dist', 'skipi-chartering.js');
ok(sha('skipi-chartering.js') === pin.sha256, 'dist/skipi-chartering.js matches the CHARTERING_VERSION pin');
ok(sha('skipi-chartering.css') === pin['css-sha256'], 'dist/skipi-chartering.css matches the CHARTERING_VERSION pin');
ok(moduleJs.includes("var VERSION = '" + pinLines[0] + "'"), 'and the pinned version is the one the module reports (' + pinLines[0] + ')');
// Case 349 (module 1.4.1): «Published» of a market record is shown in the device's time with the zone named.
ok(/function utcMoment\(v\)/.test(moduleJs) && (moduleJs.match(/line\(t\('Published', 'Опубликовано'\), utcMoment\(/g) || []).length === 2, 'case 349: the market card names the time zone of «Published» (cargo and position)');
// Case 567 (module 1.5.x): «My Circulations» has one common «Add» → a cargo or a ship → a wizard; a cargo names the limits of its ports.
ok(/addCirc: function/.test(moduleJs) && /wizKind: function/.test(moduleJs) && /wizPublish: function/.test(moduleJs) && /data-qa="circ-add-open"/.test(moduleJs), 'case 567: the module carries the common «Add» and the wizard of «My Circulations»');
ok(/'load_draft', 'load_air_draft', 'discharge_draft', 'discharge_air_draft'/.test(moduleJs) && /'load_restrictions', 'discharge_restrictions', 'load_port2', 'discharge_port2'/.test(moduleJs) && /toggleLimit: function/.test(moduleJs), 'case 567: a cargo carries the restrictions of its ports (a checklist) and a second port on each side');
// Case 349 (module 1.6.0, owner 07.12.2026): Bazar is one feed in the order of time; a signal on the market carries the ring of age.
ok(/function signalAt\(x\)/.test(moduleJs) && (moduleJs.match(/byNewest\(/g) || []).length >= 8 && /function ageRing\(x\)/.test(moduleJs)
  && /ring: ageRing\(c\)/.test(moduleJs) && /ring: ageRing\(p\)/.test(moduleJs) && /\.scm-age-fresh\{/.test(read('dist', 'skipi-chartering.css')),
  'case 349: the module orders Bazar by time and draws the ring of age (green, yellow, red)');
// Cases 453, 454 (module 1.6.1): a laycan with a start and no end is open-ended — it is said «from …» and does not «pass».
ok(/function laycanText\(c\)/.test(moduleJs) && /last = c\.laycan_to,/.test(moduleJs) && /c\.laycan_to && of > lt/.test(moduleJs),
  'cases 453, 454: the module treats a laycan without an end as open-ended (card, timing out, matching)');
// Cases 626, 709 (module 1.6.2): the market is read again — on coming back to Bazar and every ten minutes while on show.
ok(/function freshenMarket\(\)/.test(moduleJs) && /function watchMarket\(\)/.test(moduleJs) && /load\(\); watchMarket\(\);/.test(moduleJs) && /refreshMarket: function/.test(moduleJs),
  'cases 626, 709: the module reads the market again on coming back to Bazar and on a ten-minute watch');
// Case 753 (module 1.8.1, owner 14.12.2026: «find a ship - find a cargo - reach the publisher»): the match shows what passed the checks,
// «To confirm» and «Excluded» apart, one row per ship; the gap of the open record is said once above the list.
ok(/function suitHtml\(rows, rowFn, kind, every\)/.test(moduleJs) && /function oneRowPerShip\(list\)/.test(moduleJs) && /function intakeOf\(p\)/.test(moduleJs) && /suit-own-gap-/.test(moduleJs) && /suitMore: function/.test(moduleJs),
  'case 753: the module groups the match (checked / to confirm / excluded), one row per ship, intake and DWCC, the gap of the open record once');
// Case 775 (module 1.9.0, owner 15.12.2026 «1»): a position carries its own DWCC — the form asks it, the size line says it,
// the match takes it as it is.
ok(/var POS_FIELDS = \['ship_name', 'imo', 'ship_type', 'dwt', 'dwcc',/.test(moduleJs) && /if \(num\(p\.dwcc\)\) return num\(p\.dwcc\);/.test(moduleJs)
  && /function sizeTxt\(p, sep\)/.test(moduleJs) && /DWCC too small/.test(moduleJs),
  'case 775: the position has its own DWCC — form, size line «dwt · dwcc», the match takes it as it is');
ok(!/Authorization|fetch\(|XMLHttpRequest|invoke\(/.test(moduleJs), 'the module makes no network calls, sends no account credentials and knows nothing of Tauri');

// ---- the home loads and shows it ------------------------------------------
const html = read('dist', 'index.html');
ok(html.includes('<script src="skipi-chartering.js"></script>') && html.includes('href="skipi-chartering.css"'), 'index.html loads the module and its styles');
ok(/broker:\[\s*\{k:'chartering',ru:'Фрахтование',en:'Chartering'\}/.test(html), 'the chartering role opens on the module: it is the first tab, named «Фрахтование»');

// ---- every request of the module is a native command ----------------------
const lib = read('src-tauri', 'src', 'lib.rs');
const COMMANDS = ['chartering_cargoes', 'chartering_cargo', 'chartering_cargo_save', 'chartering_cargo_remove',
  'chartering_pair_save', 'chartering_pair_remove', 'chartering_event_add', 'chartering_positions',
  'chartering_position_save', 'chartering_position_remove', 'chartering_items', 'chartering_item_save',
  'chartering_item_remove'];
ok([...COMMANDS, 'chartering_open_mail', 'chartering_access', 'chartering_market'].every((c) => lib.includes('chartering::' + c + ',')), 'every chartering command is registered natively');

const start = html.indexOf('function charteringDeps(){');
const end = html.indexOf('// The account cache of a crewing / broker account');
ok(start > 0 && end > start, 'the wiring block was located in dist/index.html');
const calls = [];
const shown = [];
const tile = () => { const on = new Set(); return { on, classList: { add: (c) => on.add(c), remove: (c) => on.delete(c) } }; };
const tiles = { 'mt-role-chartering-bazar': tile(), 'mt-role-chartering-circ': tile() };
let access = 'trial', mobile = false, offer = { product: null }, purchase = () => Promise.reject('cancelled');
const el = { innerHTML: '', isConnected: true, className: '', classList: { add() {}, remove() {}, toggle() {}, contains: () => false },
  addEventListener() {}, querySelector: () => null, querySelectorAll: () => [], clientWidth: 1200, offsetWidth: 1200 };
const sandbox = {
  console, Promise, Date, setTimeout, clearTimeout,
  getUiLang: () => 'ru',
  showToast: () => {},
  hostPlatform: 'linux',
  esc: (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  isNativeMobile: () => mobile,
  shouldUseMobileShell: () => mobile,
  roleShowModule: (k) => { shown.push(k); },
  closeSettings: () => { shown.push('settings-closed'); },
  openExternalUrlSafe: () => {},
  invoke: (cmd, args) => {
    calls.push([cmd, args]);
    if (cmd === 'store_offer') return Promise.resolve(offer);
    if (cmd === 'store_purchase' || cmd === 'store_restore') return purchase();
    if (cmd === 'chartering_access') return access === 'offline' ? Promise.reject('offline') : Promise.resolve({ state: access, until: '2026-12-11' });
    return Promise.resolve({ cargoes: [], positions: [], items: [] });
  },
  document: { getElementById: (id) => (id === 'chartering-root' ? el : tiles[id] || null), querySelectorAll: () => Object.values(tiles), addEventListener() {}, createElement: () => el, body: el, documentElement: el },
};
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(moduleJs, sandbox);
vm.runInContext(html.slice(start, end), sandbox);
ok(typeof sandbox.SkipiChartering.mount === 'function', 'the module registers window.SkipiChartering.mount');

sandbox.charteringMount();
await tick(); await tick(); await tick();
ok(calls[0][0] === 'chartering_access', 'opening the screen first asks whether the workplace is open to this account');
ok(calls.length > 1 && calls.every((c) => c[0].startsWith('chartering_')), 'opening the screen reads the account\'s records through native commands (' + calls.map((c) => c[0]).filter((c, i, a) => a.indexOf(c) === i).join(', ') + ')');
ok(el.innerHTML.includes('Базар') && same(sandbox.SkipiChartering.sections().filter((x) => ['circ', 'settings'].includes(x.id)).map((x) => x.label), ['Мои рассылки', 'Настройки']), 'and draws the workplace, and names its sections, in the language of the interface');

// ---- tasks/036 (case 316): on a computer the sections stand in the home rail, the settings behind the gear ----
{
  const railDeps = sandbox.charteringDeps(); await tick();
  ok(railDeps.rail === false && typeof railDeps.onSection === 'function', 'on a computer the module is mounted without its own strip and reports its section to the home');
  const ids = sandbox.charteringRailSections().map((x) => x.id);
  ok(same(ids, ['bazar', 'counterparties', 'circ']), 'case 753: «Mail» and «Documents» are out of the menu for now; the home rail gets the sections of the workplace in the module\'s order, without «Settings», without «Fleet» and «Ports» — ships live in Vessel DB, ports in Port DB, tasks/039 and 040 — and without «Voyages», «Calculator» and «Markets», case 568; «Contacts» is «Counterparties», case 562; «Cargo» is «My Circulations» of module 1.4.0, cases 566 / 567 (' + ids.join(', ') + ')');
  ok(sandbox.charteringRailSections().every((x) => x.label && /^<svg viewBox="0 0 24 24"/.test(x.icon)), 'each with its label and the module\'s own mark');
  railDeps.onSection('circ');
  ok(tiles['mt-role-chartering-circ'].on.has('active') && !tiles['mt-role-chartering-bazar'].on.has('active'), 'the tile of the open section is the active one');
  // a click before the workplace is on screen opens the workplace first, then the section
  el.querySelector = () => null; shown.length = 0;
  sandbox.charteringGo('circ');
  ok(same(shown, ['chartering']) && sandbox.SkipiChartering.section() !== 'circ', 'a tile clicked from another module opens the workplace');
  sandbox.charteringMount(); await tick(); await tick(); await tick();
  ok(sandbox.SkipiChartering.section() === 'circ' && tiles['mt-role-chartering-circ'].on.has('active'), 'and then the section that was asked for');
  // with the workplace on screen the click goes straight to the module
  el.querySelector = (q) => (q === '.scm-shell' ? {} : null); shown.length = 0;
  sandbox.charteringGo('bazar');
  ok(shown.length === 0 && sandbox.SkipiChartering.section() === 'bazar' && tiles['mt-role-chartering-bazar'].on.has('active'), 'with the workplace open a tile switches the section in place');
  sandbox.charteringOpenSettings();
  ok(same(shown, ['settings-closed']) && sandbox.SkipiChartering.section() === 'settings' && !Object.values(tiles).some((x) => x.on.has('active')),
    'the gear\'s «Chartering» entry closes the settings window and opens the module\'s settings; no tile is marked');
  sandbox.charteringGo('bazar'); el.querySelector = () => null;
  mobile = true;
  const phoneDeps = sandbox.charteringDeps(); await tick();
  ok(phoneDeps.rail === false && sandbox.charteringRailSections().length === 3, 'on a phone the module draws no strip either: its sections are the tiles of the home screen');
  mobile = false;
}
ok(html.includes("if(currentAccountType==='broker'&&charteringHomeRail()){") && html.includes('data-qa="settings-chartering" onclick="charteringOpenSettings()"'), 'the settings window of a chartering account carries the entry');
ok(html.includes("host.appSpecificSections.push(charteringSection());") && html.includes("id:'chartering-workplace',order:60") && html.includes('setTimeout(charteringOpenSettings,0);'), 'and so does the unified settings window: «Chartering» is its entry, and choosing it opens the module\'s settings');
ok(/var sections=m\.k==='chartering'\?charteringRailSections\(\):\[\];/.test(html) && html.includes("tile.onclick=function(){ charteringGo(x.id); };"), 'the role rail draws the sections as tiles');
ok(html.includes("h+=mobileMenuIconTile('chartering-tile-'+x.id,\"charteringGo('\"+x.id+\"')\",x.label,x.label,") && /var sections=m\.k==='chartering'\?charteringRailSections\(\):\[\];\s*if\(sections\.length\)\{ \/\/ owner 29\.11\.2026/.test(html),
  'the phone home screen of a chartering account is the tiles of the workplace sections');
// Case 563 (owner 05.12.2026): a module shared with the seafarer profile carries the seafarer tile's icon on the phone too.
ok(html.includes("roleModuleLabel(m),roleModuleLabel(m),roleModuleMobileIconPaths(m));") && /function roleModuleMobileIconPaths\(m\)\{[\s\S]{0,260}?querySelector\('\[data-mview="'\+m\.view\+'"\] svg'\)[\s\S]{0,120}?:roleModuleIconPaths\(m\);/.test(html)
  && ['vessels', 'ports', 'apps'].every((v) => new RegExp('data-mview="' + v + '"[^>]*>\\s*<span class="fam-app-icon-box"[^>]*><svg').test(html)),
  'case 563: on the phone Vessel DB, Port DB and Apps of a role profile take their icons from the seafarer tiles — one source');
ok(/const KINDS: \[&str; 12\] = \[[^\]]*"comments",\s*\];/.test(read('src-tauri', 'src', 'commands', 'chartering.rs')), 'the native side lets the new kind «comments» through');

// ---- access: trial / active / no answer open the workplace, paused does not ----
for (const state of ['active', 'none', 'offline']) {
  access = state; calls.length = 0; el.innerHTML = '';
  sandbox.charteringMount(); await tick(); await tick(); await tick();
  ok(calls.length > 1 && el.innerHTML.includes('Базар'), 'access «' + state + '»: the workplace opens');
}
access = 'paused'; calls.length = 0; el.innerHTML = '';
sandbox.charteringMount(); await tick(); await tick(); await tick();
ok(calls.length === 1 && calls[0][0] === 'chartering_access', 'access «paused»: the module is not mounted and no record is asked for');
ok(el.innerHTML.includes('data-qa="chartering-paused"') && el.innerHTML.includes('Доступ к рабочему месту приостановлен') && el.innerHTML.includes('Ваши записи сохранены'),
  'the page says the access is paused and the records are kept');
ok(el.innerHTML.includes("openExternalUrlSafe('https://account.skipi.app/app/account')") && !read('dist', 'index.html').includes('assistant.skipi.app/app/account'),
  'case 379: on a computer a button opens the Skipi account in the browser at account.skipi.app - the old address is gone from the page');
mobile = true; sandbox.charteringMount(); await tick(); await tick();
ok(el.innerHTML.includes('data-qa="chartering-paused"') && !el.innerHTML.includes('openExternalUrlSafe'), 'on a phone the same words, without a link out of the app');
mobile = false;

// ---- tasks/035: on an iPhone the paused page sells the subscription through the App Store ----
ok(['store_offer', 'store_purchase', 'store_restore'].every((c) => lib.includes('store::' + c + ',')), 'the store commands are registered natively');
ok(!calls.some((c) => c[0].startsWith('store_')), 'off the iPhone the paused page never asks the store');
sandbox.hostPlatform = 'ios'; mobile = true; offer = { product: null }; calls.length = 0;
sandbox.charteringMount(); await tick(); await tick(); await tick();
ok(calls.some((c) => c[0] === 'store_offer') && !el.innerHTML.includes('data-qa="chartering-store"') && el.innerHTML.includes('account.skipi.app') && !el.innerHTML.includes('assistant.skipi.app'),
  'iPhone, nothing on sale: the page stays as it was (the account site is named by its address, case 403)');
offer = { product: 'p.monthly', price: '$29.99<', name: 'Skipi Chartering' };
sandbox.charteringMount(); await tick(); await tick(); await tick();
ok(el.innerHTML.includes('data-qa="chartering-subscribe"') && el.innerHTML.includes('data-qa="chartering-restore"') && el.innerHTML.includes('$29.99&lt; в месяц'),
  'iPhone, subscription on sale: «Subscribe» and «Restore purchases» with the store\'s price, escaped');
ok(el.innerHTML.includes('продлевается автоматически') && el.innerHTML.includes('stdeula') && el.innerHTML.includes('privacy.html'),
  'the page says the subscription renews by itself and links the terms and the privacy policy');
ok(!el.innerHTML.includes('assistant.skipi.app'), 'and no longer sends the user to the site to pay');
const note = { textContent: '' };
sandbox.document.getElementById = (id) => (id === 'chartering-root' ? el : id === 'chartering-store-note' ? note : null);
purchase = () => Promise.reject('cancelled'); calls.length = 0;
sandbox.charteringStoreAct('store_purchase'); await tick(); await tick();
ok(same(calls.map((c) => c[0]), ['store_purchase']) && calls[0][1] === undefined && note.textContent === '', 'a cancelled purchase says nothing; the page names no product itself');
purchase = () => Promise.reject('other_account');
sandbox.charteringStoreAct('store_restore'); await tick(); await tick();
ok(note.textContent.includes('другой аккаунт Skipi'), 'a subscription that pays for another account is named so');
purchase = () => Promise.reject('offline');
sandbox.charteringStoreAct('store_purchase'); await tick(); await tick();
ok(note.textContent.includes('Восстановить покупки'), 'a failed hand-over points to «Restore purchases»');
sandbox.charteringStoreAct('anything_else'); await tick();
ok(calls.every((c) => c[0] !== 'anything_else'), 'only the two store commands can be asked for');
purchase = () => Promise.resolve({ state: 'active', until: '2026-12-28' }); access = 'active'; calls.length = 0; el.innerHTML = '';
sandbox.charteringStoreAct('store_purchase'); await tick(); await tick(); await tick(); await tick();
ok(calls[0][0] === 'store_purchase' && calls[1][0] === 'chartering_access' && el.innerHTML.includes('Базар'), 'a purchase the server accepted opens the workplace');
sandbox.hostPlatform = 'linux'; mobile = false;
sandbox.document.getElementById = (id) => (id === 'chartering-root' ? el : null);
access = 'trial';

const deps = sandbox.charteringDeps();
const api = deps.api;
ok(same(Object.keys(api).sort(), ['addEvent', 'contact', 'get', 'items', 'list', 'market', 'positions', 'pulse', 'removeCargo', 'removeItem', 'removePair', 'removePosition',
  'saveCargo', 'saveItem', 'savePair', 'savePosition', 'seen', 'stats']), 'deps.api has exactly the methods of CONTRACT.md (v0.5, the shared market of v1.3, «Bazar is alive» of v1.10)');
// Montline 752 / 657 (module 1.10.1): the second port is shown and the general Fleet folds one ship into one row
ok(/function portsText\(c, side\)/.test(read('dist', 'skipi-chartering.js')) && /came ' \+ n \+ ' times, the newest shown/.test(read('dist', 'skipi-chartering.js')), 'module 1.10.1: second port and one row per ship are in the shipped module');
// Montline 334 / 335 / 658 / 659 (module 1.10.2) 332 (1.11.0) 336 (1.11.1) 749 (1.11.2), 669 and 656 (1.11.3): rates as written, no default source, the board line, the card stays in its section
{
  const js = read('dist', 'skipi-chartering.js');
  ok(/var VERSION = '1\.32\.0'/.test(js) && /function laycanWindows\(c\)/.test(js) && /gap\('c', 'window'\); gap\('p', 'window'\)/.test(js) && /'laycan_windows',/.test(js) && /function askKeysOf\(kind, base, x\)/.test(js) && /data-qa="board-ask-/.test(js) && /'flag', 'draft', 'notype'\]/.test(js) && /function passageMiles\(c, p\)/.test(js) && /function capacityOne\(p\)/.test(js) && /'website', 'address'/.test(js) && /data-qa="shared-site"/.test(js) && /function sfSaid\(/.test(js) && /'sf', 'sf_unit', 'sf_wog'/.test(js) && /function keepForm\(\)/.test(js) && /var NAMELESS = /.test(js) && /function gearSaid\(p\)/.test(js) && /data-qa="shared-gear"/.test(js) && /function cutNote\(x\)/.test(js) && /x\.enquiry_cut/.test(js) && /function port2ModeHtml\(side\)/.test(js) && /'load_port2_mode', 'discharge_port2_mode'/.test(js) && /function intakeLine\(p\)/.test(js) && /'intake_qty', 'intake_terms'/.test(js) && /function scopeNote\(side, narrow, all\)/.test(js) && /data-qa="peek"/.test(js) && /function gearState\(v\)/.test(js) && /function datesOdd\(p\)/.test(js) && /function addrOf\(to\)/.test(js) && /data-qa="compose-addr"/.test(js) && /data-qa="shared-timed-out"/.test(js) && /scm-m-pos/.test(js) && /clearSearch: function \(board\)/.test(js) && /function qtyText\(c, max\)/.test(js) && /t\('Name not given', 'Имя не указано'\)/.test(js) && /chip\(t\('Ref', 'Номер'\), p\.ref\)/.test(js) && /t\('until ', 'до '\)/.test(js) && !/Choose «Mine»/.test(js) && /subject: sharedSubject\(x, x === state\.cargo\)/.test(js) && /state\.marketRead && !mine\) return esc\(t\('Loading the market…'/.test(js) && /deps\.matchMap\(\{ kind: kind, own: own, ids: ids \}\)/.test(js) && /data-qa="indicative-note"/.test(js) && /Preliminary estimate on the market circulars/.test(js) && /within the upper limit of the cargo/.test(js) && /state\.marketFailed = true/.test(js) && /Nothing matches this search or filter/.test(js) && /newPos: function \(prefill\)/.test(js) && /gearless only/.test(js) && /giurgiuleshti/.test(js) && /'laycan_note'/.test(js) && /Stays in your account only/.test(js) && /empty = not stated/.test(js) && !/empty = CQD/.test(js) && /No ships offered yet/.test(js) && /state\.opened\[state\.section\]/.test(js),
    'module 1.11.0: rates kept as written, source chosen by the person, honest board line, a card stays in its section, laycan as written (332), audience before Save (336), gearless only (749), one port one spelling (669), Danube area and spot dates (656); 1.12.0: a new position opens with the ship the home handed over (733); 1.12.1: «up to» quantity is an upper limit (820); 1.12.2: an empty board is read again and an empty list says why (818)');
}
// case 673 (CONTRACT v1.30): the match counts the passage to the loading port - the home answers from the same base of ports the map asks
ok(typeof deps.portCoords === 'function' && /portCoords: charteringMapPortCoords,/.test(read('dist', 'index.html')), '673: the module gets deps.portCoords - the lookup the map already uses');
// case 669 (Montline 10-19.12.2026): another spelling is the same port, and a port the base holds without coordinates has a place
{
  const page = read('dist', 'index.html');
  const src = (page.match(/function charteringMapPortCoords\(name,country\)\{[\s\S]*?\n\}\n/) || [''])[0] + (page.match(/var CHARTERING_PORT_ALIASES=\{[\s\S]*?\};\n/) || [''])[0] + (page.match(/var CHARTERING_PORT_EXTRA=\{[\s\S]*?\};/) || [''])[0];
  const base = [{ nameAscii: 'Constanta', coords: { lat: 44.17, lon: 28.65 }, functions: '1', country: 'RO' }, { nameAscii: 'Poti', coords: null, functions: '1', country: 'GE' },
    { nameAscii: 'Burgas', coords: { lat: 42.5, lon: 27.47 }, functions: '1', country: 'BG' }];
  const win = { SKIPI_PORTS_DATA: {}, SkipiPorts: { search: (q) => base.filter((p) => p.nameAscii.toLowerCase().indexOf(q) === 0) } };
  let f = null;
  try { f = vm.runInNewContext(src + '\ncharteringMapPortCoords;', { window: win }); } catch (e) { f = null; }
  ok(!!f && same(f('CONSTANZA'), [44.17, 28.65]) && same(f('Bourgas'), [42.5, 27.47]), '669: «Constanza» and «Bourgas» are found as Constanta and Burgas');
  ok(!!f && same(f('Poti'), [42.15, 41.67]) && same(f('Batumi', 'GE'), [41.65, 41.63]) && f('Batumi', 'TR') === null && f('Nowhere') === null,
    '669: Poti and Batumi have a place though the base has no coordinates for them; another country or an unknown port - no guess');
}
// case 670 (Montline 10-11.12.2026): the tiles of the side rail are buttons for a keyboard and a screen reader
{
  const page = read('dist', 'index.html');
  const src = (page.match(/function modTabA11y\(tab\)\{[\s\S]*?\n\}\n/) || [''])[0] + (page.match(/function modTabsA11y\(\)\{[\s\S]*?\n\}\n/) || [''])[0];
  ok(src.length > 200 && /modTabsA11y\(\);?\s*\}\);|addEventListener\('DOMContentLoaded',modTabsA11y\)/.test(page), '670: the page carries the rail accessibility and runs it at start');
  const mk = (title, text) => { const a = {}; const t = { title, attrs: a, clicked: 0, setAttribute: (k, v) => { a[k] = v; }, getAttribute: (k) => (k in a ? a[k] : null), removeAttribute: (k) => { delete a[k]; },
    querySelector: () => (text == null ? null : { textContent: text }), click() { t.clicked += 1; }, closest: () => t }; return t; };
  const tabs = [mk('Port DB', ''), mk('', 'Bazar'), mk('', null)];
  const handlers = {}; let observed = null;
  const bar = { querySelectorAll: () => tabs, addEventListener: (n, f) => { handlers[n] = f; } };
  const box = { document: { querySelector: (q) => (q === '.modules-bar' ? bar : null) }, window: { MutationObserver: function (f) { observed = f; this.observe = () => {}; } } };
  try { vm.runInNewContext(src + '\nmodTabsA11y();', box); } catch (e) { ok(false, '670: the rail accessibility runs (' + e.message + ')'); }
  ok(tabs.every((t) => t.attrs.role === 'button' && t.attrs.tabindex === '0'), '670: every tile of the rail is a button a keyboard can reach');
  ok(!('aria-label' in tabs[0].attrs) && tabs[1].attrs['aria-label'] === 'Bazar', '670: a tile is named by its title, or by its caption when it has no title');
  let stopped = 0;
  if (handlers.keydown) { handlers.keydown({ key: 'Enter', target: tabs[1], preventDefault: () => { stopped += 1; } }); handlers.keydown({ key: ' ', target: tabs[0], preventDefault: () => { stopped += 1; } }); handlers.keydown({ key: 'a', target: tabs[0], preventDefault: () => { stopped += 1; } }); }
  ok(tabs[1].clicked === 1 && tabs[0].clicked === 1 && stopped === 2, '670: Enter and Space open the tile, other keys do nothing');
  ok(typeof observed === 'function', '670: tiles added later (role modules, plugins) become buttons too');
}
// case 796: the four new methods reach the four native commands, and an id travels as the module gives it
{
  const seen = [];
  const keep = sandbox.invoke;
  sandbox.invoke = (cmd, args) => { seen.push([cmd, JSON.stringify(args || {})]); return Promise.resolve({}); };
  const a2 = sandbox.charteringDeps().api;
  a2.pulse(); a2.seen('m1000000042'); a2.contact('m7'); a2.stats();
  sandbox.invoke = keep;
  ok(same(seen.map((c) => c[0] + ' ' + c[1]), ['chartering_pulse {}', 'chartering_market_seen {"itemId":"m1000000042"}',
    'chartering_market_contact {"itemId":"m7"}', 'chartering_circulation_stats {}']), 'v1.10: pulse, seen, contact and stats call their native commands');
  ok(/pub async fn chartering_pulse\b/.test(read('src-tauri', 'src', 'commands', 'chartering.rs')) && /chartering::chartering_market_seen,/.test(lib) && /chartering::chartering_circulation_stats,/.test(lib), 'v1.10: the commands exist and are registered');
}
calls.length = 0;
await api.market();
ok(same(calls, [['chartering_market', undefined]]), 'tasks/037: the shared market is read through its own native command, with no arguments from the page');
calls.length = 0;
await api.list(); await api.get(3); await api.saveCargo({ cargo_name: 'Wheat' }); await api.removeCargo(3);
await api.savePair(3, { id: 9, step: 'quoted' }); await api.removePair(3, 9); await api.addEvent(3, 9, { kind: 'firm' });
await api.positions(); await api.savePosition({ ship_name: 'Trader' }); await api.removePosition(4);
await api.items('ships'); await api.saveItem('ships', { name: 'Trader' }); await api.removeItem('ships', 5);
ok(same(calls.map((c) => c[0]), COMMANDS), 'each method of the module\'s contract maps to its own command');
ok(same(calls.map((c) => c[1]), [undefined, { cargoId: 3 }, { body: { cargo_name: 'Wheat' } }, { cargoId: 3 },
  { cargoId: 3, body: { id: 9, step: 'quoted' } }, { cargoId: 3, pairId: 9 }, { cargoId: 3, pairId: 9, event: { kind: 'firm' } },
  undefined, { body: { ship_name: 'Trader' } }, { positionId: 4 },
  { kind: 'ships' }, { kind: 'ships', body: { name: 'Trader' } }, { kind: 'ships', itemId: 5 }]), 'with the arguments the commands expect');

// ---- a letter opens as a draft in the user's mail program ------------------
const letter = { to: 'ops@owner.test; desk@owner.test', cc: 'boss@montline.test', bcc: 'archive@montline.test', subject: 'MV TRADER & wheat', body: 'Dear Sirs,\nPls quote.' };
calls.length = 0;
await deps.openMail(letter);
ok(same(calls, [['chartering_open_mail', { mail: letter }]]), 'a letter is handed to the native command whole: to, copy, blind copy, subject and text untouched');
const rust = read('src-tauri', 'src', 'commands', 'chartering.rs');
ok(/fn mailto_link\(/.test(rust) && /link\.len\(\) > MAILTO_MAX[\s\S]{0,80}write_and_open_draft/.test(rust) && rust.includes('X-Unsent: 1'),
  'which opens a mailto: link, and on a computer an .eml draft when the letter is too long for a link');
ok(!/smtp|lettre|send_mail/i.test(rust), 'Skipi itself sends nothing');

// ---- case 563 (owner 05.12.2026): Vessel DB of a chartering account opens on the latest rated vessels ----
// «общий модуль Skipi выглядит одинаково во всех профилях… При открытии сразу показывать поиск по IMO, последние доступные
// оценки судов и фильтры по типам. Пустой личный список My Ships не должен скрывать доступные оценки».
{
  const fn = (html.match(/function charteringShowVesselDb\(\)\{[\s\S]*?\n\}\n/) || [''])[0];
  const phone = fn.indexOf("mobileMainHtml("), desk = fn.indexOf("document.getElementById('scr-content').innerHTML=");
  const order = (part) => part.indexOf('vdb-result"') > 0 && part.indexOf('vdb-result"') < part.indexOf('id="vdb-recent-reviews"') && part.indexOf('id="vdb-recent-reviews"') < part.indexOf('id="ch-my-ships"');
  ok(phone > 0 && desk > phone && order(fn.slice(phone, desk)) && order(fn.slice(desk)),
    'case 563: on a computer and on a phone the feed of the latest rated vessels stands under the search, before «My ships»');
  ok(/chShipsLoad\(true\)\.then\(chMyShipsRender,chMyShipsRender\);[\s\S]{0,400}if\(typeof loadRecentVesselReviews==='function'\)loadRecentVesselReviews\(\);\s*\}/.test(fn),
    'case 563: the feed — the seafarer module\'s own, with its type filters — is asked for whether or not the account has ships of its own');
  ok(/CHARTERING_NO_TILE=\['voyages','calcs','rates'\]/.test(html) && html.includes("&&CHARTERING_NO_TILE.indexOf(x.id)<0; })"), 'case 568: «Voyages», «Calculator» and «Markets» get no tile');
}

// ---- case 562 (owner 05.12.2026): «Counterparties» in place of the module's «Contacts» ----------------
// «заменить текущий модуль Contacts нашим ранее разработанным модулем „Контрагенты“ из старого Skipi Broker… сравнивать
// публикаторов между собой и присваивать им рейтинги по наблюдаемому поведению… В карточке конкретного публикатора
// показывать аналитику и объяснять оценку на примерах из его сигналов и писем».
{
  const a = html.indexOf('// [chartering-counterparts:begin]'), b = html.indexOf('// [chartering-counterparts:end]');
  ok(a > 0 && b > a, 'case 562: the «Counterparties» block was located in dist/index.html');
  const els = {}, asked = [], mails = [];
  const node = (id) => (els[id] = els[id] || { id, innerHTML: '', textContent: '', value: '' });
  let phone = false, fail562 = false;
  const profile = (key, name, over) => Object.assign({ key, name, domain: key, cargo_count: 2, tonnage_count: 3, signals: 5, announcements: 5, repeats: 0, side: 'both',
    first_seen: '2026-11-25T08:00', last_seen: '2026-12-04T08:00', active_days: 4, rating: 5, flags: [], place: 1, rated: 2 }, over || {});
  const list = [profile('calm.test', 'Calm Shipping'), profile('noisy.test', 'Noisy <b>Brokers</b>', { rating: 3, flags: ['spammer', 'stale_lister'], side: 'tonnage', cargo_count: 0, signals: 10, repeats: 7, place: 2, last_seen: '2026-12-05T08:00' }),
    profile('fresh.test', 'Fresh Co', { rating: null, signals: 2, side: 'cargo', tonnage_count: 0, place: undefined })];
  const dossier = Object.assign({}, list[1], {
    flag_details: [{ flag: 'spammer', value: { repeats: 7, signals: 10, share: 0.7 }, examples: [{ title: 'MV TRADER OPEN MARMARA', times: 8, from: '2026-11-25', to: '2026-12-02' }] },
      { flag: 'stale_lister', value: { days: 7, announcements: 1 }, examples: [{ title: 'MV TRADER OPEN MARMARA', days: 7, times: 8, from: '2026-11-25', to: '2026-12-02' }] }],
    explain: [{ flag: 'spammer', minus: 1.5 }, { flag: 'stale_lister', minus: 0.5 }],
    contacts: { emails: ['ops@noisy.test'], phones: ['+90 532 123 45 67'], names: [] }, cargoes: [], routes: [], open_places: [['Marmara', 8]],
    recent: [{ kind: 'tonnage', title: 'MV TRADER OPEN MARMARA', at: '2026-12-02T08:00' }] });
  const box = {
    console, Promise, Date, String, Number, Math, Object,
    getUiLang: () => 'en', chT: (ru, en) => en, shouldUseMobileShell: () => phone, showToast: () => {},
    esc: (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
    escAttr: (v) => String(v || '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';'),
    document: { getElementById: (id) => (id === 'chcp-root' || id in els ? node(id) : null) },
    invoke: (cmd, args) => {
      asked.push([cmd, args]);
      if (fail562) return Promise.reject('offline');
      if (cmd === 'chartering_counterparts') return Promise.resolve({ items: list, observed_from: '2026-11-25', signals: 17 });
      if (cmd === 'chartering_counterpart') return Promise.resolve({ counterpart: dossier });
      if (cmd === 'chartering_open_mail') { mails.push(args.mail); return Promise.resolve(); }
      return Promise.reject('unknown ' + cmd);
    },
  };
  vm.createContext(box);
  vm.runInContext(html.slice(a, b), box);
  // the inner containers exist once the screen has drawn them
  const draw = () => { ['chcp-list', 'chcp-count', 'chcp-filters', 'chcp-dossier'].forEach((id) => { if (node('chcp-root').innerHTML.includes('id="' + id + '"')) node(id); else delete els[id]; }); };
  const run562 = (code) => { const out = vm.runInContext(code, box); draw(); return out; };
  ok(run562('charteringCounterpartsHtml()').includes('data-qa="chartering-counterparts"'), 'case 562: the screen has its own container');
  run562('charteringCounterpartsMount()'); await tick(); draw(); run562('chCpScreen()');
  ok(same(asked[0], ['chartering_counterparts', undefined]), 'case 562: opening the screen reads the publishers through its own native command');
  let page = node('chcp-root').innerHTML;
  ok(page.includes('Calm Shipping') && page.includes('Noisy &lt;b&gt;Brokers&lt;/b&gt;') && !page.includes('<b>Brokers'), 'case 562: the list shows every publisher by name, and a name from a letter stays text');
  ok(page.indexOf('Noisy') < page.indexOf('Calm Shipping'), 'case 562: the freshest publisher stands first');
  ok(/data-qa="chcp-flag-spammer"[\s\S]*data-qa="chcp-flag-stale_lister"/.test(page) && page.includes('title="Repeats"'), 'case 562: a publisher carries the marks of its behaviour, the codes of the old module');
  ok(/data-qa="chcp-row-rating">3\.0</.test(page) && /class="chcp-rating none" data-qa="chcp-row-rating">–</.test(page), 'case 562: a rating next to the name; a publisher with few signals has none');
  ok(page.includes('cargo 0 · tonnage 3') && page.includes('noisy.test'), 'case 562: with the domain and the counts of cargo and tonnage signals — the columns of the old module');
  run562("chCpSet('sort','rating')");
  ok(node('chcp-list').innerHTML.indexOf('Calm Shipping') < node('chcp-list').innerHTML.indexOf('Noisy'), 'case 562: publishers are compared: the list sorts by rating');
  run562("chCpSet('side','tonnage')");
  ok(node('chcp-list').innerHTML.includes('Noisy') && !node('chcp-list').innerHTML.includes('Calm Shipping') && node('chcp-count').textContent === '1', 'case 562: the side filter of the old module: cargo, tonnage, both');
  run562("chCpSet('side','')"); run562("chCpSearch({value:'fresh'})");
  ok(node('chcp-list').innerHTML.includes('Fresh Co') && !node('chcp-list').innerHTML.includes('Noisy'), 'case 562: the search finds by company or domain');
  run562("chCpSearch({value:''})");
  asked.length = 0;
  run562("chCpOpen('noisy.test')"); await tick(); draw();
  ok(same(asked, [['chartering_counterpart', { key: 'noisy.test' }]]), 'case 562: a row opens the dossier of that publisher');
  const card = node('chcp-dossier').innerHTML;
  ok(card.includes('data-qa="chcp-score"><strong>3.0</strong>') && card.includes('5.0 − 1.5 Repeats − 0.5 Long-running = 3.0') && card.includes('place 2 of 2'),
    'case 562: the dossier explains the rating: what each mark took, and the place among the rated publishers');
  ok(card.includes('7 of 10 signals repeat an announcement already sent') && /MV TRADER OPEN MARMARA<\/strong><br><small>8 times · 2026-11-25 – 2026-12-02/.test(card),
    'case 562: every mark is explained on examples from the publisher\'s own signals');
  ok(card.includes('since 2026-11-25'), 'case 562: and says what the rating is counted from');
  ok(card.includes('data-to="ops@noisy.test"') && card.includes('href="tel:+905321234567"') && card.includes('Marmara') && card.includes('2026-12-02 08:00 UTC'), 'case 562: contacts, places and the latest signals with the time zone named');
  run562("chCpMail('ops@noisy.test')");
  ok(same(mails, [{ to: 'ops@noisy.test', subject: '', body: '' }]), 'case 562: an address opens a letter in the user\'s own mail program');
  // phone: one of the two at a time
  phone = true; run562('charteringCounterpartsMount()'); await tick(); draw(); run562('chCpScreen()');
  ok(node('chcp-root').innerHTML.includes('id="chcp-list"') && !node('chcp-root').innerHTML.includes('id="chcp-dossier"'), 'case 562: on a phone the list stands alone');
  run562("chCpOpen('noisy.test')"); await tick(); draw(); run562('chCpRenderDossier()');
  ok(!node('chcp-root').innerHTML.includes('id="chcp-list"') && node('chcp-dossier').innerHTML.includes('data-qa="chcp-back"'), 'case 562: and the dossier opens on its own screen with the way back');
  run562('chCpBack()');
  ok(node('chcp-root').innerHTML.includes('id="chcp-list"'), 'case 562: back returns to the list');
  // no connection: said in words, nothing invented
  phone = false; fail562 = true; run562('chCp.items=null'); run562('charteringCounterpartsMount()'); await tick(); draw(); run562('chCpScreen()');
  ok(node('chcp-root').innerHTML.includes('data-qa="chcp-failed"'), 'case 562: with no connection the screen says so');
  // the tile and the native side
  ok(/if\(x\.id!=='contacts'\)return x;\s*return \{id:'counterparties',home:true/.test(html) && html.includes("if(id==='counterparties'){ roleShowModule('counterparties'); charteringRailMark(id); return; }"),
    'case 562: the tile stands where «Contacts» stood — third, between «Mail» and «Cargo» — and opens the screen');
  ok(/\{k:'counterparties',among:'chartering',ru:'Контрагенты',en:'Counterparties'\}/.test(html) && (html.match(/if\(m\.among\)return;/g) || []).length === 2, 'case 562: and is not drawn a second time among the role modules');
  ok(['chartering_counterparts', 'chartering_counterpart'].every((c) => lib.includes('chartering::' + c + ',')) && /counterparts\/profile\?key=\{\}/.test(rust) && rust.includes('percent_encode(key.trim())'),
    'case 562: both requests are native commands; the key goes into the address encoded');
}

// ---- case 960 (CONTRACT v1.21): the pulse says when the source of the market was checked, and since when it stands ----
{
  const js = read('dist', 'skipi-chartering.js');
  ok(/state\.source = res\.source && \/\^\(ok\|delayed\)\$\/\.test\(res\.source\.state\) \? res\.source : null;/.test(js)
    && /data-qa="pulse-delayed"/.test(js) && /data-qa="pulse-updated"/.test(js) && /'Updates delayed', 'Обновление задерживается'/.test(js),
    '960: module 1.21.0 — «Updated HH:MM» by the last check of the source, «Updates delayed since …» instead of the hourly zero');
  ok(/pub async fn chartering_pulse\(state: State<'_, AppState>\) -> Result<Value, String>/.test(rust),
    '960: the pulse reaches the module as the server gives it — `source` needs no native change');
}

// ---- case 914 (module 1.22.1): «Original text» of a market record highlights the lines about the opened record ----
{
  const js = read('dist', 'skipi-chartering.js'), css = read('dist', 'skipi-chartering.css');
  ok(/function fragmentOf\(text, x, kind\)/.test(js) && /var FRAG_SPAN = 8;/.test(js) && /if \(!grew \|\| k < 2\) continue;/.test(js) && /enquiryHtml\(c, 'cargo'\)/.test(js) && /enquiryHtml\(p, 'pos'\)/.test(js)
    && /data-qa="shared-frag"/.test(js) && /placeMap\(\); placeFragment\(\);/.test(js) && /similar parts of the text are highlighted - check which one is this record\./.test(js)
    && /\.scm-frag\{/.test(css) && /\.scm-frag-ask\{/.test(css),
    '914: module 1.22.1 — the lines of the original text about the opened record are highlighted (two signs at least, never one word), several likely places are all marked to check');
}

// ---- case 938 (module 1.21.3): a match is counted in three groups; candidates are not called suitable in bulk ----
{
  const js = read('dist', 'skipi-chartering.js');
  ok(/data-qa="suit-counts-' \+ side/.test(js) && /'Passed the checks: ', 'Прошли проверку: '/.test(js) && /'To confirm: ', 'Уточнить: '/.test(js) && /'Excluded: ', 'Исключены: '/.test(js)
    && !/suitable ' \+ what/.test(js) && /In the whole match — /.test(js),
    '938: module 1.21.3 — «Passed the checks · To confirm · Excluded» above a match, no «N of M suitable»');
}

// ---- case 939 (module 1.21.2): a ship whose dates end before they start says «Dates to confirm» in the Fleet ----
{
  const js = read('dist', 'skipi-chartering.js');
  ok(/function posStateWord\(p\) \{ return datesOdd\(p\) \? posOddWord\(\) : posStale\(p\)/.test(js) && /'Dates to confirm', 'Даты уточнить'/.test(js)
    && /data-qa="pos-state-' \+ esc\(p\.id\)/.test(js),
    '939: module 1.21.2 — the row of the Fleet names contradicting dates before the card is opened');
}

// ---- case 940 (module 1.21.1): the header of Bazar counts what the lists show — one ship is one ship, whoever sent it ----
{
  const js = read('dist', 'skipi-chartering.js');
  ok(/ships = read \? oneRowPerShip\(mp\) : null/.test(js) && /nShips = read \? ships\.length : n\(p\.positions\)/.test(js)
    && /publications received: /.test(js) && /data-qa="pulse-counts"' \+ \(made \? ' title="'/.test(js),
    '940: module 1.21.1 — the ships of the header are the rows of the Fleet, and the title says what the numbers are made of');
}

// ---- case 886 (CONTRACT v1.20): «Map» in the panel of matches — one map per opened record, moved into every new place ----
{
  const page = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  const js = read('dist', 'skipi-chartering.js');
  ok(/mapInto: charteringMapInto,/.test(page), '886: the home hands the module its map for the panel of matches');
  ok(/function splitDown|splitDown: function \(ev\)/.test(js) && /data-qa="split"/.test(js) && /deps\.mapInto\(slot, \{ kind: ask\.kind, own: ask\.own, ids: ask\.ids, open: open \}\)/.test(js),
    '886: module 1.20.0 — the bar between the panels and the place for the map');
  const into = /function charteringMapInto\(host,f\)\{[\s\S]*?\n\}/.exec(page)[0];
  const made = [], mounted = [], refocused = [];
  const box = () => { const b = { children: [], className: '', attrs: {}, setAttribute(k, v) { this.attrs[k] = v; }, innerHTML: '' }; made.push(b); return b; };
  const slot = () => { const h = { got: [], appendChild(x) { this.got.push(x); } }; return h; };
  let current = null;
  const M = { host: () => current, refocus: (f) => refocused.push(f), mount: (b, d) => { current = b; mounted.push(d); } };
  const run = new Function('window', 'document', 'chMapLoad', 'invoke', 'getUiLang', 'charteringMapPortCoords', 'logError', 'esc', 'chT',
    'var charteringEmbed=null;' + into + '; return { into: charteringMapInto, reset: function(){ charteringEmbed=null; } };');
  const w = { SkipiCharteringMap: M };
  const api = run(w, { createElement: box }, () => ({ then: (ok) => ok() }), () => null, () => 'en', () => null, () => {}, (x) => x, (ru, en) => en);
  const own = { id: 'm11' }, picks = [];
  const h1 = slot(); api.into(h1, { kind: 'cargo', own, ids: ['m21'], open: (k, id) => picks.push([k, id]) });
  ok(made.length === 1 && h1.got[0] === made[0] && mounted.length === 1 && mounted[0].embedded === true && mounted[0].focus.kind === 'cargo' && mounted[0].focus.ids.join() === 'm21',
    '886: the first place gets a new box with the map of the opened record');
  mounted[0].open('ship', 'm21');
  ok(picks.length === 1 && picks[0][0] === 'pos' && picks[0][1] === 'm21', '886: a mark of a ship opens the candidate through the module');
  const h2 = slot(); api.into(h2, { kind: 'cargo', own, ids: [], open: () => {} });
  ok(made.length === 1 && h2.got[0] === made[0] && mounted.length === 1 && refocused.length === 1 && refocused[0].ids.length === 0,
    '886: the next drawing of the same record moves the same map into the new place and hands over the matches as they stand');
  const h3 = slot(); api.into(h3, { kind: 'pos', own: { id: 'm21' }, ids: ['m11'], open: () => {} });
  ok(made.length === 2 && mounted.length === 2 && mounted[1].focus.kind === 'pos', '886: another record — the map is drawn anew');
  current = null; const h4 = slot(); api.into(h4, { kind: 'pos', own: { id: 'm21' }, ids: ['m11'], open: () => {} });
  ok(made.length === 3 && mounted.length === 3, '886: the full «Map» screen took the map in between — drawn anew, not moved');
}

// ---- case 827 (CONTRACT v1.14): after a publication the map opens on the record and its matches ----------------
{
  const page = fs.readFileSync(new URL('../dist/index.html', import.meta.url), 'utf8');
  ok(/matchMap: function\(m\)\{ charteringMatchFocus=m\|\|null; roleShowModule\('map'\); \}/.test(page), '827: the home takes what the module hands over and opens the map');
  ok(/function charteringMapMount\(\)\{\s*charteringEmbed=null;\s*var focus=charteringMatchFocus; charteringMatchFocus=null;/.test(page) && /portCoords:charteringMapPortCoords, focus:focus, back:charteringMatchBack \}\)/.test(page),
    '827: one opening of the map takes the matches; opened from the menu afterwards it is the whole market');
  const src = /function charteringMatchBack\(kind,own\)\{[\s\S]*?\n\}/.exec(page)[0];
  const went = [], openedRec = []; let timers = [];
  const C = { _state: { view: 'loading', cargoes: [{ id: 12 }], positions: [{ id: 5 }] }, open: (id) => openedRec.push(['cargo', id]), openPos: (id) => openedRec.push(['pos', id]) };
  const shownSrc = /function charteringShown\(\)\{[\s\S]*?\n\}/.exec(page)[0];
  let shell = false; const win = { SkipiChartering: C };
  const doc = { getElementById: (id) => (id === 'chartering-root' ? { querySelector: () => (shell ? {} : null) } : null) };
  const back = new Function('charteringGo', 'window', 'document', 'setTimeout', shownSrc + src + '; return charteringMatchBack;')((id) => went.push(id), win, doc, (fn) => timers.push(fn));
  back('cargo', { id: 12 });
  timers.shift()(); ok(went.join() === 'circ' && openedRec.length === 0 && timers.length === 1, '827: «Back to my cargo» goes to «My Circulations» and waits for the records');
  C._state.view = 'ready'; timers.shift()();
  ok(openedRec.length === 0 && timers.length === 1, '827: records read by the previous mount do not count - the workplace of this screen is not drawn yet');
  shell = true; timers.shift()();
  ok(JSON.stringify(openedRec) === '[["cargo",12]]', '827: and opens the published cargo');
  back('pos', { id: '5' }); timers.pop()();
  ok(JSON.stringify(openedRec[1]) === '["pos",5]', '827: a published position the same way');
  ok(/var ready=charteringShown\(\)&&list&&list\.some/.test(page), '827: «Open in Bazar» of the map waits for the drawn workplace the same way');
}

// ---- case 825 (CONTRACT v1.24): the stars of a ship in Bazar open its card in Vessel DB; «Back to Bazar» returns ----
// Owner 22.12.2026: «в Базаре внутри приложения у кораблика видно, сколько у него звёзд, и по нажатию открывается карточка
// судна»; the brief of the vessel base: «из Базара в карточку и обратно возвращаемся к тому же списку».
{
  ok(/var VERSION = '1\.32\.0'/.test(moduleJs) && /deps\.openVessel\(\{ imo: clean\(every\[i\]\.imo\), name: clean\(every\[i\]\.ship_name\), id: every\[i\]\.id, card: !!card \}\)/.test(moduleJs),
    '825: module 1.24.0 names the ship and the record the press came from');
  // case 974 (module 1.24.1): the open card of a position names DWCC on its own line
  ok(/line\('DWCC', num\(p\.dwcc\)/.test(moduleJs), '974: the shipped module shows DWCC in the open card of a position');
  ok(/openVessel: charteringOpenVessel,/.test(html) && typeof deps.openVessel === 'function', '825: the home gives the module the door to the card of a ship');
  const from = html.indexOf('var charteringBazarAsk=null, charteringFromBazar=null;'), to = html.indexOf('// Vessel DB of a chartering account (vessel-db.js hands the screen over)');
  ok(from > 0 && to > from, '825: the way from Bazar to the card and back stands next to the Vessel DB screen of the account');
  let role = true, lang = 'en';
  const went = [], inModule = [], asked = [], rows = {}, later = [], reopened = [];
  const box = vm.createContext({ String, setTimeout: (f) => later.push(f), esc: sandbox.esc, chT: (ru, en) => (lang === 'ru' ? ru : en),
    normalizeImo: (v) => (/^\d{7}$/.test(String(v || '').trim()) ? String(v).trim() : ''), charteringVesselRole: () => role,
    roleShowModule: (k) => went.push(k), chShipInModule: (section, step) => { inModule.push(section); step({ openPos: (id) => reopened.push(id) }); },
    document: { querySelector: (sel) => { asked.push(sel); return rows[sel] || null; } } });
  vm.runInContext(html.slice(from, to), box);
  const run = (code) => vm.runInContext(code, box);
  const take = () => run('charteringFromBazar=charteringBazarAsk; charteringBazarAsk=null;');     // what the screen does when it opens
  role = false; run("charteringOpenVessel({imo:'9683116',name:'An Hai 88',id:'m51'})");
  role = true; run("charteringOpenVessel({imo:'12',name:'No number',id:'m1'})"); run('charteringOpenVessel(null)');
  ok(went.length === 0 && run('charteringBazarAsk') === null, '825: another profile or a ship without a true IMO opens nothing');
  run("charteringOpenVessel({imo:'9683116',name:'An Hai <b>88</b>',id:'m51'})");
  ok(same(went, ['vessels']) && same(run('JSON.stringify(charteringBazarAsk)'), JSON.stringify({ imo: '9683116', name: 'An Hai <b>88</b>', id: 'm51', card: false })), '825: the press opens Vessel DB and leaves it the ship to show');
  ok(run('charteringBazarBackHtml(false)') === '', '825: no «Opened from Bazar» until the screen has taken the ship');
  take();
  const wide = run('charteringBazarBackHtml(false)'), phone = run('charteringBazarBackHtml(true)');
  ok(/^<div class="vdb-context" data-qa="ch-from-bazar">/.test(wide) && wide.includes('Opened from Bazar') && wide.includes('An Hai &lt;b&gt;88&lt;/b&gt;') && !wide.includes('<b>88')
    && /<button class="btn btn-accent btn-sm" type="button" data-qa="ch-back-bazar" onclick="charteringBackToBazar\(\)">Back to Bazar<\/button>/.test(wide),
    '825: above the search - «Opened from Bazar», the name of the ship as text, the button «Back to Bazar»');
  ok(phone.includes('style="min-height:44px;"') && !wide.includes('min-height'), '825: on a phone the button is tall enough for a finger');
  lang = 'ru';
  ok(run('charteringBazarBackHtml(false)').includes('Открыто из Базара') && run('charteringBazarBackHtml(false)').includes('Назад в Базар'), '825: in Russian too');
  lang = 'en';
  const row = { scrolled: null, style: {}, scrollIntoView(o) { this.scrolled = o; } };
  rows['#chartering-root [data-qa="board-pos-m51"]'] = row;
  run('charteringBackToBazar()');
  ok(same(inModule, ['bazar']) && same(asked, ['#chartering-root [data-qa="board-pos-m51"]']) && same(row.scrolled, { block: 'center' }) && !!row.style.boxShadow,
    '825: «Back to Bazar» shows Bazar again and brings the row of that record into view');
  later.forEach((f) => f());
  ok(row.style.boxShadow === '' && run('charteringFromBazar') === null && run('charteringBazarBackHtml(false)') === '', '825: the mark fades, and the next opening of Vessel DB has no «Opened from Bazar»');
  run("charteringOpenVessel({imo:'9683116',name:'',id:'m5\"] x[y'})"); take();
  ok(run('charteringBazarBackHtml(false)').includes('<div class="vdb-context-meta">IMO 9683116</div>'), '825: a ship without a name is called by its IMO');
  asked.length = 0; run('charteringBackToBazar()');
  ok(same(asked, ['#chartering-root [data-qa="board-pos-m5xy"]']), '825: the id of a record reaches the page as letters and digits only');
  run("charteringOpenVessel({imo:'9683116',name:'Own',id:12})"); take(); asked.length = 0; run('charteringBackToBazar()');
  ok(same(asked, ['#chartering-root [data-qa="board-pos-12"]']) && reopened.length === 0, '825: an own position (a number) is found the same way; a press in a row opens no card');
  run("charteringOpenVessel({imo:'9683116',name:'An Hai 88',id:'m51',card:true})"); take(); asked.length = 0; run('charteringBackToBazar()');
  ok(same(reopened, ['m51']) && asked.length === 0, '825: a press in the opened card of a position returns to that card');
  const screen = html.slice(to, html.indexOf('// [chartering-vessel-set:end]', to));
  ok(/charteringFromBazar=charteringBazarAsk; charteringBazarAsk=null;/.test(screen) && /mobileMainHtml\(charteringBazarBackHtml\(true\)\+/.test(screen)
    && /data-qa="ch-vessel-db">'\+charteringBazarBackHtml\(false\)\+chVesselSearchHtml\(false\)/.test(screen), '825: the screen takes the ship once and shows «Opened from Bazar» on a computer and on a phone');
  ok(/if\(charteringFromBazar&&typeof vesselDbRefresh==='function'\)\{ var asked=charteringFromBazar\.imo; setTimeout\(function\(\)\{ if\(charteringFromBazar&&charteringFromBazar\.imo===asked\)vesselDbRefresh\(asked\); \},80\); \}/.test(screen),
    '825: the ship is found through the same search a person would use');
}

console.log('chartering_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

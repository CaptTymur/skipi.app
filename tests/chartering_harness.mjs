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
const tiles = { 'mt-role-chartering-bazar': tile(), 'mt-role-chartering-docs': tile() };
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
ok(el.innerHTML.includes('Базар') && same(sandbox.SkipiChartering.sections().filter((x) => ['book', 'settings'].includes(x.id)).map((x) => x.label), ['Грузы', 'Настройки']), 'and draws the workplace, and names its sections, in the language of the interface');

// ---- tasks/036 (case 316): on a computer the sections stand in the home rail, the settings behind the gear ----
{
  const railDeps = sandbox.charteringDeps(); await tick();
  ok(railDeps.rail === false && typeof railDeps.onSection === 'function', 'on a computer the module is mounted without its own strip and reports its section to the home');
  const ids = sandbox.charteringRailSections().map((x) => x.id);
  ok(same(ids, ['bazar', 'mails', 'contacts', 'book', 'docs']), 'the home rail gets the sections of the workplace in the module\'s order, without «Settings», without «Fleet» and «Ports» — ships live in Vessel DB, ports in Port DB, tasks/039 and 040 — and without «Voyages», «Calculator» and «Markets», case 568 (' + ids.join(', ') + ')');
  ok(sandbox.charteringRailSections().every((x) => x.label && /^<svg viewBox="0 0 24 24"/.test(x.icon)), 'each with its label and the module\'s own mark');
  railDeps.onSection('docs');
  ok(tiles['mt-role-chartering-docs'].on.has('active') && !tiles['mt-role-chartering-bazar'].on.has('active'), 'the tile of the open section is the active one');
  // a click before the workplace is on screen opens the workplace first, then the section
  el.querySelector = () => null; shown.length = 0;
  sandbox.charteringGo('docs');
  ok(same(shown, ['chartering']) && sandbox.SkipiChartering.section() !== 'docs', 'a tile clicked from another module opens the workplace');
  sandbox.charteringMount(); await tick(); await tick(); await tick();
  ok(sandbox.SkipiChartering.section() === 'docs' && tiles['mt-role-chartering-docs'].on.has('active'), 'and then the section that was asked for');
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
  ok(phoneDeps.rail === false && sandbox.charteringRailSections().length === 5, 'on a phone the module draws no strip either: its sections are the tiles of the home screen');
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
ok(el.innerHTML.includes("openExternalUrlSafe('https://assistant.skipi.app/app/account')"), 'on a computer a button opens the Skipi account in the browser');
mobile = true; sandbox.charteringMount(); await tick(); await tick();
ok(el.innerHTML.includes('data-qa="chartering-paused"') && !el.innerHTML.includes('openExternalUrlSafe'), 'on a phone the same words, without a link out of the app');
mobile = false;

// ---- tasks/035: on an iPhone the paused page sells the subscription through the App Store ----
ok(['store_offer', 'store_purchase', 'store_restore'].every((c) => lib.includes('store::' + c + ',')), 'the store commands are registered natively');
ok(!calls.some((c) => c[0].startsWith('store_')), 'off the iPhone the paused page never asks the store');
sandbox.hostPlatform = 'ios'; mobile = true; offer = { product: null }; calls.length = 0;
sandbox.charteringMount(); await tick(); await tick(); await tick();
ok(calls.some((c) => c[0] === 'store_offer') && !el.innerHTML.includes('data-qa="chartering-store"') && el.innerHTML.includes('assistant.skipi.app'),
  'iPhone, nothing on sale: the page stays as it was');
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
ok(same(Object.keys(api).sort(), ['addEvent', 'get', 'items', 'list', 'market', 'positions', 'removeCargo', 'removeItem', 'removePair', 'removePosition',
  'saveCargo', 'saveItem', 'savePair', 'savePosition']), 'deps.api has exactly the methods of CONTRACT.md (v0.5 plus the shared market of v1.3)');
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

console.log('chartering_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

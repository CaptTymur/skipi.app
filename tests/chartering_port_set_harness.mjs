// Chartering set of a port in Port DB — tasks/040 (case 328; the rule of tasks/039, cases 329 and 337).
//
// Owner, 29.11.2026: only one module of ports stays (ours), with the useful structure of a chartering port record;
// «следующее можно тоже самое сделать с портами».
// A chartering account has one place about ports — Port DB: the port of the shared UN/LOCODE list and under it
// the account's own chartering set, kept in the records the module reads (`items/ports`). No «Ports» tile of the module.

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

const html = read('dist', 'index.html');
const moduleJs = read('dist', 'skipi-chartering.js');
const start = html.indexOf('// [chartering-vessel-set:begin]');
const end = html.indexOf('// [chartering-port-set:end]');
ok(start > 0 && end > start && html.indexOf('// [chartering-port-set:begin]') > start, 'the block was located in dist/index.html');
// Case 979 (owner 23.12.2026): no shipped file names the third-party service, in any spelling or letter case.
const thirdParty = new RegExp(['ship', 'ne?xt|', '\u0448\u0438\u043f', '\u043d\u0435?\u043a\u0441\u0442'].join(''), 'i');
ok(fs.readdirSync(path.join(ROOT, 'dist')).filter((f) => /\.(html|js|css|json)$/.test(f)).every((f) => !thirdParty.test(read('dist', f))),
    '979: no file of dist names the third-party service');

// ---- a fake page over the real Port DB screen and the real port list ----------
const els = {};
const el = (id) => (els[id] = els[id] || { id, innerHTML: '', value: '', checked: false, scrollIntoView() {} });
const calls = [], toasts = [];
let store = [{ id: 4, name: 'Old Anchorage', max_draft: '7.5', secret_field: 'kept' }];
let nextId = 20, refuse = '';
const rootEl = { innerHTML: '', isConnected: true, scrollIntoView() {} };
const sandbox = {
  console, Intl, Promise, Date, Object, String, setTimeout,
  currentAccountType: 'broker',
  getUiLang: () => 'ru',
  showToast: (t, kind) => toasts.push([t, kind || '']),
  esc: (v) => String(v || '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'),
  escAttr: (v) => String(v || '').replace(/[&<>"']/g, (c) => '&#' + c.charCodeAt(0) + ';'),
  normalizeImo: (v) => { const d = String(v || '').replace(/\D/g, ''); return d.length === 7 ? d : ''; },
  shouldUseMobileShell: () => false,
  document: {
    head: { appendChild(s) { vm.runInContext(read('dist', 'skipi-ports.data.js'), ctx); s.onload(); } },
    createElement: () => ({}),
    getElementById: (id) => {
      if (id === 'pdb-results') return rootEl.innerHTML.includes('id="pdb-results"') ? el(id) : null;
      if (/^ch-(port-set|port-own|my-ports)$/.test(id)) return rootEl.innerHTML.includes('id="' + id + '"') || el('ch-port-own').innerHTML.includes('id="' + id + '"') ? el(id) : null;
      return id in els || /^chp-/.test(id) ? el(id) : null;
    },
  },
  invoke: (cmd, args) => {
    calls.push([cmd, JSON.parse(JSON.stringify(args || {}))]);
    if (cmd.startsWith('port_')) return Promise.resolve(cmd === 'port_ratings' ? { ratings: {} } : { rating: null, reviews: [], mine: null });
    if (refuse) return Promise.reject(refuse);
    if (cmd === 'chartering_items') return Promise.resolve({ items: store.slice() });
    if (cmd === 'chartering_item_save') {
      const b = args.body; let item = store.find((x) => x.id === b.id);
      if (!item) { item = { id: nextId++ }; store.push(item); }
      Object.assign(item, b);
      return Promise.resolve({ item, items: store.slice() });
    }
    if (cmd === 'chartering_item_remove') { store = store.filter((x) => x.id !== args.itemId); return Promise.resolve({ items: store.slice() }); }
    return Promise.reject('unknown ' + cmd);
  },
};
sandbox.window = sandbox; sandbox.globalThis = sandbox;
const ctx = vm.createContext(sandbox);
vm.runInContext(read('dist', 'skipi-ports.js'), ctx);
vm.runInContext(read('dist', 'port-db.js'), ctx);
vm.runInContext(html.slice(start, end), ctx);
const run = (code) => vm.runInContext(code, ctx);
const fields = () => run('CH_PORT_GROUPS.reduce(function(a,g){ return a.concat(g.fields.map(function(f){ return f[0]; })); },[])');
// case 733: the home hands the screen the profile, the one tab rail and the chartering tabs, tiles and button of a port
vm.runInContext((html.match(/\/\/ \[skipi-rail:begin\][\s\S]*?\/\/ \[skipi-rail:end\]/) || [''])[0], ctx);
// Case 967: the screen opens on the map; these checks are about the list and the card, so they start from «Ports».
const mount = () => { run('SkipiPortDb.mount')(rootEl, { invoke: sandbox.invoke, lang: sandbox.getUiLang, toast: sandbox.showToast, portExtra: run('charteringPortBlock'), listExtra: run('charteringPortList'),
  profile: () => (sandbox.currentAccountType === 'broker' ? 'chartering' : sandbox.currentAccountType === 'crewing' ? 'crewing' : 'seafarer'), rail: run('skipiRailHtml'),
  portTabs: run('charteringPortTabs'), portTiles: run('charteringPortTiles'), portAction: run('charteringPortAction'), portActionRun: run('charteringPortActionRun') }); if (run('SkipiPortDb._pm.screen') === 'map') run('SkipiPortDb.view')('port'); };
const railTabs = () => (rootEl.innerHTML.match(/data-rail-tab="[a-z_]+" aria-selected="(?:true|false)"/g) || []).map((m) => m.replace(/data-rail-tab="([a-z_]+)" aria-selected="(true|false)"/, (a, k, on) => k + (on === 'true' ? '*' : '')));

// ---- the structure taken from the module's port record ------------------------
{
  const keys = new Set();
  const lines = moduleJs.split('\n');
  for (let i = 0; i < lines.length; i += 1) {
    const first = /^\s*ports: \{ en: 'Ports'/.test(lines[i]), push = /^\s*KINDS\.ports\.fields\.push\(/.test(lines[i]);
    if (!first && !push) continue;
    let text = lines[i];
    while (!(first ? /cols:/.test(text) : /\);\s*$/.test(lines[i])) && i + 1 < lines.length) { i += 1; text += '\n' + lines[i]; }
    for (const m of (first ? text.split('cols:')[0] : text).matchAll(/\['([a-z_]+)',\s*'[^']*',\s*'[^']*',\s*\{/g)) keys.add(m[1]);
  }
  if (/KINDS\[k\]\.fields\.push\(\['tags',/.test(moduleJs)) keys.add('tags');
  const mine = fields();
  ok(keys.size >= 15 && keys.has('name') && keys.has('berths') && keys.has('tags'), 'the port record of the pinned module was read (' + keys.size + ' fields)');
  const missing = [...keys].filter((k) => !mine.includes(k));
  ok(missing.length === 0, 'the chartering set in Port DB has every field of the module\'s port record' + (missing.length ? ' — missing: ' + missing.join(', ') : ''));
  ok(new Set(mine).size === mine.length && mine.every((k) => keys.has(k)), 'and no field of its own or twice: the module reads the same record');
  const areas = moduleJs.match(/var AREAS = (\[\[[\s\S]*?\]\]);/);
  const theirs = areas ? [...areas[1].matchAll(/\['([a-z0-9_]+)',/g)].map((m) => m[1]) : [];
  ok(theirs.length > 20 && same(theirs, run('CH_PORT_AREAS.map(function(a){ return a[0]; })')), 'the trading areas are the module\'s areas (' + theirs.length + ')');
}

// ---- one place about ports ------------------------------------------------------
ok(/x\.id!=='settings'&&x\.id!=='ships'&&x\.id!=='ports'/.test(html), 'the home rail and the phone home screen get no «Ports» tile of the module');
ok(/\{k:'ports',view:'ports',ru:'База портов',en:'Port DB'\}/.test(html), 'the «Port DB» tile of a chartering account opens the port base, not a «coming soon» page');
ok(/if\(roleModules\(\)\)\{[\s\S]{0,400}if\(mobileView==='ports'\)return renderMobilePorts\(\);[\s\S]{0,200}mobileView='home';/.test(html), 'on a phone the tile opens the port base for a role account too');
ok(html.includes('portExtra: charteringPortBlock, listExtra: charteringPortList') && html.includes('portTabs: charteringPortTabs, portTiles: charteringPortTiles, portAction: charteringPortAction, portActionRun: charteringPortActionRun'), 'the home hands the chartering block, tabs, tiles and button to the Port DB screen');

// ---- other profiles see nothing of it -------------------------------------------
sandbox.currentAccountType = '';
ok(run("charteringPortBlock({code:'NLRTM',name:'Rotterdam'},'Netherlands')") === '' && run('charteringPortList()') === '' && run('charteringPortTabs().length') === 0 && run("charteringPortTiles({code:'NLRTM'}).length") === 0 && run("charteringPortAction({code:'NLRTM'})") === '', 'a seafarer gets no chartering block, tabs, tiles or button and no «My ports»');
mount(); await tick();
ok(!rootEl.innerHTML.includes('ch-my-ports') && rootEl.innerHTML.includes('data-qa="port-db"'), 'and the Port DB screen of a seafarer is as it was');
sandbox.currentAccountType = 'broker';

// ---- the list: «My ports» ---------------------------------------------------------
calls.length = 0; mount(); await tick(); await tick();
ok(rootEl.innerHTML.includes('id="ch-my-ports"') && calls.some((c) => c[0] === 'chartering_items' && c[1].kind === 'ports'), 'the list of a chartering account carries «My ports», read from the account\'s port records');
ok(el('ch-my-ports').innerHTML.includes('Old Anchorage') && el('ch-my-ports').innerHTML.includes('без кода UN/LOCODE'), 'a record kept by the module\'s former «Ports» is in the list, marked as having no code');

// ---- case 719: a port opens with «Loading the reviews…», never with a false «Reviews are not available» ----
{
  const regularInvoke = sandbox.invoke;
  let finishReviews;
  sandbox.invoke = (cmd, args) => cmd === 'port_reviews_list'
    ? new Promise((resolve) => { finishReviews = resolve; })
    : regularInvoke(cmd, args);
  // a seafarer: the first tab of his card carries the state of the reviews
  sandbox.currentAccountType = '';
  mount();
  run("SkipiPortDb.open('UAIZM')");
  const loading = () => rootEl.innerHTML.includes('Загружаю отзывы') && !rootEl.innerHTML.includes('port-feedback-off');
  ok(loading(), 'case 719: the port opens with its reviews loading from the first frame');
  await tick();
  ok(loading(), 'case 719: reviews still on their way are not a connection error');
  mount();
  ok(loading(), 'case 719: the same when the screen is opened again on that port');
  // a chartering account: its private panel stands while the reviews load, and the Reviews tab says «loading»
  sandbox.currentAccountType = 'broker';
  mount();
  ok(rootEl.innerHTML.includes('id="ch-port-set"') && !rootEl.innerHTML.includes('port-feedback-off'), 'case 719: the private panel of a chartering account is there while the reviews load');
  finishReviews({ rating: null, reviews: [] });
  await tick();
  ok(!rootEl.innerHTML.includes('Загружаю отзывы') && !rootEl.innerHTML.includes('port-feedback-off') && rootEl.innerHTML.includes('id="ch-port-set"'),
    'case 719: an empty answer is an ordinary card without reviews, not an error');
  run('SkipiPortDb.back()');
  sandbox.invoke = regularInvoke;
  mount();
  await tick();
}

// ---- a port of the list: add it with the list's data ------------------------------
run("SkipiPortDb.open('NLRTM')"); await tick(); await tick();
ok(rootEl.innerHTML.includes('data-qa="port-page"') && /data-qa="port-pane-limits"><div class="pdb-block chs" id="ch-port-set"/.test(rootEl.innerHTML) && JSON.stringify(railTabs()) === '["limits*","berths","costs","overview","reviews"]'
  && rootEl.innerHTML.includes('>Ограничения<') && rootEl.innerHTML.includes('>Причалы<') && rootEl.innerHTML.includes('>Расходы и заметки<') && !rootEl.innerHTML.includes('data-qa="port-reviews"'),
  'the page of a port carries the chartering block (case 733: as the first tabs of the card — Restrictions · Berths · Costs and notes; the reviews are a tab after them)');
ok(!rootEl.innerHTML.includes('data-qa="port-tiles"') && /data-qa="port-own-action"[^>]*>Добавить в мои порты</.test(rootEl.innerHTML), 'case 733: a port not yet kept has no tiles; the first button of the card offers to add it');
run('SkipiPortDb.act()'); await tick();
ok(el('ch-port-set').innerHTML.includes('data-qa="ch-port-form"'), 'case 733: that button opens the form of the set');
run('chPortCancel()');
ok(el('ch-port-set').innerHTML.includes('data-qa="ch-port-add"') && el('ch-port-set').innerHTML.includes('только ваш аккаунт'), 'a port not yet kept offers «Add to my ports» and says who sees the data');
run('chPortEdit()');
const form = el('ch-port-set').innerHTML;
ok(form.includes('id="chp-f-name" type="text" value="Rotterdam"') && form.includes('id="chp-f-locode" type="text" value="NL RTM"') && /id="chp-f-country" type="text" value="(Нидерланды|Netherlands)"/.test(form)
  && form.includes('id="chp-f-berths"') && form.includes('<option value="nwe">Северо-Западная Европа</option>'), 'the form opens filled from the port list, with the chartering fields to add');
const fill = (values) => { for (const k of fields()) el('chp-f-' + k).value = ''; Object.entries(values).forEach(([k, v]) => { el('chp-f-' + k).value = v; }); };
fill({ locode: 'NL RTM' });
calls.length = 0; toasts.length = 0; run('chPortSave()'); await tick();
ok(calls.length === 0 && toasts.length === 1 && toasts[0][1] === 'warn', 'a port with no name is refused before anything is sent');
fill({ name: 'Rotterdam', locode: 'NL RTM', country: 'Netherlands', area: 'nwe', max_draft: '22.5', berths: 'EMO: coal, 1200 m, 23 m', tags: 'coal, deep' });
run('chPortSave()'); await tick(); await tick();
const saved = calls.find((c) => c[0] === 'chartering_item_save');
ok(saved && saved[1].kind === 'ports' && saved[1].body.id === undefined && saved[1].body.locode === 'NL RTM' && saved[1].body.area === 'nwe' && saved[1].body.max_draft === '22.5',
  'the set is saved as the account\'s port record');
ok(el('ch-port-set').innerHTML.includes('data-qa="ch-port-edit"') && el('ch-port-set').innerHTML.includes('22.5') && el('ch-port-set').innerHTML.includes('Северо-Западная Европа') && !el('ch-port-set').innerHTML.includes('ch-port-form'),
  'after the save the block shows what is kept, the area by its name');
// ---- case 733: the tiles, the button and the tabs follow the account's set --------------------
ok(/data-qa="port-tiles"[\s\S]*?Макс\. осадка<[\s\S]*?>22\.5 м<[\s\S]*?ваши данные</.test(rootEl.innerHTML) && (rootEl.innerHTML.match(/class="pdb-tile"/g) || []).length === 1 && /data-qa="port-own-action"[^>]*>Изменить данные</.test(rootEl.innerHTML),
  'case 733: after the save the card shows a tile for what is filled in — the max draft — and the button reads «Изменить данные»');
ok(!el('ch-port-set').innerHTML.includes('EMO: coal') && !el('ch-port-set').innerHTML.includes('coal, deep') && !el('ch-port-set').innerHTML.includes('chs-group'), 'case 733: the Restrictions tab shows its own fields only, without the headings of the form');
run("SkipiPortDb.tab('berths')"); await tick();
ok(JSON.stringify(railTabs()) === '["limits","berths*","costs","overview","reviews"]' && el('ch-port-set').innerHTML.includes('EMO: coal, 1200 m, 23 m') && !el('ch-port-set').innerHTML.includes('22.5') && el('ch-port-set').innerHTML.includes('data-qa="ch-port-edit"'), 'case 733: the Berths tab shows the berths, and the set can be edited from any of its tabs');
run("SkipiPortDb.tab('costs')"); await tick();
ok(el('ch-port-set').innerHTML.includes('coal, deep') && !el('ch-port-set').innerHTML.includes('EMO: coal'), 'case 733: the Costs and notes tab shows the tags, the costs and the note');
run("SkipiPortDb.tab('overview')"); await tick();
ok(/data-qa="port-pane-overview"[\s\S]*?NL RTM/.test(rootEl.innerHTML) && !rootEl.innerHTML.includes('id="ch-port-set"') && rootEl.innerHTML.includes('data-qa="port-tiles"'), 'case 733: Overview is the port of the list; the tiles stay above every tab');
run('SkipiPortDb.act()'); await tick();
ok(JSON.stringify(railTabs()) === '["limits*","berths","costs","overview","reviews"]' && el('ch-port-set').innerHTML.includes('data-qa="ch-port-form"') && el('ch-port-set').innerHTML.includes('id="chp-f-berths"'), 'case 733: «Изменить данные» opens the whole form on the first tab of the set');
run('chPortCancel()');

// ---- typed values survive a redraw of the screen; found again by the code ----------
run('SkipiPortDb.stars(4)'); await tick();
ok(el('ch-port-set').innerHTML.includes('22.5'), 'a redraw of the port page (a star of a review) keeps the block');
run('SkipiPortDb.back()'); await tick(); await tick();
ok(el('ch-my-ports').innerHTML.includes('Rotterdam') && el('ch-my-ports').innerHTML.includes('NL RTM'), 'back in the list the port is in «My ports»');
calls.length = 0; run("charteringOpenPort('20')"); await tick(); await tick();
ok(rootEl.innerHTML.includes('data-qa="port-page"') && el('ch-port-set').innerHTML.includes('22.5'), 'opened from «My ports» it shows the page of the port with the account\'s set: the code ties them');

// ---- a record of the former «Ports», without a code --------------------------------
run('SkipiPortDb.back()'); await tick(); await tick();
run("charteringOpenPort('4')"); await tick();
ok(rootEl.innerHTML.includes('data-qa="port-db"') && el('ch-port-own').innerHTML.includes('Old Anchorage') && el('ch-port-set').innerHTML.includes('7.5'), 'a record with no code opens in the list as the account\'s set alone');
run('chPortEdit()'); fill({ name: 'Old Anchorage', max_draft: '8.0' }); calls.length = 0; run('chPortSave()'); await tick();
const patched = calls.find((c) => c[0] === 'chartering_item_save');
ok(patched && patched[1].body.id === 4 && patched[1].body.max_draft === '8.0' && !('secret_field' in patched[1].body) && store.find((x) => x.id === 4).secret_field === 'kept',
  'a change goes to the same record, and a field the form does not know is neither sent nor lost');

// ---- a refused save keeps what was typed; removal asks first ------------------------
run('chPortEdit()'); fill({ name: 'Old Anchorage', max_draft: '8.2' }); refuse = 'offline'; toasts.length = 0; run('chPortSave()'); await tick();
ok(toasts.length === 1 && toasts[0][1] === 'warn' && run('chPortCtx.form.max_draft') === '8.2' && store.find((x) => x.id === 4).max_draft === '8.0', 'with no connection the user is told and the typed values stay in the form');
refuse = ''; run('chPortCancel()');
calls.length = 0; run('chPortAskRemove()');
ok(calls.length === 0 && el('ch-port-set').innerHTML.includes('data-qa="ch-port-remove-yes"'), 'removal asks first');
run('chPortRemove(true)'); await tick();
ok(same(calls, [['chartering_item_remove', { kind: 'ports', itemId: 4 }]]) && !el('ch-my-ports').innerHTML.includes('Old Anchorage') && el('ch-port-own').innerHTML === '', 'and then removes the account\'s record');

// ---- Case 727 (smoke 11.12.2026, Pixel 7): the system Back from a port card returns to the results ----------------
{
  run("SkipiPortDb.back()"); await tick(); await tick();
  run("SkipiPortDb.search('Izmail')"); await tick();
  run("SkipiPortDb.open('UAIZM')"); await tick(); await tick();
  ok(typeof run('SkipiPortDb.current') === 'function' && run('SkipiPortDb.current()') === 'UAIZM', '727: the screen tells which port card is open');
  const i = html.indexOf('function mobileInViewBack(){'), j = html.indexOf('\n}\n', i);
  ok(i > 0 && j > i, '727: the in-screen Back step was located in dist/index.html');
  const box = { window: { SkipiPortDb: run('SkipiPortDb') }, mobileView: 'ports', mobileExperienceWizardState: null, mobileExperienceBack() { box.wizardBack = true; } };
  vm.createContext(box);
  vm.runInContext(i > 0 ? html.slice(i, j + 2) : '', box);
  const took = vm.runInContext('mobileInViewBack()', box); await tick(); await tick();
  ok(took === true && run('SkipiPortDb.current()') === null && rootEl.innerHTML.includes('UAIZM') && /value="Izmail"/.test(rootEl.innerHTML),
    '727: Back from the UAIZM card returns to the results of «Izmail» with the UAIZM row, as the arrow of the card does');
  ok(vm.runInContext('mobileInViewBack()', box) === false, '727: on the results the step is not taken — Back leaves the screen as before');
  ok(/if\(!_mobileNavPopping&&_mobileNavStack\[_mobileNavStack\.length-1\]===mobileView&&mobileInViewBack\(\)\)\{\s*try\{window\.history\.pushState\(\{skipiMobileNav:mobileView\},''\);\}catch\(e\)\{\}\s*return;\s*\}/.test(html),
    '727: the system Back takes the in-screen step first and puts the screen entry back');
}

console.log('chartering_port_set_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

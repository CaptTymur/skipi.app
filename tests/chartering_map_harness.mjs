// «Map» of the chartering profile — case 565.
//
// Owner, 05.12.2026: «Найди существующий модуль „Карта“ в старом Skipi Broker и перенеси его в профиль „Фрахтование“.
// Добавь плитку „Карта“ на главный экран профиля. Проверь, что из плитки открывается карта и её существующие функции
// работают». The module is dist/chartering-map.js (carried over from skipi-broker dist/map.js) with Leaflet and the
// outline of the world; the data is the Skipi market the home hands over.

import fs from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import crypto from 'node:crypto';
import { fileURLToPath } from 'node:url';

const ROOT = path.join(path.dirname(fileURLToPath(import.meta.url)), '..');
const read = (...p) => fs.readFileSync(path.join(ROOT, ...p), 'utf8');
let pass = 0, fail = 0;
function ok(cond, msg) { if (cond) { pass += 1; console.log('  ✓ ' + msg); } else { fail += 1; console.error('  ✗ ' + msg); } }
const tick = async () => { for (let i = 0; i < 4; i++) await new Promise((r) => setTimeout(r, 0)); };
const same = (a, b) => JSON.stringify(a) === JSON.stringify(b);

const html = read('dist', 'index.html');
const code = read('dist', 'chartering-map.js');

// ---- the files that travel with it ---------------------------------------------------------
ok(read('dist', 'leaflet', 'leaflet.js').startsWith('/* @preserve\n * Leaflet 1.9.4'), 'Leaflet 1.9.4 is bundled (no network at run time)');
ok(crypto.createHash('sha256').update(fs.readFileSync(path.join(ROOT, 'dist', 'leaflet', 'leaflet.js'))).digest('hex') === 'db49d009c841f5ca34a888c96511ae936fd9f5533e90d8b2c4d57596f4e5641a',
  'and is byte-for-byte the file of the old Skipi Broker');
ok(JSON.parse(read('dist', 'leaflet', 'world.geojson')).features.length > 100, 'the outline of the world is bundled: the map asks for no tiles');
{
  // owner 18.12.2026: the outline was too coarse (1:110m, some 10 thousand points) — it is drawn from 1:10m now
  const text = read('dist', 'leaflet', 'world.geojson'), world = JSON.parse(text);
  let points = 0; const walk = (c) => { if (typeof c[0] === 'number') points++; else c.forEach(walk); };
  world.features.forEach((f) => walk(f.geometry.coordinates));
  ok(points > 100000 && text.length < 3000000 && world.features.every((f) => f.geometry.type === 'MultiPolygon' && typeof f.properties.n === 'string'),
    'the outline is detailed (' + points + ' points) and stays under 3 MB, in the same form: country polygons with a name');
}
ok(!/https?:\/\//.test(code.replace(/\/\/.*$/gm, '')) && !/tile\.openstreetmap|L\.tileLayer/.test(code), 'the module names no outside address and draws no tile layer');
ok(!/XMLHttpRequest|invoke\(|Authorization/.test(code) && (code.match(/fetch\(/g) || []).length === 1 && code.includes("fetch('leaflet/world.geojson')"), 'its only request is the bundled outline; the market comes from the home');

// ---- the module without a browser: the list, the filters, the three modes ----------------------
const els = {};
const node = (id) => (els[id] = els[id] || { id, innerHTML: '', textContent: '', value: '', style: {}, classList: { toggle() {}, remove() {} } });
const rootEl = { innerHTML: '' };
const now = Date.now(), ago = (h) => new Date(now - h * 3600000).toISOString().slice(0, 16);
const market = {
  cargoes: [
    { id: 'm1', ref: 'SK-M-0001', cargo_name: 'Wheat', qty_min: '6800', unit: 'mt', load_port: 'Constanta', discharge_port: 'Alexandria', listed_at: ago(2) },
    { id: 'm2', ref: 'SK-M-0002', cargo_name: 'Wheat', qty_min: '5000', unit: 'mt', load_port: 'Constanta', discharge_port: 'Alexandria', listed_at: ago(30) },
    { id: 'm3', ref: 'SK-M-0003', cargo_name: 'Steel coils', qty_min: '3000', unit: 'mt', load_port: 'Nowhereville', discharge_port: 'Alexandria', listed_at: ago(3) },
    { id: 'm4', ref: 'SK-M-0004', cargo_name: 'Urea <b>', qty_min: '4000', unit: 'mt', load_port: 'Smallport', load_country: 'RO', discharge_port: 'Elsewhere', listed_at: ago(80) }],
  positions: [
    { id: 'm7', ship_name: 'TRADER', dwt: '7200', open_place: 'Marmara', listed_at: ago(5) },
    { id: 'm8', ship_name: 'NORD', dwt: '5000', open_place: 'East Med', listed_at: ago(50) },
    { id: 'm9', ship_name: 'GHOST', open_place: 'Atlantis', listed_at: ago(1) }] };
const opened = [], asked = [];
let refuse = false;
const sandbox = { console, Promise, Date, JSON, Math, Number, String, Object, Array, isFinite, parseInt, setTimeout,
  document: { getElementById: (id) => (rootEl.innerHTML.includes('id="' + id + '"') ? node(id) : null), documentElement: { getAttribute: () => 'light' } } };
sandbox.window = sandbox;
vm.createContext(sandbox);
vm.runInContext(code, sandbox);
const M = sandbox.SkipiCharteringMap;
const deps = { lang: () => 'en', market: () => (refuse ? Promise.reject('offline') : Promise.resolve(market)), open: (kind, id) => opened.push([kind, id]),
  portCoords: (name, country) => { asked.push([name, country]); return name === 'Smallport' && country === 'RO' ? [44.1, 28.6] : null; } };
M.mount(rootEl, deps); await tick();
const list = () => node('chmap-list').innerHTML, count = () => node('chmap-count').textContent;

ok(!rootEl.innerHTML.includes('data-qa="chmap-mode-') && !rootEl.innerHTML.includes('chmap-tabs') && rootEl.innerHTML.includes('data-qa="chmap-show-cargo"') && rootEl.innerHTML.includes('data-qa="chmap-show-ships"'),
  'the panel has no Flows and Timeline switches (case 866): it opens with the Cargo / Open ships checks');
ok(/\.chmap-canvas \{ position:absolute; inset:0; z-index:0;/.test(read('dist', 'chartering-map.css')), 'the zoom buttons of the map do not lie over the open filters panel on a phone (case 866)');
ok(same(Array.from(M._tableCoords('CONSTANTA')), [44.17, 28.65]) && same(Array.from(M._tableCoords('Constantza port')), [44.17, 28.65]) && M._tableCoords('Atlantis') === null,
  'the table of port coordinates is the old module\'s, with its forgiving match');
ok((list().match(/data-qa="chmap-row-cargo"/g) || []).length === 3 && (list().match(/data-qa="chmap-row-ship"/g) || []).length === 2,
  'cargo signals stand at their loading ports and open ships at the places they are open: both in the list beside the map');
ok(list().includes('Wheat · 6,800 mt') && list().includes('Constanta → Alexandria') && list().includes('TRADER · 7200 dwt'), 'each with what it is and where');
ok(list().includes('Urea &lt;b&gt;') && !list().includes('<b>'), 'a name from a circular stays text');
ok(asked.some((a) => a[0] === 'Smallport' && a[1] === 'RO') && list().includes('Smallport'), 'a port the table does not know is asked from the home with the country the signal names — Skipi\'s own base of ports');
ok(/not on the map \(port unknown\): 2$/.test(count()) && count().startsWith('Cargo 3 · ships 2'), 'a signal whose port is not known is not guessed: it is counted as not on the map (' + count() + ')');
ok(Array.isArray(M._areaCoords('East Med')) && M._areaCoords('Alexandria') === null, 'a ship said to be open in a sea is shown in that sea');

M.age('24'); ok(count().startsWith('Cargo 1 · ships 1'), 'the age filter: the last 24 hours');
M.age(''); M.search('wheat'); ok(count().startsWith('Cargo 2 · ships 0'), 'the search by cargo, port or ship');
M.search(''); M.show('ships', false); ok(count().startsWith('Cargo 3 · ships 0'), 'the layer switches: cargo, open ships');
M.show('ships', true);

M.mode('flows'); await tick();
const flows = M._flows(market.cargoes.filter((c) => M._portCoords(c.load_port, c.load_country)));
ok(flows.length === 1 && flows[0].signals === 2 && flows[0].mt === 11800 && flows[0].top === 'Wheat', 'Flows: port-to-port pairs with the number of signals, the tonnage and the commonest cargo');
ok(count() === 'Port pairs: 1' && list().includes('signals 2 · Wheat · 12k mt') && !rootEl.innerHTML.includes('data-qa="chmap-show-ships"'), 'Flows shows them in the list; a pair needs both ports known');

M.mode('timeline'); await tick();
ok(rootEl.innerHTML.includes('data-qa="chmap-tl-slider"') && rootEl.innerHTML.includes('data-qa="chmap-tl-play"') && / UTC$/.test(node('chmap-tl-date').textContent), 'Timeline: the slider, the play button and the moment shown, with the time zone named');
ok(count() === 'Cargo 3 · ships 2', 'at «now» the timeline shows what the market holds');
M.slide(12); // 24 hours back
ok(count() === 'Cargo 2 · ships 1', 'moved back a day it shows only what had been published by then (' + count() + ')');
M.step(1); ok(M._state.step === 13, 'the step buttons move the moment');
M.mode('map'); await tick();

M.open('cargo', 'm1'); M.open('ship', 'm7');
ok(same(opened, [['cargo', 'm1'], ['ship', 'm7']]), 'a record of the map is handed to the home to open on Bazar');

// ---- case 782, step 2 (owner 16.12.2026): close marks are one mark with their number; on a phone the card is a sheet below
{
  const pts = [{ px: 0, py: 0 }, { px: 10, py: 5 }, { px: 0, py: 0 }, { px: 200, py: 0 }, { px: 215, py: 10 }, { px: 500, py: 500 }];
  ok(same(M._clusters(pts, 26), [[0, 1, 2], [3, 4], [5]]), 'marks within the radius are gathered, a mark alone stays alone, and each mark is in exactly one group');
  ok(same(M._clusters(pts, 5), [[0, 2], [1], [3], [4], [5]]) && same(M._clusters([], 26), []), 'a closer view parts them — only marks of the very same place stay together');
  const members = [{ kind: 'cargo', x: market.cargoes[0], at: [44.17, 28.65] }, { kind: 'cargo', x: market.cargoes[3], at: [44.1, 28.6] }, { kind: 'ship', x: { id: 'm7', ship_name: 'TRADER', dwt: '7200', open_place: 'Constanta' }, at: [44.17, 28.65] }];
  ok(M._clusterTitle(members) === 'Constanta and nearby · cargo 2 · ships 1' && M._clusterTitle(members.slice(0, 1)) === 'Constanta · cargo 1', 'the gathered mark says where it is and how many cargoes and ships it holds');
  const listHtml = M._clusterHtml(members);
  ok((listHtml.match(/data-qa="chmap-cluster-row"/g) || []).length === 3 && listHtml.includes("SkipiCharteringMap.open('cargo','m1')") && listHtml.includes("SkipiCharteringMap.open('ship','m7')"),
    'its card lists every record, each one opens on Bazar');
  ok(listHtml.includes('Urea &lt;b&gt;') && !listHtml.includes('Urea <b>'), 'and a name from a circular stays text there too');
  ok(rootEl.innerHTML.includes('data-qa="chmap-card"') && /id="chmap-card"[^>]*style="display:none;"/.test(rootEl.innerHTML), 'the sheet for a phone is part of the map and starts hidden');
  const card = node('chmap-card');
  ok(/function phone\(\)[\s\S]*?w < 640/.test(code) && /if \(phone\(\)\) marker\.on\('click'/.test(code) && /else marker\.bindPopup\(/.test(code), 'a mark opens the sheet on a narrow map and the bubble on a wide one');
  ok(/map\.on\('zoomend', function \(\) \{ if \(st\.mode !== 'flows'\) redraw\(\); \}\)/.test(code), 'the marks are gathered again after every zoom');
  ok(/if \(same \|\| map\.getZoom\(\) >= map\.getMaxZoom\(\)\) \{ showCard\(clusterHtml\(members\), at\); return; \}\s*\n\s*map\.fitBounds\(/.test(code), 'a gathered mark of one port opens its list; of several places — moves the map closer');
  M.closeCard(); ok(card.style.display === 'none' && card.innerHTML === '', 'closing the sheet empties it');
}

refuse = true; M.mount(rootEl, deps); await tick();
ok(rootEl.innerHTML.includes('data-qa="chmap-failed"'), 'with no connection the screen says so');
M.unmount();

// ---- the home ------------------------------------------------------------------------------
ok(/\{k:'map',ru:'Карта',en:'Map'\}/.test(html) && /map:'<path d="M9 4/.test(html), 'the chartering home has the «Map» tile with its own mark');
ok(html.includes("if(m.k==='map')return charteringMapHtml();") && (html.match(/charteringMapMount\(\);/g) || []).length === 2, 'the tile opens the map on a computer and on a phone');
ok(/function chMapLoad\(\)\{[\s\S]*?css\('leaflet\/leaflet\.css'\); css\('chartering-map\.css'\);[\s\S]*?js\('leaflet\/leaflet\.js'\)[\s\S]*?js\('chartering-map\.js'\)/.test(html)
  && !html.includes('<script src="chartering-map.js">') && !html.includes('<script src="leaflet/leaflet.js">'), 'Leaflet and the module are loaded when the tile is first opened — other profiles do not pay for them');
ok(html.includes("market:function(){ return invoke('chartering_market'); }") && html.includes('open:charteringMapOpen') && html.includes('portCoords:charteringMapPortCoords'),
  'the map reads the same market as Bazar, through the same native command');
ok(/function charteringMapOpen\(kind,id\)\{[\s\S]*?charteringGo\('bazar'\);[\s\S]*?if\(kind==='cargo'\)C\.open\(id\); else C\.openPos\(id\);/.test(html), 'a record opens on Bazar once the workplace has read the market');
{
  // the home's port lookup: inside the named country; without a country only a name that one sea port in the world carries
  const a = html.indexOf('function charteringMapPortCoords('), b = html.indexOf('// A record of the map opens on Bazar:');
  const port = (code2, name, lat) => ({ code: code2, nameAscii: name, functions: ['1'], coords: { lat, lon: 1 } });
  const base = [port('ROSMP', 'Smallport', 44), port('USSMP', 'Smallport', 30), port('GEBUS', 'Batumi', 41), port('ROSMX', 'Smallport Nord', 45), { code: 'DEINL', nameAscii: 'Inland', functions: ['3'], coords: { lat: 50, lon: 1 } }];
  const box = { String, window: { SKIPI_PORTS_DATA: {}, SkipiPorts: { search: (q, o) => base.filter((p) => p.nameAscii.toLowerCase().indexOf(q) >= 0 && (!o.country || p.code.slice(0, 2) === o.country)) } } };
  vm.createContext(box); vm.runInContext(html.slice(a, b), box);
  const at = (n, c) => { const r = box.charteringMapPortCoords(n, c); return r ? r[0] : null; };
  ok(at('Smallport', 'RO') === 44 && at('Smallport', 'US') === 30, 'the home finds a port by name inside the country the signal names');
  ok(at('Smallport', '') === null && at('Batumi', '') === 41, 'without a country: only when exactly one sea port carries that name — namesakes are not guessed');
  ok(at('Inland', 'DE') === null && at('Xy', '') === null, 'a place that is not a sea port, or a name too short, is not a port of the map');
}

// ---- case 827: the map of matches after a publication -------------------------------------------------
{
  const backs = [];
  const fdeps = (focus) => ({ ...deps, focus, back: (kind, own) => backs.push([kind, own.id]) });
  const fcount = () => node('chmap-focus-count').textContent;
  opened.length = 0; refuse = false;
  M.mount(rootEl, fdeps({ kind: 'cargo', own: { id: 12, cargo_name: 'Sulphur', qty_min: '25000', unit: 'mt', load_port: 'Constanta', discharge_port: 'Alexandria' }, ids: ['m8', 'm9', 'm7', 'm404'] })); await tick();
  ok(rootEl.innerHTML.includes('data-qa="chmap-focus"') && /Matches for your cargo/.test(rootEl.innerHTML) && /data-qa="chmap-focus-own">Sulphur · 25,000 mt · Constanta → Alexandria</.test(rootEl.innerHTML),
    '827: after a cargo is published the map says whose matches these are');
  ok(!rootEl.innerHTML.includes('data-qa="chmap-show-cargo"') && !rootEl.innerHTML.includes('data-qa="chmap-search"') && />List</.test(rootEl.innerHTML), '827: the filters give way to the list of the matches');
  ok(/not confirmed offers/.test(rootEl.innerHTML) && /marked at the port where she opens, not where she is now/.test(rootEl.innerHTML), '827: a match is called an estimate, a mark — a port, not a position of the ship');
  const rows = [...list().matchAll(/chmap-row-title">([^<]*)</g)].map((m) => m[1]);
  ok(same(rows, ['NORD · 5000 dwt', 'GHOST', 'TRADER · 7200 dwt']) && !list().includes('chmap-row-cargo'), '827: only the ships handed over, in the order of the match; a record gone from the market is left out — ' + rows.join());
  ok(fcount() === 'Suitable open ships: 3 · not on the map (port unknown): 1 — see the list' && /Atlantis[^<]* · not on the map/.test(list()), '827: a ship whose port is unknown stays in the list and is said to be off the map — ' + fcount());
  M.focus('ship', 'm9');
  ok(same(opened, [['ship', 'm9']]), '827: its row opens the record itself');
  M.back();
  ok(same(backs, [['cargo', 12]]), '827: «Back to my cargo» hands the published record to the home');
  M.clearFocus(); await tick();
  ok(!rootEl.innerHTML.includes('data-qa="chmap-focus"') && rootEl.innerHTML.includes('data-qa="chmap-search"') && count().startsWith('Cargo 3 · ships 2'), '827: «Whole market» brings the usual map back');

  M.mount(rootEl, fdeps({ kind: 'pos', own: { id: 5, ship_name: 'HERON', dwt: '33400', open_place: 'Atlantis' }, ids: ['m2', 'm1'] })); await tick();
  ok(/Matches for your ship/.test(rootEl.innerHTML) && /data-qa="chmap-focus-own">HERON · 33400 dwt · Atlantis</.test(rootEl.innerHTML) && /A cargo is marked at its loading port/.test(rootEl.innerHTML)
    && [...list().matchAll(/chmap-row-title">([^<]*)</g)].map((m) => m[1]).join() === 'Wheat · 5,000 mt,Wheat · 6,800 mt' && !list().includes('chmap-row-ship'), '827: a published ship — the suitable cargoes, the same way');
  ok(fcount() === 'Suitable cargoes: 2 The port where your ship opens is not on the map.', '827: an own record whose port is unknown gets no invented place — ' + fcount());

  M.mount(rootEl, fdeps({ kind: 'cargo', own: { id: 12, cargo_name: 'Sulphur', load_port: 'Constanta', discharge_port: 'Alexandria' }, ids: [] })); await tick();
  ok(/^No suitable open ships on Bazar right now\. Your cargo stays on Bazar for 96 hours/.test(fcount()) && list() === '', '827: no match is said plainly');
  // case 886 (1.4.0): inside the panel of matches — no title, no «Back» or «Whole market», the record is not called «your»
  M.mount(rootEl, { ...deps, embedded: true, focus: { kind: 'cargo', own: { id: 'm1', cargo_name: 'Wheat', load_port: 'Atlantis', discharge_port: 'Alexandria' }, ids: ['m8', 'm9'] } }); await tick();
  ok(!rootEl.innerHTML.includes('chmap-filter-btn'), 'task 149: inside the panel of matches the map has no «List» button of its own — the panel has the switch «List / Map»');
  ok(rootEl.innerHTML.includes('data-qa="chmap-focus"') && !/Matches for your/.test(rootEl.innerHTML) && !rootEl.innerHTML.includes('chmap-focus-back') && !rootEl.innerHTML.includes('chmap-focus-all')
    && /An estimate, not confirmed offers/.test(rootEl.innerHTML), '886: inside the panel the map keeps only the count and the note');
  ok(fcount() === 'Suitable open ships: 2 · not on the map (port unknown): 1 — see the list The loading port of this cargo is not on the map.', '886: a market record is «this», not «your» — ' + fcount());
  ok(M.host() === rootEl, '886: the map tells the home where it is drawn');
  M.refocus({ kind: 'cargo', own: { id: 'm1', cargo_name: 'Wheat', load_port: 'Atlantis' }, ids: ['m9'] });
  ok(/^Suitable open ships: 1/.test(fcount()) && [...list().matchAll(/chmap-row-title">([^<]*)</g)].length === 1, '886: the matches as they stand now, without drawing the map anew — ' + fcount());
  M.refocus({ kind: 'cargo', own: { id: 'm1', load_port: 'Atlantis' }, ids: [] });
  ok(/^No suitable open ships in this list\./.test(fcount()), '886: none left — said for this list, not for «your cargo»');
  M.mount(rootEl, fdeps({ kind: 'deal', own: { id: 1 }, ids: ['m7'] })); await tick();
  ok(!rootEl.innerHTML.includes('data-qa="chmap-focus"'), '827: anything else than a cargo or a position is the usual map');
  M.mount(rootEl, deps); await tick();
  ok(!rootEl.innerHTML.includes('data-qa="chmap-focus"') && M._state.focus === null, '827: opened from the menu the map is the whole market again');
  ok(/\.chmap-own \{/.test(read('dist', 'chartering-map.css')) && /\.chmap-col \.chmap-shell \{ flex:1 1 auto;/.test(read('dist', 'chartering-map.css')), '827: the own record has its mark; the banner takes its place above the map');
}

// ---- case 836: one range with two handles for the size --------------------------------------------------
{
  refuse = false; M.mount(rootEl, deps); await tick();
  M.search(''); M.age(''); M.show('cargo', true); M.show('ships', true); M.sizeReset();
  const text = () => node('chmap-size-text').textContent;
  ok(rootEl.innerHTML.includes('data-qa="chmap-size-from"') && rootEl.innerHTML.includes('data-qa="chmap-size-to"') && rootEl.innerHTML.includes('data-qa="chmap-size-reset"')
    && /Ships by deadweight, cargo by the size of the lot, tons/.test(rootEl.innerHTML), '836: the panel has one size range with two handles, a reset, and says what is measured');
  ok(text() === 'Size: any' && count().startsWith('Cargo 3 · ships 2') && !/size not stated/.test(count()), '836: untouched it limits nothing and hides nothing — ' + count());
  M.size(0, 9); M.size(1, 11);   // 6,000 – 8,000 t
  ok(text() === 'Size: 6,000 – 8,000 t' && node('chmap-size-reset').style.display === '', '836: the chosen range is shown in numbers — ' + text());
  ok(count() === 'Cargo 1 · ships 1 · not on the map (port unknown): 2 · size not stated, hidden: 1' && list().includes('Wheat · 6,800 mt') && list().includes('TRADER') && !list().includes('NORD'),
    '836: only the lots and the deadweights inside the range stay; a ship without a deadweight is not taken for zero, it is hidden and counted — ' + count());
  M.show('cargo', false);
  ok(count().startsWith('Cargo 0 · ships 1'), '836: it works together with the Cargo / Open ships choice');
  M.show('cargo', true); M.size(0, 0); M.size(1, 8);   // up to 5,000 t
  ok(text() === 'Size: up to 5,000 t' && count().startsWith('Cargo 2 · ships 1') && list().includes('NORD'), '836: the lower end of the scale means «no lower limit» — ' + count());
  M.size(1, 22); M.size(0, 12);
  ok(text() === 'Size: from 10,000 t' && count().startsWith('Cargo 0 · ships 0'), '836: the upper end means «no upper limit»');
  M.size(1, 3);
  ok(M._state.size[0] === 12 && M._state.size[1] === 12, '836: a handle does not pass the other one');
  ok(same(Array.from(M._sizeOf('cargo', { qty_min: '3000', qty_max: '5,000' })), [3000, 5000]) && same(Array.from(M._sizeOf('cargo', { qty_max: '6000' })), [0, 6000])
    && M._sizeOf('cargo', { qty_min: '900', unit: 'm3' }) === null && M._sizeOf('ship', { dwt: '' }) === null && same(Array.from(M._sizeOf('ship', { dwt: '7200', dwcc: '6500' })), [7200, 7200]),
    '836: a cargo given as a range counts by its whole range («up to» from zero); cubic metres and an empty deadweight are «not stated»; a ship counts by deadweight only');
  ok(M._qty({ qty_min: '50000', qty_max: '60000', unit: 'mt' }) === '50,000 – 60,000 mt' && M._qty({ qty_max: '6000', unit: 'mt' }) === 'up to 6,000 mt'
    && M._qty({ qty_min: '3000', qty_max: '3000' }) === '3,000 mt' && M._qty({ qty_min: '900', unit: 'm3' }) === '900 m3' && M._qty({}) === '',
    '1019: a lot given as a range reads with both its ends on the map, an upper limit alone reads «up to»');
  M.size(1, 22); M.size(0, 0); M.size(0, 19); M.size(1, 20);
  ok(same(M.sizeTons(), [50000, 60000]), '1019: the range goes to the List in tons — ' + M.sizeTons());
  M.sizeFromTons('57000', '57,000');
  ok(same(M.sizeTons(), [50000, 60000]) && text() === 'Size: 50,000 – 60,000 t', '1019: a range from the List is widened to the steps of the scale, nothing the List shows is hidden');
  M.sizeFromTons('', '4200');
  ok(same(M.sizeTons(), [0, 5000]) && text() === 'Size: up to 5,000 t' && count().startsWith('Cargo 2 · ships 1'), '1019: an upper limit alone — ' + count());
  M.sizeFromTons('100000', '');
  ok(same(M.sizeTons(), [80000, 0]) && text() === 'Size: from 80,000 t', '1019: above the scale — its last step, no upper limit');
  M.sizeFromTons('', '');
  ok(same(M.sizeTons(), [0, 0]) && text() === 'Size: any' && node('chmap-size-reset').style.display === 'none', '1019: an empty range from the List clears the range of the map');
  M.size(0, 12); M.size(1, 12);
  M.sizeReset();
  ok(text() === 'Size: any' && node('chmap-size-reset').style.display === 'none' && count().startsWith('Cargo 3 · ships 2'), '836: Reset brings everything back');
  ok(/\.chmap-size-range::-webkit-slider-thumb \{[^}]*pointer-events:auto/.test(read('dist', 'chartering-map.css')) && /\.chmap-size-range \{[^}]*pointer-events:none/.test(read('dist', 'chartering-map.css')),
    '836: the two handles share one track');
}

// cases 871 and 870 (Montline 18.12.2026): «open hatch · 3500 dwt» read as a ship's name; a ship on subjects stood among the open ones
{
  market.positions.push({ id: 'm90', ship_name: '', ship_type: 'open hatch', dwt: '3500', open_place: 'Marmara', listed_at: ago(4) },
    { id: 'm91', ship_name: 'SUBS', dwt: '5500', open_place: 'Marmara', status: 'on_subs', listed_at: ago(3) });
  refuse = false; M.mount(rootEl, deps); await tick();
  M.search(''); M.age(''); M.show('cargo', false); M.show('ships', true); M.sizeReset();
  ok(list().includes('Name not given · open hatch · 3500 dwt') && !/>open hatch · 3500 dwt</.test(list()), '871: a ship without a name says so, its type follows as a particular');
  ok(!list().includes('SUBS') && count().startsWith('Cargo 0 · ships 3'), '870: a ship on subjects is not among the open ships — ' + count());
  ok(M.VERSION === '1.4.3', 'the map is 1.4.3');
  // case 752 (owner 20.12.2026): the second port of a side keeps its meaning on the map — «or» / «then»; not said — «A / B»
  const fdeps = (focus) => ({ ...deps, focus, back: () => {} });
  M.mount(rootEl, fdeps({ kind: 'cargo', own: { id: 13, cargo_name: 'Steel', qty_min: '6000', unit: 'mt', load_port: 'Constanta', load_port2: 'Varna', load_port2_mode: 'then',
    discharge_port: 'Alexandria', discharge_port2: 'Abu Qir', discharge_port2_mode: 'or' }, ids: [] })); await tick();
  ok(/data-qa="chmap-focus-own">Steel · 6,000 mt · Constanta, then Varna → Alexandria or Abu Qir</.test(rootEl.innerHTML), '752: the map after a publication names both ports with «then» / «or»');
  M.mount(rootEl, fdeps({ kind: 'cargo', own: { id: 14, cargo_name: 'Salt', qty_min: '3000', unit: 'mt', load_port: 'Izmail', load_port2: 'Reni', discharge_port: 'Mersin' }, ids: [] })); await tick();
  ok(/data-qa="chmap-focus-own">Salt · 3,000 mt · Izmail \/ Reni → Mersin</.test(rootEl.innerHTML), '752: a second port without its meaning — «A / B», as on the board');
  M.mount(rootEl, fdeps({ kind: 'cargo', own: { id: 15, cargo_name: 'Corn', qty_min: '3000', unit: 'mt', load_port: 'Poti', load_port2: 'poti', discharge_port: 'Mersin' }, ids: [] })); await tick();
  ok(/data-qa="chmap-focus-own">Corn · 3,000 mt · Poti → Mersin</.test(rootEl.innerHTML), '752: the same port twice is named once');
  M.clearFocus(); await tick();
  market.positions.splice(-2, 2); M.show('cargo', true); M.mount(rootEl, deps); await tick();
}

// ---- case 919 (owner 20.12.2026): on a phone the open filters panel covered the map and its own «Filters» button — nothing
// closed it. A noticeable close button stands at the top of the panel, stays there however long the list is, and one tap
// returns to the map with the filters as they were.
{
  const css = read('dist', 'chartering-map.css');
  M.mount(rootEl, deps); await tick();
  ok(/<div class="chmap-side" id="chmap-side" data-qa="chmap-side"><button type="button" class="chmap-side-close" data-qa="chmap-side-close" aria-label="Close the filters" onclick="SkipiCharteringMap\.closeFilters\(\)">/.test(rootEl.innerHTML),
    '919: the first thing in the panel is its close button');
  ok(/data-qa="chmap-side-close"[^>]*><span aria-hidden="true">✕<\/span> Close<\/button>/.test(rootEl.innerHTML), '919: it says «✕ Close»');
  const calls = [];
  els['chmap-side'] = { id: 'chmap-side', innerHTML: '', style: {}, classList: { toggle: (c) => calls.push(['toggle', c]), remove: (c) => calls.push(['remove', c]), add: (c) => calls.push(['add', c]) } };
  M.show('ships', false); M.age('24');
  const before = count();
  M.toggleFilters(); M.closeFilters();
  ok(same(calls, [['toggle', 'open'], ['remove', 'open']]), '919: one tap on it closes the panel');
  ok(M._state.age === '24' && M._state.ships === false && count() === before, '919: the filters stay as they were (' + before + ')');
  M.age(''); M.show('ships', true); delete els['chmap-side'];
  ok(/\.chmap-side-close \{ display:none;/.test(css), '919: on a computer the panel stands beside the map — no close button there');
  ok(/body\.mobile-mode \.chmap-side-close, \.chmap-phone \.chmap-side-close, \.chmap-embed \.chmap-side-close \{[^}]*display:flex;[^}]*position:sticky; top:-12px;[^}]*min-height:44px;/.test(css),
    '919: on a phone and inside the panel of matches it is shown, 44 px high, and sticks to the top of the panel while the list scrolls');
}

console.log('chartering_map_harness: ' + pass + ' passed, ' + fail + ' failed');
if (fail) process.exit(1);

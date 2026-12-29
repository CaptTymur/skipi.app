// Skipi «Map» of the chartering profile — case 565 (owner 05.12.2026): «Найди существующий модуль „Карта“ в старом
// Skipi Broker и перенеси его в профиль „Фрахтование“. Добавь плитку „Карта“ на главный экран профиля».
// Carried over from skipi-broker dist/map.js (Skipi Map lightweight module v0.1.0, commit 054b533): the map of sea and
// country outlines without tiles (Leaflet 1.9.4 + leaflet/world.geojson, both from the same place), the table of port
// coordinates, the cargo colours, and the three modes — «Map» (signals as pulsing dots with the route), «Flows»
// (port-to-port lines, the thicker the more signals), «Timeline» (the slider and the play button).
// What differs from the source: the data. There it was the old Broker server's signal lists and analytics; here it
// is the Skipi market the home hands over (deps.market() → {cargoes, positions}, the records of Bazar, 96 hours).
// Not carried over: the layer of navigational warnings (its data came from a collector that is not part of Skipi).
// The outline (owner 18.12.2026: «контуры слишком грубые… кроме контуров бы ничего не менял»): Natural Earth 1:10m countries
// (public domain), each ring simplified to 0.015 degrees — about three pixels at the greatest zoom — instead of 1:110m.
(function () {
  'use strict';
  // --- carried over verbatim: skipi-broker dist/map.js:59 (PORT_COORDS) ---
  var PORT_COORDS = {
      "constanta":[44.17,28.65], "constantza":[44.17,28.65], "burgas":[42.50,27.47],
      "varna":[43.21,27.92], "odessa":[46.49,30.74], "odesa":[46.49,30.74], "yuzhny":[46.62,31.10],
      "chornomorsk":[46.27,30.65], "illichevsk":[46.31,30.66], "pivdennyi":[46.62,31.10],
      "kandla":[22.97,70.22], "mundra":[22.83,69.72], "paradip":[20.27,86.61], "visakhapatnam":[17.69,83.30],
      "chennai":[13.08,80.27], "tuticorin":[8.78,78.13], "krishnapatnam":[14.27,80.13], "mumbai":[18.94,72.84],
      "dar es salaam":[-6.80,39.30], "tanga":[-5.07,39.10], "mtwara":[-10.27,40.18],
      "fos":[43.43,4.95], "marseille":[43.30,5.36],
      "novorossiysk":[44.72,37.78], "tuapse":[44.10,39.07], "kavkaz":[45.34,36.69],
      "yeisk":[46.71,38.27], "rostov":[47.23,39.72], "taganrog":[47.22,38.91],
      "mariupol":[47.10,37.55], "kerch":[45.36,36.47], "sevastopol":[44.62,33.53],
      "sulina":[45.16,29.65], "braila":[45.27,27.96], "galati":[45.43,28.04],
      "izmail":[45.35,28.84], "reni":[45.45,28.28], "samsun":[41.29,36.33],
      "trabzon":[41.00,39.72], "zonguldak":[41.45,31.80],
      "marmara":[40.97,28.95], "istanbul":[41.01,28.97], "izmit":[40.77,29.94],
      "tekirdag":[40.98,27.51], "bandirma":[40.35,27.97], "gemlik":[40.43,29.16],
      "aliaga":[38.80,26.95], "izmir":[38.42,27.14], "piraeus":[37.94,23.65],
      "thessaloniki":[40.63,22.95], "limassol":[34.67,33.04], "larnaca":[34.92,33.63],
      "mersin":[36.79,34.62], "iskenderun":[36.59,36.18], "aegean":[38.50,25.50],
      "alexandria":[31.21,29.92], "damietta":[31.42,31.81], "portsaid":[31.26,32.30],
      "port said":[31.26,32.30], "suez":[29.97,32.55], "haifa":[32.82,35.00],
      "ashdod":[31.81,34.65],
      "trieste":[45.65,13.78], "venice":[45.43,12.34], "ravenna":[44.42,12.20],
      "ancona":[43.62,13.51], "civitavecchia":[42.10,11.79], "augusta":[37.21,15.22],
      "cagliari":[39.21,9.11], "naples":[40.83,14.25], "valletta":[35.90,14.51],
      "tarragona":[41.11,1.25], "barcelona":[41.34,2.17], "valencia":[39.45,-0.32],
      "cartagena":[37.60,-0.98], "algeciras":[36.13,-5.45], "sagunto":[39.65,-0.21],
      "sibenik":[43.74,15.89], "split":[43.51,16.43], "koper":[45.55,13.73],
      "rijeka":[45.32,14.45], "ploce":[43.06,17.43], "bar":[42.09,19.10],
      "tunis":[36.79,10.30], "sfax":[34.73,10.76], "bejaia":[36.75,5.07],
      "algiers":[36.78,3.06], "oran":[35.71,-0.65], "annaba":[36.90,7.77],
      "casablanca":[33.61,-7.62], "agadir":[30.42,-9.59], "med":[37.00,18.00],
      "lisbon":[38.71,-9.14], "sines":[37.95,-8.87], "setubal":[38.52,-8.89],
      "la coruna":[43.37,-8.40], "bilbao":[43.34,-3.04], "rotterdam":[51.92,4.48],
      "amsterdam":[52.40,4.85], "antwerp":[51.22,4.42], "ghent":[51.10,3.74],
      "hamburg":[53.55,9.99], "bremen":[53.10,8.74], "gdansk":[54.36,18.65],
      "klaipeda":[55.71,21.13], "riga":[57.00,24.05], "tallinn":[59.44,24.75],
      "ust luga":[59.66,28.27], "primorsk":[60.36,28.61],
      "spb":[59.94,30.31], "st petersburg":[59.94,30.31], "saint petersburg":[59.94,30.31],
      "petersburg":[59.94,30.31], "leningrad":[59.94,30.31],
      "azov":[47.11,39.42], "vyborg":[60.71,28.75],
      "kaliningrad":[54.71,20.51], "baltiysk":[54.65,19.91],
      "vladivostok":[43.12,131.89], "nakhodka":[42.82,132.88],
      "vostochny":[42.74,133.07], "korsakov":[46.63,142.78],
      "murmansk":[68.97,33.08], "arkhangelsk":[64.55,40.54],
      "vanino":[49.10,140.27], "magadan":[59.57,150.80], "sakhalin":[47.00,142.50],
      "taman":[45.21,36.71], "temryuk":[45.27,37.39],
      "dakar":[14.69,-17.45], "abidjan":[5.33,-4.03], "tema":[5.62,0.00],
      "lome":[6.13,1.22], "cotonou":[6.36,2.43], "lagos":[6.45,3.40],
      "onne":[4.74,7.16], "douala":[4.05,9.69], "pointe noire":[-4.78,11.86],
      "pointenoire":[-4.78,11.86], "luanda":[-8.79,13.24], "walvis bay":[-22.95,14.50],
      "waf":[5.00,3.00],
      "kandla":[22.99,70.22], "mundra":[22.84,69.71], "pipavav":[20.93,71.50],
      "mumbai":[18.95,72.83], "jnpt":[18.95,72.95], "navasheva":[18.95,72.95],
      "mormugao":[15.41,73.81], "mangalore":[12.89,74.84], "cochin":[9.97,76.27],
      "tuticorin":[8.78,78.20], "chennai":[13.10,80.30], "kakinada":[16.97,82.25],
      "kakinada anchor":[16.97,82.25], "visakhapatnam":[17.69,83.22],
      "visakhapatnam outer":[17.68,83.30], "paradip":[20.27,86.69],
      "haldia":[22.04,88.07], "kolkata":[22.55,88.34], "krishnapatnam":[14.25,80.10],
      "wci":[20.00,72.00], "eci":[15.00,82.00],
      "fujairah":[25.13,56.34], "khor fakkan":[25.34,56.36], "jebel ali":[25.02,55.06],
      "dubai":[25.27,55.30], "bahrain":[26.20,50.59], "dammam":[26.45,50.10],
      "jubail":[27.00,49.66], "jeddah":[21.49,39.16], "yanbu":[24.09,38.06],
      "aqaba":[29.53,35.00], "muscat":[23.61,58.59], "sohar":[24.36,56.71],
      "salalah":[16.94,54.01],
      "djibouti":[11.59,43.15], "berbera":[10.43,45.02], "mombasa":[-4.04,39.66],
      "dar es salaam":[-6.80,39.30], "maputo":[-25.96,32.59], "durban":[-29.87,31.04],
      "richards bay":[-28.79,32.07], "cape town":[-33.92,18.42],
      "singapore":[1.29,103.85], "port kelang":[2.95,101.40], "port klang":[2.95,101.40],
      "tanjung pelepas":[1.36,103.55], "manila":[14.60,120.97], "subic bay":[14.79,120.27],
      "ho chi minh":[10.78,106.70], "haiphong":[20.86,106.69], "bangkok":[13.72,100.49],
      "laem chabang":[13.07,100.88],
      "shanghai":[31.23,121.47], "ningbo":[29.87,121.55], "zhoushan":[30.00,122.10],
      "zhousan":[30.00,122.10], "qingdao":[36.07,120.38], "tianjin":[39.13,117.20],
      "dalian":[38.92,121.61], "yantai":[37.46,121.45], "rizhao":[35.42,119.46],
      "qinhuangdao":[39.93,119.62], "lianyungang":[34.60,119.16],
      "guangzhou":[23.13,113.27], "shenzhen":[22.55,114.06], "xiamen":[24.48,118.08],
      "fuzhou":[26.07,119.32], "hong kong":[22.32,114.17], "hongkong":[22.32,114.17],
      "dung quat":[15.38,108.79], "north china":[38.00,120.00], "ne china":[39.00,121.00],
      "south china":[23.00,113.00],
      "yokohama":[35.45,139.65], "tokyo":[35.66,139.79], "nagoya":[35.10,136.88],
      "osaka":[34.65,135.43], "kobe":[34.69,135.20], "chiba":[35.60,140.10],
      "kashima":[35.93,140.69], "busan":[35.10,129.04], "incheon":[37.46,126.62],
      "ulsan":[35.50,129.39], "pohang":[36.04,129.38], "gwangyang":[34.90,127.74],
      "japan":[35.50,139.00],
      "newcastle":[-32.92,151.78], "port hedland":[-20.31,118.58],
      "dampier":[-20.66,116.71], "fremantle":[-32.05,115.74],
      "gladstone":[-23.84,151.25], "townsville":[-19.27,146.83],
      "abbot point":[-19.87,148.07], "kembla":[-34.48,150.92],
      "west black sea":[42.50,28.00], "east black sea":[43.50,38.00],
      "north black sea":[46.00,32.00], "south black sea":[42.00,33.00],
      "houston":[29.74,-95.30], "corpus christi":[27.81,-97.40], "new orleans":[29.95,-90.07],
      "nola":[29.95,-90.07], "tampa":[27.95,-82.46], "savannah":[32.08,-81.10],
      "charleston":[32.78,-79.93], "norfolk":[36.85,-76.29], "baltimore":[39.29,-76.61],
      "new york":[40.71,-74.01], "santos":[-23.97,-46.33], "itaqui":[-2.57,-44.37],
      "vitoria":[-20.32,-40.31], "praia mole":[-20.28,-40.23], "tubarao":[-20.27,-40.24],
      "ponta da madeira":[-2.57,-44.36], "buenos aires":[-34.61,-58.38],
      "rosario":[-32.95,-60.66], "san lorenzo":[-32.74,-60.74], "necochea":[-38.55,-58.74],
      "bahia blanca":[-38.72,-62.27], "paranagua":[-25.51,-48.51],
      "gibraltar":[36.14,-5.35], "canaries":[28.10,-15.50], "azores":[37.74,-25.66],
  };
  // --- carried over: skipi-broker dist/map.js:162 (_portCoords) ---
  // The curated table of the source first; a port it does not know is asked from the home (deps.portCoords —
  // Skipi's own base of ports, UN/LOCODE), so that the map and Port DB speak of the same ports.
  // `country` — the two-letter code the signal carries, when it does; the home decides what a bare name is worth.
  function portCoords(raw, country) {
    var known = tableCoords(raw) || areaCoords(raw);
    country = /^[A-Za-z]{2}$/.test(String(country || '')) ? String(country).toUpperCase() : '';
    if (known || !raw || typeof deps.portCoords !== 'function') return known;
    var key = country + ':' + String(raw).trim().toLowerCase();
    if (!(key in asked)) { var got = null; try { got = deps.portCoords(String(raw), country); } catch (e) { got = null; } asked[key] = Array.isArray(got) && isFinite(got[0]) && isFinite(got[1]) ? [Number(got[0]), Number(got[1])] : null; }
    return asked[key];
  }
  // Not in the source: a ship is often said to be open in a sea, not in a port. The middle of that sea, roughly — enough
  // to see where the tonnage is.
  var AREA_COORDS = { 'adriatic': [43.0, 15.0], 'east med': [34.5, 30.0], 'emed': [34.5, 30.0], 'west med': [39.0, 5.0], 'wmed': [39.0, 5.0], 'central med': [36.5, 15.5], 'med': [36.5, 15.5],
    'black sea': [43.3, 34.0], 'blacksea': [43.3, 34.0], 'marmara': [40.7, 28.2], 'aegean': [38.5, 25.0], 'red sea': [20.5, 38.5], 'baltic': [57.5, 19.5], 'north sea': [56.0, 3.5],
    'irish sea': [53.7, -5.0], 'caribs': [15.5, -75.0], 'caribbean': [15.5, -75.0], 'persian gulf': [26.5, 52.0], 'arabian gulf': [26.5, 52.0], 'sea of azov': [46.0, 36.5], 'azov': [46.0, 36.5], 'caspian': [41.5, 50.5] };
  function areaCoords(raw) {
    var key = String(raw || '').toLowerCase().replace(/[^a-z ]/g, ' ').replace(/\bsea of\b/, 'sea of').replace(/\s+/g, ' ').trim().replace(/^e med$/, 'east med').replace(/^w med$/, 'west med').replace(/^(the )/, '');
    return AREA_COORDS[key] || null;
  }
  function tableCoords(raw) {
    if (!raw) return null;
    var key = String(raw).toLowerCase().replace(/[^a-z0-9 ]/g, '').replace(/\s+/g, ' ').trim();
    if (!key) return null;
    if (PORT_COORDS[key]) return PORT_COORDS[key];
    var tokens = key.split(' ');
    for (var n = tokens.length; n > 0; n--) {
      var head = tokens.slice(0, n).join(' ');
      if (PORT_COORDS[head]) return PORT_COORDS[head];
      var compact = head.replace(/\s+/g, '');
      if (PORT_COORDS[compact]) return PORT_COORDS[compact];
    }
    if (PORT_COORDS[tokens[0]]) return PORT_COORDS[tokens[0]];
    return null;
  }
  // --- carried over: skipi-broker dist/map.js:513 (_rgba), :521 (_flowColor) ---
  function rgba(hex, alpha) {
    var m = String(hex || '').match(/^#?([0-9a-f]{6})$/i);
    if (!m) return hex;
    var i = parseInt(m[1], 16);
    return 'rgba(' + ((i >> 16) & 255) + ',' + ((i >> 8) & 255) + ',' + (i & 255) + ',' + alpha + ')';
  }
  function flowColor(cargo) {
    var c = (cargo || '').toLowerCase();
    if (/grain|wheat|corn|barley|rice|soy|rapeseed|sun|oats|rye|sorghum|maize|sugar|millet|pea\b|bean|seed/.test(c)) return '#e2b93d';
    if (/coal|iron|ore|bauxite|manganese|chrome|alumina|nickel|zinc|copper|lead|magnetite|hematite|pellet|sinter|slag|petcoke/.test(c)) return '#1a1a1a';
    if (/steel|hrc|crc|rebar|billet|wire|pig\s?iron|coil|plate|slab|beam|pipe|tube|girder/.test(c)) return '#d89b65';
    if (/urea|npk|dap|map|potash|sulph|sulf|fertil|ammonium|nitrate|phosphate|kcl|nitrogen|amms/.test(c)) return '#7a4fb3';
    if (/cement|clinker|gypsum|lime|chalk/.test(c)) return '#9aa0a6';
    if (/big[\s-]?bag|bag\b|project|container|crate|pallet|woodpulp|paper/.test(c)) return '#004564';
    if (/wood|log|lumber|timber|pulp/.test(c)) return '#8b5a3c';
    if (/scrap|hms\b/.test(c)) return '#8b3a47';
    return '#4ec970';
  }
  var SHIP_COLOR = '#004564', HOUR = 3600000, WINDOW_HOURS = 96, TL_STEP_HOURS = 6;

  var root = null, deps = {}, map = null, layer = null, raf = null, asked = {};
  // ---- case 836 (owner 16.12.2026): one range with two handles for the size — ships by deadweight («Дедвейт. Дедвейт» —
  // not DWCC, not a conditional intake), cargoes by the size of the lot in metric tons. The scale is the sizes the market
  // really carries (coasters to capes), in uneven steps; its ends mean «no limit». A cargo given as a range of quantity
  // passes when its range overlaps the chosen one. An unknown size is not a zero: while a range is set such records are
  // hidden and counted in plain words.
  var SIZE_STEPS = [0, 500, 1000, 1500, 2000, 2500, 3000, 4000, 5000, 6000, 7000, 8000, 10000, 12000, 15000, 20000, 25000, 30000, 40000, 50000, 60000, 80000, Infinity];
  function sizeSet() { return st.size[0] > 0 || st.size[1] < SIZE_STEPS.length - 1; }
  function tons(v) { var n = Number(String(v === undefined || v === null ? '' : v).replace(/[\s,]/g, '')); return isFinite(n) && n > 0 ? n : null; }
  // [from, to] in tons, or null when the size is not known (a cargo in cubic metres has no size in tons)
  function sizeOf(kind, x) {
    if (kind === 'ship') { var d = tons(x.dwt); return d === null ? null : [d, d]; }
    if (x.unit === 'm3') return null;
    var a = tons(x.qty_min), b = tons(x.qty_max);
    return a === null && b === null ? null : [a === null ? 0 : a, b === null ? a : Math.max(a === null ? 0 : a, b)];
  }
  function sizePasses(kind, x) {
    if (!sizeSet()) return true;
    var r = sizeOf(kind, x); if (!r) return false;
    return r[1] >= SIZE_STEPS[st.size[0]] && r[0] <= SIZE_STEPS[st.size[1]];
  }
  function sizeNum(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function sizeText() {
    var lo = SIZE_STEPS[st.size[0]], hi = SIZE_STEPS[st.size[1]];
    if (!sizeSet()) return t('Size: any', 'Размер: любой');
    return t('Size: ', 'Размер: ') + (hi === Infinity ? t('from ', 'от ') + sizeNum(lo) : lo === 0 ? t('up to ', 'до ') + sizeNum(hi) : sizeNum(lo) + ' – ' + sizeNum(hi)) + ' t';
  }
  function sizeHtml() {
    var max = SIZE_STEPS.length - 1;
    var one = function (i) { return '<input type="range" class="chmap-size-range" data-qa="chmap-size-' + (i ? 'to' : 'from') + '" min="0" max="' + max + '" step="1" value="' + st.size[i] + '" aria-label="' + esc(i ? t('Size to', 'Размер до') : t('Size from', 'Размер от')) + '" oninput="SkipiCharteringMap.size(' + i + ',this.value)">'; };
    return '<div class="chmap-size" data-qa="chmap-size"><div class="chmap-size-head"><span id="chmap-size-text" data-qa="chmap-size-text">' + esc(sizeText()) + '</span>'
      + '<button type="button" class="chmap-size-reset" id="chmap-size-reset" data-qa="chmap-size-reset" onclick="SkipiCharteringMap.sizeReset()"' + (sizeSet() ? '' : ' style="display:none;"') + '>' + esc(t('Reset', 'Сбросить')) + '</button></div>'
      + '<div class="chmap-size-track">' + one(0) + one(1) + '</div>'
      + '<div class="chmap-size-note">' + esc(t('Ships by deadweight, cargo by the size of the lot, tons', 'Суда — по дедвейту, грузы — по размеру партии, тонны')) + '</div></div>';
  }
  var st = { mode: 'map', cargo: true, ships: true, age: '', q: '', size: [0, SIZE_STEPS.length - 1], data: { cargoes: [], positions: [] }, state: 'loading', step: WINDOW_HOURS / TL_STEP_HOURS, playing: false, shown: [] };

  function ru() { try { return typeof deps.lang === 'function' && deps.lang() === 'ru'; } catch (e) { return false; } }
  function t(en, rus) { return ru() ? rus : en; }
  function esc(v) { return String(v == null ? '' : v).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;'); }
  function el(id) { return typeof document !== 'undefined' ? document.getElementById(id) : null; }
  function listedAt(x) { var at = Date.parse(String(x.listed_at || '').length === 16 ? x.listed_at + ':00Z' : x.listed_at); return isFinite(at) ? at : null; }
  function ageText(x) {
    var at = listedAt(x); if (at === null) return '';
    var h = Math.max(0, (Date.now() - at) / HOUR);
    return h < 1 ? Math.round(h * 60) + t(' min', ' мин') : h < 24 ? Math.round(h) + t(' h', ' ч') : Math.round(h / 24) + t(' d', ' д');
  }
  // case 1019: a lot of 50,000 – 60,000 t read «50,000 mt» on the map — both ends are said, an upper limit alone reads «up to»
  function qty(c) {
    var a = tons(c.qty_min), b = tons(c.qty_max), u = c.unit === 'm3' ? 'm3' : 'mt';
    if (a === null && b === null) return '';
    if (a === null) return t('up to ', 'до ') + sizeNum(b) + ' ' + u;
    return (b !== null && b !== a ? sizeNum(a) + ' – ' + sizeNum(b) : sizeNum(a)) + ' ' + u;
  }
  function cargoTitle(c) { return [c.cargo_name || t('Cargo', 'Груз'), qty(c)].filter(Boolean).join(' · '); }
  // 1.3.3 (case 752, owner 20.12.2026): a second port of a side keeps its meaning, the same words as the board —
  // «or» (either), «then» (both, in turn), not said — «A / B»; the same port twice is named once.
  function ports(c, side) {
    var a = String(c[side + '_port'] || '').trim(), b = String(c[side + '_port2'] || '').trim(), mode = String(c[side + '_port2_mode'] || '').trim();
    if (!b || b.toLowerCase() === a.toLowerCase()) return a || '?';
    if (!a) return b;
    return mode === 'or' ? a + t(' or ', ' или ') + b : mode === 'then' ? a + t(', then ', ', затем ') + b : a + ' / ' + b;
  }
  function route(c) { return ports(c, 'load') + ' → ' + ports(c, 'discharge'); }
  // case 871 (Montline 18.12.2026): a type of ship («open hatch») is not its name — a ship without a name says so
  function shipTitle(p) { return [p.ship_name || t('Name not given', 'Имя не указано'), p.ship_name ? '' : p.ship_type, p.dwt ? p.dwt + ' dwt' : ''].filter(Boolean).join(' · '); }

  // What the filters let through. `until` — the moment of the timeline (null: now).
  function passes(x, text, until) {
    var at = listedAt(x);
    if (until !== null) { if (at === null || at > until || at < until - WINDOW_HOURS * HOUR) return false; }
    else if (st.age && (at === null || Date.now() - at > Number(st.age) * HOUR)) return false;
    var q = st.q.trim().toLowerCase();
    return !q || text.toLowerCase().indexOf(q) >= 0;
  }
  // ---- case 827 (owner 16.12.2026): the map of matches right after a publication. The home hands over `deps.focus` =
  // { kind: 'cargo' | 'pos', own: the published record, ids: the market records that suit it, best first }. The map then
  // shows the own record marked apart and only those records; the filters of the panel give way to their list. A match
  // is an estimate, and a mark stands at a port named in a circular, not where a ship is now — the screen says both.
  function focusOwnCargo() { return st.focus && st.focus.kind === 'cargo'; }
  function focusList() {
    if (!st.focus) return [];
    var list = focusOwnCargo() ? st.data.positions : st.data.cargoes, by = {};
    list.forEach(function (x) { by[String(x.id)] = x; });
    return st.focus.ids.map(function (id) { return by[id]; }).filter(Boolean);
  }
  function coordsOf(kind, x) { return kind === 'cargo' ? portCoords(x.load_port, x.load_country) : portCoords(x.open_place, x.open_country); }
  function ownTitle() { var o = st.focus.own; return focusOwnCargo() ? cargoTitle(o) + ' · ' + route(o) : shipTitle(o) + (o.open_place ? ' · ' + o.open_place : ''); }
  function focusHtml() {
    var cargo = focusOwnCargo();
    // 1.4.0 (case 886): inside the panel of matches of «Фрахтование» the panel already names the record and the matches —
    // the map keeps only its count (with what is not on the map) and the note that a match is an estimate.
    if (st.embedded) return '<div class="chmap-focus chmap-focus-in" data-qa="chmap-focus"><div class="chmap-focus-count" id="chmap-focus-count" data-qa="chmap-focus-count"></div>'
      + '<div class="chmap-focus-note">' + esc(t('An estimate, not confirmed offers; a mark stands at the port named in the circular.', 'Оценка, а не подтверждённые предложения; метка стоит в порту из рассылки.')) + '</div></div>';
    return '<div class="chmap-focus" data-qa="chmap-focus"><div class="chmap-focus-title">' + esc(cargo ? t('Matches for your cargo', 'Совпадения для вашего груза') : t('Matches for your ship', 'Совпадения для вашего судна')) + '</div>'
      + '<div class="chmap-focus-own" data-qa="chmap-focus-own">' + esc(ownTitle()) + '</div>'
      + '<div class="chmap-focus-count" id="chmap-focus-count" data-qa="chmap-focus-count"></div>'
      + '<div class="chmap-focus-note">' + esc(cargo
        ? t('An estimate by size, dates and area on the market circulars of the last 96 hours — not confirmed offers. A ship is marked at the port where she opens, not where she is now.',
          'Оценка по размеру, датам и району на рассылках рынка за 96 часов — не подтверждённые предложения. Судно отмечено в порту открытия, а не там, где оно сейчас.')
        : t('An estimate by size, dates and area on the market circulars of the last 96 hours — not confirmed offers. A cargo is marked at its loading port.',
          'Оценка по размеру, датам и району на рассылках рынка за 96 часов — не подтверждённые предложения. Груз отмечен в порту погрузки.')) + '</div>'
      + '<div class="chmap-focus-actions">'
      + (typeof deps.back === 'function' ? '<button type="button" class="chmap-focus-btn" data-qa="chmap-focus-back" onclick="SkipiCharteringMap.back()">' + esc(cargo ? t('Back to my cargo', 'К моему грузу') : t('Back to my ship', 'К моему судну')) + '</button>' : '')
      + '<button type="button" class="chmap-focus-btn" data-qa="chmap-focus-all" onclick="SkipiCharteringMap.clearFocus()">' + esc(t('Whole market', 'Весь рынок')) + '</button></div></div>';
  }
  function drawOwn() {
    var o = st.focus.own, cargo = focusOwnCargo(), at = coordsOf(cargo ? 'cargo' : 'ship', o); if (!at) return null;
    var marker = L.marker(at, { zIndexOffset: 1000, icon: L.divIcon({ className: '', iconSize: [26, 26], iconAnchor: [13, 13], html: '<div class="chmap-own" data-qa="chmap-own"></div>' }) });
    marker.bindTooltip(esc(cargo ? (st.embedded ? t('This cargo · loading port ', 'Этот груз · порт погрузки ') : t('Your cargo · loading port ', 'Ваш груз · порт погрузки ')) + (o.load_port || '') : (st.embedded ? t('This ship · opens at ', 'Это судно · открывается в ') : t('Your ship · opens at ', 'Ваше судно · открывается в ')) + (o.open_place || '')), { className: 'chmap-label', direction: 'top', offset: [0, -14], permanent: !phone() });
    layer.addLayer(marker);
    if (cargo) drawCargoRoute(o);
    return at;
  }
  function redrawFocus() {
    var cargo = focusOwnCargo(), kind = cargo ? 'ship' : 'cargo', list = focusList(), on = [], rows = '', offMap = 0;
    if (map && layer) layer.clearLayers();
    list.forEach(function (x) {
      var at = coordsOf(kind, x); if (at) on.push(x); else offMap += 1;
      var sub = (kind === 'ship' ? (x.open_place || '') : route(x)) + (ageText(x) ? ' · ' + ageText(x) : '') + (at ? '' : ' · ' + t('not on the map', 'нет на карте'));
      rows += listRow(kind, x, kind === 'ship' ? shipTitle(x) : cargoTitle(x), sub);
    });
    var ownAt = null;
    if (map && layer) {
      drawMarks(cargo ? [] : on, cargo ? on : [], false);
      ownAt = drawOwn();
      if (!st.focus.fitted && st.state === 'ready') {
        st.focus.fitted = true;
        var pts = on.map(function (x) { return coordsOf(kind, x); }).concat(ownAt ? [ownAt] : []);
        if (pts.length) { try { map.fitBounds(L.latLngBounds(pts), { padding: [40, 40], maxZoom: 6 }); } catch (e) { /* the container may be gone */ } }
      }
    }
    var count;
    if (st.state === 'loading') count = t('Loading the market…', 'Загружаю рынок…');
    else if (!list.length && st.embedded) count = cargo ? t('No suitable open ships in this list.', 'В этом списке подходящих открытых судов нет.') : t('No suitable cargo in this list.', 'В этом списке подходящих грузов нет.');
    else if (!list.length) count = cargo
      ? t('No suitable open ships on Bazar right now. Your cargo stays on Bazar for 96 hours; open it in «My Circulations» to see the ships that have come since.', 'Подходящих открытых судов на Базаре сейчас нет. Ваш груз стоит на Базаре 96 часов; откройте его в «Моих рассылках», чтобы увидеть суда, пришедшие позже.')
      : t('No suitable cargo on Bazar right now. Your ship stays on Bazar for 96 hours; open her in «My Circulations» to see the cargo that has come since.', 'Подходящих грузов на Базаре сейчас нет. Ваше судно стоит на Базаре 96 часов; откройте его в «Моих рассылках», чтобы увидеть грузы, пришедшие позже.');
    else count = (cargo ? t('Suitable open ships: ', 'Подходящих открытых судов: ') : t('Suitable cargoes: ', 'Подходящих грузов: ')) + list.length
      + (offMap ? ' · ' + t('not on the map (port unknown): ', 'нет на карте (порт не распознан): ') + offMap + ' — ' + t('see the list', 'смотрите список') : '');
    if (st.state === 'ready' && !coordsOf(cargo ? 'cargo' : 'ship', st.focus.own)) count += ' ' + (st.embedded ? (cargo ? t('The loading port of this cargo is not on the map.', 'Порта погрузки этого груза нет на карте.') : t('The port where this ship opens is not on the map.', 'Порта открытия этого судна нет на карте.'))
      : cargo ? t('The loading port of your cargo is not on the map.', 'Порта погрузки вашего груза нет на карте.') : t('The port where your ship opens is not on the map.', 'Порта открытия вашего судна нет на карте.'));
    st.shown = on;
    if (el('chmap-list')) el('chmap-list').innerHTML = rows;
    if (el('chmap-count')) el('chmap-count').textContent = '';
    if (el('chmap-focus-count')) el('chmap-focus-count').textContent = count;
    if (el('chmap-hint')) el('chmap-hint').style.display = 'none';
  }
  function visibleCargo(until) {
    return !st.cargo ? [] : st.data.cargoes.filter(function (c) { return portCoords(c.load_port, c.load_country) && sizePasses('cargo', c) && passes(c, [c.cargo_name, c.load_port, c.discharge_port, c.ref].join(' '), until); });
  }
  function visibleShips(until) {
    // case 870: a ship the publisher called «on subs» is not an open ship until the subjects are lifted
    return !st.ships ? [] : st.data.positions.filter(function (p) { return (p.status || 'open') === 'open' && portCoords(p.open_place, p.open_country) && sizePasses('ship', p) && passes(p, [p.ship_name, p.ship_type, p.open_place, p.ref].join(' '), until); });
  }
  // Port-to-port flows of the cargo signals on the map: how many signals, how much cargo, the commonest cargo.
  function flows(cargoes) {
    var by = {};
    cargoes.forEach(function (c) {
      if (!portCoords(c.discharge_port, c.discharge_country)) return;
      var key = String(c.load_port).toLowerCase() + '>' + String(c.discharge_port).toLowerCase();
      var f = by[key] = by[key] || { from: c.load_port, to: c.discharge_port, fromAt: portCoords(c.load_port, c.load_country), toAt: portCoords(c.discharge_port, c.discharge_country), signals: 0, mt: 0, cargo: {} };
      f.signals += 1;
      var n = Number(String(c.qty_min || '').replace(/[\s,]/g, '')); if (isFinite(n) && c.unit !== 'm3') f.mt += n;
      var name = String(c.cargo_name || '?'); f.cargo[name] = (f.cargo[name] || 0) + 1;
    });
    return Object.keys(by).map(function (k) {
      var f = by[k]; f.top = Object.keys(f.cargo).sort(function (a, b) { return f.cargo[b] - f.cargo[a]; })[0]; return f;
    }).sort(function (a, b) { return b.signals - a.signals; });
  }
  function timelineMoment() { return Date.now() - (WINDOW_HOURS / TL_STEP_HOURS - st.step) * TL_STEP_HOURS * HOUR; }

  // ---- the screen -------------------------------------------------------------------------------------------------
  function check(key, label) { return '<label class="chmap-check"><input type="checkbox" data-qa="chmap-show-' + key + '"' + (st[key] ? ' checked' : '') + ' onchange="SkipiCharteringMap.show(\'' + key + '\',this.checked)"> ' + esc(label) + '</label>'; }
  function panelHtml() {
    if (st.focus) return '<div class="chmap-count" id="chmap-count" data-qa="chmap-count"></div><div class="chmap-list" id="chmap-list" data-qa="chmap-list"></div>';
    // Case 866: the panel carries no mode switches — Flows and Timeline are not offered.
    var h = '<div class="chmap-checks">' + check('cargo', t('Cargo', 'Грузы')) + (st.mode === 'flows' ? '' : check('ships', t('Open ships', 'Открытые суда'))) + '</div>';
    h += '<input type="search" class="chmap-input" data-qa="chmap-search" placeholder="' + esc(t('Cargo, port or ship', 'Груз, порт или судно')) + '" value="' + esc(st.q) + '" oninput="SkipiCharteringMap.search(this.value)">';
    if (st.mode !== 'timeline') {
      h += '<select class="chmap-input" data-qa="chmap-age" onchange="SkipiCharteringMap.age(this.value)">' + [['', t('Last 96 hours', 'Последние 96 часов')], ['6', t('Last 6 hours', 'Последние 6 часов')], ['24', t('Last 24 hours', 'Последние 24 часа')], ['72', t('Last 72 hours', 'Последние 72 часа')]]
        .map(function (o) { return '<option value="' + o[0] + '"' + (st.age === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>';
      h += sizeHtml();
    }
    return h + '<div class="chmap-count" id="chmap-count" data-qa="chmap-count"></div><div class="chmap-list" id="chmap-list" data-qa="chmap-list"></div>';
  }
  function timelineHtml() {
    return '<div class="chmap-tl" data-qa="chmap-timeline"><button type="button" class="chmap-tl-btn" data-qa="chmap-tl-back" onclick="SkipiCharteringMap.step(-1)">‹</button>'
      + '<button type="button" class="chmap-tl-btn" id="chmap-tl-play" data-qa="chmap-tl-play" onclick="SkipiCharteringMap.play()">' + (st.playing ? '❚❚' : '▶') + '</button>'
      + '<button type="button" class="chmap-tl-btn" data-qa="chmap-tl-forward" onclick="SkipiCharteringMap.step(1)">›</button>'
      + '<input type="range" class="chmap-tl-slider" id="chmap-tl-slider" data-qa="chmap-tl-slider" min="0" max="' + (WINDOW_HOURS / TL_STEP_HOURS) + '" step="1" value="' + st.step + '" oninput="SkipiCharteringMap.slide(this.value)">'
      + '<span class="chmap-tl-date" id="chmap-tl-date" data-qa="chmap-tl-date"></span></div>';
  }
  function html() {
    if (st.state === 'failed') return '<div class="chmap-note" data-qa="chmap-failed">' + esc(t('The map could not read the market. Check the connection and open it again.', 'Карта не смогла прочитать рынок. Проверьте связь и откройте её ещё раз.')) + '</div>';
    return (st.focus ? '<div class="chmap-col">' + focusHtml() : '') + '<div class="chmap-shell">'
      // task 149: inside the panel of matches the panel itself has the switch «List / Map» — a second «List» on the map is not drawn
      + (st.focus && st.embedded ? '' : '<button type="button" class="chmap-filter-btn" data-qa="chmap-filter-btn" onclick="SkipiCharteringMap.toggleFilters()">' + esc(st.focus ? t('List', 'Список') : t('Filters', 'Фильтры')) + '</button>')
      // case 919 (owner 20.12.2026): on a phone the open panel covered the map and its «Filters» button — its own close
      // button stands first in it and sticks to its top however long the list is (shown only where the panel slides in)
      + '<div class="chmap-side" id="chmap-side" data-qa="chmap-side"><button type="button" class="chmap-side-close" data-qa="chmap-side-close" aria-label="' + esc(t('Close the filters', 'Закрыть фильтры')) + '" onclick="SkipiCharteringMap.closeFilters()">'
      + '<span aria-hidden="true">✕</span> ' + esc(t('Close', 'Закрыть')) + '</button>' + panelHtml() + '</div>'
      + '<div class="chmap-wrap"><div id="chmap-canvas" class="chmap-canvas" data-qa="chmap-canvas"></div><div class="chmap-hint" id="chmap-hint" data-qa="chmap-hint" style="display:none;"></div><div class="chmap-card" id="chmap-card" data-qa="chmap-card" style="display:none;"></div>'
      + (st.mode === 'timeline' ? timelineHtml() : '') + '</div></div>' + (st.focus ? '</div>' : '');
  }
  function listRow(kind, x, title, sub) {
    return '<div class="chmap-row" data-qa="chmap-row-' + kind + '" role="button" tabindex="0" onclick="SkipiCharteringMap.focus(\'' + kind + '\',\'' + esc(String(x.id)).replace(/[^m0-9]/g, '') + '\')"><div class="chmap-row-title">' + esc(title) + '</div><div class="chmap-row-sub">' + esc(sub) + '</div></div>';
  }
  function popupHtml(kind, x) {
    var title = kind === 'cargo' ? cargoTitle(x) : shipTitle(x), sub = kind === 'cargo' ? route(x) : (x.open_place || '');
    return '<div class="chmap-pop"><b>' + esc(title) + '</b><br>' + esc(sub) + (ageText(x) ? '<br><span class="chmap-pop-age">' + esc(ageText(x)) + '</span>' : '')
      + '<br><a href="#" data-qa="chmap-open" onclick="SkipiCharteringMap.open(\'' + kind + '\',\'' + esc(String(x.id)).replace(/[^m0-9]/g, '') + '\');return false;">' + esc(st.embedded ? t('Open the candidate', 'Открыть кандидата') : t('Open in Bazar', 'Открыть на Базаре')) + '</a></div>';
  }

  // ---- case 782, step 2 (owner 16.12.2026): marks that stand close together become one mark with their number, and on
  // a phone the card of a mark comes up from the bottom of the map instead of a bubble beside the dot ----------------
  var CLUSTER_PX = 26, cardAt = 0;
  // pure: points [{px, py}] → groups of their indexes; a point joins the first group whose first point is within the radius
  function clusters(points, radius) {
    var groups = [];
    points.forEach(function (p, i) {
      for (var g = 0; g < groups.length; g++) {
        var o = points[groups[g][0]], dx = o.px - p.px, dy = o.py - p.py;
        if (dx * dx + dy * dy <= radius * radius) { groups[g].push(i); return; }
      }
      groups.push([i]);
    });
    return groups;
  }
  function placeOf(m) { return m.kind === 'cargo' ? (m.x.load_port || '') : (m.x.open_place || ''); }
  function clusterTitle(members) {
    var by = {}, top = '', cargo = 0, ships = 0;
    members.forEach(function (m) { var n = placeOf(m); by[n] = (by[n] || 0) + 1; if (!top || by[n] > by[top]) top = n; if (m.kind === 'cargo') cargo += 1; else ships += 1; });
    var parts = []; if (cargo) parts.push(t('cargo ', 'грузы ') + cargo); if (ships) parts.push(t('ships ', 'суда ') + ships);
    return (top ? top + (Object.keys(by).length > 1 ? t(' and nearby', ' и рядом') : '') + ' · ' : '') + parts.join(' · ');
  }
  function clusterHtml(members) {
    return '<div class="chmap-pop chmap-pop-list" data-qa="chmap-cluster-list"><b>' + esc(clusterTitle(members)) + '</b>' + members.map(function (m) {
      var x = m.x, title = m.kind === 'cargo' ? cargoTitle(x) : shipTitle(x), sub = m.kind === 'cargo' ? route(x) : (x.open_place || '');
      return '<a href="#" class="chmap-pop-row" data-qa="chmap-cluster-row" onclick="SkipiCharteringMap.open(\'' + m.kind + '\',\'' + esc(String(x.id)).replace(/[^m0-9]/g, '') + '\');return false;"><span class="chmap-pop-row-title">' + esc(title) + '</span><span class="chmap-pop-row-sub">' + esc(sub + (ageText(x) ? ' · ' + ageText(x) : '')) + '</span></a>';
    }).join('') + '</div>';
  }
  function phone() {
    try { var c = el('chmap-canvas'), w = (c && c.clientWidth) || (typeof window !== 'undefined' && window.innerWidth) || 1024; return w < 640; } catch (e) { return false; }
  }
  function hideCard() { var card = el('chmap-card'); if (card) { card.style.display = 'none'; card.innerHTML = ''; } }
  // the card of a mark: a bubble at the mark on a wide screen, a sheet at the bottom of the map on a phone
  function showCard(content, at) {
    if (phone()) {
      var card = el('chmap-card'); if (!card) return;
      try { if (map) map.closePopup(); } catch (e) { /* none open */ }
      card.innerHTML = '<button type="button" class="chmap-card-close" data-qa="chmap-card-close" aria-label="' + esc(t('Close', 'Закрыть')) + '" onclick="SkipiCharteringMap.closeCard()">&times;</button>' + content;
      card.style.display = ''; cardAt = Date.now();
      // the map may be taller than the screen: bring the sheet into view
      try { if (card.scrollIntoView) card.scrollIntoView({ block: 'nearest', behavior: 'smooth' }); } catch (e) { /* an old browser: the sheet is still there */ }
      return;
    }
    hideCard();
    if (map && typeof L !== 'undefined') L.popup({ maxWidth: 300 }).setLatLng(at).setContent(content).openOn(map);
  }
  function drawCluster(members, at) {
    var n = members.length, size = n < 10 ? 26 : n < 100 ? 32 : 38;
    var marker = L.marker(at, { riseOnHover: true, icon: L.divIcon({ className: '', iconSize: [size, size], iconAnchor: [size / 2, size / 2],
      html: '<div class="chmap-cluster" data-qa="chmap-cluster" style="width:' + size + 'px;height:' + size + 'px;line-height:' + size + 'px;">' + n + '</div>' }) });
    if (!phone()) marker.bindTooltip(esc(clusterTitle(members)), { className: 'chmap-label', direction: 'top', offset: [0, -size / 2] });   // under a finger the label only repeats the sheet
    marker.on('click', function () {
      var same = members.every(function (m) { return m.at[0] === members[0].at[0] && m.at[1] === members[0].at[1]; });
      // marks of one port never part, and at the closest view there is nowhere further to go: show what is there
      if (same || map.getZoom() >= map.getMaxZoom()) { showCard(clusterHtml(members), at); return; }
      map.fitBounds(L.latLngBounds(members.map(function (m) { return m.at; })), { padding: [40, 40], maxZoom: map.getMaxZoom() });
    });
    layer.addLayer(marker);
  }
  // the cargo and ship marks of this view: alone as before, close together as one mark with their number
  function drawMarks(cargoes, ships, plain) {
    var marks = cargoes.map(function (c) { return { kind: 'cargo', x: c, at: portCoords(c.load_port, c.load_country) }; })
      .concat(ships.map(function (p) { return { kind: 'ship', x: p, at: portCoords(p.open_place, p.open_country) }; }));
    var zoom = map.getZoom(), points = marks.map(function (m) { var q = map.project(m.at, zoom); return { px: q.x, py: q.y }; });
    clusters(points, CLUSTER_PX).forEach(function (g) {
      var first = marks[g[0]];
      if (g.length === 1) { if (first.kind === 'cargo') drawCargo(first.x, plain); else drawShip(first.x); return; }
      var members = g.map(function (i) { return marks[i]; }), lat = 0, lon = 0;
      members.forEach(function (m) { lat += m.at[0]; lon += m.at[1]; if (m.kind === 'cargo') drawCargoRoute(m.x); });
      drawCluster(members, [lat / members.length, lon / members.length]);
    });
  }

  // ---- the map (Leaflet), carried over: skipi-broker dist/map.js:614 (_vizInitMap) ---------------------------------
  function initMap() {
    if (map || typeof L === 'undefined' || !el('chmap-canvas')) return map;
    map = L.map('chmap-canvas', { worldCopyJump: true, preferCanvas: true, zoomControl: true, attributionControl: false, minZoom: 2, maxZoom: 8 });
    map.getContainer().classList.add('chmap-bg');
    // 1.4.0 (case 886): the border between the panels moves — the map follows the width of its place
    if (watcher) { try { watcher.disconnect(); } catch (e) { /* gone */ } watcher = null; }
    if (typeof ResizeObserver === 'function' && root) { watcher = new ResizeObserver(function () { if (map) { try { map.invalidateSize(); } catch (e) { /* the container may be gone */ } } }); watcher.observe(root); }
    map.setView([30, 25], 3);
    var land = L.layerGroup().addTo(map);
    layer = L.layerGroup().addTo(map);
    // case 782: what stands close together depends on the view — the marks are gathered again after every zoom
    map.on('zoomend', function () { if (st.mode !== 'flows') redraw(); });
    map.on('click', function () { if (Date.now() - cardAt > 400) hideCard(); });   // a tap on a dot reaches the map too
    // Sea is the background, land comes from the bundled outline: no tiles, nothing asked from the network.
    fetch('leaflet/world.geojson').then(function (r) { return r.json(); }).then(function (gj) {
      var light = document.documentElement.getAttribute('data-theme') !== 'dark';
      L.geoJSON(gj, { style: function () { return { fillColor: light ? '#f4f7fb' : '#1a2535', fillOpacity: 1, color: light ? '#8a9bb0' : '#3d5775', weight: 0.7, opacity: 0.9, interactive: false }; } }).addTo(land);
      try { map.invalidateSize(); } catch (e) { /* the container may be gone */ }
    }).catch(function () { /* the outline is decoration: the signals are drawn without it */ });
    [50, 150, 350, 800].forEach(function (d) { setTimeout(function () { try { if (map) map.invalidateSize(); } catch (e) { /* gone */ } }, d); });
    return map;
  }
  function drawCargo(c, plain) {
    var from = portCoords(c.load_port, c.load_country), color = flowColor(c.cargo_name);
    var marker = plain ? L.circleMarker(from, { radius: 6, color: color, weight: 2, fillColor: color, fillOpacity: 0.55 })
      : L.marker(from, { riseOnHover: true, icon: L.divIcon({ className: '', iconSize: [14, 14], iconAnchor: [7, 7],
        html: '<div class="chmap-pulse"><div class="ring" style="border-color:' + color + ';"></div><div class="core" style="background:' + color + ';box-shadow:0 0 6px ' + rgba(color, 0.55) + ';"></div></div>' }) });
    marker.bindTooltip(esc(cargoTitle(c)) + '<br>' + esc(route(c)), { className: 'chmap-label', direction: 'top', offset: [0, -10] });
    bindCard(marker, 'cargo', c, from);
    layer.addLayer(marker);
    drawCargoRoute(c);
  }
  function bindCard(marker, kind, x, at) {
    if (phone()) marker.on('click', function () { showCard(popupHtml(kind, x), at); }); else marker.bindPopup(popupHtml(kind, x));
  }
  function drawCargoRoute(c) {
    var from = portCoords(c.load_port, c.load_country), to = portCoords(c.discharge_port, c.discharge_country), color = flowColor(c.cargo_name);
    if (to) {
      layer.addLayer(L.polyline([from, to], { color: color, weight: 1.6, opacity: 0.55, dashArray: '4 6' }));
      layer.addLayer(L.circleMarker(to, { radius: 3.5, color: color, weight: 1.2, fillColor: color, fillOpacity: 0.45 }).bindTooltip('↓ ' + esc(c.discharge_port || '?'), { className: 'chmap-label', direction: 'top', offset: [0, -4] }));
    }
  }
  function drawShip(p) {
    var at = portCoords(p.open_place, p.open_country), marker = L.circleMarker(at, { radius: 5, color: SHIP_COLOR, weight: 2, fillColor: SHIP_COLOR, fillOpacity: 0.55 });
    marker.bindTooltip(esc(shipTitle(p)) + '<br>@ ' + esc(p.open_place || '?'), { className: 'chmap-label', direction: 'top', offset: [0, -6] });
    bindCard(marker, 'ship', p, at);
    layer.addLayer(marker);
  }
  function redraw() {
    if (st.focus) { redrawFocus(); return; }
    var until = st.mode === 'timeline' ? timelineMoment() : null, cargoes = visibleCargo(until), ships = st.mode === 'flows' ? [] : visibleShips(until);
    var rows = '', count, hint = '';
    if (map && layer) layer.clearLayers();
    if (st.mode === 'flows') {
      var fl = flows(cargoes);
      fl.forEach(function (f) {
        rows += '<div class="chmap-row" data-qa="chmap-row-flow"><div class="chmap-row-title">' + esc(f.from + ' → ' + f.to) + '</div><div class="chmap-row-sub">' + esc(t('signals ', 'сигналов ') + f.signals + ' · ' + f.top + (f.mt ? ' · ' + (f.mt >= 1e6 ? (f.mt / 1e6).toFixed(1) + 'M' : Math.round(f.mt / 1000) + 'k') + ' mt' : '')) + '</div></div>';
        if (!map || !layer) return;
        var from = f.fromAt, to = f.toAt, color = flowColor(f.top);
        layer.addLayer(L.polyline([from, to], { color: color, weight: 1 + Math.log(1 + f.signals) * 1.6, opacity: 0.78 }).bindTooltip('<b>' + esc(f.from + ' → ' + f.to) + '</b><br>' + esc(t('signals: ', 'сигналов: ') + f.signals) + '<br>' + esc(f.top), { className: 'chmap-label', direction: 'top', sticky: true }));
        layer.addLayer(L.circleMarker(from, { radius: 4, color: color, weight: 1.2, fillColor: color, fillOpacity: 0.85 }));
        layer.addLayer(L.circleMarker(to, { radius: 3.5, color: '#e55561', weight: 1.2, fillColor: '#e55561', fillOpacity: 0.7 }));
      });
      count = t('Port pairs: ', 'Пар портов: ') + fl.length;
      if (!fl.length) hint = t('No cargo signals with both ports known in this selection.', 'В этой выборке нет грузов, у которых известны оба порта.');
    } else {
      cargoes.forEach(function (c) { rows += listRow('cargo', c, cargoTitle(c), route(c) + (ageText(c) ? ' · ' + ageText(c) : '')); });
      ships.forEach(function (p) { rows += listRow('ship', p, shipTitle(p), (p.open_place || '') + (ageText(p) ? ' · ' + ageText(p) : '')); });
      if (map && layer) drawMarks(cargoes, ships, st.mode === 'timeline');
      count = t('Cargo ', 'Грузы ') + cargoes.length + ' · ' + t('ships ', 'суда ') + ships.length;
      // said plainly: a signal whose port is not in the table of coordinates is on Bazar but not on the map
      var off = (st.cargo ? st.data.cargoes.filter(function (c) { return !portCoords(c.load_port, c.load_country); }).length : 0) + (st.ships ? st.data.positions.filter(function (p) { return !portCoords(p.open_place, p.open_country); }).length : 0);
      if (off && until === null) count += ' · ' + t('not on the map (port unknown): ', 'нет на карте (порт не распознан): ') + off;
      if (sizeSet()) {
        var unknown = (st.cargo ? st.data.cargoes.filter(function (c) { return !sizeOf('cargo', c); }).length : 0) + (st.ships ? st.data.positions.filter(function (p) { return !sizeOf('ship', p); }).length : 0);
        if (unknown) count += ' · ' + t('size not stated, hidden: ', 'размер не указан, скрыто: ') + unknown;
      }
      if (!cargoes.length && !ships.length) hint = st.state === 'loading' ? t('Loading the market…', 'Загружаю рынок…') : t('Nothing to show for this selection.', 'По этой выборке показать нечего.');
    }
    st.shown = cargoes.concat(ships);
    if (el('chmap-list')) el('chmap-list').innerHTML = rows;
    if (el('chmap-count')) el('chmap-count').textContent = count;
    if (el('chmap-hint')) { el('chmap-hint').style.display = hint ? '' : 'none'; el('chmap-hint').textContent = hint; }
    if (st.mode === 'timeline' && el('chmap-tl-date')) el('chmap-tl-date').textContent = new Date(until).toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  }
  // the words and the reset button of the range; the handles are put back only when the range was reset or one of them
  // was stopped by the other (a handle under the finger is not touched otherwise)
  function sizePaint(handles) {
    if (el('chmap-size-text')) el('chmap-size-text').textContent = sizeText();
    if (el('chmap-size-reset')) el('chmap-size-reset').style.display = sizeSet() ? '' : 'none';
    if (typeof document.querySelectorAll !== 'function') return;
    var inputs = document.querySelectorAll('.chmap-size-range');
    for (var i = 0; i < inputs.length && i < 2; i++) if (handles || Number(inputs[i].value) !== st.size[i]) inputs[i].value = st.size[i];
  }
  function render() {
    stop();
    if (map) { try { map.remove(); } catch (e) { /* already gone */ } map = null; layer = null; }
    if (!root) return;
    root.innerHTML = html();
    if (st.state !== 'failed') initMap();
    redraw();
  }
  function stop() { st.playing = false; if (raf && typeof cancelAnimationFrame === 'function') cancelAnimationFrame(raf); raf = null; if (el('chmap-tl-play')) el('chmap-tl-play').textContent = '▶'; }
  function find(kind, id) {
    var list = kind === 'cargo' ? st.data.cargoes : st.data.positions;
    for (var i = 0; i < list.length; i++) if (String(list[i].id) === String(id)) return list[i];
    return null;
  }

  var watcher = null;
  window.SkipiCharteringMap = {
    VERSION: '1.4.3',
    // deps: market() → Promise {cargoes, positions}; lang(); open(kind, id) — show the record on Bazar;
    // portCoords(name, country) → [lat, lon] | null — optional, for the ports the table does not know
    mount: function (container, d) {
      root = container; deps = d || {}; asked = {}; st.state = 'loading'; st.embedded = !!deps.embedded;
      var f = deps.focus; st.focus = f && f.own && (f.kind === 'cargo' || f.kind === 'pos') ? { kind: f.kind, own: f.own, ids: (f.ids || []).map(String), fitted: false } : null;
      if (st.focus) st.mode = 'map'; st.data = { cargoes: [], positions: [] }; render();
      Promise.resolve().then(function () { return deps.market(); }).then(function (res) {
        if (root !== container) return;
        st.data = { cargoes: (res && res.cargoes) || [], positions: (res && res.positions) || [] }; st.state = 'ready'; redraw();
      }, function () { if (root !== container) return; st.state = 'failed'; render(); });
    },
    unmount: function () { stop(); if (watcher) { try { watcher.disconnect(); } catch (e) { /* gone */ } watcher = null; } if (map) { try { map.remove(); } catch (e) { /* gone */ } } map = null; layer = null; root = null; },
    // 1.4.0 (case 886): the home moves the drawn map to a new place of the same panel and hands over the matches as they stand now
    host: function () { return root; },
    refocus: function (f) {
      if (!st.focus || !f || !f.own) return;
      var ids = (f.ids || []).map(String);
      st.focus.own = f.own;
      if (ids.join(',') !== st.focus.ids.join(',')) { st.focus.ids = ids; if (st.state === 'ready') redraw(); }
      if (map) { try { map.invalidateSize(); } catch (e) { /* the container may be gone */ } }
    },
    mode: function (m) { if (['map', 'flows', 'timeline'].indexOf(m) < 0) return; st.mode = m; render(); },
    show: function (key, on) { if (key === 'cargo' || key === 'ships') { st[key] = !!on; redraw(); } },
    age: function (v) { st.age = ['', '6', '24', '72'].indexOf(String(v)) >= 0 ? String(v) : ''; redraw(); },
    search: function (v) { st.q = String(v || ''); redraw(); },
    // case 836: a handle of the size range moved — the marks follow at once, the map itself is not drawn anew
    size: function (i, v) {
      var n = Math.round(Number(v)), max = SIZE_STEPS.length - 1; if (!isFinite(n)) return;
      n = Math.max(0, Math.min(max, n));
      if (Number(i) === 0) st.size = [Math.min(n, st.size[1]), st.size[1]]; else st.size = [st.size[0], Math.max(n, st.size[0])];
      sizePaint(); redraw();
    },
    sizeReset: function () { st.size = [0, SIZE_STEPS.length - 1]; sizePaint(true); redraw(); },
    // case 1019: the showcase carries the range to the List and back — in tons, 0 or empty means «no limit». A range of
    // the List is widened to the steps of the scale: nothing the List shows is hidden on the map.
    sizeTons: function () { var lo = SIZE_STEPS[st.size[0]], hi = SIZE_STEPS[st.size[1]]; return [lo, hi === Infinity ? 0 : hi]; },
    sizeFromTons: function (lo, hi) {
      var max = SIZE_STEPS.length - 1, a = 0, b = max, i; lo = tons(lo); hi = tons(hi);
      if (lo !== null) for (i = 0; i < max; i++) if (SIZE_STEPS[i] <= lo) a = i;
      if (hi !== null) for (i = max; i > 0; i--) if (SIZE_STEPS[i] >= hi) b = i;
      st.size = [a, Math.max(a, b)]; sizePaint(true); redraw();
    },
    toggleFilters: function () { var side = el('chmap-side'); if (side && side.classList) side.classList.toggle('open'); },
    // case 919: back to the map — the filters stay as they are, nothing is drawn anew
    closeFilters: function () { var side = el('chmap-side'); if (side && side.classList) side.classList.remove('open'); },
    slide: function (v) { var n = Math.round(Number(v)); st.step = Math.max(0, Math.min(WINDOW_HOURS / TL_STEP_HOURS, isFinite(n) ? n : 0)); redraw(); },
    step: function (delta) { this.slide(st.step + delta); if (el('chmap-tl-slider')) el('chmap-tl-slider').value = st.step; },
    // the play button of the source: one step every 700 ms, stops at «now»
    play: function () {
      if (st.playing) { stop(); return; }
      if (st.step >= WINDOW_HOURS / TL_STEP_HOURS) this.slide(0);
      st.playing = true; if (el('chmap-tl-play')) el('chmap-tl-play').textContent = '❚❚';
      var self = this, last = 0;
      var frame = function (ts) {
        if (!st.playing) return;
        if (!root || !el('chmap-canvas')) { stop(); return; }   // the screen was left
        if (!last) last = ts;
        if (ts - last >= 700) { last = ts; if (st.step >= WINDOW_HOURS / TL_STEP_HOURS) { stop(); return; } self.step(1); }
        raf = requestAnimationFrame(frame);
      };
      raf = requestAnimationFrame(frame);
    },
    focus: function (kind, id) {
      var x = find(kind === 'cargo' ? 'cargo' : 'ship', id); if (!x) return;
      var at = kind === 'cargo' ? portCoords(x.load_port, x.load_country) : portCoords(x.open_place, x.open_country);
      if (!at) { if (st.focus) this.open(kind, id); return; }
      if (!map) return;
      map.setView(at, Math.max(map.getZoom(), 5));
      // the mark itself may stand inside a gathered one: the card is shown for the record, not for its dot
      showCard(popupHtml(kind === 'cargo' ? 'cargo' : 'ship', x), at);
      var side = el('chmap-side'); if (side && side.classList) side.classList.remove('open');
    },
    closeCard: hideCard,
    // case 827: out of the matches — to the whole market, or back to the published record
    clearFocus: function () { st.focus = null; render(); },
    back: function () { if (st.focus && typeof deps.back === 'function') deps.back(st.focus.kind, st.focus.own); },
    open: function (kind, id) { if (typeof deps.open === 'function') deps.open(kind === 'cargo' ? 'cargo' : 'ship', id); },
    // for tests and for the home: the pure parts
    _portCoords: portCoords, _tableCoords: tableCoords, _areaCoords: areaCoords, _flowColor: flowColor, _flows: flows, _clusters: clusters, _clusterTitle: clusterTitle, _clusterHtml: clusterHtml, _sizeOf: sizeOf, _qty: qty, _sizeText: sizeText, _state: st
  };
})();

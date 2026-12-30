// Skipi Port DB — the «База портов» screen: find a port, read and leave a review.
//
// Owner, 26.11.2026: «нужно дать пользователям найти порт и оставить по нему отзыв. а с
// наполнением мы разберемся позже»; «сюрвей и отзыв. сход на берег, бюрократия и ограничения
// и так далее, пока эти 2».
//
// The port list is @skipi/ports (dist/skipi-ports.js + dist/skipi-ports.data.js, UN/LOCODE,
// pinned by dist/PORTS_VERSION) — read-only, works without the network. What people say about
// a port lives with the Skipi account on the server; the home passes `deps.invoke`, and the
// native commands (commands/port_reviews.rs) keep the account session to themselves.
//
// Classic script: window.SkipiPortDb.mount(container, deps). All port strings are escaped here
// (the module hands them out raw).
(function (global) {
  'use strict';

  // Chips of a review (owner 27.11.2026, «как в Bolt»): a good rating (4–5) names what is good,
  // a low one (1–3) names what is wrong. The keys are the server's (webapp/port_reviews.py).
  var TAGS_GOOD = [
    { key: 'shore_leave', en: 'Shore leave', ru: 'Сход на берег' },
    { key: 'easy_clearance', en: 'Easy clearance', ru: 'Лёгкое оформление' },
    { key: 'seamans_club', en: 'Seamen\'s club', ru: 'Клуб моряков' },
    { key: 'shopping', en: 'Shopping', ru: 'Магазины' },
    { key: 'shuttle_bus', en: 'Shuttle bus', ru: 'Шаттл-автобус' }
  ];
  var TAGS_BAD = [
    { key: 'no_shore_leave', en: 'No shore leave', ru: 'Нет схода на берег' },
    { key: 'bureaucracy', en: 'Heavy bureaucracy', ru: 'Сложная бюрократия' },
    { key: 'commercial_pressure', en: 'Commercial pressure', ru: 'Коммерческое давление' },
    { key: 'not_seafarer_friendly', en: 'Not good for seafarers', ru: 'Моряку здесь плохо' },
    { key: 'bribes', en: 'Bribes', ru: 'Взятки' }
  ];
  var GOOD_FROM = 4;
  function tagsFor(stars) { return stars >= GOOD_FROM ? TAGS_GOOD : TAGS_BAD; }
  function tagLabel(key) {
    var all = TAGS_GOOD.concat(TAGS_BAD);
    for (var i = 0; i < all.length; i++) if (all[i].key === key) return t(all[i].en, all[i].ru);
    return '';
  }
  // Case 505 (owner 05.12.2026): the author's trust level is shown as one word — how complete the profile is
  // and how the person uses Skipi; no points, and not a check of what the review says.
  function levelWord(key) {
    if (key === 'established') return t('Established contribution', 'Устойчивый вклад');
    if (key === 'active') return t('Active participant', 'Активный участник');
    if (key === 'starting') return t('Starting out', 'На старте');
    return '';
  }
  // «Skipi · SK-7F3A9C · Chief Officer · Bulk Carrier · Active participant» — never a name.
  function signature(x) {
    var parts = ['Skipi'];
    if (x && x.author) parts.push(String(x.author));
    if (x && x.rank) parts.push(String(x.rank));
    if (x && x.vessel_type) parts.push(typeName(x.vessel_type));   // case 660: «General Cargo», as the filter names it
    var level = levelWord(x && x.author_level);
    if (level) parts.push(level);
    return parts.join(' · ');
  }
  function chipsText(tags) {
    var h = '';
    (tags || []).forEach(function (k) { var l = tagLabel(k); if (l) h += '<span class="pdb-chip pdb-chip-static">' + esc(l) + '</span>'; });
    return h ? '<div class="pdb-chips">' + h + '</div>' : '';
  }
  var FUNCTIONS = {
    '1': ['Sea port', 'Морской порт'], '2': ['Rail terminal', 'Ж/д терминал'], '3': ['Road terminal', 'Автотерминал'],
    '4': ['Airport', 'Аэропорт'], '5': ['Postal exchange', 'Почтовый узел'], '6': ['Inland clearance depot', 'Внутренний терминал'],
    '7': ['Fixed transport (pipeline, platform)', 'Стационарный объект (трубопровод, платформа)'], 'B': ['Border crossing', 'Пограничный переход']
  };
  var TEXT_MAX = 2000;
  var LIMIT = 50;
  var RATINGS_TTL_MS = 5 * 60 * 1000;

  var root = null;
  var deps = {};
  var state = { query: '', country: '', reviewed: false, code: null, tab: null, data: 'idle', ratings: {}, ratingsAt: 0, ratingsBusy: false, slots: {} };

  function ru() { try { return deps.lang && deps.lang() === 'ru'; } catch (e) { return false; } }
  function t(en, rus) { return ru() ? rus : en; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function ports() { return global.SkipiPorts; }
  function toast(msg, kind) { if (typeof deps.toast === 'function') deps.toast(msg, kind || 'info'); }
  // tasks/040: the home may put its own markup into the card of a port (`deps.portExtra(port, countryName, tabKey)` — the
  // pane of one of the home's tabs, case 733) and under the list (`deps.listExtra()`) — the chartering set of a port.
  // Both are optional and return ready, escaped HTML.
  function extra(name, a, b, c) { try { return typeof deps[name] === 'function' ? String(deps[name](a, b, c) || '') : ''; } catch (e) { return ''; } }

  var countryNames = null, countryNamesLang = '';
  function countryName(cc) {
    var lang = ru() ? 'ru' : 'en';
    if (countryNamesLang !== lang) {
      countryNamesLang = lang;
      try { countryNames = new Intl.DisplayNames([lang], { type: 'region' }); } catch (e) { countryNames = null; }
    }
    try { var n = countryNames && countryNames.of(cc); return n && n !== cc ? n : cc; } catch (e) { return cc; }
  }

  function coordText(c) {
    function part(v, pos, neg, width) {
      var a = Math.abs(v), d = Math.floor(a), m = Math.round((a - d) * 60);
      if (m === 60) { d += 1; m = 0; }
      var ds = String(d); while (ds.length < width) ds = '0' + ds;
      return ds + '°' + (m < 10 ? '0' : '') + m + '′' + (v < 0 ? neg : pos);
    }
    return part(c.lat, 'N', 'S', 2) + ' ' + part(c.lon, 'E', 'W', 3);
  }
  function dateText(iso) { return String(iso || '').slice(0, 10); }

  function slot(code) {
    if (!state.slots[code]) state.slots[code] = { data: null, busy: false, error: '', stars: 0, text: '', touched: false, saving: false, reported: {} };
    return state.slots[code];
  }
  function ratingOf(code) {
    var s = state.slots[code];
    var r = (s && s.data && s.data.rating) || state.ratings[code];
    return r && r.count > 0 && typeof r.average === 'number' ? r : null;
  }

  // ---- data loading -------------------------------------------------------
  function ensureData() {
    if (global.SKIPI_PORTS_DATA) { state.data = 'ready'; return; }
    if (state.data === 'loading') return;
    state.data = 'loading';
    var s = global.document.createElement('script');
    s.src = 'skipi-ports.data.js';
    s.onload = function () { state.data = global.SKIPI_PORTS_DATA ? 'ready' : 'failed'; pm.key = ''; rerender(); };
    s.onerror = function () { state.data = 'failed'; rerender(); };
    global.document.head.appendChild(s);
  }
  // ---- case 839 (owner 23.12.2026, canon 4): «a module opens its screen at once» ----
  // The ratings of ports and the feed of reviews as they were last read are kept on the device; the screen is drawn from
  // them before anything is asked, the server is read behind it, and the list is drawn again only if the answer differs.
  var KEPT_KEY = 'skipi-pdb-kept-v1', keptSeeded = false;
  function keptRead() { try { var r = JSON.parse(global.localStorage.getItem(KEPT_KEY) || 'null'); return r && typeof r === 'object' ? r : {}; } catch (e) { return {}; } }
  function keptWrite(part) {
    try { var r = keptRead(); Object.keys(part).forEach(function (k) { r[k] = part[k]; }); global.localStorage.setItem(KEPT_KEY, JSON.stringify(r)); } catch (e) {}
  }
  function keptSeed() {
    if (keptSeeded) return;
    keptSeeded = true;
    var r = keptRead();
    if (!state.ratingsAt && r.ratings && typeof r.ratings === 'object') state.ratings = r.ratings;
    if (!feed.at && Array.isArray(r.items)) { feed.items = r.items; feed.own = typeof r.own === 'string' ? r.own : ''; }
  }
  function keptForget() { keptSeeded = false; state.ratings = {}; state.ratingsAt = 0; feed.items = []; feed.own = ''; feed.at = 0; try { global.localStorage.removeItem(KEPT_KEY); } catch (e) {} }
  function loadRatings() {
    if (typeof deps.invoke !== 'function' || state.ratingsBusy) return;
    if (state.ratingsAt && Date.now() - state.ratingsAt < RATINGS_TTL_MS) return;
    state.ratingsBusy = true;
    Promise.resolve().then(function () { return deps.invoke('port_ratings'); }).then(function (res) {
      var next = (res && res.ratings && typeof res.ratings === 'object') ? res.ratings : {}, same = JSON.stringify(next) === JSON.stringify(state.ratings);
      state.ratings = next;
      state.ratingsAt = Date.now(); state.ratingsBusy = false;
      keptWrite({ ratings: next });
      if (!same && (!state.code || pm.screen === 'map')) renderResults();
    }, function () { state.ratingsBusy = false; });
  }
  // ---- case 505 (owner 04.12.2026): the screen opens on what seafarers wrote about ports lately ----
  // By default - reviews from people on the same vessel type as the reader; a tap on a type adds or removes it,
  // «All types» shows everything. The choice is kept on the device.
  var FEED_KEY = 'skipi-pdb-feed-types-v1', FEED_LIMIT = 30;
  var feed = { items: [], at: 0, busy: false, own: '', types: null }; // types: null = own type; [] = all; list = chosen
  function typeKey(v) { return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, ''); }
  // a type saved as a key («bulk_carrier») is shown as words
  function typeName(v) { var n = String(v || '').trim(); return /^[a-z0-9_]+$/.test(n) ? n.replace(/_/g, ' ').replace(/\b\w/g, function (c) { return c.toUpperCase(); }) : n; }
  function feedChosen() { return feed.types ? feed.types : (feed.own ? [typeKey(feed.own)] : []); }
  function feedKeep() {
    try { if (feed.types === null) global.localStorage.removeItem(FEED_KEY); else global.localStorage.setItem(FEED_KEY, JSON.stringify(feed.types)); } catch (e) {}
  }
  function loadFeed() {
    if (typeof deps.invoke !== 'function' || feed.busy) return;
    if (feed.at && Date.now() - feed.at < RATINGS_TTL_MS) return;
    feed.busy = true;
    try { var kept = JSON.parse(global.localStorage.getItem(FEED_KEY) || 'null'); feed.types = Array.isArray(kept) ? kept.filter(function (x) { return typeof x === 'string'; }) : null; } catch (e) { feed.types = null; }
    var own = feed.own, face = JSON.stringify([feed.own, feed.items]);   // what the kept copy put on the screen
    Promise.resolve().then(function () { return deps.invoke('get_seafarer_personal'); }).then(function (p) {
      own = String((p && p.preferred_vessel_types) || '').split(',')[0].trim();
    }, function () { own = ''; }).then(function () { return deps.invoke('port_reviews_recent', { limit: FEED_LIMIT }); }).then(function (res) {
      feed.own = own;
      feed.items = (res && Array.isArray(res.reviews)) ? res.reviews : [];
      feed.at = Date.now(); feed.busy = false;
      keptWrite({ items: feed.items, own: feed.own });
      if (JSON.stringify([feed.own, feed.items]) !== face && (!state.code || pm.screen === 'map')) renderResults();
    }, function () { feed.busy = false; });
  }
  // Case 733-30 (owner 16.12.2026): the vessel type is one pill of the filter row — «Vessel type: all ▾» — next to the
  // country; one type at a time (the chips of case 505 let several be on at once). The choice is still kept on the device.
  function feedTypes() {
    var seen = {}, types = [];
    if (feed.own) { seen[typeKey(feed.own)] = 1; types.push(feed.own); }
    feed.items.forEach(function (x) { var k = typeKey(x && x.vessel_type); if (k && !seen[k]) { seen[k] = 1; types.push(String(x.vessel_type)); } });
    return types;
  }
  function typePillHtml() {
    var types = feedTypes(), chosen = feedChosen()[0] || '';
    if (!types.length) return '';
    return '<select class="pdb-pill" data-qa="port-feed-types" aria-label="' + esc(t('Vessel type', 'Тип судна')) + '" onchange="SkipiPortDb.feedPick(this.value)">'
      + '<option value=""' + (chosen ? '' : ' selected') + '>' + esc(t('Vessel type: all', 'Тип судна: все')) + '</option>'
      + types.map(function (name) {
        var k = typeKey(name);
        return '<option value="' + esc(k) + '"' + (k === chosen ? ' selected' : '') + '>' + esc(typeName(name) + (feed.own && k === typeKey(feed.own) ? t(' · my type', ' · мой тип') : '')) + '</option>';
      }).join('') + '</select>';
  }
  function shortDate(iso) { var m = /^(\d{4})-(\d\d)-(\d\d)/.exec(String(iso || '')); return m ? m[3] + '.' + m[2] : ''; }
  // «14.12 · Chief Officer · Tanker · Active participant» — a short line of the feed; never a name
  function feedLine(x) {
    return [shortDate(x.updated_at), x.rank ? String(x.rank) : '', x.vessel_type ? typeName(x.vessel_type) : '', levelWord(x.author_level), x.mine ? t('yours', 'ваш') : ''].filter(Boolean).join(' · ');
  }
  function feedHtml() {
    if (!feed.items.length) return '';
    var chosen = feedChosen();
    var shown = chosen.length ? feed.items.filter(function (x) { return chosen.indexOf(typeKey(x && x.vessel_type)) >= 0; }) : feed.items;
    var h = '<div class="pdb-section-title" data-qa="port-feed">' + esc(t('Latest reviews', 'Свежие отзывы')) + '</div>';
    if (!shown.length) {
      return h + '<div class="pdb-note" data-qa="port-feed-none">' + esc(t('No recent reviews from this vessel type yet. Reviews from other types: ' + feed.items.length + '.',
        'От этого типа судов свежих отзывов пока нет. Отзывов от других типов: ' + feed.items.length + '.'))
        + ' <button type="button" class="pdb-link" onclick="SkipiPortDb.feedAll()">' + esc(t('Show all', 'Показать все')) + '</button></div>';
    }
    shown.forEach(function (x) {
      var code = String(x.code || ''), p = null; try { p = ports().lookup(code); } catch (e) {}
      if (!p) return;
      h += '<div class="pdb-row pdb-feed-card" role="button" tabindex="0" data-qa="port-feed-row" onclick="SkipiPortDb.open(\'' + esc(p.code) + '\')" onkeydown="if(event.key===\'Enter\')SkipiPortDb.open(\'' + esc(p.code) + '\')">'
        + '<span class="pdb-review-head"><span class="pdb-head-main"><span class="pdb-row-name">' + esc(p.name) + '</span> <span class="pdb-badge">' + esc(ports().formatCode(p.code) || p.code) + '</span></span>'
        + '<span class="pdb-review-stars">' + lampHtml(x.stars) + esc(markWord(x.stars)) + '</span></span>'
        + '<span class="pdb-review-by">' + esc(feedLine(x)) + '</span>'
        + chipsText(x.tags) + (x.text ? '<span class="pdb-review-text">' + esc(x.text) + '</span>' : '') + '</div>';
    });
    return h;
  }
  function loadPort(code) {
    var s = slot(code);
    if (typeof deps.invoke !== 'function' || s.busy) return;
    s.busy = true; s.error = '';
    Promise.resolve().then(function () { return deps.invoke('port_reviews_list', { code: code }); }).then(function (res) {
      s.busy = false; s.data = res || {};
      if (!s.touched) { s.stars = (s.data.mine && s.data.mine.stars) || 0; s.text = (s.data.mine && s.data.mine.text) || ''; s.tags = ((s.data.mine && s.data.mine.tags) || []).slice(); }
      if (state.code === code) rerender();
    }, function (err) {
      s.busy = false; s.error = String(err || 'failed');
      if (state.code === code) rerender();
    });
  }

  // ---- search list --------------------------------------------------------
  function found() {
    var P = ports();
    var q = state.query.trim();
    if (!q && !state.country) return null;
    var opts = { limit: LIMIT };
    if (state.country) opts.country = state.country;
    var list = P.search(q, opts);
    return state.reviewed ? list.filter(function (p) { return !!ratingOf(p.code); }) : list;
  }
  function reviewedPorts() {
    var P = ports(), out = [];
    Object.keys(state.ratings).forEach(function (code) {
      var p = null; try { p = P.lookup(code); } catch (e) {}
      if (p && ratingOf(code)) out.push(p);
    });
    out.sort(function (a, b) { return state.ratings[b.code].count - state.ratings[a.code].count || a.name.localeCompare(b.name); });
    return out.slice(0, LIMIT);
  }
  function rowHtml(p) {
    var r = ratingOf(p.code);
    return '<button type="button" class="pdb-row" data-qa="port-row-' + esc(p.code) + '" onclick="SkipiPortDb.open(\'' + esc(p.code) + '\')">'
      + '<span class="pdb-row-main"><span class="pdb-row-name">' + esc(p.name) + '</span>'
      + '<span class="pdb-row-sub">' + esc(countryName(p.country)) + '</span></span>'
      + (r ? '<span class="pdb-rating" title="' + esc(reviewsWord(r.count)) + '">' + esc(num(r.average)) + lampHtml(levelOf(r)) + '</span>' : '')
      + '<span class="pdb-code">' + esc(ports().formatCode(p.code) || p.code) + '</span></button>';
  }
  function resultsHtml() {
    if (state.data === 'failed') return '<div class="pdb-note pdb-err">' + esc(t('The port list could not be loaded.', 'Не удалось загрузить список портов.')) + '</div>';
    if (state.data !== 'ready' || !ports()) return '<div class="pdb-note">' + esc(t('Loading ports…', 'Загружаю порты…')) + '</div>';
    var list = found();
    if (list === null) {
      var rated = reviewedPorts();
      var latest = state.data === 'ready' ? feedHtml() : '';
      var h = latest ? '' : '<div class="pdb-note">' + esc(t('Type a port name or a UN/LOCODE code, or pick a country.', 'Введите название порта или код UN/LOCODE либо выберите страну.')) + '</div>';
      h += latest;
      if (rated.length) h += '<div class="pdb-section-title">' + esc(t('Ports with reviews', 'Порты с отзывами')) + '</div>' + rated.map(rowHtml).join('');
      return h;
    }
    if (!list.length) return '<div class="pdb-note" data-qa="port-none">' + esc(state.reviewed ? t('No port with reviews found. Switch «Only with reviews» off to see every port.', 'Портов с отзывами не найдено. Выключите «Только с отзывами», чтобы увидеть все порты.')
      : t('No port found. Check the spelling or try the code, e.g. NL RTM.', 'Порт не найден. Проверьте написание или введите код, например NL RTM.')) + '</div>';
    return list.map(rowHtml).join('')
      + (list.length >= LIMIT ? '<div class="pdb-note">' + esc(t('First ' + LIMIT + ' shown — refine the search.', 'Показаны первые ' + LIMIT + ' — уточните запрос.')) + '</div>' : '');
  }
  function countriesHtml() {
    var P = ports();
    if (state.data !== 'ready' || !P) return '';
    var list = P.countries().map(function (c) { return { code: c.code, name: countryName(c.code), ports: c.ports }; });
    list.sort(function (a, b) { return a.name.localeCompare(b.name, ru() ? 'ru' : 'en'); });
    return '<select class="pdb-pill" data-qa="port-country" aria-label="' + esc(t('Country', 'Страна')) + '" onchange="SkipiPortDb.country(this.value)">'
      + '<option value="">' + esc(t('Country: all', 'Страна: все')) + '</option>'
      + list.map(function (c) { return '<option value="' + esc(c.code) + '"' + (c.code === state.country ? ' selected' : '') + '>' + esc(c.name) + ' (' + c.ports + ')</option>'; }).join('')
      + '</select>';
  }
  function listHtml() {
    var release = ''; try { release = ports() && state.data === 'ready' ? ports().dataVersion() : ''; } catch (e) {}
    return '<div class="pdb-wrap" data-qa="port-db">'
      + '<div class="pdb-search"><input type="search" class="pdb-input" id="pdb-q" data-qa="port-search" autocomplete="off" autocapitalize="off" spellcheck="false" '
      + 'placeholder="' + esc(t('Port name or UN/LOCODE', 'Название порта или UN/LOCODE')) + '" value="' + esc(state.query) + '" oninput="SkipiPortDb.search(this.value)"></div>'
      // case 733-30: the filters are pills in one row that scrolls sideways
      + '<div class="pdb-filters" data-qa="port-filters">' + countriesHtml() + '<span id="pdb-type-slot">' + typePillHtml() + '</span>'
      + '<button type="button" class="pdb-pill' + (state.reviewed ? ' on' : '') + '" data-qa="port-only-reviewed" aria-pressed="' + (state.reviewed ? 'true' : 'false') + '" onclick="SkipiPortDb.onlyReviewed()">' + esc(t('Only with reviews', 'Только с отзывами')) + '</button></div>'
      // a chartering account's own ports come first (table of the mock-up: My ports · Latest reviews · Ports with reviews)
      // Case 873: while a port is being searched the answer stands right under the field — on a phone the
      // long list of own ports pushed it below the keyboard. The own ports step aside and return with an empty field.
      + (profile() === 'chartering' ? '<div id="pdb-own"' + (searching() ? ' hidden' : '') + '>' + extra('listExtra') + '</div>' : '')
      + '<div id="pdb-results" class="pdb-results">' + resultsHtml() + '</div>' + (profile() === 'chartering' ? '' : extra('listExtra'))
      + (release ? '<div class="pdb-foot">' + esc(t('Port list: UN/LOCODE ' + release, 'Список портов: UN/LOCODE ' + release)) + '</div>' : '')
      + '</div>';
  }

  // ---- port page ----------------------------------------------------------
  function reviewItemHtml(x, s, signedIn) {
    return '<div class="pdb-review" data-qa="port-review-' + esc(x.id) + '"><div class="pdb-review-head"><span class="pdb-review-stars">' + lampHtml(x.stars) + esc(markWord(x.stars)) + '</span><span class="pdb-review-date">' + esc(dateText(x.updated_at)) + '</span></div>'
      + '<div class="pdb-review-by">' + esc(signature(x) + (x.mine ? t(' · yours', ' · ваш') : '')) + '</div>'
      // A placeholder: the trust rating is a separate case, not built yet.
      + '<div class="pdb-review-by" data-qa="port-review-trust">' + esc(t('Trust rating: not calculated yet', 'Рейтинг доверия: пока не рассчитан')) + '</div>' + chipsText(x.tags)
      + (x.text ? '<div class="pdb-review-text">' + esc(x.text) + '</div>' : '')
      + (signedIn && !x.mine ? (s.reported[x.id]
        ? '<div class="pdb-hint">' + esc(t('Reported. Thank you.', 'Жалоба отправлена. Спасибо.')) + '</div>'
        : '<button type="button" class="pdb-link" onclick="SkipiPortDb.report(' + Number(x.id) + ')">' + esc(t('Report', 'Пожаловаться')) + '</button>') : '')
      + '</div>';
  }
  function reviewsHtml(code, s) {
    var d = s.data || {}, signedIn = !!d.signed_in, r = ratingOf(code);
    var h = '<div class="pdb-block" data-qa="port-reviews"><div class="pdb-block-title">' + esc(t('Ratings and reviews', 'Оценки и отзывы')) + '</div>'
      + '<div class="pdb-summary">' + (r ? '<span class="pdb-avg">' + esc(markWord(levelOf(r))) + '</span> ' + esc(scoreLine(r)) : esc(t('No ratings yet.', 'Оценок пока нет.'))) + '</div>';
    var named = d.tags || {}, namedHtml = '';
    TAGS_GOOD.concat(TAGS_BAD).forEach(function (tag) {
      if (named[tag.key] > 0) namedHtml += '<span class="pdb-chip pdb-chip-static">' + esc(t(tag.en, tag.ru)) + ' · ' + Number(named[tag.key]) + '</span>';
    });
    if (namedHtml) h += '<div class="pdb-chips" data-qa="port-tags-summary">' + namedHtml + '</div>';
    // a seafarer has the question at the foot of the card on every tab; the other profiles keep it here
    if (profile() !== 'seafarer') h += mineHtml(code, s);
    // Every review is listed the way other people see it — the author's own too (owner 27.11.2026).
    var listed = d.reviews || [];
    if (listed.length) h += '<div class="pdb-mine-title" data-qa="port-review-list">' + esc(t('Reviews · ' + listed.length, 'Отзывы · ' + listed.length)) + '</div>';
    listed.forEach(function (x) { h += reviewItemHtml(x, s, signedIn); });
    if (d.more) h += '<div class="pdb-note">' + esc(t('The latest 50 reviews are shown.', 'Показаны 50 последних отзывов.')) + '</div>';
    return h + '</div>';
  }
  function feedbackHtml(code) {
    var s = slot(code);
    if (!s.data) {
      if (s.busy) return '<div class="pdb-block"><div class="pdb-note">' + esc(t('Loading the reviews…', 'Загружаю отзывы…')) + '</div></div>';
      return '<div class="pdb-block" data-qa="port-feedback-off"><div class="pdb-note">' + esc(t('Reviews are not available right now. Check the connection.', 'Отзывы сейчас недоступны. Проверьте связь.')) + '</div>'
        + '<button type="button" class="pdb-btn" onclick="SkipiPortDb.reload()">' + esc(t('Try again', 'Повторить')) + '</button></div>';
    }
    return reviewsHtml(code, s);
  }
  // ---- case 733-30 «Сводка сверху» (owner 16.12.2026) --------------------------------------------------------
  // The card of a port: a short head (name, code, rating), three tiles with what matters to the profile, two buttons
  // and the tab rail of Skipi (733-33, `deps.rail` — the home's one component). The set of tabs depends on the profile:
  //   seafarer   — Shore and clearance · Reviews · Overview
  //   crewing    — Crew change · Overview · Reviews
  //   chartering — the home's own tabs of the account's port set (`deps.portTabs`) · Overview · Reviews
  var SHORE_KEYS = ['shore_leave', 'no_shore_leave', 'shopping', 'seamans_club', 'shuttle_bus', 'not_seafarer_friendly'];
  var CLEARANCE_KEYS = ['easy_clearance', 'bureaucracy', 'commercial_pressure', 'bribes'];
  var CREW_KEYS = ['easy_clearance', 'bureaucracy', 'bribes', 'shuttle_bus', 'shore_leave'];
  var CREW_REVIEW_KEYS = ['easy_clearance', 'bureaucracy', 'bribes'];
  function profile() {
    var k = ''; try { k = typeof deps.profile === 'function' ? String(deps.profile() || '') : ''; } catch (e) {}
    return k === 'crewing' || k === 'chartering' ? k : 'seafarer';
  }
  function hostList(name, p) {
    try { var l = typeof deps[name] === 'function' ? deps[name](p) : null; return Array.isArray(l) ? l : []; } catch (e) { return []; }
  }
  function tabsFor(p) {
    var overview = { key: 'overview', label: t('Overview', 'Обзор') }, reviews = { key: 'reviews', label: t('Reviews', 'Отзывы') };
    var kind = profile();
    if (kind === 'crewing') return [{ key: 'crew', label: t('Crew change', 'Смена экипажа') }, overview, reviews];
    if (kind === 'chartering') {
      var own = hostList('portTabs', p).filter(function (x) { return x && /^[a-z][a-z0-9_]*$/.test(String(x.key || '')) && x.key !== 'overview' && x.key !== 'reviews'; })
        .map(function (x) { return { key: String(x.key), label: t(String(x.en || ''), String(x.ru || '')), host: true }; });
      return own.concat([overview, reviews]);
    }
    return [{ key: 'shore', label: t('Ashore', 'Как на берегу') }, reviews, overview];
  }
  function isBad(key) { return TAGS_BAD.some(function (x) { return x.key === key; }); }
  function named(s) { return (s && s.data && s.data.tags) || {}; }
  function tile(label, value, sub) {
    return '<div class="pdb-tile"><span class="pdb-tile-label">' + esc(label) + '</span><span class="pdb-tile-value">' + esc(value) + '</span><span class="pdb-tile-sub">' + esc(sub) + '</span></div>';
  }
  function tilesHtml(p, s) {
    var kind = profile(), h = '';
    if (kind === 'chartering') {
      hostList('portTiles', p).slice(0, 3).forEach(function (x) { if (x && x.value) h += tile(x.label, x.value, x.sub); });
    }
    return h ? '<div class="pdb-tiles" data-qa="port-tiles">' + h + '</div>' : '';
  }
  function actionsHtml(p) {
    var kind = profile(), h = '';
    function button(label, call, qa) { return '<button type="button" class="pdb-btn pdb-outline" data-qa="' + qa + '" onclick="SkipiPortDb.' + call + '()">' + esc(label) + '</button>'; }
    if (kind === 'seafarer') h += button(t('Rate the port', 'Оценить порт'), 'rate', 'port-rate');
    if (kind === 'chartering') {
      var label = ''; try { label = typeof deps.portAction === 'function' ? String(deps.portAction(p) || '') : ''; } catch (e) {}
      if (label) h += button(label, 'act', 'port-own-action');
    }
    return '<div class="pdb-actions pdb-actions-row" data-qa="port-actions">' + h + button(t('Copy the code', 'Скопировать код'), 'copy', 'port-copy') + '</div>';
  }
  function kv(items) {
    var h = '';
    items.forEach(function (x) { if (x) h += '<div class="pdb-kv-item"' + (x[2] ? ' data-qa="' + x[2] + '"' : '') + '><span class="pdb-label">' + esc(x[0]) + '</span><span class="pdb-value">' + x[1] + '</span></div>'; });
    return '<div class="pdb-kv">' + h + '</div>';
  }
  // «Shore leave ▬▬▬▬▬▬ 6»: how many reviews of this port named the chip; what is wrong is drawn in red.
  function barsHtml(title, keys, s, total) {
    var n = named(s), h = '<div class="pdb-section-title">' + esc(title) + '</div>';
    keys.forEach(function (k) {
      var c = Number(n[k]) || 0, w = total > 0 ? Math.min(100, Math.round(c * 100 / total)) : 0;
      h += '<div class="pdb-bar-row" data-qa="port-bar-' + k + '"><span class="pdb-bar-name">' + esc(tagLabel(k)) + '</span>'
        + '<span class="pdb-bar"><i class="' + (isBad(k) ? 'pdb-bar-bad' : 'pdb-bar-good') + '" style="width:' + w + '%"></i></span><span class="pdb-bar-n">' + c + '</span></div>';
    });
    return h;
  }
  function coordsValue(p) {
    return p.coords ? esc(coordText(p.coords)) : '<span class="pdb-muted">' + esc(t('no coordinates in UN/LOCODE ' + ports().dataVersion(), 'координат нет в UN/LOCODE ' + ports().dataVersion())) + '</span>';
  }
  function waitingHtml(code) {   // the reviews are still on their way, or did not come
    var s = slot(code);
    return s.data ? '' : feedbackHtml(code);
  }
  function shoreHtml(p, s) {
    var wait = waitingHtml(p.code); if (wait) return wait;
    var r = ratingOf(p.code);
    if (!r) return '<div class="pdb-note" data-qa="port-shore-none">' + esc(t('Nobody has told about this port yet. Be the first — it takes a minute.', 'Этот порт ещё никто не оценил. Нажмите «Оценить порт» — это займёт минуту.')) + '</div>';
    var said = ((s.data && s.data.reviews) || []).filter(function (x) { return x && x.text; })[0];
    return (said ? '<div class="pdbm-said" data-qa="port-said"><p>' + esc(said.text) + '</p><span>' + esc(signature(said)) + '</span></div>' : '')
      + barsHtml(t('Shore', 'Берег'), SHORE_KEYS, s, r.count) + barsHtml(t('Clearance', 'Оформление'), CLEARANCE_KEYS, s, r.count)
      + '<div class="pdb-note pdb-note-box">' + esc(t('How many of ' + r.count + ' review(s) named each point. Reviews from all vessel types.', 'Сколько из ' + r.count + ' отзывов отметили пункт. Отзывы всех типов судов.')) + '</div>';
  }
  function crewHtml(p, s) {
    var fn = p.functions || [], has = function (f) { return fn.indexOf(f) >= 0; };
    var h = kv([
      [t('Airport', 'Аэропорт'), esc(has('4') ? t('yes, in the UN/LOCODE code', 'есть в коде UN/LOCODE') : t('not in the UN/LOCODE code', 'нет в коде UN/LOCODE'))],
      [t('Rail and road terminal', 'Ж/д и автотерминал'), esc(has('2') || has('3') ? t('yes', 'есть') : t('no', 'нет'))],
      [t('Position', 'Координаты'), coordsValue(p)]
    ]);
    var wait = waitingHtml(p.code); if (wait) return h + wait;
    var r = ratingOf(p.code), d = s.data || {};
    if (!r) return h + '<div class="pdb-note" data-qa="port-crew-none">' + esc(t('No reviews of this port yet.', 'Отзывов об этом порте пока нет.')) + '</div>';
    h += barsHtml(t('Clearance by reviews', 'Оформление по отзывам'), CREW_KEYS, s, r.count);
    var about = (d.reviews || []).filter(function (x) { return (x.tags || []).some(function (k) { return CREW_REVIEW_KEYS.indexOf(k) >= 0; }); });
    if (about.length) {
      h += '<div class="pdb-section-title" data-qa="port-crew-reviews">' + esc(t('Reviews about clearance · ' + about.length, 'Отзывы об оформлении · ' + about.length)) + '</div>';
      about.forEach(function (x) { h += reviewItemHtml(x, s, !!d.signed_in); });
    }
    return h;
  }
  function overviewHtml(p) {
    var P = ports(), release = P.dataVersion();
    var fns = (p.functions || []).map(function (f) { var n = FUNCTIONS[f]; return n ? t(n[0], n[1]) : f; }).join(', ');
    return kv([
      ['UN/LOCODE', esc(P.formatCode(p.code) || p.code)],
      [t('Country', 'Страна'), esc(countryName(p.country))],
      [t('Position', 'Координаты'), coordsValue(p), 'port-coords'],
      fns ? [t('Facilities', 'Функции'), esc(fns)] : null,
      p.nameAscii && p.nameAscii !== p.name ? [t('Name in Latin letters', 'Название латиницей'), esc(p.nameAscii)] : null
    ]) + '<div class="pdb-foot">' + esc(t('Port list: UN/LOCODE ' + release, 'Список портов: UN/LOCODE ' + release)) + '</div>';
  }
  function portHtml() {
    var P = ports(), p = null;
    try { p = P.lookup(state.code); } catch (e) {}
    var back = '<button type="button" class="pdb-back" data-qa="port-back" onclick="SkipiPortDb.back()">‹ ' + esc(t('Ports', 'Порты')) + '</button>';
    if (!p) return '<div class="pdb-wrap">' + back + '<div class="pdb-note">' + esc(t('Port not found.', 'Порт не найден.')) + '</div></div>';
    var s = slot(p.code), r = ratingOf(p.code), tabs = tabsFor(p), on = tabs[0];
    tabs.forEach(function (x) { if (x.key === state.tab) on = x; });
    var pane = on.host ? extra('portExtra', p, countryName(p.country), on.key)
      : on.key === 'shore' ? shoreHtml(p, s) : on.key === 'crew' ? crewHtml(p, s) : on.key === 'reviews' ? feedbackHtml(p.code) : overviewHtml(p);
    return '<div class="pdb-wrap pdbm-port" data-qa="port-page">' + back + headHtml(p, r)
      + tilesHtml(p, s) + actionsHtml(p)
      + (typeof deps.rail === 'function' ? String(deps.rail(tabs.map(function (x) { return [x.key, x.label]; }), on.key, 'SkipiPortDb.tab', 'port-rail')) : '')
      + '<div class="pdb-pane" data-qa="port-pane-' + on.key + '">' + pane + '</div>'
      + (profile() === 'seafarer' && s.data ? mineHtml(p.code, s) : '') + '</div>';
  }

  // [port-map-967:begin]
  // Case 967 (owner 22.12.2026): «заходишь и тебе открывается вид… только карта… а для того чтобы посмотреть и
  // повзаимодействовать с портом переходим в вид [порта]». The screen opens with a night chart of the world: every
  // port people have reviewed is a beacon, and its brightness is the crews' mark (1–5). A tap flies to the port and
  // opens its card; «Map» returns to the same place. The outline is the one the app already carries for the
  // chartering map (leaflet/world.geojson, Natural Earth) — the home hands it over through `deps.world()`.
  // Owner 22.12.2026, second note: no «light the beacon» calls — one question everywhere, «Каково там моряку?»,
  // and a slider of five words instead of five buttons. The server keeps the same 1–5.
  var LEVEL_WORDS = [['Not rated yet', 'Пока без оценки'], ['Bad', 'Плохо'], ['So-so', 'Так себе'], ['Fine', 'Нормально'], ['Good', 'Хорошо'], ['Excellent', 'Отлично']];
  function levelOf(r) { return r ? Math.max(1, Math.min(5, Math.round(r.average))) : 0; }
  function markWord(l) { var w = LEVEL_WORDS[l] || LEVEL_WORDS[0]; return t(w[0], w[1]); }
  function num(x) { var s = (Math.round(x * 10) / 10).toFixed(1); return ru() ? s.replace('.', ',') : s; }
  function reviewsWord(n) {
    if (!ru()) return n + (n === 1 ? ' review' : ' reviews');
    var d = n % 10, h = n % 100;
    return n + ' ' + (d === 1 && h !== 11 ? 'отзыв' : d > 1 && d < 5 && (h < 12 || h > 14) ? 'отзыва' : 'отзывов');
  }
  function scoreLine(r) {
    if (!r) return t('Nobody has left a review here yet', 'Здесь ещё никто не оставил отзыв');
    return num(r.average) + t(' out of 5, ', ' из 5, ') + reviewsWord(r.count) + (r.count < 3 ? t(', too few to judge', ', пока мало для вывода') : '');
  }
  function lampHtml(l) { return '<i class="pdbm-lamp pdbm-l' + l + '" aria-hidden="true"></i>'; }

  var PM_W = 1024, PM_MAXK = 1000, PM_FLYK = 300, PM_FACEK = 80, PM_NEARK = 60;
  function pmMerc(lat) { var f = Math.max(-85, Math.min(85, lat)) * Math.PI / 180; return (1 - Math.log(Math.tan(Math.PI / 4 + f / 2)) / Math.PI) / 2 * PM_W; }
  var PM_Y0 = pmMerc(78), PM_H = pmMerc(-58) - PM_Y0;
  function pmX(lon) { return (lon + 180) / 360 * PM_W; }
  function pmY(lat) { return pmMerc(lat) - PM_Y0; }
  function pmLon(x) { return x / PM_W * 360 - 180; }
  function pmLat(y) { return (2 * Math.atan(Math.exp(Math.PI * (1 - 2 * (y + PM_Y0) / PM_W))) - Math.PI / 2) * 180 / Math.PI; }
  var PM_NIGHT = { glow: ['#2A7C9B', '#3A8FAE'], land: '#0B2530', wide: 44 };
  var PM_DAY = { glow: ['#B5D2DB'], land: '#0B2530', wide: 22 };
  var PM_LOD = [0.5, 0.15, 0.02, 0];
  var pm = { screen: 'map', land: null, landState: 'idle', v: null, g: null, home: null, raf: 0, timer: 0, nearTimer: 0, pts: {}, start: null,
    dragged: false, touched: false, q: '', near: [], marks: [], key: '', bound: false };

  function pmThin(c, thr) {
    if (!thr) return c;
    var out = [c[0], c[1]], lx = c[0], ly = c[1], n = c.length, q = thr * thr, i, dx, dy;
    for (i = 2; i < n - 2; i += 2) { dx = c[i] - lx; dy = c[i + 1] - ly; if (dx * dx + dy * dy >= q) { lx = c[i]; ly = c[i + 1]; out.push(lx, ly); } }
    out.push(c[n - 2], c[n - 1]);
    return out.length >= 8 ? new Float32Array(out) : null;
  }
  // The outline as rings of chart points, each kept at four levels of detail: the whole world is drawn from a few
  // thousand points, a port from the full outline of what is in view.
  function pmBuild(gj) {
    var out = [];
    ((gj && gj.features) || []).forEach(function (f) {
      var g = f && f.geometry; if (!g) return;
      var polys = g.type === 'Polygon' ? [g.coordinates] : g.type === 'MultiPolygon' ? g.coordinates : [];
      polys.forEach(function (poly) {
        var ring = poly && poly[0]; if (!ring || ring.length < 4) return;
        var c = new Float32Array(ring.length * 2), x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9, i, x, y;
        for (i = 0; i < ring.length; i++) {
          x = pmX(Number(ring[i][0])); y = pmY(Number(ring[i][1])); c[i * 2] = x; c[i * 2 + 1] = y;
          if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
        }
        if (!(x1 >= x0) || y1 < 0 || y0 > PM_H) return;
        var size = Math.max(x1 - x0, y1 - y0);
        out.push({ x0: x0, y0: y0, x1: x1, y1: y1, l: PM_LOD.map(function (thr) { return size < thr * 1.5 ? null : pmThin(c, thr); }) });
      });
    });
    return out;
  }
  function pmLoadLand() {
    if (pm.landState !== 'idle' || typeof deps.world !== 'function') return;
    pm.landState = 'loading';
    Promise.resolve().then(function () { return deps.world(); }).then(function (gj) {
      pm.land = pmBuild(gj); pm.landState = pm.land.length ? 'ready' : 'failed'; pm.key = ''; pmAfter();
    }, function () { pm.landState = 'failed'; pmAfter(); });
  }
  // One drawing routine for the chart and for the «face» of a port in its card. `quick` is the chart in motion: the
  // land and a thin shoreline only. The soft shallow water around the land is a blurred shadow of the land, drawn
  // once the chart has come to rest — wide round strokes along the whole coast cost a phone seconds per frame.
  function pmDraw(cv, w, h, v, pal, quick) {
    var ctx = cv && cv.getContext ? cv.getContext('2d') : null;
    if (!ctx || !w || !h) return false;
    var dpr = Math.min(2, global.devicePixelRatio || 1), pw = Math.round(w * dpr), ph = Math.round(h * dpr);
    if (cv.width !== pw || cv.height !== ph) { cv.width = pw; cv.height = ph; }
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0); ctx.clearRect(0, 0, w, h);
    if (!pm.land) return false;
    var k = v.k, lod = k < 3 ? 0 : k < 25 ? 1 : k < 200 ? 2 : 3, hw = w / 2 / k, hh = h / 2 / k, pad = pal.wide / k;
    var vx0 = v.x - hw - pad, vx1 = v.x + hw + pad, vy0 = v.y - hh - pad, vy1 = v.y + hh + pad;
    var ex0 = vx0 - hw * 2, ex1 = vx1 + hw * 2, ey0 = vy0 - hh * 2, ey1 = vy1 + hh * 2, ox = w / 2 - v.x * k, oy = h / 2 - v.y * k;
    ctx.beginPath();
    for (var r = 0; r < pm.land.length; r++) {
      var ring = pm.land[r], c = ring.l[lod];
      if (!c || ring.x1 < vx0 || ring.x0 > vx1 || ring.y1 < vy0 || ring.y0 > vy1) continue;
      var n = c.length / 2, big = n > 300, inside = true, was = true, skipped = -1;
      for (var i = 0; i < n; i++) {
        var x = c[i * 2], y = c[i * 2 + 1];
        if (big) {
          inside = x > ex0 && x < ex1 && y > ey0 && y < ey1;
          // far from the view only every 16th point is kept — enough to close the shape
          if (!inside && !was && (i & 15) && i < n - 1) { skipped = i; continue; }
          if (inside && skipped >= 0) ctx.lineTo(c[skipped * 2] * k + ox, c[skipped * 2 + 1] * k + oy);
          skipped = -1; was = inside;
        }
        if (i) ctx.lineTo(x * k + ox, y * k + oy); else ctx.moveTo(x * k + ox, y * k + oy);
      }
      ctx.closePath();
    }
    var wide = Math.max(8, Math.min(pal.wide, k * 6));
    ctx.fillStyle = pal.land;
    if (!quick) {
      pal.glow.forEach(function (colour, at) { ctx.shadowColor = colour; ctx.shadowBlur = wide * dpr * (at ? 0.3 : 0.7); ctx.fill(); });
      ctx.shadowColor = 'transparent'; ctx.shadowBlur = 0;
    }
    ctx.fill();
    ctx.lineJoin = 'bevel'; ctx.strokeStyle = quick ? pal.glow[pal.glow.length - 1] : pal.land; ctx.lineWidth = quick ? 2 : 1; ctx.stroke();
    return true;
  }

  function pmDoc() { return global.document; }
  function pmChart() { var d = pmDoc(); return root && d && d.getElementById ? d.getElementById('pdbm-chart') : null; }
  function pmStill() { try { return !!(global.matchMedia && global.matchMedia('(prefers-reduced-motion: reduce)').matches); } catch (e) { return false; } }
  function pmMarkList() {
    var P = ports(), out = [], seen = {};
    if (state.data !== 'ready' || !P) return out;
    function add(code) {
      if (seen[code]) return; var p = null; try { p = P.lookup(code); } catch (e) {}
      if (!p || !p.coords) return;
      seen[code] = 1; out.push({ code: p.code, name: p.name, x: pmX(p.coords.lon), y: pmY(p.coords.lat), r: ratingOf(p.code) });
    }
    Object.keys(state.ratings).forEach(function (code) { if (ratingOf(code)) add(code); });
    if (state.code) add(state.code);
    pm.near.forEach(add);
    out.sort(function (a, b) { return (b.r ? b.r.count : 0) - (a.r ? a.r.count : 0) || (b.r ? b.r.average : 0) - (a.r ? a.r.average : 0) || a.name.localeCompare(b.name); });
    return out;
  }
  function pmMarksHtml() {
    pm.marks = pmMarkList();
    return pm.marks.map(function (m) {
      var l = levelOf(m.r);
      return '<button type="button" class="pdbm-mk" data-mark="' + esc(m.code) + '" data-qa="port-mark-' + esc(m.code) + '" aria-label="'
        + esc(m.name + ', ' + (m.r ? num(m.r.average) + t(' out of 5', ' из 5') : t('no reviews yet', 'отзывов нет'))) + '" onclick="SkipiPortDb.fly(\'' + esc(m.code) + '\')">'
        + '<span class="pdbm-spot">' + (l >= 4 ? '<span class="pdbm-beam"></span>' : '') + (l ? '<span class="pdbm-glow pdbm-g' + l + '"></span>' : '') + lampHtml(l) + '</span>'
        + '<span class="pdbm-name"><strong>' + esc(m.name) + '</strong>' + (m.r ? ' ' + esc(num(m.r.average)) : '') + '</span></button>';
    }).join('');
  }
  // What stands under the chart: what seafarers wrote lately (the feed of case 505), each line opens its port.
  function pmStripHtml() {
    var P = ports(), h = '', n = 0;
    if (state.data === 'ready' && P) feed.items.forEach(function (x) {
      if (n >= 3 || !x || !x.text) return;
      var p = null; try { p = P.lookup(String(x.code || '')); } catch (e) {}
      if (!p) return;
      n += 1;
      var who = [x.rank ? String(x.rank) : '', x.vessel_type ? typeName(x.vessel_type) : ''].filter(Boolean).join(', ');
      var text = String(x.text).length > 140 ? String(x.text).slice(0, 137).replace(/\s+\S*$/, '') + '…' : String(x.text);
      h += '<div class="pdbm-quote" data-qa="port-map-quote"><p>«' + esc(text) + '»</p><button type="button" class="pdbm-quote-port" onclick="SkipiPortDb.fly(\'' + esc(p.code) + '\',1)">' + esc(p.name) + '</button>'
        + (who ? '<span>, ' + esc(who) + '</span>' : '') + '</div>';
    });
    // UN/LOCODE gives no position for some ports (Batumi, Varna…): a reviewed one is named here instead of the chart
    var off = '';
    if (state.data === 'ready' && P) Object.keys(state.ratings).forEach(function (code) {
      var r = ratingOf(code), p = null; if (!r) return; try { p = P.lookup(code); } catch (e) {}
      if (p && !p.coords) off += '<button type="button" class="pdbm-quote-port" onclick="SkipiPortDb.fly(\'' + esc(p.code) + '\',1)">' + esc(p.name + ' ' + num(r.average)) + '</button>';
    });
    if (off) h += '<div class="pdbm-off" data-qa="port-map-off"><span>' + esc(t('Reviewed, but with no position in the port list:', 'С отзывами, но без координат в списке портов:')) + '</span>' + off + '</div>';
    return '<div class="pdbm-strip-lead"><h2>' + esc(t('How is it there for a seafarer?', 'Каково там моряку?')) + '</h2><p>'
      + esc(t('The brighter the beacon, the better crews rate the port. Tap a port to read and to tell.', 'Чем ярче маяк, тем выше оценка экипажей. Нажмите на порт, чтобы прочитать и рассказать.')) + '</p></div>' + h;
  }
  function pmNoteText() {
    if (state.data === 'failed') return t('The port list could not be loaded.', 'Не удалось загрузить список портов.');
    if (state.data !== 'ready') return t('Loading ports…', 'Загружаю порты…');
    if (pm.landState === 'failed') return t('The coastline could not be loaded. Ports still open.', 'Береговая линия не загрузилась. Порты открываются.');
    if (pm.landState === 'loading') return t('Drawing the coast…', 'Рисую берег…');
    return '';
  }
  var PM_EDGE = (function () { var d = 'M0,44'; for (var x = 0; x <= 2400; x += 15) d += 'L' + x + ',' + (20 + 5 * Math.sin(x / 1200 * Math.PI * 16) + 2.5 * Math.sin(x / 1200 * Math.PI * 6)).toFixed(1); return d + 'V44Z'; })();
  function pmBarHtml() {
    var map = pm.screen === 'map';
    function side(key, label) {
      return '<button type="button" data-qa="port-view-' + key + '" aria-pressed="' + (pm.screen === key ? 'true' : 'false') + '" onclick="SkipiPortDb.view(\'' + key + '\')">' + esc(label) + '</button>';
    }
    return '<div class="pdbm-bar' + (map ? ' pdbm-night' : '') + '" data-qa="port-view-bar">'
      + (map ? '<div class="pdbm-ask"><input type="search" id="pdbm-q" data-qa="port-map-search" autocomplete="off" autocapitalize="off" spellcheck="false" aria-label="' + esc(t('Find a port', 'Найти порт'))
        + '" placeholder="' + esc(t('Port or country', 'Порт или страна')) + '" value="' + esc(pm.q) + '" oninput="SkipiPortDb.mapSearch(this.value)"><div class="pdbm-found" id="pdbm-found" data-qa="port-map-found"' + (pm.q.trim() ? '' : ' hidden') + '>' + pmFoundHtml() + '</div></div>' : '<span></span>')
      + '<div class="pdbm-toggle" role="group" aria-label="' + esc(t('View', 'Вид')) + '">' + side('map', t('Chart', 'Карта')) + side('port', t('Ports', 'Порты')) + '</div></div>';
  }
  // «Port or country»: a port by its name or code first; a country by its name in the language of the screen.
  function pmFind(q) {
    var P = ports(), out = [], seen = {};
    function take(list) { list.forEach(function (p) { if (out.length < 6 && !seen[p.code]) { seen[p.code] = 1; out.push(p); } }); }
    take(P.search(q, { limit: 6 }));
    var low = q.toLowerCase();
    if (out.length < 6 && low.length >= 3) P.countries().forEach(function (c) {
      if (out.length < 6 && countryName(c.code).toLowerCase().indexOf(low) === 0) take(P.search('', { limit: 6, country: c.code }));
    });
    return out;
  }
  function pmFoundHtml() {
    var q = pm.q.trim();
    if (!q) return '';
    if (state.data === 'failed') return '<div class="pdbm-found-note">' + esc(t('The port list could not be loaded.', 'Не удалось загрузить список портов.')) + '</div>';
    if (state.data !== 'ready' || !ports()) return '<div class="pdbm-found-note">' + esc(t('Loading ports…', 'Загружаю порты…')) + '</div>';
    var list = pmFind(q);
    if (!list.length) return '<div class="pdbm-found-note" data-qa="port-map-none">' + esc(t('No port found. Check the spelling.', 'Порт не найден. Проверьте написание.')) + '</div>';
    return list.map(function (p) {
      var r = ratingOf(p.code);
      return '<button type="button" class="pdbm-found-row" data-qa="port-map-row-' + esc(p.code) + '" onclick="SkipiPortDb.fly(\'' + esc(p.code) + '\',1)"><span><strong>' + esc(p.name) + '</strong><span>' + esc(countryName(p.country)) + '</span></span>'
        + '<span class="pdbm-found-mark">' + (r ? esc(num(r.average)) : '') + lampHtml(levelOf(r)) + '</span></button>';
    }).join('');
  }
  function pmMapHtml() {
    return '<div class="pdbm-map" data-qa="port-map-screen">' + pmBarHtml()
      + '<div class="pdbm-chart" id="pdbm-chart" data-qa="port-map" onpointerdown="SkipiPortDb.mapDown(event)" onpointermove="SkipiPortDb.mapMove(event)" onpointerup="SkipiPortDb.mapUp(event)"'
      + ' onpointerleave="SkipiPortDb.mapUp(event)" onpointercancel="SkipiPortDb.mapUp(event)" onwheel="SkipiPortDb.mapWheel(event)">'
      + '<div class="pdbm-sea" aria-hidden="true"></div><canvas class="pdbm-land" id="pdbm-land" aria-hidden="true"></canvas>'
      + '<div id="pdbm-marks">' + pmMarksHtml() + '</div>'
      + '<div class="pdbm-zoom"><button type="button" data-qa="port-map-in" aria-label="' + esc(t('Zoom in', 'Приблизить')) + '" onclick="SkipiPortDb.mapZoom(1)">+</button>'
      + '<button type="button" data-qa="port-map-out" aria-label="' + esc(t('Zoom out', 'Отдалить')) + '" onclick="SkipiPortDb.mapZoom(-1)">−</button></div>'
      + '<div class="pdbm-note" id="pdbm-note" role="status">' + esc(pmNoteText()) + '</div>'
      + '<svg class="pdbm-edge" viewBox="0 0 2400 44" preserveAspectRatio="none" aria-hidden="true"><path d="' + PM_EDGE + '"></path></svg></div>'
      + '<div class="pdbm-strip" id="pdbm-strip" data-qa="port-map-strip">' + pmStripHtml() + '</div></div>';
  }
  function pmClamp() {
    var el = pmChart(), g = pm.g; if (!el || !el.clientWidth || !g) return;
    var w = el.clientWidth, h = el.clientHeight;
    g.k = Math.max(w / PM_W, h / PM_H, Math.min(PM_MAXK, g.k));
    var a = w / 2 / g.k, b = h / 2 / g.k;
    g.x = Math.max(a, Math.min(PM_W - a, g.x)); g.y = Math.max(b, Math.min(PM_H - b, g.y));
  }
  // The first look: every port with a review is in view.
  function pmFit() {
    var el = pmChart(); if (!el || !el.clientWidth) return;
    var rated = pm.marks.filter(function (m) { return m.r; }), w = el.clientWidth, h = el.clientHeight;
    if (!rated.length) { pm.g = { x: PM_W / 2, y: PM_H / 2, k: 0 }; pmClamp(); return; }
    var x0 = 1e9, y0 = 1e9, x1 = -1e9, y1 = -1e9;
    rated.forEach(function (m) { x0 = Math.min(x0, m.x); x1 = Math.max(x1, m.x); y0 = Math.min(y0, m.y); y1 = Math.max(y1, m.y); });
    pm.g = { x: (x0 + x1) / 2, y: (y0 + y1) / 2, k: Math.min(12, (w - 220) / Math.max(1, x1 - x0), (h - 140) / Math.max(1, y1 - y0)) };
    pmClamp();
  }
  function pmPaint(quick) {
    var el = pmChart(), v = pm.v; if (!el || !el.clientWidth || !v) return;
    var w = el.clientWidth, h = el.clientHeight, tx = w / 2 - v.x * v.k, ty = h / 2 - v.y * v.k;
    var key = [tx.toFixed(1), ty.toFixed(1), v.k.toFixed(4), w, h, pm.landState, pm.marks.length, quick ? 1 : 0].join(' ');
    if (key === pm.key) return;
    pm.key = key;
    pmDraw(pmDoc().getElementById('pdbm-land'), w, h, v, PM_NIGHT, quick);
    var nodes = el.querySelectorAll ? el.querySelectorAll('[data-mark]') : [], taken = [];
    for (var i = 0; i < nodes.length; i++) {
      var m = pm.marks[i], b = nodes[i]; if (!m) continue;
      var sx = tx + m.x * v.k, sy = ty + m.y * v.k, seen = sx > -30 && sx < w + 30 && sy > -30 && sy < h + 30;
      b.style.display = seen ? '' : 'none';
      if (!seen) continue;
      b.style.transform = 'translate(' + (sx - 22).toFixed(1) + 'px,' + (sy - 22).toFixed(1) + 'px)';
      // a name is written only where it does not run into a name already written (the most reviewed come first)
      var box = { x0: sx - 12, x1: sx + 30 + m.name.length * 9 + (m.r ? 34 : 0), y0: sy - 12, y1: sy + 12 }, hit = false;
      for (var j = 0; j < taken.length; j++) { var o = taken[j]; if (box.x0 < o.x1 && box.x1 > o.x0 && box.y0 < o.y1 && box.y1 > o.y0) { hit = true; break; } }
      if (b.classList) b.classList.toggle('pdbm-bare', hit);
      taken.push(hit ? { x0: sx - 12, x1: sx + 12, y0: sy - 12, y1: sy + 12 } : box);
    }
  }
  // Unreviewed sea ports appear around the middle of the chart once it is close enough to tell them apart.
  function pmNear() {
    var P = ports(), el = pmChart(), g = pm.g, list = [];
    if (!el || !g || state.data !== 'ready' || !P) return;
    if (g.k >= PM_NEARK) {
      var hw = el.clientWidth / 2 / g.k, hh = el.clientHeight / 2 / g.k;
      try {
        P.nearest(pmLat(g.y), pmLon(g.x), { limit: 60 }).forEach(function (x) {
          var p = x.port; if (!p || !p.coords || list.length >= 14 || (p.functions || []).indexOf('1') < 0) return;
          if (Math.abs(pmX(p.coords.lon) - g.x) < hw && Math.abs(pmY(p.coords.lat) - g.y) < hh) list.push(p.code);
        });
      } catch (e) {}
    }
    if (list.join() === pm.near.join()) return;
    pm.near = list; pmMarksRefresh();
  }
  function pmMarksRefresh() {
    var d = pmDoc(), box = d && d.getElementById('pdbm-marks'); if (!box) return;
    box.innerHTML = pmMarksHtml(); pm.key = ''; pmPaint();
  }
  // the chart has come to rest: the shore gets its soft water back, and the ports nearby are looked up
  function pmSettled() { global.clearTimeout(pm.nearTimer); pm.nearTimer = global.setTimeout(function () { pmPaint(); pmNear(); }, 180); }
  function pmStep() {
    pm.raf = 0;
    var v = pm.v, g = pm.g; if (!pmChart() || pm.screen !== 'map' || !v || !g) return;
    v.x += (g.x - v.x) * 0.18; v.y += (g.y - v.y) * 0.18; v.k *= Math.pow(g.k / v.k, 0.16);
    if (Math.abs(g.x - v.x) * v.k < 0.4 && Math.abs(g.y - v.y) * v.k < 0.4 && Math.abs(g.k / v.k - 1) < 0.003) { pm.v = { x: g.x, y: g.y, k: g.k }; pmPaint(true); pmSettled(); return; }
    pmPaint(true); pm.raf = global.requestAnimationFrame(pmStep);
  }
  function pmGo() {
    if (!pm.g) return;
    if (pmStill() || typeof global.requestAnimationFrame !== 'function' || (pmDoc() && pmDoc().hidden)) { pm.v = { x: pm.g.x, y: pm.g.y, k: pm.g.k }; pmPaint(); pmSettled(); return; }
    if (!pm.raf) pm.raf = global.requestAnimationFrame(pmStep);
  }
  function pmZoom(f, px, py) {
    var el = pmChart(), g = pm.g; if (!el || !g) return;
    var dx = px === undefined ? 0 : px - el.clientWidth / 2, dy = py === undefined ? 0 : py - el.clientHeight / 2, k = g.k;
    g.k = k * f; pmClamp(); g.x += dx / k - dx / g.k; g.y += dy / k - dy / g.k; pm.touched = true; pmClamp(); pmGo();
  }
  function pmLocal(e) { var r = pmChart().getBoundingClientRect(); return { x: e.clientX - r.left, y: e.clientY - r.top }; }
  function pmInit() {
    var el = pmChart(); if (!el) return;
    if (!pm.bound && typeof global.addEventListener === 'function') {
      pm.bound = true;
      global.addEventListener('resize', function () { if (pm.screen !== 'map' || !pmChart()) return; if (!pm.touched) pmFit(); pmClamp(); pm.v = { x: pm.g.x, y: pm.g.y, k: pm.g.k }; pm.key = ''; pmPaint(); });
    }
    pmLoadLand();
    if (!el.clientWidth) return;
    if (!pm.g || !pm.touched) pmFit(); else pmClamp();
    if (!pm.v) pm.v = { x: pm.g.x, y: pm.g.y, k: pm.g.k };
    pm.key = ''; pmPaint(); pmGo();
  }
  function pmFace() {
    var d = pmDoc(), cv = d && d.getElementById ? d.getElementById('pdbm-face') : null; if (!cv) return;
    pmLoadLand();
    var p = null; try { p = ports().lookup(state.code); } catch (e) {}
    if (!p || !p.coords || !cv.clientWidth) return;
    pmDraw(cv, cv.clientWidth, cv.clientHeight, { x: pmX(p.coords.lon), y: pmY(p.coords.lat), k: PM_FACEK }, PM_DAY);
  }
  // after every full render: the chart is put where it was, or the face of the open port is drawn
  function pmAfter() {
    if (!root || root.isConnected === false) return;
    if (pm.screen === 'map') { pmInit(); var d = pmDoc(), note = d && d.getElementById ? d.getElementById('pdbm-note') : null; if (note) note.textContent = pmNoteText(); }
    else pmFace();
  }
  // the ratings or the feed came while the chart is open: the beacons and the lines under it are renewed in place
  function pmRefresh() {
    var d = pmDoc(), strip = d && d.getElementById ? d.getElementById('pdbm-strip') : null, box = d && d.getElementById ? d.getElementById('pdbm-marks') : null;
    if (!box) { rerender(); return; }
    box.innerHTML = pmMarksHtml(); if (strip) strip.innerHTML = pmStripHtml();
    var found = d.getElementById('pdbm-found'); if (found && pm.q.trim()) found.innerHTML = pmFoundHtml();
    pmAfter();
  }
  function headHtml(p, r) {
    var P = ports(), l = levelOf(r);
    var fns = (p.functions || []).map(function (f) { var n = FUNCTIONS[f]; return n ? t(n[0], n[1]).toLowerCase() : ''; }).filter(Boolean).join(', ');
    return '<div class="pdbm-head' + (p.coords ? '' : ' pdbm-noface') + '" data-qa="port-head"><div class="pdbm-head-text"><div><div class="pdb-head-main"><span class="pdb-title">' + esc(p.name) + '</span> <span class="pdb-badge">' + esc(P.formatCode(p.code) || p.code) + '</span></div>'
      + '<div class="pdb-alt">' + esc(countryName(p.country) + (fns ? ' · ' + fns : '')) + '</div></div>'
      + '<div class="pdbm-light"><strong data-qa="port-mark-word">' + esc(markWord(l)) + '</strong><span data-qa="port-score-line">' + esc(scoreLine(r)) + '</span></div></div>'
      + (p.coords ? '<div class="pdbm-face"><canvas id="pdbm-face" role="img" aria-label="' + esc(t('The coast near ', 'Берег у порта ') + p.name) + '"></canvas><span class="pdbm-face-spot">' + (l >= 4 ? '<span class="pdbm-beam"></span>' : '') + lampHtml(l) + '</span></div>' : '')
      + '</div>';
  }
  // «Каково там моряку?» — the slider of five words, then what is good or wrong, the advice and the anonymous send.
  function mineHtml(code, s) {
    var d = s.data || {}, mine = d.mine, picked = s.tags || [], v = s.stars;
    if (!d.signed_in) return '<section class="pdbm-mine" data-qa="port-review-signin"><div class="pdbm-mine-top"><strong>' + esc(t('Sign in to your Skipi account to rate this port.', 'Войдите в аккаунт Skipi, чтобы оценить порт.')) + '</strong></div></section>';
    s.shown = v;
    var h = '<section class="pdbm-mine" id="pdb-mine" data-qa="port-review-start">'
      + (s.thanks ? '<div class="pdbm-thanks" role="status" data-qa="port-review-thanks"><strong>' + esc(s.thanks) + '</strong><button type="button" class="pdbm-amber" onclick="SkipiPortDb.view(\'map\')">' + esc(t('See on the map', 'Посмотреть на карте')) + '</button></div>' : '')
      + '<div class="pdbm-mine-top"><strong>' + esc(mine ? t('Your review', 'Ваш отзыв') : t('How is it there for a seafarer?', 'Каково там моряку?')) + '</strong>'
      + '<span role="status" id="pdbm-mark-word" class="pdbm-mark-word">' + esc(v ? markWord(v) : t('Slide', 'Сдвиньте')) + '</span></div>'
      + '<input type="range" id="pdbm-mark" data-qa="port-mark-slider" class="pdbm-range' + (v ? '' : ' idle') + '" min="1" max="5" step="1" value="' + (v || 3) + '"' + (s.saving ? ' disabled' : '')
      + ' aria-label="' + esc(t('How is it there for a seafarer', 'Каково там моряку')) + '" aria-valuetext="' + esc(v ? markWord(v) : t('not chosen', 'не выбрано')) + '"'
      + ' oninput="SkipiPortDb.mark(this.value,0)" onchange="SkipiPortDb.mark(this.value,1)" onclick="SkipiPortDb.mark(this.value,1)">'
      + '<div class="pdbm-range-ends" aria-hidden="true"><span>' + esc(markWord(1)) + '</span><span>' + esc(markWord(5)) + '</span></div>';
    if (v) {
      h += '<div class="pdbm-mine-sub">' + esc(v >= GOOD_FROM ? t('What was good?', 'Что понравилось?') : t('What went wrong?', 'Что не так?')) + '</div><div class="pdb-chips">';
      tagsFor(v).forEach(function (tag) {
        var on = picked.indexOf(tag.key) >= 0;
        h += '<button type="button" class="pdb-chip' + (on ? ' on' : '') + '" data-qa="port-tag-' + tag.key + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (s.saving ? ' disabled' : '')
          + ' onclick="SkipiPortDb.tag(\'' + tag.key + '\')">' + esc(t(tag.en, tag.ru)) + '</button>';
      });
      h += '</div><label class="pdbm-mine-sub" for="pdb-text">' + esc(t('What would you advise those who come next?', 'Что посоветуете тем, кто придёт следом?')) + '</label>'
        + '<textarea class="pdb-text" id="pdb-text" data-qa="port-review-text" maxlength="' + TEXT_MAX + '" rows="2" placeholder="'
        + esc(t('Optional', 'Необязательно')) + '" oninput="SkipiPortDb.text(this.value)">' + esc(s.text) + '</textarea>'
        + (mine && mine.hidden ? '<div class="pdb-note pdb-err">' + esc(t('Your text was hidden after a report. The rating still counts; a new text will be visible again.', 'Ваш текст скрыт по жалобе. Оценка учитывается; новый текст снова будет виден.')) + '</div>' : '')
        + '<div class="pdb-actions"><button type="button" class="pdbm-amber" data-qa="port-review-save"' + (s.saving ? ' disabled' : '') + ' onclick="SkipiPortDb.save()">'
        + esc(mine ? t('Update', 'Обновить') : t('Send without my name', 'Отправить без имени')) + '</button>'
        + (mine ? '<button type="button" class="pdbm-ghost" data-qa="port-review-delete"' + (s.saving ? ' disabled' : '') + ' onclick="SkipiPortDb.remove()">' + esc(t('Delete my review', 'Удалить мой отзыв')) + '</button>' : '')
        + '</div><div class="pdbm-mine-hint">' + esc(mine ? t('Others see: ', 'Другие увидят: ') + signature(mine) : t('Published at once, without your name: others see your rank and vessel type only.', 'Публикуется сразу, без имени: другие увидят только должность и тип судна.')) + '</div>';
    }
    return h + '</section>';
  }
  // [port-map-967:end]

  // ---- rendering and actions ---------------------------------------------
  // The map, or the ports: the list on the left and the card of the open port on the right (on a phone one at a time).
  function html() {
    if (pm.screen === 'map') return pmMapHtml();
    var card = state.code && state.data === 'ready' && ports() ? portHtml() : '';
    return '<div class="pdbm-ports' + (card ? ' pdbm-open' : '') + '" data-qa="port-ports-screen">' + pmBarHtml() + '<div class="pdbm-cols"><aside class="pdbm-list">' + listHtml() + '</aside>'
      + '<main class="pdbm-card">' + (card || '<div class="pdb-note pdbm-pick" data-qa="port-pick">' + esc(t('Choose a port in the list or on the map.', 'Выберите порт в списке или на карте.')) + '</div>') + '</main></div></div>';
  }
  function rerender() {
    if (!root || root.isConnected === false) return;
    root.innerHTML = html();
    if (state.code && pm.screen !== 'map' && typeof deps.railReveal === 'function') { try { deps.railReveal(root); } catch (e) {} }
    pmAfter();
  }
  function searching() { return !!(state.query.trim() || state.country); }
  function renderResults() {
    var box = root && global.document.getElementById('pdb-results'), pill = root && global.document.getElementById('pdb-type-slot');
    var own = root && global.document.getElementById('pdb-own');
    if (pm.screen === 'map') { pmRefresh(); return; }
    if (own) own.hidden = searching();
    if (pill) pill.innerHTML = typePillHtml();
    if (box) box.innerHTML = resultsHtml(); else rerender();
  }
  function fail(err) {
    var code = String(err || 'failed');
    if (code === 'sign_in') toast(t('Sign in to your Skipi account first.', 'Сначала войдите в аккаунт Skipi.'), 'warn');
    else if (code === 'offline') toast(t('No connection. Try again later.', 'Нет связи. Повторите позже.'), 'warn');
    else if (code === 'own_review') toast(t('This is your own review.', 'Это ваш собственный отзыв.'), 'warn');
    else toast(t('Could not save. Try again.', 'Не удалось сохранить. Повторите.'), 'error');
  }
  function call(command, args, done) {
    var code = state.code, s = slot(code);
    if (s.saving || typeof deps.invoke !== 'function') return;
    s.saving = true; rerender();
    Promise.resolve().then(function () { return deps.invoke(command, args); }).then(function (res) {
      s.saving = false; done(res || {}, s); state.ratingsAt = 0; feed.at = 0;
      if (state.code === code) rerender();
    }, function (err) { s.saving = false; fail(err); if (state.code === code) rerender(); });
  }

  var api = {
    mount: function (container, d) {
      root = container; deps = d || {};
      if (pm.landState === 'failed') pm.landState = 'idle';
      pm.key = ''; pm.pts = {};
      // case 719: the reviews are asked for before the screen is drawn — it opens with «Loading the reviews…»,
      // not with «Reviews are not available» that stayed until the answer came
      keptSeed(); ensureData(); loadRatings(); loadFeed();
      if (state.code) loadPort(state.code);
      rerender();
    },
    search: function (q) { state.query = String(q || ''); renderResults(); },
    country: function (cc) { state.country = /^[A-Z]{2}$/.test(cc) ? cc : ''; renderResults(); },
    open: function (code) { state.code = code; state.tab = null; pm.screen = 'port'; pm.q = ''; if (state.slots[code]) state.slots[code].thanks = ''; loadPort(code); rerender(); if (root && root.scrollIntoView) { try { root.scrollIntoView(); } catch (e) {} } },
    back: function () { state.code = null; loadRatings(); loadFeed(); rerender(); },
    // case 839: what is kept on the device leaves with the account
    forget: keptForget,
    // the list of ports is read in advance, when the home draws its bars — the screen then opens without «Loading ports…»
    warm: function () { try { ensureData(); } catch (e) {} },
    // case 733: the tabs and the buttons of the card
    tab: function (key) { if (!state.code) return; state.tab = String(key || ''); rerender(); },
    rate: function () {
      if (!state.code) return;
      if (profile() !== 'seafarer') { state.tab = 'reviews'; rerender(); }
      var mine = global.document.getElementById('pdb-mine');
      if (mine && mine.scrollIntoView) { try { mine.scrollIntoView({ block: 'center' }); } catch (e) {} }
    },
    copy: function () {
      if (!state.code) return;
      var text = state.code; try { text = ports().formatCode(state.code) || state.code; } catch (e) {}
      if (typeof deps.copy === 'function') deps.copy(text);
    },
    act: function () { var p = null; try { p = ports().lookup(state.code); } catch (e) {} if (p && typeof deps.portActionRun === 'function') deps.portActionRun(p); },
    // the home's own data of the port changed (the chartering set was read, saved or removed)
    refresh: function () { if (state.code) rerender(); },
    // case 727: the host asks whether a port card is open, so the system Back can close it first
    current: function () { return state.code || null; },
    feedAll: function () { feed.types = []; feedKeep(); renderResults(); },
    feedPick: function (key) { feed.types = key ? [String(key)] : []; feedKeep(); renderResults(); },
    onlyReviewed: function () { state.reviewed = !state.reviewed; if (!state.code) rerender(); },
    reload: function () { if (state.code) { loadPort(state.code); rerender(); } },
    stars: function (n) {
      var s = slot(state.code), allowed = tagsFor(n).map(function (x) { return x.key; });
      s.stars = n; s.tags = (s.tags || []).filter(function (k) { return allowed.indexOf(k) >= 0; }); s.touched = true; rerender();
    },
    tag: function (key) {
      var s = slot(state.code), at;
      if (!s.stars || !tagsFor(s.stars).some(function (x) { return x.key === key; })) return;
      s.tags = s.tags || []; at = s.tags.indexOf(key);
      if (at >= 0) s.tags.splice(at, 1); else s.tags.push(key);
      s.touched = true; rerender();
    },
    text: function (v) { var s = slot(state.code); s.text = String(v || '').slice(0, TEXT_MAX); s.touched = true; },
    save: function () {
      var s = slot(state.code);
      if (!s.stars) return;
      var first = !ratingOf(state.code), had = !!(s.data && s.data.mine);
      call('port_review_save', { code: state.code, stars: s.stars, tags: (s.tags || []).slice(), text: s.text, lang: ru() ? 'ru' : 'en' }, function (res, sl) {
        sl.touched = false; sl.thanks = had ? t('Thank you, your review is updated', 'Спасибо, ваш отзыв обновлён')
          : first ? t('Thank you, you are the first to tell about this port', 'Спасибо, вы первый рассказали об этом порте') : t('Thank you, your review is added', 'Спасибо, ваш отзыв добавлен');
        loadPort(state.code);
        toast(sl.thanks, 'success');
      });
    },
    remove: function () {
      call('port_review_delete', { code: state.code }, function (res, sl) {
        sl.touched = false; sl.stars = 0; sl.text = ''; sl.tags = []; sl.thanks = ''; loadPort(state.code);
        toast(t('Review deleted.', 'Отзыв удалён.'), 'info');
      });
    },
    report: function (id) {
      call('port_review_report', { code: state.code, reviewId: id, reason: '' }, function (res, sl) { sl.reported[id] = true; });
    },
    // ---- case 967: the map ----
    view: function (key) {
      var to = key === 'map' ? 'map' : 'port';
      if (to === 'map' && pm.screen !== 'map') {
        var p = null; try { p = state.code ? ports().lookup(state.code) : null; } catch (e) {}
        // back from a port: the chart starts at the port and returns to where it was left
        if (p && p.coords && pm.home) { pm.v = { x: pmX(p.coords.lon), y: pmY(p.coords.lat), k: PM_FLYK }; pm.g = pm.home; }
        pm.home = null; pm.q = '';
      }
      pm.screen = to; rerender();
    },
    fly: function (code, sure) {
      // a beacon let go at the end of a drag is not a tap on it
      if (pm.dragged && !sure) { pm.dragged = false; return; }
      pm.dragged = false;
      var p = null; try { p = ports().lookup(code); } catch (e) {}
      if (!p) return;
      pm.q = '';
      if (pm.screen !== 'map' || !p.coords || !pm.g || !pmChart()) { api.open(p.code); return; }
      pm.home = { x: pm.g.x, y: pm.g.y, k: pm.g.k };
      pm.g = { x: pmX(p.coords.lon), y: pmY(p.coords.lat), k: Math.max(pm.g.k, PM_FLYK) }; pm.touched = true; pmClamp();
      global.clearTimeout(pm.timer);
      if (pmStill() || typeof global.requestAnimationFrame !== 'function') { api.open(p.code); return; }
      var found = global.document.getElementById('pdbm-found'); if (found) found.hidden = true;
      pmGo(); pm.timer = global.setTimeout(function () { if (pm.screen === 'map') api.open(p.code); }, 650);
    },
    mapSearch: function (q) {
      pm.q = String(q || '');
      var box = global.document.getElementById('pdbm-found'); if (!box) return;
      box.hidden = !pm.q.trim(); box.innerHTML = pmFoundHtml();
    },
    mapZoom: function (dir) { pmZoom(dir > 0 ? 1.6 : 1 / 1.6); },
    mapWheel: function (e) { if (e.preventDefault) e.preventDefault(); if (!pmChart()) return; var q = pmLocal(e); pmZoom(Math.exp(-e.deltaY * 0.0016), q.x, q.y); },
    mapDown: function (e) {
      if (!pmChart() || (e.target && e.target.closest && e.target.closest('.pdbm-zoom'))) return;
      pm.dragged = false; pm.pts[e.pointerId] = pmLocal(e); pm.start = pm.pts[e.pointerId];
    },
    mapMove: function (e) {
      var a = pm.pts[e.pointerId]; if (!a || !pm.g || !pmChart()) return;
      var b = pmLocal(e), other = Object.keys(pm.pts).filter(function (k) { return k !== String(e.pointerId); })[0];
      if (Math.hypot(b.x - pm.start.x, b.y - pm.start.y) > 6) pm.dragged = true;
      if (other) {
        var c = pm.pts[other], was = Math.hypot(a.x - c.x, a.y - c.y) || 1, now = Math.hypot(b.x - c.x, b.y - c.y);
        pmZoom(now / was, (b.x + c.x) / 2, (b.y + c.y) / 2);
      } else if (pm.dragged) {
        pm.g.x -= (b.x - a.x) / pm.g.k; pm.g.y -= (b.y - a.y) / pm.g.k; pm.touched = true; pmClamp();
        pm.v = { x: pm.g.x, y: pm.g.y, k: pm.g.k }; pmPaint(true); pmSettled();
      }
      pm.pts[e.pointerId] = b;
    },
    mapUp: function (e) { delete pm.pts[e.pointerId]; if (pm.dragged) global.setTimeout(function () { pm.dragged = false; }, 80); },
    // the slider of the review: while it moves only the word changes; the chips follow when it is let go
    mark: function (value, done) {
      if (!state.code) return;
      var n = Math.max(1, Math.min(5, Math.round(Number(value)) || 3)), s = slot(state.code);
      if (done && s.shown === n) return;
      var allowed = tagsFor(n).map(function (x) { return x.key; });
      s.stars = n; s.tags = (s.tags || []).filter(function (k) { return allowed.indexOf(k) >= 0; }); s.touched = true;
      var d = global.document, word = d.getElementById('pdbm-mark-word'), el = d.getElementById('pdbm-mark');
      if (!done) { if (word) word.textContent = markWord(n); if (el && el.setAttribute) el.setAttribute('aria-valuetext', markWord(n)); return; }
      rerender();
      el = d.getElementById('pdbm-mark'); if (el && el.focus) { try { el.focus(); } catch (e) {} }
    },
    // for the harness
    _pm: pm, _paint: pmPaint, _project: { x: pmX, y: pmY, lon: pmLon, lat: pmLat, build: pmBuild, w: PM_W, h: PM_H },
    _state: state,
    _html: html
  };
  global.SkipiPortDb = api;
})(typeof window !== 'undefined' ? window : globalThis);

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
  function avgLabel(r) { return (Math.round(r.average * 10) / 10).toFixed(1); }
  function starsText(n) { var s = ''; for (var i = 1; i <= 5; i++) s += i <= n ? '★' : '☆'; return s; }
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
    s.onload = function () { state.data = global.SKIPI_PORTS_DATA ? 'ready' : 'failed'; rerender(); };
    s.onerror = function () { state.data = 'failed'; rerender(); };
    global.document.head.appendChild(s);
  }
  function loadRatings() {
    if (typeof deps.invoke !== 'function' || state.ratingsBusy) return;
    if (state.ratingsAt && Date.now() - state.ratingsAt < RATINGS_TTL_MS) return;
    state.ratingsBusy = true;
    Promise.resolve().then(function () { return deps.invoke('port_ratings'); }).then(function (res) {
      state.ratings = (res && res.ratings && typeof res.ratings === 'object') ? res.ratings : {};
      state.ratingsAt = Date.now(); state.ratingsBusy = false;
      if (!state.code) renderResults();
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
    Promise.resolve().then(function () { return deps.invoke('get_seafarer_personal'); }).then(function (p) {
      feed.own = String((p && p.preferred_vessel_types) || '').split(',')[0].trim();
    }, function () { feed.own = ''; }).then(function () { return deps.invoke('port_reviews_recent', { limit: FEED_LIMIT }); }).then(function (res) {
      feed.items = (res && Array.isArray(res.reviews)) ? res.reviews : [];
      feed.at = Date.now(); feed.busy = false;
      if (!state.code) renderResults();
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
        + '<span class="pdb-review-stars">' + starsText(x.stars) + '</span></span>'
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
      + (r ? '<span class="pdb-rating" title="' + esc(t(r.count + ' rating(s)', 'Оценок: ' + r.count)) + '">★ ' + esc(avgLabel(r)) + '</span>' : '')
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
  function pickHtml(handler, arg, value, disabled, label) {
    var h = '<span class="pdb-stars" role="group" aria-label="' + esc(label) + '">';
    for (var i = 1; i <= 5; i++) {
      h += '<button type="button" class="pdb-star' + (i <= value ? ' on' : '') + '"' + (disabled ? ' disabled' : '')
        + ' aria-label="' + i + '" aria-pressed="' + (i === value ? 'true' : 'false') + '" onclick="SkipiPortDb.' + handler + '(' + (arg ? '\'' + arg + '\',' : '') + i + ')">' + (i <= value ? '★' : '☆') + '</button>';
    }
    return h + '</span>';
  }
  function reviewItemHtml(x, s, signedIn) {
    return '<div class="pdb-review" data-qa="port-review-' + esc(x.id) + '"><div class="pdb-review-head"><span class="pdb-review-stars">' + starsText(x.stars) + '</span><span class="pdb-review-date">' + esc(dateText(x.updated_at)) + '</span></div>'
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
    var d = s.data || {}, signedIn = !!d.signed_in, r = ratingOf(code), mine = d.mine;
    var h = '<div class="pdb-block" data-qa="port-reviews"><div class="pdb-block-title">' + esc(t('Ratings and reviews', 'Оценки и отзывы')) + '</div>'
      + '<div class="pdb-summary">' + (r ? '<span class="pdb-avg">★ ' + esc(avgLabel(r)) + '</span> ' + esc(t('ratings: ' + r.count, 'оценок: ' + r.count)) : esc(t('No ratings yet.', 'Оценок пока нет.'))) + '</div>';
    var named = d.tags || {}, namedHtml = '';
    TAGS_GOOD.concat(TAGS_BAD).forEach(function (tag) {
      if (named[tag.key] > 0) namedHtml += '<span class="pdb-chip pdb-chip-static">' + esc(t(tag.en, tag.ru)) + ' · ' + Number(named[tag.key]) + '</span>';
    });
    if (namedHtml) h += '<div class="pdb-chips" data-qa="port-tags-summary">' + namedHtml + '</div>';
    if (!signedIn) {
      h += '<div class="pdb-note">' + esc(t('Sign in to your Skipi account to rate this port.', 'Войдите в аккаунт Skipi, чтобы оценить порт.')) + '</div>';
    } else {
      var picked = s.tags || [];
      h += '<div class="pdb-mine" id="pdb-mine" data-qa="port-review-start"><div class="pdb-mine-title">' + esc(mine ? t('Your review', 'Ваш отзыв') : t('How was this port?', 'Как вам этот порт?')) + '</div>'
        + pickHtml('stars', '', s.stars, s.saving, t('Your rating', 'Ваша оценка'));
      if (!s.stars) {
        h += '<div class="pdb-hint">' + esc(t('Tap a star to start.', 'Нажмите звезду, чтобы начать.')) + '</div></div>';
      } else {
        h += '<div class="pdb-mine-title">' + esc(s.stars >= GOOD_FROM ? t('What was good?', 'Что понравилось?') : t('What went wrong?', 'Что не так?')) + '</div><div class="pdb-chips">';
        tagsFor(s.stars).forEach(function (tag) {
          var on = picked.indexOf(tag.key) >= 0;
          h += '<button type="button" class="pdb-chip' + (on ? ' on' : '') + '" data-qa="port-tag-' + tag.key + '" aria-pressed="' + (on ? 'true' : 'false') + '"' + (s.saving ? ' disabled' : '')
            + ' onclick="SkipiPortDb.tag(\'' + tag.key + '\')">' + esc(t(tag.en, tag.ru)) + '</button>';
        });
        h += '</div><textarea class="pdb-text" id="pdb-text" data-qa="port-review-text" maxlength="' + TEXT_MAX + '" rows="3" placeholder="'
          + esc(t('Add a comment (optional)', 'Добавьте комментарий (необязательно)')) + '" oninput="SkipiPortDb.text(this.value)">' + esc(s.text) + '</textarea>'
          + (mine && mine.hidden ? '<div class="pdb-note pdb-err">' + esc(t('Your text was hidden after a report. The rating still counts; a new text will be visible again.', 'Ваш текст скрыт по жалобе. Оценка учитывается; новый текст снова будет виден.')) + '</div>' : '')
          + '<div class="pdb-actions"><button type="button" class="pdb-btn pdb-primary" data-qa="port-review-save"' + (s.saving ? ' disabled' : '') + ' onclick="SkipiPortDb.save()">'
          + esc(mine ? t('Update', 'Обновить') : t('Publish', 'Опубликовать')) + '</button>'
          + (mine ? '<button type="button" class="pdb-btn" data-qa="port-review-delete"' + (s.saving ? ' disabled' : '') + ' onclick="SkipiPortDb.remove()">' + esc(t('Delete my review', 'Удалить мой отзыв')) + '</button>' : '')
          + '</div><div class="pdb-hint">' + esc(mine ? t('Others see: ', 'Другие увидят: ') + signature(mine) : t('Published at once, without your name: others see your rank and vessel type only.', 'Публикуется сразу, без имени: другие увидят только должность и тип судна.')) + '</div></div>';
      }
    }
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
    return [{ key: 'shore', label: t('Shore and clearance', 'Берег и оформление') }, reviews, overview];
  }
  function isBad(key) { return TAGS_BAD.some(function (x) { return x.key === key; }); }
  function named(s) { return (s && s.data && s.data.tags) || {}; }
  function tile(label, value, sub) {
    return '<div class="pdb-tile"><span class="pdb-tile-label">' + esc(label) + '</span><span class="pdb-tile-value">' + esc(value) + '</span><span class="pdb-tile-sub">' + esc(sub) + '</span></div>';
  }
  function tilesHtml(p, s) {
    var kind = profile(), n = named(s), h = '';
    function count(k) { return Number(n[k]) || 0; }
    function clearance() {
      return count('easy_clearance') || count('bureaucracy')
        ? tile(t('Clearance', 'Оформление'), t('easy — ', 'легко — ') + count('easy_clearance'), t('hard — ', 'сложно — ') + count('bureaucracy'))
        : tile(t('Clearance', 'Оформление'), '—', t('no marks yet', 'отметок нет'));
    }
    if (kind === 'chartering') {
      hostList('portTiles', p).slice(0, 3).forEach(function (x) { if (x && x.value) h += tile(x.label, x.value, x.sub); });
    } else if (kind === 'crewing') {
      var air = (p.functions || []).indexOf('4') >= 0;
      h = tile(t('Airport', 'Аэропорт'), air ? t('yes', 'есть') : t('no', 'нет'), t('by UN/LOCODE', 'по UN/LOCODE')) + clearance()
        + tile(t('Bribes', 'Взятки'), String(count('bribes')), count('bribes') ? t('marks in reviews', 'отметок в отзывах') : t('no marks', 'отметок нет'));
    } else {
      if (!ratingOf(p.code)) return '';
      h = tile(t('Shore leave', 'Сход на берег'), t('yes — ', 'да — ') + count('shore_leave'), t('no — ', 'нет — ') + count('no_shore_leave')) + clearance()
        + tile(t('Seamen\'s club', 'Клуб моряков'), String(count('seamans_club')), count('seamans_club') ? t('reviews praise it', 'отзывов хвалят') : t('no marks', 'отметок нет'));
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
    if (!r) return '<div class="pdb-note" data-qa="port-shore-none">' + esc(t('Nobody has rated this port yet. Tap «Rate the port» — it takes a minute.', 'Этот порт ещё никто не оценил. Нажмите «Оценить порт» — это займёт минуту.')) + '</div>';
    return barsHtml(t('Shore', 'Берег'), SHORE_KEYS, s, r.count) + barsHtml(t('Clearance', 'Оформление'), CLEARANCE_KEYS, s, r.count)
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
    var fns = (p.functions || []).map(function (f) { var n = FUNCTIONS[f]; return n ? t(n[0], n[1]).toLowerCase() : ''; }).filter(Boolean).join(', ');
    var pane = on.host ? extra('portExtra', p, countryName(p.country), on.key)
      : on.key === 'shore' ? shoreHtml(p, s) : on.key === 'crew' ? crewHtml(p, s) : on.key === 'reviews' ? feedbackHtml(p.code) : overviewHtml(p);
    return '<div class="pdb-wrap" data-qa="port-page">' + back
      + '<div class="pdb-head" data-qa="port-head"><div class="pdb-head-main"><span class="pdb-title">' + esc(p.name) + '</span> <span class="pdb-badge">' + esc(P.formatCode(p.code) || p.code) + '</span></div>'
      + (r ? '<div class="pdb-head-rating"><span class="pdb-avg">★ ' + esc(avgLabel(r)) + '</span><span class="pdb-head-count">' + esc(t('ratings: ' + r.count, 'оценок: ' + r.count)) + '</span></div>' : '') + '</div>'
      + '<div class="pdb-alt">' + esc(countryName(p.country) + (fns ? ' · ' + fns : '')) + '</div>'
      + tilesHtml(p, s) + actionsHtml(p)
      + (typeof deps.rail === 'function' ? String(deps.rail(tabs.map(function (x) { return [x.key, x.label]; }), on.key, 'SkipiPortDb.tab', 'port-rail')) : '')
      + '<div class="pdb-pane" data-qa="port-pane-' + on.key + '">' + pane + '</div></div>';
  }

  // ---- rendering and actions ---------------------------------------------
  function html() { return state.code && state.data === 'ready' && ports() ? portHtml() : listHtml(); }
  function rerender() {
    if (!root || root.isConnected === false) return;
    root.innerHTML = html();
    if (state.code && typeof deps.railReveal === 'function') { try { deps.railReveal(root); } catch (e) {} }
  }
  function searching() { return !!(state.query.trim() || state.country); }
  function renderResults() {
    var box = root && global.document.getElementById('pdb-results'), pill = root && global.document.getElementById('pdb-type-slot');
    var own = root && global.document.getElementById('pdb-own');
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
      ensureData(); loadRatings(); loadFeed(); rerender();
      if (state.code) loadPort(state.code);
    },
    search: function (q) { state.query = String(q || ''); renderResults(); },
    country: function (cc) { state.country = /^[A-Z]{2}$/.test(cc) ? cc : ''; renderResults(); },
    open: function (code) { state.code = code; state.tab = null; rerender(); loadPort(code); if (root && root.scrollIntoView) { try { root.scrollIntoView(); } catch (e) {} } },
    back: function () { state.code = null; loadRatings(); loadFeed(); rerender(); },
    // case 733: the tabs and the buttons of the card
    tab: function (key) { if (!state.code) return; state.tab = String(key || ''); rerender(); },
    rate: function () {
      if (!state.code) return;
      state.tab = 'reviews'; rerender();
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
      call('port_review_save', { code: state.code, stars: s.stars, tags: (s.tags || []).slice(), text: s.text, lang: ru() ? 'ru' : 'en' }, function (res, sl) {
        sl.touched = false; loadPort(state.code);
        toast(t('Review published.', 'Отзыв опубликован.'), 'success');
      });
    },
    remove: function () {
      call('port_review_delete', { code: state.code }, function (res, sl) {
        sl.touched = false; sl.stars = 0; sl.text = ''; sl.tags = []; loadPort(state.code);
        toast(t('Review deleted.', 'Отзыв удалён.'), 'info');
      });
    },
    report: function (id) {
      call('port_review_report', { code: state.code, reviewId: id, reason: '' }, function (res, sl) { sl.reported[id] = true; });
    },
    // for the harness
    _state: state,
    _html: html
  };
  global.SkipiPortDb = api;
})(typeof window !== 'undefined' ? window : globalThis);

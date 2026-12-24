// Port DB («База портов») harness.
//
// Owner, 26.11.2026: «нужно дать пользователям найти порт и оставить по нему отзыв»;
// «сюрвей и отзыв. сход на берег, бюрократия и ограничения и так далее, пока эти 2».
//
// Runs the real screen (dist/port-db.js) over the real vendored port list (@skipi/ports) with a
// stub page and a fake `invoke`, and checks the home's wiring: pin, scripts, tab, tile, commands.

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
const pin = Object.fromEntries(read('dist', 'PORTS_VERSION').trim().split('\n').slice(1).map((l) => l.split(': ')));
const sha = (f) => crypto.createHash('sha256').update(fs.readFileSync(path.join(DIST, f))).digest('hex');
ok(sha('skipi-ports.js') === pin.sha256, 'dist/skipi-ports.js matches the PORTS_VERSION pin');
ok(sha('skipi-ports.data.js') === pin['data-sha256'], 'dist/skipi-ports.data.js matches the PORTS_VERSION pin');

// ---- the home loads and shows it ------------------------------------------
const html = read('dist', 'index.html');
ok(html.includes('<script src="skipi-ports.js"></script>') && html.includes('<script src="port-db.js"></script>') && html.includes('href="port-db.css"'), 'index.html loads the port module, the screen and its styles');
ok(!html.includes('src="skipi-ports.data.js"'), 'the 1.2 MB port list is not loaded at startup (the screen loads it when opened)');
ok(/id="mt-ports"[^>]*>|onclick="showView\('ports'\)" id="mt-ports"/.test(html) && html.includes("else if(v==='ports')showPortDb();"), 'desktop: a Port DB tab opens the screen');
ok(html.includes('id="mhb-ports"') && html.includes("if(mobileView==='ports')return renderMobilePorts();"), 'phone: a Port DB tile opens the screen');
ok(html.includes("'nav.ports':'Port DB'") && html.includes("'nav.ports':'База портов'") && html.includes("ports:['База портов'"), 'the tab and the tile are named in English and Russian');
ok(!/mt-ports'\)[^;]*isSeafarer|mtPorts/.test(html), 'the tab is not hidden for non-seafarer account types');

const lib = read('src-tauri', 'src', 'lib.rs');
const COMMANDS = ['port_ratings', 'port_reviews_list', 'port_reviews_recent', 'port_review_save', 'port_review_delete', 'port_review_report', 'port_survey_save'];
const screen = read('dist', 'port-db.js');
ok(COMMANDS.every((c) => lib.includes('port_reviews::' + c)), 'every port command is registered natively');
// Owner 27.11.2026: the two-topic survey left the screen — its topics became chips of the review. The native command stays.
ok(COMMANDS.filter((c) => c !== 'port_survey_save').every((c) => screen.includes("'" + c + "'")) && !screen.includes('port_survey_save'), 'the screen calls the review commands and no longer the survey');
ok(!/token|Authorization|fetch\(|XMLHttpRequest/.test(screen), 'the screen holds no account token and makes no network calls of its own');

// ---- the screen itself -----------------------------------------------------
// Case 733-33: the one tab rail of Skipi lives in the page; the screen gets it through `deps.rail`, and so does this harness.
const railSrc = (html.match(/\/\/ \[skipi-rail:begin\][\s\S]*?\/\/ \[skipi-rail:end\]/) || [''])[0];
ok(/function skipiRailHtml\(/.test(railSrc) && /function skipiRailReveal\(/.test(railSrc), 'case 733-33: the page carries the one tab rail of Skipi (skipiRailHtml, skipiRailReveal)');
function boot(lang, server, storage, more) {
  const calls = [];
  const rootEl = { innerHTML: '', isConnected: true };
  const results = { innerHTML: '' };
  const mine = { scrolled: 0, scrollIntoView() { mine.scrolled += 1; } };
  const typeSlot = { innerHTML: '' };
  const own = { hidden: false };
  const sandbox = {
    console, Intl, Promise, Date, setTimeout,
    JSON, Array, localStorage: storage || { getItem: () => null, setItem() {}, removeItem() {} },
    document: {
      head: { appendChild(s) { vm.runInContext(read('dist', 'skipi-ports.data.js'), ctx); s.onload(); } },
      createElement: () => ({}),
      getElementById: (id) => (id === 'pdb-results' && rootEl.innerHTML.includes('id="pdb-results"') ? results : id === 'pdb-mine' && rootEl.innerHTML.includes('id="pdb-mine"') ? mine : id === 'pdb-type-slot' && rootEl.innerHTML.includes('id="pdb-type-slot"') ? typeSlot : id === 'pdb-own' && rootEl.innerHTML.includes('id="pdb-own"') ? own : null),
    },
  };
  sandbox.window = sandbox; sandbox.globalThis = sandbox;
  const ctx = vm.createContext(sandbox);
  vm.runInContext(read('dist', 'skipi-ports.js'), ctx);
  vm.runInContext(screen, ctx);
  vm.runInContext(railSrc, ctx);
  const toasts = [], copied = [];
  sandbox.SkipiPortDb.mount(rootEl, Object.assign({
    lang: () => lang,
    toast: (m, k) => toasts.push([k, m]),
    invoke: (cmd, args) => { calls.push([cmd, args]); return server(cmd, args || {}); },
    rail: sandbox.skipiRailHtml, copy: (text) => copied.push(text),
  }, more || {}));
  // Case 967: the screen opens on the map; the checks of the list and of the card start from the «Ports» view.
  const firstHtml = rootEl.innerHTML;
  if (!(more && more.stayOnMap)) sandbox.SkipiPortDb.view('port');
  return { firstHtml, sandbox, api: sandbox.SkipiPortDb, rootEl, results, calls, toasts, copied, mine, typeSlot, own, rail: sandbox.skipiRailHtml };
}

function fakeServer(signedIn) {
  const db = { mine: null, my_survey: { shore_leave: null, bureaucracy: null }, others: [{ id: 7, stars: 2, text: '<b>queue</b> at the gate', updated_at: '2026-11-20T10:00:00', mine: false, hidden: false, tags: ['bureaucracy', 'bribes'], author: 'SK-7F3A9C', rank: 'Chief <i>Officer</i>', vessel_type: 'Bulk Carrier' },
      { id: 8, stars: 5, text: '', updated_at: '2026-11-21T10:00:00', mine: false, hidden: false, tags: ['shore_leave'], author: 'SK-0B11D2', rank: null, vessel_type: null }] };
  const view = () => ({
    code: 'UAODS', signed_in: signedIn, mine: db.mine, more: false,
    rating: { average: db.mine ? (db.mine.stars + 2) / 2 : 2, count: db.mine ? 2 : 1 },
    reviews: (db.mine && db.mine.text ? [db.mine] : []).concat(db.others),
    tags: { shore_leave: 1, bureaucracy: 1, bribes: 1 },
    survey: { shore_leave: db.my_survey.shore_leave ? { average: db.my_survey.shore_leave, count: 1 } : { average: null, count: 0 }, bureaucracy: { average: null, count: 0 } },
    my_survey: signedIn ? db.my_survey : null,
  });
  return (cmd, a) => {
    if (cmd === 'port_ratings') return Promise.resolve({ ratings: { UAODS: { average: 2, count: 1 } } });
    if (cmd === 'port_reviews_list') return Promise.resolve(view());
    if (!signedIn) return Promise.reject('sign_in');
    if (cmd === 'port_review_save') { db.mine = { id: 9, stars: a.stars, text: a.text, tags: a.tags || [], author: 'SK-AAAAAA', rank: 'Master', vessel_type: 'Tanker', updated_at: '2026-11-26T09:00:00', mine: true, hidden: false }; return Promise.resolve({}); }
    if (cmd === 'port_review_delete') { db.mine = null; return Promise.resolve({ deleted: true }); }
    if (cmd === 'port_review_report') return Promise.resolve({ reported: true });
    if (cmd === 'port_survey_save') { Object.assign(db.my_survey, a.answers); const v = view(); return Promise.resolve({ survey: v.survey, my_survey: v.my_survey }); }
    return Promise.reject('failed');
  };
}

{
  const s = boot('ru', fakeServer(true));
  await tick();
  ok(s.rootEl.innerHTML.includes('data-qa="port-search"') && s.rootEl.innerHTML.includes('UN/LOCODE 2025-1'), 'the list opens with a search field and names the data release');
  ok(s.results.innerHTML.includes('Порты с отзывами') && s.results.innerHTML.includes('port-row-UAODS') && /port-row-UAODS[\s\S]*?class="pdb-rating" title="1 отзыв">2,0<i class="pdbm-lamp pdbm-l2"/.test(s.results.innerHTML) && !s.results.innerHTML.includes('★'), 'before a search it lists the ports people have rated, with the mark as a number and a beacon (case 967: no stars)');

  s.api.search('goteborg');
  ok(s.results.innerHTML.includes('port-row-SEGOT') && s.results.innerHTML.includes('Göteborg') && s.results.innerHTML.includes('Швеция'), 'search by name ignores diacritics and names the country in the UI language');
  s.api.search('nl rtm'); const byCodeSpaced = s.results.innerHTML;
  s.api.search('NLRTM');
  ok(s.results.innerHTML.includes('port-row-NLRTM') && s.results.innerHTML.includes('NL RTM'), 'search by code finds the port');
  s.api.search('zzzzqq');
  ok(s.results.innerHTML.includes('data-qa="port-none"'), 'nothing found is said in words');
  s.api.search(''); s.api.country('GE');
  ok(s.results.innerHTML.includes('port-row-GEPTI') && s.results.innerHTML.includes('port-row-GEBUS') && !s.results.innerHTML.includes('port-row-UAODS'), 'a country alone lists that country\'s ports');
  s.api.country('<x>');
  ok(!s.results.innerHTML.includes('port-row-GEPTI'), 'a value that is not a country code clears the country filter');
  void byCodeSpaced;

  s.api.open('UAODS'); await tick();
  const card = s.rootEl.innerHTML;
  const tabsOf = (h) => (h.match(/data-rail-tab="[a-z_]+" aria-selected="(true|false)"/g) || []).map((x) => x.replace(/data-rail-tab="([a-z_]+)" aria-selected="(true|false)"/, (m, k, on) => k + (on === 'true' ? '*' : '')));
  // ---- case 733-30 «Сводка сверху» (owner 16.12.2026): head, tiles, buttons, the rail, panes ----
  ok(/data-qa="port-head"[\s\S]*?Odesa[\s\S]*?class="pdb-badge">UA ODS<[\s\S]*?class="pdb-alt">Украина · [а-яё/, ]*морской порт[\s\S]*?data-qa="port-mark-word">Так себе<[\s\S]*?data-qa="port-score-line">2,0 из 5, 1 отзыв, пока мало для вывода</.test(card), 'case 967: the head of the card is the name, the code, «country · what the place is», the word of the mark and the line «2,0 из 5, 1 отзыв, пока мало для вывода»');
  ok(/class="pdbm-face"><canvas id="pdbm-face" role="img" aria-label="Берег у порта Odesa"/.test(card) && /class="pdbm-face-spot"><i class="pdbm-lamp pdbm-l2"/.test(card), 'case 967: the port has a face — the coast around it, with its beacon in the middle');
  ok(!card.includes('data-qa="port-tiles"'), 'case 967: a seafarer has no tiles over the tabs — the same counts stand in «Как на берегу»');
  ok(/data-qa="port-actions"[\s\S]*?data-qa="port-rate"[^>]*>Оценить порт<[\s\S]*?data-qa="port-copy"[^>]*>Скопировать код</.test(card), 'case 733: two buttons under the tiles — «Оценить порт» and «Скопировать код»');
  ok(JSON.stringify(tabsOf(card)) === '["shore*","reviews","overview"]' && card.includes('class="sk-rail"') && card.includes('>Как на берегу<') && card.indexOf('data-qa="port-actions"') < card.indexOf('class="sk-rail"'), 'case 733: a seafarer\'s tabs are «Как на берегу» · Reviews · Overview on the rail of Skipi, the first one open');
  ok(/data-qa="port-pane-shore"><div class="pdbm-said" data-qa="port-said"><p>&lt;b&gt;queue&lt;\/b&gt; at the gate<\/p><span>Skipi · SK-7F3A9C/.test(card), 'case 967: «Как на берегу» opens with the latest words of a crew, as text and without a name');
  ok(/data-qa="port-pane-shore"[\s\S]*?>Берег<[\s\S]*?data-qa="port-bar-shore_leave"[\s\S]*?pdb-bar-good" style="width:100%"[\s\S]*?>1<[\s\S]*?>Оформление<[\s\S]*?data-qa="port-bar-bureaucracy"[\s\S]*?pdb-bar-bad" style="width:100%"[\s\S]*?data-qa="port-bar-commercial_pressure"[\s\S]*?style="width:0%"[\s\S]*?Сколько из 1 отзывов отметили пункт/.test(card) && !card.includes('data-qa="port-reviews"'), 'case 733: the first tab draws how many reviews named each point — what is wrong in red — and holds no review form');
  s.api.copy();
  ok(JSON.stringify(s.copied) === '["UA ODS"]', 'case 733: «Скопировать код» hands the code to the home as it is written');
  s.api.tab('overview');
  ok(JSON.stringify(tabsOf(s.rootEl.innerHTML)) === '["shore","reviews","overview*"]' && /data-qa="port-pane-overview"[\s\S]*?UN\/LOCODE<[\s\S]*?UA ODS[\s\S]*?Страна<[\s\S]*?Украина[\s\S]*?46°\d\d′N 030°\d\d′E[\s\S]*?UN\/LOCODE 2025-1/.test(s.rootEl.innerHTML) && s.rootEl.innerHTML.includes('data-qa="port-head"'), 'the port page shows name, code, country and position (case 733: on the Overview tab, the head stays)');
  s.api.rate();
  ok(JSON.stringify(tabsOf(s.rootEl.innerHTML)) === '["shore","reviews","overview*"]' && s.mine.scrolled === 1 && /data-qa="port-pane-overview"[\s\S]*?<section class="pdbm-mine" id="pdb-mine"/.test(s.rootEl.innerHTML), 'case 967: the question stands at the foot of the card on every tab; «Оценить порт» scrolls to it without leaving the tab');
  s.api.tab('reviews');
  const page = s.rootEl.innerHTML;
  ok((page.match(/id="pdb-mine"/g) || []).length === 1 && page.indexOf('data-qa="port-review-list"') < page.indexOf('id="pdb-mine"'), 'case 967: on the Reviews tab the question is there once, after the reviews');
  ok(!page.includes('data-qa="port-survey"') && !page.includes('Бюрократия и ограничения') && page.indexOf('data-qa="port-reviews"') > 0, 'the port page has no separate survey block: the review comes right after the port card');
  ok(page.includes('&lt;b&gt;queue&lt;/b&gt; at the gate') && !page.includes('<b>queue</b>'), 'another person\'s review is shown as text, never as markup');
  // Owner 27.11.2026: «сделал отзыв — кнопка "опубликовать" не активна»; «нужно сделать как в Bolt taxi»:
  // first the stars, then chips that fit the rating, then an optional comment. No inactive button.
  ok(page.includes('data-qa="port-review-start"') && page.includes('>Каково там моряку?<') && /id="pdbm-mark-word" class="pdbm-mark-word">Сдвиньте</.test(page) && /<input type="range" id="pdbm-mark" data-qa="port-mark-slider" class="pdbm-range idle" min="1" max="5" step="1" value="3" aria-label="Каково там моряку" aria-valuetext="не выбрано"/.test(page) && />Плохо<\/span><span>Отлично</.test(page) && !page.includes('pdb-star') && !page.includes('data-qa="port-review-save"') && !page.includes('data-qa="port-review-text"'), 'case 967: the review starts with one question and a slider from «Плохо» to «Отлично»; nothing else, no inactive button');
  s.api.stars(5); await tick();
  let form = s.rootEl.innerHTML;
  ok(form.includes('Что понравилось?') && form.includes('>Сход на берег<') && form.includes('>Лёгкое оформление<') && ['shore_leave', 'easy_clearance', 'seamans_club', 'shopping', 'shuttle_bus'].every((k) => form.includes('data-qa="port-tag-' + k + '"')) && !form.includes('data-qa="port-tag-bribes"'), 'a good rating offers the good chips: shore leave, easy clearance, seamen\'s club, shopping, shuttle bus');
  ok(form.includes('data-qa="port-review-text"') && form.includes('data-qa="port-review-save"') && !/port-review-save" disabled/.test(form) && form.includes('>Отправить без имени<') && form.includes('>Что посоветуете тем, кто придёт следом?<'), 'after the slider the advice field and an active «Отправить без имени» appear');
  ok(/id="pdbm-mark-word" class="pdbm-mark-word">Отлично</.test(form) && /class="pdbm-range" min="1" max="5" step="1" value="5" aria-label="Каково там моряку" aria-valuetext="Отлично"/.test(form), 'case 967: the slider names the chosen word, also for a screen reader');
  s.api.tag('shore_leave'); s.api.tag('shuttle_bus'); s.api.tag('shuttle_bus'); await tick();
  ok(/port-tag-shore_leave"[^>]*aria-pressed="true"/.test(s.rootEl.innerHTML) && /port-tag-shuttle_bus"[^>]*aria-pressed="false"/.test(s.rootEl.innerHTML), 'a chip is switched on and off by a tap');
  s.api.text('typed first'); s.api.stars(2); await tick();
  form = s.rootEl.innerHTML;
  ok(form.includes('Что не так?') && form.includes('>Нет схода на берег<') && form.includes('>Сложная бюрократия<') && ['no_shore_leave', 'bureaucracy', 'commercial_pressure', 'not_seafarer_friendly', 'bribes'].every((k) => form.includes('data-qa="port-tag-' + k + '"')) && !form.includes('data-qa="port-tag-shopping"'), 'a low rating offers the problem chips: bureaucracy, commercial pressure, not good for seafarers, bribes');
  ok(!/aria-pressed="true"[^>]*data-qa="port-tag-|port-tag-[a-z_]+"[^>]*aria-pressed="true"/.test(form) && form.includes('typed first'), 'changing the rating to the other side drops the chips of the first side and keeps the typed text');
  // what other people wrote: chips, and a signature without a name
  ok(/port-review-7[\s\S]*?<i class="pdbm-lamp pdbm-l2" aria-hidden="true"><\/i>Так себе<[\s\S]*?Skipi · SK-7F3A9C · Chief &lt;i&gt;Officer&lt;\/i&gt; · Bulk Carrier/.test(page) && /port-review-7[\s\S]*?Сложная бюрократия[\s\S]*?Взятки/.test(page), 'a review is signed «Skipi · code · rank · vessel type» and shows its chips; the profile text is never markup');
  ok(/port-review-8[\s\S]*?Skipi · SK-0B11D2</.test(page) && page.includes('data-qa="port-review-8"'), 'a review with chips and no text is listed; without a sea profile the signature is the Skipi code alone');
  ok(/data-qa="port-tags-summary"[\s\S]*?Сход на берег · 1[\s\S]*?Сложная бюрократия · 1[\s\S]*?Взятки · 1/.test(page), 'the port page sums up what people named');

  s.api.stars(5); s.api.tag('shopping'); s.api.text('Shore pass in 10 minutes'); s.api.save(); await tick(); await tick();
  const saved = s.calls.find((c) => c[0] === 'port_review_save');
  ok(saved && saved[1].code === 'UAODS' && saved[1].stars === 5 && saved[1].text === 'Shore pass in 10 minutes' && saved[1].lang === 'ru' && JSON.stringify(saved[1].tags) === '["shopping"]', 'publishing sends the rating, the chips, the text and the language');
  ok(s.rootEl.innerHTML.includes('Другие увидят: Skipi · SK-AAAAAA · Master · Tanker'), 'the author is told how the review is signed for others');
  // Owner 27.11.2026: «на страничке порта должно быть видно какие отзывы оставляют» — his own review was shown only inside the form.
  ok(/data-qa="port-review-list"[\s\S]*?Отзывы · 3[\s\S]*?data-qa="port-review-9"[\s\S]*?Skipi · SK-AAAAAA · Master · Tanker · ваш[\s\S]*?Shore pass in 10 minutes/.test(s.rootEl.innerHTML), 'the list shows every review, the author\'s own first-class among them, marked as theirs');
  // Owner 27.11.2026: «видно что оставил такой-то пользователь скипи с таким-то рейтингом доверия. пока мы не доделали рейтинг доверия должна быть заглушка».
  ok((s.rootEl.innerHTML.match(/data-qa="port-review-trust"[^>]*>Рейтинг доверия: пока не рассчитан</g) || []).length === 3, 'every review carries the trust rating line — a placeholder until the rating exists');
  ok(!/data-qa="port-review-9"[\s\S]{0,600}?SkipiPortDb\.report\(9\)/.test(s.rootEl.innerHTML) && s.rootEl.innerHTML.includes('SkipiPortDb.report(7)'), 'one\'s own review has no Report link; other people\'s have it');
  ok(s.rootEl.innerHTML.includes('>Обновить<') && s.rootEl.innerHTML.includes('data-qa="port-review-delete"') && s.rootEl.innerHTML.includes('Shore pass in 10 minutes'), 'after publishing the form offers Update and Delete with the saved text');
  s.api.report(7); await tick();
  ok(s.calls.at(-1)[0] === 'port_review_report' && s.calls.at(-1)[1].reviewId === 7 && s.rootEl.innerHTML.includes('Жалоба отправлена'), 'another person\'s review can be reported');
  s.api.remove(); await tick(); await tick();
  ok(s.calls.some((c) => c[0] === 'port_review_delete') && s.rootEl.innerHTML.includes('data-qa="port-review-start"') && !s.rootEl.innerHTML.includes('data-qa="port-review-save"'), 'deleting the review brings the first question back');
  s.api.back();
  ok(s.rootEl.innerHTML.includes('data-qa="port-search"'), 'Back returns to the search');
}

// case 660 (Montline 10.12.2026): a review is signed with the vessel type as the filter names it — «General Cargo», never «general_cargo»
{
  const base = fakeServer(true);
  const server = (cmd, a) => cmd === 'port_reviews_list'
    ? base(cmd, a).then((v) => ({ ...v, reviews: v.reviews.map((r) => (r.id === 7 ? { ...r, vessel_type: 'general_cargo' } : r)) }))
    : base(cmd, a);
  const s = boot('en', server);
  await tick();
  s.api.open('UAODS'); await tick();
  s.api.tab('reviews');
  const page = s.rootEl.innerHTML;
  ok(/port-review-7[\s\S]*?Skipi · SK-7F3A9C · Chief &lt;i&gt;Officer&lt;\/i&gt; · General Cargo/.test(page) && !page.includes('general_cargo'), 'case 660: the review signature names the vessel type in words, as the filter does');
}

{
  const s = boot('en', fakeServer(false));
  await tick();
  s.api.open('AEJEA'); await tick();
  s.api.tab('overview');
  const facts = s.rootEl.innerHTML;
  ok(facts.includes('Jebel Ali') && facts.includes('no coordinates in UN/LOCODE 2025-1') && !/0°00′N/.test(facts), 'a port without coordinates says so and never shows 0/0');
  s.api.tab('reviews');
  const page = s.rootEl.innerHTML;
  ok(page.includes('Sign in to your Skipi account to rate this port.') && !page.includes('data-qa="port-review-save"') && !page.includes('pdb-star'), 'without an account the reviews are read-only, with a sign-in line');
}

{
  const s = boot('en', (cmd) => Promise.reject('offline'));
  await tick();
  s.api.search('rotterdam');
  ok(s.results.innerHTML.includes('port-row-NLRTM'), 'search works without the network');
  s.api.open('NLRTM'); await tick();
  ok(s.rootEl.innerHTML.includes('Rotterdam') && s.rootEl.innerHTML.includes('data-qa="port-feedback-off"'), 'offline the port page still opens and says the reviews are unavailable');
}

// ---- case 733 (owner 16.12.2026): the tabs and the tiles depend on the profile; the look does not ----
{
  // crewing: Crew change · Overview · Reviews
  let s = boot('ru', fakeServer(true), null, { profile: () => 'crewing' });
  await tick(); s.api.open('UAODS'); await tick();
  let h = s.rootEl.innerHTML;
  const tabsOf = (x) => (x.match(/data-rail-tab="[a-z_]+" aria-selected="(?:true|false)"/g) || []).map((m) => m.replace(/data-rail-tab="([a-z_]+)" aria-selected="(true|false)"/, (a, k, on) => k + (on === 'true' ? '*' : '')));
  ok(JSON.stringify(tabsOf(h)) === '["crew*","overview","reviews"]' && h.includes('>Смена экипажа<'), 'case 733: crewing opens a port on «Смена экипажа», then Overview and Reviews');
  ok(!h.includes('data-qa="port-tiles"') && /data-qa="port-pane-crew"[\s\S]*?Аэропорт</.test(h) && !h.includes('data-qa="port-rate"') && h.includes('data-qa="port-copy"'), 'case 967: crewing has no tiles either — the airport and the clearance stand in «Смена экипажа»; one button — copy the code');
  ok(/data-qa="port-pane-crew"[\s\S]*?Аэропорт<[\s\S]*?коде UN\/LOCODE[\s\S]*?Ж\/д и автотерминал<[\s\S]*?Координаты<[\s\S]*?46°[\s\S]*?Оформление по отзывам<[\s\S]*?data-qa="port-bar-bribes"[\s\S]*?data-qa="port-crew-reviews"[^>]*>Отзывы об оформлении · 1<[\s\S]*?data-qa="port-review-7"/.test(h) && !h.includes('data-qa="port-review-8"'), 'case 733: the crew change tab — what the code says, the clearance by reviews and only the reviews about clearance');
  s.api.tab('nonsense');
  ok(JSON.stringify(tabsOf(s.rootEl.innerHTML)) === '["crew*","overview","reviews"]', 'case 733: an unknown tab falls back to the first one');

  // chartering: the home's own tabs first, its tiles and its button
  const asked = [], ran = [];
  let record = null;
  s = boot('en', fakeServer(true), null, {
    profile: () => 'chartering',
    portTabs: () => [{ key: 'limits', en: 'Restrictions', ru: 'Ограничения' }, { key: 'berths', en: '<b>Berths</b>', ru: 'Причалы' }, { key: 'reviews', en: 'Fake', ru: 'Fake' }, { key: 'x y', en: 'Bad', ru: 'Bad' }],
    portExtra: (p, country, tab) => { asked.push([p.code, country, tab]); return '<div id="ch-port-set" data-tab="' + tab + '"></div>'; },
    portTiles: () => (record ? [{ label: 'Max draft', value: '14.5 m', sub: 'your <data>' }, { label: 'Empty', value: '', sub: '' }] : []),
    portAction: () => (record ? 'Edit the data' : 'Add to my ports'),
    portActionRun: (p) => ran.push(p.code),
  });
  await tick(); s.api.open('UAODS'); await tick();
  h = s.rootEl.innerHTML;
  ok(JSON.stringify(tabsOf(h)) === '["limits*","berths","overview","reviews"]' && h.includes('&lt;b&gt;Berths&lt;/b&gt;') && !h.includes('<b>Berths</b>') && !h.includes('>Fake<') && !h.includes('>Bad<'), 'case 733: chartering gets the home\'s tabs first, then Overview and Reviews; a label is text, a tab cannot take the place of the screen\'s own');
  ok(/data-qa="port-pane-limits"><div id="ch-port-set" data-tab="limits">/.test(h) && asked.at(-1)[2] === 'limits' && asked.at(-1)[0] === 'UAODS' && asked.at(-1)[1] === 'Ukraine', 'case 733: the pane of a home\'s tab is the home\'s markup for that tab');
  ok(!h.includes('data-qa="port-tiles"') && /data-qa="port-own-action"[^>]*>Add to my ports<[\s\S]*?data-qa="port-copy"/.test(h), 'case 733: no data of the account — no tiles, and the first button offers to add the port');
  record = { max_draft: '14.5' }; s.api.refresh(); h = s.rootEl.innerHTML;
  ok(/data-qa="port-tiles"[\s\S]*?Max draft<[\s\S]*?14\.5 m<[\s\S]*?your &lt;data&gt;</.test(h) && (h.match(/class="pdb-tile"/g) || []).length === 1 && h.includes('>Edit the data<'), 'case 733: when the home says its data changed, the tiles and the button follow; a tile is text, an empty one is not drawn');
  s.api.act();
  ok(JSON.stringify(ran) === '["UAODS"]', 'case 733: the first button runs the home\'s action for this port');
  s.api.tab('berths');
  ok(asked.at(-1)[2] === 'berths' && s.rootEl.innerHTML.includes('data-qa="port-pane-berths"'), 'case 733: another tab of the home asks the home for its pane');
  s.api.tab('reviews');
  ok(s.rootEl.innerHTML.includes('data-qa="port-reviews"') && !s.rootEl.innerHTML.includes('ch-port-set'), 'case 733: the reviews are a tab of their own in every profile');

  // a port nobody has rated: no tiles, the tab says so
  s = boot('ru', (cmd) => (cmd === 'port_reviews_list' ? Promise.resolve({ signed_in: true, rating: { average: null, count: 0 }, reviews: [], tags: {}, mine: null }) : cmd === 'port_ratings' ? Promise.resolve({ ratings: {} }) : Promise.reject('failed')));
  await tick(); s.api.open('NLRTM'); await tick();
  ok(!s.rootEl.innerHTML.includes('data-qa="port-tiles"') && s.rootEl.innerHTML.includes('data-qa="port-shore-none"') && !s.rootEl.innerHTML.includes('pdb-head-rating'), 'case 733: a port without ratings has no tiles and no rating in the head; the first tab invites to rate it');

  // the rail itself
  ok(s.rail([['a', '<i>A</i>'], ['B!', 'bad'], ['b', 'B']], 'b', 'X.tab', 'q') === '<nav class="sk-rail" role="tablist" data-qa="q"><button type="button" role="tab" class="sk-rail-tab" data-rail-tab="a" aria-selected="false" onclick="X.tab(\'a\')">&lt;i&gt;A&lt;/i&gt;</button><button type="button" role="tab" class="sk-rail-tab" data-rail-tab="b" aria-selected="true" onclick="X.tab(\'b\')">B</button></nav>', 'case 733-33: the rail is built from the list of tabs and the active one; labels are text, a key that is not a plain word is dropped');
  ok(s.rail([['a', 'A']], 'a', 'alert(1);x') === '', 'case 733-33: a handler that is not a plain name builds nothing');
  ok(/\.sp-tabs,\.sk-rail \{[^}]*overflow-x:auto[^}]*scrollbar-width:none/.test(html) && /\.sp-tab,\.sk-rail-tab \{[^}]*min-height:46px;padding:8px 12px;color:var\(--text2\);[^}]*font-size:14px;line-height:20px;font-weight:400/.test(html) && /\.sp-tab\[aria-selected=true\],\.sk-rail-tab\[aria-selected=true\] \{border-bottom-color:var\(--accent\);color:var\(--accent\)\}/.test(html), 'case 733-33: the rail of the Professional profile and the rail of the modules are one set of styles');
  ok(/function portDbDeps\(\)\{[^}]*profile: portDbProfile, rail: skipiRailHtml, railReveal: skipiRailReveal, copy: portDbCopy/.test(html) && html.includes("function portDbProfile(){ return currentAccountType==='broker'?'chartering':currentAccountType==='crewing'?'crewing':'seafarer'; }"), 'case 733: the home tells the screen the profile and hands it the rail');
}

// ---- case 505 (owner 04.12.2026): the screen opens on the latest reviews, first from the reader's vessel type ----
{
  const kept = {};
  const FEED = [
    { id: 1, code: 'UAODS', stars: 2, text: '<i>long</i> wait at the roads', tags: ['bribes'], updated_at: '2026-12-03T10:00:00', mine: false, author: 'SK-111111', rank: 'Master', vessel_type: 'Bulk Carrier', author_level: 'active' },
    { id: 2, code: 'NLRTM', stars: 5, text: 'fast and friendly', tags: ['shore_leave'], updated_at: '2026-12-02T10:00:00', mine: false, author: 'SK-222222', rank: 'Chief Officer', vessel_type: 'Container' },
    { id: 3, code: 'GEPTI', stars: 4, text: 'ok', tags: [], updated_at: '2026-12-01T10:00:00', mine: true, author: 'SK-333333', rank: null, vessel_type: 'bulk carrier', author_level: 'made_up' },
    { id: 4, code: 'SEGOT', stars: 3, text: 'no type given', tags: [], updated_at: '2026-11-30T10:00:00', mine: false, author: 'SK-444444', rank: null, vessel_type: null },
  ];
  let personal = { preferred_vessel_types: 'Bulk Carrier, Tanker' }, asked = null, feedOff = false;
  const server = (cmd, a) => {
    if (cmd === 'port_ratings') return Promise.resolve({ ratings: {} });
    if (cmd === 'get_seafarer_personal') return personal ? Promise.resolve(personal) : Promise.reject('sign_in');
    if (cmd === 'port_reviews_recent') { asked = a; return feedOff ? Promise.reject('offline') : Promise.resolve({ reviews: FEED }); }
    return Promise.reject('failed');
  };
  const rows = (s) => (s.results.innerHTML.match(/data-qa="port-feed-row"/g) || []).length;
  const open = async (lang) => { const s = boot(lang, server, { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } }); await tick(); await tick(); await tick(); s.api.search(''); return s; };   // the fake «results» box is filled only by a repaint of the list
  let s = await open('en');
  ok(asked && asked.limit === 30 && s.results.innerHTML.includes('Latest reviews'), 'case 505: the list opens on the feed of the latest reviews');
  ok(rows(s) === 2 && s.results.innerHTML.includes('Odesa') && s.results.innerHTML.includes('Poti') && !s.results.innerHTML.includes('Rotterdam'), 'case 505: by default only reviews from the reader\'s own vessel type, whatever the spelling');
  // case 733-30 (owner 16.12.2026): a row of the feed is a short card — «port [code] ★★ / date · rank · type · level», no account code
  ok(s.results.innerHTML.includes('&lt;i&gt;long&lt;/i&gt; wait') && !s.results.innerHTML.includes('<i>long</i>') && /class="pdb-row-name">Odesa<\/span> <span class="pdb-badge">UA ODS<[\s\S]*?<i class="pdbm-lamp pdbm-l2" aria-hidden="true"><\/i>So-so<[\s\S]*?>03\.12 · Master · Bulk Carrier · Active participant</.test(s.results.innerHTML) && s.results.innerHTML.includes('>Bribes<') && !s.results.innerHTML.includes('SK-111111'), 'case 505: a row carries the port, the stars, the chips, the text as text and a nameless line (case 733: short — date, rank, vessel type, level)');
  ok(/<select class="pdb-pill" data-qa="port-feed-types"[^>]*><option value="">Vessel type: all<\/option><option value="bulk_carrier" selected>Bulk Carrier · my type<\/option><option value="container">Container<\/option><\/select>/.test(s.typeSlot.innerHTML), 'case 505: his type is marked and «all types» is one tap away (case 733: a pill of the filter row)');
  ok(/>01\.12 · bulk carrier · yours</.test(s.results.innerHTML) && !/made_up|\d+\s*(points|pts|%)/.test(s.results.innerHTML), 'case 505: the line ends with the word of the author\'s trust level — no points; an unknown level is not shown');
  s.api.feedPick('container');
  ok(rows(s) === 1 && s.results.innerHTML.includes('Rotterdam') && kept['skipi-pdb-feed-types-v1'] === '["container"]' && /value="container" selected/.test(s.typeSlot.innerHTML), 'case 505: another type is chosen by a tap and the choice is kept on the device (case 733: one type at a time)');
  s.api.feedAll();
  ok(rows(s) === 4 && s.results.innerHTML.includes('no type given'), 'case 505: «All types» shows every review, also those without a vessel type');
  s.api.search('NLRTM'); ok(rows(s) === 0, 'case 505: a search replaces the feed with the found ports');
  s.api.search(''); ok(rows(s) === 4, 'case 505: and an empty search brings it back');
  s = await open('ru');
  ok(rows(s) === 4 && s.results.innerHTML.includes('Свежие отзывы'), 'case 505: the kept choice is used when the screen opens again; the feed is named in Russian');
  delete kept['skipi-pdb-feed-types-v1']; personal = { preferred_vessel_types: 'LNG Carrier' };
  s = await open('en');
  ok(rows(s) === 0 && s.results.innerHTML.includes('data-qa="port-feed-none"') && s.results.innerHTML.includes('Reviews from other types: 4.') && s.results.innerHTML.includes('SkipiPortDb.feedAll()'), 'case 505: nothing from his type - said so, with the count of the others and «Show all»');
  personal = { preferred_vessel_types: 'bulk_carrier' };
  s = await open('en');
  ok(rows(s) === 2 && s.typeSlot.innerHTML.includes('>Bulk Carrier · my type<') && !s.typeSlot.innerHTML.includes('bulk_carrier ·'), 'case 505: a type saved as a key matches the same type written in words and is shown in words');
  personal = null;
  s = await open('en');
  ok(rows(s) === 4, 'case 505: an account without a seafarer profile sees all the reviews');
  // case 839 (owner 23.12.2026, canon 4): the ratings and the feed last read are kept on the device and drawn before anything is asked
  {
    const KEY = 'skipi-pdb-kept-v1', rec = JSON.parse(kept[KEY] || 'null');
    ok(rec && rec.items.length === 4 && rec.own === '' && rec.ratings && typeof rec.ratings === 'object', '839: the feed and the ratings that were read are kept on the device');
    const silent = boot('en', () => new Promise(() => {}), { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } });
    ok(/data-qa="port-feed-row"/.test(silent.rootEl.innerHTML) && silent.rootEl.innerHTML.includes('Latest reviews'), '839: the kept feed is on the screen before anything has answered');
    let paints = 0; const same = boot('en', server, { getItem: (k) => (k in kept ? kept[k] : null), setItem: (k, v) => { kept[k] = v; }, removeItem: (k) => { delete kept[k]; } });
    Object.defineProperty(same.results, 'innerHTML', { get: () => '', set: () => { paints++; }, configurable: true });
    await tick(); await tick(); await tick();
    ok(paints === 0, '839: the server answered the same — the list is not drawn again');
    feedOff = true;
    s = await open('en');
    ok(rows(s) === 4 && s.results.innerHTML.includes('Latest reviews'), '839: with no connection the kept feed stays');
    s.api.forget();
    ok(!(KEY in kept) && /SkipiPortDb\.forget\(\)/.test(read('dist', 'index.html')), '839: signing out forgets what was kept');
    ok(typeof s.api.warm === 'function' && /SkipiPortDb\.warm\(\)/.test(read('dist', 'index.html')), '839: the list of ports is read in advance, when the home draws its bars');
  }
  s = await open('en');
  ok(rows(s) === 0 && !s.results.innerHTML.includes('Latest reviews') && s.results.innerHTML.includes('Type a port name'), 'case 505: without the feed the list opens as before');
  // ---- case 733-30: the search — one field, the filters as pills in a row ----
  s = boot('ru', fakeServer(true)); await tick();
  ok(/placeholder="Название порта или UN\/LOCODE"/.test(s.rootEl.innerHTML) && /data-qa="port-filters"><select class="pdb-pill" data-qa="port-country"[^>]*><option value="">Страна: все<[\s\S]*?id="pdb-type-slot"[\s\S]*?data-qa="port-only-reviewed" aria-pressed="false"[^>]*>Только с отзывами</.test(s.rootEl.innerHTML), 'case 733: under the search field — the pills «Страна», «Тип судна», «Только с отзывами»');
  s.api.country('UA');
  const all = (s.results.innerHTML.match(/data-qa="port-row-/g) || []).length;
  s.api.onlyReviewed();
  ok(all > 1 && (s.rootEl.innerHTML.match(/data-qa="port-row-/g) || []).length === 1 && s.rootEl.innerHTML.includes('port-row-UAODS') && /data-qa="port-only-reviewed" aria-pressed="true"/.test(s.rootEl.innerHTML), 'case 733: «Только с отзывами» leaves the ports people have rated');
  s.api.country('GE');
  ok(s.results.innerHTML.includes('data-qa="port-none"') && s.results.innerHTML.includes('Выключите «Только с отзывами»'), 'case 733: nothing rated in the country — said so, with the way out');
  s.api.onlyReviewed();
  ok(s.rootEl.innerHTML.includes('port-row-GEPTI') && /data-qa="port-only-reviewed" aria-pressed="false"/.test(s.rootEl.innerHTML), 'case 733: switched off, every port is back');
  s = boot('ru', fakeServer(true), null, { profile: () => 'chartering', listExtra: () => '<div id="ch-my-ports"></div>' }); await tick();
  ok(s.rootEl.innerHTML.indexOf('id="ch-my-ports"') > 0 && s.rootEl.innerHTML.indexOf('id="ch-my-ports"') < s.rootEl.innerHTML.indexOf('id="pdb-results"'), 'case 733: a chartering account sees «Мои порты» first, the reviews after them');
  // case 873: on the phone the search answer was drawn under the long «My ports» list, below the keyboard
  ok(/<div id="pdb-own">/.test(s.rootEl.innerHTML) && s.own.hidden === false, 'case 873: with nothing typed «Мои порты» are shown');
  s.api.search('singa');
  ok(s.own.hidden === true && s.results.innerHTML.includes('port-row-SGSIN'), 'case 873: typing «singa» puts the answer right under the field — «Мои порты» step aside, Singapore is in the list');
  s.api.search('SINGAPORE');
  ok(s.own.hidden === true && s.results.innerHTML.includes('port-row-SGSIN'), 'case 873: «SINGAPORE» in any case finds the port of the common base, whether it is among my ports or not');
  s.api.search('');
  ok(s.own.hidden === false, 'case 873: the field cleared — «Мои порты» are back');
  s.api.search('singa'); s.api.open('SGSIN'); s.api.back && s.api.back();
  ok(!/id="pdb-own"/.test(s.rootEl.innerHTML) || /<div id="pdb-own" hidden>/.test(s.rootEl.innerHTML), 'case 873: a list drawn anew with the search still typed keeps «Мои порты» aside');
  s = boot('ru', fakeServer(true), null, { listExtra: () => '<div id="x-extra"></div>' }); await tick();
  ok(s.rootEl.innerHTML.indexOf('id="x-extra"') > s.rootEl.innerHTML.indexOf('id="pdb-results"'), 'case 733: for the other profiles the order of the list is as before');
}

// ---- case 967 (owner 22.12.2026): the screen opens with the map of ports; a port is a beacon ----
{
  const feedServer = (cmd, a) => {
    if (cmd === 'port_ratings') return Promise.resolve({ ratings: { UAODS: { average: 2, count: 1 }, ROCND: { average: 4.76, count: 11 }, GRPIR: { average: 3.4, count: 5 }, XXXXX: { average: 5, count: 3 }, UAIZM: { average: 0, count: 0 }, GEBUS: { average: 4.2, count: 4 } } });
    if (cmd === 'port_reviews_recent') return Promise.resolve({ reviews: [
      { id: 1, code: 'ROCND', stars: 5, text: 'The ship lies <b>right</b> at the promenade', tags: [], updated_at: '2026-12-20T10:00:00', mine: false, author: 'SK-111111', rank: 'ETO', vessel_type: 'tanker' },
      { id: 2, code: 'GRPIR', stars: 4, text: '', tags: ['shore_leave'], updated_at: '2026-12-19T10:00:00', mine: false },
      { id: 3, code: 'UAODS', stars: 2, text: 'x'.repeat(300), tags: [], updated_at: '2026-12-18T10:00:00', mine: false, rank: 'Master' }] });
    if (cmd === 'get_seafarer_personal') return Promise.resolve({});
    if (cmd === 'port_reviews_list') return Promise.resolve({ code: a.code, signed_in: true, mine: null, more: false, rating: a.code === 'ROCND' ? { average: 4.76, count: 11 } : { average: null, count: 0 }, reviews: [], tags: {} });
    return fakeServer(true)(cmd, a);
  };
  const s = boot('ru', feedServer, null, { stayOnMap: true });
  await tick(); await tick(); await tick();
  const map = s.api._html();
  ok(s.firstHtml.includes('data-qa="port-map-screen"') && !s.firstHtml.includes('data-qa="port-db"') && s.api.current() === null, 'case 967: the Port DB opens with the map, not with the list');
  ok(/data-qa="port-view-map" aria-pressed="true"[^>]*>Карта<[\s\S]*?data-qa="port-view-port" aria-pressed="false"[^>]*>Порты</.test(map) && /data-qa="port-map-search"[^>]*placeholder="Порт или страна"/.test(map), 'case 967: over the map — one search field «Порт или страна» and the switch «Карта / Порты»');
  {
    const en = boot('en', feedServer, null, { stayOnMap: true });
    await tick(); await tick(); await tick();
    const onChart = en.api._html();
    en.api.view('port'); await tick();
    const onPorts = en.api._html();
    ok(/data-qa="port-view-map" aria-pressed="true"[^>]*>Chart<[\s\S]*?data-qa="port-view-port" aria-pressed="false"[^>]*>Ports</.test(onChart)
      && /data-qa="port-view-map" aria-pressed="false"[^>]*>Chart<[\s\S]*?data-qa="port-view-port" aria-pressed="true"[^>]*>Ports</.test(onPorts)
      && !/data-qa="port-view-map"[^>]*>Map</.test(onChart + onPorts), 'case 987: in English the switch reads «Chart / Ports» on both screens');
  }
  ok(map.includes('id="pdbm-chart"') && map.includes('<canvas class="pdbm-land" id="pdbm-land"') && map.includes('data-qa="port-map-in"') && map.includes('aria-label="Приблизить"') && map.includes('aria-label="Отдалить"'), 'case 967: the chart is a canvas of the coast with zoom buttons that have names');
  const marks = (map.match(/data-mark="[A-Z0-9]+"/g) || []).map((x) => x.slice(11, -1));
  ok(JSON.stringify(marks) === '["ROCND","GRPIR","UAODS"]', 'case 967: every port with a review and a position is a beacon, the most reviewed first; a code that is not in the list and a port with no reviews are not drawn');
  // UN/LOCODE 2025-1 gives no position for Batumi: it cannot stand on the chart, so it is named under it
  ok(/data-qa="port-map-off"[\s\S]*?С отзывами, но без координат в списке портов:[\s\S]*?SkipiPortDb\.fly\('GEBUS',1\)">Batumi 4,2</.test(map), 'case 967: a reviewed port with no position in the port list is not lost — it is named under the map and opens from there');
  ok(/data-mark="ROCND"[^>]*aria-label="Constanta, 4,8 из 5"[\s\S]*?class="pdbm-beam"[\s\S]*?pdbm-glow pdbm-g5[\s\S]*?pdbm-lamp pdbm-l5[\s\S]*?<strong>Constanta<\/strong> 4,8</.test(map)
    && /data-mark="GRPIR"[^>]*>(?:(?!pdbm-beam)[\s\S])*?pdbm-g3[\s\S]*?pdbm-l3[\s\S]*?<strong>Piraeus<\/strong> 3,4</.test(map) && /data-mark="UAODS"[\s\S]*?pdbm-l2/.test(map), 'case 967: the brightness is the mark 1–5 — the number stands next to the name, the beam turns from «Хорошо» up');
  ok(/data-qa="port-map-strip"[\s\S]*?Каково там моряку\?[\s\S]*?Чем ярче маяк, тем выше оценка экипажей/.test(map) && (map.match(/data-qa="port-map-quote"/g) || []).length === 2
    && map.includes('«The ship lies &lt;b&gt;right&lt;/b&gt; at the promenade»') && /SkipiPortDb\.fly\('ROCND',1\)">Constanta<\/button><span>, ETO, Tanker</.test(map) && !map.includes('SK-111111') && !map.includes('x'.repeat(141)), 'case 967: under the map — what crews wrote lately, as text, nameless, long words cut; a line opens its port');
  // the search of the map
  s.api.mapSearch('constant');
  let found = s.api._html();
  ok(/id="pdbm-found" data-qa="port-map-found">[\s\S]*?data-qa="port-map-row-ROCND"[\s\S]*?<strong>Constanta<\/strong><span>Румыния<\/span>[\s\S]*?4,8<i class="pdbm-lamp pdbm-l5"/.test(found), 'case 967: the search of the map finds a port by its name and shows its mark');
  s.api.mapSearch('Груз');
  found = s.api._html();
  ok((found.match(/data-qa="port-map-row-GE[A-Z0-9]{3}"/g) || []).length === 6, 'case 967: …and a country by its name in the language of the screen');
  s.api.mapSearch('zzzzqq');
  ok(s.api._html().includes('data-qa="port-map-none"') && s.api._html().includes('Порт не найден'), 'case 967: nothing found is said in words (case 719)');
  // a tap on a beacon; without a drawn chart (as with the motion switched off) the port opens at once
  s.api.fly('ROCND'); await tick();
  ok(s.api.current() === 'ROCND' && s.rootEl.innerHTML.includes('data-qa="port-ports-screen"') && /data-qa="port-mark-word">Отлично</.test(s.rootEl.innerHTML) && /data-qa="port-view-port" aria-pressed="true"/.test(s.rootEl.innerHTML), 'case 967: a tap on a beacon opens the card of the port');
  ok(/class="pdbm-cols"><aside class="pdbm-list"><div class="pdb-wrap" data-qa="port-db">[\s\S]*?<\/aside><main class="pdbm-card"><div class="pdb-wrap pdbm-port" data-qa="port-page">/.test(s.rootEl.innerHTML), 'case 967: the port view is the list on the left and the card on the right');
  s.api.view('map');
  ok(s.rootEl.innerHTML.includes('data-qa="port-map-screen"') && s.api.current() === 'ROCND' && !/id="pdbm-q"[^>]*value="[^"]/.test(s.rootEl.innerHTML), 'case 967: «Карта» returns to the map; the port stays chosen and the search field is empty');
  s.api.view('port'); s.api.back();
  ok(s.api.current() === null && s.rootEl.innerHTML.includes('data-qa="port-pick"') && s.rootEl.innerHTML.includes('Выберите порт в списке или на карте.'), 'case 967: with no port chosen the right side says how to choose one');
  // a port with no reviews
  s.api.open('UAIZM'); await tick();
  ok(/data-qa="port-mark-word">Пока без оценки<[\s\S]*?data-qa="port-score-line">Здесь ещё никто не оставил отзыв</.test(s.rootEl.innerHTML) && /class="pdbm-face-spot"><i class="pdbm-lamp pdbm-l0"/.test(s.rootEl.innerHTML), 'case 967: a port without reviews is named «Пока без оценки»');
  // the slider: while it moves only the word changes, the chips come when it is let go
  const before = s.rootEl.innerHTML;
  s.api.mark('4', 0);
  ok(s.rootEl.innerHTML === before && s.api._state.slots.UAIZM.stars === 4, 'case 967: while the slider moves the card is not redrawn (the thumb is not torn from the finger)');
  s.api.mark('4', 1);
  ok(/class="pdbm-mark-word">Хорошо</.test(s.rootEl.innerHTML) && s.rootEl.innerHTML.includes('Что понравилось?') && s.rootEl.innerHTML.includes('data-qa="port-review-save"'), 'case 967: let go at «Хорошо» — the good chips and «Отправить без имени» appear');
  s.api.mark('9', 1);
  ok(s.api._state.slots.UAIZM.stars === 5, 'case 967: the mark never leaves 1–5');

  // the chart itself
  const pr = s.api._project;
  ok(Math.abs(pr.lon(pr.x(30.73)) - 30.73) < 1e-6 && Math.abs(pr.lat(pr.y(46.48)) - 46.48) < 1e-6 && pr.y(60) < pr.y(0) && pr.x(-10) < pr.x(10) && pr.y(78) === 0 && Math.abs(pr.y(-58) - pr.h) < 1e-9, 'case 967: the chart is a Mercator sheet from 78°N to 58°S; a position goes there and back');
  const ring = []; for (let i = 0; i <= 720; i++) ring.push([10 + 20 * Math.cos(i * Math.PI / 360), 40 + 10 * Math.sin(i * Math.PI / 360)]);
  const land = pr.build({ features: [{ geometry: { type: 'Polygon', coordinates: [ring, ring.slice(0, 5)] } }, { geometry: { type: 'MultiPolygon', coordinates: [[[[0, 0], [0.01, 0], [0.01, 0.01], [0, 0]]], [[[0, -89], [1, -89], [1, -88], [0, -89]]]] } }, { geometry: null }] });
  ok(land.length === 2 && land[0].l[3].length === 721 * 2 && land[0].l[0].length < land[0].l[3].length && land[0].l[1].length <= land[0].l[2].length && land[0].l[2].length <= land[0].l[3].length
    && land[1].l[0] === null && land[1].l[1] === null && land[1].l[3].length === 8, 'case 967: the outline is kept at four levels of detail; an islet is drawn only close up; what lies below the sheet is left out');
  const css = read('dist', 'port-db.css');
  ok(/@media \(prefers-reduced-motion:reduce\)\{\.pdbm-beam,\.pdbm-glow,\.pdbm-sea,\.pdbm-edge\{animation:none\}\}/.test(css) && screen.includes("matchMedia('(prefers-reduced-motion: reduce)')"), 'case 967: with the motion switched off in the system nothing on the map moves and the flight is a jump');
  ok(html.includes("world: function(){ return fetch('leaflet/world.geojson')") && fs.existsSync(path.join(DIST, 'leaflet', 'world.geojson')), 'case 967: the home hands over the outline the app already carries — no new data file');
  const words = (screen.match(/[А-Яа-яЁё]+/g) || []).join(' ').toLowerCase();
  ok(!/зажечь|зажг|горит|темно|светит/.test(words), 'case 967 (owner 22.12): no text says «зажечь», «горит», «темно» or «светит»');
}
// the thanks after a review: the first one of a port, and one more
{
  const s = boot('ru', fakeServer(true));
  await tick(); s.api.open('UAODS'); await tick();
  s.api.mark('5', 1); s.api.save(); await tick(); await tick();
  ok(s.toasts.at(-1)[1] === 'Спасибо, ваш отзыв добавлен' && /data-qa="port-review-thanks"><strong>Спасибо, ваш отзыв добавлен<\/strong><button type="button" class="pdbm-amber" onclick="SkipiPortDb\.view\('map'\)">Посмотреть на карте</.test(s.rootEl.innerHTML), 'case 967: a review is thanked in the card, with the way to the map');
  s.api.mark('4', 1); s.api.save(); await tick(); await tick();
  ok(s.toasts.at(-1)[1] === 'Спасибо, ваш отзыв обновлён', 'case 967: a changed review is said to be updated');
  const first = boot('ru', (cmd, a) => (cmd === 'port_ratings' ? Promise.resolve({ ratings: {} }) : cmd === 'port_reviews_list' ? Promise.resolve({ code: 'GEPTI', signed_in: true, mine: null, more: false, rating: { average: null, count: 0 }, reviews: [], tags: {} }) : fakeServer(true)(cmd, a)));
  await tick(); first.api.open('GEPTI'); await tick();
  first.api.mark('5', 1); first.api.save(); await tick(); await tick();
  ok(first.toasts.at(-1)[1] === 'Спасибо, вы первый рассказали об этом порте', 'case 967: the first review of a port is thanked as the first');
}

console.log('\nport_db_harness: ' + pass + ' passed, ' + fail + ' failed');
process.exit(fail ? 1 : 0);

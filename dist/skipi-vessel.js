// @skipi/vessel — «Моё судно»: check in on a vessel by its IMO number; the vessel is the shared
// space of the people checked in on it — they see each other and a notice board.
//
// 0.2.0 (tasks/105, owner 14.12.2026): «кейсы, которые заводит один моряк на судне, ведёт его, и другие видят, и
// кейс остаётся в истории»; «загрузить ship particulars … не об одном файле»; «кейс может содержать файлы как
// приложения»; case 743 — «Оставить handover»: a dated note with files for the next crews; the uploader is
// anonymous to everyone; every file has its own handshake −3…+3. The vessel screen has four tabs: Crew · Cases ·
// Files · Board. Nobody's name stands on a case or a file — only «yours» to its author.
//
// 0.2.5 (owner 20.12.2026, for 0.4.228): «добавить в модуль судно раздел files … при открытии files ещё одну рейку, которая
// будет открываться ниже существующей: drawings, manuals, documents, и в эти разделы чтобы можно было загружать файлы».
// The second rail chooses the section; an upload goes into the chosen one. A file of an older section (Ship particulars,
// Tank capacities, Certificates …) stands in Documents under its own heading. Acceptance: a hold capacity table uploaded
// here answers «how many tonnes will my holds take at 0.9 t/m³» in Claude or ChatGPT through the Skipi connector.
//
// 0.2.8 (case 1014, owner 28.12.2026: «интерфейс похож на сайт, слишком много текста, скучно … визуализировать судно и
// человечков над ним», variant A of the mock-up): the vessel opens on a scene the home draws (deps.scene — its sea and the
// vessel's own drawing, one figure per person checked in) and four tiles with counters — Crew · Cases · Files · Board.
// A tile opens its section; the rail of the four stays inside a section, with a way back to the vessel. No explaining text.
//
// Owner, 27.11.2026 (case 265): «моряк может зачекиниться на судне. и судно становится общим
// пространством для тех кто на нем зачекинен … если ты зачекинен на судне то ты виден остальным»;
// «судно будет только одно по имо номеру. и один моряк будет зарегистрирован на одном судне»;
// «базовую функцию можно сделать — доска объявлений».
//
// Classic script: window.SkipiVessel.mount(container, deps). The module never talks to the
// network and never holds a session: every request goes through deps.api (CONTRACT.md), which
// the home implements. All strings from the server are escaped here.
(function (global) {
  'use strict';

  var VERSION = '0.2.9';
  var TEXT_MAX = 2000;
  var NAME_MAX = 80;
  var CASE_TEXT_MAX = 4000;
  var TITLE_MAX = 120;
  var FILE_MAX = 11 * 1024 * 1024;
  var ACCEPT = '.pdf,.jpg,.jpeg,.png,.webp,.xlsx,.docx,.csv,.txt';
  var TABS = ['crew', 'cases', 'files', 'board'];
  // 0.2.5: the second rail of Files; the value is the section the server keeps for an upload
  var FILE_TABS = ['drawings', 'manuals', 'documents'];
  var FILE_SECTION = { drawings: 'Drawings', manuals: 'Manuals', documents: 'Documents' };
  // the handshake of the trust rating (case 253) — the same drawing as the app's «Trust rating» tile
  var HANDSHAKE = '<svg class="svm-shake" viewBox="0 0 24 24" aria-hidden="true"><path d="m11 17 2 2a1 1 0 1 0 3-3"/><path d="m14 14 2.5 2.5a1 1 0 1 0 3-3l-3.88-3.88a3 3 0 0 0-4.24 0l-.88.88a1 1 0 1 1-3-3l2.81-2.81a5.79 5.79 0 0 1 7.06-.87l.47.28a2 2 0 0 0 1.42.25L21 4"/><path d="m21 3 1 11h-2"/><path d="M3 3 2 14l6.5 6.5a1 1 0 1 0 3-3"/><path d="M3 4h8"/></svg>';

  var root = null;
  var deps = {};
  // view: loading | signin | offline | out | in
  var state = {
    view: 'loading', busy: false,
    imo: '', imoError: '', found: null, name: '',
    space: null, text: '', leaving: false, absentAsk: '', reported: {}, extra: [], more: false,
    // 0.2.0: tabs, cases, files
    tab: 'home', cases: null, current: null, composer: null, update: null,
    files: null, fileTab: 'drawings', staged: null, stageFor: null, rights: false, uploading: '', uploadExtra: null,
    rating: null, confirm: null, reportedItems: {}
  };

  function ru() { try { return deps.lang && deps.lang() === 'ru'; } catch (e) { return false; } }
  function t(en, rus) { return ru() ? rus : en; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg, kind) { if (typeof deps.toast === 'function') deps.toast(msg, kind || 'info'); }

  // Seven digits; the last one is the check digit: (d1*7 + d2*6 + … + d6*2) mod 10.
  function validImo(imo) {
    if (!/^[0-9]{7}$/.test(String(imo))) return false;
    var sum = 0;
    for (var i = 0; i < 6; i++) sum += Number(imo[i]) * (7 - i);
    return sum % 10 === Number(imo[6]);
  }
  function imoDigits(raw) { return String(raw == null ? '' : raw).replace(/^\s*imo\s*/i, '').replace(/[\s-]/g, ''); }
  // The server stamps UTC without a zone (`2026-11-27T10:00:00`).
  function whenText(iso) {
    var s = String(iso || '');
    if (!s) return '';
    try {
      var d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : s + 'Z');
      if (isNaN(d.getTime())) return s.slice(0, 10);
      return d.toLocaleString(ru() ? 'ru' : 'en', { year: 'numeric', month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
    } catch (e) { return s.slice(0, 10); }
  }
  // 0.2.8: under the scene the day is enough — «you since 28 Nov 2026»; the hour stays in the crew list
  function dayText(iso) {
    var d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(String(iso)) ? iso : String(iso) + 'Z');
    if (isNaN(d.getTime())) return String(iso || '').slice(0, 10);
    try { return d.toLocaleDateString(ru() ? 'ru-RU' : 'en-GB', { day: 'numeric', month: 'short', year: 'numeric' }); } catch (e) { return String(iso).slice(0, 10); }
  }
  function who(x) { return (x && x.name) ? String(x.name) : t('Skipi seafarer', 'Моряк Skipi'); }

  // ---- requests -----------------------------------------------------------
  function api(method, args) {
    var a = deps.api;
    if (!a || typeof a[method] !== 'function') return Promise.reject('failed');
    return Promise.resolve().then(function () { return a[method].apply(a, args || []); });
  }
  function errCode(err) { return String((err && err.message) || err || 'failed'); }
  function setSpace(res) {
    var before = state.space && state.space.vessel ? state.space.vessel.imo : null;
    state.space = res && res.vessel ? res : null;
    state.view = state.space ? 'in' : 'out';
    state.extra = []; state.more = !!(res && res.more); state.leaving = false; state.absentAsk = '';
    if (!state.space || state.space.vessel.imo !== before) {
      // another vessel (or none): nothing of the previous one stays on the screen
      state.cases = null; state.current = null; state.composer = null; state.update = null;
      state.files = null; state.staged = null; state.stageFor = null; state.rating = null; state.confirm = null;
      if (!state.space) state.tab = 'home';
    }
    // 0.2.8: the tiles show how many cases are open and how many files the vessel has — both are asked once per vessel
    if (state.space && state.cases === null) loadCases();
    if (state.space && state.files === null) loadFiles();
  }
  function loadCases() {
    api('cases').then(function (res) { state.cases = (res && res.cases) || []; rerender(); }, function (err) { state.cases = []; fail(err); rerender(); });
  }
  function loadFiles() {
    api('files').then(function (res) { state.files = (res && res.files) || []; rerender(); },
      function (err) { state.files = []; fail(err); rerender(); });
  }
  function setCase(res) {
    if (res && res.case) state.current = res.case;
    state.cases = null; loadCases();
  }
  // A picked file → {name, size, title, docDate, dataBase64}. A test hands objects with dataBase64 already.
  function readFile(file) {
    if (file && typeof file.dataBase64 === 'string') return Promise.resolve(file.dataBase64);
    return new Promise(function (resolve, reject) {
      var reader = new FileReader();
      reader.onload = function () { var s = String(reader.result || ''); resolve(s.slice(s.indexOf(',') + 1)); };
      reader.onerror = function () { reject('file_unreadable'); };
      reader.readAsDataURL(file);
    });
  }
  function stemOf(name) { return String(name || '').replace(/^.*[\\/]/, '').replace(/\.[^.]+$/, '').slice(0, TITLE_MAX); }
  function load() {
    state.busy = true;
    api('me').then(function (res) {
      state.busy = false; setSpace(res || {}); rerender();
    }, function (err) {
      state.busy = false;
      state.view = errCode(err) === 'sign_in' ? 'signin' : 'offline';
      rerender();
    });
  }
  // case 929: the reason a file did not go up stands next to that file; the same words as the toast
  function fileErrorText(code) {
    return {
      sign_in: t('Sign in to your Skipi account first.', 'Сначала войдите в аккаунт Skipi.'),
      offline: t('No connection.', 'Нет связи.'),
      file_type_unsupported: t('This type of file is not taken.', 'Такой файл не принимается.'),
      file_too_large: t('Too large: up to 11 MB.', 'Слишком большой: до 11 МБ.'),
      file_unreadable: t('The file does not open — is it damaged?', 'Файл не открывается — возможно, повреждён.'),
      vessel_full: t('The vessel has too many files.', 'У судна слишком много файлов.'),
      not_latest: t('A newer revision is already there.', 'Уже есть более новая редакция.'),
      not_checked_in: t('You are no longer checked in on this vessel.', 'Вы больше не зачекинены на этом судне.')
    }[code] || t('Did not go through.', 'Не прошла.');
  }
  function fail(err) {
    var code = errCode(err), wasAbsent = !!state.absentSent;
    state.absentSent = false;
    if (code === 'sign_in') toast(t('Sign in to your Skipi account first.', 'Сначала войдите в аккаунт Skipi.'), 'warn');
    else if (code === 'offline') toast(t('No connection. Try again later.', 'Нет связи. Повторите позже.'), 'warn');
    else if (code === 'already_checked_in') { toast(t('You are already checked in on another vessel.', 'Вы уже зачекинены на другом судне.'), 'warn'); load(); }
    else if (code === 'not_checked_in') { toast(t('You are no longer checked in on this vessel.', 'Вы больше не зачекинены на этом судне.'), 'warn'); load(); }
    else if (code === 'bad_imo') toast(t('This IMO number is not valid.', 'Номер ИМО неверный.'), 'warn');
    else if (code === 'name_required') toast(t('Enter the vessel name.', 'Введите название судна.'), 'warn');
    else if (code === 'bad_text') toast(t('Write the notice text first.', 'Сначала напишите текст объявления.'), 'warn');
    else if (code === 'not_found' && wasAbsent) { toast(t('This person is no longer on the list.', 'Этого человека уже нет в списке.'), 'warn'); load(); }
    else if (code === 'own_notice' || code === 'own_item' || code === 'own_mark') toast(t('This is your own.', 'Это ваше собственное.'), 'warn');
    else if (code === 'not_author') toast(t('Only the seafarer who opened the case can do this.', 'Это может только тот, кто открыл кейс.'), 'warn');
    else if (code === 'not_latest') toast(t('A newer revision of this file is already there.', 'У этого файла уже есть более новая редакция.'), 'warn');
    else if (code === 'rights_required') toast(t('Tick that you may pass the files to the next crews.', 'Отметьте, что вправе передать файлы следующим экипажам.'), 'warn');
    else if (code === 'file_type_unsupported') toast(t('This type of file is not taken: PDF, photo, Excel, Word, CSV or text.', 'Такой файл не принимается: PDF, фото, Excel, Word, CSV или текст.'), 'warn');
    else if (code === 'file_too_large') toast(t('The file is too large: up to 11 MB.', 'Файл слишком большой: до 11 МБ.'), 'warn');
    else if (code === 'file_unreadable') toast(t('The file could not be read — is it damaged?', 'Файл не читается — возможно, он повреждён.'), 'warn');
    else if (code === 'vessel_full') toast(t('The vessel has too many files. Remove old ones first.', 'У судна слишком много файлов. Сначала уберите старые.'), 'warn');
    else if (code === 'case_is_history') toast(t('A case older than a day stays in the vessel\'s history.', 'Кейс старше суток остаётся в истории судна.'), 'warn');
    else if (code === 'bad_title') toast(t('Write a short title.', 'Напишите короткий заголовок.'), 'warn');
    else if (code === 'not_found') { toast(t('It is no longer there.', 'Этого уже нет.'), 'warn'); }
    else toast(t('Could not complete. Try again.', 'Не получилось. Повторите.'), 'error');
  }
  function call(method, args, done) {
    if (state.busy) return;
    state.busy = true; rerender();
    api(method, args).then(function (res) {
      state.busy = false; done(res || {}); rerender();
    }, function (err) { state.busy = false; fail(err); rerender(); });
  }

  // ---- screens ------------------------------------------------------------
  function btn(label, action, opts) {
    opts = opts || {};
    return '<button type="button" class="svm-btn' + (opts.primary ? ' svm-primary' : '') + '"' + (opts.qa ? ' data-qa="' + opts.qa + '"' : '')
      + (state.busy || opts.disabled ? ' disabled' : '') + ' onclick="SkipiVessel.' + action + '">' + esc(label) + '</button>';
  }
  function introHtml() {
    return '<div class="svm-title">' + esc(t('My Vessel', 'Моё судно')) + '</div>'
      + '<div class="svm-sub">' + esc(t(
        'Check in on the vessel you are on. The vessel is the crew\'s shared space: everyone checked in sees each other and the notice board.',
        'Зачекиньтесь на судне, на котором вы сейчас. Судно — общее пространство экипажа: все, кто зачекинен, видят друг друга и доску объявлений.')) + '</div>';
  }
  function outHtml() {
    var h = '<div class="svm-card" data-qa="vessel-checkin">' + introHtml();
    var f = state.found;
    if (!f) {
      h += '<label class="svm-label" for="svm-imo">' + esc(t('IMO number of the vessel', 'Номер ИМО судна')) + '</label>'
        + '<input id="svm-imo" class="svm-input" data-qa="vessel-imo" type="text" inputmode="numeric" autocomplete="off" maxlength="12" placeholder="'
        + esc(t('7 digits, e.g. 9074729', '7 цифр, например 9074729')) + '" value="' + esc(state.imo) + '" oninput="SkipiVessel.imo(this.value)" onkeydown="if(event.key===\'Enter\'){SkipiVessel.find();}">'
        + (state.imoError ? '<div class="svm-err" data-qa="vessel-imo-error">' + esc(state.imoError) + '</div>' : '')
        + '<div class="svm-actions">' + btn(t('Find the vessel', 'Найти судно'), 'find()', { primary: true, qa: 'vessel-find' }) + '</div>'
        + '<div class="svm-hint">' + esc(t('The IMO number is on the ship\'s certificates and on the superstructure. One vessel — one number.', 'Номер ИМО есть в судовых документах и на надстройке. Одно судно — один номер.')) + '</div>';
      return h + '</div>';
    }
    h += '<div class="svm-vessel" data-qa="vessel-found">';
    if (f.name) {
      h += '<div class="svm-vessel-name">' + esc(f.name) + '</div><div class="svm-vessel-meta">IMO ' + esc(f.imo) + '</div>';
    } else {
      h += '<div class="svm-vessel-meta">IMO ' + esc(f.imo) + '</div>'
        + '<div class="svm-sub">' + esc(t('This vessel is not in Skipi yet. Name it — the whole crew will see the name.', 'Этого судна в Skipi ещё нет. Назовите его — название увидит весь экипаж.')) + '</div>'
        + '<input id="svm-name" class="svm-input" data-qa="vessel-name" type="text" autocomplete="off" maxlength="' + NAME_MAX + '" placeholder="'
        + esc(t('Vessel name', 'Название судна')) + '" value="' + esc(state.name) + '" oninput="SkipiVessel.name(this.value)">';
    }
    h += '<div class="svm-vessel-meta" data-qa="vessel-aboard-count">' + esc(f.crew_count > 0
      ? t('Checked in now: ' + f.crew_count, 'Сейчас зачекинено: ' + f.crew_count)
      : t('Nobody is checked in yet — you will be the first.', 'Пока никто не зачекинен — вы будете первым.')) + '</div></div>'
      + '<div class="svm-hint">' + esc(t('The crew of this vessel will see your name and rank from your profile. Nothing else is shared.', 'Экипаж этого судна увидит ваши имя и должность из профиля. Больше ничего не передаётся.')) + '</div>'
      + '<div class="svm-actions">' + btn(t('Check in', 'Зачекиниться'), 'checkIn()', { primary: true, qa: 'vessel-checkin-go' })
      + btn(t('Another number', 'Другой номер'), 'reset()', { qa: 'vessel-reset' }) + '</div>';
    return h + '</div>';
  }
  // 0.2.9 (the owner's assignment, agents-cases issue 24): «Not on board». A seafarer checked in marks that another crew
  // member is not on board; the first mark changes nothing, the mark of a second seafarer removes that check-in — the server
  // counts. The control stands only where it can work: three or more aboard, a home that gives `api.absent`, a record with a key.
  function crewKey(c) { var id = String((c && c.id) || ''); return /^[0-9a-f]{16}$/.test(id) ? id : ''; }
  function canMarkAbsent(crew) { return crew.length >= 3 && !!deps.api && typeof deps.api.absent === 'function'; }
  function crewHtml(crew) {
    var h = '<div class="svm-card" data-qa="vessel-crew"><div class="svm-block-title">' + esc(t('Crew aboard · ' + crew.length, 'Экипаж на борту · ' + crew.length)) + '</div>';
    var can = canMarkAbsent(crew);
    crew.forEach(function (c) {
      var id = can && !c.me ? crewKey(c) : '';
      h += '<div class="svm-person"><div class="svm-person-main"><span class="svm-person-name">' + esc(who(c)) + '</span>'
        + (c.me ? '<span class="svm-you">' + esc(t('you', 'вы')) + '</span>' : '')
        + (id && !c.absent_mine ? '<button type="button" class="svm-link svm-absent" data-qa="vessel-absent-' + id + '"' + (state.busy ? ' disabled' : '') + ' onclick="SkipiVessel.askAbsent(\'' + id + '\')">' + esc(t('Not on board', 'Нет на борту')) + '</button>' : '') + '</div>'
        + '<div class="svm-person-sub">' + esc([c.rank, c.since ? t('since ', 'с ') + whenText(c.since) : ''].filter(Boolean).join(' · ')) + '</div>';
      if (id && c.absent_mine) h += '<div class="svm-hint" data-qa="vessel-absent-mine-' + id + '">' + esc(t('You marked: not on board. The check-in is removed when one more crew member marks the same.', 'Вы отметили: нет на борту. Чекин снимется, когда то же отметит ещё один член экипажа.')) + '</div>';
      if (id && !c.absent_mine && state.absentAsk === id) {
        h += '<div class="svm-hint" data-qa="vessel-absent-ask">' + esc(t('Mark that ' + who(c) + ' is not on board? When two crew members mark the same person, Skipi removes that check-in.',
          'Отметить, что ' + who(c) + ' нет на борту? Когда одного человека отметят двое членов экипажа, Skipi снимет его чекин.')) + '</div>'
          + '<div class="svm-actions">' + btn(t('Yes, not on board', 'Да, нет на борту'), 'absent()', { primary: true, qa: 'vessel-absent-yes' }) + btn(t('Cancel', 'Отмена'), "askAbsent('')", { qa: 'vessel-absent-no' }) + '</div>';
      }
      h += '</div>';
    });
    return h + '</div>';
  }
  function noticeHtml(n) {
    var h = '<div class="svm-notice" data-qa="vessel-notice-' + esc(n.id) + '"><div class="svm-notice-head"><span class="svm-notice-by">'
      + esc([who(n), n.rank].filter(Boolean).join(' · ')) + '</span><span class="svm-notice-date">' + esc(whenText(n.created_at)) + '</span></div>';
    h += n.hidden
      ? '<div class="svm-hint">' + esc(t('The text was hidden after a report.', 'Текст скрыт по жалобе.')) + '</div>'
      : '<div class="svm-notice-text">' + esc(n.text) + '</div>';
    if (n.mine) h += '<button type="button" class="svm-link" data-qa="vessel-notice-delete"' + (state.busy ? ' disabled' : '') + ' onclick="SkipiVessel.remove(' + Number(n.id) + ')">' + esc(t('Delete', 'Удалить')) + '</button>';
    else if (state.reported[n.id]) h += '<div class="svm-hint">' + esc(t('Reported. Thank you.', 'Жалоба отправлена. Спасибо.')) + '</div>';
    else if (!n.hidden) h += '<button type="button" class="svm-link" data-qa="vessel-notice-report"' + (state.busy ? ' disabled' : '') + ' onclick="SkipiVessel.report(' + Number(n.id) + ')">' + esc(t('Report', 'Пожаловаться')) + '</button>';
    return h + '</div>';
  }
  function boardHtml(sp) {
    var list = (sp.notices || []).concat(state.extra);
    var h = '<div class="svm-card" data-qa="vessel-board"><div class="svm-block-title">' + esc(t('Notice board', 'Доска объявлений')) + '</div>'
      + '<textarea id="svm-text" class="svm-input svm-text" data-qa="vessel-notice-text" rows="3" maxlength="' + TEXT_MAX + '" placeholder="'
      + esc(t('A notice for everyone aboard', 'Объявление для всех на борту')) + '" oninput="SkipiVessel.text(this.value)">' + esc(state.text) + '</textarea>'
      + '<div class="svm-actions">' + btn(t('Post', 'Опубликовать'), 'post()', { primary: true, qa: 'vessel-notice-post' })
      + btn(t('Refresh', 'Обновить'), 'refresh()', { qa: 'vessel-refresh' }) + '</div>'
      + '<div class="svm-hint">' + esc(t('Seen at once by everyone checked in on this vessel, with your name and rank.', 'Сразу видно всем, кто зачекинен на этом судне, с вашими именем и должностью.')) + '</div>';
    if (!list.length) h += '<div class="svm-note" data-qa="vessel-board-empty">' + esc(t('No notices yet.', 'Объявлений пока нет.')) + '</div>';
    list.forEach(function (n) { h += noticeHtml(n); });
    if (state.more) h += '<div class="svm-actions">' + btn(t('Show earlier', 'Показать ранее'), 'more()', { qa: 'vessel-more' }) + '</div>';
    return h + '</div>';
  }
  // ---- 0.2.0: cases, handover notes, files ----------------------------------
  function dateText(iso) { return String(iso || '').slice(0, 10); }
  function sizeText(n) { n = Number(n) || 0; return n >= 1048576 ? (n / 1048576).toFixed(1) + t(' MB', ' МБ') : Math.max(1, Math.round(n / 1024)) + t(' KB', ' КБ'); }
  function tabLabel(id) {
    return { crew: t('Crew', 'Экипаж'), cases: t('Cases', 'Кейсы'), files: t('Files', 'Файлы'), board: t('Board', 'Доска') }[id];
  }
  function tabsHtml() {
    return '<div class="svm-tabs sk-rail" role="tablist" data-qa="vessel-tabs">' + TABS.map(function (id) {
      return '<button type="button" role="tab" class="svm-tab sk-rail-tab' + (state.tab === id ? ' svm-tab-on' : '') + '" data-qa="vessel-tab-' + id + '"'
        + ' aria-selected="' + (state.tab === id) + '" onclick="SkipiVessel.tab(\'' + id + '\')">' + esc(tabLabel(id)) + '</button>';
    }).join('') + '</div>';
  }
  // 0.2.5: Drawings · Manuals · Documents — the second rail, right under the first one, while Files is open
  function fileTabLabel(id) {
    return { drawings: t('Drawings', 'Чертежи'), manuals: t('Manuals', 'Руководства'), documents: t('Documents', 'Документы') }[id];
  }
  function fileTabsHtml() {
    return '<div class="svm-tabs svm-subtabs sk-rail" role="tablist" data-qa="vessel-file-tabs">' + FILE_TABS.map(function (id) {
      return '<button type="button" role="tab" class="svm-tab sk-rail-tab' + (state.fileTab === id ? ' svm-tab-on' : '') + '" data-qa="vessel-file-tab-' + id + '"'
        + ' aria-selected="' + (state.fileTab === id) + '" onclick="SkipiVessel.fileTab(\'' + id + '\')">' + esc(fileTabLabel(id)) + '</button>';
    }).join('') + '</div>';
  }
  // A file of a section from before 0.2.5 (Ship particulars, Tank capacities, Certificates …) belongs to Documents.
  function fileTabOf(f) {
    var s = String((f && f.section) || '').trim().toLowerCase();
    return s === 'drawings' ? 'drawings' : s === 'manuals' ? 'manuals' : 'documents';
  }
  // case 929 (owner 21.12.2026, iPhone): the box and the main button stay in sight; the longer words open on a tap
  function rightsHtml() {
    return '<div class="svm-rights"><label class="svm-check" data-qa="vessel-rights"><input type="checkbox"' + (state.rights ? ' checked' : '') + ' onchange="SkipiVessel.rights(this.checked)"> <span>'
      + esc(t('I may pass these files to the next crews of this vessel and I am responsible for what I upload.',
        'Я вправе передать эти файлы следующим экипажам судна и отвечаю за то, что загружаю.'))
      + '</span></label><details class="svm-more" data-qa="vessel-rights-more"><summary>' + esc(t('Who sees what', 'Кто что видит')) + '</summary><div class="svm-hint">'
      + esc(t('Others do not see who uploaded them — not the crew, the company or an AI assistant; Skipi knows, so that you can remove your own file and a complaint can be looked into. The text of PDF files and tables is open to your AI assistant through Skipi; a photo or a scan goes to it as it is — Skipi does not read it.',
        'Другие не видят, кто загрузил, — ни экипаж, ни компания, ни ИИ-ассистент; Skipi знает — чтобы вы могли убрать своё и чтобы разобрать жалобу. Текст PDF и таблиц открыт вашему ИИ-ассистенту через Skipi; фото и сканы уходят к нему как есть — Skipi их не распознаёт.'))
      + '</div></details></div>';
  }
  // case 929: where each picked file is — waiting, going up (with the seconds), saved, or not uploaded and why
  function stageStateHtml(f, i) {
    if (!f.status) return '';
    var label = f.status === 'waiting' ? t('Waiting', 'Ждёт очереди')
      : f.status === 'sending' ? t('Uploading… ', 'Загружается… ') + Math.max(0, Math.round((now() - f.startedAt) / 1000)) + t(' s', ' с')
        : f.status === 'saved' ? t('Saved ✓', 'Сохранён ✓') : t('Not uploaded: ', 'Не загружен: ') + fileErrorText(f.error);
    var h = '<span class="svm-state svm-state-' + f.status + '" data-qa="vessel-stage-state-' + i + '" role="status">' + esc(label) + '</span>';
    if (f.status === 'error' && !state.busy) h += '<button type="button" class="svm-link" data-qa="vessel-stage-retry-' + i + '" onclick="SkipiVessel.retry(' + i + ')">' + esc(t('Try again', 'Повторить')) + '</button>';
    return h;
  }
  function now() { return Date.now(); }
  // Files picked for a new case, an update, the vessel's Files or a new revision: name, title, date (the section is the second rail).
  function stagedHtml(forFiles) {
    var list = state.staged || [];
    if (!list.length) return '';
    var h = '<div class="svm-staged" data-qa="vessel-staged">';
    list.forEach(function (f, i) {
      var open = !f.status || f.status === 'error';
      h += '<div class="svm-stage' + (open ? '' : ' svm-stage-going') + '" data-qa="vessel-stage-' + i + '"><div class="svm-stage-head"><span class="svm-stage-name">' + esc(f.name) + '</span><span class="svm-stage-size">' + esc(sizeText(f.size)) + '</span>'
        + stageStateHtml(f, i) + '</div>';
      if (open && !state.busy) {
        h += '<label class="svm-field"><span>' + esc(t('Title', 'Заголовок')) + '</span><input class="svm-input" data-qa="vessel-stage-title" maxlength="' + TITLE_MAX + '" value="' + esc(f.title) + '" oninput="SkipiVessel.stage(' + i + ',\'title\',this.value)"></label>';
        if (forFiles && !state.revisionOf) {
          h += '<label class="svm-field"><span>' + esc(t('Date of the document', 'Дата документа')) + '</span><input class="svm-input" type="date" data-qa="vessel-stage-date" value="' + esc(f.docDate) + '" onchange="SkipiVessel.stage(' + i + ',\'docDate\',this.value)"></label>';
        }
        h += '<button type="button" class="svm-link" onclick="SkipiVessel.unstage(' + i + ')">' + esc(t('Take out', 'Убрать')) + '</button>';
      }
      h += '</div>';
    });
    return h + rightsHtml() + '</div>';
  }
  function pickButton(target, label) {
    return '<button type="button" class="svm-btn" data-qa="vessel-pick-' + target + '"' + (state.busy ? ' disabled' : '') + ' onclick="SkipiVessel.pick(\'' + target + '\')">' + esc(label) + '</button>';
  }
  // Case 863 (owner 17.12.2026): the handshake with the file's trust is the one way into its rating — a button; the «Rate»
  // link in the row of actions is gone. A file that still waits for its uploader's decision is not rated: there it is a mark.
  function trustHtml(f) {
    var tr = f.trust || { sum: 0, count: 0, mine: 0, notes: [] };
    var tag = f.pending ? 'span' : 'button', label = t('Crew trust in this file', 'Доверие экипажа к файлу');
    var h = '<' + tag + (f.pending ? '' : ' type="button" onclick="SkipiVessel.rate(' + Number(f.id) + ')" aria-label="' + esc(label + ': ' + (tr.sum > 0 ? '+' : '') + tr.sum + t('. Rate', '. Оценить')) + '"')
      + ' class="svm-trust' + (tr.sum < 0 ? ' svm-trust-low' : tr.sum > 0 ? ' svm-trust-high' : '') + '" data-qa="vessel-trust-' + f.id + '" title="' + esc(label) + '">'
      + HANDSHAKE + (tr.sum > 0 ? '+' : '') + esc(tr.sum) + (tr.count ? ' · ' + esc(tr.count) : '') + '</' + tag + '>';
    return h;
  }
  function ratingHtml(f) {
    var r = state.rating;
    if (!r || r.id !== f.id) return '';
    var h = '<div class="svm-rate" data-qa="vessel-rate"><div class="svm-hint">' + esc(t('How far can the crew trust this file? −3: wrong, do not rely on it · +3: checked and correct · 0: no rating.',
      'Насколько экипаж может доверять этому файлу? −3: неверно, не опираться · +3: проверено, верно · 0: без оценки.')) + '</div><div class="svm-scale">';
    [-3, -2, -1, 0, 1, 2, 3].forEach(function (s) {
      h += '<button type="button" class="svm-score' + (r.score === s ? ' svm-score-on' : '') + '" data-qa="vessel-score-' + s + '" onclick="SkipiVessel.score(' + s + ')">' + (s > 0 ? '+' : s < 0 ? '−' : '') + Math.abs(s) + '</button>';
    });
    h += '</div><input class="svm-input" data-qa="vessel-rate-comment" maxlength="500" value="' + esc(r.comment) + '" placeholder="'
      + esc(r.score === 3 || r.score === -3 ? t('Why? Say what is wrong or what you checked', 'Почему? Что неверно или что вы проверили') : t('A note (optional)', 'Пояснение (необязательно)'))
      + '" oninput="SkipiVessel.comment(this.value)"><div class="svm-actions">' + btn(t('Save', 'Сохранить'), 'saveRating()', { primary: true, qa: 'vessel-rate-save' })
      + btn(t('Cancel', 'Отмена'), 'rate(null)', { qa: 'vessel-rate-cancel' }) + '</div></div>';
    return h;
  }
  function fileHtml(f, inCase) {
    var meta = [String(f.ext || '').toUpperCase(), f.doc_date ? t('dated ', 'от ') + f.doc_date : t('uploaded ', 'загружен ') + dateText(f.uploaded_at), sizeText(f.size)];
    if (f.revision > 1) meta.push(t('revision ', 'редакция ') + f.revision);
    if (f.text_state === 'failed') meta.push(t('text not read', 'текст не прочитан'));
    if (f.text_state === 'picture') meta.push(t('photo or scan', 'фото или скан'));
    var h = '<div class="svm-file" data-qa="vessel-file-' + f.id + '"><div class="svm-file-head"><button type="button" class="svm-file-title" onclick="SkipiVessel.open(' + Number(f.id) + ')">' + esc(f.title) + '</button>'
      + (f.mine ? '<span class="svm-you">' + esc(t('yours', 'ваш')) + '</span>' : '') + trustHtml(f) + '</div>'
      + '<div class="svm-file-meta">' + esc(meta.join(' · ')) + '</div>';
    if (f.pending) {
      h += '<div class="svm-warn" data-qa="vessel-file-pending">' + esc(t('Your surname is in this file, so the crew does not see it yet:', 'В файле есть ваша фамилия, поэтому экипаж его пока не видит:'))
        + (f.author_hint ? ' «' + esc(f.author_hint) + '»' : '') + '</div><div class="svm-actions">' + btn(t('Pass it anyway', 'Всё равно передать'), 'publish(' + Number(f.id) + ')', { qa: 'vessel-file-publish' })
        + btn(t('Remove', 'Убрать'), 'removeFile(' + Number(f.id) + ')', { qa: 'vessel-file-remove' }) + '</div>';
      return h + '</div>';
    }
    var notes = (f.trust && f.trust.notes) || [];
    notes.slice(0, 2).forEach(function (n) { h += '<div class="svm-hint">' + (n.score > 0 ? '+' : '−') + Math.abs(n.score) + ' · ' + esc(n.comment) + '</div>'; });
    h += '<div class="svm-file-actions"><button type="button" class="svm-link" data-qa="vessel-file-open" onclick="SkipiVessel.open(' + Number(f.id) + ')">' + esc(t('Open', 'Открыть')) + '</button>';
    if (!inCase) h += '<button type="button" class="svm-link" data-qa="vessel-file-revise" onclick="SkipiVessel.pick(\'revision\',' + Number(f.id) + ')">' + esc(t('New revision', 'Новая редакция')) + '</button>';
    if (f.mine) {
      h += state.confirm === 'file' + f.id
        ? '<button type="button" class="svm-link svm-danger" data-qa="vessel-file-remove-yes" onclick="SkipiVessel.removeFile(' + Number(f.id) + ')">' + esc(t('Yes, remove', 'Да, убрать')) + '</button>'
        : '<button type="button" class="svm-link" data-qa="vessel-file-remove" onclick="SkipiVessel.ask(\'file' + Number(f.id) + '\')">' + esc(t('Remove', 'Убрать')) + '</button>';
    } else if (state.reportedItems['file' + f.id]) {
      h += '<span class="svm-hint">' + esc(t('Reported. Thank you.', 'Жалоба отправлена. Спасибо.')) + '</span>';
    } else {
      h += '<button type="button" class="svm-link" data-qa="vessel-file-report" onclick="SkipiVessel.reportItem(\'file\',' + Number(f.id) + ')">' + esc(t('Report', 'Пожаловаться')) + '</button>';
    }
    return h + '</div>' + ratingHtml(f) + '</div>';
  }
  function filesHtml() {
    var tab = state.fileTab, own = FILE_SECTION[tab];
    var about = {
      drawings: t('General arrangement, capacity and tank drawings, piping diagrams — for everyone checked in on this vessel, now and later.',
        'General arrangement, чертежи вместимости и танков, схемы трубопроводов — для всех, кто зачекинен на этом судне, сейчас и потом.'),
      manuals: t('Manuals of the machinery and equipment aboard — for everyone checked in on this vessel, now and later.',
        'Руководства по механизмам и оборудованию на борту — для всех, кто зачекинен на этом судне, сейчас и потом.'),
      documents: t('Ship particulars, capacity tables, certificates — for everyone checked in on this vessel, now and later.',
        'Ship particulars, таблицы вместимости, сертификаты — для всех, кто зачекинен на этом судне, сейчас и потом.')
    }[tab];
    // the name of the section is on the rail right above — the card does not repeat it
    var h = '<div class="svm-card" data-qa="vessel-files"><div class="svm-sub">' + esc(about + ' ' + t('Claude and ChatGPT with Skipi read them for you.', 'Claude и ChatGPT со Skipi читают их для вас.')) + '</div>';
    if (state.stageFor === 'files' || state.stageFor === 'revision') {
      var going = state.stageFor === 'revision' ? t('Upload', 'Загрузить') : t('Upload to ', 'Загрузить в ') + fileTabLabel(tab);
      h += (state.stageFor === 'revision' ? '<div class="svm-hint">' + esc(t('The new revision replaces the file in the list; the earlier one stays in its history.', 'Новая редакция заменит файл в списке, прежняя останется в его истории.')) + '</div>' : '')
        + stagedHtml(true) + '<div class="svm-actions">' + btn(state.uploading ? t('Uploading ', 'Загружаю ') + state.uploading : going, 'upload()', { primary: true, qa: 'vessel-upload-go', disabled: !(state.staged || []).length })
        + btn(t('Cancel', 'Отмена'), 'cancelStage()', { qa: 'vessel-upload-cancel' })
        // case 862 (owner 17.12.2026, iPhone): while a file goes up, a turning mark stands next to «Uploading 1/1»
        + (state.uploading ? '<span class="svm-spin" data-qa="vessel-upload-spin" role="status" aria-label="' + esc(t('Uploading', 'Загружаю')) + '"></span>' : '') + '</div>';
    } else {
      h += '<div class="svm-actions">' + pickButton('files', { drawings: t('Upload drawings', 'Загрузить чертежи'), manuals: t('Upload manuals', 'Загрузить руководства'), documents: t('Upload documents', 'Загрузить документы') }[tab]) + '</div>';
    }
    if (state.files === null) return h + '<div class="svm-note">' + esc(t('Loading…', 'Загружаю…')) + '</div></div>';
    var list = state.files.filter(function (f) { return fileTabOf(f) === tab; });
    if (!list.length) return h + '<div class="svm-note" data-qa="vessel-files-empty">' + esc(t('Nothing here yet. What you upload stays with the vessel for every next crew.', 'Здесь пока пусто. То, что вы загрузите, останется судну для каждого следующего экипажа.')) + '</div></div>';
    // the section of the rail first, without a heading; older sections after it, each under its own heading
    list = list.filter(function (f) { return f.section === own; }).concat(list.filter(function (f) { return f.section !== own; }));
    var section = own;
    list.forEach(function (f) {
      if (f.section !== section) { section = f.section; h += '<div class="svm-section" data-qa="vessel-section">' + esc(section) + '</div>'; }
      h += fileHtml(f, false);
    });
    return h + '</div>';
  }
  function caseRowHtml(c) {
    var pill = c.kind === 'handover' ? t('Handover', 'Handover') : c.status === 'closed' ? t('Closed', 'Закрыт') : t('Open', 'Открыт');
    return '<button type="button" class="svm-case" data-qa="vessel-case-' + c.id + '" onclick="SkipiVessel.openCase(' + Number(c.id) + ')">'
      + '<span class="svm-case-head"><span class="svm-case-title">' + esc(c.title) + '</span><span class="svm-tag svm-tag-' + esc(c.kind === 'handover' ? 'handover' : c.status) + '">' + esc(pill) + '</span></span>'
      + '<span class="svm-file-meta">' + esc([t('opened ', 'открыт ') + dateText(c.opened_at), c.entries > 1 ? t('updates: ', 'обновлений: ') + (c.entries - 1) : '', c.files ? t('files: ', 'файлов: ') + c.files : '', c.mine ? t('yours', 'ваш') : ''].filter(Boolean).join(' · ')) + '</span></button>';
  }
  function composerHtml() {
    var c = state.composer, handover = c.kind === 'handover';
    return '<div class="svm-compose" data-qa="vessel-compose">'
      + (handover ? '<div class="svm-sub">' + esc(t('The state of things and the known problems on the handover date — for the next crew. Attach tables, drawings, anything that helps.', 'Состояние дел и известные проблемы на дату передачи — для следующего экипажа. Приложите таблицы, чертежи, всё, что поможет.')) + '</div>'
        : '<input id="svm-case-title" class="svm-input" data-qa="vessel-case-title" maxlength="' + TITLE_MAX + '" value="' + esc(c.title) + '" placeholder="' + esc(t('What is the problem? A short title', 'В чём проблема? Коротко')) + '" oninput="SkipiVessel.compose(\'title\',this.value)">')
      + '<textarea class="svm-input svm-text" data-qa="vessel-case-text" rows="4" maxlength="' + CASE_TEXT_MAX + '" placeholder="' + esc(handover ? t('Handover note', 'Заметка передачи') : t('What happened, what was done, what is left', 'Что случилось, что сделано, что осталось')) + '" oninput="SkipiVessel.compose(\'text\',this.value)">' + esc(c.text) + '</textarea>'
      + stagedHtml(false) + '<div class="svm-actions">' + btn(handover ? t('Leave the handover', 'Оставить handover') : t('Open the case', 'Открыть кейс'), 'saveCase()', { primary: true, qa: 'vessel-case-save' })
      + pickButton('compose', t('Attach files', 'Приложить файлы')) + btn(t('Cancel', 'Отмена'), 'closeComposer()', { qa: 'vessel-case-cancel' }) + '</div>'
      + '<div class="svm-hint">' + esc(t('The crew sees it without your name, and it stays with the vessel after you leave.', 'Экипаж видит это без вашего имени, и это остаётся судну после вашего схода.')) + '</div></div>';
  }
  function caseHtml(c) {
    var handover = c.kind === 'handover';
    var h = '<div class="svm-card" data-qa="vessel-case"><button type="button" class="svm-link" onclick="SkipiVessel.openCase(null)">‹ ' + esc(t('All cases', 'Все кейсы')) + '</button>'
      + '<div class="svm-head"><div class="svm-title">' + esc(c.title) + '</div><span class="svm-tag svm-tag-' + esc(handover ? 'handover' : c.status) + '">'
      + esc(handover ? 'Handover' : c.status === 'closed' ? t('Closed', 'Закрыт') : t('Open', 'Открыт')) + '</span></div>';
    (c.entries || []).forEach(function (e) {
      h += '<div class="svm-entry" data-qa="vessel-entry"><div class="svm-notice-head"><span class="svm-notice-date">' + esc(whenText(e.at)) + '</span>' + (e.mine ? '<span class="svm-you">' + esc(t('you', 'вы')) + '</span>' : '') + '</div>'
        + '<div class="svm-notice-text">' + esc(e.text) + '</div>';
      (e.files || []).forEach(function (f) { h += fileHtml(f, true); });
      h += '</div>';
    });
    if (c.mine) {
      {
        var u = state.update || { text: '' };
        h += '<textarea class="svm-input svm-text" data-qa="vessel-update-text" rows="3" maxlength="' + CASE_TEXT_MAX + '" placeholder="' + esc(handover ? t('Add to the note', 'Дополнить заметку') : t('An update: what was done, what changed', 'Обновление: что сделано, что изменилось')) + '" oninput="SkipiVessel.updateText(this.value)">' + esc(u.text) + '</textarea>'
          + (state.stageFor === 'update' ? stagedHtml(false) : '')
          + '<div class="svm-actions">' + btn(t('Add', 'Добавить'), 'addUpdate()', { primary: true, qa: 'vessel-update-save' }) + pickButton('update', t('Attach files', 'Приложить файлы'));
        if (!handover) h += c.status === 'closed' ? btn(t('Reopen', 'Открыть снова'), 'setStatus(\'open\')', { qa: 'vessel-case-reopen' }) : btn(t('Close the case', 'Закрыть кейс'), 'setStatus(\'closed\')', { qa: 'vessel-case-close' });
        h += '</div>';
      }
      if (Date.now() - new Date(/[zZ]$/.test(c.opened_at) ? c.opened_at : c.opened_at + 'Z').getTime() < 86400000) {
        h += state.confirm === 'case' + c.id
          ? '<div class="svm-actions">' + btn(t('Yes, take it back', 'Да, убрать'), 'deleteCase()', { qa: 'vessel-case-delete-yes' }) + btn(t('Keep', 'Оставить'), 'ask(null)', {}) + '</div>'
          : '<button type="button" class="svm-link" data-qa="vessel-case-delete" onclick="SkipiVessel.ask(\'case' + Number(c.id) + '\')">' + esc(t('Take it back (only on the first day)', 'Убрать (только в первые сутки)')) + '</button>';
      }
    } else if (state.reportedItems['case' + c.id]) {
      h += '<div class="svm-hint">' + esc(t('Reported. Thank you.', 'Жалоба отправлена. Спасибо.')) + '</div>';
    } else {
      h += '<button type="button" class="svm-link" data-qa="vessel-case-report" onclick="SkipiVessel.reportItem(\'case\',' + Number(c.id) + ')">' + esc(t('Report', 'Пожаловаться')) + '</button>';
    }
    return h + '</div>';
  }
  function casesHtml() {
    if (state.current) return caseHtml(state.current);
    var h = '<div class="svm-card" data-qa="vessel-cases"><div class="svm-block-title">' + esc(t('Cases of the vessel', 'Кейсы судна')) + '</div>'
      + '<div class="svm-sub">' + esc(t('A problem on board — opened by one seafarer, followed up by him, seen by the whole crew. Closed cases and handover notes stay as the vessel\'s history.',
        'Проблема на борту — её открывает и ведёт один моряк, видит весь экипаж. Закрытые кейсы и заметки передачи остаются историей судна.')) + '</div>';
    h += state.composer ? composerHtml() : '<div class="svm-actions">' + btn(t('New case', 'Новый кейс'), 'newCase(\'case\')', { primary: true, qa: 'vessel-case-new' })
      + btn(t('Leave a handover', 'Оставить handover'), 'newCase(\'handover\')', { qa: 'vessel-handover-new' }) + '</div>';
    if (state.cases === null) return h + '<div class="svm-note">' + esc(t('Loading…', 'Загружаю…')) + '</div></div>';
    if (!state.cases.length) return h + '<div class="svm-note" data-qa="vessel-cases-empty">' + esc(t('No cases yet.', 'Кейсов пока нет.')) + '</div></div>';
    state.cases.forEach(function (c) { h += caseRowHtml(c); });
    return h + '</div>';
  }
  // ---- 0.2.8: the scene and the tiles --------------------------------------
  var TILE_ICON = {
    crew: '<circle cx="9" cy="8" r="3.2"/><path d="M3 19c0-3.3 2.7-5.5 6-5.5s6 2.2 6 5.5"/><circle cx="17" cy="9" r="2.4"/><path d="M16.5 13.6c2.6.2 4.5 2 4.5 4.6"/>',
    cases: '<path d="M5 4h10l4 4v12H5z"/><path d="M9 11h6M9 15h6"/>',
    files: '<path d="M3 7h7l2 2h9v10H3z"/>',
    board: '<path d="M4 5h16v11H9l-5 4z"/>'
  };
  // The home draws the scene (its sea, the vessel's drawing, the figures) and answers with its own markup; a home without
  // deps.scene — or one that throws — simply has no scene, and the vessel still opens.
  function sceneHtml(sp) {
    var h = '';
    try {
      if (typeof deps.scene === 'function') {
        var crew = sp.crew || [], me = -1;
        crew.forEach(function (c, i) { if (c && c.me && me < 0) me = i; });
        h = String(deps.scene({ imo: String(sp.vessel.imo || ''), name: String(sp.vessel.name || ''), crew: crew.length, me: me }) || '');
      }
    } catch (e) { h = ''; }
    return h ? '<div class="svm-scene" data-qa="vessel-scene">' + h + '</div>' : '';
  }
  function tileCount(id, sp) {
    if (id === 'crew') return String((sp.crew || []).length);
    if (id === 'cases') {
      if (state.cases === null) return '';
      var open = state.cases.filter(function (c) { return c && !c.closed_at && c.status !== 'closed'; }).length;
      return open ? t(open + ' open', 'открыто: ' + open) : String(state.cases.length);
    }
    if (id === 'files') return state.files === null ? '' : String(state.files.length);
    var n = (sp.notices || []).length + state.extra.length;
    return n ? String(n) + (state.more ? '+' : '') : '0';
  }
  // Owner 28.12.2026: «экипаж чёрных человечков показывать в этой области» — the Crew tile holds one figure per person
  // checked in (up to CREW_FIGURES; beyond that the last place says how many more).
  var CREW_FIGURES = 8;
  function crewFiguresHtml(n) {
    var shown = n > CREW_FIGURES ? CREW_FIGURES - 1 : n, h = '<span class="svm-crew-figs" data-qa="vessel-crew-figures" data-n="' + n + '" aria-hidden="true">';
    for (var i = 0; i < shown; i++) h += '<svg class="svm-fig" viewBox="0 0 14 24"><circle cx="7" cy="5" r="4.2"/><path d="M1.5 23v-7.5a5.5 5.5 0 0 1 11 0V23z"/></svg>';
    if (n > shown) h += '<span class="svm-fig-more">+' + (n - shown) + '</span>';
    return h + '</span>';
  }
  // the counter that asks for attention stands in the accent: notices on the board, cases still open
  function tileHot(id, sp) {
    if (id === 'board') return (sp.notices || []).length + state.extra.length > 0;
    if (id === 'cases') return !!state.cases && state.cases.some(function (c) { return c && !c.closed_at && c.status !== 'closed'; });
    return false;
  }
  function tilesHtml(sp) {
    return '<div class="svm-tiles" data-qa="vessel-tiles">' + TABS.map(function (id) {
      return '<button type="button" class="svm-tile" data-qa="vessel-tile-' + id + '" onclick="SkipiVessel.tab(\'' + id + '\')">'
        + (id === 'crew' && (sp.crew || []).length ? crewFiguresHtml(sp.crew.length)
          : '<span class="svm-tile-chip" aria-hidden="true"><svg class="svm-tile-icon" viewBox="0 0 24 24">' + TILE_ICON[id] + '</svg></span>')
        + '<span class="svm-tile-row"><span class="svm-tile-name">' + esc(tabLabel(id)) + '</span>'
        + '<span class="svm-tile-count' + (tileHot(id, sp) ? ' svm-tile-hot' : '') + '" data-qa="vessel-tile-count-' + id + '">' + esc(tileCount(id, sp)) + '</span></span></button>';
    }).join('') + '</div>';
  }
  function leaveHtml() {
    var h = '<div class="svm-actions">';
    h += state.leaving
      ? btn(t('Yes, I signed off', 'Да, списался'), 'leave()', { primary: true, qa: 'vessel-leave-yes' }) + btn(t('Stay', 'Остаться'), 'askLeave(false)', { qa: 'vessel-leave-no' })
      : '<button type="button" class="svm-link svm-leave" data-qa="vessel-leave"' + (state.busy ? ' disabled' : '') + ' onclick="SkipiVessel.askLeave(true)">' + esc(t('I signed off', 'Я списался')) + '</button>';
    h += '</div>';
    if (state.leaving) h += '<div class="svm-hint">' + esc(t('After leaving you no longer see the crew, the board, the cases and the files. What you left stays with the vessel.', 'Сойдя с судна, вы перестанете видеть экипаж, доску, кейсы и файлы. То, что вы оставили, остаётся судну.')) + '</div>';
    return h;
  }
  function inHtml() {
    var sp = state.space, v = sp.vessel, name = v.name || 'IMO ' + v.imo, h;
    if (state.tab === 'home' || TABS.indexOf(state.tab) < 0) {
      h = '<div class="svm-hero" data-qa="vessel-space">' + sceneHtml(sp)
        + '<div class="svm-hero-text"><div class="svm-hero-imo">IMO ' + esc(v.imo) + '</div><div class="svm-title">' + esc(name) + '</div>'
        + '<div class="svm-hero-line" data-qa="vessel-hero-line">' + esc(t('aboard: ', 'на борту: ') + (sp.crew || []).length)
        + (sp.since ? ' · ' + esc(t('you since ', 'вы с ') + dayText(sp.since)) : '') + '</div>' + leaveHtml() + '</div></div>'
        + tilesHtml(sp);
    } else {
      h = '<button type="button" class="svm-back" data-qa="vessel-back" onclick="SkipiVessel.tab(\'home\')"><span aria-hidden="true">‹</span> ' + esc(name) + '</button>'
        + '<div data-qa="vessel-space">' + tabsHtml() + '</div>';
      if (state.tab === 'files') h += fileTabsHtml();
      if (state.tab === 'cases') h += casesHtml();
      else if (state.tab === 'files') h += filesHtml();
      else if (state.tab === 'board') h += boardHtml(sp);
      else h += crewHtml(sp.crew || []);
    }
    return h + '<input type="file" id="svm-file-input" multiple accept="' + ACCEPT + '" style="display:none" onchange="SkipiVessel.picked(this)">';
  }
  function html() {
    var body;
    if (state.view === 'loading') body = '<div class="svm-card"><div class="svm-note">' + esc(t('Loading…', 'Загружаю…')) + '</div></div>';
    else if (state.view === 'signin') body = '<div class="svm-card" data-qa="vessel-signin">' + introHtml() + '<div class="svm-note">' + esc(t('Sign in to your Skipi account to check in on a vessel.', 'Войдите в аккаунт Skipi, чтобы зачекиниться на судне.')) + '</div></div>';
    else if (state.view === 'offline') body = '<div class="svm-card" data-qa="vessel-offline">' + introHtml() + '<div class="svm-note">' + esc(t('The vessel space is not available right now. Check the connection.', 'Пространство судна сейчас недоступно. Проверьте связь.')) + '</div>'
      + '<div class="svm-actions">' + btn(t('Try again', 'Повторить'), 'reload()', { qa: 'vessel-retry' }) + '</div></div>';
    else if (state.view === 'in' && state.space) body = inHtml();
    else body = outHtml();
    return '<div class="svm-wrap" data-qa="vessel-module">' + body + '</div>';
  }
  function rerender() { if (root && root.isConnected !== false) root.innerHTML = html(); }

  var moduleApi = {
    version: VERSION,
    validImo: validImo,
    mount: function (container, d) {
      root = container; deps = d || {};
      if (state.view === 'signin' || state.view === 'offline') state.view = 'loading';
      rerender(); load();
    },
    reload: function () { state.view = 'loading'; rerender(); load(); },
    refresh: function () { call('me', [], function (res) { setSpace(res); }); },
    imo: function (v) { state.imo = String(v || '').slice(0, 12); state.imoError = ''; },
    name: function (v) { state.name = String(v || '').slice(0, NAME_MAX); },
    text: function (v) { state.text = String(v || '').slice(0, TEXT_MAX); },
    find: function () {
      var imo = imoDigits(state.imo);
      if (!validImo(imo)) {
        state.imoError = /^[0-9]{7}$/.test(imo)
          ? t('This is not a valid IMO number — check the digits.', 'Такого номера ИМО не бывает — проверьте цифры.')
          : t('An IMO number is seven digits.', 'Номер ИМО — семь цифр.');
        rerender(); return;
      }
      call('lookup', [imo], function (res) { state.found = { imo: imo, name: res.name || '', crew_count: Number(res.crew_count) || 0 }; state.name = ''; });
    },
    reset: function () { state.found = null; state.name = ''; state.imoError = ''; rerender(); },
    checkIn: function () {
      var f = state.found;
      if (!f) return;
      var name = f.name || state.name.replace(/\s+/g, ' ').trim();
      if (!name) { fail('name_required'); return; }
      call('checkIn', [f.imo, name], function (res) {
        setSpace(res); state.found = null; state.imo = ''; state.name = '';
        if (state.space) toast(t('Checked in.', 'Вы зачекинились.'), 'success');
      });
    },
    askLeave: function (on) { state.leaving = !!on; rerender(); },
    // 0.2.9: «Not on board» — asked once more, then sent; the answer is the vessel as it stands after the mark
    askAbsent: function (id) {
      var crew = (state.space && state.space.crew) || [], hit = crew.filter(function (c) { return !c.me && crewKey(c) && crewKey(c) === String(id || ''); })[0];
      state.absentAsk = hit && canMarkAbsent(crew) ? crewKey(hit) : ''; rerender();
    },
    absent: function () {
      var id = state.absentAsk, crew = (state.space && state.space.crew) || [], hit = crew.filter(function (c) { return crewKey(c) === id; })[0];
      if (!id || !hit) return;
      var name = who(hit);
      state.absentSent = true;
      call('absent', [id], function (res) {
        state.absentSent = false;
        var still = ((res && res.crew) || []).some(function (c) { return crewKey(c) === id; });
        setSpace(res);
        if (still) toast(t('Marked.', 'Отмечено.'), 'success');
        else toast(t('The check-in is removed: ' + name + '.', 'Чекин снят: ' + name + '.'), 'info');
      });
    },
    leave: function () {
      // 0.2.7 (owner 22-23.12.2026, case 970): signing off is the moment to say how the contract was - the home is told
      // which vessel was left and opens its review; a home without `afterLeave` gets the toast, as before.
      var left = state.space && state.space.vessel ? { imo: String(state.space.vessel.imo || ''), name: String(state.space.vessel.name || '') } : null;
      call('leave', [], function (res) {
        setSpace(res); state.text = ''; state.reported = {};
        var told = false;
        if (left && typeof deps.afterLeave === 'function') { try { deps.afterLeave(left); told = true; } catch (e) { told = false; } }
        if (!told) toast(t('You left the vessel.', 'Вы сошли с судна.'), 'info');
      });
    },
    post: function () {
      var text = state.text.trim();
      if (!text) { fail('bad_text'); return; }
      call('post', [text], function (res) {
        state.text = '';
        if (state.space) { state.space.notices = res.notices || []; state.extra = []; state.more = !!res.more; }
        toast(t('Notice posted.', 'Объявление опубликовано.'), 'success');
      });
    },
    remove: function (id) {
      call('remove', [id], function (res) {
        if (state.space) { state.space.notices = res.notices || []; state.extra = []; state.more = !!res.more; }
      });
    },
    report: function (id) { call('report', [id], function () { state.reported[id] = true; }); },
    more: function () {
      var have = state.space ? (state.space.notices || []).length + state.extra.length : 0;
      call('notices', [have], function (res) { state.extra = state.extra.concat(res.notices || []); state.more = !!res.more; });
    },
    // ---- 0.2.0 -------------------------------------------------------------
    tab: function (id) {
      if (id !== 'home' && TABS.indexOf(id) < 0) return;
      state.tab = id; state.rating = null; state.confirm = null; state.leaving = false;
      // 0.2.8: the lists were read once for the tiles; opening a section reads its list again — what stands there is fresh
      if (id === 'cases') loadCases();
      if (id === 'files') loadFiles();
      rerender();
    },
    // 0.2.5: Drawings · Manuals · Documents; files picked and not yet uploaded go with the tab
    fileTab: function (id) {
      if (FILE_TABS.indexOf(id) < 0) return;
      state.fileTab = id; state.rating = null; state.confirm = null;
      rerender();
    },
    rights: function (on) { state.rights = !!on; },
    // target: files (the vessel's Files) | revision (a new revision of file id) | compose (a new case) | update (an update of the open case)
    pick: function (target, id) {
      if (state.busy) return;
      if (state.stageFor !== target || target === 'revision') { state.staged = null; state.uploadExtra = null; }
      state.stageFor = target; state.revisionOf = target === 'revision' ? Number(id) : null;
      var input = (typeof document !== 'undefined' && document.getElementById) ? document.getElementById('svm-file-input') : null;
      if (input) { input.value = ''; input.multiple = target !== 'revision'; input.click(); }
      rerender();
    },
    picked: function (input) {
      var list = Array.prototype.slice.call((input && input.files) || []);
      if (state.stageFor === 'revision') list = list.slice(0, 1);
      var tooBig = list.filter(function (f) { return Number(f.size) > FILE_MAX; });
      if (tooBig.length) fail('file_too_large');
      list = list.filter(function (f) { return Number(f.size) <= FILE_MAX; });
      if (!list.length) { rerender(); return; }
      Promise.all(list.map(function (f) {
        return readFile(f).then(function (b64) {
          return { name: String(f.name || 'file'), size: Number(f.size) || 0, title: stemOf(f.name), docDate: '', dataBase64: b64 };
        });
      })).then(function (read) {
        state.staged = (state.staged || []).concat(read); rerender();
      }, function (err) { fail(err); rerender(); });
    },
    stage: function (i, key, value) {
      var f = (state.staged || [])[i];
      if (f && (key === 'title' || key === 'docDate')) f[key] = String(value || '').slice(0, TITLE_MAX);
    },
    unstage: function (i) { if (state.staged) { state.staged.splice(i, 1); if (!state.staged.length) state.staged = null; } rerender(); },
    cancelStage: function () { state.staged = null; state.stageFor = null; state.revisionOf = null; state.uploadExtra = null; rerender(); },
    // Several files go one after another; each shows where it is (case 929). The server saves the file as it is and reads
    // no photo or scan (case 928), so «saved» is the end of it. A file that did not go up stays with «Try again»; sent
    // again after a lost answer it is the same file on the server, not a second one.
    upload: function (extra) {
      var all = state.staged || [];
      var list = all.filter(function (f) { return f.status !== 'saved'; });
      if (!list.length || state.busy) return Promise.resolve([]);
      if (!state.rights) { fail('rights_required'); return Promise.resolve([]); }
      if (extra) state.uploadExtra = extra;
      extra = state.uploadExtra || null;
      // files of a case just opened go up under that case, where their state is seen
      if (extra && extra.caseId && state.stageFor === 'compose') state.stageFor = 'update';
      state.busy = true;
      list.forEach(function (f) { f.status = 'waiting'; f.error = null; });
      var done = [], i = 0;
      function next() {
        if (i >= list.length) return Promise.resolve();
        var f = list[i];
        f.status = 'sending'; f.startedAt = now();
        state.uploading = (i + 1) + '/' + list.length; rerender(); tick();
        // the section is the tab of the second rail at the moment of the upload; a case or a revision keeps its own (server)
        var body = { name: f.name, title: f.title, section: FILE_SECTION[state.fileTab], docDate: f.docDate || null, dataBase64: f.dataBase64, rights: true };
        if (state.revisionOf) body.revisionOf = state.revisionOf;
        if (extra && extra.caseId) { body.caseId = extra.caseId; body.entryId = extra.entryId || null; }
        return api('fileUpload', [body]).then(function (res) { f.status = 'saved'; f.file = res && res.file; done.push(f.file); i++; return next(); },
          function (err) { f.status = 'error'; f.error = errCode(err); i++; return next(); });
      }
      return next().then(function () {
        state.busy = false; state.uploading = '';
        var target = state.stageFor;
        var failed = all.filter(function (f) { return f.status === 'error'; });
        if (!failed.length) { state.staged = null; state.rights = false; state.stageFor = null; state.revisionOf = null; state.uploadExtra = null; }
        if ((target === 'files' || target === 'revision') && done.length) { state.files = null; loadFiles(); }
        var ok = done.filter(Boolean);
        if (failed.length) toast(t('Not uploaded: ', 'Не загружено: ') + failed.length + t('. Try again next to the file.', '. Повторите у файла.'), 'warn');
        else if (ok.length) toast(ok.some(function (f) { return f.pending; })
          ? t('Saved. One file waits for you: your surname is in it.', 'Сохранено. Один файл ждёт вас: в нём ваша фамилия.')
          : t('Saved: ', 'Сохранено: ') + ok.length, ok.some(function (f) { return f.pending; }) ? 'warn' : 'success');
        rerender();
        return ok;
      });
    },
    retry: function (i) {
      var f = (state.staged || [])[i];
      if (!f || f.status !== 'error' || state.busy) return Promise.resolve([]);
      return moduleApi.upload();
    },
    open: function (id) {
      return api('fileOpen', [Number(id)]).then(null, function (err) { fail(err); });
    },
    rate: function (id) {
      if (id === null || id === undefined) { state.rating = null; rerender(); return; }
      var f = findFile(Number(id));
      state.rating = { id: Number(id), score: f && f.trust ? f.trust.mine || 0 : 0, comment: (f && f.trust && f.trust.mine_comment) || '' };
      rerender();
    },
    score: function (s) { if (state.rating) { state.rating.score = Number(s); rerender(); } },
    comment: function (v) { if (state.rating) state.rating.comment = String(v || '').slice(0, 500); },
    saveRating: function () {
      var r = state.rating;
      if (!r) return;
      call('fileRate', [r.id, r.score, r.comment.trim()], function (res) {
        setTrust(r.id, res.trust); state.rating = null;
        toast(t('Your rating is saved.', 'Ваша оценка сохранена.'), 'success');
      });
    },
    publish: function (id) {
      call('filePublish', [Number(id)], function () { state.files = null; loadFiles(); if (state.current) refreshCase(); });
    },
    removeFile: function (id) {
      call('fileRemove', [Number(id)], function () { state.confirm = null; state.files = null; loadFiles(); if (state.current) refreshCase(); });
    },
    ask: function (key) { state.confirm = key || null; rerender(); },
    reportItem: function (kind, id) {
      call(kind === 'case' ? 'caseReport' : 'fileReport', [Number(id)], function () { state.reportedItems[kind + Number(id)] = true; });
    },
    openCase: function (id) {
      if (id === null || id === undefined) { state.current = null; state.update = null; state.stageFor = null; state.staged = null; rerender(); return; }
      call('caseGet', [Number(id)], function (res) { state.current = res.case || null; state.update = { text: '' }; });
    },
    newCase: function (kind) { state.composer = { kind: kind === 'handover' ? 'handover' : 'case', title: '', text: '' }; state.staged = null; state.stageFor = 'compose'; rerender(); },
    compose: function (key, value) { if (state.composer && (key === 'title' || key === 'text')) state.composer[key] = String(value || '').slice(0, key === 'title' ? TITLE_MAX : CASE_TEXT_MAX); },
    closeComposer: function () { state.composer = null; state.staged = null; state.stageFor = null; rerender(); },
    saveCase: function () {
      var c = state.composer;
      if (!c || state.busy) return;
      if (c.kind === 'case' && !c.title.trim()) { fail('bad_title'); return; }
      if (!c.text.trim()) { fail('bad_text'); return; }
      if ((state.staged || []).length && !state.rights) { fail('rights_required'); return; }
      call('caseOpen', [c.kind, c.title.trim(), c.text.trim()], function (res) {
        var made = res.case;
        state.composer = null; state.current = made || null; state.update = { text: '' };
        toast(c.kind === 'handover' ? t('The handover is left for the next crew.', 'Handover оставлен следующему экипажу.') : t('The case is open.', 'Кейс открыт.'), 'success');
        if (made && (state.staged || []).length) {
          moduleApi.upload({ caseId: made.id, entryId: made.entries && made.entries[0] && made.entries[0].id }).then(refreshCase);
        } else { state.staged = null; state.stageFor = null; }
        state.cases = null; loadCases();
      });
    },
    updateText: function (v) { if (!state.update) state.update = { text: '' }; state.update.text = String(v || '').slice(0, CASE_TEXT_MAX); },
    addUpdate: function () {
      var c = state.current, u = state.update || { text: '' };
      if (!c || state.busy) return;
      if (!u.text.trim()) { fail('bad_text'); return; }
      if ((state.staged || []).length && !state.rights) { fail('rights_required'); return; }
      call('caseAdd', [c.id, u.text.trim()], function (res) {
        state.current = res.case; state.update = { text: '' };
        var last = (res.case.entries || []).slice(-1)[0];
        if ((state.staged || []).length) moduleApi.upload({ caseId: c.id, entryId: last && last.id }).then(refreshCase);
        state.cases = null; loadCases();
      });
    },
    setStatus: function (status) {
      var c = state.current;
      if (!c) return;
      call('caseStatus', [c.id, status === 'closed' ? 'closed' : 'open'], function (res) { state.current = res.case; state.cases = null; loadCases(); });
    },
    deleteCase: function () {
      var c = state.current;
      if (!c) return;
      call('caseDelete', [c.id], function () { state.current = null; state.confirm = null; state.cases = null; loadCases(); });
    },
    // for tests
    _state: state,
    _html: html
  };
  // the seconds next to a file that is going up; the timer stops with the upload
  function tick() {
    if (!state.busy || typeof setTimeout !== 'function') return;
    setTimeout(function () { if (state.busy && state.uploading) { rerender(); tick(); } }, 1000);
  }
  function refreshCase() {
    if (!state.current) return;
    api('caseGet', [state.current.id]).then(function (res) { state.current = res.case || state.current; rerender(); }, function () {});
  }
  function findFile(id) {
    var all = (state.files || []).slice();
    if (state.current) (state.current.entries || []).forEach(function (e) { all = all.concat(e.files || []); });
    return all.filter(function (f) { return f.id === id; })[0] || null;
  }
  function setTrust(id, trust) {
    var f = findFile(id);
    if (f && trust) f.trust = trust;
  }
  global.SkipiVessel = moduleApi;
})(typeof window !== 'undefined' ? window : globalThis);

// @skipi/chartering — the chartering profile of Skipi: Bazar (board of cargo and open positions with matching)
// and the cargo book with freight requests.
//
// Owner, 27.11.2026 (case 280): «строим А, потом базар». A = one cargo, a freight request sent ship
// by ship, and a log of who was asked and what came back. A cargo and a ship make a pair; the pair
// moves: listed → request sent → quotation received → firm → fixed, or dropped.
//
// Classic script: window.SkipiChartering.mount(container, deps). The module never talks to the
// network and never holds a session: every request goes through deps.api, the letter is opened by
// deps.openMail (CONTRACT.md). All strings from the server are escaped here.
(function (global) {
  'use strict';

  var VERSION = '1.32.0';
  var STEPS = ['new', 'requested', 'quoted', 'firm', 'subs', 'fixed', 'dropped'];
  var EVENT_KINDS = ['quotation', 'counter', 'firm', 'subjects', 'extended', 'lifted', 'fixed', 'cancelled', 'dropped', 'relaunch', 'note'];
  var CARGO_FIELDS = ['own_ref', 'account', 'load_port', 'load_details', 'laycan_from', 'laycan_to', 'discharge_port',
    'discharge_details', 'cargo_name', 'qty_min', 'qty_max', 'unit', 'rates', 'terms', 'commission', 'freight_idea', 'enquiry', 'note',
    'load_area', 'discharge_area', 'source', 'contact_email', 'tags',
    'incoterms', 'hs_code', 'req_type', 'req_dwt_min', 'req_dwt_max', 'req_max_age', 'req_geared', 'status', 'starred', 'pus', 'deductible',
    'contract_form', 'tolerance', 'listed_at', 'req_capacity_min', 'req_loa_max', 'req_beam_max', 'req_draft_max', 'req_crane', 'req_ice', 'req_fit',
    'load_draft', 'load_air_draft', 'discharge_draft', 'discharge_air_draft',   // v1.5.1: what the ports allow
    'sf', 'sf_unit', 'sf_wog',   // v1.27 (case 682): the stowage factor of the cargo, its measure, «without guarantee»
    'laycan_note',   // v1.11 (case 332): the laycan as the source wrote it, kept beside the dates
    'laycan_windows',   // v1.32 (case 1023): two separate loading windows inside laycan_from … laycan_to
    'load_restrictions', 'discharge_restrictions', 'load_port2', 'discharge_port2',   // v1.5.2: other restrictions in words; a second port on each side
    'load_port2_mode', 'discharge_port2_mode'];   // v1.19 (case 752): the second port is «or» (either) or «then» (both, in turn)
  // What a ship may be fitted with or approved for; a cargo may require some of it.
  var FIT = [['open_hatch', 'Open hatch', 'Открытые люки'], ['box', 'Box-shaped holds', 'Ящичные трюмы'], ['grab', 'Grabs on board', 'Грейферы на борту'], ['vent', 'Hold ventilation', 'Вентиляция трюмов'],
    ['reefer', 'Reefer plugs', 'Рефрижераторные розетки'], ['imdg', 'Fitted for dangerous goods', 'Допуск к опасным грузам'], ['co2', 'CO2 in holds', 'Система CO2 в трюмах'], ['a60', 'A60 bulkhead', 'Переборка A60'],
    ['itf', 'ITF agreement', 'Договор ITF'], ['cement', 'Cement holes', 'Цементные лючки'], ['lakes', 'Great Lakes fitted', 'Для Великих озёр'], ['logs', 'Log fitted', 'Для леса'],
    ['aussie', 'Australia fitted', 'Для австралийских портов'], ['heavy', 'Strengthened for heavy cargo', 'Усилен под тяжёлые грузы'], ['scrubber', 'Scrubber', 'Скруббер']];
  var FIT_HINT = { box: /\bbox/i, open_hatch: /open[\s-]*hatch/i, grab: /\bgrabs?\b/i };
  var FORMS = [['', '— suggest for me —', '— предложить —'], ['gencon', 'GENCON (voyage charter)', 'GENCON (рейсовый чартер)'], ['conline', 'CONLINE booking note (liner terms)', 'CONLINE букинг-нота (линейные условия)'],
    ['asbatankvoy', 'ASBATANKVOY (tankers)', 'ASBATANKVOY (танкеры)'], ['nype', 'NYPE (time charter)', 'NYPE (тайм-чартер)'], ['baltime', 'BALTIME (time charter)', 'BALTIME (тайм-чартер)'], ['other', 'Other form', 'Другая проформа']];
  var TERM_KEYS = [['freight', 'Freight', 'Фрахт'], ['laycan', 'Laycan', 'Лейкан'], ['load_rate', 'Loading rate', 'Норма погрузки'], ['discharge_rate', 'Discharging rate', 'Норма выгрузки'],
    ['demurrage', 'Demurrage', 'Демередж'], ['detention', 'Detention', 'Детеншн'], ['commission', 'Commission', 'Комиссия'], ['payment', 'Payment of freight', 'Оплата фрахта'],
    ['form', 'Contract form', 'Проформа'], ['other', 'Other terms', 'Прочие условия']];
  var FLT_KEYS = ['area', 'min', 'max', 'from', 'to', 'type', 'cname', 'darea', 'geared', 'age', 'flag', 'draft', 'notype'];
  // The state of the cargo itself (the step of each ship is kept on the pair).
  var CARGO_STATUS = [['rfq', 'Enquiry', 'Запрос'], ['firm', 'Firm', 'Твёрдый'], ['tender', 'Tender', 'Тендер'], ['hot', 'Urgent', 'Срочный'], ['subs', 'On subjects', 'На сабжектах'],
    ['fixed', 'Fixed', 'Зафиксирован'], ['pc', 'Private and confidential', 'Конфиденциально'], ['canceled', 'Cancelled', 'Отменён'], ['delayed', 'Delayed', 'Отложен'],
    ['coa', 'Contract of affreightment', 'Контракт на объём'], ['duplicate', 'Duplicate', 'Дубликат'], ['gone', 'Gone', 'Ушёл']];
  // 1.28.0 (case 425, owner 28.12.2026): the company's website stands with its contacts and goes out with its listings
  var SETTINGS_FIELDS = ['name', 'email', 'phone', 'website', 'address', 'cc', 'bcc', 'signature', 'blacklist', 'autotags'];
  var OFFER_FIELDS = ['freight', 'load_rate', 'discharge_rate', 'demurrage', 'detention', 'commission', 'hire', 'delivery', 'redelivery', 'duration', 'valid_until', 'subjects', 'subjects_until', 'terms', 'nomination'];
  // Standard clauses in Skipi's own wording; blanks are filled by the user.
  var CLAUSES = ['Notice of readiness to be tendered by e-mail, whether in berth or not.',
    'Laytime to start at the next working period after notice of readiness is accepted.',
    'Time lost waiting for a berth to count as laytime.',
    'Cargo to be loaded, stowed and discharged free of expense to the ship.',
    'Lashing, securing and dunnage for charterers\' account.',
    'Ship to be suitable for grab discharge.',
    'Owners guarantee the ship\'s gear in good working order throughout the voyage.',
    'Ship not older than __ years; overage insurance, if any, for owners\' account.',
    'Freight payable within __ banking days after signing and releasing bills of lading.',
    'Freight deemed earned on shipment, ship and/or cargo lost or not lost.',
    'Demurrage USD __ per day pro rata; despatch at half the demurrage rate on working time saved.',
    'Taxes and dues on cargo for charterers\' account; on ship and freight for owners\' account.',
    'Shore tally for charterers\' account, ship\'s tally for owners\' account.',
    'Charterers\' agents at both ends.', 'Owners\' agents at both ends.',
    'Ship to comply with the ISM and ISPS codes for the duration of the voyage.',
    'Subject stem, shippers\' and receivers\' approval within __ hours after main terms are agreed.',
    'General average and arbitration in London, English law to apply.',
    'Otherwise as per the GENCON 1994 charter party, logically amended.'];
  var PAIR_FIELDS = ['ship_name', 'imo', 'dwt', 'open_place', 'open_from', 'open_to', 'contact_company', 'contact_email', 'step', 'rate', 'note', 'terms_table'];

  var POS_FIELDS = ['ship_name', 'imo', 'ship_type', 'dwt', 'dwcc', 'capacity', 'gear', 'built', 'flag', 'open_place', 'open_area', 'open_from', 'open_to',
    'status', 'source', 'company', 'contact_email', 'note', 'tags', 'hire_idea', 'loa', 'beam', 'draft', 'crane', 'ice_class', 'fit',
    'intake_qty', 'intake_terms',   // 1.18.0 (case 835): a conditional intake as the letter gave it — not DWCC, not deadweight
    'capacity_bale', 'capacity_unit'];   // v1.27 (case 682): the bale capacity beside the grain one, and the measure of both
  var POS_STATUS = ['open', 'on_subs', 'fixed', 'withdrawn'];
  var SOURCES = ['mine', 'received', 'market'];
  // Trading areas: Skipi's own list. NEAR lists the pairs a ship crosses in a few days.
  var AREAS = [['blacksea', 'Black Sea', 'Чёрное море'], ['azov', 'Sea of Azov', 'Азовское море'], ['marmara', 'Sea of Marmara', 'Мраморное море'],
    ['emed', 'East Mediterranean', 'Восточное Средиземноморье'], ['cmed', 'Central Mediterranean', 'Центральное Средиземноморье'],
    ['wmed', 'West Mediterranean', 'Западное Средиземноморье'], ['adriatic', 'Adriatic', 'Адриатика'], ['redsea', 'Red Sea', 'Красное море'],
    ['pg', 'Persian Gulf', 'Персидский залив'], ['arabian', 'Arabian Sea / West India', 'Аравийское море / Западная Индия'],
    ['bengal', 'Bay of Bengal / East India', 'Бенгальский залив / Восточная Индия'], ['seasia', 'South East Asia', 'Юго-Восточная Азия'],
    ['feast', 'Far East', 'Дальний Восток'], ['aus', 'Australia / New Zealand', 'Австралия / Новая Зеландия'], ['iberia', 'Iberia / Biscay', 'Пиренеи / Бискай'],
    ['nwe', 'North West Europe', 'Северо-Западная Европа'], ['uk', 'UK / Ireland', 'Великобритания / Ирландия'], ['baltic', 'Baltic', 'Балтика'],
    ['wafr', 'West Africa', 'Западная Африка'], ['safr', 'South Africa', 'Южная Африка'], ['eafr', 'East Africa', 'Восточная Африка'],
    ['usec', 'US East Coast', 'Восточное побережье США'], ['usg', 'US Gulf', 'Мексиканский залив'], ['carib', 'Caribbean', 'Карибы'],
    ['ecsa', 'East Coast South America', 'Восточное побережье Южной Америки'], ['wcsa', 'West Coast South America', 'Западное побережье Южной Америки'],
    ['wcna', 'West Coast North America', 'Западное побережье Северной Америки'], ['caspian', 'Caspian', 'Каспий']];
  var NEAR = ('blacksea-azov blacksea-marmara marmara-emed emed-cmed cmed-wmed cmed-adriatic emed-redsea redsea-arabian pg-arabian arabian-bengal '
    + 'bengal-seasia seasia-feast seasia-aus wmed-iberia iberia-nwe nwe-uk nwe-baltic iberia-wafr wafr-safr safr-eafr eafr-arabian eafr-redsea '
    + 'usec-usg usg-carib usec-carib carib-ecsa wcsa-wcna').split(' ');

  // Directories kept per account. Field: [key, English label, Russian label, options].
  var KINDS = {
    ships: { en: 'Fleet', ru: 'Флот', icon: '⛴', one: ['Ship', 'Судно'], fields: [
      ['name', 'Ship name', 'Название судна', { required: true }], ['imo', 'IMO number', 'Номер ИМО', {}], ['ship_type', 'Type', 'Тип', {}],
      ['dwt', 'Deadweight, mt', 'Дедвейт, т', {}], ['capacity', 'Capacity, m3', 'Вместимость, м3', {}], ['gear', 'Gear', 'Грузовое устройство', {}],
      ['built', 'Year built', 'Год постройки', {}], ['flag', 'Flag', 'Флаг', {}], ['loa', 'Length overall, m', 'Длина, м', {}], ['beam', 'Beam, m', 'Ширина, м', {}],
      ['draft', 'Draft, m', 'Осадка, м', {}], ['holds', 'Holds / hatches', 'Трюмы / люки', {}], ['owner', 'Owner', 'Владелец', {}], ['manager', 'Manager / disponent owner', 'Менеджер / диспонент', {}],
      ['class_society', 'Class', 'Класс', {}], ['pi_club', 'P&I club', 'P&I клуб', {}], ['contact_email', 'Chartering e-mail', 'Почта фрахтового отдела', { type: 'email' }],
      ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
      cols: [['Ship', 'Судно', 'IMO / type', 'ИМО / тип'], ['DWT', 'Дедвейт', 'Capacity', 'Вместимость'], ['Gear', 'Краны', 'Built', 'Год'], ['Owner', 'Владелец', 'Manager', 'Менеджер']],
      row: function (x) { return [[x.name, [x.imo, x.ship_type].filter(Boolean).join(' / ')], [fmt(x.dwt), fmt(x.capacity)], [x.gear, x.built], [x.owner, x.manager]]; } },
    contacts: { en: 'Contacts', ru: 'Контакты', icon: '☺', one: ['Contact', 'Контакт'], fields: [
      ['name', 'Name', 'Имя', { required: true }], ['company', 'Company', 'Компания', {}],
      ['role', 'Role', 'Роль', { options: [['', '—', '—'], ['owner', 'Ship owner', 'Судовладелец'], ['broker', 'Broker', 'Брокер'], ['charterer', 'Charterer', 'Фрахтователь'],
        ['shipper', 'Shipper / trader', 'Грузовладелец / трейдер'], ['agent', 'Agent', 'Агент'], ['other', 'Other', 'Другое']] }],
      ['position', 'Position', 'Должность', {}], ['email', 'E-mail', 'Почта', { type: 'email' }], ['phone', 'Phone', 'Телефон', {}],
      ['country', 'Country, city', 'Страна, город', {}], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
      cols: [['Name', 'Имя', 'Position', 'Должность'], ['Company', 'Компания', 'Role', 'Роль'], ['E-mail', 'Почта', 'Phone', 'Телефон'], ['Country, city', 'Страна, город', '', '']],
      row: function (x) { return [[x.name, x.position], [x.company, optionName('contacts', 'role', x.role)], [x.email, x.phone], [x.country, '']]; } },
    ports: { en: 'Ports', ru: 'Порты', icon: '⚓', one: ['Port', 'Порт'], fields: [
      ['name', 'Port name', 'Название порта', { required: true }], ['locode', 'UN/LOCODE', 'UN/LOCODE', {}], ['country', 'Country', 'Страна', {}],
      ['area', 'Trading area', 'Район', { areas: true }], ['max_draft', 'Max draft, m', 'Макс. осадка, м', {}], ['max_loa', 'Max length, m', 'Макс. длина, м', {}],
      ['max_beam', 'Max beam, m', 'Макс. ширина, м', {}], ['cranes', 'Shore cranes', 'Береговые краны', {}], ['restrictions', 'Restrictions', 'Ограничения', { wide: true, area: true }],
      ['costs', 'Port costs (your figures)', 'Портовые расходы (ваши цифры)', { wide: true }], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
      cols: [['Port', 'Порт', 'UN/LOCODE', 'UN/LOCODE'], ['Country', 'Страна', 'Area', 'Район'], ['Max draft', 'Макс. осадка', 'Max length', 'Макс. длина'], ['Cranes', 'Краны', '', '']],
      row: function (x) { return [[x.name, x.locode], [x.country, areaName(x.area)], [x.max_draft, x.max_loa], [x.cranes, '']]; } }
  };
  KINDS.orders = { en: 'Orders', ru: 'Ордера', icon: '⏱', one: ['Time-charter order', 'Ордер на тайм-чартер'], fields: [
    ['name', 'Account (whose order)', 'Аккаунт (чей ордер)', { required: true }], ['source', 'Source', 'Источник', { options: [['mine', 'Mine', 'Мои'], ['received', 'Received', 'Полученные'], ['market', 'Market', 'Рынок']] }],
    ['delivery', 'Delivery (place)', 'Сдача в тайм-чартер (место)', {}], ['delivery_area', 'Delivery area', 'Район сдачи', { areas: true }], ['redelivery', 'Redelivery', 'Возврат из тайм-чартера', {}],
    ['period', 'Period / duration', 'Срок', {}], ['dwt_min', 'Deadweight from, mt', 'Дедвейт от, т', {}], ['dwt_max', 'Deadweight to, mt', 'Дедвейт до, т', {}], ['ship_type', 'Ship type', 'Тип судна', {}],
    ['laycan_from', 'Laycan from', 'Лейкан с', { type: 'date' }], ['laycan_to', 'Laycan to', 'Лейкан по', { type: 'date' }], ['cargo', 'Intended cargo', 'Предполагаемый груз', {}],
    ['hire_idea', 'Hire idea', 'Идея ставки найма', {}], ['contact_email', 'E-mail of the charterer side', 'Почта стороны фрахтователя', { type: 'email' }], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
    cols: [['Account', 'Аккаунт', 'Source', 'Источник'], ['Delivery', 'Сдача', 'Redelivery', 'Возврат'], ['DWT', 'Дедвейт', 'Type', 'Тип'], ['Laycan', 'Лейкан', 'Period', 'Срок']],
    row: function (x) { return [[x.name, optionName('orders', 'source', x.source || 'mine')], [x.delivery || areaName(x.delivery_area), x.redelivery], [[fmt(x.dwt_min), fmt(x.dwt_max)].filter(Boolean).join(' – '), x.ship_type], [span(x.laycan_from, x.laycan_to), x.period]]; },
    extra: function (x) { return orderFleetHtml(x); } };
  KINDS.docs = { en: 'Documents', ru: 'Документы', icon: '▣', one: ['Document', 'Документ'], fields: [
    ['name', 'Title / number', 'Название / номер', { required: true }], ['doc_type', 'Type', 'Вид', { live: true, options: [['recap', 'Fixture recap', 'Рекап фиксации'], ['booking', 'Booking note', 'Букинг-нота'], ['contract', 'Charter party', 'Чартер-партия'],
      ['tc', 'Time-charter contract', 'Тайм-чартерный контракт'], ['bl', 'Bill of lading', 'Коносамент']] }],
    ['date', 'Date', 'Дата', { type: 'date' }], ['status', 'Status', 'Статус', { options: [['draft', 'Draft', 'Черновик'], ['sent', 'Sent', 'Отправлен'], ['signed', 'Signed', 'Подписан']] }],
    ['ship', 'Ship', 'Судно', {}], ['owner', 'Owners / carrier', 'Судовладелец / перевозчик', {}], ['charterer', 'Charterers / merchant', 'Фрахтователь / грузовладелец', {}], ['cargo', 'Cargo and quantity', 'Груз и количество', {}],
    ['load_port', 'Loading', 'Погрузка', {}], ['discharge_port', 'Discharging', 'Выгрузка', {}], ['laycan', 'Laycan', 'Лейкан', {}], ['freight', 'Freight', 'Фрахт', {}],
    ['rates', 'Loading / discharging rates', 'Нормы погрузки / выгрузки', { wide: true }], ['demurrage', 'Demurrage / detention', 'Демередж / детеншн', {}], ['commission', 'Commission, %', 'Комиссия, %', {}],
    ['terms', 'Terms', 'Условия', { wide: true, area: true }], ['subjects', 'Subjects', 'Сабжекты', { wide: true }], ['contact_email', 'Send to (e-mail)', 'Кому отправить (почта)', { type: 'email' }],
    ['cargo_ref', 'Cargo reference', 'Номер груза', {}], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
    cols: [['Title', 'Название', 'Type', 'Вид'], ['Ship', 'Судно', 'Date', 'Дата'], ['Loading', 'Погрузка', 'Discharging', 'Выгрузка'], ['Freight', 'Фрахт', 'Status', 'Статус']],
    row: function (x) { return [[x.name, optionName('docs', 'doc_type', x.doc_type || 'recap')], [x.ship, day(x.date)], [x.load_port, x.discharge_port], [x.freight, optionName('docs', 'status', x.status || 'draft')]]; },
    extra: function (x) { return '<div class="scm-block">' + esc(t('Text', 'Текст')) + '</div><div class="scm-enquiry" data-qa="doc-text">' + esc(recapText(x)) + '</div>'; },
    actions: function (x) {
      return (validEmail(clean(x.contact_email)) ? btn(t('Send by mail', 'Отправить письмом'), 'sendDoc()', { primary: true, qa: 'doc-send' }) : '')
        + btn(t('Print', 'Печать'), 'printDoc()', { qa: 'doc-print' }) + btn(t('Create voyage', 'Создать рейс'), 'voyageFromDoc()', { qa: 'doc-voyage' });
    } };
  KINDS.voyages = { en: 'Voyages', ru: 'Рейсы', icon: '➤', one: ['Voyage', 'Рейс'], fields: [
    ['name', 'Voyage', 'Рейс', { required: true }], ['ship', 'Ship', 'Судно', {}], ['contract', 'Contract', 'Контракт', {}],
    ['status', 'Status', 'Статус', { options: [['planned', 'Planned', 'Запланирован'], ['loading', 'Loading', 'Погрузка'], ['sea', 'At sea', 'В море'], ['discharging', 'Discharging', 'Выгрузка'], ['completed', 'Completed', 'Завершён']] }],
    ['load_port', 'Loading port', 'Порт погрузки', {}], ['eta_load', 'ETA loading', 'ETA погрузки', { type: 'date' }], ['ata_load', 'Arrived (loading)', 'Прибыл (погрузка)', { type: 'date' }], ['atd_load', 'Sailed (loading)', 'Вышел (погрузка)', { type: 'date' }],
    ['discharge_port', 'Discharging port', 'Порт выгрузки', {}], ['eta_discharge', 'ETA discharging', 'ETA выгрузки', { type: 'date' }], ['ata_discharge', 'Arrived (discharging)', 'Прибыл (выгрузка)', { type: 'date' }],
    ['completed', 'Completed discharging', 'Выгрузка окончена', { type: 'date' }], ['loaded_qty', 'Loaded quantity', 'Погружено', {}], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
    cols: [['Voyage', 'Рейс', 'Ship', 'Судно'], ['Loading', 'Погрузка', 'ETA / arrived', 'ETA / прибыл'], ['Discharging', 'Выгрузка', 'ETA / arrived', 'ETA / прибыл'], ['Status', 'Статус', 'Contract', 'Контракт']],
    row: function (x) { return [[x.name, x.ship], [x.load_port, [day(x.eta_load), day(x.ata_load)].filter(Boolean).join(' / ')], [x.discharge_port, [day(x.eta_discharge), day(x.ata_discharge)].filter(Boolean).join(' / ')],
      [optionName('voyages', 'status', x.status || 'planned'), x.contract]]; } };
  KINDS.calcs = { en: 'Calculator', ru: 'Калькулятор', icon: '∑', one: ['Voyage estimate', 'Расчёт рейса'], fields: [
    ['name', 'Name of the estimate', 'Название расчёта', { required: true }],
    ['calc_type', 'Kind', 'Вид', { live: true, options: [['sea', 'Sea freight (voyage estimate)', 'Морской фрахт (расчёт рейса)'], ['intermodal', 'Intermodal (door to door)', 'Интермодальный (от двери до двери)']] }], ['ship', 'Ship', 'Судно', {}], ['cargo', 'Cargo', 'Груз', {}], ['qty', 'Quantity, mt', 'Количество, т', {}],
    ['freight', 'Freight per mt', 'Фрахт за тонну', {}], ['lumpsum', 'or lump sum', 'или люмпсум', {}], ['commission', 'Commission, %', 'Комиссия, %', {}], ['daily_cost', 'Daily cost of the ship (hire or running)', 'Суточная стоимость судна (найм или содержание)', {}],
    ['dist_ballast', 'Ballast leg, nautical miles', 'Балластный переход, миль', {}], ['speed_ballast', 'Ballast speed, knots', 'Скорость в балласте, уз', {}],
    ['dist_laden', 'Laden leg, nautical miles', 'Переход в грузу, миль', {}], ['speed_laden', 'Laden speed, knots', 'Скорость в грузу, уз', {}],
    ['cons_ballast', 'Fuel at sea in ballast, mt per day', 'Расход в балласте, т/сут', {}], ['cons_laden', 'Fuel at sea laden, mt per day', 'Расход в грузу, т/сут', {}],
    ['cons_port', 'Fuel in port, mt per day', 'Расход в порту, т/сут', {}], ['fuel_price', 'Fuel price per mt', 'Цена топлива за тонну', {}],
    ['days_load', 'Days loading', 'Суток на погрузке', {}], ['days_discharge', 'Days discharging', 'Суток на выгрузке', {}], ['days_extra', 'Other days (waiting, canal)', 'Прочие сутки (ожидание, канал)', {}],
    ['costs_load', 'Port costs, loading', 'Портовые расходы, погрузка', {}], ['costs_discharge', 'Port costs, discharging', 'Портовые расходы, выгрузка', {}], ['costs_other', 'Other costs (canal, insurance)', 'Прочие расходы (канал, страховка)', {}],
    ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
    cols: [['Estimate', 'Расчёт', 'Ship', 'Судно'], ['Cargo', 'Груз', 'Quantity', 'Количество'], ['Net freight', 'Чистый фрахт', 'Result', 'Результат'], ['Days', 'Суток', 'Per day', 'В сутки']],
    row: function (x) { var r = calcResult(x) || {}; return [[x.name, x.ship], [x.cargo, fmt(x.qty)], [money(r.net), money(r.result)], [r.total ? r.total.toFixed(1) : '', money(r.tce)]]; },
    extra: function (x) { return calcHtml(x); }, formExtra: function (f) { return calcHtml(f) + '<div class="scm-actions">' + btn(t('Calculate', 'Рассчитать'), 'recalc()', { qa: 'calc-go' }) + '</div>'; } };
  KINDS.mails = { en: 'Mail', ru: 'Почта', icon: '✉', one: ['Letter', 'Письмо'], fields: [
    ['name', 'Subject', 'Тема', { required: true }], ['to', 'To', 'Кому', {}], ['cc', 'Copy', 'Копия', {}], ['bcc', 'Blind copy', 'Скрытая копия', {}], ['date', 'Date', 'Дата', { type: 'date' }],
    ['about', 'About', 'К чему относится', {}], ['body', 'Message', 'Текст', { wide: true, area: true }]],
    cols: [['Subject', 'Тема', 'To', 'Кому'], ['Date', 'Дата', 'About', 'К чему'], ['Copy', 'Копия', 'Blind copy', 'Скрытая копия'], ['', '', '', '']],
    row: function (x) { return [[x.name, x.to], [day(x.date), x.about], [x.cc, x.bcc], ['', '']]; },
    extra: function (x) { return '<div class="scm-enquiry" data-qa="mail-body">' + esc(x.body) + '</div>'; }, hide: { body: 1 } };
  KINDS.rates = { en: 'Markets', ru: 'Рынки', icon: '◔', one: ['Rate record', 'Запись о ставке'], fields: [
    ['name', 'Cargo', 'Груз', { required: true }], ['load_port', 'Loading', 'Погрузка', {}], ['discharge_port', 'Discharging', 'Выгрузка', {}], ['qty', 'Quantity', 'Количество', {}],
    ['rate', 'Rate', 'Ставка', {}], ['currency', 'Currency', 'Валюта', {}], ['basis', 'Basis', 'База', { options: [['mt', 'per mt', 'за тонну'], ['lumpsum', 'lump sum', 'люмпсум'], ['day', 'per day (hire)', 'в сутки (найм)']] }],
    ['date', 'Date', 'Дата', { type: 'date' }], ['charterer', 'Charterer', 'Фрахтователь', {}], ['ship', 'Ship', 'Судно', {}], ['source', 'Where from', 'Откуда сведения', {}], ['note', 'Your note', 'Ваша заметка', { wide: true, area: true }]],
    cols: [['Cargo', 'Груз', 'Quantity', 'Количество'], ['Loading', 'Погрузка', 'Discharging', 'Выгрузка'], ['Rate', 'Ставка', 'Basis', 'База'], ['Date', 'Дата', 'Ship', 'Судно']],
    row: function (x) { return [[x.name, x.qty], [x.load_port, x.discharge_port], [[clean(x.rate), clean(x.currency)].filter(Boolean).join(' '), optionName('rates', 'basis', x.basis || 'mt')], [day(x.date), x.ship]]; },
    extra: function (x) { return rateStatsHtml(x); } };
  KINDS.ports.fields.splice(4, 0, ['lat', 'Latitude (decimal degrees, south negative)', 'Широта (градусы с десятыми, юг со знаком минус)', {}], ['lon', 'Longitude (decimal degrees, west negative)', 'Долгота (градусы с десятыми, запад со знаком минус)', {}]);
  KINDS.settings = { en: 'Settings', ru: 'Настройки', icon: '⚙', one: ['Settings', 'Настройки'], fields: [['name', 'Company', 'Компания', { required: true }]], cols: [], row: function () { return []; } };
  KINDS.filters = { en: 'Filters', ru: 'Фильтры', icon: '', one: ['Filter', 'Фильтр'], fields: [['name', 'Name', 'Название', { required: true }], ['board', '', '', {}], ['criteria', '', '', {}]], cols: [], row: function () { return []; } };
  KINDS.comments = { en: 'Comments', ru: 'Комментарии', icon: '', one: ['Comment', 'Комментарий'], fields: [['name', 'Text', 'Текст', { required: true }], ['about', '', '', {}], ['date', '', '', {}]], cols: [], row: function () { return []; } };
  function isDoc(types) { return function (f) { return types.indexOf(f.doc_type || 'recap') >= 0; }; }
  function notDoc(types) { return function (f) { return types.indexOf(f.doc_type || 'recap') < 0; }; }
  KINDS.docs.fields.forEach(function (f) {
    if (['freight', 'rates', 'demurrage', 'load_port', 'discharge_port', 'laycan'].indexOf(f[0]) >= 0) f[3].when = notDoc(f[0] === 'load_port' || f[0] === 'discharge_port' ? ['tc'] : f[0] === 'freight' ? ['tc'] : ['tc', 'bl']);
    if (f[0] === 'subjects' || f[0] === 'commission') f[3].when = notDoc(['bl']);
  });
  KINDS.docs.fields.push(['hire', 'Hire per day', 'Ставка найма в сутки', { when: isDoc(['tc']) }], ['delivery', 'Delivery (place, dates)', 'Сдача в тайм-чартер (место, даты)', { when: isDoc(['tc']) }],
    ['redelivery', 'Redelivery', 'Возврат из тайм-чартера', { when: isDoc(['tc']) }], ['duration', 'Duration', 'Срок', { when: isDoc(['tc']) }],
    ['trading_limits', 'Trading limits and exclusions', 'Район плавания и исключения', { wide: true, when: isDoc(['tc']) }], ['bunkers', 'Bunkers on delivery / redelivery', 'Бункер при сдаче / возврате', { wide: true, when: isDoc(['tc']) }],
    ['bl_no', 'Bill of lading number', 'Номер коносамента', { when: isDoc(['bl']) }], ['shipment_date', 'Shipped on board', 'Дата погрузки на борт', { type: 'date', when: isDoc(['bl']) }],
    ['shipper', 'Shipper', 'Отправитель', { when: isDoc(['bl']) }], ['consignee', 'Consignee', 'Получатель', { when: isDoc(['bl']) }], ['notify', 'Notify party', 'Уведомить', { wide: true, when: isDoc(['bl']) }]);
  KINDS.docs.idle = function () { return docsStatsHtml(); };
  KINDS.calcs.fields.forEach(function (f) { if (['name', 'calc_type', 'cargo', 'commission', 'note'].indexOf(f[0]) < 0) f[3].when = function (x) { return x.calc_type !== 'intermodal'; }; });
  KINDS.calcs.fields.push(['im_lines', 'Legs and services, one per line: name; quantity; cost per unit; income per unit', 'Плечи и услуги, по одной в строке: название; количество; расход за единицу; доход за единицу',
    { wide: true, area: true, when: function (x) { return x.calc_type === 'intermodal'; } }],
    ['im_weight', 'Total weight, mt', 'Общий вес, т', { when: function (x) { return x.calc_type === 'intermodal'; } }], ['im_volume', 'Total volume, m3', 'Общий объём, м3', { when: function (x) { return x.calc_type === 'intermodal'; } }]);
  var YESNO = [['', '—', '—'], ['yes', 'Yes', 'Да'], ['no', 'No', 'Нет']];
  KINDS.ships.fields.push(['tpc', 'Tonnes per centimetre', 'Тонн на сантиметр осадки', {}], ['grain', 'Grain capacity, m3', 'Вместимость зерновая, м3', {}], ['bale', 'Bale capacity, m3', 'Вместимость киповая, м3', {}],
    ['ice_class', 'Ice class', 'Ледовый класс', {}], ['scrubber', 'Scrubber fitted', 'Скруббер', { options: YESNO }],
    ['trade', 'Trading as', 'Работает как', { options: [['', '—', '—'], ['liner', 'Liner', 'Линейное'], ['voyage', 'Voyage (tramp)', 'Рейсовое (трамп)'], ['period', 'Period', 'В тайм-чартере']] }],
    ['for_sale', 'For sale', 'Продаётся', { options: YESNO }], ['rating', 'Your rating', 'Ваша оценка', { options: [['', '—', '—'], ['5', '5 — excellent', '5 — отлично'], ['4', '4', '4'], ['3', '3', '3'], ['2', '2', '2'], ['1', '1 — avoid', '1 — избегать']] }],
    ['bunkers', 'Bunker grades', 'Виды топлива', {}], ['hire_idea', 'Your hire idea', 'Ваша идея ставки найма', {}], ['exclusions', 'Cargo and trading exclusions', 'Исключения по грузам и районам', { wide: true }],
    ['crane', 'Heaviest lift of own gear, t', 'Наибольший подъём своими кранами, т', {}], ['fit', 'Fitted with / approved for', 'Оснащение и допуски', { checks: true }]);
  KINDS.docs.fields.push(['form', 'Contract form', 'Проформа', { when: notDoc(['bl']) }]);
  KINDS.ships.fields.push(['builder', 'Builder (yard, country)', 'Верфь (страна)', {}], ['home_port', 'Port of registry', 'Порт приписки', {}], ['design', 'Design', 'Проект', {}], ['engine_location', 'Engine location', 'Расположение машины', {}],
    ['gt', 'Gross / net tonnage', 'Валовая / чистая вместимость', {}], ['canal_tonnage', 'Suez / Panama tonnage', 'Вместимость для Суэца / Панамы', {}], ['lbp', 'Length between perpendiculars, m', 'Длина между перпендикулярами, м', {}],
    ['depth', 'Depth, m', 'Высота борта, м', {}], ['dwcc', 'Cargo carrying capacity, mt', 'Чистая грузоподъёмность, т', {}],
    ['load_lines', 'Deadweight / draft by load line (summer, tropical, winter, fresh)', 'Дедвейт / осадка по грузовым маркам (лето, тропики, зима, пресная)', { wide: true }],
    ['teu', 'Containers, TEU / FEU', 'Контейнеры, TEU / FEU', {}], ['constants', 'Constants, mt', 'Константы, т', {}],
    ['hold_dims', 'Hold and tween-deck sizes (L x B x H)', 'Размеры трюмов и твиндеков (Д x Ш x В)', { wide: true, area: true }], ['hatch_dims', 'Hatch sizes (L x B)', 'Размеры люков (Д x Ш)', { wide: true }],
    ['deck_area', 'Deck areas, m2 (main / tween / weather)', 'Площади палуб, м2 (главная / твиндек / верхняя)', {}], ['strength', 'Permissible load, t/m2 (tank top / tween / weather deck)', 'Допустимая нагрузка, т/м2 (второе дно / твиндек / верхняя палуба)', {}],
    ['gear_detail', 'Gear in detail (number, capacity, outreach, combinable)', 'Краны подробно (число, подъём, вылет, спаренная работа)', { wide: true }],
    ['speed_cons', 'Speed and consumption (mode: knots, fuel per day)', 'Скорость и расход (режим: узлы, топлива в сутки)', { wide: true, area: true }],
    ['cargo_pref', 'Preferred cargo', 'Предпочтительные грузы', { wide: true }], ['area_pref', 'Preferred areas', 'Предпочтительные районы', { wide: true }]);
  KINDS.ships.fields.push(['sanctioned', 'On a sanctions list', 'В санкционном списке', { options: YESNO }]);
  KINDS.voyages.fields.push(['start', 'Voyage starts', 'Начало рейса', { type: 'date' }],
    ['legs', 'Ports in order, one per line: port; miles from the previous port; speed, knots; weather allowance, %; days in port', 'Порты по порядку, по одному в строке: порт; миль от предыдущего; скорость, уз; запас на погоду, %; суток в порту', { wide: true, area: true }]);
  KINDS.voyages.extra = function (x) { return voyagePlanHtml(x); };
  KINDS.voyages.formExtra = function (f) { return voyagePlanHtml(f) + '<div class="scm-actions">' + btn(t('Calculate the schedule', 'Рассчитать расписание'), 'recalc()', { qa: 'voyage-go' }) + '</div>'; };
  KINDS.ports.fields.push(['waiting', 'Usual waiting for a berth, days', 'Обычное ожидание причала, суток', {}], ['berths', 'Berths and terminals (name, cargo, length, depth)', 'Причалы и терминалы (название, груз, длина, глубина)', { wide: true, area: true }],
    ['facilities', 'Facilities', 'Услуги порта', { wide: true }]);
  var KIND_ORDER = ['orders', 'ships', 'contacts', 'docs', 'voyages', 'calcs', 'ports', 'mails', 'rates'];
  // The rail in the order of the workplace: board, mail, people, my circulations, fleet, papers, voyages, estimates, market, ports, settings.
  // v1.4 (owner 05.12.2026, cases 566 / 567): «My Circulations» stands where «Cargo» stood; the cargo book stays a section (`go('book')`).
  var RAIL = ['bazar', 'mails', 'contacts', 'circ', 'ships', 'docs', 'voyages', 'calcs', 'rates', 'ports', 'settings'];
  var ALL_KINDS = KIND_ORDER.concat(['filters', 'settings', 'comments']);
  ALL_KINDS.forEach(function (k) { if (k !== 'filters' && k !== 'settings' && k !== 'mails' && k !== 'comments') KINDS[k].fields.push(['tags', 'Tags (comma separated)', 'Теги (через запятую)', { wide: true }]); });

  // Section marks: Skipi's own outline drawings (24 x 24, drawn with the current colour), the same manner as the home rail.
  var ICONS = {
    bazar: '<path d="M4 8h15M15 4l4 4-4 4M20 16H5M9 12l-4 4 4 4"/>',
    mails: '<path d="M3.5 6h17v12h-17z"/><path d="M3.5 7l8.5 6 8.5-6"/>',
    contacts: '<circle cx="12" cy="8.5" r="3.5"/><path d="M5 20c.6-3.6 3.4-5.5 7-5.5s6.4 1.9 7 5.5"/>',
    book: '<path d="M12 3.2l8 4.2v9.2L12 20.8 4 16.6V7.4z"/><path d="M4 7.4l8 4.2 8-4.2M12 11.6v9.2"/>',
    circ: '<path d="M4 10v4h3l6 4V6l-6 4z"/><path d="M16.5 9.5a3.5 3.5 0 010 5M19 7a7 7 0 010 10"/>',
    ships: '<path d="M3 15h18l-2.2 4.5H5.2z"/><path d="M7 15V9.5h7l3 5.5M10 9.5V5.5h3v4"/>',
    docs: '<path d="M14 3H7a2 2 0 00-2 2v14a2 2 0 002 2h10a2 2 0 002-2V8z"/><path d="M14 3v5h5M9 13h6M9 17h6"/>',
    voyages: '<circle cx="6" cy="18" r="2"/><circle cx="18" cy="6" r="2"/><path d="M8 18h6a3 3 0 000-6h-4a3 3 0 010-6h6"/>',
    calcs: '<rect x="5" y="3" width="14" height="18" rx="2"/><path d="M8 7.5h8M8 12h.01M12 12h.01M16 12h.01M8 16h.01M12 16h.01M16 16h.01"/>',
    rates: '<path d="M4 4v16h16"/><path d="M7 15l4-4 3 3 5-6"/>',
    ports: '<circle cx="12" cy="5.5" r="2"/><path d="M12 7.5V20M8 11h8M5 14c.5 3.5 3.3 6 7 6s6.5-2.5 7-6"/>',
    settings: '<path d="M4 7h10M18 7h2M4 17h2M10 17h10"/><circle cx="16" cy="7" r="2"/><circle cx="8" cy="17" r="2"/>'
  };
  function iconSvg(k) { return '<svg viewBox="0 0 24 24" aria-hidden="true">' + (ICONS[k] || '') + '</svg>'; }
  function sectionLabel(k) { return k === 'bazar' ? t('Bazar', 'Базар') : k === 'book' ? t('Cargo', 'Грузы') : k === 'circ' ? t('My Circulations', 'Мои рассылки') : (ru() ? KINDS[k].ru : KINDS[k].en); }
  var root = null;
  var deps = {};
  var composeThen = null;
  // view: loading | signin | offline | ready
  var state = {
    view: 'loading', busy: false, cargoes: [], q: '', archive: false,
    cargo: null, pairs: [], form: null, pform: null, errors: {}, removing: null,
    section: 'bazar', opened: {}, wiz: null, limits: {}, positions: [], pos: null, posform: null, fq: '', src: { mine: true, received: true, market: true },
    items: { ships: [], contacts: [], ports: [], orders: [], docs: [], voyages: [], calcs: [], filters: [], mails: [], rates: [], settings: [], comments: [] }, item: null, iform: null, iq: '',
    compose: null, sform: null, btab: 'cargo', ftab: 'fleet', route: ['', ''], split: 0, suitView: 'list', mapAsk: null,
    hist: null, eform: null, flt: { cargo: {}, fleet: {} }, fpanel: null, fltform: null,
    pipe: '', oform: null, cdraft: {}, tform: null, sort: 'match', vpick: null, mside: 'left', msearch: false, msort: { left: 'new', right: 'new' }, market: { cargoes: [], positions: [] }, marketAt: 0, suit: {},
    marketFailed: false, marketRead: false, pulse: null, online: null, source: null, events: [], ev: 0, evPause: false, evHold: false, stats: {}, fresh: {}
  };

  function ru() { try { return deps.lang && deps.lang() === 'ru'; } catch (e) { return false; } }
  function t(en, rus) { return ru() ? rus : en; }
  function esc(v) {
    return String(v == null ? '' : v).replace(/[&<>"']/g, function (c) {
      return { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c];
    });
  }
  function toast(msg, kind) { if (typeof deps.toast === 'function') deps.toast(msg, kind || 'info'); }
  function clean(v) { return String(v == null ? '' : v).replace(/\s+/g, ' ').trim(); }

  // Seven digits; the last one is the check digit: (d1*7 + d2*6 + … + d6*2) mod 10.
  function validImo(imo) {
    if (!/^[0-9]{7}$/.test(String(imo))) return false;
    var sum = 0;
    for (var i = 0; i < 6; i++) sum += Number(imo[i]) * (7 - i);
    return sum % 10 === Number(imo[6]);
  }
  function validEmail(s) { return /^[^\s@,;]+@[^\s@,;]+\.[^\s@,;]+$/.test(String(s)); }
  function num(v) { var n = Number(String(v == null ? '' : v).replace(/[\s,]/g, '')); return isFinite(n) && n > 0 ? n : 0; }
  function fmt(v) { return num(v) ? thousands(num(v)) : clean(v); }
  function thousands(n) { return String(n).replace(/\B(?=(\d{3})+(?!\d))/g, ','); }
  function day(iso) {
    var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || ''));
    return m ? m[3] + '.' + m[2] + '.' + m[1] : '';
  }
  function span(a, b) { var x = day(a), y = day(b); return x && y ? x + ' – ' + y : (x || y); }
  // A laycan with a start and no end is open-ended — «28 NOV ONW» — and is said so, not shown as one day (cases 453, 454).
  // case 332: one date on the right is a cancelling date — it reads «until», the way one date on the left reads «from»
  // v1.32 (case 1023, Montline 29.12.2026): «20–22 DEC / 27–30 DEC» are two loading windows with days of no loading between
  // them — shown as one period they read «20–30 December». `laycan_windows` = 'from/to,from/to' (ISO days) names them;
  // laycan_from and laycan_to stay the first and the last day. Windows that are not two separate ones inside that period
  // (an overlap, no day between, other ends) are not believed — the period is then shown as before.
  function laycanWindows(c) {
    var m = /^(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2}),(\d{4}-\d{2}-\d{2})\/(\d{4}-\d{2}-\d{2})$/.exec(clean(c && c.laycan_windows));
    if (!m || [1, 2, 3, 4].some(function (i) { var d = new Date(m[i] + 'T00:00:00Z'); return isNaN(d) || d.toISOString().slice(0, 10) !== m[i]; })) return null;   // a day that does not exist
    if (m[1] !== c.laycan_from || m[4] !== c.laycan_to || m[2] < m[1] || m[4] < m[3] || !(addDays(m[2], 1) < m[3])) return null;
    return [[m[1], m[2]], [m[3], m[4]]];
  }
  function laycanText(c) { c = c || {}; var w = laycanWindows(c); if (w) return span(w[0][0], w[0][1]) + ' / ' + span(w[1][0], w[1][1]); return c.laycan_from && !c.laycan_to ? t('from ', 'с ') + day(c.laycan_from) : !c.laycan_from && c.laycan_to ? t('until ', 'до ') + day(c.laycan_to) : span(c.laycan_from, c.laycan_to); }
  function qty(c) {
    var a = num(c.qty_min), b = num(c.qty_max), u = c.unit === 'm3' ? 'm3' : 'mt';
    if (!a && !b) return '';
    // case 820: only the upper figure («any upto 6,000 mts») is a limit, not a quantity — it reads «up to»
    if (!a) return t('up to ', 'до ') + thousands(b) + ' ' + u;
    return (b && a !== b ? thousands(a) + ' – ' + thousands(b) : thousands(a)) + ' ' + u;
  }
  // case 820 (Montline 18.12.2026): the tolerance stands beside the quantity — «1,000 mt, approx.» — in the list and the
  // card, in the broker's own words; no percent is invented. `max` cuts a long wording for a list row.
  function qtyText(c, max) {
    var q = qty(c), tol = q ? clean(c.tolerance) : '';
    if (max && tol.length > max) tol = tol.slice(0, max).replace(/\s+\S*$/, '') + '…';
    return [q, tol].filter(Boolean).join(', ');
  }
  function stepName(s) {
    return {
      new: t('Listed', 'В списке'), requested: t('Request sent', 'Запрос отправлен'), quoted: t('Quotation received', 'Котировка получена'),
      firm: t('Firm', 'Фирма'), subs: t('On subjects', 'На сабжектах'), fixed: t('Fixed', 'Зафиксировано'), dropped: t('Dropped', 'Отпало')
    }[s] || s;
  }

  // ---- the letter (always in English: the working language of chartering) ---
  function requestMail(c, p) {
    var q = qty(c), lay = laycanText(c);
    var lines = ['Dear Sirs,', '', 'Please propose M/V ' + clean(p.ship_name) + ' for the following cargo:', ''];
    if (clean(c.enquiry)) lines.push(String(c.enquiry).replace(/\s+$/, ''));
    else {
      lines.push('Cargo: ' + [clean(c.cargo_name), q].filter(Boolean).join(', '));
      lines.push('Loading: ' + [clean(c.load_port), clean(c.load_details)].filter(Boolean).join(', '));
      lines.push('Discharging: ' + [clean(c.discharge_port), clean(c.discharge_details)].filter(Boolean).join(', '));
      if (lay) lines.push('Laycan: ' + lay + (clean(c.laycan_note) ? ' (as written: ' + clean(c.laycan_note) + ')' : ''));
      if (clean(c.tolerance)) lines.push('Quantity tolerance: ' + clean(c.tolerance));
      lines.push('Load/discharge rates: ' + (clean(c.rates) || 'TBC'));   // case 334: not stated is not CQD
      if (formName(c.contract_form)) lines.push('Contract: ' + formName(c.contract_form));
      if (clean(c.terms)) lines.push('Terms: ' + clean(c.terms));
      if (clean(c.commission)) lines.push('Commission: ' + clean(c.commission) + '%');
    }
    if (clean(c.pus)) lines.push('Pick-up surcharge: ' + clean(c.pus));
    if (clean(c.deductible)) lines.push('Deductible: ' + clean(c.deductible));
    lines.push('', 'Kindly advise the open position and date, and your freight idea.', '');
    lines.push('Ref: ' + [clean(c.ref), clean(c.own_ref)].filter(Boolean).join(' / '));
    return {
      to: clean(p.contact_email),
      subject: 'Freight request: ' + [clean(c.cargo_name), q].filter(Boolean).join(' ') + ', ' + clean(c.load_port) + ' / ' + clean(c.discharge_port)
        + (lay ? ', laycan ' + lay : '') + ' — M/V ' + clean(p.ship_name),
      body: lines.join('\n')
    };
  }

  function offerLines(o) {
    var L = [];
    function add(k, v) { if (clean(v)) L.push(k + ': ' + clean(v)); }
    if (!o || (!clean(o.freight) && !clean(o.hire))) return L;
    add('Freight', o.freight); add('Hire per day', o.hire); add('Delivery', o.delivery); add('Redelivery', o.redelivery); add('Duration', o.duration);
    add('Loading rate', o.load_rate); add('Discharging rate', o.discharge_rate); add('Demurrage', o.demurrage); add('Detention', o.detention);
    add('Commission', clean(o.commission) ? clean(o.commission) + '%' : ''); add('Subjects', o.subjects);
    if (o.subjects_until) L.push('Subjects to be lifted by: ' + moment(o.subjects_until));
    if (clean(o.terms)) L.push('Terms:', String(o.terms).replace(/\s+$/, ''));
    if (L.length && o.valid_until) L.push('This offer is valid until ' + moment(o.valid_until) + '.');
    return L;
  }
  function offerMail(c, p, o) {
    var terms = offerLines(o);
    var q = qty(c), lay = laycanText(c);
    var ship = ['M/V ' + clean(p.ship_name), p.imo ? 'IMO ' + p.imo : '', clean(p.ship_type), sizeTxt(p, ', '),
      clean(p.gear), clean(p.built) ? 'built ' + clean(p.built) : '', clean(p.flag) ? clean(p.flag) + ' flag' : ''].filter(Boolean).join(', ');
    if (o && o.nomination === 'sub') ship += ' or substitute';
    if (o && o.nomination === 'tbn') ship = 'Ship to be nominated (TBN), particulars as: ' + ship;
    var open = [clean(p.open_place) || areaName(p.open_area), span(p.open_from, p.open_to)].filter(Boolean).join(', ');
    return {
      to: clean(c.contact_email),
      subject: 'Ship for your cargo ' + [clean(c.cargo_name), q].filter(Boolean).join(' ') + ', ' + clean(c.load_port) + ' / ' + clean(c.discharge_port) + ' — M/V ' + clean(p.ship_name),
      body: ['Dear Sirs,', '', 'For your cargo ' + [clean(c.cargo_name), q].filter(Boolean).join(', ') + ', ' + clean(c.load_port) + ' / ' + clean(c.discharge_port)
        + (lay ? ', laycan ' + lay : '') + ' we can propose:', '', ship, 'Open: ' + open, ''].concat(terms.length ? ['We offer as follows:'].concat(terms, ['']) : ['Please advise if of interest and your freight idea.', '']).concat([
        'Ref: ' + [clean(c.ref), clean(c.own_ref)].filter(Boolean).join(' / ')]).join('\n')
    };
  }

  // ---- requests -----------------------------------------------------------
  function api(method, args) {
    var a = deps.api;
    if (!a || typeof a[method] !== 'function') return Promise.reject('failed');
    return Promise.resolve().then(function () { return a[method].apply(a, args || []); });
  }
  function errCode(err) { return String((err && err.message) || err || 'failed'); }
  function fail(err) {
    var code = errCode(err);
    if (code === 'sign_in') toast(t('Sign in to your Skipi account first.', 'Сначала войдите в аккаунт Skipi.'), 'warn');
    else if (code === 'offline') toast(t('No connection. Try again later.', 'Нет связи. Повторите позже.'), 'warn');
    else if (code === 'not_found') { toast(t('This record no longer exists.', 'Этой записи больше нет.'), 'warn'); state.cargo = null; load(); }
    else if (code === 'bad_imo') toast(t('This IMO number is not valid.', 'Номер ИМО неверный.'), 'warn');
    else if (code === 'bad_email') toast(t('Check the e-mail address.', 'Проверьте адрес почты.'), 'warn');
    else if (code === 'bad_cargo' || code === 'bad_pair') toast(t('Fill in the required fields.', 'Заполните обязательные поля.'), 'warn');
    else if (code === 'no_mail') toast(t('The letter could not be opened in your mail program.', 'Не удалось открыть письмо в почтовой программе.'), 'error');
    else toast(t('Could not complete. Try again.', 'Не получилось. Повторите.'), 'error');
  }
  function call(method, args, done) {
    if (state.busy) return;
    state.busy = true; rerender();
    api(method, args).then(function (res) {
      state.busy = false; done(res || {}); rerender();
    }, function (err) { state.busy = false; fail(err); rerender(); });
  }
  function load() {
    state.busy = true;
    Promise.all([api('list'), api('positions')].concat(ALL_KINDS.map(function (k) { return api('items', [k]); }))).then(function (res) {
      state.busy = false; state.cargoes = (res[0] && res[0].cargoes) || []; state.positions = (res[1] && res[1].positions) || [];
      ALL_KINDS.forEach(function (k, i) { state.items[k] = (res[2 + i] && res[2 + i].items) || []; });
      state.view = 'ready'; rerender(); loadMarket();
      if (state.section === 'bazar' || state.section === 'circ') loadPulse();
      if (state.section === 'circ') loadStats();
    }, function (err) {
      state.busy = false; state.view = errCode(err) === 'sign_in' ? 'signin' : 'offline'; rerender();
    });
  }
  // The shared market (CONTRACT v1.3): records supplied by Skipi, the same for every account, read-only. Ids are strings «m<number>».
  // v1.6.2 (cases 626, 709): the market is read again — on coming back to Bazar when the last reading is older than a
  // minute, and every ten minutes while the screen is on show; the ring of age and «hours left» are redrawn with it.
  // A reading in the background does not redraw a form in progress and keeps the lists where they were scrolled;
  // when it fails, the list read before stays.
  var MARKET_FRESH = 60000, MARKET_EVERY = 600000, marketTimer = null;
  function loadMarket(background) {
    if (!deps.api || typeof deps.api.market !== 'function') { state.market = { cargoes: [], positions: [] }; state.marketRead = true; return; }
    state.marketAt = Date.now();
    api('market').then(function (res) {
      function take1(list) { return ((res && list) || []).filter(function (x) { return x && /^m\d+$/.test(String(x.id)); }).map(function (x) { var o = {}; Object.keys(x).forEach(function (k) { o[k] = x[k]; }); o.id = String(x.id); o.shared = true; o.source = 'market'; return o; }); }
      var was = {}, next = { cargoes: take1(res && res.cargoes), positions: take1(res && res.positions) };
      state.market.cargoes.concat(state.market.positions).forEach(function (x) { was[x.id] = true; });
      // v1.10 (case 796): a record that came with this reading is lit up briefly — only when the board was already there
      if (background && (state.market.cargoes.length || state.market.positions.length)) next.cargoes.concat(next.positions).forEach(function (x) { if (!was[x.id]) state.fresh[x.id] = Date.now(); });
      state.market = next; state.marketFailed = false; state.marketRead = true;
      if (!background) rerender(); else if (!typing()) redrawInPlace(); else state.pendingDraw = true;
    }, function () {
      // case 818: a reading that failed is not «no records»: the board keeps what it had, says so when it is empty, and the next
      // pulse (or opening Bazar) asks again at once
      if (!background) state.market = { cargoes: [], positions: [] };
      state.marketFailed = true; state.marketRead = true; state.marketAt = 0;
      if (!state.market.cargoes.length && !state.market.positions.length) { if (!typing()) redrawInPlace(); else state.pendingDraw = true; }
    });
  }
  // case 818: an empty list says why — the market could not be read, the search or filter matched nothing, or there is nothing yet
  function emptyText(searched, mine, text, board) {
    // v1.14.1 (case 821): the first reading has not come back yet — the list is not empty, it is still on its way
    if (!state.marketRead && !mine) return esc(t('Loading the market…', 'Читаю рынок…'));
    if (state.marketFailed && !mine) return esc(t('The market could not be read just now. Skipi will read it again.', 'Рынок сейчас не прочитался. Skipi прочитает его снова.'))
      + ' <button type="button" class="scm-btn" data-qa="market-retry" onclick="SkipiChartering.refreshMarket()">' + esc(t('Read again', 'Прочитать снова')) + '</button>';
    if (!searched) return esc(text);
    // Case 894 (owner 19.12.2026): «Nothing matches this search or filter» left a person with a real need at a dead end.
    // The note names what limits the list — the words, the filter, or both — and lifts it with one press.
    var q = clean(board === 'fleet' ? state.fq : state.q), n = board ? activeCount(state.flt[board]) : 0;
    if (!board || (!q && !n)) return esc(t('Nothing matches this search or filter.', 'По этому поиску или фильтру ничего нет.'));
    var on = n === 1 ? t('the filter that is on (1)', 'включённым фильтром (1)') : t('the filters that are on (' + n + ')', 'включёнными фильтрами (' + n + ')');
    var say = q && n ? t('Nothing matches «' + q + '» with ' + on + '.', 'По запросу «' + q + '» с ' + on + ' ничего нет.')
      : q ? t('Nothing on the market of the last 96 hours matches «' + q + '». Check the spelling or try a port, an area or a cargo.', 'На рынке за последние 96 часов по запросу «' + q + '» ничего нет. Проверьте написание или попробуйте порт, район или груз.')
        : t('Nothing passes ' + on + '.', 'Ничего не проходит с ' + on + '.');
    var lift = q && n ? t('Clear the search and the filter', 'Сбросить поиск и фильтр') : q ? t('Clear the search', 'Сбросить поиск') : t('Clear the filter', 'Сбросить фильтр');
    return esc(say) + ' <button type="button" class="scm-btn scm-small" data-qa="empty-clear-' + board + '" onclick="SkipiChartering.clearSearch(\'' + board + '\')">' + esc(lift) + '</button>';
  }
  // Case 1011: a form the person has typed into is not dropped by a press beside it — a row of the list, another section.
  // `state.touched` is the form object itself: a form that was closed or replaced is no longer the one that was touched.
  function keepForm() {
    if (!state.touched || (state.touched !== state.form && state.touched !== state.posform)) return false;
    toast(t('This form is not saved yet — press Save or Cancel first.', 'Эта форма ещё не сохранена — сначала нажмите «Сохранить» или «Отмена».'), 'warn');
    return true;
  }
  function freshenMarket() { if (Date.now() - state.marketAt > MARKET_FRESH) loadMarket(true); }
  function typing() {
    if (state.busy || state.form || state.pform || state.posform || state.oform || state.iform || state.sform || state.tform || state.fltform || state.wiz || state.compose) return true;
    var a = typeof document !== 'undefined' && document.activeElement;
    return !!(a && root && typeof root.contains === 'function' && root.contains(a) && /^(INPUT|TEXTAREA|SELECT)$/.test(a.tagName || ''));
  }
  function redrawInPlace() {
    var kept = {}, any = false;
    function scrollers(each) { if (!root || typeof root.querySelectorAll !== 'function') return; var n = {}; Array.prototype.forEach.call(root.querySelectorAll('[class]'), function (el) { var k = String(el.className); n[k] = (n[k] || 0) + 1; each(k + '#' + n[k], el); }); }
    scrollers(function (k, el) { if (el.scrollTop > 0) { kept[k] = el.scrollTop; any = true; } });
    var anchor = rowInView();
    rerender();
    if (any) scrollers(function (k, el) { if (kept[k]) el.scrollTop = kept[k]; });
    holdRow(anchor);
  }
  // v1.10 (case 796): «при поступлении данных не сдвигать просматриваемую строку». The first record row that stands in
  // view before a redraw is found again after it and put back where it was: new rows above it do not push it down.
  function rowInView() {
    if (!root || typeof root.querySelectorAll !== 'function') return null;
    var rows = root.querySelectorAll('[data-qa^="board-cargo-"],[data-qa^="board-pos-"]');
    for (var i = 0; i < rows.length; i++) {
      var r = rows[i].getBoundingClientRect ? rows[i].getBoundingClientRect() : null;
      if (r && r.bottom > 0 && r.height > 0) return { qa: rows[i].getAttribute('data-qa'), top: r.top };
    }
    return null;
  }
  function holdRow(anchor) {
    if (!anchor || !root || typeof root.querySelector !== 'function') return;
    var el = root.querySelector('[data-qa="' + anchor.qa + '"]'); if (!el || !el.getBoundingClientRect) return;
    var shift = el.getBoundingClientRect().top - anchor.top; if (Math.abs(shift) < 1) return;
    // the scroller may be the home's own container above the module (Skipi web: `.editor`), so the search goes up the page
    for (var box = el.parentNode; box && box.nodeType === 1; box = box.parentNode) {
      if (box.scrollHeight > box.clientHeight + 1 && box.clientHeight > 0 && /(auto|scroll)/.test((typeof getComputedStyle === 'function' ? getComputedStyle(box).overflowY : '') || '')) { box.scrollTop += shift; return; }
    }
    if (typeof window !== 'undefined' && typeof window.scrollBy === 'function') window.scrollBy(0, shift);
  }
  function onShow() { return !(typeof document !== 'undefined' && document.visibilityState === 'hidden') && !(root && typeof root.getClientRects === 'function' && root.getClientRects().length === 0); }
  function watchMarket() {
    if (marketTimer !== null && typeof clearTimeout === 'function') clearTimeout(marketTimer);
    marketTimer = setTimeout(function () {
      marketTimer = null;
      if (!root || root.isConnected === false) return;   // taken off the page: the next mount starts the watch again
      if (state.view === 'ready' && onShow()) loadMarket(true);
      watchMarket();
    }, MARKET_EVERY);
    if (marketTimer && typeof marketTimer.unref === 'function') marketTimer.unref();
  }
  // ---- v1.10 «Bazar is alive» (case 796, Montline 15.12.2026) ---------------------------------------------------------
  // The home may give `api.pulse()` → {pulse: {cargoes, positions, new_cargoes, new_positions}, events: [{kind, at, id,
  // title}], online: n | null}, `api.seen(id)`, `api.contact(id)` and `api.stats()` → {items: [{id, views, contacts,
  // matches}]} (CONTRACT v1.10). Without them nothing of this is drawn. The pulse is read every minute while Bazar is on
  // show; when it counts more than the board holds, the board is read again in the background.
  var PULSE_EVERY = 60000, TICK_EVERY = 5000, FRESH_MS = 8000, pulseTimer = null, tickTimer = null;
  function onBazar() { return state.view === 'ready' && (state.section === 'bazar' || state.section === 'circ'); }
  function loadPulse() {
    if (!deps.api || typeof deps.api.pulse !== 'function') return;
    api('pulse').then(function (res) {
      var p = res && res.pulse; if (!p) return;
      var before = state.pulse;
      state.pulse = p; state.online = typeof res.online === 'number' ? res.online : null;
      state.source = res.source && /^(ok|delayed)$/.test(res.source.state) ? res.source : null;
      state.events = ((res && res.events) || []).filter(function (e) { return e && e.title && /^(cargo|position|match)$/.test(e.kind); }).slice(0, 12);
      if (state.ev >= state.events.length) state.ev = 0;
      var known = state.market.cargoes.length + state.market.positions.length;
      // case 818: the market says there are records and the board has none (a reading came back empty or failed) — read it again
      if ((before && (p.cargoes + p.positions !== before.cargoes + before.positions || p.new_cargoes + p.new_positions > (before.new_cargoes + before.new_positions)) && known)
        || (!known && p.cargoes + p.positions > 0) || state.marketFailed) loadMarket(true);
      if (state.section === 'circ') loadStats();
      drawPulse();
    }, function () { /* the pulse is a hint: when it fails, the board stays as it is */ });
  }
  function loadStats() {
    if (!deps.api || typeof deps.api.stats !== 'function') return;
    api('stats').then(function (res) {
      var by = {}; ((res && res.items) || []).forEach(function (x) { if (x && x.id !== undefined) by[String(x.id)] = x; });
      state.stats = by; if (!typing()) redrawInPlace(); else state.pendingDraw = true;
    }, function () { /* counters stay as they were */ });
  }
  function drawPulse() {
    var el = root && typeof root.querySelector === 'function' ? root.querySelector('[data-qa="bazar-pulse"]') : null;
    if (el && el.parentNode && typeof document !== 'undefined') { var box = document.createElement('div'); box.innerHTML = pulseHtml(); if (box.firstChild) el.parentNode.replaceChild(box.firstChild, el); }
    else if (!typing()) redrawInPlace();
  }
  function watchPulse() {
    if (pulseTimer !== null && typeof clearTimeout === 'function') clearTimeout(pulseTimer);
    pulseTimer = setTimeout(function () {
      pulseTimer = null;
      if (!root || root.isConnected === false) return;
      if (onBazar() && onShow()) loadPulse();
      watchPulse();
    }, PULSE_EVERY);
    if (pulseTimer && typeof pulseTimer.unref === 'function') pulseTimer.unref();
    if (tickTimer !== null && typeof clearTimeout === 'function') clearTimeout(tickTimer);
    (function tick() {
      tickTimer = setTimeout(function () {
        tickTimer = null;
        if (!root || root.isConnected === false) return;
        if (!state.evPause && !state.evHold && state.events.length > 1 && onBazar() && onShow()) { state.ev = (state.ev + 1) % state.events.length; drawTicker(); }
        tick();
      }, TICK_EVERY);
      if (tickTimer && typeof tickTimer.unref === 'function') tickTimer.unref();
    })();
  }
  // Case 897 (owner 19.12.2026): two look-alike records both read «yesterday». Days are counted by the viewer's own calendar,
  // and from yesterday on the clock time stands beside: «yesterday, 14:51», «2 days ago, 17.12 11:39».
  function ago(at) {
    if (at === null || at === undefined) return '';
    var min = Math.floor((Date.now() - at) / 60000);
    if (min < 2) return t('just now', 'только что');
    if (min < 60) return min + t(' min ago', ' мин назад');
    var d = new Date(at), two = function (n) { return (n < 10 ? '0' : '') + n; }, noon = function (x) { return new Date(x.getFullYear(), x.getMonth(), x.getDate(), 12).getTime(); };
    var days = Math.round((noon(new Date()) - noon(d)) / 86400000), clock = two(d.getHours()) + ':' + two(d.getMinutes());
    if (days < 1) return Math.floor(min / 60) + t(' h ago', ' ч назад');
    if (days === 1) return t('yesterday', 'вчера') + ', ' + clock;
    return days + t(' days ago', ' дн. назад') + ', ' + two(d.getDate()) + '.' + two(d.getMonth() + 1) + ' ' + clock;
  }
  // The viewer's own clock: «14:51» today, «21.12 11:30» on another day.
  function clockDay(at) {
    var d = new Date(at), now = new Date(), clock = two(d.getHours()) + ':' + two(d.getMinutes());
    return d.toDateString() === now.toDateString() ? clock : two(d.getDate()) + '.' + two(d.getMonth() + 1) + ' ' + clock;
  }
  function ageText(x) {
    var at = x && (x.shared || pubState(x) === 'live') ? signalAt(x) : null;
    return at === null ? '' : '<span class="scm-ago" data-qa="age-text">' + esc(ago(at)) + '</span>';
  }
  function isFresh(x) { var at = x && state.fresh[x.id]; return !!at && Date.now() - at < FRESH_MS; }
  function eventWord(e) {
    return e.kind === 'cargo' ? t('New cargo', 'Новый груз') : e.kind === 'position' ? t('Ship open', 'Судно открыто')
      : t('Possible match', 'Возможное совпадение');
  }
  function eventAt(e) { return stamp(e.at); }
  function tickerInner() {
    var e = state.events[state.ev]; if (!e) return '';
    return '<button type="button" class="scm-tick-open" data-qa="pulse-event" onclick="SkipiChartering.openEvent(' + state.ev + ')">'
      + '<b class="scm-tick-k scm-tick-' + esc(e.kind) + '">' + esc(eventWord(e)) + '</b> <span class="scm-tick-t">' + esc(clean(e.title)) + '</span> '
      + '<span class="scm-ago">' + esc(ago(eventAt(e))) + '</span></button>';
  }
  function drawTicker() {
    var el = root && typeof root.querySelector === 'function' ? root.querySelector('[data-qa="pulse-ticker"]') : null;
    if (el) el.innerHTML = tickerInner();
  }
  function pulseHtml() {
    var p = state.pulse; if (!p || circ()) return '';
    var n = function (v) { return Number(v) || 0; };
    // v1.21 (case 960, owner 22.12.2026): «обновлено» — по последней успешной проверке источника, не по последней записи; при сбое —
    // «обновление задерживается с …», и «+0 / +0» за час не выдаётся за подтверждённый ноль.
    var src = state.source, late = !!src && src.state === 'delayed', at = src ? stamp(late ? src.since : src.checked_at) : null;
    // v1.21.1 (case 940, Montline 21–22.12.2026: «297 ships» above a list of 276 rows): the header counts what the lists show. The market
    // sends publications; the Fleet shows one ship as one row, whoever sent it — so a ship is one here too, and the title says what the
    // numbers are made of. Until the board is read, the numbers of the market itself stand.
    var read = state.marketRead && !state.marketFailed, mc = state.market.cargoes, mp = state.market.positions, ships = read ? oneRowPerShip(mp) : null;
    var nCargo = read ? mc.length : n(p.cargoes), nShips = read ? ships.length : n(p.positions);
    var made = !read ? '' : t('Market records of the last 96 hours, as the lists show them. Cargoes: ', 'Записи рынка за последние 96 часов, как их показывают списки. Грузов: ') + nCargo
      + t(' (timed out: ', ' (срок вышел: ') + mc.filter(function (c) { return !!timedOut(c); }).length + t('). Ships: ', '). Судов: ') + nShips
      + t(' - one ship is one row; publications received: ', ' — одно судно одной строкой; получено публикаций: ') + mp.reduce(function (a, x) { return a + Math.max(1, Math.floor(num(x.repeats)) || 1); }, 0)
      + t('; dates passed: ', '; даты прошли: ') + ships.filter(function (g) { return posStale(g.x); }).length + '.';
    var h = '<div class="scm-pulse' + (late ? ' scm-pulse-is-late' : '') + '" data-qa="bazar-pulse" role="status" aria-live="off"><span class="scm-pulse-dot" aria-hidden="true"></span>'
      + '<span class="scm-pulse-n" data-qa="pulse-counts"' + (made ? ' title="' + esc(made) + '"' : '') + '><b>' + nCargo + '</b> ' + esc(t('cargoes', 'грузов')) + ' · <b>' + nShips + '</b> ' + esc(t('ships', 'судов')) + '</span>'
      + (late ? '<span class="scm-pulse-late" data-qa="pulse-delayed">' + esc(t('Updates delayed', 'Обновление задерживается') + (at === null ? '' : t(' since ', ' с ') + clockDay(at))) + '</span>'
        : '<span class="scm-pulse-new" data-qa="pulse-new">' + esc(t('last hour: ', 'за час: ')) + '+' + n(p.new_cargoes) + ' / +' + n(p.new_positions) + '</span>'
          + (at === null ? '' : '<span class="scm-pulse-at" data-qa="pulse-updated">' + esc(t('Updated ', 'Обновлено ') + clockDay(at)) + '</span>'))
      + (typeof state.online === 'number' ? '<span class="scm-pulse-on" data-qa="pulse-online">' + state.online + ' ' + esc(t('chartering desks online', 'фрахтовиков онлайн')) + '</span>' : '');
    if (state.events.length) h += '<span class="scm-tick" data-qa="pulse-ticker" onmouseenter="SkipiChartering.tickerHold(true)" onmouseleave="SkipiChartering.tickerHold(false)">' + tickerInner() + '</span>'
      + '<button type="button" class="scm-tick-stop" data-qa="pulse-pause" aria-pressed="' + (state.evPause ? 'true' : 'false') + '" title="' + esc(state.evPause ? t('Run the events', 'Запустить события') : t('Stop the events', 'Остановить события')) + '" onclick="SkipiChartering.tickerPause()">' + (state.evPause ? '&#9654;' : '&#10073;&#10073;') + '</button>';
    return h + '</div>';
  }
  function statChips(x) {
    var s = circ() && x && !x.shared ? state.stats[String(x.id)] : null; if (!s) return '';
    return '<span class="scm-chip scm-stat" data-qa="circ-stats-' + esc(String(x.id)) + '">' + esc(t('views ', 'просмотры ') + (Number(s.views) || 0)) + ' · ' + esc(t('matches ', 'совпадения ') + (Number(s.matches) || 0))
      + ' · ' + esc(t('steps to contact ', 'переходы к связи ') + (Number(s.contacts) || 0)) + '</span>';
  }
  function noteSeen(x) { if (x && x.shared && deps.api && typeof deps.api.seen === 'function') api('seen', [String(x.id)]).then(null, function () { /* a count is not worth a word */ }); }
  function noteContact(x) { if (x && x.shared && deps.api && typeof deps.api.contact === 'function') api('contact', [String(x.id)]).then(null, function () { /* the same */ }); }
  function allCargoes() { return state.cargoes.concat(state.market.cargoes); }
  function allPositions() { return state.positions.concat(state.market.positions); }
  // ---- v1.4 «My Circulations» (owner 05.12.2026, cases 566 / 567) ----------------------------------------------
  // «Из этого модуля брокер публикует и рассылает свои предложения по грузам и открытым позициям судов. Лента My
  // Circulations выглядит так же, как Bazar… он видит только те сигналы, которые сам опубликовал в Bazar. В общей ленте
  // Bazar подсвечивать зелёным только сигналы, которые просматривающий ленту брокер сам опубликовал».
  // A record of the account is published by the server: `published_at` (UTC, YYYY-MM-DDTHH:MM) is set on
  // `saveCargo / savePosition` with `published: true` and cleared with `published: false`. Other accounts get it in
  // their market for 96 hours; the author sees it here, green on the board.
  var PUB_HOURS = 96;
  function circ() { return state.section === 'circ'; }
  function pubAt(x) { var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String((x && x.published_at) || '')); return m ? Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]) : null; }
  // '' — not published; 'live' — on the market now; 'expired' — published more than 96 hours ago
  function pubState(x) { var at = !x || x.shared ? null : pubAt(x); return at === null ? '' : (Date.now() - at) < PUB_HOURS * 3600000 ? 'live' : 'expired'; }
  // v1.6 (case 349, owner 07.12.2026): «все публикации в общем порядке по времени, свежие сверху; свои выделены зелёным
  // и стареют в общей ленте наравне с остальными. Вернуть круговой индикатор возраста сигнала: постепенно заполняется,
  // меняет цвет с зелёного на жёлтый и затем на красный». One moment for every record: a market record's `listed_at`,
  // an own published record's `published_at` (both UTC), otherwise when the own record was listed.
  function signalAt(x) { return !x ? null : (!x.shared && pubState(x) === 'live') ? pubAt(x) : stamp(x.listed_at); }
  function byNewest(list) {
    return list.map(function (x, i) { return [x, i, signalAt(x) || 0]; }).sort(function (a, b) { return (b[2] - a[2]) || (a[1] - b[1]); }).map(function (a) { return a[0]; });
  }
  // The ring of age: only a signal that stands on the market has one. It fills over the 96 hours the market keeps a
  // signal; green for the first half, yellow up to 80 hours, red for the last 16.
  function ageRing(x) {
    var at = x && (x.shared || pubState(x) === 'live') ? signalAt(x) : null; if (at === null) return '';
    var part = Math.min(1, Math.max(0, (Date.now() - at) / (PUB_HOURS * 3600000))), left = Math.max(0, Math.ceil((1 - part) * PUB_HOURS)), len = 2 * Math.PI * 6;
    return '<svg class="scm-age scm-age-' + (part < 0.5 ? 'fresh' : part < 5 / 6 ? 'mid' : 'old') + '" data-qa="age-ring" data-part="' + Math.round(part * 100) + '" viewBox="0 0 16 16" width="14" height="14" role="img" aria-label="'
      + esc(t('on the market, hours left: ', 'на рынке, осталось часов: ') + left) + '"><title>' + esc(t('On the market for 96 hours. Hours left: ', 'На рынке 96 часов. Осталось часов: ') + left) + '</title>'
      + '<circle class="scm-age-track" cx="8" cy="8" r="6"/><circle class="scm-age-fill" cx="8" cy="8" r="6" transform="rotate(-90 8 8)" stroke-dasharray="' + (part * len).toFixed(1) + ' ' + len.toFixed(1) + '"/></svg>';
  }
  // Case 336 (Montline, owner 10.12.2026): before Save the form says who will see the record.
  function audienceHtml(qa) {
    var text = circ() ? t('Goes to Bazar at once: every Chartering account sees it for 96 hours.', 'Сразу уходит на Базар: все аккаунты «Фрахтования» видят его 96 часов.')
      : t('Stays in your account only. Other accounts see it only after «Publish to Bazar».', 'Остаётся только в вашем аккаунте. Другие аккаунты увидят его только после «Опубликовать на Базаре».');
    return '<div class="scm-note" data-qa="' + qa + '">' + esc(text) + '</div>';
  }
  function pubLine(x) {
    var st = pubState(x), when = String(x.published_at || '').replace('T', ' ') + ' UTC';
    return st === 'live' ? t('on the Skipi market since ', 'на рынке Skipi с ') + when + t(' — other participants see it for 96 hours', ' — другие участники видят 96 часов')
      : st === 'expired' ? t('was on the Skipi market from ', 'было на рынке Skipi с ') + when + t(' — the 96 hours have passed', ' — 96 часов прошли') : '';
  }
  function pubButtons(x, kind) {
    if ((x.source || 'mine') === 'market') return '';   // a record copied from the market is somebody else's signal
    var st = pubState(x);
    return (st === 'live' ? btn(t('Withdraw from Bazar', 'Снять с Базара'), 'publish(\'' + kind + '\',false)', { qa: kind + '-withdraw' })
      : btn(st === 'expired' ? t('Publish again', 'Опубликовать снова') : t('Publish to Bazar', 'Опубликовать на Базаре'), 'publish(\'' + kind + '\',true)', { primary: true, qa: kind + '-publish' }))
      + btn(t('Send by mail', 'Разослать письмом'), 'circulate(\'' + kind + '\')', { qa: kind + '-circulate' });
  }
  // The text of a circular, as it goes into a letter: the user's own enquiry text when there is one, the facts otherwise.
  function circularMail(x, kind) {
    var lines = [], subject;
    if (kind === 'cargo') {
      subject = [clean(x.cargo_name), qty(x), clean(x.load_port) + ' / ' + clean(x.discharge_port)].filter(Boolean).join(' ').toUpperCase();
      if (clean(x.enquiry)) lines.push(String(x.enquiry).replace(/\s+$/, ''));
      else [['Cargo', [clean(x.cargo_name), qty(x)].filter(Boolean).join(', ')], ['Loading', [clean(x.load_port), clean(x.load_details)].filter(Boolean).join(', ')],
        ['Discharging', [clean(x.discharge_port), clean(x.discharge_details)].filter(Boolean).join(', ')], ['Laycan', (laycanWindows(x) ? laycanText(x) : span(x.laycan_from, x.laycan_to)) + (clean(x.laycan_note) ? ' (as written: ' + clean(x.laycan_note) + ')' : '')],
        ['Rates', clean(x.rates)], ['Terms', clean(x.terms)]].forEach(function (r) { if (r[1]) lines.push(r[0] + ': ' + r[1]); });
    } else {
      subject = ('MV ' + clean(x.ship_name) + ' OPEN ' + (clean(x.open_place) || '') + ' ' + span(x.open_from, x.open_to)).replace(/\s+/g, ' ').trim().toUpperCase();
      [['Ship', [clean(x.ship_name), x.imo ? 'IMO ' + x.imo : '', clean(x.ship_type)].filter(Boolean).join(', ')], ['Deadweight', num(x.dwt) ? thousands(num(x.dwt)) + ' mt' : ''],
        ['DWCC', num(x.dwcc) ? thousands(num(x.dwcc)) + ' mt' : ''], ['Capacity', capacityText(x)], ['Gear', clean(x.gear)], ['Built / flag', [clean(x.built), clean(x.flag)].filter(Boolean).join(' / ')],
        ['Open', [clean(x.open_place), span(x.open_from, x.open_to)].filter(Boolean).join(', ')]].forEach(function (r) { if (r[1]) lines.push(r[0] + ': ' + r[1]); });
    }
    return { to: '', subject: subject, body: lines.join('\n') };
  }
  function idArg(x) { return x.shared ? "'" + String(x.id).replace(/[^m0-9]/g, '') + "'" : Number(x.id); }
  function publisher(x) { return [clean(x.contact_name) || clean(x.company), clean(x.contact_email), clean(x.contact_phone)].filter(Boolean).join(' · '); }
  // v1.7 (owner 14–15.12.2026, case 782): the home shows Bazar to a guest without an account and passes deps.join. The market
  // comes to the guest without the publisher; what needs an account goes to the home at once, instead of a form that could
  // not be saved.
  function guest() { return typeof deps.join === 'function'; }
  function join(reason, kind, x) {
    if (!guest()) return false;
    try { deps.join({ reason: reason, kind: kind, id: x ? String(x.id) : '', ref: x ? clean(x.ref) : '' }); } catch (e) { /* the home's own business */ }
    return true;
  }
  // v1.15 (case 901, Montline 19.12.2026): a circular sent from «noreply@» asked in its text to reply to another box, and
  // «Write to the publisher» put the no-reply sender into «To». The home names every address of the letter with its source
  // (`contact_options`) and says when the reply address is not certain (`contact_check`); an address from free text never
  // replaces the addressee by itself — the person chooses.
  function addrOptions(x) { return (x && Array.isArray(x.contact_options) ? x.contact_options : []).filter(function (a) { return a && validEmail(clean(a.email)); }); }
  function addrSource(a) {
    return [{ reply_to: t('reply address set by the sender', 'адрес ответа, заданный отправителем'), sender: t('sender of the circular', 'отправитель рассылки'),
      text: t('named in the text of the circular', 'назван в тексте рассылки') }[a.source] || '',
      a.noreply ? t('does not take replies', 'ответы не принимает') : '', a.foreign ? t('another domain than the sender — check it', 'домен не тот, что у отправителя, — проверьте') : ''].filter(Boolean).join(', ');
  }
  function addrOf(to) {
    var hit = null; to = clean(to).toLowerCase();
    if (to) state.market.cargoes.concat(state.market.positions).some(function (x) {
      if (clean(x.contact_email).toLowerCase() !== to || !(clean(x.contact_check) || addrOptions(x).length > 1)) return false;
      hit = { check: clean(x.contact_check), options: addrOptions(x) }; return true;
    });
    return hit;
  }
  // task 149: «Supplied by: Skipi» on every market record repeated «Skipi market»; another supplier is still named
  function suppliedLine(x) { var v = clean(x.supplier); return v && v.toLowerCase() !== 'skipi' ? line(t('Supplied by', 'Поставщик сигнала'), v) : ''; }
  function addrLine(x) {
    if (!clean(x.contact_check)) return '';
    // task 149: the warning that keeps a letter from going to the wrong address stood as one more grey line of the card
    return '<div class="scm-line scm-line-warn" data-qa="reply-addr-warn" role="note"><span class="scm-line-k">' + esc(t('Reply address', 'Адрес для ответа')) + '</span><span class="scm-line-v">'
      + esc(t('not confirmed', 'не подтверждён') + ': ' + addrOptions(x).map(function (a) { return clean(a.email) + ' (' + addrSource(a) + ')'; }).join('; ')) + '</span></div>';
  }
  function addrHtml() {
    var a = state.compose.addr; if (!a) return '';
    var lead = a.check === 'choose' ? t('Choose the address: the circular does not say plainly where to reply, so «To» is not filled in for you.', 'Выберите адрес: рассылка не говорит однозначно, куда отвечать, поэтому «Кому» не заполнено за вас.')
      : a.check === 'noreply' ? t('The circular came from an address that does not take replies. Look for an address or a phone in its original text and enter it yourself.', 'Рассылка пришла с адреса, который ответы не принимает. Найдите адрес или телефон в исходном тексте и впишите сами.')
        : t('The circular names more than one address.', 'В рассылке названо несколько адресов.');
    return '<div class="scm-addr" data-qa="compose-addr"><div class="scm-hint">' + esc(lead) + '</div>' + a.options.map(function (o, i) {
      return '<div class="scm-addr-row">' + btn(clean(o.email), 'useAddress(' + i + ')', { small: true, primary: clean(state.compose.to).toLowerCase() === clean(o.email).toLowerCase(), qa: 'compose-addr-' + i })
        + '<span class="scm-hint">' + esc(addrSource(o)) + '</span></div>';
    }).join('') + '</div>';
  }
  function publisherLine(x) { return line(t('Publisher', 'Публикатор'), publisher(x) || (guest() ? t('shown to Skipi Chartering accounts', 'видят аккаунты Skipi «Фрахтование»') : '')); }
  // A market ship may come without its name (to a guest — always): it is called by its type.
  // v1.14.2 (case 821): the subject of a letter to the publisher of a market record names the cargo or the ship in the publisher's
  // own words — they do not know our reference, it only follows in brackets. English: the letter goes to a third party.
  function sharedSubject(x, isCargo) {
    var what = isCargo
      ? [[clean(x.cargo_name), qty(x)].filter(Boolean).join(' '), [portsText(x, 'load'), portsText(x, 'discharge')].filter(Boolean).join(' → ')].filter(Boolean).join(', ')
      : [clean(x.ship_name) || clean(x.ship_type), clean(x.open_place) ? 'open ' + clean(x.open_place) : ''].filter(Boolean).join(', ');
    return 'Re: ' + [what, clean(x.ref) ? (what ? '(' + clean(x.ref) + ')' : clean(x.ref)) : ''].filter(Boolean).join(' ');
  }
  // A guest of the public Bazar is not shown ship names at all — there the type stands as the title. To an account a ship
  // without a name says so (case 871, Montline 18.12.2026: «open hatch» read as a ship's name); the type stays a particular.
  // ---- v1.23 (case 825, owner 22.12.2026): the side profile of a ship - «кораблик» --------------------------------
  // The owner's order: a drawing for every ship of Bazar, in ONE scale - 0.34 px per metre of length in a row of Fleet,
  // the frame 16 px high, the waterline on one level, so that ships compare by eye; the card shows the same drawing five
  // times larger; a ship with no drawing of its own gets the generic outline (its size says nothing). A record carries
  // GEOMETRY in `profile` - filled rectangles [x, y, w, h], lines [x1, y1, x2, y2, px] (a jib of a crane) and closed filled
  // polygons [x1, y1, x2, y2, …] in metres, the form the vessel card of the server keeps. The picture is built from the
  // numbers only: nothing a record carries is put into the page as markup, and a value of another form is not drawn at all.
  // A guest who is not shown the name of a ship is not shown its own drawing either - the ship could be told by it.
  var SHIP_PX = { mini: 0.34, big: 1.7 }, SHIP_H = { mini: 16, big: 80 }, SHIP_TOP = 36, SHIP_FRAME = 39.6;
  var SHIP_GENERIC_LOA = 110, SHIP_GENERIC_STROKE = { mini: 1.3, big: 2 };
  var SHIP_GENERIC = [[0, -4.8, 110, -5.6, 103.4, 1.44, 4.4, 1.44], [3.3, -4.8, 3.3, -17.3, 19.8, -17.3, 19.8, -4.8], [7.42, -17.3, 7.42, -20.8, 10.72, -20.8, 10.72, -17.3]];
  function shipNum(x) { return typeof x === 'number' && isFinite(x) ? x : null; }
  function shipShapes(list, loa) {
    if (!Array.isArray(list) || !list.length || list.length > 64) return null;
    var out = [];
    for (var i = 0; i < list.length; i++) {
      var s = list[i], n = Array.isArray(s) ? s.length : 0, nums = [];
      if (n !== 4 && n !== 5 && !(n >= 6 && n <= 128 && n % 2 === 0)) return null;
      for (var k = 0; k < n; k++) { var v = shipNum(s[k]); if (v === null) return null; nums.push(Math.round(v * 100) / 100); }
      if (n === 4 && (nums[2] <= 0 || nums[3] <= 0)) return null;
      if (n === 5 && (nums[4] < 0.5 || nums[4] > 3)) return null;
      var pts = n === 4 ? [nums[0], nums[1], nums[0] + nums[2], nums[1] + nums[3]] : n === 5 ? nums.slice(0, 4) : nums;
      for (var j = 0; j < pts.length; j++) if (j % 2 === 0 ? (pts[j] < -2 || pts[j] > loa + 2) : (pts[j] < -60 || pts[j] > 10)) return null;
      out.push(nums);
    }
    return out;
  }
  function shipProfile(p) {
    var d = p && p.profile, loa = d && typeof d === 'object' && d.v === 1 ? shipNum(d.loa) : null;
    if (loa === null || loa < 10 || loa > 500) return null;
    var mini = shipShapes(d.mini, loa), big = shipShapes(d.big, loa);
    return mini && big ? { loa: Math.round(loa * 10) / 10, mini: mini, big: big } : null;
  }
  function shipPath(s) { var d = ''; for (var i = 0; i < s.length; i += 2) d += (i ? ' L' : 'M') + s[i] + ',' + s[i + 1]; return d + ' Z'; }
  // view: 'mini' - a row of Fleet, 'big' - the card. The ship's own drawing needs the name to be shown (see above).
  // task 149 (owner 28.12.2026): in a list the same grey outline at 20 ships of 22 said nothing — a list draws only the
  // ships that have a drawing of their own; the open card keeps the outline («no drawing yet»).
  function shipIcon(p, view) {
    var own = clean(p && p.ship_name) ? shipProfile(p) : null, loa = own ? own.loa : SHIP_GENERIC_LOA, body = '';
    if (!own && view === 'mini') return '';
    (own ? own[view] : SHIP_GENERIC).forEach(function (s) {
      body += !own ? '<path d="' + shipPath(s) + '" fill="none" stroke="currentColor" stroke-width="' + SHIP_GENERIC_STROKE[view] + '" stroke-linejoin="round" vector-effect="non-scaling-stroke"/>'
        : s.length === 4 ? '<rect x="' + s[0] + '" y="' + s[1] + '" width="' + s[2] + '" height="' + s[3] + '" fill="currentColor"/>'
        : s.length === 5 ? '<line x1="' + s[0] + '" y1="' + s[1] + '" x2="' + s[2] + '" y2="' + s[3] + '" stroke="currentColor" stroke-width="' + s[4] + '" stroke-linecap="round" vector-effect="non-scaling-stroke"/>'
        : '<path d="' + shipPath(s) + '" fill="currentColor"/>';
    });
    return '<svg class="scm-ship scm-ship-' + view + (own ? '' : ' scm-ship-generic') + '" data-qa="ship-icon" data-own="' + (own ? 1 : 0) + '" width="' + Math.round((loa + 2) * SHIP_PX[view]) + '" height="' + SHIP_H[view]
      + '" viewBox="-1 -' + SHIP_TOP + ' ' + (Math.round((loa + 2) * 100) / 100) + ' ' + SHIP_FRAME + '" preserveAspectRatio="none" role="img" aria-label="'
      + esc(own ? t('Side profile of the ship, ' + Math.round(loa) + ' m', 'Профиль судна, ' + Math.round(loa) + ' м') : t('No drawing of this ship yet', 'Рисунка этого судна пока нет')) + '">' + body + '</svg>';
  }
  // Compact rows keep the drawings in a column of their own, next to the name: the sterns stand on one line and the sizes
  // read like a bar chart. The column is as wide as the longest ship of the list (`shipColW`, set before the rows are built).
  var shipColW = 0;
  function shipWidth(p) { var own = clean(p && p.ship_name) ? shipProfile(p) : null; return own ? Math.round((own.loa + 2) * SHIP_PX.mini) : 0; }
  function shipBox(p) { return '<div class="scm-shipbox" data-qa="ship-drawing">' + shipIcon(p, 'big') + '</div>'; }
  // v1.24 (case 825, the owner 22.12.2026: «в Базаре внутри приложения у кораблика видно, сколько у него звёзд, и по нажатию
  // открывается карточка судна»). A position may carry `rating` {avg, n}: the crew rating of the ship - the numbers of its card in
  // Vessel DB. It belongs to a ship that is named and has its IMO; a guest of the showcase is shown neither the stars nor the door.
  // With deps.openVessel the stars are a button of their own: the press opens the card of the ship, the row stays where it was.
  var SHIP_STARS_W = 54;
  function shipKnown(p) { return !guest() && !!clean(p && p.ship_name) && !!clean(p && p.imo); }
  function shipRating(p) {
    var r = p && p.rating, avg = r && typeof r === 'object' ? shipNum(r.avg) : null, n = r && typeof r === 'object' ? shipNum(r.n) : null;
    if (!shipKnown(p) || avg === null || n === null || avg < 1 || avg > 5 || n < 1 || n !== Math.floor(n)) return null;
    return { avg: (Math.round(avg * 10) / 10).toFixed(1), n: n };
  }
  function shipStars(p, wide) {
    var r = shipRating(p);
    if (!r) return '';
    var say = esc(t(r.avg + ' of 5, crew reviews: ' + r.n, r.avg + ' из 5, отзывов экипажа: ' + r.n));
    var inner = '<svg width="12" height="12" viewBox="0 0 20 20" aria-hidden="true"><path d="M10 1l2.8 5.9 6.4.8-4.7 4.4 1.2 6.4L10 15.4l-5.7 3.1 1.2-6.4L.8 7.7l6.4-.8z" fill="currentColor"/></svg><b>' + r.avg + '</b><small>'
      + (wide ? esc(t(r.n === 1 ? '1 crew review' : r.n + ' crew reviews', 'отзывов экипажа: ' + r.n)) : r.n) + '</small>';
    return typeof deps.openVessel === 'function'
      ? '<button type="button" class="scm-stars" data-qa="ship-stars" title="' + say + '" aria-label="' + say + '" onclick="event.stopPropagation();SkipiChartering.openVessel(' + idArg(p) + (wide ? ',1' : '') + ')">' + inner + '</button>'
      : '<span class="scm-stars" data-qa="ship-stars" title="' + say + '">' + inner + '</span>';
  }
  // the card of a position: the rating in words and the door to the card of the ship (any named ship with its IMO has the door)
  function shipCardLine(p) {
    var door = shipKnown(p) && typeof deps.openVessel === 'function'
      ? '<button type="button" class="scm-link" data-qa="ship-card-open" onclick="SkipiChartering.openVessel(' + idArg(p) + ',1)">' + esc(t('Vessel card', 'Карточка судна')) + '</button>' : '';
    var stars = shipStars(p, true);
    return stars || door ? '<div class="scm-starline" data-qa="ship-rating">' + stars + door + '</div>' : '';
  }
  function posTitle(p) { var type = clean(p.ship_type); return clean(p.ship_name) || (!guest() ? t('Name not given', 'Имя не указано') : type ? type.charAt(0).toUpperCase() + type.slice(1) : t('Vessel', 'Судно')); }
  function posType(p) { return clean(p.ship_name) || !guest() ? clean(p.ship_type) : ''; }
  // Case 891 (owner 19.12.2026): a market cargo whose listing has timed out is still read by a direct link (from a letter,
  // from a selection). It says so and is not offered as live: no way to the publisher, no ships matched to it.
  // Case 425: a website is shown and opened only as a plain http(s) address of a host — nothing else becomes a link.
  function siteUrl(v) {
    var s = clean(v); if (!s) return '';
    if (!/^https?:\/\//i.test(s)) s = 'https://' + s;
    return /^https?:\/\/[A-Za-z0-9.-]{1,180}\.[A-Za-z]{2,24}(?:[\/?#][^\s<>"']*)?$/.test(s) && s.length <= 200 ? s : '';
  }
  function sharedGone(x) { return x && x.shared && x === state.cargo ? timedOut(x) : ''; }
  function sharedActions(x, what) {
    var tel = clean(x.contact_phone).replace(/[^0-9+]/g, '');
    if (sharedGone(x)) return '<div class="scm-actions">' + btn(t('See current cargoes', 'К действующим грузам'), 'close()', { primary: true, qa: 'shared-fresh' })
      + (guest() ? '' : btn(t('Copy to my cargoes', 'Скопировать в мои грузы'), 'copyShared()', { qa: 'shared-copy' })) + '</div>';
    return '<div class="scm-actions">' + (validEmail(clean(x.contact_email)) ? btn(t('Write to the publisher', 'Написать публикатору'), 'writeShared()', { primary: true, qa: 'shared-write' })
      : guest() && tel.length < 6 ? btn(t('Contact the publisher', 'Связаться с публикатором'), 'contactShared()', { primary: true, qa: 'shared-contact' }) : '')
      + (tel.length >= 6 ? '<a class="scm-btn" data-qa="shared-call" href="tel:' + esc(tel) + '">' + esc(t('Call', 'Позвонить')) + '</a>' : '')
      + (siteUrl(x.contact_website) ? '<a class="scm-btn" data-qa="shared-site" target="_blank" rel="noopener noreferrer" href="' + esc(siteUrl(x.contact_website)) + '">' + esc(t('Website', 'Сайт')) + '</a>' : '')
      + btn(what === 'cargo' ? t('Copy to my cargoes', 'Скопировать в мои грузы') : t('Copy to my positions', 'Скопировать в мои позиции'), 'copyShared()', { qa: 'shared-copy' })
      + btn(t('Close', 'Закрыть'), what === 'cargo' ? 'close()' : 'closePos()', { qa: 'shared-close' }) + '</div>';
  }
  function sharedHead(title) {
    return '<div class="scm-head"><div class="scm-title">' + esc(title) + '</div><span class="scm-step scm-step-quoted" data-qa="shared-mark">' + esc(t('Skipi market', 'Рынок Skipi')) + '</span></div>';
  }
  // Case 914 (Montline 19.12.2026; owner 22.12.2026: «А сейчас, Б позже по итогам»). In a long circular the parcel of the opened record
  // lies among similar ones: checking the terms against «Original text», a broker could take the dates or the quantity of the
  // neighbour. The signs of the record are looked for line by line - a port in any known spelling, the quantity, the cargo, the
  // first day of the laycan; for a ship its name, IMO, where and when it opens, its deadweight. The place of the record is the
  // shortest run of lines (FRAG_SPAN at most - real letters put every field on a line of its own, often with a blank line
  // between) that carries the most signs, two at least - never one word alone. The heading the source puts first gives way to
  // the body that says the same; a run does not borrow lines from the neighbour parcel (see below). One such place: its lines
  // are highlighted and the box opens on them. Several equally likely: all are marked to check and none is picked. A text of
  // a line or two, or a record without a text, is shown as before.
  var FRAG_SPAN = 8;
  var FRAG_MONTHS = ['jan(uary)?', 'feb(ruary)?', 'mar(ch)?', 'apr(il)?', 'may', 'june?', 'july?', 'aug(ust)?', 'sep(t|tember)?', 'oct(ober)?', 'nov(ember)?', 'dec(ember)?'];
  var FRAG_MONTHS_RU = ['янв(ар[ья])?', 'фев(рал[ья])?', 'мар(та?)?', 'апр(ел[ья])?', 'ма[йя]', 'июн[ья]?', 'июл[ья]?', 'авг(уста?)?', 'сен(тябр[ья])?', 'окт(ябр[ья])?', 'ноя(бр[ья])?', 'дек(абр[ья])?'];
  function fragLines(text) {
    var out = [], at = 0, para = 0, gap = false;
    String(text).split('\n').forEach(function (ln) {
      if (!ln.trim() || /^[\s\-=*_~#.]{3,}$/.test(ln)) gap = true;
      else { if (gap && out.length) para++; gap = false; out.push({ start: at, end: at + ln.length, para: para, text: ln }); }
      at += ln.length + 1;
    });
    return out;
  }
  function fragWords(v) { return ' ' + oneSpelling(v).replace(/[^a-z0-9а-яё]+/g, ' ').trim() + ' '; }
  function fragHasPlace(words, places) {
    return places.some(function (p) { var key = fragWords(portOf(p) || p); return key.trim().length >= 3 && words.indexOf(key) >= 0; });
  }
  function fragHasNumber(line, values) {
    var want = values.map(num).filter(function (n) { return n > 0; });
    if (!want.length) return false;
    return (line.match(/\d{1,3}(?:[ ,.']\d{3})+(?!\d)|\d+/g) || []).some(function (m) { return want.indexOf(Number(m.replace(/[ ,.']/g, ''))) >= 0; });
  }
  function fragHasDate(line, iso) {   // «10-15 JAN», «13 Jan 2027», «10.01», «10/01», «10-15.01.2027» for 2027-01-10
    var m = /^\d{4}-(\d\d)-(\d\d)/.exec(String(iso || ''));
    if (!m) return false;
    var day = Number(m[2]), mon = Number(m[1]), low = String(line).toLowerCase();
    if (!new RegExp('(^|[^0-9])0?' + day + '(st|nd|rd|th)?([^0-9]|$)').test(low)) return false;
    return new RegExp('(^|[^a-z])' + FRAG_MONTHS[mon - 1] + '([^a-z]|$)').test(low) || new RegExp('(^|[^а-яё])' + FRAG_MONTHS_RU[mon - 1] + '([^а-яё]|$)').test(low)
      || new RegExp('(^|[^0-9])0?' + day + '(\\s*[-–]\\s*\\d{1,2})?[./]0?' + mon + '([^0-9]|$)').test(low);
  }
  function fragSigns(line, x, kind) {
    var words = fragWords(line), out = [];
    if (kind === 'pos') {
      var name = fragWords(x.ship_name);
      if (name.trim().length >= 3 && words.indexOf(name) >= 0) out.push('name');
      if (/^\d{7}$/.test(clean(x.imo)) && fragHasNumber(line, [x.imo])) out.push('imo');
      if (fragHasPlace(words, [x.open_place].filter(clean))) out.push('place');
      if (fragHasNumber(line, [x.dwt])) out.push('dwt');
      if (fragHasDate(line, x.open_from)) out.push('date');
    } else {
      if (fragHasPlace(words, [x.load_port, x.load_port2].filter(clean))) out.push('load');
      if (fragHasPlace(words, [x.discharge_port, x.discharge_port2].filter(clean))) out.push('dis');
      if (fragHasNumber(line, [x.qty_min, x.qty_max])) out.push('qty');
      if (clean(x.cargo_name).toLowerCase().split(/[^a-zа-яё]+/).some(function (w) { return w.length >= 4 && words.indexOf(' ' + w + ' ') >= 0; })) out.push('cargo');
      if (fragHasDate(line, x.laycan_from)) out.push('date');
    }
    return out;
  }
  function fragmentOf(text, x, kind) {
    var none = { parts: [], sure: false }, lines = fragLines(text);
    if (lines.length < 3) return none;                                    // a text of a line or two has nothing to tell apart
    var signs = lines.map(function (l) { return fragSigns(l.text, x, kind); });
    var heading = lines.length > 1 && lines[1].para > 0;                  // the first paragraph is one line: the heading of the source
    var size = {};
    lines.forEach(function (l) { size[l.para] = (size[l.para] || 0) + 1; });
    var best = null, wins = [];
    lines.forEach(function (first, i) {
      var seen = {}, k = 0;
      for (var j = i; j < lines.length && j < i + FRAG_SPAN; j++) {
        if (j > i && lines[j].para !== lines[j - 1].para) {
          // A paragraph of several lines is one parcel: a run does not leave it, and enters one only from the single line
          // right above it that does not make a place by itself (the name of a ship over its particulars).
          if (size[lines[j - 1].para] > 1 || (size[lines[j].para] > 1 && (j - 1 !== i || k >= 2))) break;
        }
        // A line that says again what the run has said is the next parcel.
        if (j > i && signs[j].some(function (s) { return seen[s]; })) break;
        var grew = false;
        signs[j].forEach(function (s) { if (!seen[s]) { seen[s] = 1; k++; grew = true; } });
        if (j === i && !grew) return;                                      // a run starts and ends at a line that carries a sign
        if (!grew || k < 2) continue;
        // most signs; the body before the heading; within one paragraph before across several; the shortest
        var w = { from: i, to: j, k: k, len: j - i + 1, head: heading && first.para === 0 ? 1 : 0, across: lines[j].para - first.para };
        var cmp = !best ? 1 : (w.k - best.k) || (best.head - w.head) || (best.across - w.across) || (best.len - w.len);
        if (cmp > 0) { best = w; wins = [w]; } else if (cmp === 0) wins.push(w);
      }
    });
    if (!best) return none;
    // What is highlighted is the run itself, from its first line to its last: real letters list parcels and ships line after
    // line with no blank line between, and a whole paragraph would be every one of them.
    var parts = [];
    wins.forEach(function (w) {
      var last = parts[parts.length - 1];                                // two runs that overlap are two readings of one place: the earlier stays
      if (!last || lines[w.from].start > last.end) parts.push({ start: lines[w.from].start, end: lines[w.to].end });
    });
    return { parts: parts, sure: parts.length === 1 };
  }
  // Case 1001 (Montline 25.12.2026): the original text of a market record ended inside a word with nothing to tell that it
  // was not the end. A long message is cut on its way to Skipi; the record carries `enquiry_cut` then, and the screen says
  // under the text that it is not whole and that the rest is not kept.
  function cutNote(x) {
    return x && x.enquiry_cut ? '<div class="scm-note scm-cut" data-qa="shared-text-cut">' + esc(t('The text above is not the whole message: it was longer than Skipi keeps and was cut at this point. What followed is not in Skipi — ask the sender for the full text.',
      'Текст выше — не всё сообщение: оно длиннее, чем хранит Skipi, и обрезано в этом месте. Продолжения в Skipi нет — запросите полный текст у отправителя.')) + '</div>' : '';
  }
  function enquiryHtml(x, kind) {
    var text = String(x.enquiry || ''), f = fragmentOf(text, x, kind), h = '', at = 0;
    if (!f.parts.length) return '<div class="scm-enquiry" data-qa="shared-text">' + esc(text) + '</div>' + cutNote(x);
    f.parts.forEach(function (b) {
      h += esc(text.slice(at, b.start)) + '<mark class="scm-frag' + (f.sure ? '' : ' scm-frag-ask') + '" data-qa="shared-frag">' + esc(text.slice(b.start, b.end)) + '</mark>';
      at = b.end;
    });
    // task 149: «The part of the text about this record is highlighted.» said what the highlight shows; the doubt stays in words
    return (f.sure ? '' : '<div class="scm-frag-note" data-qa="shared-frag-note">' + esc(
      t(f.parts.length + ' similar parts of the text are highlighted - check which one is this record.', 'Выделено ' + f.parts.length + ' похожих части текста — проверьте, какая относится к этой записи.')) + '</div>')
      + '<div class="scm-enquiry" data-qa="shared-text" data-scm-frag="1">' + h + esc(text.slice(at)) + '</div>' + cutNote(x);
  }
  // After the page is drawn: the box of the original text opens on the highlighted part.
  function placeFragment() {
    if (!root || typeof root.querySelector !== 'function') return;
    var box = root.querySelector('[data-scm-frag]'), mark = box && typeof box.querySelector === 'function' ? box.querySelector('mark') : null;
    if (box && mark && typeof mark.offsetTop === 'number') box.scrollTop = Math.max(0, mark.offsetTop - box.offsetTop - 8);
  }
  function sharedCargoHtml(c, bare) {
    var gone = sharedGone(c);
    return '<div class="scm-pane scm-card" data-qa="shared-cargo">' + sharedHead([portsText(c, 'load') || '—', portsText(c, 'discharge') || '—'].join(' → '))
      + (gone ? '<div class="scm-note" data-qa="shared-timed-out">' + esc(gone === 'laycan'
        ? t('This listing has timed out: its laycan (' + laycanText(c) + ') has passed. It is kept for reference and is not offered as a live cargo.', 'Срок этой записи истёк: лейкан (' + laycanText(c) + ') прошёл. Запись оставлена для справки и как действующий груз не предлагается.')
        : t('This listing has timed out: it was published more than 96 hours ago. It is kept for reference and is not offered as a live cargo.', 'Срок этой записи истёк: она опубликована больше 96 часов назад. Запись оставлена для справки и как действующий груз не предлагается.')) + '</div>' : '')
      + (isPhone() && !bare ? sharedActions(c, 'cargo') : '')
      + line(t('Reference', 'Номер'), clean(c.ref)) + line(t('Cargo', 'Груз'), [clean(c.cargo_name), qtyText(c)].filter(Boolean).join(', ')) + line(t('Stowage factor', 'Удельный погрузочный объём'), sfText(c))
      + line(t('Loading', 'Погрузка'), [portsText(c, 'load'), limitsText(c, 'load')].filter(Boolean).join(', ')) + line(t('Discharging', 'Выгрузка'), [portsText(c, 'discharge'), limitsText(c, 'discharge')].filter(Boolean).join(', ')) + line(t('Laycan', 'Лейкан'), laycanText(c)) + (clean(c.laycan_note) ? line(t('As written', 'Как в источнике'), clean(c.laycan_note)) : '')
      + line(t('Published', 'Опубликовано'), utcMoment(c.listed_at)) + suppliedLine(c) + publisherLine(c) + addrLine(c)
      + (clean(c.enquiry) ? '<div class="scm-block">' + esc(t('Original text', 'Исходный текст')) + '</div>' + enquiryHtml(c, 'cargo') : '')
      + (bare ? '' : (gone ? '' : '<div class="scm-hint">' + esc(t('A market record is the same for everyone and cannot be changed. Copy it to your cargoes to work on it: request freight, keep the negotiation.',
        'Запись рынка одна на всех, изменить её нельзя. Скопируйте её в свои грузы, чтобы работать: запрашивать фрахт, вести торг.')) + '</div>') + (isPhone() ? '' : sharedActions(c, 'cargo'))) + '</div>';
  }
  // Case 994 (Montline 24.12.2026): the Fleet folds one ship into one row, and the newest record is usually the market's — the
  // account's own saved position of that ship (with its notes) was reachable only by its number. The card of the market
  // record names it and opens it; nothing is copied.
  function ownTwinsHtml(p) {
    var k = guest() ? '' : shipKey(p);
    return !k ? '' : state.positions.filter(function (o) { return !o.shared && shipKey(o) === k; }).map(function (o) {
      return '<div class="scm-note" data-qa="shared-own-pos">' + esc(t('Already in your positions: ', 'Уже есть в ваших позициях: ') + (clean(o.ref) || posTitle(o)))
        + ' <button type="button" class="scm-link" data-qa="shared-own-open-' + esc(o.id) + '" onclick="SkipiChartering.openPos(' + idArg(o) + ')">' + esc(t('Open my position', 'Открыть мою позицию')) + '</button></div>';
    }).join('');
  }
  function sharedPosHtml(p, bare) {
    // case 889: on a phone the actions stand right under the title — a long original text does not push them off the screen
    return '<div class="scm-pane scm-card" data-qa="shared-pos">' + sharedHead(posTitle(p)) + (bare ? '' : ownTwinsHtml(p)) + (isPhone() && !bare ? sharedActions(p, 'pos') : '') + shipBox(p) + shipCardLine(p)
      + line(t('Reference', 'Номер'), clean(p.ref)) + line(t('IMO / type', 'ИМО / тип'), [p.imo, clean(p.ship_type)].filter(Boolean).join(' / ')) + gearLine(p) + line(t('Deadweight', 'Дедвейт'), num(p.dwt) ? thousands(num(p.dwt)) + ' mt' : '') + line('DWCC', num(p.dwcc) ? thousands(num(p.dwcc)) + ' mt' : '') + intakeLine(p) + line(t('Capacity', 'Вместимость'), capacityText(p))
      + line(t('Open', 'Открыто'), [clean(p.open_place), areaName(p.open_area), span(p.open_from, p.open_to)].filter(Boolean).join(' · '))
      + line(t('Published', 'Опубликовано'), utcMoment(p.listed_at)) + suppliedLine(p) + publisherLine(p) + addrLine(p)
      + (clean(p.enquiry) ? '<div class="scm-block">' + esc(t('Original text', 'Исходный текст')) + '</div>' + enquiryHtml(p, 'pos') : '')
      + (bare ? '' : '<div class="scm-hint">' + esc(t('A market record is the same for everyone and cannot be changed. Copy it to your positions to keep it with your notes.',
        'Запись рынка одна на всех, изменить её нельзя. Скопируйте её в свои позиции, чтобы держать со своими заметками.')) + '</div>' + (isPhone() ? '' : sharedActions(p, 'pos'))) + '</div>';
  }
  // Every answer that carries a cargo carries its ships too; the list row is refreshed from it.
  function take(res) {
    if (!res || !res.cargo) return;
    state.cargo = res.cargo; state.pairs = res.pairs || [];
    var seen = false;
    state.cargoes = state.cargoes.map(function (c) { if (c.id === res.cargo.id) { seen = true; return res.cargo; } return c; });
    if (!seen) state.cargoes.unshift(res.cargo);
  }

  // ---- screens ------------------------------------------------------------
  function btn(label, action, opts) {
    opts = opts || {};
    return '<button type="button" class="scm-btn' + (opts.primary ? ' scm-primary' : '') + (opts.small ? ' scm-small' : '') + '"'
      + (opts.qa ? ' data-qa="' + opts.qa + '"' : '') + (state.busy || opts.disabled ? ' disabled' : '')
      + ' onclick="SkipiChartering.' + action + '">' + esc(label) + '</button>';
  }
  // task 149: «from» and «to» of one thing stand in one row — the first of a pair always starts a row («Quantity from» on the
  // right and «Quantity to» a row lower on the left were easy to fill the wrong way round)
  var PAIR_FIRST = { min: 1, from: 1, qty_min: 1, laycan_from: 1, req_dwt_min: 1, open_from: 1, capacity: 1 };
  function field(kind, key, label, opts) {
    opts = opts || {};
    var f = state[kind] || {}, id = 'scm-' + kind + '-' + key, err = state.errors[key];
    var on = ' oninput="SkipiChartering.set(\'' + kind + '\',\'' + key + '\',this.value)"';
    var h = '<div class="scm-field' + (opts.wide ? ' scm-wide' : '') + (PAIR_FIRST[key] ? ' scm-pair-a' : '') + '"><label class="scm-label" for="' + id + '">' + esc(label) + (opts.required ? ' *' : '') + '</label>';
    if (opts.area) h += '<textarea id="' + id + '" class="scm-input scm-area" data-qa="' + id + '" rows="' + (opts.rows || 3) + '"' + on + '>' + esc(f[key]) + '</textarea>';
    else if (opts.options) {
      h += '<select id="' + id + '" class="scm-input" data-qa="' + id + '" onchange="SkipiChartering.set(\'' + kind + '\',\'' + key + '\',this.value)' + (opts.live ? ';SkipiChartering.recalc()' : '') + '">';
      opts.options.forEach(function (o) { h += '<option value="' + esc(o[0]) + '"' + (String(f[key] || '') === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; });
      h += '</select>';
    } else {
      h += '<input id="' + id + '" class="scm-input" data-qa="' + id + '" type="' + (opts.type || 'text') + '" autocomplete="off"' + (opts.list ? ' list="scm-dl-' + opts.list + '"' : '')
        + (opts.placeholder ? ' placeholder="' + esc(opts.placeholder) + '"' : '') + ' value="' + esc(f[key]) + '"' + on + '>';
    }
    if (opts.hint) h += '<div class="scm-hint" data-qa="' + id + '-hint">' + esc(opts.hint) + '</div>';
    if (err) h += '<div class="scm-err" data-qa="' + id + '-error">' + esc(err) + '</div>';
    return h + '</div>';
  }
  // Case 658: the line counts the ships the account has put to its own cargo; a market cargo has none of them.
  function countsText(c) {
    if (c.shared) return '';
    var k = c.counts || {}, parts = [];
    STEPS.forEach(function (s) { if (k[s] > 0) parts.push(stepName(s) + ' ' + k[s]); });
    return parts.join(' · ') || t('No ships offered yet', 'Судов ещё не предлагали');
  }
  function listHtml() {
    var q = clean(state.q).toLowerCase();
    var rows = state.cargoes.filter(function (c) {
      if (!!c.archived !== state.archive) return false;
      if (state.pipe === 'starred' && !c.starred) return false;
      if (state.pipe && state.pipe !== 'starred' && !((c.counts || {})[state.pipe] > 0)) return false;
      if (!q) return true;
      return textHas([c.ref, c.own_ref, c.account, c.cargo_name, c.load_port, c.discharge_port, c.tags].join(' '), q);
    });
    var h = '<div class="scm-pane scm-board scm-list" data-qa="chartering-list"><div class="scm-bar"><span class="scm-tabs"><b>' + esc(t('My cargoes', 'Мои грузы')) + '</b> · ' + rows.length + '</span>'
      + '<input class="scm-input scm-search" data-qa="cargo-search" type="search" placeholder="' + esc(t('Search', 'Поиск')) + '" value="' + esc(state.q) + '" oninput="SkipiChartering.search(this.value)">'
      + '<select class="scm-input scm-pipe" data-qa="cargo-pipe" title="' + esc(t('Type and status', 'Вид и статус')) + '" onchange="SkipiChartering.pipe(this.value)">'
      + [['', t('All', 'Все')], ['requested', t('Freight request sent', 'Запрос фрахта отправлен')], ['quoted', t('Quotation received', 'Котировка получена')], ['firm', t('Firm trade', 'Твёрдая сделка')],
        ['subs', t('On subjects', 'На сабжектах')], ['fixed', t('Fixed', 'Зафиксировано')], ['starred', t('Starred', 'Отмеченные')]].map(function (o) {
        return '<option value="' + o[0] + '"' + (state.pipe === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>'
      + '<button type="button" class="scm-tab' + (!state.archive ? ' scm-on' : '') + '" data-qa="cargo-active" onclick="SkipiChartering.showArchive(false)">' + esc(t('Active', 'Активные')) + '</button>'
      + '<button type="button" class="scm-tab' + (state.archive ? ' scm-on' : '') + '" data-qa="cargo-archive" onclick="SkipiChartering.showArchive(true)">' + esc(t('Archive', 'Архив')) + '</button>'
      + '<button type="button" class="scm-add" data-qa="cargo-add" title="' + esc(t('Add cargo', 'Добавить груз')) + '" onclick="SkipiChartering.newCargo()">+ ' + esc(t('Cargo', 'Груз')) + '</button></div>'
      + '<div class="scm-thead scm-tr-cargo">' + th(t('Account', 'Аккаунт'), t('Reference', 'Номер')) + th(t('Loading', 'Погрузка'), t('Discharging', 'Выгрузка')) + th(t('Cargo', 'Груз'), t('Quantity', 'Количество'))
      + th(t('Laycan', 'Лейкан'), t('Area', 'Район')) + th(t('Ships by step', 'Суда по шагам'), '') + '</div>';
    if (!rows.length) {
      h += '<div class="scm-note" data-qa="cargo-empty">' + esc(state.cargoes.length
        ? t('Nothing found.', 'Ничего не найдено.')
        : t('No cargoes yet. Add the first one — then list the ships you want to ask for freight.', 'Грузов пока нет. Добавьте первый — затем перечислите суда, у которых хотите запросить фрахт.')) + '</div>';
    }
    rows.forEach(function (c) {
      h += cardRow({ qa: 'cargo-row-' + esc(c.id), on: state.cargo && state.cargo.id === c.id, dim: !!timedOut(c), click: 'SkipiChartering.open(' + Number(c.id) + ')',
        title: portsText(c, 'load') + ' → ' + portsText(c, 'discharge'), sub: [clean(c.cargo_name), qtyText(c, 40)].filter(Boolean).join(' · '), chips: cargoChips(c),
        side: '<span class="scm-steps">' + esc((c.starred ? '★ ' : '') + cargoStatusName(c.status) + ' · ' + countsText(c)) + '</span>' });
    });
    return h + '</div>';
  }
  function cargoStatusName(s) { for (var i = 0; i < CARGO_STATUS.length; i++) if (CARGO_STATUS[i][0] === (s || 'rfq')) return ru() ? CARGO_STATUS[i][2] : CARGO_STATUS[i][1]; return ''; }
  function statLine(label, n, max, qa) {
    return '<div class="scm-stat" data-qa="' + qa + '"><span class="scm-stat-k">' + esc(label) + '</span><span class="scm-stat-v">' + Number(n) + '</span>'
      + '<span class="scm-stat-bar"><span style="width:' + (max > 0 ? Math.round(100 * n / max) : 0) + '%"></span></span></div>';
  }
  // What is going on in the book: counted from the user's own cargoes and the steps of their ships.
  function bookStatsHtml() {
    var tot = {}, n = 0, idle = 0;
    STEPS.forEach(function (s) { tot[s] = 0; });
    state.cargoes.forEach(function (c) {
      if (c.archived) return;
      n++; var any = 0;
      STEPS.forEach(function (s) { var k = (c.counts || {})[s] || 0; tot[s] += k; if (s !== 'new') any += k; });
      if (!any) idle++;
    });
    var max = Math.max(n, tot.requested, tot.quoted, tot.firm + tot.subs, tot.fixed, tot.dropped, 1);
    return '<div class="scm-pane scm-card" data-qa="book-stats"><div class="scm-title">' + esc(t('Statistics', 'Статистика')) + '</div>'
      + statLine(t('Active cargoes', 'Активные грузы'), n, max, 'stat-cargoes') + statLine(t('Cargoes with no freight request yet', 'Грузы без единого запроса фрахта'), idle, max, 'stat-idle')
      + statLine(t('Freight requests waiting for an answer', 'Запросы фрахта без ответа'), tot.requested, max, 'stat-requested') + statLine(t('Quotations received', 'Получено котировок'), tot.quoted, max, 'stat-quoted')
      + statLine(t('Firm and on subjects', 'Твёрдые и на сабжектах'), tot.firm + tot.subs, max, 'stat-firm') + statLine(t('Fixed', 'Зафиксировано'), tot.fixed, max, 'stat-fixed')
      + statLine(t('Dropped', 'Отпало'), tot.dropped, max, 'stat-dropped')
      + '<div class="scm-note">' + esc(t('Open a cargo to see its ships and send freight requests.', 'Откройте груз, чтобы увидеть его суда и отправить запросы фрахта.')) + '</div></div>';
  }
  function docsStatsHtml() {
    var list = state.items.docs, max = Math.max(list.length, 1), h = '<div class="scm-block">' + esc(t('Statistics', 'Статистика')) + '</div><div data-qa="docs-stats">';
    KINDS.docs.fields[1][3].options.forEach(function (o) {
      h += statLine(ru() ? o[2] : o[1], list.filter(function (x) { return (x.doc_type || 'recap') === o[0]; }).length, max, 'stat-doc-' + o[0]);
    });
    return h + statLine(t('Signed', 'Подписано'), list.filter(function (x) { return x.status === 'signed'; }).length, max, 'stat-doc-signed') + '</div>';
  }
  // Comments on a cargo, a position or a directory record: the user's own notes with dates.
  function commentsHtml(about) {
    var list = state.items.comments.filter(function (x) { return x.about === about; });
    var h = '<div class="scm-block">' + esc(t('Comments · ' + list.length, 'Комментарии · ' + list.length)) + '</div><div class="scm-hist" data-qa="comments">';
    list.slice().reverse().forEach(function (x) {
      h += '<div class="scm-hist-line"><span class="scm-hist-when">' + esc(day(x.date)) + '</span><span class="scm-hist-what">' + esc(x.name)
        + ' <button type="button" class="scm-link" data-qa="comment-remove-' + Number(x.id) + '" onclick="SkipiChartering.removeComment(' + Number(x.id) + ')">' + esc(t('remove', 'убрать')) + '</button></span></div>';
    });
    return h + '<div class="scm-route-line"><input class="scm-input" data-qa="comment-text" type="text" autocomplete="off" placeholder="' + esc(t('Your comment (never sent)', 'Ваш комментарий (не отправляется)')) + '" value="' + esc(state.cdraft[about] || '')
      + '" oninput="SkipiChartering.commentDraft(\'' + about + '\',this.value)"><span></span>' + btn(t('Add', 'Добавить'), 'addComment(\'' + about + '\')', { small: true, qa: 'comment-add' }) + '</div></div>';
  }
  // Rules from the settings: «word = tag» per line; a cargo whose text has the word gets the tag.
  function autoTags(f) {
    var text = [f.cargo_name, f.load_port, f.discharge_port, f.account, f.enquiry].join(' ').toLowerCase(), tags = String(f.tags || '').split(',').map(clean).filter(Boolean);
    String(settings().autotags || '').split('\n').forEach(function (l) {
      var i = l.indexOf('='); if (i < 0) return;
      var w = clean(l.slice(0, i)).toLowerCase(), tag = clean(l.slice(i + 1)).replace(/^#/, '');
      if (w && tag && text.indexOf(w) >= 0 && !tags.some(function (x) { return x.toLowerCase() === tag.toLowerCase(); })) tags.push(tag);
    });
    return tags.join(', ');
  }
  function offerFormHtml() {
    var f = state.oform; if (!f) return '';
    var hire = f.kind === 'hire';
    return '<div class="scm-modal" data-qa="offer-form"><div class="scm-pane scm-card scm-modal-box"><div class="scm-title">' + esc(hire ? t('Hire offer', 'Предложение в тайм-чартер') : t('Freight offer', 'Предложение фрахта')) + '</div>'
      + '<div class="scm-hint">' + esc(t('Fill in what you offer; empty lines are left out of the letter. An offer stands for 24 hours unless you set another time.', 'Заполните, что предлагаете; пустые строки в письмо не попадут. Оферта действует 24 часа, если не указать другое время.')) + '</div><div class="scm-grid">'
      + (hire ? field('oform', 'hire', t('Hire per day', 'Ставка найма в сутки'), { placeholder: 'USD 12,500' }) + field('oform', 'duration', t('Duration', 'Срок'))
        + field('oform', 'delivery', t('Delivery (place)', 'Сдача в тайм-чартер (место)')) + field('oform', 'redelivery', t('Redelivery', 'Возврат из тайм-чартера'))
        : field('oform', 'freight', t('Freight', 'Фрахт'), { placeholder: t('e.g. USD 42 per mt', 'например, 42 USD за тонну') }) + field('oform', 'commission', t('Commission, %', 'Комиссия, %'))
        + field('oform', 'load_rate', t('Loading rate', 'Норма погрузки')) + field('oform', 'discharge_rate', t('Discharging rate', 'Норма выгрузки'))
        + field('oform', 'demurrage', t('Demurrage', 'Демередж')) + field('oform', 'detention', t('Detention', 'Детеншн'))
        + field('oform', 'nomination', t('Ship is offered as', 'Судно предлагается'), { options: [['named', t('this ship', 'именно это судно')], ['sub', t('this ship or substitute', 'это судно или замена')], ['tbn', t('to be nominated', 'будет названо позже')]] }))
      + field('oform', 'valid_until', t('Offer valid until', 'Предложение действует до'), { type: 'datetime-local' }) + field('oform', 'subjects_until', t('Subjects to be lifted by', 'Сабжекты снять до'), { type: 'datetime-local' })
      + field('oform', 'subjects', t('Subjects', 'Сабжекты'), { wide: true }) + field('oform', 'terms', t('Terms', 'Условия'), { wide: true, area: true, rows: 4 })
      + '</div><div class="scm-actions">' + btn(t('To the letter', 'К письму'), 'sendOffer()', { primary: true, qa: 'offer-next' }) + btn(t('Cancel', 'Отмена'), 'cancelOffer()', { qa: 'offer-cancel' }) + '</div></div></div>';
  }
  // ---- v1.5 the wizard of «My Circulations» (owner 06.12.2026, case 567) -----------------------------------------
  // «Создание циркуляции начинается с одной кнопки „Добавить“. Первый шаг — выбор „Груз“ или „Судно“. Далее интерфейс
  // пошагово открывает опции выбранной ветки… В ветке „Груз“ брокер сначала указывает, что за груз, затем порт погрузки,
  // далее пошагово заполняет остальные параметры… В ветке „Судно“ аналогично пройти параметры открытой позиции».
  // The fields are those of the usual forms; `ready` is the first step from which the record can go to Bazar.
  var WIZ = {
    cargo: { ready: 2, steps: [
      [['What cargo', 'Что за груз'], ['cargo_name', 'unit', 'qty_min', 'qty_max', 'tolerance', 'sf', 'sf_unit', 'sf_wog']],
      [['Where and when it loads', 'Где и когда погрузка'], ['load_port', 'load_details', 'load_port2', 'load_limits', 'load_area', 'laycan_from', 'laycan_to', 'laycan_words']],
      [['Where it goes', 'Куда везти'], ['discharge_port', 'discharge_details', 'discharge_port2', 'discharge_limits', 'discharge_area']],
      [['Rates and terms', 'Нормы и условия'], ['rates', 'contract_form', 'terms', 'clause', 'incoterms', 'hs_code', 'commission', 'freight_idea', 'pus', 'deductible']],
      [['Ship requirements', 'Требования к судну'], ['req_type', 'req_geared', 'req_dwt_min', 'req_dwt_max', 'req_max_age', 'req_capacity_min', 'req_crane', 'req_loa_max', 'req_beam_max', 'req_draft_max', 'req_ice', 'req_fit']],
      [['Reference and notes', 'Номер и заметки'], ['own_ref', 'account', 'contact_email', 'enquiry', 'note', 'tags']]
    ] },
    pos: { ready: 1, steps: [
      [['Which ship', 'Какое судно'], ['ship_name', 'imo', 'ship_type', 'dwt']],
      [['Where and when it is open', 'Где и когда открыто'], ['open_place', 'open_area', 'open_from', 'open_to']],
      [['Particulars', 'Характеристики'], ['capacity', 'gear', 'built', 'flag', 'loa', 'beam', 'draft', 'crane', 'ice_class', 'fit']],
      [['Hire idea and notes', 'Идея ставки и заметки'], ['hire_idea', 'company', 'contact_email', 'note', 'tags']]
    ] }
  };
  function wizardHtml() {
    var w = state.wiz, W = WIZ[w.kind], cargo = w.kind === 'cargo', step = W.steps[w.step], last = w.step === W.steps.length - 1;
    return '<div class="scm-pane scm-card" data-qa="circ-wizard"><span class="scm-stat-bar"><span style="width:' + Math.round(100 * (w.step + 1) / W.steps.length) + '%"></span></span>'
      + '<div class="scm-title" data-qa="wiz-title">' + esc(t(step[0][0], step[0][1])) + '</div>' + (!cargo && w.step === 0 ? dbHtml('posform') : '')
      + '<div class="scm-grid">' + fieldsOf(cargo ? cargoFields() : posFields(), step[1]) + '</div><div class="scm-actions">'
      + btn(t('Back', 'Назад'), 'wizBack()', { qa: 'wiz-back' })
      + (last ? '' : btn(t('Next', 'Далее'), 'wizNext()', { primary: w.step < W.ready, qa: 'wiz-next' }))
      + (w.step >= W.ready ? btn(t('Publish to Bazar', 'Опубликовать на Базаре'), 'wizPublish()', { primary: true, qa: 'wiz-publish' }) : '')
      + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'wiz-cancel' }) + '</div></div>';
  }
  // The first step of «Add»: a cargo or a ship.
  function wizChoiceHtml() {
    if (!state.wiz || state.wiz.kind) return '';
    function kind(k, name, hint) {
      return '<button type="button" class="scm-wiz-kind" data-qa="wiz-kind-' + k + '" onclick="SkipiChartering.wizKind(\'' + k + '\')"><b>' + esc(name) + '</b><span>' + esc(hint) + '</span></button>';
    }
    return '<div class="scm-modal" data-qa="circ-add"><div class="scm-pane scm-card scm-modal-box scm-wiz-pick"><div class="scm-title">' + esc(t('What do you add?', 'Что добавляете?')) + '</div>'
      + '<div class="scm-wiz-kinds">' + kind('cargo', t('Cargo', 'Груз'), t('A cargo that looks for a ship', 'Груз, которому нужно судно'))
      + kind('pos', t('Ship', 'Судно'), t('A ship that is open for a cargo', 'Судно, открытое под груз')) + '</div>'
      + '<div class="scm-actions">' + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'wiz-cancel' }) + '</div></div></div>';
  }
  // The errors of the usual form that belong to the fields of one step.
  function wizErrors(stepNo) {
    var w = state.wiz, all = w.kind === 'cargo' ? cargoErrors(state.form) : pairErrors(state.posform), e = {};
    WIZ[w.kind].steps[stepNo][1].forEach(function (k) {
      // a checklist of restrictions stands in the step under one name and holds three fields
      var keys = /_limits$/.test(k) ? LIMIT_KINDS.map(function (x) { return k.replace('limits', x[0]); }) : [k];
      keys.forEach(function (x) { if (all[x]) e[x] = all[x]; });
    });
    return e;
  }
  // Every field of the cargo form by its key: the full form and the wizard of «My Circulations» are put together from the same fields.
  function cargoFields() {
    return {
      load_port: field('form', 'load_port', t('Port / place of loading', 'Порт / место погрузки'), { required: true, list: 'ports', placeholder: t('e.g. Poti or Batumi', 'например, Поти или Батуми') }),
      load_details: field('form', 'load_details', t('Details (terminal, berth)', 'Детали (терминал, причал)')),
      load_port2: secondPortHtml('load'),
      load_limits: limitsHtml('load'),
      load_area: field('form', 'load_area', t('Loading area', 'Район погрузки'), { options: areaOptions() }),
      discharge_area: field('form', 'discharge_area', t('Discharging area', 'Район выгрузки'), { options: areaOptions() }),
      laycan_from: field('form', 'laycan_from', t('Laycan from', 'Лейкан с'), { type: 'date' }),
      laycan_to: field('form', 'laycan_to', t('Laycan to', 'Лейкан по'), { type: 'date' }),
      laycan_words: '<div class="scm-field scm-wide"><label class="scm-label" for="scm-laycan-words">' + esc(t('or laycan in words: «mid Dec», «10 Dec onwards», «spot»', 'или лейкан словами: «mid Dec», «10 Dec onwards», «spot»')) + '</label>' + '<input id="scm-laycan-words" class="scm-input" data-qa="cargo-laycan-words" type="text" autocomplete="off" maxlength="120" value="' + esc((state.form && state.form.laycan_note) || '') + '" onchange="SkipiChartering.laycanWords(this.value)"></div>',
      discharge_port: field('form', 'discharge_port', t('Port / place of discharging', 'Порт / место выгрузки'), { required: true, list: 'ports' }),
      discharge_details: field('form', 'discharge_details', t('Details (terminal, berth)', 'Детали (терминал, причал)')),
      discharge_port2: secondPortHtml('discharge'),
      discharge_limits: limitsHtml('discharge'),
      cargo_name: field('form', 'cargo_name', t('Cargo name', 'Название груза'), { required: true }),
      unit: field('form', 'unit', t('Measure', 'Единица'), { options: [['mt', t('metric tons', 'метрические тонны')], ['m3', t('cubic metres', 'кубические метры')]] }),
      qty_min: field('form', 'qty_min', t('Quantity from', 'Количество от'), { placeholder: '25000' }),
      qty_max: field('form', 'qty_max', t('Quantity to', 'Количество до'), { placeholder: '50000' }),
      sf: field('form', 'sf', t('Stowage factor', 'Удельный погрузочный объём'), { placeholder: '1.5' }),
      sf_unit: field('form', 'sf_unit', t('Stowage factor in', 'Единица объёма'), { options: [['m3', t('m3 per mt', 'м3 на тонну')], ['cbft', t('cbft per mt', 'куб. футов на тонну')]] }),
      sf_wog: field('form', 'sf_wog', t('Stowage factor is', 'Удельный объём'), { options: [['', t('as stated', 'как указан')], ['yes', t('without guarantee (WOG)', 'без гарантии (WOG)')]] }),
      tolerance: field('form', 'tolerance', t('Quantity tolerance', 'Допуск по количеству'), { placeholder: '5% MOLCHOPT' }),
      own_ref: field('form', 'own_ref', t('Your reference', 'Ваш номер')),
      account: field('form', 'account', t('Account (whose cargo)', 'Аккаунт (чей груз)')),
      source: field('form', 'source', t('Source', 'Источник'), { required: true, hint: state.form && state.form.id ? '' : t('Your own cargo, or one you only try on the market — «Mine». A cargo taken from a circular — «Received» or «Market». Either way it stays in your account until you publish it yourself.', 'Свой груз или пробный, под который смотрите рынок, — «Мои». Чужой груз из рассылки — «Полученные» или «Рынок». В любом случае он остаётся в вашем аккаунте, пока вы сами его не опубликуете.'), options: (state.form && state.form.source ? [] : [['', t('— choose —', '— выберите —')]]).concat(SOURCES.map(function (x) { return [x, sourceName(x)]; })) }),
      contact_email: field('form', 'contact_email', t('E-mail of the cargo side (if not yours)', 'Почта стороны груза (если груз не ваш)'), { type: 'email' }),
      rates: field('form', 'rates', t('Loading / discharging rates (as in the source; empty = not stated)', 'Нормы погрузки / выгрузки (как в источнике; пусто = не указано)'), { wide: true, placeholder: t('e.g. 5,000 / 8,000 mt per day SSHEX', 'например, 5 000 / 8 000 т в сутки SSHEX') }),
      contract_form: field('form', 'contract_form', t('Contract form', 'Проформа'), { options: FORMS.map(function (x) { return [x[0], ru() ? x[2] : x[1]]; }) }),
      terms: field('form', 'terms', t('Terms', 'Условия'), { wide: true, area: true, rows: 4 }),
      clause: '<div class="scm-field scm-wide"><label class="scm-label" for="scm-clause">' + esc(t('Add a standard clause to the terms', 'Добавить типовую оговорку в условия')) + '</label>' + '<select id="scm-clause" class="scm-input" data-qa="cargo-clause" onchange="SkipiChartering.addClause(this.value)"><option value="">' + esc(t('— choose —', '— выбрать —')) + '</option>' + CLAUSES.map(function (x, i) { return '<option value="' + i + '">' + esc(x) + '</option>'; }).join('') + '</select></div>',
      incoterms: field('form', 'incoterms', t('Incoterms', 'Инкотермс'), { placeholder: 'FOB, CIF, FIOS…' }),
      hs_code: field('form', 'hs_code', t('HS code', 'Код ТН ВЭД (HS)')),
      commission: field('form', 'commission', t('Commission, %', 'Комиссия, %'), { placeholder: '2.5' }),
      freight_idea: field('form', 'freight_idea', t('Your freight idea', 'Ваша идея фрахта'), { placeholder: t('e.g. USD 40 per mt', 'например, 40 USD за тонну') }),
      status: field('form', 'status', t('Status of the cargo', 'Статус груза'), { options: CARGO_STATUS.map(function (x) { return [x[0], ru() ? x[2] : x[1]]; }) }),
      pus: field('form', 'pus', t('Pick-up surcharge', 'Надбавка за подбор груза')),
      deductible: field('form', 'deductible', t('Deductible', 'Франшиза')),
      req_type: field('form', 'req_type', t('Ship type', 'Тип судна'), { placeholder: 'BULK, MPP…' }),
      req_geared: field('form', 'req_geared', t('Own gear', 'Свои краны'), { options: [['', t('does not matter', 'не важно')], ['yes', t('required', 'нужны')], ['no', t('gearless only', 'только без кранов')]] }),
      req_dwt_min: field('form', 'req_dwt_min', t('Deadweight from, mt', 'Дедвейт от, т')),
      req_dwt_max: field('form', 'req_dwt_max', t('Deadweight to, mt', 'Дедвейт до, т')),
      req_max_age: field('form', 'req_max_age', t('Not older than, years', 'Не старше, лет')),
      req_capacity_min: field('form', 'req_capacity_min', t('Capacity from, m3', 'Вместимость от, м3')),
      req_crane: field('form', 'req_crane', t('Own gear to lift at least, t', 'Свои краны поднимают не меньше, т')),
      req_loa_max: field('form', 'req_loa_max', t('Length not over, m', 'Длина не более, м')),
      req_beam_max: field('form', 'req_beam_max', t('Beam not over, m', 'Ширина не более, м')),
      req_draft_max: field('form', 'req_draft_max', t('Draft not over, m', 'Осадка не более, м')),
      req_ice: field('form', 'req_ice', t('Ice class', 'Ледовый класс'), { options: [['', t('does not matter', 'не важно')], ['yes', t('required', 'нужен')]] }),
      req_fit: checksHtml('form', 'req_fit', t('Ship must be fitted with / approved for', 'Судно должно иметь оснащение и допуски')),
      enquiry: field('form', 'enquiry', t('If you paste the enquiry here, it goes into every freight request as written', 'Если вставить сюда текст запроса, он пойдёт в каждый запрос фрахта как есть'), { wide: true, area: true, rows: 6 }),
      note: field('form', 'note', t('Your note (never sent)', 'Ваша заметка (не отправляется)'), { wide: true, area: true, rows: 2 }),
      tags: field('form', 'tags', t('Tags (comma separated)', 'Теги (через запятую)'), { wide: true })
    };
  }
  var CARGO_FORM = [
    [['Ports and dates', 'Порты и даты'], ['load_port', 'load_details', 'load_port2', 'load_limits', 'load_area', 'discharge_area', 'laycan_from', 'laycan_to', 'laycan_words', 'discharge_port', 'discharge_details', 'discharge_port2', 'discharge_limits']],
    [['Cargo', 'Груз'], ['cargo_name', 'unit', 'qty_min', 'qty_max', 'tolerance', 'sf', 'sf_unit', 'sf_wog', 'own_ref', 'account', 'source', 'contact_email']],
    [['Rates and terms', 'Нормы и условия'], ['rates', 'contract_form', 'terms', 'clause', 'incoterms', 'hs_code', 'commission', 'freight_idea', 'status', 'pus', 'deductible']],
    [['Ship requirements', 'Требования к судну'], ['req_type', 'req_geared', 'req_dwt_min', 'req_dwt_max', 'req_max_age', 'req_capacity_min', 'req_crane', 'req_loa_max', 'req_beam_max', 'req_draft_max', 'req_ice', 'req_fit']],
    [['Enquiry text', 'Текст запроса'], ['enquiry', 'note', 'tags']]
  ];
  function fieldsOf(F, keys) { return keys.map(function (k) { return F[k]; }).join(''); }
  function cargoFormHtml() {
    if (state.wiz) return wizardHtml();
    var isNew = !state.form.id, F = cargoFields();
    return '<div class="scm-pane scm-card" data-qa="cargo-form"><div class="scm-title">' + esc(isNew ? t('New cargo', 'Новый груз') : t('Edit cargo', 'Изменить груз')) + '</div>'
      + CARGO_FORM.map(function (b) { return '<div class="scm-block">' + esc(t(b[0][0], b[0][1])) + '</div><div class="scm-grid">' + fieldsOf(F, b[1]) + '</div>'; }).join('')
      + audienceHtml('cargo-audience') + '<div class="scm-actions">' + btn(t('Save', 'Сохранить'), 'saveCargo()', { primary: true, qa: 'cargo-save' })
      + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'cargo-cancel' }) + '</div></div>';
  }
  // Skipi's own ship database, when the home gives access to it (deps.vessels, CONTRACT v0.9): fills what it knows, the rest is the user's.
  function dbHtml(kind) {
    if (!deps.vessels) return '';
    var h = '<div class="scm-actions">' + btn(t('Fill from the Skipi ship database', 'Заполнить из базы судов Skipi'), 'fromDb(\'' + kind + '\')', { small: true, qa: 'db-fill' }) + '</div>';
    if (state.vpick && state.vpick.kind === kind) {
      h += '<div class="scm-hist" data-qa="db-pick">';
      state.vpick.list.forEach(function (v, i) {
        h += '<div class="scm-hist-line"><span class="scm-hist-what"><button type="button" class="scm-link" data-qa="db-pick-' + i + '" onclick="SkipiChartering.pickVessel(' + i + ')">' + esc(clean(v.name)) + '</button> '
          + esc([v.imo ? 'IMO ' + v.imo : '', clean(v.vessel_type), num(v.dwt) ? thousands(num(v.dwt)) + ' dwt' : '', clean(v.built_year), clean(v.flag)].filter(Boolean).join(' · ')) + '</span></div>';
      });
      h += '</div>';
    }
    return h;
  }
  function applyVessel(kind, v) {
    var f = state[kind]; if (!f || !v) return;
    var nameKey = kind === 'iform' ? 'name' : 'ship_name';
    var map = { imo: v.imo, ship_type: [clean(v.vessel_type), clean(v.vessel_subtype)].filter(Boolean).join(' / '), dwt: v.dwt, built: v.built_year, flag: v.flag, class_society: v.class_society,
      manager: v.commercial_manager_name, builder: v.builder_origin, gt: v.gross_tonnage, sanctioned: v.is_sanctioned ? 'yes' : '' };
    f[nameKey] = clean(v.name) || f[nameKey];
    Object.keys(map).forEach(function (k) { if (k in f && clean(map[k]) && (k === 'imo' || !clean(f[k]))) f[k] = clean(map[k]); });
    state.vpick = null; state.errors = {};
    if (v.is_sanctioned) toast(t('This ship is on a sanctions list.', 'Это судно в санкционном списке.'), 'warn');
    else toast(t('Filled from the ship database. Check and add the rest.', 'Заполнено из базы судов. Проверьте и дополните остальное.'), 'success');
  }
  function pairFormHtml() {
    var isNew = !state.pform.id, steps = STEPS.map(function (s) { return [s, stepName(s)]; });
    return '<div class="scm-pane scm-card" data-qa="pair-form"><div class="scm-title">' + esc(isNew ? t('Add ship', 'Добавить судно') : t('Ship', 'Судно')) + '</div>' + dbHtml('pform') + '<div class="scm-grid">'
      + field('pform', 'ship_name', t('Ship name', 'Название судна'), { required: true, list: 'ships' })
      + field('pform', 'imo', t('IMO number', 'Номер ИМО'), { placeholder: t('7 digits', '7 цифр') })
      + field('pform', 'dwt', t('Deadweight, mt', 'Дедвейт, т'))
      + field('pform', 'open_place', t('Open at (port or area)', 'Открыто в (порт или район)'))
      + field('pform', 'open_from', t('Open from', 'Открыто с'), { type: 'date' })
      + field('pform', 'open_to', t('Open to', 'Открыто по'), { type: 'date' })
      + field('pform', 'contact_company', t('Whom to write to (company, person)', 'Кому писать (компания, человек)'))
      + field('pform', 'contact_email', t('E-mail', 'Почта'), { type: 'email', list: 'emails' })
      + (isNew ? '' : field('pform', 'step', t('Step', 'Шаг'), { options: steps })
        + field('pform', 'rate', t('Quoted rate', 'Полученная ставка'), { placeholder: t('e.g. USD 42 per mt', 'например, 42 USD за тонну') }))
      + field('pform', 'note', t('Your note (never sent)', 'Ваша заметка (не отправляется)'), { wide: true, area: true, rows: 2 })
      + '</div><div class="scm-actions">' + btn(t('Save', 'Сохранить'), 'savePair()', { primary: true, qa: 'pair-save' })
      + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'pair-cancel' }) + '</div></div>';
  }
  function line(label, value) {
    return value ? '<div class="scm-line"><span class="scm-line-k">' + esc(label) + '</span><span class="scm-line-v">' + esc(value) + '</span></div>' : '';
  }
  function pairHtml(p) {
    var id = Number(p.id), h = '<div class="scm-pair" data-qa="pair-' + id + '"><div class="scm-pair-head"><span class="scm-pair-name">' + esc(clean(p.ship_name)) + '</span>'
      + '<span class="scm-step scm-step-' + esc(p.step) + '" data-qa="pair-step-' + id + '">' + esc(stepName(p.step)) + '</span></div>'
      + '<div class="scm-pair-sub">' + esc([p.imo ? 'IMO ' + p.imo : '', num(p.dwt) ? thousands(num(p.dwt)) + ' dwt' : '',
        clean(p.open_place) ? t('open ', 'открыто ') + clean(p.open_place) : '', span(p.open_from, p.open_to)].filter(Boolean).join(' · ')) + '</div>'
      + '<div class="scm-pair-sub">' + esc([clean(p.contact_company), clean(p.contact_email)].filter(Boolean).join(' · ')) + '</div>';
    if (p.step !== 'new') {
      h += '<div class="scm-pair-sub">' + esc([p.requested_at ? t('request sent ', 'запрос отправлен ') + day(p.requested_at) : '',
        clean(p.rate) ? t('quoted ', 'ставка ') + clean(p.rate) : ''].filter(Boolean).join(' · ')) + '</div>';
    }
    h += deadlineHtml(p);
    if (clean(p.note)) h += '<div class="scm-pair-note">' + esc(p.note) + '</div>';
    h += '<div class="scm-actions">';
    if (state.removing === 'pair-' + id) {
      h += btn(t('Yes, remove', 'Да, убрать'), 'removePair(' + id + ')', { small: true, primary: true, qa: 'pair-remove-yes' })
        + btn(t('Keep', 'Оставить'), 'askRemove(null)', { small: true, qa: 'pair-remove-no' });
    } else {
      h += btn(p.step === 'new' ? t('Freight request', 'Запрос фрахта') : t('Request again', 'Запросить ещё раз'), 'request(' + id + ')', { small: true, primary: p.step === 'new', qa: 'pair-request-' + id });
      if (p.step === 'requested') h += btn(t('Quotation received', 'Котировка получена'), 'step(' + id + ',\'quoted\')', { small: true, qa: 'pair-quoted-' + id });
      if (p.step === 'quoted') h += btn(t('Firm', 'Фирма'), 'step(' + id + ',\'firm\')', { small: true, qa: 'pair-firm-' + id });
      if (p.step === 'firm' || p.step === 'subs') h += btn(t('Fixed', 'Зафиксировано'), 'step(' + id + ',\'fixed\')', { small: true, qa: 'pair-fixed-' + id });
      if (p.step === 'subs') h += btn(t('Extend subjects 24 h', 'Продлить сабжекты на 24 ч'), 'quickEvent(' + id + ',\'extended\')', { small: true, qa: 'pair-extend-' + id });
      if (p.step === 'fixed') h += btn(t('Cancel fixture', 'Отменить фиксацию'), 'quickEvent(' + id + ',\'cancelled\')', { small: true, qa: 'pair-cancel-' + id });
      if (p.step === 'dropped') h += btn(t('Relaunch', 'Запустить заново'), 'quickEvent(' + id + ',\'relaunch\')', { small: true, qa: 'pair-relaunch-' + id });
      if (p.step === 'firm' || p.step === 'subs' || p.step === 'fixed') h += btn(t('Recap', 'Рекап'), 'recapFromPair(' + id + ')', { small: true, qa: 'pair-recap-' + id });
      if (p.step !== 'dropped' && p.step !== 'fixed' && p.step !== 'new') h += btn(t('Dropped', 'Отпало'), 'step(' + id + ',\'dropped\')', { small: true, qa: 'pair-dropped-' + id });
      h += btn(t('Edit', 'Изменить'), 'editPair(' + id + ')', { small: true, qa: 'pair-edit-' + id })
        + btn(t('Remove', 'Убрать'), 'askRemove(\'pair-' + id + '\')', { small: true, qa: 'pair-remove-' + id })
        + btn(t('Negotiation · ' + (p.events || []).length, 'Ход торга · ' + (p.events || []).length), 'history(' + id + ')', { small: true, qa: 'pair-history-toggle-' + id });
    }
    h += '</div>';
    if (state.hist === id) h += historyHtml(p);
    return h + '</div>';
  }
  function cargoHtml() {
    var c = state.cargo;
    if (c.shared) return sharedCargoHtml(c);
    var h = '<div class="scm-pane scm-card" data-qa="cargo-card"><div class="scm-head"><div class="scm-title">' + esc(portsText(c, 'load') + ' → ' + portsText(c, 'discharge')) + '</div>'
      + '<button type="button" class="scm-star' + (c.starred ? ' scm-on' : '') + '" data-qa="cargo-star" title="' + esc(t('Star', 'Отметить')) + '" onclick="SkipiChartering.star()">' + (c.starred ? '★' : '☆') + '</button>'
      + '<span class="scm-step" data-qa="cargo-status">' + esc(cargoStatusName(c.status)) + '</span>'
      + (c.archived ? '<span class="scm-step">' + esc(t('Archive', 'Архив')) + '</span>' : '') + '</div>'
      + line(t('Reference', 'Номер'), [clean(c.ref), clean(c.own_ref)].filter(Boolean).join(' / '))
      + line(t('Account', 'Аккаунт'), clean(c.account))
      + line(t('Loading', 'Погрузка'), [portsText(c, 'load'), clean(c.load_details), limitsText(c, 'load')].filter(Boolean).join(', '))
      + line(t('Laycan', 'Лейкан'), laycanText(c)) + (clean(c.laycan_note) ? line(t('As written', 'Как в источнике'), clean(c.laycan_note)) : '')
      + line(t('Discharging', 'Выгрузка'), [portsText(c, 'discharge'), clean(c.discharge_details), limitsText(c, 'discharge')].filter(Boolean).join(', '))
      + line(t('Cargo', 'Груз'), [clean(c.cargo_name), qtyText(c)].filter(Boolean).join(', ')) + line(t('Stowage factor', 'Удельный погрузочный объём'), sfText(c))
      + line(t('Rates', 'Нормы'), clean(c.rates)) + line(t('Terms', 'Условия'), clean(c.terms))
      + line(t('Commission', 'Комиссия'), clean(c.commission) ? clean(c.commission) + ' %' : '')
      + line(t('Quantity tolerance', 'Допуск по количеству'), clean(c.tolerance)) + line(t('Contract form', 'Проформа'), formName(c.contract_form))
      + line(t('Ship must have', 'Судно должно иметь'), [fitNames(c.req_fit), c.req_ice === 'yes' ? t('ice class', 'ледовый класс') : '', num(c.req_capacity_min) ? fmt(c.req_capacity_min) + ' m3+' : '', num(c.req_crane) ? t('gear ', 'краны ') + num(c.req_crane) + ' t+' : '',
        num(c.req_loa_max) ? t('length up to ', 'длина до ') + num(c.req_loa_max) + ' m' : '', num(c.req_beam_max) ? t('beam up to ', 'ширина до ') + num(c.req_beam_max) + ' m' : '', num(c.req_draft_max) ? t('draft up to ', 'осадка до ') + num(c.req_draft_max) + ' m' : ''].filter(Boolean).join(', '))
      + (timedOut(c) ? line(t('Listing', 'Размещение'), timedOut(c) === 'laycan' ? t('laycan has passed', 'лейкан прошёл') : t('timed out after 96 hours — relaunch', 'истекло через 96 часов — запустите заново'))
        : line(t('Recorded', 'Записано'), c.listed_at ? moment(c.listed_at) : ''))
      + line(t('Bazar', 'Базар'), pubLine(c) || t('Not on Bazar — only you see it', 'Не на Базаре — видите только вы'))
      + line(t('Pick-up surcharge', 'Надбавка за подбор груза'), clean(c.pus)) + line(t('Deductible', 'Франшиза'), clean(c.deductible))
      + line(t('Freight idea', 'Идея фрахта'), clean(c.freight_idea)) + line(t('Incoterms / HS', 'Инкотермс / HS'), [clean(c.incoterms), clean(c.hs_code)].filter(Boolean).join(' / '))
      + line(t('Ship required', 'Требуется судно'), [clean(c.req_type), c.req_geared === 'yes' ? t('geared', 'с кранами') : c.req_geared === 'no' ? t('gearless only', 'только без кранов') : '',
        num(c.req_dwt_min) || num(c.req_dwt_max) ? [fmt(c.req_dwt_min), fmt(c.req_dwt_max)].filter(Boolean).join(' – ') + ' dwt' : '', num(c.req_max_age) ? t('up to ', 'до ') + num(c.req_max_age) + t(' years', ' лет') : ''].filter(Boolean).join(', '));
    h += tagsHtml(c.tags);
    if (clean(c.enquiry)) h += '<div class="scm-enquiry" data-qa="cargo-enquiry">' + esc(c.enquiry) + '</div>';
    if (clean(c.note)) h += '<div class="scm-pair-note">' + esc(c.note) + '</div>';
    h += commentsHtml('cargo:' + Number(c.id));
    h += '<div class="scm-actions">';
    if (state.removing === 'cargo') {
      h += btn(t('Yes, delete the cargo and its ships', 'Да, удалить груз и его суда'), 'removeCargo()', { primary: true, qa: 'cargo-remove-yes' })
        + btn(t('Keep', 'Оставить'), 'askRemove(null)', { qa: 'cargo-remove-no' });
    } else {
      h += pubButtons(c, 'cargo') + btn(t('Edit', 'Изменить'), 'editCargo()', { qa: 'cargo-edit' }) + (timedOut(c) === 'time' ? btn(t('Relaunch', 'Запустить заново'), 'relaunch()', { primary: true, qa: 'cargo-relaunch' }) : '')
        + btn(c.archived ? t('Back to active', 'Вернуть в активные') : t('To archive', 'В архив'), 'archive(' + (c.archived ? 'false' : 'true') + ')', { qa: 'cargo-archive-toggle' })
        + btn(t('Delete', 'Удалить'), 'askRemove(\'cargo\')', { qa: 'cargo-remove' })
        + btn(t('Close', 'Закрыть'), 'close()', { qa: 'cargo-close' });
    }
    h += '</div><div class="scm-head scm-ships-head"><div class="scm-block">' + esc(t('Ships · ' + state.pairs.length, 'Суда · ' + state.pairs.length)) + '</div>'
      + btn(t('Add ship', 'Добавить судно'), 'newPair()', { primary: true, small: true, qa: 'pair-add' }) + '</div>';
    if (!state.pairs.length) h += '<div class="scm-note" data-qa="pair-empty">' + esc(t('List the ships you want to ask. One freight request per ship — your mail program opens with the letter ready.', 'Перечислите суда, у которых хотите запросить фрахт. Один запрос на судно — почтовая программа откроется с готовым письмом.')) + '</div>';
    state.pairs.forEach(function (p) { h += pairHtml(p); });
    return h + '</div>';
  }
  // ---- shared: tags, moments, money ------------------------------------------
  function tagsHtml(v) {
    var list = String(v || '').split(',').map(clean).filter(Boolean);
    if (!list.length) return '';
    return '<div class="scm-tags">' + list.map(function (x) { return '<span class="scm-tag">#' + esc(x.replace(/^#/, '')) + '</span>'; }).join('') + '</div>';
  }
  function two(n) { return (n < 10 ? '0' : '') + n; }
  function nowLocal() {
    if (typeof deps.now === 'function') return String(deps.now());
    var d = new Date();
    return d.getFullYear() + '-' + two(d.getMonth() + 1) + '-' + two(d.getDate()) + 'T' + two(d.getHours()) + ':' + two(d.getMinutes());
  }
  function moment(v) { var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v || '')); return m ? m[3] + '.' + m[2] + '.' + m[1] + ' ' + m[4] + ':' + m[5] : day(v); }
  // v1.4.1 (case 349): a market record's time comes from the server in UTC. It is shown in the device's own time with
  // the zone named, so «Published» never reads as a time without a zone.
  function utcMoment(v) {
    var m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})/.exec(String(v || '')); if (!m) return day(v);
    var d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5])), off = -d.getTimezoneOffset(), h = Math.floor(Math.abs(off) / 60), mm = Math.abs(off) % 60;
    return two(d.getDate()) + '.' + two(d.getMonth() + 1) + '.' + d.getFullYear() + ' ' + two(d.getHours()) + ':' + two(d.getMinutes())
      + ' (UTC' + (off < 0 ? '−' : '+') + h + (mm ? ':' + two(mm) : '') + ')';
  }
  function expired(v) { return !!v && String(v) < nowLocal(); }
  function stamp(local) {
    var x = String(local || '').slice(0, 16);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(x)) return null;
    var n = Date.parse(x + ':00Z'); return isNaN(n) ? null : n;
  }
  function addHours(local, h) { var n = stamp(local); return n === null ? '' : new Date(n + h * 3600000).toISOString().slice(0, 16); }
  function soon(v) { var a = stamp(v), b = stamp(nowLocal()); return a !== null && b !== null && a >= b && a - b <= 30 * 60000; }
  function formName(code) { for (var i = 1; i < FORMS.length; i++) if (FORMS[i][0] === code) return FORMS[i][1].replace(/ \(.*$/, ''); return ''; }
  function fitNames(v) { var have = String(v || '').split(',').map(clean); return FIT.filter(function (f) { return have.indexOf(f[0]) >= 0; }).map(function (f) { return ru() ? f[2] : f[1]; }).join(', '); }
  // Case 334 (Montline, owner 10.12.2026): rates stay as written — a bare pair of figures gets no SHEX and no unit,
  // what was not stated stays not stated; explicit CQD / SHEX are kept as typed.
  function normRates(v) { return clean(v); }
  // Laycan as brokers write it: «beg / mid / end Dec», «10 Dec onwards», «spot», «10-15 Dec».
  function parseLaycan(text, now) {
    // case 332: «30 Dec 2026 cancelling, start TBC» gives the cancelling date alone — the start stays empty
    // case 332 (owner 24.12.2026): «spot» and a year that is not confirmed («year TBC») name no dates — the words stay alone
    if (spotWords(text) || yearOpen(text)) return null;
    var r = parseLaycanDates(text, now);
    if (r && r.from === r.to && /\bcanc/i.test(String(text || '')) && !/onw|from|ready/i.test(String(text || ''))) r = { from: '', to: r.to };
    return r;
  }
  function spotWords(text) { return /\b(spot|prompt|ppt)\b/i.test(String(text || '')); }
  function yearOpen(text) { var x = String(text || ''); return /\btb[ca]\b/i.test(x) && !/\b20\d\d\b/.test(x); }
  function monthOnly(text) { var x = clean(text).toLowerCase().replace(/\b20\d\d\b/g, ''); return !/\d/.test(x) && !/\b(beg|mid|end)/.test(x) && /\b(jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)/.test(x); }
  function parseLaycanDates(text, now) {
    var x = clean(text).toLowerCase(), today = String(now || nowLocal()).slice(0, 10), y = Number(today.slice(0, 4)), m = Number(today.slice(5, 7)), mi = -1;
    function iso(yy, mm, dd) { var last = new Date(Date.UTC(yy, mm, 0)).getUTCDate(); return yy + '-' + two(mm) + '-' + two(Math.max(1, Math.min(dd, last))); }
    if (!x) return null;
    // case 776: day.month to day.month, «28.12–02.01» (the end in the next year when its month is earlier); and «28 Dec - 2 Jan»
    function yearOf(mon, yr, after) { return yr ? (yr < 100 ? 2000 + yr : yr) : after ? (mon < after[0] ? after[1] + 1 : after[1]) : (mon < m ? y + 1 : y); }
    var nd = /(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?\s*(?:-|–|—|to)\s*(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?/.exec(x);
    if (nd && Number(nd[2]) <= 12 && Number(nd[5]) <= 12) {
      var y1 = yearOf(Number(nd[2]), Number(nd[3] || 0));
      return { from: iso(y1, Number(nd[2]), Number(nd[1])), to: iso(yearOf(Number(nd[5]), Number(nd[6] || 0), [Number(nd[2]), y1]), Number(nd[5]), Number(nd[4])) };
    }
    // case 332 (Montline 24.12.2026): «26-29/12», «05-15.01 (year TBC)» — two days of one numeric month; both ends are kept
    var dr = /(?:^|[^\d.\/])(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?(?![\d.\/])/.exec(' ' + x);
    if (dr && Number(dr[3]) >= 1 && Number(dr[3]) <= 12 && Number(dr[1]) <= 31 && Number(dr[2]) <= 31) {
      var yr = yearOf(Number(dr[3]), Number(dr[4] || 0));
      return { from: iso(yr, Number(dr[3]), Number(dr[1])), to: iso(yr, Number(dr[3]), Number(dr[2])) };
    }
    var n1 = /(?:^|[^\d.\/])(\d{1,2})[.\/](\d{1,2})(?:[.\/](\d{2,4}))?(?![\d.\/])/.exec(' ' + x);
    if (n1 && Number(n1[2]) <= 12 && !/[a-z]{3}/.test(x.replace(/\b(onw\w*|from|ready|as|canc\w*)\b/g, ''))) {
      var one1 = iso(yearOf(Number(n1[2]), Number(n1[3] || 0)), Number(n1[2]), Number(n1[1]));
      return { from: one1, to: /onw|from|ready/.test(x) ? addDays(one1, 7) : one1 };
    }
    var MON = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'];
    var wd = /(\d{1,2})\s*([a-z]{3})[a-z]*\.?\s*(?:-|–|—|\/|to)\s*(\d{1,2})\s*([a-z]{3})/.exec(x.replace(/20\d\d/g, ''));
    if (wd && MON.indexOf(wd[2]) >= 0 && MON.indexOf(wd[4]) >= 0) {
      var m1 = MON.indexOf(wd[2]) + 1, m2 = MON.indexOf(wd[4]) + 1, yx = /(20\d\d)/.exec(x), w1 = yearOf(m1, yx ? Number(yx[1]) : 0);
      return { from: iso(w1, m1, Number(wd[1])), to: iso(yearOf(m2, 0, [m1, w1]), m2, Number(wd[3])) };
    }
    ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].forEach(function (k, i) { if (x.indexOf(k) >= 0) mi = i; });
    var mm = mi >= 0 ? mi + 1 : m, yy = mi >= 0 && mm < m ? y + 1 : y, ym = /(20\d\d)/.exec(x);
    if (ym) yy = Number(ym[1]);
    if (/\bbeg/.test(x)) return { from: iso(yy, mm, 1), to: iso(yy, mm, 10) };
    if (/\bmid/.test(x)) return { from: iso(yy, mm, 10), to: iso(yy, mm, 20) };
    if (/\bend/.test(x)) return { from: iso(yy, mm, 20), to: iso(yy, mm, 30) };
    var rest = x.replace(/20\d\d/, ''), d = (mi >= 0 ? /(\d{1,2})\s*(?:-|–|—|\/|to)\s*(\d{1,2})/ : /(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})/).exec(rest), one = /(\d{1,2})/.exec(rest);
    if (d) return { from: iso(yy, mm, Number(d[1])), to: iso(yy, mm, Number(d[2])) };
    if (one) { var f = iso(yy, mm, Number(one[1])); return { from: f, to: /onw|from|ready/.test(x) ? addDays(f, 7) : f }; }
    return null;
  }
  // A listing lives 96 hours or until its laycan passes, whichever comes first; then it must be relaunched.
  // An open-ended laycan (a start, no end) does not pass: only the 96 hours end such a listing.
  function timedOut(c) {
    var now = nowLocal(), last = c.laycan_to, a = stamp(c.listed_at), b = stamp(now);
    if (last && last < now.slice(0, 10)) return 'laycan';
    if (a !== null && b !== null && b - a > 96 * 3600000) return 'time';
    return '';
  }
  // Case 903 (Montline 19.12.2026): «01.10.2027 – 31.10.2026» — a period that ends before it starts is a slip of the source,
  // not a ship whose dates have passed: nothing is concluded from it, the dates are to confirm; the year is not guessed.
  function datesOdd(p) { return !!p.open_from && !!p.open_to && p.open_to < p.open_from; }
  function posStale(p) { var last = p.open_to || p.open_from; return !datesOdd(p) && !!last && last < nowLocal().slice(0, 10); }
  // Case 939 (Montline 21.12.2026): «01.10.2027 – 31.10.2026» stood in the Fleet as «Open» — the slip was named only inside the match.
  // The row says it before the card is opened; the dates stay as written, the year is not guessed (case 903).
  function posOddWord() { return t('Dates to confirm', 'Даты уточнить'); }
  function posStateWord(p) { return datesOdd(p) ? posOddWord() : posStale(p) ? t('Dates passed', 'Даты прошли') : posStatusName(p.status || 'open'); }
  // Case 905: a «spot» cargo has no laycan of its own — the match takes the next 10 days as its window and says so.
  // Case 911 (19.12.2026): a spot cargo and a cargo loading 17 days after the ship opens both read «in time» at the same
  // score. The reason names both dates and the days between them; the score itself is not touched.
  function betweenText(p, lf) {
    var from = p.open_from || p.open_to, last = p.open_to || p.open_from, n = Math.round((Date.parse(lf + 'T00:00:00Z') - Date.parse(last + 'T00:00:00Z')) / 86400000);
    if (isNaN(n)) return '';
    if (n < 0) return ': ' + t('the open window (' + span(from, last) + ') overlaps the laycan', 'окно открытия (' + span(from, last) + ') пересекается с лейканом');
    if (n === 0) return ': ' + t('the open window ends on the day loading starts (' + day(lf) + ')', 'окно открытия кончается в день начала погрузки (' + day(lf) + ')');
    return ': ' + n + (p.open_to ? t(' days from the end of the open window (', ' дн. от конца окна открытия (') : t(' days from the opening (', ' дн. от открытия (')) + day(last) + t(') to the start of loading (', ') до начала погрузки (') + day(lf) + ')';
  }
  function spotCargo(c) { return !!c && !(c.laycan_from || c.laycan_to) && /\b(spot|prompt|ppt)\b/i.test([c.laycan_note, c.enquiry, c.tags, c.laycan].join(' ')); }
  function checksHtml(kind, key, label) {
    var have = String((state[kind] || {})[key] || '').split(',').filter(Boolean);
    return '<div class="scm-field scm-wide"><span class="scm-label">' + esc(label) + '</span><div class="scm-checks" data-qa="scm-' + kind + '-' + key + '">' + FIT.map(function (f) {
      return '<label class="scm-check"><input type="checkbox" data-qa="check-' + key + '-' + f[0] + '"' + (have.indexOf(f[0]) >= 0 ? ' checked' : '') + ' onchange="SkipiChartering.toggleCheck(\'' + kind + '\',\'' + key + '\',\'' + f[0] + '\')"> ' + esc(ru() ? f[2] : f[1]) + '</label>';
    }).join('') + '</div></div>';
  }
  // The terms of a pair, agreed one by one.
  function termsOf(p) { var o = {}; try { o = JSON.parse(p.terms_table || '{}') || {}; } catch (e) { o = {}; } return o; }
  function termsHtml(p) {
    var id = Number(p.id), rows = state.tform && state.tform.pair === id ? state.tform.rows : termsOf(p), filled = 0, agreed = 0, declined = 0;
    var h = '<div class="scm-block">' + esc(t('Terms, one by one', 'Условия по пунктам')) + '</div><div class="scm-terms" data-qa="terms-' + id + '">';
    TERM_KEYS.forEach(function (k) {
      var r = rows[k[0]] || { v: '', s: 'open' };
      if (clean(r.v)) { filled++; if (r.s === 'agreed') agreed++; if (r.s === 'declined') declined++; }
      h += '<div class="scm-term"><span class="scm-term-k">' + esc(ru() ? k[2] : k[1]) + '</span><input class="scm-input" data-qa="term-' + k[0] + '" type="text" autocomplete="off" value="' + esc(r.v) + '" oninput="SkipiChartering.termSet(' + id + ',\'' + k[0] + '\',this.value)">'
        + '<select class="scm-input" data-qa="term-state-' + k[0] + '" onchange="SkipiChartering.termState(' + id + ',\'' + k[0] + '\',this.value)">'
        + [['open', t('open', 'обсуждается')], ['agreed', t('agreed', 'согласовано')], ['declined', t('declined', 'отклонено')]].map(function (o) { return '<option value="' + o[0] + '"' + ((r.s || 'open') === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select></div>';
    });
    h += '<div class="scm-pair-sub" data-qa="terms-sum-' + id + '">' + esc(!filled ? t('Enter the terms on the table; mark each as it is agreed or declined.', 'Внесите условия; отмечайте каждое, когда оно согласовано или отклонено.')
      : filled === agreed ? t('All ' + filled + ' terms agreed: fix clean or on subjects.', 'Все условия согласованы (' + filled + '): фиксируйте чисто или на сабжектах.')
        : t('Agreed ' + agreed + ' of ' + filled + (declined ? ', declined ' + declined : '') + '.', 'Согласовано ' + agreed + ' из ' + filled + (declined ? ', отклонено ' + declined : '') + '.')) + '</div>';
    return h + '<div class="scm-actions">' + btn(t('Save the terms', 'Сохранить условия'), 'saveTerms(' + id + ')', { small: true, qa: 'terms-save-' + id }) + '</div></div>';
  }
  function val(v) { var n = Number(String(v == null ? '' : v).replace(/[\s,]/g, '')); return isFinite(n) ? n : 0; }
  function money(n) { return typeof n === 'number' && isFinite(n) && n !== 0 ? (n < 0 ? '−' : '') + thousands(Math.round(Math.abs(n))) : ''; }

  // ---- negotiation on a pair --------------------------------------------------
  function eventName(k) {
    return { request: t('Request sent', 'Запрос отправлен'), quotation: t('Quotation received', 'Котировка получена'), counter: t('Counter sent', 'Контр-предложение отправлено'),
      firm: t('Firm offer', 'Твёрдая оферта'), subjects: t('Fixed on subjects', 'Зафиксировано на сабжектах'), lifted: t('Subjects lifted', 'Сабжекты сняты'),
      extended: t('Subjects extended', 'Срок сабжектов продлён'), cancelled: t('Fixture cancelled', 'Фиксация отменена'), relaunch: t('Relaunched', 'Запущено заново'),
      fixed: t('Fixed clean', 'Зафиксировано чисто'), dropped: t('Dropped', 'Отпало'), note: t('Note', 'Заметка') }[k] || k;
  }
  function deadlineHtml(p) {
    var ev = (p.events || []).slice().reverse(), h = '';
    for (var i = 0; i < ev.length; i++) {
      if (ev[i].valid_until || ev[i].subjects_until) {
        if (p.step === 'fixed' || p.step === 'dropped') break;
        if (ev[i].valid_until) h += '<div class="scm-pair-sub' + (expired(ev[i].valid_until) ? ' scm-late' : soon(ev[i].valid_until) ? ' scm-soon' : '') + '" data-qa="pair-valid-' + Number(p.id) + '">' + esc((expired(ev[i].valid_until) ? t('validity expired ', 'срок действия истёк ')
          : soon(ev[i].valid_until) ? t('less than 30 minutes left — valid until ', 'осталось меньше 30 минут — действует до ') : t('valid until ', 'действует до ')) + moment(ev[i].valid_until)) + '</div>';
        if (ev[i].subjects_until) h += '<div class="scm-pair-sub' + (expired(ev[i].subjects_until) ? ' scm-late' : soon(ev[i].subjects_until) ? ' scm-soon' : '') + '" data-qa="pair-subs-' + Number(p.id) + '">' + esc((expired(ev[i].subjects_until) ? t('subjects deadline passed ', 'срок снятия сабжектов прошёл ')
          : soon(ev[i].subjects_until) ? t('less than 30 minutes left — subjects to be lifted by ', 'осталось меньше 30 минут — сабжекты снять до ') : t('subjects to be lifted by ', 'сабжекты снять до ')) + moment(ev[i].subjects_until)
          + (expired(ev[i].subjects_until) && p.step === 'subs' ? t(' — not concluded unless extended', ' — без продления сделка не состоялась') : '')) + '</div>';
        break;
      }
    }
    return h;
  }
  function historyHtml(p) {
    var id = Number(p.id), h = '<div class="scm-hist" data-qa="pair-history-' + id + '">' + termsHtml(p) + '<div class="scm-block">' + esc(t('Steps', 'Шаги')) + '</div>';
    (p.events || []).forEach(function (e) {
      h += '<div class="scm-hist-line"><span class="scm-hist-when">' + esc(day(e.at)) + '</span><span class="scm-hist-what"><b>' + esc(eventName(e.kind)) + '</b>'
        + esc([clean(e.rate) ? ' · ' + clean(e.rate) : '', e.valid_until ? ' · ' + t('valid until ', 'действует до ') + moment(e.valid_until) : '',
          clean(e.subjects) ? ' · ' + t('subjects: ', 'сабжекты: ') + clean(e.subjects) : '', e.subjects_until ? ' · ' + t('lift by ', 'снять до ') + moment(e.subjects_until) : ''].join(''))
        + (clean(e.note) ? '<br>' + esc(e.note) : '') + '</span></div>';
    });
    if (!(p.events || []).length) h += '<div class="scm-pair-sub">' + esc(t('Nothing recorded yet.', 'Пока ничего не записано.')) + '</div>';
    if (state.eform && state.eform.pair === id) {
      h += '<div class="scm-grid">' + field('eform', 'kind', t('What happened', 'Что произошло'), { options: EVENT_KINDS.map(function (k) { return [k, eventName(k)]; }) })
        + field('eform', 'rate', t('Rate', 'Ставка'), { placeholder: t('e.g. USD 42 per mt', 'например, 42 USD за тонну') })
        + field('eform', 'valid_until', t('Valid until', 'Действует до'), { type: 'datetime-local' })
        + field('eform', 'subjects_until', t('Subjects to be lifted by', 'Сабжекты снять до'), { type: 'datetime-local' })
        + field('eform', 'subjects', t('Subjects', 'Сабжекты'), { wide: true, placeholder: t('e.g. stem, receivers\' approval', 'например, подтверждение груза, одобрение получателей') })
        + field('eform', 'note', t('Terms agreed or countered, your note', 'Согласованные или встречные условия, заметка'), { wide: true, area: true, rows: 2 })
        + '</div><div class="scm-actions">' + btn(t('Record', 'Записать'), 'saveEvent()', { small: true, primary: true, qa: 'event-save' }) + btn(t('Cancel', 'Отмена'), 'cancelEvent()', { small: true, qa: 'event-cancel' }) + '</div>';
    } else h += '<div class="scm-actions">' + btn(t('Record a step', 'Записать шаг'), 'newEvent(' + id + ')', { small: true, primary: true, qa: 'event-add-' + id }) + '</div>';
    return h + '</div>';
  }

  // ---- documents, voyages, estimates, orders --------------------------------
  function recapText(x) {
    var L = [(x.doc_type === 'booking' ? 'BOOKING NOTE' : x.doc_type === 'contract' ? 'CHARTER PARTY — MAIN TERMS' : x.doc_type === 'tc' ? 'TIME CHARTER — MAIN TERMS' : x.doc_type === 'bl' ? 'BILL OF LADING — DRAFT' : 'FIXTURE RECAP') + (clean(x.name) ? ' — ' + clean(x.name) : '')];
    function add(k, v) { if (clean(v)) L.push(k + ': ' + clean(v)); }
    var tc = x.doc_type === 'tc', bl = x.doc_type === 'bl';
    add('Date', day(x.date)); if (bl) add('Bill of lading number', x.bl_no); add('Ship', x.ship); add('Owners / carrier', x.owner); add('Charterers / merchant', x.charterer);
    if (bl) { add('Shipper', x.shipper); add('Consignee', x.consignee); add('Notify party', x.notify); add('Shipped on board', day(x.shipment_date)); }
    add(tc ? 'Intended cargo' : 'Cargo', x.cargo);
    if (tc) { add('Delivery', x.delivery); add('Redelivery', x.redelivery); add('Duration', x.duration); add('Hire per day', x.hire); add('Trading limits and exclusions', x.trading_limits); add('Bunkers', x.bunkers); }
    else { add('Loading', x.load_port); add('Discharging', x.discharge_port); if (!bl) add('Laycan', x.laycan); add('Freight', x.freight); }
    if (!tc && !bl) { add('Loading / discharging rates', x.rates); add('Demurrage / detention', x.demurrage); }
    if (!bl) add('Commission', clean(x.commission) ? clean(x.commission) + '%' : '');
    if (clean(x.terms)) L.push('', 'Terms:', String(x.terms).replace(/\s+$/, ''));
    if (clean(x.subjects) && !bl) L.push('', 'Subjects: ' + clean(x.subjects));
    if (!bl) add('Contract form', x.form);
    add('Cargo reference', x.cargo_ref);
    L.push('', bl ? 'End of draft.' : 'End of recap.');
    return L.join('\n');
  }
  function intermodalResult(x) {
    var costs = 0, income = 0, rows = [];
    String(x.im_lines || '').split('\n').forEach(function (l) {
      var p = l.split(';').map(clean); if (!p[0]) return;
      var q = p[1] === '' || p[1] == null ? 1 : val(p[1]), c = q * val(p[2]), i = q * val(p[3]);
      costs += c; income += i; rows.push({ name: p[0], qty: q, costs: c, income: i });
    });
    if (!rows.length) return null;
    var comm = income * val(x.commission) / 100, result = income - comm - costs, w = val(x.im_weight), v = val(x.im_volume);
    return { intermodal: true, rows: rows, costs: costs, income: income, gross: income, comm: comm, net: income - comm, result: result, perMt: w > 0 ? result / w : 0, perM3: v > 0 ? result / v : 0, total: 0, tce: 0 };
  }
  function calcResult(x) {
    if (x.calc_type === 'intermodal') return intermodalResult(x);
    var sb = val(x.speed_ballast) > 0 ? val(x.dist_ballast) / (val(x.speed_ballast) * 24) : 0, sl = val(x.speed_laden) > 0 ? val(x.dist_laden) / (val(x.speed_laden) * 24) : 0;
    var port = val(x.days_load) + val(x.days_discharge) + val(x.days_extra), total = sb + sl + port;
    var gross = val(x.lumpsum) || val(x.qty) * val(x.freight);
    if (!gross && !total) return null;
    var comm = gross * val(x.commission) / 100, net = gross - comm;
    var fuel = (sb * val(x.cons_ballast) + sl * val(x.cons_laden) + port * val(x.cons_port)) * val(x.fuel_price);
    var ports = val(x.costs_load) + val(x.costs_discharge) + val(x.costs_other), result = net - fuel - ports;
    return { sea: sb + sl, port: port, total: total, gross: gross, comm: comm, net: net, fuel: fuel, ports: ports, result: result, tce: total > 0 ? result / total : 0,
      profit: val(x.daily_cost) ? result - val(x.daily_cost) * total : null };
  }
  // A voyage as a list of ports: sailing time from miles and speed, slowed by the weather allowance, plus days in port.
  // Miles left empty are taken as the great-circle distance between the two ports of the directory, when both have coordinates.
  function voyagePlan(x) {
    var rows = [], cur = stamp(String(x.start || '').slice(0, 10) + 'T00:00'), prev = '', total = 0;
    String(x.legs || '').split('\n').forEach(function (l) {
      var p = l.split(';').map(clean); if (!p[0]) return;
      var nm = val(p[1]), guessed = false;
      if (!nm && prev) { var m = miles(portByName(prev), portByName(p[0])); if (m !== null) { nm = Math.round(m); guessed = true; } }
      var speed = val(p[2]), sea = rows.length && nm > 0 && speed > 0 ? nm / (speed * 24) * (1 + val(p[3]) / 100) : 0, stay = val(p[4]);
      var eta = cur === null ? null : cur + sea * 86400000, etd = eta === null ? null : eta + stay * 86400000;
      rows.push({ port: p[0], miles: rows.length ? nm : 0, guessed: guessed && rows.length > 0, sea: sea, stay: stay, eta: eta === null ? '' : new Date(eta).toISOString().slice(0, 16), etd: etd === null ? '' : new Date(etd).toISOString().slice(0, 16),
        unknown: rows.length > 0 && !(nm > 0 && speed > 0) });
      if (etd !== null) cur = etd;
      total += sea + stay; prev = p[0];
    });
    return rows.length ? { rows: rows, days: total, miles: rows.reduce(function (a, r) { return a + r.miles; }, 0) } : null;
  }
  function voyagePlanHtml(x) {
    var r = voyagePlan(x); if (!r) return '';
    var h = '<div class="scm-block">' + esc(t('Schedule', 'Расписание')) + '</div><div class="scm-calc" data-qa="voyage-plan">';
    r.rows.forEach(function (w, i) {
      h += line(w.port, [i ? (w.unknown ? t('miles or speed missing', 'нет миль или скорости') : thousands(w.miles) + t(' nm', ' миль') + (w.guessed ? t(' (straight line)', ' (по прямой)') : '') + ', ' + w.sea.toFixed(1) + t(' d at sea', ' сут в море')) : t('departure', 'отход'),
        w.eta ? (i ? t('arrives ', 'приход ') + moment(w.eta) : '') : '', w.stay ? w.stay + t(' d in port', ' сут в порту') : '', w.etd && (w.stay || !i) ? t('sails ', 'отход ') + moment(w.etd) : ''].filter(Boolean).join(' · '));
    });
    return h + line(t('Whole voyage', 'Весь рейс'), thousands(r.miles) + t(' nm', ' миль') + ' · ' + r.days.toFixed(1) + t(' days', ' сут')) + '</div>';
  }
  function calcHtml(x) {
    var r = calcResult(x);
    if (!r) return '<div class="scm-note" data-qa="calc-empty">' + esc(t('Enter the freight and the legs to see the result.', 'Введите фрахт и переходы, чтобы увидеть результат.')) + '</div>';
    if (r.intermodal) {
      return '<div class="scm-block">' + esc(t('Result', 'Результат')) + '</div><div class="scm-calc" data-qa="calc-result">'
        + r.rows.map(function (w) { return line(w.name, t('cost ', 'расход ') + (money(w.costs) || '0') + ' · ' + t('income ', 'доход ') + (money(w.income) || '0')); }).join('')
        + line(t('Total costs', 'Всего расходов'), money(r.costs) || '0') + line(t('Total income', 'Всего доходов'), money(r.income) || '0') + line(t('Commission', 'Комиссия'), money(r.comm))
        + line(t('Net profit', 'Чистая прибыль'), money(r.result) || '0') + line(t('Profit per mt', 'Прибыль на тонну'), r.perMt ? r.perMt.toFixed(2) : '') + line(t('Profit per m3', 'Прибыль на м3'), r.perM3 ? r.perM3.toFixed(2) : '') + '</div>';
    }
    return '<div class="scm-block">' + esc(t('Result', 'Результат')) + '</div><div class="scm-calc" data-qa="calc-result">'
      + line(t('Days at sea / in port', 'Суток в море / в порту'), r.sea.toFixed(1) + ' / ' + r.port.toFixed(1) + ' = ' + r.total.toFixed(1))
      + line(t('Gross freight', 'Валовый фрахт'), money(r.gross)) + line(t('Commission', 'Комиссия'), money(r.comm)) + line(t('Net freight', 'Чистый фрахт'), money(r.net))
      + line(t('Fuel', 'Топливо'), money(r.fuel)) + line(t('Port and other costs', 'Портовые и прочие расходы'), money(r.ports))
      + line(t('Voyage result', 'Результат рейса'), money(r.result) || '0') + line(t('Per day (time-charter equivalent)', 'В сутки (тайм-чартерный эквивалент)'), money(r.tce) || '0')
      + (r.profit === null ? '' : line(t('After the daily cost of the ship', 'После суточной стоимости судна'), money(r.profit) || '0')) + '</div>';
  }
  function matchOrder(o, p) {
    var score = 0, why = [], fit = true, dwt = num(p.dwt), a = num(o.dwt_min), b = num(o.dwt_max);
    if (!dwt || (!a && !b)) { score += 10; why.push(t('size not compared', 'размер не сравнивался')); }
    else if ((a && dwt < a) || (b && dwt > b)) { fit = false; why.push(t('outside the deadweight range', 'вне диапазона дедвейта')); }
    else { score += 40; why.push(t('within the deadweight range', 'в диапазоне дедвейта')); }
    var lt = o.laycan_to || o.laycan_from, of = p.open_from || p.open_to;
    if (!lt || !of) { score += 10; why.push(t('dates not compared', 'даты не сравнивались')); }
    else if (of > lt) { fit = false; why.push(t('opens after the laycan', 'открывается после лейкана')); }
    else { score += 30; why.push(t('open in time for the laycan', 'открывается к лейкану')); }
    var h = hops(o.delivery_area, p.open_area);
    if (h < 0) { score += 10; why.push(t('area not set', 'район не указан')); }
    else if (h === 0) { score += 30; why.push(t('same area', 'тот же район')); }
    else if (h === 1) { score += 20; why.push(t('neighbouring area', 'соседний район')); }
    else why.push(t('far from the delivery area', 'далеко от района сдачи'));
    return { score: fit ? score : 0, fit: fit, why: why };
  }
  function orderFleetHtml(o) {
    var rows = ranked(allPositions().filter(function (p) { return (p.status || 'open') === 'open'; }), function (p) { return matchOrder(o, p); });
    var h = '<div class="scm-block">' + esc(t('Suitable fleet · ' + rows.filter(function (r) { return r.m.fit; }).length, 'Подходящий флот · ' + rows.filter(function (r) { return r.m.fit; }).length)) + '</div>';
    rows.forEach(function (r) {
      var p = r.x;
      h += '<div class="scm-pair" data-qa="order-pos-' + Number(p.id) + '"><div class="scm-pair-head"><span class="scm-pair-name">' + esc(clean(p.ship_name)) + '</span><span class="scm-step">' + esc(r.m.fit ? scoreWord(r.m) : t('does not fit', 'не подходит')) + '</span></div>'
        + '<div class="scm-pair-sub">' + esc([sizeTxt(p), clean(p.open_place) || areaName(p.open_area), span(p.open_from, p.open_to)].filter(Boolean).join(' · ')) + '</div>'
        + '<div class="scm-pair-sub">' + esc(r.m.why.join(' · ')) + '</div>'
        + (r.m.fit && validEmail(clean(o.contact_email)) ? '<div class="scm-actions">' + btn(t('Offer for hire', 'Предложить в тайм-чартер'), 'offerHire(' + Number(p.id) + ')', { small: true, qa: 'order-offer-' + Number(p.id) }) + '</div>' : '') + '</div>';
    });
    return h;
  }
  function hireMail(o, p, f) {
    var terms = offerLines(f);
    var ship = ['M/V ' + clean(p.ship_name), p.imo ? 'IMO ' + p.imo : '', clean(p.ship_type), sizeTxt(p, ', '), clean(p.gear), clean(p.built) ? 'built ' + clean(p.built) : ''].filter(Boolean).join(', ');
    return { to: clean(o.contact_email), subject: 'Ship for your time-charter order, delivery ' + (clean(o.delivery) || areaName(o.delivery_area)) + ' — M/V ' + clean(p.ship_name),
      body: ['Dear Sirs,', '', 'For your time-charter order (delivery ' + (clean(o.delivery) || areaName(o.delivery_area)) + (clean(o.redelivery) ? ', redelivery ' + clean(o.redelivery) : '')
        + (clean(o.period) ? ', period ' + clean(o.period) : '') + ') we can propose:', '', ship, 'Open: ' + [clean(p.open_place) || areaName(p.open_area), span(p.open_from, p.open_to)].filter(Boolean).join(', '), ''].concat(terms.length ? ['We offer as follows:'].concat(terms) : ['Please advise if of interest and your hire idea.']).join('\n') };
  }

  // ---- Bazar filters ----------------------------------------------------------
  function passCargo(c, f) {
    // case 820: a cargo with only an upper limit has no least quantity — «up to 6,000» is also a 3,000 mt cargo
    var need = num(c.qty_max) || num(c.qty_min), least = num(c.qty_min);
    if (f.area && c.load_area !== f.area) return false;
    if (num(f.min) && need < num(f.min)) return false;
    if (num(f.max) && least > num(f.max)) return false;
    if (f.from && (c.laycan_to || '9999') < f.from) return false;
    if (f.to && (c.laycan_from || c.laycan_to || '') > f.to) return false;
    if (f.darea && c.discharge_area !== f.darea) return false;
    if (clean(f.cname) && clean(c.cargo_name).toLowerCase().indexOf(clean(f.cname).toLowerCase()) < 0) return false;
    return true;
  }
  // Case 883 (Montline 18.12.2026): «2 cranes x 25 t, no grabs» was read as gearless (any «без» / denial), while «TBC»,
  // «unknown» and «no cranes» passed as geared. A denial counts only for the gear it names; grabs are another matter
  // (`fit: grab`). 'yes' — cranes are stated, 'no' — stated that there are none, '' — empty, unknown or contradictory: to confirm.
  var GEAR_NO = /gearless|ungeared|non[- ]?geared|(?:\bno|\bw\/o|\bwithout|\bnil)\s+(?:own\s+)?(?:cranes?|gears?|derricks?)\b|без\s+(?:своих\s+|собственных\s+)?(?:кран|стрел|грузов\S*\s+устр)\S*/g;
  function gearState(v) {
    var x = clean(v).toLowerCase(), rest = x.replace(GEAR_NO, ' '), no = rest !== x;
    var yes = /geared|cranes?|derricks?|кран|стрел|\d\s*[x×х]\s*\d/.test(rest);
    return no && yes ? '' : no ? 'no' : yes ? 'yes' : '';
  }
  // Case 1000 (Montline 25.12.2026): the card of a market ship read «General cargo, gearless» while its match said «Not
  // stated for this ship: gear — not compared». The match checks the Gear field alone; a word in the type of the ship is the
  // sender's free text, not a checked field. What that word is, when the field itself is empty — so that the screen can say it.
  function gearSaid(p) {
    if (!p || clean(p.gear)) return '';
    var m = clean(p.ship_type).match(/gearless|ungeared|non[- ]?geared|geared|без\s+кранов|с\s+кранами/i);
    return m ? m[0] : '';
  }
  // Case 682: a stowage factor or a hold capacity that stands only in the text of a record, as the sender wrote it.
  function sfSaid(c) {
    if (!c || num(c.sf)) return '';
    var m = [c.enquiry, c.note].map(function (v) { return String(v || ''); }).join('\n').match(/\bs\.?\s?f\.?\s*(?:abt\.?|about|approx\.?)?\s*:?\s*\d+(?:[.,]\d+)?(?:\s*(?:cbft|cuft|cft|m3|cbm)(?:\s*\/\s*(?:mt|t)\b)?)?(?:\s*wog)?/i);
    return m ? clean(m[0]) : '';
  }
  function capSaid(p) {
    if (!p || num(p.capacity) || num(p.capacity_bale)) return '';
    var m = [p.enquiry, p.note].map(function (v) { return String(v || ''); }).join('\n').match(/\b(?:grain|bale)\b[^\n\d]{0,24}\d[\d.,' ]*\s*(?:cbft|cuft|cft|cbm|m3)/i);
    return m ? clean(m[0]) : '';
  }
  function gearLine(p) {
    var said = gearSaid(p), v = clean(p.gear) || (said ? t('not filled in — the ship type says «' + said + '», which is not taken as confirmed', 'не заполнено — в типе судна написано «' + said + '», это не считается подтверждением') : '');
    return v ? '<div class="scm-line" data-qa="shared-gear"><span class="scm-line-k">' + esc(t('Gear', 'Грузовое устройство')) + '</span><span class="scm-line-v">' + esc(v) + '</span></div>' : '';
  }
  function passPos(p, f) {
    if (f.area && p.open_area !== f.area) return false;
    if (num(f.min) && num(p.dwt) < num(f.min)) return false;
    if (num(f.max) && num(p.dwt) > num(f.max)) return false;
    if (f.from && (p.open_to || p.open_from || '9999') < f.from) return false;
    if (f.to && (p.open_from || p.open_to || '') > f.to) return false;
    if (clean(f.type) && clean(p.ship_type).toLowerCase().indexOf(clean(f.type).toLowerCase()) < 0) return false;
    if (f.geared === 'yes' && gearState(p.gear) !== 'yes') return false;
    // v1.31 (case 684, Montline 10.12.2026): «gearless only», a draft limit and ship types to leave out. What a ship does
    // not state is not held against it by the draft limit — as with the age; «gearless» has to be stated.
    if (f.geared === 'no' && gearState(p.gear) !== 'no') return false;
    var deep = num(String(f.draft || '').replace(',', '.')), has = num(String(p.draft || '').replace(',', '.'));
    if (deep && has && has > deep) return false;
    var kind = clean(p.ship_type).toLowerCase();
    if (kind && clean(f.notype).toLowerCase().split(',').map(clean).filter(Boolean).some(function (w) { return kind.indexOf(w) >= 0; })) return false;
    if (num(f.age) && num(p.built) && Number(nowLocal().slice(0, 4)) - num(p.built) > num(f.age)) return false;
    if (clean(f.flag) && clean(p.flag).toLowerCase().indexOf(clean(f.flag).toLowerCase()) < 0) return false;
    return true;
  }
  function activeCount(f) { var n = 0; FLT_KEYS.forEach(function (k) { if (clean(f[k])) n++; }); return n; }
  function filterButton(board) {
    var n = activeCount(state.flt[board]);
    return '<button type="button" class="scm-tab' + (n || state.fpanel === board ? ' scm-on' : '') + '" data-qa="filter-' + board + '" onclick="SkipiChartering.toggleFilter(\'' + board + '\')">' + esc(t('Filter', 'Фильтр') + (n ? ' · ' + n : '')) + '</button>';
  }
  function filterPanel(board) {
    var h = '', saved = state.items.filters.filter(function (x) { return x.board === board; });
    if (saved.length) {
      h += '<div class="scm-saved" data-qa="filters-saved-' + board + '">';
      saved.forEach(function (x) { h += '<button type="button" class="scm-tab' + (state.flt[board].id === x.id ? ' scm-on' : '') + '" data-qa="filter-use-' + Number(x.id) + '" onclick="SkipiChartering.useFilter(' + Number(x.id) + ')">' + esc(clean(x.name)) + '</button>'; });
      h += '</div>';
    }
    if (state.fpanel !== board) return h;
    return h + '<div class="scm-fpanel" data-qa="filter-panel-' + board + '"><div class="scm-grid">'
      + field('fltform', 'area', board === 'cargo' ? t('Loading area', 'Район погрузки') : t('Open area', 'Район'), { options: areaOptions() })
      + (board === 'fleet' ? field('fltform', 'type', t('Ship type', 'Тип судна')) : field('fltform', 'darea', t('Discharging area', 'Район выгрузки'), { options: areaOptions() }))
      + field('fltform', 'min', board === 'cargo' ? t('Quantity from, mt', 'Количество от, т') : t('Deadweight from, mt', 'Дедвейт от, т'))
      + field('fltform', 'max', board === 'cargo' ? t('Quantity to, mt', 'Количество до, т') : t('Deadweight to, mt', 'Дедвейт до, т'))
      + field('fltform', 'from', board === 'cargo' ? t('Laycan not earlier than', 'Лейкан не раньше') : t('Open not earlier than', 'Открыто не раньше'), { type: 'date' })
      + field('fltform', 'to', board === 'cargo' ? t('Laycan not later than', 'Лейкан не позже') : t('Open not later than', 'Открыто не позже'), { type: 'date' })
      + (board === 'fleet' ? field('fltform', 'flag', t('Flag', 'Флаг')) + field('fltform', 'age', t('Not older than, years', 'Не старше, лет'))
        + field('fltform', 'geared', t('Own gear', 'Свои краны'), { options: [['', t('does not matter', 'не важно')], ['yes', t('geared only', 'только с кранами')], ['no', t('gearless only', 'только без кранов')]] })
        + field('fltform', 'draft', t('Draft up to, m', 'Осадка до, м')) + field('fltform', 'notype', t('Leave out ship types (through a comma)', 'Кроме типов судов (через запятую)'))
        : field('fltform', 'cname', t('Cargo name has', 'В названии груза есть')))
      + field('fltform', 'name', t('Name, to save the filter', 'Название, чтобы сохранить фильтр'), { wide: true })
      + '</div><div class="scm-actions">' + btn(t('Apply', 'Применить'), 'applyFilter()', { small: true, primary: true, qa: 'filter-apply' })
      + btn(t('Save and apply', 'Сохранить и применить'), 'saveFilter()', { small: true, qa: 'filter-save' }) + btn(t('Clear', 'Сбросить'), 'clearFilter()', { small: true, qa: 'filter-clear' })
      + (state.fltform && state.fltform.id ? btn(t('Delete this filter', 'Удалить этот фильтр'), 'dropFilter()', { small: true, qa: 'filter-drop' }) : '') + '</div></div>';
  }

  // ---- Bazar: areas, matching, board ---------------------------------------
  function areaName(code) { for (var i = 0; i < AREAS.length; i++) if (AREAS[i][0] === code) return ru() ? AREAS[i][2] : AREAS[i][1]; return ''; }
  function areaOptions() { return [['', t('— not set —', '— не указан —')]].concat(AREAS.map(function (a) { return [a[0], ru() ? a[2] : a[1]]; })); }
  function sourceName(x) { return { mine: t('Mine', 'Мои'), received: t('Received', 'Полученные'), market: t('Market', 'Рынок') }[x] || x; }
  function posStatusName(x) { return { open: t('Open', 'Открыто'), on_subs: t('On subjects', 'На сабжектах'), fixed: t('Fixed', 'Зафиксировано'), withdrawn: t('Withdrawn', 'Снято') }[x] || x; }
  function near(a, b) { return NEAR.indexOf(a + '-' + b) >= 0 || NEAR.indexOf(b + '-' + a) >= 0; }
  function hops(a, b) {
    if (!a || !b) return -1;
    if (a === b) return 0;
    if (near(a, b)) return 1;
    for (var i = 0; i < AREAS.length; i++) if (near(a, AREAS[i][0]) && near(AREAS[i][0], b)) return 2;
    return 3;
  }
  function addDays(iso, n) { var d = new Date(iso + 'T00:00:00Z'); d.setUTCDate(d.getUTCDate() + n); return d.toISOString().slice(0, 10); }
  // ---- 1.8.0, case 753 (owner 14.12.2026: «find a ship - find a cargo - reach the publisher»): what stands in the way of the match
  // Case 775: a circular often gives «5,250 dwcc» and the market keeps that figure as the deadweight. When the letter itself
  // calls this very figure DWCC, it is what the ship takes, not its deadweight.
  function dwccByLetter(p) {
    var dwt = num(p.dwt), text = String(p.note || '') + ' ' + String(p.tags || ''), re = /(\d{1,3}(?:[.,\s]\d{3})+|\d{3,6})\s*(?:mts?\s*|t\s*)?dwcc|dwcc\s*[:=~]?\s*(?:abt\.?\s*|about\s*)?(\d{1,3}(?:[.,\s]\d{3})+|\d{3,6})/gi, r;
    if (!dwt) return false;
    while ((r = re.exec(text))) if (Number(String(r[1] || r[2]).replace(/[.,\s]/g, '')) === dwt) return true;
    return false;
  }
  // Case 674: a ship never loads its whole deadweight — bunkers, water and stores take their part (about 96 % less 150 t).
  // 1.9.0, case 775: a position may carry its own DWCC — then that is what the ship takes
  function intakeOf(p) { if (num(p.dwcc)) return num(p.dwcc); var dwt = num(p.dwt); return !dwt ? 0 : dwccByLetter(p) ? dwt : Math.max(0, Math.round(dwt * 0.96 - 150)); }
  // 1.9.0, case 775: deadweight and DWCC side by side wherever the size of a ship is said
  // 1.18.0 (case 835): «intake in Danube abt 5500 mt» — what the ship takes only under the letter's own conditions (an area, a
  // draft, «about»). Its own line with the words as written; it never stands in for DWCC or the deadweight.
  function intakeLine(p) {
    var q = num(p.intake_qty), w = clean(p.intake_terms);
    return q || w ? line(t('Intake (conditional)', 'Загрузка с условием'), [q ? thousands(q) + ' mt' : '', w].filter(Boolean).join(' — ')) : '';
  }
  function sizeTxt(p, sep) { return [num(p.dwt) ? thousands(num(p.dwt)) + ' dwt' : '', num(p.dwcc) ? thousands(num(p.dwcc)) + ' dwcc' : ''].filter(Boolean).join(sep || ' · '); }
  // Case 675: the kind of ship and the kind of cargo, both ways. «Container fitted» on a dry ship stays dry.
  function shipKind(p) {
    var x = clean(p.ship_type).toLowerCase();
    if (!x) return '';
    if (/tank|chemical|product carrier|\blpg\b|\blng\b|gas carrier|bitumen|asphalt/.test(x)) return 'tanker';
    if (/ro-?ro|ro\/ro|\bpctc\b|car carrier|vehicle carrier|ropax/.test(x)) return 'roro';
    if (/semi-?sub/.test(x)) return 'semisub';
    return 'dry';
  }
  function cargoKind(c) {
    var x = clean(c.cargo_name).toLowerCase().replace(/oil\s*(cake|meal|seeds?)|oilseeds?|oilcake/g, '');
    if (!x) return '';
    if (/\b(oil|crude|diesel|gas ?oil|fuel ?oil|naphtha|chemicals?|lpg|lng|methanol|ethanol|molasses|bitumen|asphalt|caustic soda|acid|ammonia|condensate|jet fuel|petrol|gasoline|benzene|styrene|uan|liquid|liquids)\b/.test(x)) return 'liquid';
    if (/\b(vehicles?|cars|trucks|buses|tractors|excavators?|rolling|ro-?ro|project|heavy ?lift|yachts?|boats?|transformers?|machinery|modules?)\b/.test(x)) return 'project';
    return 'dry';
  }
  // Case 774: «Black Sea (port TBC)» or «WC Blacksea» names an area, not a port: it never counts as «open at the loading port».
  var AREA_ALIAS = { emed: ['eastmed'], wmed: ['westmed'], cmed: ['centralmed'], pg: ['arabiangulf', 'agulf'], nwe: ['continent', 'cont'], usg: ['usgulf'], blacksea: ['blsea'] };
  // Case 669 (Montline 10.12.2026): one port, many spellings — «Giurgiulesti / Giurgiuleshti / Giurgulesti», «Constanța / Constanza».
  // A text is brought to one spelling (no diacritics, the known variants of a port or an area to its one name) before it is
  // searched or compared. Case 656: a port without an area of its own gives one — the Danube ports are the Black Sea.
  var PORT_NAMES = [
    ['giurgiulesti', 'blacksea', ['giurgiuleshti', 'giurgulesti', 'giurgiulesty', 'giurguleshti']], ['constanta', 'blacksea', ['constanza', 'constantza', 'konstanza', 'konstanca']],
    ['kiliya', 'blacksea', ['kilya', 'kilia']], ['izmail', 'blacksea', ['ismail', 'izmayil']], ['reni', 'blacksea', []], ['tulcea', 'blacksea', ['tulcha']],
    ['sulina', 'blacksea', []], ['galati', 'blacksea', ['galatz']], ['braila', 'blacksea', []], ['ustdunaisk', 'blacksea', ['ust-dunaisk', 'ust dunaisk']],
    ['novorossiysk', 'blacksea', ['novorossisk', 'novo']], ['saintpetersburg', 'baltic', ['st petersburg', 'st. petersburg', 'st.petersburg', 'saint petersburg', 'sankt petersburg', 'spb']]];
  var AREA_SPELLINGS = [['east med', ['east mediterranean', 'eastern mediterranean', 'eastern med', 'e med', 'emed']], ['west med', ['west mediterranean', 'western mediterranean', 'western med', 'wmed']],
    ['marmara', ['sea of marmara', 'marmara sea']]];
  function oneSpelling(v) {
    var x = ' ' + String(v || '').toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[ş]/g, 's').replace(/[ţ]/g, 't').replace(/\s+/g, ' ') + ' ';
    function put(name, variants) { variants.forEach(function (w) { x = x.split(' ' + w + ' ').join(' ' + name + ' ').split(' ' + w + ',').join(' ' + name + ',').split(' ' + w + '/').join(' ' + name + '/').split('/' + w + ' ').join('/' + name + ' '); }); }
    AREA_SPELLINGS.forEach(function (a) { put(a[0], a[1]); });
    PORT_NAMES.forEach(function (p) { put(p[0], p[2]); });
    return x.trim();
  }
  function compact(v) { return oneSpelling(v).replace(/[^a-zа-яё]/g, ''); }
  function areaOfText(v) {
    var x = compact(v);
    if (!x) return '';
    for (var i = 0; i < AREAS.length; i++) {
      var names = [AREAS[i][0], compact(AREAS[i][1]), compact(AREAS[i][2])].concat(AREA_ALIAS[AREAS[i][0]] || []);
      for (var j = 0; j < names.length; j++) if (names[j].length >= 4 && x.indexOf(names[j]) >= 0) return AREAS[i][0];
    }
    for (var k = 0; k < PORT_NAMES.length; k++) if (x.indexOf(PORT_NAMES[k][0]) >= 0) return PORT_NAMES[k][1];
    return '';
  }
  function textHas(hay, q) { return !q || String(hay || '').toLowerCase().indexOf(q) >= 0 || oneSpelling(hay).indexOf(oneSpelling(q)) >= 0; }
  // The port of a place, or '' when the place is only an area, «TBC» or empty.
  function portOf(v) {
    var x = clean(v).toLowerCase().replace(/\(?\s*(?:port\s*|ports\s*)?(?:tbc|tba|tbn|to be confirmed|to be advised)\s*\)?/g, ' ');
    var area = areaOfText(x);
    if (area) {
      AREAS.forEach(function (a) { if (a[0] === area) [a[1], a[2]].concat(a[1].split(' / ')).forEach(function (n) { x = x.split(n.toLowerCase()).join(' '); }); });
      x = x.replace(/blacksea|east med|west med|eastmed|westmed|\b(wc|ec|nc|sc|west|east|north|south|coast|turkish|russian|romanian|bulgarian|georgian|ukrainian|ports?|range|area|any|safe|sea|sp|sb|aa|or|and|of|n|s|e|w|ne|nw|se|sw)\b|[(),.\/&+-]/g, ' ');
    }
    return clean(x.replace(/\s+/g, ' '));
  }
  // Case 1019 (Montline 28.12.2026): «S. Adriatic» left the letter «s» as its port, and a letter is a part of any name — every
  // cargo read «open at the loading port» with a ship one sea away («UK» stood in «Gulluk» the same way). Two places are one
  // port when the shorter name stands in the longer as whole words («Constanta» in «Constanta, Romania»), begins one of its
  // words by five letters or more («Novoross»), or the two are one name written apart («Portsaid»). Under three letters — never.
  // A word of geography or the trade's name of a range is not a port either: «SEA» (South East Asia) is not «Aegean Sea»,
  // and «ECI» on both sides is one coast, not one berth.
  var NOT_A_PORT = ('sea ocean gulf bay coast river strait channel canal port ports range area med cont continent ukc ara eci wci ecsa wcsa ncsa nopac usg usec uswc usac prc cis '
    + 'feast safr wafr eafr nafr bsea blsea pg ag spore japan china india turkey egypt italy spain greece russia ukraine romania bulgaria georgia brazil').split(' ');
  function portWords(v) { return oneSpelling(v).replace(/[^a-zа-яё ]/g, ' ').replace(/\s+/g, ' ').trim(); }
  function samePort(a, b) {
    a = portWords(a); b = portWords(b);
    var s = a.length <= b.length ? a : b, l = s === a ? b : a, n = s.replace(/ /g, '').length;
    if (n < 3 || s.split(' ').every(function (w) { return NOT_A_PORT.indexOf(w) >= 0; })) return false;
    if ((' ' + l + ' ').indexOf(' ' + s + ' ') >= 0 || s.replace(/ /g, '') === l.replace(/ /g, '')) return true;
    return n >= 5 && s.indexOf(' ') < 0 && l.split(' ').some(function (w) { return w.indexOf(s) === 0; });
  }
  // How well an open position suits a cargo: size, dates, distance — each part scored and explained.
  // Case 752 (Montline 14–15.12.2026): a second port of a side is shown on the board and counts in the match.
  // v1.19 (case 752, owner 20.12.2026): «or» — either port («Constanta or Varna»); «then» — both, in turn («Constanta, then Varna»);
  // a record that does not say keeps «A / B».
  function portsText(c, side) {
    var a = clean(c[side + '_port']), b = clean(c[side + '_port2']), mode = clean(c[side + '_port2_mode']);
    if (!b || b.toLowerCase() === a.toLowerCase()) return a;
    if (!a) return b;
    return mode === 'or' ? a + t(' or ', ' или ') + b : mode === 'then' ? a + t(', then ', ', затем ') + b : a + ' / ' + b;
  }
  // Case 673 (Montline 10.12 and 21.12.2026): «open in time» compared two dates and never the sea between them - a ship open
  // in Oman was «in time» for a cargo in Greece five days later. Where the home knows both ports (deps.portCoords, the base
  // of ports of Skipi), the passage counts. A straight line is shorter than any sea route, so two figures are kept apart:
  // what cannot be done even at PASS_FAST knots in a straight line is refused; what is not done at PASS_USUAL knots over a
  // route PASS_ROUND times the straight line is to confirm. The opening is taken as readiness - nothing is added to it.
  var PASS_FAST = 14, PASS_USUAL = 11, PASS_ROUND = 1.25;
  function pointOf(place, country) {
    var name = clean(place);
    if (!name || typeof deps.portCoords !== 'function') return null;
    var got = null;
    try { got = deps.portCoords(name, clean(country)); if (!got && portOf(name) && portOf(name) !== name.toLowerCase()) got = deps.portCoords(portOf(name), clean(country)); } catch (e) { got = null; }
    return got && got.length === 2 && isFinite(Number(got[0])) && isFinite(Number(got[1])) && (Number(got[0]) || Number(got[1])) ? { lat: Number(got[0]), lon: Number(got[1]) } : null;
  }
  // The distance the ship has to sail to load: to the first loading port, or to the nearer of the two when either will do.
  function passageMiles(c, p) {
    var from = pointOf(p.open_place, p.open_country); if (!from) return null;
    var either = clean(c.load_port2) && clean(c.load_port2_mode) !== 'then';
    var d = [miles(from, pointOf(c.load_port, c.load_country))].concat(either ? [miles(from, pointOf(c.load_port2, c.load_country))] : []).filter(function (n) { return n !== null; });
    return d.length ? Math.min.apply(null, d) : null;
  }
  function daysApart(a, b) { var n = Math.round((Date.parse(b + 'T00:00:00Z') - Date.parse(a + 'T00:00:00Z')) / 86400000); return isNaN(n) ? null : n; }
  // Case 835, check 10 (21.12.2026): a refusal by size names the figures - «9,300 mt against 9,800 mt, 500 mt short».
  function shortBy(has, least) {
    return t(': ' + thousands(has) + ' mt against ' + thousands(least) + ' mt, ' + thousands(least - has) + ' mt short', ': ' + thousands(has) + ' т против ' + thousands(least) + ' т, не хватает ' + thousands(least - has) + ' т');
  }
  function match(c, p) {
    // 1.8.0: «check» holds what could not be compared — such a ship (or cargo) is not counted as checked and gets no points for it
    // gap(side, key): «c» — the cargo lacks it, «p» — the position lacks it (case 753: the gap of the open record is said once, above
    // the list, and a candidate missing the same thing is not «to confirm» for it — that comparison could not be made anyway)
    var score = 0, why = [], fit = true, check = [], gapC = [], gapP = [];
    function gap(side, key) { var w = gapWord(side, key); if (check.indexOf(w) < 0) check.push(w); (side === 'c' ? gapC : gapP).push(key); }
    var need = c.unit === 'm3' ? 0 : (num(c.qty_max) || num(c.qty_min)), least = c.unit === 'm3' ? 0 : num(c.qty_min), upTo = !least && !!need, dwcc = num(p.dwcc), dwt = num(p.dwt) || dwcc, takes = intakeOf(p);   // case 820: only an upper limit — no least quantity
    if (!need || !dwt) { if (c.unit !== 'm3') { why.push(t('size not compared', 'размер не сравнивался')); if (!need) gap('c', 'size'); if (!dwt) gap('p', 'size'); } }
    else if (dwt < least) { fit = false; why.push(t('deadweight too small', 'мало дедвейта') + shortBy(dwt, least)); }
    else if (dwcc && dwcc < least) { fit = false; why.push(t('DWCC too small', 'мала чистая грузоподъёмность (DWCC)') + shortBy(dwcc, least)); }
    else if (!dwcc && num(p.intake_qty) && num(p.intake_qty) < least) {   // case 835: the condition may not apply to this cargo — check, do not refuse
      why.push(t('conditional intake about ' + thousands(num(p.intake_qty)) + ' mt — check it covers the minimum', 'загрузка с условием около ' + thousands(num(p.intake_qty)) + ' т — проверьте, возьмёт ли минимум'));
      gap('p', 'intake');
    }
    else if (takes < least) { why.push(t('may not take the minimum: deadweight or DWCC?', 'может не взять минимум: дедвейт или DWCC?')); gap('p', 'dwcc'); }
    else if (takes < need) { score += 20; why.push(upTo ? t('within the upper limit of the cargo', 'в пределах верхней границы партии') : t('takes the minimum quantity', 'берёт минимум партии')); }
    else if (need / dwt >= 0.6) { score += 30; why.push(t('right size', 'по размеру подходит')); }
    else if (need / dwt >= 0.3) { score += 15; why.push(t('larger than needed', 'крупнее нужного')); }
    else { fit = false; why.push(t('much larger than needed', 'намного крупнее нужного')); } // case 677: no panamax for 3,000 mt
    var sk = shipKind(p), ck = cargoKind(c);
    if (sk === 'tanker' && ck && ck !== 'liquid') { fit = false; why.push(t('a tanker does not take dry cargo', 'танкер не берёт сухой груз')); }
    else if (ck === 'liquid' && sk && sk !== 'tanker') { fit = false; why.push(t('liquid cargo needs a tanker', 'наливному грузу нужен танкер')); }
    else if ((sk === 'roro' || sk === 'semisub') && ck === 'dry') { fit = false; why.push(sk === 'roro' ? t('a ro-ro does not take this cargo', 'ро-ро не берёт этот груз') : t('a semi-submersible does not take this cargo', 'полупогружное судно не берёт этот груз')); }
    else if (ck && !sk) gap('p', 'type');
    if (clean(c.req_type) && clean(p.ship_type) && clean(p.ship_type).toLowerCase().indexOf(clean(c.req_type).toLowerCase()) < 0) { fit = false; why.push(t('another ship type is required', 'требуется другой тип судна')); }
    if (dwt && num(c.req_dwt_min) && dwt < num(c.req_dwt_min)) { fit = false; why.push(t('below the required deadweight', 'дедвейт ниже требуемого')); }
    if (dwt && num(c.req_dwt_max) && dwt > num(c.req_dwt_max)) { fit = false; why.push(t('above the required deadweight', 'дедвейт выше требуемого')); }
    if (num(c.req_max_age) && num(p.built) && Number((c.laycan_from || nowLocal()).slice(0, 4)) - num(p.built) > num(c.req_max_age)) { fit = false; why.push(t('older than required', 'старше требуемого')); }
    if (c.req_geared === 'yes') {
      if (gearState(p.gear) === 'no') { fit = false; why.push(t('own gear is required', 'нужны свои краны')); }
      else if (!gearState(p.gear)) gap('p', 'gear');
    }
    // Case 749 (Montline): «gearless only» — a ship with cranes contradicts it; a ship whose gear is not stated is asked, not guessed.
    if (c.req_geared === 'no') {
      if (!gearState(p.gear)) gap('p', 'gear');
      else if (gearState(p.gear) === 'yes') { fit = false; why.push(t('a gearless ship is required', 'нужно судно без кранов')); }
    }
    // Case 682 (Montline 10–25.12.2026): a cargo that fits by weight may not fit by volume. The stowage factor of the cargo
    // times its least quantity is the space it needs; the grain capacity of the ship (the bale one for a cargo that is not
    // poured) is the space there is. A shortage on stated figures excludes the pair and is named; a stowage factor without
    // guarantee, a capacity that is not stated, a figure that stands only in the text — the volume is to confirm, and what
    // the weight showed is said to be by weight.
    var CBFT = 35.3147, inCbft = p.capacity_unit === 'cbft', capOwn = num(p.capacity), baleOwn = num(p.capacity_bale);
    var cap = inCbft ? capOwn / CBFT : capOwn, bale = inCbft ? baleOwn / CBFT : baleOwn, vol = c.unit === 'm3' ? (num(c.qty_min) || num(c.qty_max)) : 0;
    if (cap && vol && cap < vol * 0.95) { fit = false; why.push(t('capacity too small', 'мало вместимости')); }
    var sf = num(c.sf), mass = c.unit === 'm3' ? 0 : (num(c.qty_min) || num(c.qty_max)), volAsk = false;
    if (sf && mass) {
      var both = c.sf_unit === 'cbft' && inCbft, u = both ? 'cbft' : 'm3', uRu = both ? 'куб. футов' : 'м3';
      var needV = Math.round(mass * (both || c.sf_unit !== 'cbft' ? sf : sf / CBFT)), grainV = Math.round(both ? capOwn : cap), baleV = Math.round(both ? baleOwn : bale), most = Math.max(grainV, baleV);
      if (!most) { gap('p', 'volume'); volAsk = true; }
      else if (most < needV) {
        if (c.sf_wog === 'yes') {
          why.push(t('volume to confirm: about ' + thousands(needV) + ' ' + u + ' needed, ' + thousands(most) + ' ' + u + ' stated — the stowage factor is without guarantee',
            'объём уточнить: нужно около ' + thousands(needV) + ' ' + uRu + ', указано ' + thousands(most) + ' ' + uRu + ' — удельный погрузочный объём без гарантии'));
          gap('c', 'volume'); volAsk = true;
        } else {
          fit = false;
          why.push(t('short of ' + thousands(needV - most) + ' ' + u + ' of capacity: ' + thousands(needV) + ' ' + u + ' needed, ' + thousands(most) + ' ' + u + ' stated',
            'не хватает ' + thousands(needV - most) + ' ' + uRu + ' вместимости: нужно ' + thousands(needV) + ' ' + uRu + ', указано ' + thousands(most) + ' ' + uRu));
        }
      } else if (grainV && baleV && baleV < needV) {
        why.push(t('fits the grain capacity only (bale ' + thousands(baleV) + ' ' + u + ', ' + thousands(needV) + ' ' + u + ' needed) — check how the cargo is stowed',
          'проходит только по зерновой вместимости (киповая ' + thousands(baleV) + ' ' + uRu + ', нужно ' + thousands(needV) + ' ' + uRu + ') — проверьте, как грузится груз'));
        gap('p', 'volume'); volAsk = true;
      }
    } else if (mass && !sf && sfSaid(c)) { gap('c', 'volume'); volAsk = true; }
    if (volAsk) why = why.map(function (w) {
      return w === t('takes the minimum quantity', 'берёт минимум партии') ? t('takes the minimum quantity by weight', 'берёт минимум партии по массе')
        : w === t('right size', 'по размеру подходит') ? t('right size by weight', 'по массе подходит') : w;
    });
    if (cap && num(c.req_capacity_min) && cap < num(c.req_capacity_min)) { fit = false; why.push(t('below the required capacity', 'вместимость ниже требуемой')); }
    if (num(c.req_loa_max) && num(p.loa) > num(c.req_loa_max)) { fit = false; why.push(t('longer than allowed', 'длиннее допустимого')); }
    if (num(c.req_beam_max) && num(p.beam) > num(c.req_beam_max)) { fit = false; why.push(t('wider than allowed', 'шире допустимого')); }
    if (num(c.req_draft_max) && num(p.draft) > num(c.req_draft_max)) { fit = false; why.push(t('draft deeper than allowed', 'осадка больше допустимой')); }
    var portDraft = [num(c.load_draft), num(c.discharge_draft)].filter(Boolean).sort(function (a, b) { return a - b; })[0];
    if (portDraft && num(p.draft) > portDraft) { fit = false; why.push(t('draft deeper than the port allows', 'осадка больше, чем допускает порт')); }
    if (num(c.req_crane) && num(p.crane) && num(p.crane) < num(c.req_crane)) { fit = false; why.push(t('own gear too light', 'краны слабее требуемых')); }
    if (c.req_ice === 'yes' && !clean(p.ice_class)) { fit = false; why.push(t('ice class is required', 'нужен ледовый класс')); }
    var needFit = String(c.req_fit || '').split(',').filter(Boolean), haveFit = String(p.fit || '').split(',').filter(Boolean);
    var lack = needFit.filter(function (x) { return haveFit.indexOf(x) < 0; });
    if (lack.length && haveFit.length) { fit = false; why.push(t('lacks: ', 'нет: ') + fitNames(lack.join(','))); }
    else if (lack.length) {
      // Case 676 (Montline 19.12.2026): «not stated» is not «no». A word of the circular («SID-box like») is a hint to check,
      // never an admission by itself.
      var said = lack.filter(function (k) { return FIT_HINT[k] && FIT_HINT[k].test([p.enquiry, p.note, p.ship_type].join(' ')); });
      why.push(t('not confirmed: ', 'не подтверждено: ') + fitNames(lack.join(',')) + (said.length ? t(' (the text of the circular mentions it — check)', ' (в тексте рассылки это упомянуто — проверьте)') : ''));
      gap('p', 'fit:' + lack.join(','));
    }
    if (posStale(p)) { fit = false; why.push(t('open dates have passed', 'даты открытия прошли')); }
    var lf = c.laycan_from || c.laycan_to, lt = c.laycan_to || c.laycan_from, of = p.open_from || p.open_to, ot = p.open_to || p.open_from;
    // Case 656: a «spot» cargo has no dates (case 454) — it is compared with the next 10 days; a later ship ranks lower, not out.
    var spot = spotCargo(c), today = nowLocal().slice(0, 10);
    // v1.32 (case 1023): two loading windows; once the first has passed, the second alone is the laycan
    var wins = laycanWindows(c); if (wins && wins[0][1] < today) { lf = wins[1][0]; wins = null; }
    var nm = passageMiles(c, p);   // case 673: null - the home does not know one of the two ports
    if (datesOdd(p)) { why.push(t('open dates contradict each other — to confirm', 'даты открытия противоречат друг другу — уточнить')); gap('p', 'dates'); }
    else if (spot && of) {
      if (of <= addDays(today, 10)) { score += 30; why.push(t('opens within 10 days — taken as in time for a spot cargo; the date is to be agreed', 'открывается в ближайшие 10 дней — принято как «успевает» к спотовому грузу; дату согласовать')); }
      else { score += 5; why.push(t('opens later than 10 days from today — late for a spot cargo', 'открывается позже чем через 10 дней — поздно для спотового груза')); }
    } else if (!lf || !of) { why.push(t('dates not compared', 'даты не сравнивались')); if (!lf && !spot) gap('c', 'dates'); if (!of) gap('p', 'dates'); }
    else if (c.laycan_to && of > lt) { fit = false; why.push(t('opens after the laycan', 'открывается после лейкана')); }
    else if (c.laycan_to && nm !== null && daysApart(of, lt) !== null && nm / (PASS_FAST * 24) > daysApart(of, lt) + 1) {
      fit = false;
      why.push(t('cannot reach the loading port by the end of the laycan: about ' + thousands(Math.round(nm)) + ' nm, at least ' + Math.ceil(nm / (PASS_FAST * 24)) + ' days of passage',
        'не успевает в порт погрузки к концу лейкана: около ' + thousands(Math.round(nm)) + ' миль, переход не меньше ' + Math.ceil(nm / (PASS_FAST * 24)) + ' суток'));
    }
    else if (c.laycan_to && nm !== null && daysApart(of, lt) !== null && nm * PASS_ROUND / (PASS_USUAL * 24) > daysApart(of, lt) + 1) {
      score += 10; gap('p', 'passage');
      why.push(t('opens before the laycan ends, but a passage of about ' + thousands(Math.round(nm)) + ' nm in a straight line takes about ' + Math.ceil(nm * PASS_ROUND / (PASS_USUAL * 24)) + ' days at ' + PASS_USUAL + ' knots — arrival to confirm',
        'открывается до конца лейкана, но переход около ' + thousands(Math.round(nm)) + ' миль по прямой — это около ' + Math.ceil(nm * PASS_ROUND / (PASS_USUAL * 24)) + ' суток на ' + PASS_USUAL + ' узлах — приход уточнить'));
    }
    // v1.32 (case 1023): two loading windows. The days between them are not days of loading: a ship that is not in time for
    // the first window is not «in time for the laycan» — which window applies is to confirm, for this pair (PAIR_GAP).
    else if (wins && (of > wins[0][1] || (nm !== null && daysApart(of, wins[0][1]) !== null && nm * PASS_ROUND / (PASS_USUAL * 24) > daysApart(of, wins[0][1]) + 1))) {
      score += 10; gap('c', 'window'); gap('p', 'window');
      var w1 = span(wins[0][0], wins[0][1]), w2 = span(wins[1][0], wins[1][1]);
      why.push(of > wins[0][1]
        ? t('opens after the first loading window (' + w1 + '); the second is ' + w2 + ' — which window applies is to confirm', 'открывается после первого окна погрузки (' + w1 + '); второе — ' + w2 + ' — какое окно действует, уточнить')
        : t('may not reach the loading port within the first loading window (' + w1 + '); the second is ' + w2 + ' — which window applies is to confirm', 'может не успеть в порт погрузки к первому окну (' + w1 + '); второе — ' + w2 + ' — какое окно действует, уточнить'));
    }
    else if (ot < addDays(lf, -21)) { score += 10; why.push(t('open long before the laycan', 'открыто задолго до лейкана') + betweenText(p, lf)); }
    else { score += 30; why.push(t('open in time for the laycan', 'открывается к лейкану') + betweenText(p, lf)); }
    // case 774: a port counts only when both sides name a port; an area alone is «same area, port to be confirmed»
    var lp = portOf(c.load_port), op = portOf(p.open_place), h = hops(c.load_area || areaOfText(c.load_port), p.open_area || areaOfText(p.open_place));
    var either = clean(c.load_port2) && clean(c.load_port2_mode) !== 'then';   // v1.19: «then» — the ship comes to the first port
    var lp2 = either ? portOf(c.load_port2) : '', h2 = either ? hops(areaOfText(c.load_port2), p.open_area || areaOfText(p.open_place)) : -1;
    if (h2 >= 0 && (h < 0 || h2 < h)) h = h2;   // case 752: the nearer of the two loading ports, when either will do
    if (samePort(lp, op) || (lp2 && samePort(lp2, op))) { score += 40; why.push(t('open at the loading port', 'открыто в порту погрузки')); }
    else if (h < 0 && nm !== null) {   // case 673: the record carries no area, but both ports are known - the distance says where the ship is
      var n = thousands(Math.round(nm));
      if (nm <= 300) { score += 30; why.push(t('about ' + n + ' nm from the loading port', 'около ' + n + ' миль до порта погрузки')); }
      else if (nm <= 800) { score += 25; why.push(t('about ' + n + ' nm from the loading port', 'около ' + n + ' миль до порта погрузки')); }
      else if (nm <= 1500) { score += 10; why.push(t('about ' + n + ' nm from the loading port', 'около ' + n + ' миль до порта погрузки')); }
      else why.push(t('far from the loading port: about ' + n + ' nm', 'далеко от порта погрузки: около ' + n + ' миль'));
    }
    else if (h < 0) { why.push(t('area not set', 'район не указан')); if (!(c.load_area || areaOfText(c.load_port))) gap('c', 'place'); if (!(p.open_area || areaOfText(p.open_place))) gap('p', 'place'); }
    else if (h === 0) { score += 30; why.push(lp && op ? t('same area', 'тот же район') : t('same area, port to be confirmed', 'тот же район, порт уточняется')); }
    else if (h === 1) { score += 25; why.push(t('neighbouring area', 'соседний район')); }
    else if (h === 2) { score += 10; why.push(t('two areas away', 'через район')); }
    else why.push(t('far from the loading area', 'далеко от района погрузки'));
    return { score: fit ? score : 0, fit: fit, why: why, check: fit ? check : [], gapC: fit ? gapC : [], gapP: fit ? gapP : [] };
  }
  // Case 657: one ship, one row — the same IMO (without one: the same name and deadweight) is the newest of its records,
  // with how many times it came; the dates of the newest are the ship's dates.
  function shipKey(p) {
    var imo = String(p.imo || '').replace(/\D/g, ''), name = compact(clean(p.ship_name).replace(/^(m\s*\/\s*v|m\.\s*v\.?|mv)\s+/i, '')
      // case 668 (Montline 19.12.2026): «MV LADY JAMILA (EX SUPER CAROLINE)» and «LADY JAMILA» are one ship — a former name is not part of the name
      .replace(/\s*[(\[]?\s*\bex[\s.:-]+\S[^)\]]*[)\]]?\s*$/i, ''));
    // a number in the name tells ships apart («STAR 1» / «STAR 2» with one deadweight are two ships): the letters alone do not merge them
    var numerals = clean(p.ship_name).replace(/[(\[]?\s*\bex[\s.:-]+.*$/i, '').replace(/\D+/g, ' ').trim();
    // case 1011: «TBN» is not the name of a ship — two nameless ships are two ships, each a row of its own
    if (imo.length !== 7 && NAMELESS.test(clean(p.ship_name))) return '';
    return imo.length === 7 ? 'imo' + imo : name ? 'n' + name + '|' + numerals + '|' + num(p.dwt) : '';
  }
  var NAMELESS = /^(?:m\s*\/?\s*v\.?\s+)?(?:tbn|tba|tbc|tbd|to be (?:nominated|named|advised|confirmed)|no name|unnamed|n\s*\/\s*a)\.?$/i;
  function oneRowPerShip(list) {
    var by = {}, out = [];
    list.forEach(function (p) {
      // case 872: `repeats` — how many times the market itself received this ship from this publisher at this port
      var k = shipKey(p), at = String(p.listed_at || p.created_at || ''), times = Math.max(1, Math.floor(num(p.repeats)) || 1);
      // case 994: «came N times» is the history of the market — the account's own saved position of the ship is not one of its arrivals
      if (k && !p.shared && list.some(function (o) { return o.shared && shipKey(o) === k; })) times = 0;
      if (!k) { out.push({ x: p, n: times }); return; }
      if (!by[k]) { by[k] = { x: p, n: times, at: at }; out.push(by[k]); return; }
      by[k].n += times;
      if (at > by[k].at) { by[k].x = p; by[k].at = at; }
    });
    return out;
  }
  // Case 677: by default only what passed the checks; «To confirm» (with what is missing) and «Excluded» (with the reason) apart.
  // Case 1020 (Montline, 28.12.2026): a figure the letter gave in cubic feet was shown as cubic metres in the row of Fleet and in
  // the circular - 35 times the ship. Every place that prints a capacity takes its measure from the record.
  function capacityOne(p) { var g = num(p.capacity); return g ? thousands(g) + (p.capacity_unit === 'cbft' ? ' cbft' : ' m3') : ''; }
  function capacityText(p) {
    var u = p.capacity_unit === 'cbft' ? ' cbft' : ' m3', g = num(p.capacity), b = num(p.capacity_bale);
    if (!b) return g ? thousands(g) + u : '';   // one figure reads as before
    return [g ? t('grain ', 'зерновая ') + thousands(g) + u : '', t('bale ', 'киповая ') + thousands(b) + u].filter(Boolean).join(' / ');
  }
  function sfText(c) {
    return num(c.sf) ? clean(c.sf) + (c.sf_unit === 'cbft' ? ' cbft/mt' : ' m3/mt') + (c.sf_wog === 'yes' ? t(', without guarantee', ', без гарантии') : '') : '';
  }
  function gapWord(side, key) {
    if (key.indexOf('fit:') === 0) return fitNames(key.slice(4));
    return ({ size: side === 'c' ? t('quantity', 'количество') : t('size', 'размер'), dwcc: 'DWCC', intake: t('intake conditions', 'условия загрузки'), type: t('ship type', 'тип судна'),
      gear: t('gear', 'краны'), volume: t('volume', 'объём'), dates: side === 'c' ? t('laycan', 'лейкан') : t('dates', 'даты'), passage: t('time of passage', 'время перехода'), window: t('loading window', 'окно погрузки'), place: side === 'c' ? t('loading area', 'район погрузки') : t('where the ship opens', 'где открывается судно') })[key] || key;
  }
  function askOf(m) { return m.ask || m.check || []; }
  // v1.32 (case 1023): «window» is a doubt of the pair (this ship against these two windows), not something either record
  // lacks — it stands on both sides of the match and is never taken for the opened record's own gap.
  function ownGaps(keys) { return (keys || []).filter(function (k) { return k !== 'window'; }); }
  // v1.31 (case 938, Montline 21.12.2026): a pair «to confirm» said what was missing and offered nothing to do about it.
  // Its first action is a letter to the publisher of the candidate asking for exactly that. Letters are written in English.
  function askKeysOf(kind, base, x) {
    var m = kind === 'pos' ? match(base, x) : match(x, base), own = ownGaps(kind === 'pos' ? m.gapC : m.gapP);
    return m.fit ? ((kind === 'pos' ? m.gapP : m.gapC) || []).filter(function (g) { return own.indexOf(g) < 0; }) : [];
  }
  function askLine(side, key) {
    if (key.indexOf('fit:') === 0) { var have = key.slice(4).split(',').map(clean); return FIT.filter(function (f) { return have.indexOf(f[0]) >= 0; }).map(function (f) { return f[1]; }).join(', '); }
    return ({ size: side === 'c' ? 'the quantity' : 'the deadweight', dwcc: 'the DWCC', intake: 'the intake for this cargo', type: side === 'c' ? 'the type of ship required' : 'the type of the ship',
      gear: side === 'c' ? 'whether a geared ship is required' : 'whether the ship is geared (cranes, SWL)', volume: side === 'c' ? 'the stowage factor' : 'the grain / bale capacity',
      dates: side === 'c' ? 'the laycan' : 'the open dates', passage: 'the ETA at the loading port', window: side === 'c' ? 'which of the two loading windows applies' : 'the ETA at the loading port for the later loading window', place: side === 'c' ? 'the loading port' : 'where the ship opens' })[key] || key;
  }
  function askCargoWords(c) { return [[clean(c.cargo_name), qty(c)].filter(Boolean).join(' '), [portsText(c, 'load'), portsText(c, 'discharge')].filter(Boolean).join(' → ')].filter(Boolean).join(', '); }
  function askShipWords(p) { return [clean(p.ship_name) ? 'M/V ' + clean(p.ship_name) : clean(p.ship_type) || 'a ship', clean(p.dwt) ? thousands(p.dwt) + ' dwt' : '', clean(p.open_place) ? 'open ' + clean(p.open_place) : ''].filter(Boolean).join(', '); }
  function askBody(kind, base, x, keys) {
    var ref = clean(x.ref) ? ' (' + clean(x.ref) + ')' : '', side = kind === 'pos' ? 'p' : 'c';
    return ['Dear Sirs,', '', kind === 'pos'
      ? 'For your ship ' + askShipWords(x) + ref + ' we have a cargo: ' + askCargoWords(base) + '.'
      : 'For your cargo ' + askCargoWords(x) + ref + ' we have ' + askShipWords(base) + '.',
      kind === 'pos' ? 'To check her against it, please confirm:' : 'To check her against it, please confirm:']
      .concat(keys.map(function (k) { return '- ' + askLine(side, k); })).concat(['']).join('\n');
  }
  function askBtn(kind, x, m) {
    if (!m || !m.fit || !askOf(m).length || !validEmail(clean(x.contact_email)) || (x.source || 'mine') === 'mine') return '';
    var base = kind === 'pos' ? state.cargo : state.pos;
    if (!base || !askKeysOf(kind, base, x).length) return '';
    return '<button type="button" class="scm-link" data-qa="board-ask-' + esc(x.id) + '"' + (state.busy ? ' disabled' : '') + ' onclick="event.stopPropagation();SkipiChartering.askMissing(\'' + kind + '\',' + idArg(x) + ')">' + esc(t('Ask what is missing', 'Уточнить у публикатора')) + '</button>';
  }
  // v1.13 (case 830, owner 17.12.2026): a record kept only in the account is a trial — the list under it is an estimate
  // on what the market circulated, and the screen says so; a record standing on Bazar gets no such line.
  function indicativeNote(x) {
    if (!x || x.shared || pubState(x) === 'live') return '';
    return '<div class="scm-note scm-indic" data-qa="indicative-note">' + esc(t('Preliminary estimate on the market circulars of the last 96 hours. It is not a firm offer and does not confirm that a ship or a cargo is still available. Nothing is sent or published until you do it yourself.',
      'Предварительная оценка по рассылкам рынка за последние 96 часов. Это не твёрдое предложение и не подтверждение, что судно или груз ещё свободны. Ничего не отправляется и не публикуется, пока вы не сделаете это сами.')) + '</div>';
  }
  // Case 902 (Montline 19.12.2026): the words left in the search of the other side narrowed the matched list in silence —
  // «No cargo passed the checks» while four cargoes at 90 / 100 were a cleared field away. The note says how much of the
  // match is shown and lifts the narrowing for this record on one press; the words themselves stay in the field.
  function suitWide(side) { var w = state.suitWide, x = side === 'cargo' ? state.pos : state.cargo; return !!(w && x && w.side === side && w.id === x.id); }
  // Case 938 (Montline 21.12.2026): «1 of 116 suitable cargoes» stood above «No cargo passed the checks» — the 116 were candidates
  // that were not excluded, most of them to confirm. A match is counted in its three groups wherever it is shown: passed the
  // checks, to confirm, excluded; candidates are not called suitable in bulk.
  function suitAsk(rows, kind, every) {   // marks on each row what the candidate is to confirm; returns what the opened record itself lacks
    var own = [], mine = kind === 'fleet' ? 'c' : 'p', theirs = kind === 'fleet' ? 'p' : 'c';
    // 1.18.1 (case 835): a conditional intake is stated — it is to check on the candidate, never «not stated» for the opened ship
    (every || rows).forEach(function (r) { (r.m['gap' + mine.toUpperCase()] || []).forEach(function (k) { if (k !== 'intake' && k !== 'window' && own.indexOf(k) < 0) own.push(k); }); });
    rows.forEach(function (r) { r.m.ask = (r.m['gap' + theirs.toUpperCase()] || []).filter(function (k) { return own.indexOf(k) < 0; }).map(function (k) { return gapWord(theirs, k); }); });
    return own.map(function (k) { return gapWord(mine, k); });
  }
  function suitGroups(rows) {
    return { ok: rows.filter(function (r) { return r.m.fit && !askOf(r.m).length; }), ask: rows.filter(function (r) { return r.m.fit && askOf(r.m).length; }), out: rows.filter(function (r) { return !r.m.fit; }) };
  }
  // Case 668 (Montline 24.12.2026, owner «1»): a list checked without what the opened record itself lacks did not pass
  // that check — the heading says «the other checks» and names what was not compared; the groups stay as they are (case 753).
  function suitCountsText(rows, inLine, own) {
    var g = suitGroups(rows), part = own && own.length;
    var ok = part ? (inLine ? t('passed the other checks: ', 'прошли остальные проверки: ') : t('Passed the other checks: ', 'Прошли остальные проверки: ')) + g.ok.length
        + ' (' + own.join(', ') + t(' not compared', (own.length > 1 ? ' не сравнивались' : ' не сравнивалось')) + ')'
      : (inLine ? t('passed the checks: ', 'прошли проверку: ') : t('Passed the checks: ', 'Прошли проверку: ')) + g.ok.length;
    return ok + ' · ' + (inLine ? t('to confirm: ', 'уточнить: ') : t('To confirm: ', 'Уточнить: ')) + g.ask.length + ' · ' + (inLine ? t('excluded: ', 'исключены: ') : t('Excluded: ', 'Исключены: ')) + g.out.length;
  }
  // The line above a match: what stands in the list now, by group. `every` — the whole match, when `rows` is narrowed.
  function suitCountsHtml(side, rows, every) {
    var own = suitAsk(every || rows, side, every || rows);
    return '<div class="scm-note scm-suit-counts" data-qa="suit-counts-' + side + '">' + esc(suitCountsText(rows, false, own)) + '</div>';
  }
  function scopeNote(side, narrow, all) {
    var q = clean(side === 'fleet' ? state.fq : state.q), n = activeCount(state.flt[side]), wide = suitWide(side);
    if ((!q && !n) || (!wide && narrow.length >= all.length)) return '';
    var own = suitAsk(all, side, all);
    var by = [q ? t('the search «' + q + '»', 'поиск «' + q + '»') : '', n ? t('the filter (' + n + ')', 'фильтр (' + n + ')') : ''].filter(Boolean).join(t(' and ', ' и '));
    return '<div class="scm-note" data-qa="suit-scope-' + side + '">' + esc(wide ? t('The whole match is shown; ' + by + ' is set aside for this record.', 'Показан весь подбор; ' + by + ' для этой записи не применяется.')
      : t('Narrowed by ' + by + '. In the whole match — ' + suitCountsText(all, true, own) + '.', 'Сужено: ' + by + '. Во всём подборе — ' + suitCountsText(all, true, own) + '.'))
      + ' <button type="button" class="scm-btn scm-small" data-qa="suit-' + (wide ? 'narrow' : 'all') + '-' + side + '" onclick="SkipiChartering.suitAll(\'' + side + '\')">'
      + esc(wide ? t('Narrow by it again', 'Сузить снова') : t('Show the whole match', 'Показать весь подбор')) + '</button></div>';
  }
  // `every` — the whole match when `rows` is narrowed: what the opened record itself lacks is a fact of the record, not of
  // the narrowed selection (case 905).
  function suitHtml(rows, rowFn, kind, every) {
    var own = suitAsk(rows, kind, every), g = suitGroups(rows), ok = g.ok, ask = g.ask, out = g.out;
    // case 332 (Montline 24.12.2026): a laycan given in words only is stated, though not as dates — the note names the words
    var c0 = kind === 'fleet' ? state.cargo : null, lw = c0 && !(c0.laycan_from || c0.laycan_to) ? clean(c0.laycan_note) : '';
    if (lw) own = own.map(function (w) { return w === gapWord('c', 'dates') ? t('laycan dates (as written: «' + lw + '» — to compare by hand)', 'даты лейкана (как в источнике: «' + lw + '» — сверить вручную)') : w; });
    // case 1000: the type of the opened ship names its gear in words while the Gear field is empty — the note says which it is
    var gs = kind === 'cargo' ? gearSaid(state.pos) : '';
    var ss = kind === 'fleet' ? sfSaid(state.cargo) : '', cs = kind === 'cargo' ? capSaid(state.pos) : '';
    if (ss) own = own.map(function (w) { return w === gapWord('c', 'volume') ? t('volume (the text gives «' + ss + '», but the Stowage factor field is empty — free text is not taken as confirmed; to check by hand)',
      'объём (в тексте стоит «' + ss + '», но поле «Удельный погрузочный объём» пусто — свободный текст не считается подтверждением; сверить вручную)') : w; });
    if (cs) own = own.map(function (w) { return w === gapWord('p', 'volume') ? t('volume (the text gives «' + cs + '», but the Capacity field is empty — free text is not taken as confirmed; to check by hand)',
      'объём (в тексте стоит «' + cs + '», но поле «Вместимость» пусто — свободный текст не считается подтверждением; сверить вручную)') : w; });
    if (gs) own = own.map(function (w) { return w === gapWord('p', 'gear') ? t('gear (the ship type says «' + gs + '», but the Gear field is empty — free text is not taken as confirmed; to check by hand)',
      'краны (в типе судна написано «' + gs + '», но поле «Грузовое устройство» пусто — свободный текст не считается подтверждением; сверить вручную)') : w; });
    var h = (own.length ? '<div class="scm-note" data-qa="suit-own-gap-' + kind + '">' + esc((kind === 'fleet' ? t('Not stated for this cargo: ', 'У этого груза не указано: ') : t('Not stated for this ship: ', 'У этого судна не указано: ')) + own.join(', ')
      + t(' — not compared; the list is checked on the rest.', ' — не сравнивалось; список проверен по остальному.')) + '</div>' : '') + (ok.length ? ok.map(rowFn).join('') : '<div class="scm-note" data-qa="suit-none-' + kind + '">' + esc(rows.length
      ? (kind === 'fleet' ? t('No ship passed the checks. See below what is to confirm and why the others are excluded.', 'Ни одно судно не прошло проверку. Ниже — что уточнить и почему остальные исключены.')
        : t('No cargo passed the checks. See below what is to confirm and why the others are excluded.', 'Ни один груз не прошёл проверку. Ниже — что уточнить и почему остальные исключены.'))
      : every && every.length ? (kind === 'fleet' ? t('No ship is left in the narrowed list.', 'В суженном списке судов не осталось.') : t('No cargo is left in the narrowed list.', 'В суженном списке грузов не осталось.'))
        : (kind === 'fleet' ? t('No open ships to compare.', 'Нет открытых судов для сравнения.') : t('No cargo to compare.', 'Нет грузов для сравнения.'))) + '</div>');
    // Case 668 (Montline 19.12.2026): «No ship passed the checks» with 252 rows folded under «To confirm» read as an empty
    // market. With nothing passed, the first three to confirm stand in sight with what is missing — apart, not as passed.
    if (!ok.length && ask.length && !state.suit.ask) h += '<div data-qa="suit-first-' + kind + '"><div class="scm-block">' + esc(t('Closest to check first — not confirmed', 'Первые для проверки — не подтверждены')) + '</div>' + ask.slice(0, 3).map(rowFn).join('') + '</div>';
    [['ask', ask, t('To confirm', 'Нужно уточнить')], ['out', out, t('Excluded', 'Исключены')]].forEach(function (g) {
      if (!g[1].length) return;
      var on = !!state.suit[g[0]];
      h += '<button type="button" class="scm-link scm-suit-more" data-qa="suit-' + g[0] + '-' + kind + '" aria-expanded="' + on + '" onclick="SkipiChartering.suitMore(\'' + g[0] + '\')">' + esc((on ? '▾ ' : '▸ ') + g[2] + ' · ' + g[1].length) + '</button>';
      if (on) h += g[1].map(rowFn).join('');
    });
    return h;
  }
  // v1.14 (case 827, owner 16.12.2026): «после успешной публикации собственного груза автоматически открывать карту
  // совпадений… после публикации позиции судна — симметрично». The module has no map: right after a successful publication
  // it hands the home the record and the market records that suit it — the same `match` the board ranks with, the same
  // lists the board shows (open positions one row per ship; cargoes whose listing has not timed out). The home opens its
  // map on them. A failed publication never comes here.
  function matchMap(kind, own) {
    if (typeof deps.matchMap !== 'function' || !own) return;
    var black = blackList(), rows;
    if (kind === 'cargo') rows = oneRowPerShip(state.market.positions.filter(function (p) { return (p.status || 'open') === 'open' && black.indexOf(clean(p.company).toLowerCase()) < 0; }))
      .map(function (g) { return { x: g.x, m: match(own, g.x) }; });
    else rows = state.market.cargoes.filter(function (c) { return !c.archived && !timedOut(c) && black.indexOf(clean(c.account).toLowerCase()) < 0; })
      .map(function (c) { return { x: c, m: match(c, own) }; });
    var ids = rows.filter(function (r) { return r.m.fit; }).sort(function (a, b) { return b.m.score - a.m.score; }).map(function (r) { return String(r.x.id); });
    Promise.resolve().then(function () { try { deps.matchMap({ kind: kind, own: own, ids: ids }); } catch (e) { /* the home's own business */ } });
  }
  function ranked(items, fn) {
    return items.map(function (x) { return { x: x, m: fn(x) }; }).sort(function (a, b) { return b.m.score - a.m.score; });
  }
  // Case 892 (owner 19.12.2026): a route pasted the way the board itself writes it — «Rijeka → Alexandria» — found nothing.
  // An arrow or a spaced dash splits the words into the two ends of a route: for a cargo the first is looked for on the
  // loading side and the second on the discharging side; elsewhere every part must be there. «SK-M-5639» has no spaces
  // around its dashes and stays one word.
  function hasText(obj, keys, q) {
    var hay = keys.map(function (k) { return obj[k] || ''; }).join(' ');
    q = String(q || '').replace(/\s+/g, ' ').trim();
    if (textHas(hay, q)) return true;
    var parts = q.split(/\s*(?:→|->|=>|—|–|>)\s*|\s+-\s+/).map(clean).filter(Boolean);
    // Case 909 (19.12.2026): «Poti urea» — a port and a cargo, two fields — found nothing while five records had both.
    if (parts.length < 2) { var words = q.split(' ').filter(Boolean); return words.length > 1 && words.every(function (w) { return textHas(hay, w); }); }
    if (parts.length === 2 && ('load_port' in obj || 'discharge_port' in obj)) {
      var side = function (s) { return [obj[s + '_port'], obj[s + '_port2'], areaName(obj[s + '_area'])].join(' '); };
      return textHas(side('load'), parts[0]) && textHas(side('discharge'), parts[1]);
    }
    return parts.every(function (p) { return textHas(hay, p); });
  }
  function th() { return ''; }
  function td(a, b, cls) { return '<span class="scm-td' + (cls ? ' ' + cls : '') + '"><span class="scm-td-a">' + esc(a || '—') + '</span><span class="scm-td-b">' + esc(b || '—') + '</span></span>'; }
  // One record of a list is a card: what it is, what it carries, a row of labelled facts, and on the right its state or how well it matches.
  function chip(label, value) { return clean(value) ? '<span class="scm-chip">' + (label ? '<span class="scm-chip-k">' + esc(label) + '</span>' : '') + esc(clean(value)) + '</span>' : ''; }
  function cardRow(o) {
    return '<div class="scm-cardrow' + (o.on ? ' scm-on' : '') + (o.dim ? ' scm-dim' : '') + (o.pub ? ' scm-pub' : '') + (o.fresh ? ' scm-fresh' : '') + '" data-qa="' + o.qa + '" role="button" tabindex="0" onclick="' + o.click + '">'
      + '<div class="scm-card-main"><div class="scm-card-title">' + (o.ring || '') + esc(o.title || '—') + (o.icon || '') + '</div>' + (o.sub || o.ago ? '<div class="scm-card-sub">' + esc(o.sub || '') + (o.ago || '') + '</div>' : '')
      + (o.chips ? '<div class="scm-chips">' + o.chips + '</div>' : '') + '</div>' + (o.side ? '<div class="scm-card-side">' + o.side + '</div>' : '') + '</div>';
  }
  // v1.17 (case 912, the owner's word 19.12.2026 «делай по макету»): «Cards / Compact», a switch of its own on either pane.
  // A compact row is one line of aligned columns — a broker compares neighbouring rows before a call; the reference, the
  // account, the source and the rest of the chips open under the row on a press. In a match the row keeps the score, the
  // reason stands under it and the action stays. Cards remain the default; a phone has no room for columns and keeps cards.
  var DENSE_KEY = 'skipi-chartering-dense';
  // v1.20 (case 886, owner 19.12.2026: «у парных панелей нужно сделать двигающуюся разделительную полосу»): the share of the
  // left pane, 0.25–0.75 (0 — the usual 11 : 13), and the view of the panel of matches («List» / «Map»), kept on the device.
  var SPLIT_KEY = 'skipi-chartering-split', SUIT_VIEW_KEY = 'skipi-chartering-suit-view', SPLIT_MIN = 0.25, SPLIT_MAX = 0.75;
  function splitLoad() { try { var v = Number(global.localStorage.getItem(SPLIT_KEY)); return v >= SPLIT_MIN && v <= SPLIT_MAX ? v : 0; } catch (e) { return 0; } }
  function suitViewLoad() { try { return global.localStorage.getItem(SUIT_VIEW_KEY) === 'map' ? 'map' : 'list'; } catch (e) { return 'list'; } }
  function keep(key, value) { try { global.localStorage.setItem(key, String(value)); } catch (e) { /* no storage here: the choice lives for this visit */ } }
  function dense(side) { return !isPhone() && !!(state.dense && state.dense[side]); }
  // v1.29 (task 149, the owner's word 28.12.2026 «делай шаг 1 целиком»): the table is the view a person meets first — 21 rows
  // on a screen instead of 4 cards; «Cards» stays one press away and the choice is kept on the device as before.
  function denseLoad() { try { var v = JSON.parse(global.localStorage.getItem(DENSE_KEY) || '{}'); return { cargo: v.cargo !== false, fleet: v.fleet !== false }; } catch (e) { return { cargo: true, fleet: true }; } }
  function denseSwitch(side) {
    if (isPhone()) return '';
    return '<span class="scm-seg" data-qa="dense-' + side + '">' + [[false, t('Cards', 'Карточки')], [true, t('Compact', 'Компактно')]].map(function (o) {
      return '<button type="button" class="scm-seg-b' + (dense(side) === o[0] ? ' scm-on' : '') + '" data-qa="dense-' + side + '-' + (o[0] ? 'on' : 'off') + '" aria-pressed="' + (dense(side) === o[0]) + '" onclick="SkipiChartering.dense(\'' + side + '\',' + o[0] + ')">' + esc(o[1]) + '</button>'; }).join('') + '</span>';
  }
  // dates of a row: day and month. The year is said only for a date more than half a year away (task 149: at the turn of
  // the year every laycan read «02.01.27–07.01.27» and the column was cut; the open record always has the full date).
  function rowDay(iso) {
    var x = String(iso || ''); if (!/^\d{4}-\d{2}-\d{2}/.test(x)) return '';
    var far = Math.abs(Date.parse(x.slice(0, 10)) - Date.parse(nowLocal().slice(0, 10))) > 183 * 86400000;
    return x.slice(8, 10) + '.' + x.slice(5, 7) + (far ? '.' + x.slice(2, 4) : '');
  }
  // v1.32 (case 1023): two loading windows stand one under the other in the «Laycan» column — the column is one window wide
  function rowLaycan(c) {
    var w = laycanWindows(c); if (!w) return [rowSpan(c.laycan_from, c.laycan_to)];
    var a = rowSpan(w[0][0], w[0][1]), b = rowSpan(w[1][0], w[1][1]);
    return [a + ' / ' + b, 'scm-dc-2w', '', '', esc(a) + '<span class="scm-dc-w2">' + esc(b) + '</span>'];
  }
  function rowSpan(a, b) { var x = rowDay(a), y = rowDay(b); return x && y ? x + '–' + y : x ? t('from ', 'с ') + x : y ? t('until ', 'до ') + y : '—'; }
  // age of a row in hours and minutes (case 913): «40 min», «5 h 07 m», «2 d 3 h»
  function agoShort(x) {
    var at = x && (x.shared || pubState(x) === 'live') ? signalAt(x) : null; if (at === null) return '';
    var min = Math.max(0, Math.floor((Date.now() - at) / 60000)), h = Math.floor(min / 60);
    return min < 60 ? min + t(' min', ' мин') : h < 24 ? h + t(' h ', ' ч ') + (min % 60 < 10 ? '0' : '') + (min % 60) + t(' m', ' м') : Math.floor(h / 24) + t(' d ', ' д ') + (h % 24) + t(' h', ' ч');
  }
  // task 149: «Status» said «Enquiry» 21 times — the column is gone, a status that differs stands beside the cargo name.
  // Its place is taken by «From» (who sent the record), shown where the pane has room for it (see the container rule in the
  // styles); a guest is not shown the publisher, so has no such column. In a match the last column is the score, as before.
  // the unit of a table row is said once, in the head: «50,000 – 60,000 mt» did not fit its column; cubic metres keep their unit
  function rowQty(c) { return qtyText(c, 40).replace(/^(.*?\d) mt(,|$)/, function (all, figure, rest) { return figure + rest; }); }
  function denseFrom(side) { return !guest() && !(side === 'cargo' ? state.pos : state.cargo); }
  function denseHead(side) {
    var from = denseFrom(side), match = side === 'cargo' ? state.pos : state.cargo;
    var cols = side === 'cargo' ? [t('Loading', 'Погрузка'), t('Discharging', 'Выгрузка'), t('Cargo', 'Груз'), t('Quantity, mt', 'Количество, т'), t('Laycan', 'Лейкан'), t('Age', 'Возраст')].concat(match ? [t('Match', 'Совпадение')] : from ? [t('From', 'От')] : [])
      : [t('Ship', 'Судно'), '', t('Open', 'Открыто'), t('Dates', 'Даты'), t('Type', 'Тип'), t('Size', 'Размер'), t('Gear', 'Краны')].concat(match ? [t('Match', 'Совпадение')] : (from ? [t('From', 'От')] : []).concat([t('Age', 'Возраст')]));   // the second column is the drawing of the ship (v1.23)
    var right = side === 'cargo' ? [3, 5] : match ? [5, 7] : [5, cols.length - 1], fromAt = match || !from ? -1 : side === 'cargo' ? 6 : 7;
    return '<div class="scm-dhead scm-d-' + side + (match ? ' scm-d-m' : '') + '" data-qa="dense-head-' + side + '"' + (side === 'fleet' ? ' style="--scm-shipw:' + shipColW + 'px"' : '') + '>'
      + cols.map(function (c, i) { var k = (right.indexOf(i) >= 0 ? 'scm-dc-n' : '') + (i === fromAt ? ' scm-dc-from' : ''); return '<span' + (k ? ' class="' + k.trim() + '"' : '') + '>' + esc(c) + '</span>'; }).join('') + '</div>';
  }
  function fromName(x) { return clean(x.company) || clean(x.account) || clean(x.contact_name) || clean(x.contact_email); }
  function fromCell(x) { return '<span class="scm-dc scm-dc-from" title="' + esc(x) + '">' + esc(x || '—') + '</span>'; }
  // o: side, id, qa, on, dim, click, match, cells [[text, class, html instead of the text, html after the text]], last (html of the last cell), under (html under the row, always), more (html opened on a press)
  function denseRow(o) {
    var open = !!(state.denseOpen && state.denseOpen[o.id]);
    return '<div class="scm-drow scm-d-' + o.side + (o.match ? ' scm-d-m' : '') + (o.on ? ' scm-on' : '') + (o.dim ? ' scm-dim' : '') + (o.fresh ? ' scm-fresh' : '') + '" data-qa="' + o.qa + '"' + (o.side === 'fleet' ? ' style="--scm-shipw:' + shipColW + 'px"' : '') + ' role="button" tabindex="0" onclick="' + o.click + '">'
      + o.cells.map(function (c) { var v = clean(c[0]); return c[2] ? '<span class="scm-dc scm-dc-ship">' + c[2] + '</span>' : '<span class="scm-dc' + (c[1] ? ' ' + c[1] : '') + '" title="' + esc(v) + '">' + (c[4] || esc(v || '—')) + (c[3] || '') + '</span>'; }).join('') + o.last
      + '<button type="button" class="scm-dmore" data-qa="dense-more-' + esc(o.id) + '" aria-expanded="' + open + '" title="' + esc(t('Reference, source and the rest', 'Номер, источник и остальное')) + '" onclick="event.stopPropagation();SkipiChartering.denseMore(' + o.idArg + ')">' + (open ? '▾' : '▸') + '</button></div>'
      + (o.under || '') + (open ? '<div class="scm-dbox" data-qa="dense-box-' + esc(o.id) + '"><span class="scm-chips">' + o.more + '</span></div>' : '');
  }
  // task 149: the score is out of 100 everywhere — «/ 100» at every row said it again
  function scoreWord(m) { return String(m.score); }
  function SCORE_TITLE() { return ' title="' + esc(t('match, out of 100', 'совпадение, из 100')) + '"'; }
  function denseMatch(m, id, action) {
    var ask = m.fit && askOf(m).length;
    return { last: '<span class="scm-dc scm-dc-n"><span class="scm-score' + (m.fit && !ask ? '' : ' scm-unfit') + '"' + (m.fit && !ask ? SCORE_TITLE() : '') + '>' + esc(ask ? t('to confirm', 'уточнить') : m.fit ? scoreWord(m) : t('does not fit', 'не подходит')) + '</span></span>',
      under: '<div class="scm-dwhy" data-qa="dense-why-' + esc(id) + '">' + esc((ask ? t('to confirm: ', 'уточнить: ') + askOf(m).join(', ') + ' · ' : '') + m.why.join(' · ')) + (action ? ' ' + action : '') + '</div>' };
  }
  function matchCell(m) {
    var ask = m.fit && askOf(m).length;
    return '<span class="scm-score' + (m.fit && !ask ? '' : ' scm-unfit') + '"' + (m.fit && !ask ? SCORE_TITLE() : '') + '>' + (ask ? esc(t('to confirm: ', 'уточнить: ') + askOf(m).join(', ')) : m.fit ? esc(scoreWord(m)) : esc(t('does not fit', 'не подходит'))) + '</span><span class="scm-why">' + esc(m.why.join(' · ')) + '</span>';
  }
  function cargoChips(c) {
    return chip(t('Laycan', 'Лейкан'), laycanText(c)) + chip(t('Area', 'Район'), areaName(c.load_area)) + chip(t('Account', 'Аккаунт'), c.account) + chip(t('Ref', 'Номер'), c.ref);
  }
  function boardCargoRow(c, m) {
    var offer = m && m.fit && !askOf(m).length && validEmail(clean(c.contact_email)) && (c.source || 'mine') !== 'mine'
      ? '<button type="button" class="scm-link" data-qa="board-offer-' + esc(c.id) + '"' + (state.busy ? ' disabled' : '') + ' onclick="event.stopPropagation();SkipiChartering.offerShip(' + idArg(c) + ')">' + esc(t('Offer the ship', 'Предложить судно')) + '</button>' : '';
    var askC = askBtn('cargo', c, m);
    if (dense('cargo')) {
      var dm = m ? denseMatch(m, c.id, offer || askC) : null;
      var st = (c.status || 'rfq') !== 'rfq' ? cargoStatusName(c.status) : '', gone = !!timedOut(c);   // «Timed out» stands in place of the age, as «Dates passed» of a ship does
      return denseRow({ side: 'cargo', match: !!dm, id: c.id, idArg: idArg(c), qa: 'board-cargo-' + esc(c.id), on: (state.cargo && state.cargo.id === c.id) || (m && state.peeked === c.id), dim: circ() ? pubState(c) !== 'live' : !!timedOut(c), fresh: isFresh(c),
        click: m && state.pos ? "SkipiChartering.peek('cargo'," + idArg(c) + ')' : 'SkipiChartering.open(' + idArg(c) + ')',
        cells: [[portsText(c, 'load'), 'scm-dc-b'], [portsText(c, 'discharge'), 'scm-dc-b'], [c.cargo_name, '', '', st ? ' <span class="scm-dc-st" data-qa="dense-status-' + esc(c.id) + '">' + esc(st) + '</span>' : ''], [rowQty(c), 'scm-dc-n'], rowLaycan(c), [gone ? t('Timed out', 'Срок истёк') : agoShort(c), 'scm-dc-n scm-dc-age' + (gone ? ' scm-dc-gone' : '')]],
        last: dm ? dm.last : denseFrom('cargo') ? fromCell(fromName(c)) : '', under: dm ? dm.under : '',
        more: cargoChips(c) + chip('', c.shared ? t('Skipi market', 'Рынок Skipi') : sourceName(c.source || 'mine')) + statChips(c) + chip('', countsText(c)) });
    }
    return cardRow({ qa: 'board-cargo-' + esc(c.id), on: (state.cargo && state.cargo.id === c.id) || (m && state.peeked === c.id), dim: circ() ? pubState(c) !== 'live' : !!timedOut(c), pub: pubState(c) === 'live', ring: ageRing(c), ago: ageText(c), fresh: isFresh(c), click: m && state.pos ? "SkipiChartering.peek('cargo'," + idArg(c) + ')' : 'SkipiChartering.open(' + idArg(c) + ')',
      title: portsText(c, 'load') + ' → ' + portsText(c, 'discharge'), sub: [clean(c.cargo_name), qtyText(c, 40)].filter(Boolean).join(' · '),
      chips: cargoChips(c) + chip('', c.shared ? t('Skipi market', 'Рынок Skipi') : sourceName(c.source || 'mine')) + statChips(c),
      side: m ? matchCell(m) + (m.fit && !askOf(m).length && validEmail(clean(c.contact_email)) && (c.source || 'mine') !== 'mine'
        ? '<button type="button" class="scm-link" data-qa="board-offer-' + esc(c.id) + '"' + (state.busy ? ' disabled' : '') + ' onclick="event.stopPropagation();SkipiChartering.offerShip(' + idArg(c) + ')">' + esc(t('Offer the ship', 'Предложить судно')) + '</button>' : '') + askC
        : (timedOut(c) || (c.status || 'rfq') !== 'rfq' ? '<span class="scm-state">' + esc(timedOut(c) ? t('Timed out', 'Срок истёк') : cargoStatusName(c.status)) + '</span>' : '') + '<span class="scm-why">' + esc(countsText(c)) + '</span>' });
  }
  function boardPosRow(p, m, n) {
    var times = n > 1 ? '<span class="scm-chip" data-qa="ship-times-' + esc(p.id) + '">' + esc(t('came ' + n + ' times, the newest shown', 'приходило ' + n + ' раз, показано последнее')) + '</span>' : '';
    if (dense('fleet')) {
      var ask = m && m.fit && !askOf(m).length ? '<button type="button" class="scm-link" data-qa="board-request-' + esc(p.id) + '"' + (state.busy ? ' disabled' : '') + ' onclick="event.stopPropagation();SkipiChartering.requestPosition(' + idArg(p) + ')">' + esc(t('Request freight', 'Запросить фрахт')) + '</button>' : '';
      var dm = m ? denseMatch(m, p.id, (ask || askBtn('pos', p, m)) + (times ? ' ' + times : '')) : null;
      return denseRow({ side: 'fleet', match: !!dm, id: p.id, idArg: idArg(p), qa: 'board-pos-' + esc(p.id), on: (state.pos && state.pos.id === p.id) || (m && state.peeked === p.id), dim: circ() ? pubState(p) !== 'live' : posStale(p), fresh: isFresh(p),
        click: m && state.cargo ? "SkipiChartering.peek('pos'," + idArg(p) + ')' : 'SkipiChartering.openPos(' + idArg(p) + ')',
        cells: [[posTitle(p), 'scm-dc-b', '', (p.status || 'open') !== 'open' ? ' <span class="scm-dc-st" data-qa="dense-status-' + esc(p.id) + '">' + esc(posStatusName(p.status)) + '</span>' : ''], ['', '', (shipIcon(p, 'mini') + shipStars(p)) || ' '], [clean(p.open_place) || areaName(p.open_area), 'scm-dc-b'], [rowSpan(p.open_from, p.open_to)], [posType(p)], [sizeTxt(p, ' / '), 'scm-dc-n'], [p.gear]],
        last: dm ? dm.last : (denseFrom('fleet') ? fromCell(fromName(p)) : '') + '<span class="scm-dc scm-dc-n scm-dc-age' + (datesOdd(p) ? ' scm-odd' : '') + (datesOdd(p) || posStale(p) ? ' scm-dc-gone' : '') + '">' + esc(datesOdd(p) ? posOddWord() : posStale(p) ? t('Dates passed', 'Даты прошли') : agoShort(p)) + '</span>', under: dm ? dm.under : '',
        more: (p.imo ? chip('IMO', p.imo) : '') + chip(t('Built', 'Год'), p.built) + chip(t('From', 'От'), p.company || p.contact_name) + chip(t('Ref', 'Номер'), p.ref) + chip('', p.shared ? t('Skipi market', 'Рынок Skipi') : sourceName(p.source || 'mine'))
          + statChips(p) + (dm ? '' : times) });
    }
    return cardRow({ qa: 'board-pos-' + esc(p.id), on: (state.pos && state.pos.id === p.id) || (m && state.peeked === p.id), dim: circ() ? pubState(p) !== 'live' : posStale(p), pub: pubState(p) === 'live', ring: ageRing(p), ago: ageText(p), fresh: isFresh(p), click: m && state.cargo ? "SkipiChartering.peek('pos'," + idArg(p) + ')' : 'SkipiChartering.openPos(' + idArg(p) + ')',
      title: posTitle(p), icon: shipIcon(p, 'mini') + shipStars(p), sub: [p.imo ? 'IMO ' + p.imo : '', posType(p), sizeTxt(p), capacityOne(p), clean(p.gear), clean(p.built)].filter(Boolean).join(' · '),
      chips: chip(t('Open', 'Открыто'), clean(p.open_place) || areaName(p.open_area)) + chip(t('Dates', 'Даты'), span(p.open_from, p.open_to)) + chip(t('From', 'От'), p.company || p.contact_name) + chip(t('Ref', 'Номер'), p.ref) + chip('', p.shared ? t('Skipi market', 'Рынок Skipi') : sourceName(p.source || 'mine')) + statChips(p)
        + (n > 1 ? '<span class="scm-chip" data-qa="ship-times-' + esc(p.id) + '">' + esc(t('came ' + n + ' times, the newest shown', 'приходило ' + n + ' раз, показано последнее')) + '</span>' : ''),
      side: m ? matchCell(m) + (m.fit && !askOf(m).length
        ? '<button type="button" class="scm-link" data-qa="board-request-' + esc(p.id) + '"' + (state.busy ? ' disabled' : '') + ' onclick="event.stopPropagation();SkipiChartering.requestPosition(' + idArg(p) + ')">' + esc(t('Request freight', 'Запросить фрахт')) + '</button>' : '') + askBtn('pos', p, m)
        : datesOdd(p) || posStale(p) || (p.status || 'open') !== 'open' ? '<span class="scm-state' + (datesOdd(p) ? ' scm-odd' : '') + '" data-qa="pos-state-' + esc(p.id) + '">' + esc(posStateWord(p)) + '</span>' : '' });
  }
  function kindRow(kind, x, qa, click, on) {
    var K = KINDS[kind], r = K.row(x), chips = '';
    for (var i = 1; i < r.length; i++) chips += chip(ru() ? K.cols[i][1] : K.cols[i][0], r[i][0]) + chip(ru() ? K.cols[i][3] : K.cols[i][2], r[i][1]);
    return cardRow({ qa: qa, on: on, click: click, title: clean(r[0][0]), sub: clean(r[0][1]), chips: chips });
  }
  function posFields() {
    return {
      ship_name: field('posform', 'ship_name', t('Ship name', 'Название судна'), { required: true, list: 'ships' }),
      imo: field('posform', 'imo', t('IMO number', 'Номер ИМО'), { placeholder: t('7 digits', '7 цифр') }),
      ship_type: field('posform', 'ship_type', t('Type', 'Тип'), { placeholder: t('e.g. BULK, MPP', 'например, BULK, MPP') }),
      dwt: field('posform', 'dwt', t('Deadweight, mt', 'Дедвейт, т')),
      // 1.9.0, case 775: what the ship takes is its own figure, not the deadweight
      dwcc: field('posform', 'dwcc', t('DWCC (cargo it takes), mt', 'DWCC (сколько груза берёт), т')),
      capacity: field('posform', 'capacity', t('Grain capacity', 'Зерновая вместимость')),
      capacity_bale: field('posform', 'capacity_bale', t('Bale capacity', 'Киповая вместимость')),
      capacity_unit: field('posform', 'capacity_unit', t('Capacity in', 'Вместимость в'), { options: [['', 'm3'], ['cbft', t('cubic feet', 'куб. футах')]] }),
      gear: field('posform', 'gear', t('Gear', 'Грузовое устройство'), { placeholder: t('e.g. 4 x 30 t, or gearless', 'например, 4 x 30 т, или без кранов') }),
      built: field('posform', 'built', t('Year built', 'Год постройки')),
      flag: field('posform', 'flag', t('Flag', 'Флаг')),
      open_place: field('posform', 'open_place', t('Open at (port)', 'Открыто в (порт)'), { list: 'ports' }),
      open_area: field('posform', 'open_area', t('Open area', 'Район'), { options: areaOptions() }),
      open_from: field('posform', 'open_from', t('Open from', 'Открыто с'), { type: 'date' }),
      open_to: field('posform', 'open_to', t('Open to', 'Открыто по'), { type: 'date' }),
      status: field('posform', 'status', t('Status', 'Статус'), { options: POS_STATUS.map(function (x) { return [x, posStatusName(x)]; }) }),
      source: field('posform', 'source', t('Source', 'Источник'), { required: true, hint: state.posform && state.posform.id ? '' : t('Your own position, or one you only try on the market — «Mine». A ship taken from a circular — «Market». Either way it stays in your account until you publish it yourself.', 'Своя позиция или пробная, под которую смотрите рынок, — «Мои». Чужое судно из рассылки — «Рынок». В любом случае она остаётся в вашем аккаунте, пока вы сами её не опубликуете.'), options: (state.posform && state.posform.source ? [] : [['', t('— choose —', '— выберите —')]]).concat([['mine', sourceName('mine')], ['market', sourceName('market')]]) }),
      company: field('posform', 'company', t('Published by (company, person)', 'Кто дал позицию (компания, человек)')),
      contact_email: field('posform', 'contact_email', t('E-mail', 'Почта'), { type: 'email', list: 'emails' }),
      hire_idea: field('posform', 'hire_idea', t('Your hire idea', 'Ваша идея ставки найма')),
      loa: field('posform', 'loa', t('Length overall, m', 'Длина, м')),
      beam: field('posform', 'beam', t('Beam, m', 'Ширина, м')),
      draft: field('posform', 'draft', t('Draft, m', 'Осадка, м')),
      crane: field('posform', 'crane', t('Heaviest lift of own gear, t', 'Наибольший подъём своими кранами, т')),
      ice_class: field('posform', 'ice_class', t('Ice class', 'Ледовый класс')),
      fit: checksHtml('posform', 'fit', t('Fitted with / approved for', 'Оснащение и допуски')),
      note: field('posform', 'note', t('Your note (never sent)', 'Ваша заметка (не отправляется)'), { wide: true, area: true, rows: 2 }),
      tags: field('posform', 'tags', t('Tags (comma separated)', 'Теги (через запятую)'), { wide: true })
    };
  }
  var POS_FORM = ['ship_name', 'imo', 'ship_type', 'dwt', 'dwcc', 'capacity', 'capacity_bale', 'capacity_unit', 'gear', 'built', 'flag', 'open_place', 'open_area', 'open_from', 'open_to', 'status', 'source', 'company', 'contact_email', 'hire_idea', 'loa', 'beam', 'draft', 'crane', 'ice_class', 'fit', 'note', 'tags'];
  function posFormHtml() {
    if (state.wiz) return wizardHtml();
    var isNew = !state.posform.id;
    return '<div class="scm-pane scm-card" data-qa="pos-form"><div class="scm-title">' + esc(isNew ? t('Add position', 'Добавить позицию') : t('Position', 'Позиция')) + '</div>' + dbHtml('posform') + '<div class="scm-grid">'
      + fieldsOf(posFields(), POS_FORM)
      + '</div>' + audienceHtml('pos-audience') + '<div class="scm-actions">' + btn(t('Save', 'Сохранить'), 'savePos()', { primary: true, qa: 'pos-save' }) + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'pos-cancel' }) + '</div></div>';
  }
  function posCardHtml() {
    if (state.pos.shared) return sharedPosHtml(state.pos);
    var p = state.pos, h = '<div class="scm-pane scm-card" data-qa="pos-card"><div class="scm-head"><div class="scm-title">' + esc(clean(p.ship_name)) + '</div>'
      + '<span class="scm-step">' + esc(posStatusName(p.status || 'open')) + '</span></div>' + shipBox(p) + shipCardLine(p)
      + line(t('Reference', 'Номер'), clean(p.ref)) + line(t('Open', 'Открыто'), [clean(p.open_place), areaName(p.open_area), span(p.open_from, p.open_to)].filter(Boolean).join(' · '))
      + line(t('IMO / type', 'ИМО / тип'), [p.imo, clean(p.ship_type)].filter(Boolean).join(' / '))
      + line(t('Deadweight', 'Дедвейт'), num(p.dwt) ? thousands(num(p.dwt)) + ' mt' : '') + line('DWCC', num(p.dwcc) ? thousands(num(p.dwcc)) + ' mt' : '') + intakeLine(p) + line(t('Capacity', 'Вместимость'), capacityText(p))
      + line(t('Gear', 'Краны'), clean(p.gear)) + line(t('Built / flag', 'Год / флаг'), [clean(p.built), clean(p.flag)].filter(Boolean).join(' / '))
      + line(t('Published by', 'Кто дал'), [clean(p.company), clean(p.contact_email)].filter(Boolean).join(' · ')) + line(t('Source', 'Источник'), sourceName(p.source || 'mine')) + line(t('Hire idea', 'Идея ставки найма'), clean(p.hire_idea))
      + line(t('Length / beam / draft, m', 'Длина / ширина / осадка, м'), [clean(p.loa), clean(p.beam), clean(p.draft)].some(Boolean) ? [clean(p.loa) || '—', clean(p.beam) || '—', clean(p.draft) || '—'].join(' / ') : '')
      + line(t('Ice class', 'Ледовый класс'), clean(p.ice_class)) + line(t('Fitted with', 'Оснащение'), fitNames(p.fit)) + line(t('Bazar', 'Базар'), pubLine(p)) + (posStale(p) ? line(t('Listing', 'Размещение'), t('open dates have passed — update the position', 'даты открытия прошли — обновите позицию')) : '');
    h += tagsHtml(p.tags);
    if (clean(p.note)) h += '<div class="scm-pair-note">' + esc(p.note) + '</div>';
    h += commentsHtml('pos:' + Number(p.id));
    h += '<div class="scm-actions">';
    if (state.removing === 'pos') h += btn(t('Yes, delete the position', 'Да, удалить позицию'), 'removePos()', { primary: true, qa: 'pos-remove-yes' }) + btn(t('Keep', 'Оставить'), 'askRemove(null)', { qa: 'pos-remove-no' });
    else h += pubButtons(p, 'pos') + btn(t('Edit', 'Изменить'), 'editPos()', { qa: 'pos-edit' }) + btn(t('Delete', 'Удалить'), 'askRemove(\'pos\')', { qa: 'pos-remove' }) + btn(t('Close', 'Закрыть'), 'closePos()', { qa: 'pos-close' });
    return h + '</div></div>';
  }
  function bazarHtml() {
    var q = clean(state.q).toLowerCase(), fq = clean(state.fq).toLowerCase(), left, right;
    var black = blackList();
    // «My Circulations»: each list holds only the account's own published records; with a record open, the other half
    // matches it against the whole board, as on Bazar
    var mineOnly = circ(), mineCargo = mineOnly && !state.pos, minePos = mineOnly && !state.cargo;
    var cargoPass = function (c, whole) { return !c.archived && (mineCargo || state.src[c.source || 'mine']) && black.indexOf(clean(c.account).toLowerCase()) < 0 && (whole || (hasText(c, ['ref', 'own_ref', 'account', 'cargo_name', 'load_port', 'discharge_port', 'tags'], q) && passCargo(c, state.flt.cargo))); };
    var posPass = function (p, whole) { return black.indexOf(clean(p.company).toLowerCase()) < 0 && (whole || (hasText(p, ['ship_name', 'imo', 'ship_type', 'company', 'open_place', 'tags', 'ref'], fq) && passPos(p, state.flt.fleet))); };
    var cargoBase = mineCargo ? state.cargoes.filter(function (c) { return !!pubState(c); }) : allCargoes(), posBase = minePos ? state.positions.filter(function (p) { return !!pubState(p); }) : allPositions();
    var cargoes = cargoBase.filter(function (c) { return cargoPass(c, false); }), cargoesAll = cargoBase.filter(function (c) { return cargoPass(c, true); });
    var open = allPositions().filter(function (p) { return (p.status || 'open') === 'open'; });
    var positions = posBase.filter(function (p) { return posPass(p, false); }), positionsAll = posBase.filter(function (p) { return posPass(p, true); });
    var cargoHead = '<div class="scm-thead scm-tr-cargo">' + th(t('Account', 'Аккаунт'), t('Source · ref', 'Источник · номер')) + th(t('Loading', 'Погрузка'), t('Discharging', 'Выгрузка'))
      + th(t('Cargo', 'Груз'), t('Quantity', 'Количество')) + th(t('Laycan', 'Лейкан'), t('Area', 'Район'));
    var posHead = '<div class="scm-thead scm-tr-pos">' + th(t('Published by', 'Кто дал'), t('Source', 'Источник')) + th(t('Ship', 'Судно'), t('IMO / type', 'ИМО / тип'))
      + th(t('DWT', 'Дедвейт'), t('Capacity', 'Вместимость')) + th(t('Gear', 'Краны'), t('Built', 'Год')) + th(t('Open', 'Открыто'), t('Dates', 'Даты'));
    // the wizard of «My Circulations» stands alone: nothing beside it to look at
    if (state.wiz && state.wiz.kind) return '<div class="scm-wiz-solo">' + wizardHtml() + '</div>';
    if (isPhone() && !state.form && !state.cargo && !state.pos && !state.posform && !state.pform) return phoneBazarHtml(cargoes, positions);
    // Left half: the cargo list, an open cargo, a form — or the cargoes that suit the open position.
    if (state.form) left = cargoFormHtml();
    else if (state.cargo) left = cargoHtml();
    else {
      left = '<div class="scm-pane scm-board" data-qa="bazar-cargo"><div class="scm-bar"><span class="scm-tabs">' + (state.pos ? '<b>' + esc(t('Suitable cargo', 'Подходящие грузы')) + '</b>' + suitViewSwitch()
        : mineOnly ? '<b data-qa="circ-cargo-title">' + esc(t('Cargo', 'Грузы')) + '</b>'
        : '<button type="button" class="scm-btab' + (state.btab === 'cargo' ? ' scm-on' : '') + '" data-qa="bazar-tab-cargo" onclick="SkipiChartering.bazarTab(\'left\',\'cargo\')">' + esc(t('Cargo', 'Грузы')) + '</button>'
        + '<button type="button" class="scm-btab' + (state.btab === 'orders' ? ' scm-on' : '') + '" data-qa="bazar-tab-orders" onclick="SkipiChartering.bazarTab(\'left\',\'orders\')">' + esc(t('Orders', 'Ордера')) + '</button>') + '</span>'
        + '<input class="scm-input scm-search" data-qa="bazar-cargo-search" type="search" placeholder="' + esc(t('Search', 'Поиск')) + '" value="' + esc(state.q) + '" oninput="SkipiChartering.search(this.value)">';
      if (!mineOnly) SOURCES.forEach(function (x) { left += '<button type="button" class="scm-tab' + (state.src[x] ? ' scm-on' : '') + '" data-qa="bazar-src-' + x + '" onclick="SkipiChartering.toggleSource(\'' + x + '\')">' + esc(sourceName(x)) + '</button>'; });
      left += denseSwitch('cargo') + filterButton('cargo') + (mineOnly ? '' : '<button type="button" class="scm-add" data-qa="bazar-cargo-add" title="' + esc(t('Add', 'Добавить')) + '" onclick="SkipiChartering.' + (!state.pos && state.btab === 'orders' ? 'newOrder()' : 'newCargo()') + '">+ ' + esc(!state.pos && state.btab === 'orders' ? t('Order', 'Ордер') : t('Cargo', 'Груз')) + '</button>') + '</div>' + filterPanel('cargo');
      var suitCargo = function (list) { return ranked(list, function (c) { return timedOut(c) ? { score: 0, fit: false, why: [t('listing timed out', 'срок размещения истёк')] } : match(c, state.pos); }); };
      // one pass of the match over the whole list; the narrowed list is taken out of it (1.16.1: the list was matched twice)
      var rowsAll = state.pos ? suitCargo(cargoesAll) : null, rowsNarrow = state.pos ? rowsAll.filter(function (r) { return cargoes.indexOf(r.x) >= 0; }) : null;
      var rows = state.pos ? (suitWide('cargo') ? rowsAll : rowsNarrow)
        : mineOnly ? cargoes.filter(function (c) { return pubState(c) === 'live'; }).concat(cargoes.filter(function (c) { return pubState(c) !== 'live'; })).map(function (c) { return { x: c, m: null }; })
        : byNewest(cargoes.filter(function (c) { return !timedOut(c); })).concat(byNewest(cargoes.filter(function (c) { return !!timedOut(c); }))).map(function (c) { return { x: c, m: null }; });
      if (!state.pos && state.btab === 'orders' && !mineOnly) { left += ordersBoardHtml(); rows = []; cargoHead = ''; }
      else left += cargoHead + (state.pos ? th(t('Match', 'Совпадение'), t('Why', 'Почему')) + th('', '') : th(t('Ships', 'Суда'), '')) + '</div>' + (dense('cargo') && !(state.pos && suitOnMap()) ? denseHead('cargo') : '');   // task 149: no head of a table above the map of the matches
      if (!rows.length && cargoHead && !state.pos) left += '<div class="scm-note" data-qa="bazar-cargo-empty">' + emptyText(q || activeCount(state.flt.cargo), mineCargo, mineCargo ? t('Nothing published yet. Press «Add» and your cargo goes to Bazar.', 'Пока ничего не опубликовано. Нажмите «Добавить» — груз выйдет на Базар.') : t('No cargo here yet. Press + to add one.', 'Грузов пока нет. Нажмите +, чтобы добавить.'), 'cargo') + '</div>';
      if (state.pos) left += indicativeNote(state.pos) + suitCountsHtml('cargo', rows, rowsAll) + scopeNote('cargo', rowsNarrow, rowsAll) + (suitOnMap() ? suitMapHtml('pos', rows) : suitHtml(rows, function (r) { return boardCargoRow(r.x, r.m); }, 'cargo', rowsAll));
      else rows.forEach(function (r) { left += boardCargoRow(r.x, r.m); });
      left += '</div>';
    }
    // Right half (dark): open positions, an open position, a form — or the positions that suit the open cargo.
    if (state.posform) right = posFormHtml();
    else if (state.pform) right = pairFormHtml();
    else if (state.pos) right = posCardHtml();
    else {
      right = '<div class="scm-pane scm-board" data-qa="bazar-fleet"><div class="scm-bar"><span class="scm-tabs">' + (state.cargo ? '<b>' + esc(t('Suitable fleet', 'Подходящий флот')) + '</b>' + suitViewSwitch()
        : mineOnly ? '<b data-qa="circ-fleet-title">' + esc(t('Open positions', 'Открытые позиции')) + '</b>'
        : '<button type="button" class="scm-btab' + (state.ftab === 'fleet' ? ' scm-on' : '') + '" data-qa="bazar-tab-fleet" onclick="SkipiChartering.bazarTab(\'right\',\'fleet\')">' + esc(t('Fleet', 'Флот')) + '</button>'
        + '<button type="button" class="scm-btab' + (state.ftab === 'routes' ? ' scm-on' : '') + '" data-qa="bazar-tab-routes" onclick="SkipiChartering.bazarTab(\'right\',\'routes\')">' + esc(t('Routes', 'Маршруты')) + '</button>') + '</span>'
        + '<input class="scm-input scm-search" data-qa="bazar-fleet-search" type="search" placeholder="' + esc(t('Search', 'Поиск')) + '" value="' + esc(state.fq) + '" oninput="SkipiChartering.fleetSearch(this.value)">'
        + (state.cargo ? '<select class="scm-input scm-pipe" data-qa="fleet-sort" title="' + esc(t('Sort', 'Сортировка')) + '" onchange="SkipiChartering.sortFleet(this.value)">'
          + [['match', t('By match', 'По совпадению')], ['dwt', t('By deadweight', 'По дедвейту')], ['open', t('By open date', 'По дате открытия')]].map(function (o) { return '<option value="' + o[0] + '"' + (state.sort === o[0] ? ' selected' : '') + '>' + esc(o[1]) + '</option>'; }).join('') + '</select>' : '')
        + denseSwitch('fleet') + filterButton('fleet') + (mineOnly ? '' : '<button type="button" class="scm-add" data-qa="bazar-pos-add" title="' + esc(t('Add position', 'Добавить позицию')) + '" onclick="SkipiChartering.newPos()">+ ' + esc(t('Position', 'Позиция')) + '</button>') + '</div>' + filterPanel('fleet');
      // one ship is one row of the whole market first (its «came N times» is the ship's history, case 905), narrowed after
      var prowAll = state.cargo ? oneRowPerShip(positionsAll.filter(function (p) { return open.indexOf(p) >= 0; })).map(function (g) { return { x: g.x, n: g.n, m: match(state.cargo, g.x) }; }).sort(function (a, b) { return b.m.score - a.m.score; }) : null;
      var prowNarrow = state.cargo ? prowAll.filter(function (r) { return positions.indexOf(r.x) >= 0; }) : null;
      var prow = state.cargo ? (suitWide('fleet') ? prowAll : prowNarrow).slice()
        : mineOnly ? positions.filter(function (p) { return !posStale(p); }).concat(positions.filter(posStale)).map(function (p) { return { x: p, m: null }; })
        // case 657 (Montline): on the general Fleet too one ship is one row — the newest, with «came N times»
        : oneRowPerShip(byNewest(positions.filter(function (p) { return !posStale(p); })).concat(byNewest(positions.filter(posStale)))).map(function (g) { return { x: g.x, n: g.n, m: null }; });
      if (state.cargo && state.sort === 'dwt') prow.sort(function (a, b) { return (b.m.fit - a.m.fit) || (num(b.x.dwt) - num(a.x.dwt)); });
      if (state.cargo && state.sort === 'open') prow.sort(function (a, b) { return (b.m.fit - a.m.fit) || String(a.x.open_from || a.x.open_to || '9').localeCompare(String(b.x.open_from || b.x.open_to || '9')); });
      if (!state.cargo && state.ftab === 'routes' && !mineOnly) { right += '</div>'; return frame(left, right.replace(/<\/div>$/, '') + routesHtml() + '</div>', 'two'); }
      shipColW = (prowAll || []).concat(prow).reduce(function (w, r) { return Math.max(w, shipWidth(r.x)); }, 0);
      if ((prowAll || []).concat(prow).some(function (r) { return shipRating(r.x); })) shipColW += SHIP_STARS_W;   // v1.24: room for the stars, one edge for all rows
      right += posHead + (state.cargo ? th(t('Match', 'Совпадение'), t('Why', 'Почему')) + th('', '') : th(t('Status', 'Статус'), '')) + '</div>' + (dense('fleet') && !(state.cargo && suitOnMap()) ? denseHead('fleet') : '');
      if (!prow.length && !state.cargo) right += '<div class="scm-note" data-qa="bazar-fleet-empty">' + emptyText(fq || activeCount(state.flt.fleet), minePos, minePos ? t('Nothing published yet. Press «Add» and your open ship goes to Bazar.', 'Пока ничего не опубликовано. Нажмите «Добавить» — открытое судно выйдет на Базар.') : t('No open positions yet. Press + to add a ship that is open.', 'Открытых позиций пока нет. Нажмите +, чтобы добавить открытое судно.'), 'fleet') + '</div>';
      if (sharedGone(state.cargo)) right += '<div class="scm-note" data-qa="suit-timed-out">' + esc(t('Ships are not matched to a listing that has timed out.', 'К записи с истёкшим сроком суда не подбираются.')) + '</div>';
      else if (state.cargo) right += indicativeNote(state.cargo) + (spotCargo(state.cargo) ? '<div class="scm-note" data-qa="suit-spot-note">' + esc(t('Spot cargo without a laycan: a ship that opens within 10 days from today counts as in time. This is an assumption of the match, not the dates of the cargo.',
        'Спотовый груз без лейкана: судно, которое открывается в ближайшие 10 дней, считается успевающим. Это допущение подбора, а не даты груза.')) + '</div>' : '')
        + suitCountsHtml('fleet', prow, prowAll) + scopeNote('fleet', prowNarrow, prowAll) + (suitOnMap() ? suitMapHtml('cargo', prow) : suitHtml(prow, function (r) { return boardPosRow(r.x, r.m, r.n); }, 'fleet', prowAll));
      else prow.forEach(function (r) { right += boardPosRow(r.x, r.m, r.n); });
      right += '</div>';
    }
    // «My Circulations» (owner 06.12.2026): one common «Add» above both columns, then «Cargo» or «Ship»
    var top = mineOnly ? '<div class="scm-circ-top"><button type="button" class="scm-add scm-circ-add" data-qa="circ-add-open" onclick="SkipiChartering.addCirc()">+ ' + esc(t('Add', 'Добавить')) + '</button></div>' : '';   // task 149: the caption «a cargo or an open ship — it goes to Bazar» is what the next step asks anyway
    return pulseHtml() + top + frame(left, right, 'two');
  }
  // ---- directories: one list / card / form for ships, contacts and ports -----
  function kindOf() { return KIND_ORDER.indexOf(state.section) >= 0 ? KINDS[state.section] : null; }
  function optionName(kind, key, value) {
    var out = '';
    KINDS[kind].fields.forEach(function (f) { if (f[0] === key && f[3].options) f[3].options.forEach(function (o) { if (o[0] === value) out = ru() ? o[2] : o[1]; }); });
    return value ? out : '';
  }
  function fieldValue(kind, f, x) {
    if (f[3].options) return optionName(kind, f[0], x[f[0]]);
    if (f[3].areas) return areaName(x[f[0]]);
    if (f[3].checks) return fitNames(x[f[0]]);
    return clean(x[f[0]]);
  }
  function itemsHtml() {
    var kind = state.section, K = kindOf(), q = clean(state.iq).toLowerCase(), keys = K.fields.map(function (f) { return f[0]; });
    var rows = state.items[kind].filter(function (x) { return hasText(x, keys, q); });
    var left = '<div class="scm-pane scm-board" data-qa="items-' + kind + '"><div class="scm-bar"><span class="scm-tabs"><b>' + esc(ru() ? K.ru : K.en) + '</b> · ' + rows.length + '</span>'
      + '<input class="scm-input scm-search" data-qa="items-search" type="search" placeholder="' + esc(t('Search', 'Поиск')) + '" value="' + esc(state.iq) + '" oninput="SkipiChartering.itemSearch(this.value)">'
      + '<button type="button" class="scm-add" data-qa="item-add" title="' + esc(t('Add', 'Добавить')) + '" onclick="SkipiChartering.newItem()">+ ' + esc(ru() ? K.one[1] : K.one[0]) + '</button></div><div class="scm-thead scm-tr-4">';
    K.cols.forEach(function (c) { left += th(ru() ? c[1] : c[0], ru() ? c[3] : c[2]); });
    left += '</div>';
    // Case 670 (Montline, 10.12.2026): an empty «Mail» read as a broken inbox - it is the record of the letters written from Skipi.
    if (!rows.length) left += '<div class="scm-note" data-qa="items-empty">' + esc(kind === 'mails' && !q
      ? t('Letters you write from Skipi are kept here: a letter opens in your mail program, a copy stays in this list. Incoming mail is not shown. Press + to write one.',
        'Здесь хранятся письма, написанные из Skipi: письмо открывается в вашей почтовой программе, копия остаётся в этом списке. Входящая почта здесь не показывается. Нажмите +, чтобы написать письмо.')
      : t('Nothing here yet. Press + to add.', 'Здесь пока пусто. Нажмите +, чтобы добавить.')) + '</div>';
    rows.forEach(function (x) { left += kindRow(kind, x, 'item-' + esc(x.id), 'SkipiChartering.openItem(' + Number(x.id) + ')', state.item && state.item.id === x.id); });
    left += '</div>';
    var right;
    if (state.posform) right = posFormHtml();
    else if (state.iform) {
      right = '<div class="scm-pane scm-card" data-qa="item-form"><div class="scm-title">' + esc(ru() ? K.one[1] : K.one[0]) + '</div>' + (kind === 'ships' ? dbHtml('iform') : '') + '<div class="scm-grid">';
      K.fields.forEach(function (f) {
        if (f[3].when && !f[3].when(state.iform)) return;
        if (f[3].checks) { right += checksHtml('iform', f[0], ru() ? f[2] : f[1]); return; }
        var o = { required: f[3].required, type: f[3].type, wide: f[3].wide, area: f[3].area, rows: f[0] === 'im_lines' || f[0] === 'legs' ? 6 : 2, live: f[3].live };
        if (f[3].options) o.options = f[3].options.map(function (x) { return [x[0], ru() ? x[2] : x[1]]; });
        if (f[3].areas) o.options = areaOptions();
        right += field('iform', f[0], ru() ? f[2] : f[1], o);
      });
      right += '</div>' + (K.formExtra ? K.formExtra(state.iform) : '') + '<div class="scm-actions">' + btn(t('Save', 'Сохранить'), 'saveItem()', { primary: true, qa: 'item-save' }) + btn(t('Cancel', 'Отмена'), 'cancel()', { qa: 'item-cancel' }) + '</div></div>';
    } else if (state.item) {
      var x = state.item;
      right = '<div class="scm-pane scm-card" data-qa="item-card"><div class="scm-title">' + esc(clean(x.name)) + '</div>';
      K.fields.slice(1).forEach(function (f) { if (f[0] !== 'note' && f[0] !== 'tags' && !(K.hide && K.hide[f[0]]) && !(f[3].when && !f[3].when(x))) right += line(ru() ? f[2] : f[1], fieldValue(kind, f, x)); });
      right += tagsHtml(x.tags);
      if (clean(x.note)) right += '<div class="scm-pair-note">' + esc(x.note) + '</div>';
      if (K.extra) right += K.extra(x);
      if (kind === 'ships' || kind === 'contacts' || kind === 'ports' || kind === 'orders') right += commentsHtml(kind + ':' + Number(x.id));
      if (kind === 'ships') {
        var ps = state.positions.filter(function (p) { return (x.imo && p.imo === x.imo) || clean(p.ship_name).toLowerCase() === clean(x.name).toLowerCase(); });
        right += '<div class="scm-block">' + esc(t('Positions · ' + ps.length, 'Позиции · ' + ps.length)) + '</div>';
        ps.forEach(function (p) { right += line(posStatusName(p.status || 'open'), [clean(p.open_place) || areaName(p.open_area), span(p.open_from, p.open_to), clean(p.company)].filter(Boolean).join(' · ')); });
      }
      right += '<div class="scm-actions">';
      if (state.removing === 'item') right += btn(t('Yes, delete', 'Да, удалить'), 'removeItem()', { primary: true, qa: 'item-remove-yes' }) + btn(t('Keep', 'Оставить'), 'askRemove(null)', { qa: 'item-remove-no' });
      else {
        if (kind === 'ships') right += btn(t('Add position', 'Добавить позицию'), 'positionFromShip()', { primary: true, qa: 'ship-position' });
        if (kind === 'contacts' && validEmail(clean(x.email))) right += btn(t('Write', 'Написать'), 'writeTo()', { primary: true, qa: 'contact-write' });
        if (K.actions) right += K.actions(x);
        right += btn(t('Edit', 'Изменить'), 'editItem()', { qa: 'item-edit' }) + btn(t('Delete', 'Удалить'), 'askRemove(\'item\')', { qa: 'item-remove' }) + btn(t('Close', 'Закрыть'), 'closeItem()', { qa: 'item-close' });
      }
      right += '</div></div>';
    } else right = '<div class="scm-pane scm-card"><div class="scm-note">' + esc(t('Open a line to see the details, or press + to add one.', 'Откройте строку, чтобы увидеть детали, или нажмите +, чтобы добавить.')) + '</div>' + (K.idle ? K.idle() : '') + '</div>';
    return frame(left, right, state.item || state.iform || state.posform ? 'opened' : 'closed');
  }
  // Suggestions for place and address fields, taken from the user's own directories.
  function datalistsHtml() {
    var h = '<datalist id="scm-dl-ports">';
    state.items.ports.forEach(function (x) { h += '<option value="' + esc(clean(x.name)) + '"></option>'; });
    h += '</datalist><datalist id="scm-dl-emails">';
    state.items.contacts.forEach(function (x) { if (clean(x.email)) h += '<option value="' + esc(clean(x.email)) + '">' + esc([clean(x.name), clean(x.company)].filter(Boolean).join(', ')) + '</option>'; });
    h += '</datalist><datalist id="scm-dl-ships">';
    state.items.ships.forEach(function (x) { h += '<option value="' + esc(clean(x.name)) + '"></option>'; });
    return h + '</datalist>';
  }
  function railHtml() {
    // The home may draw the sections in its own rail (deps.rail === false, CONTRACT v0.8): then there is no second rail here.
    if (deps.rail === false) return '';
    var h = '<div class="scm-rail" data-qa="chartering-rail">';
    RAIL.forEach(function (k) {
      var label = sectionLabel(k), icon = iconSvg(k);
      h += '<button type="button" class="scm-rail-item' + (state.section === k ? ' scm-on' : '') + '" data-qa="rail-' + k + '" title="' + esc(label) + '" onclick="SkipiChartering.go(\'' + k + '\')">'
        + '<span class="scm-rail-icon" aria-hidden="true">' + icon + '</span><span class="scm-rail-label">' + esc(label) + '</span></button>';
    });
    return h + '</div>';
  }
  // ---- letter form, settings, routes, rate statistics ---------------------------
  function settings() { return state.items.settings[0] || {}; }
  function blackList() { return String(settings().blacklist || '').split(/[,\n]/).map(function (x) { return clean(x).toLowerCase(); }).filter(Boolean); }
  function compose(mail, about, then) {
    var st = settings();
    var addr = addrOf(mail.to);
    state.compose = { addr: addr, to: addr && addr.check ? '' : clean(mail.to), cc: clean(st.cc), bcc: clean(st.bcc), subject: String(mail.subject || ''), about: clean(about),
      body: String(mail.body || '') + (clean(st.signature) ? '\n\n' + String(st.signature).replace(/\s+$/, '') : '') };
    composeThen = then || null; state.errors = {}; rerender();
  }
  // Case 904 (Montline 19.12.2026, the owner's word «кандидат открывается окном поверх; закрыл — тот же список, та же строка»):
  // a row of the matched list used to open the candidate INSTEAD of the pair — the other pane was rebuilt around it and the
  // record the broker started from was gone. The candidate now opens over the pair; a new search from it is its own button.
  function peeked() {
    var k = state.peek; if (!k) return null;
    var x = (k.kind === 'pos' ? allPositions() : allCargoes()).filter(function (r) { return r.id === k.id; })[0], base = k.kind === 'pos' ? state.cargo : state.pos;
    if (!x || !base) return null;
    // the match reads as in the row of the list: what the opened record itself lacks is said once above the list, only
    // what the candidate lacks is «to confirm» (1.17.1: the window turned the record's own gap into «to confirm»)
    var m = k.kind === 'pos' ? match(base, x) : match(x, base), own = ownGaps(k.kind === 'pos' ? m.gapC : m.gapP), side = k.kind === 'pos' ? 'p' : 'c';
    m.ask = ((k.kind === 'pos' ? m.gapP : m.gapC) || []).filter(function (g) { return own.indexOf(g) < 0; }).map(function (g) { return gapWord(side, g); });
    return { kind: k.kind, x: x, base: base, m: m };
  }
  function peekHtml() {
    var k = peeked(); if (!k || state.compose) return '';
    var pos = k.kind === 'pos', baseTitle = pos ? portsText(k.base, 'load') + ' → ' + portsText(k.base, 'discharge') : posTitle(k.base);
    return '<div class="scm-modal" data-qa="peek"><div class="scm-modal-box"><div class="scm-pane scm-card"><div class="scm-hint" data-qa="peek-for">' + esc(t('Candidate for ', 'Кандидат для: ') + baseTitle + (clean(k.base.ref) ? ' (' + clean(k.base.ref) + ')' : '')) + '</div>'
      + '<div class="scm-actions">' + btn(t('Back to the match', 'Назад к подбору'), 'peekClose()', { primary: true, qa: 'peek-close' })
      + (validEmail(clean(k.x.contact_email)) ? btn(t('Write to the publisher', 'Написать публикатору'), 'peekWrite()', { qa: 'peek-write' }) : '')
      + btn(pos ? t('New search from this ship', 'Новый поиск от этого судна') : t('New search from this cargo', 'Новый поиск от этого груза'), 'peekSearch()', { qa: 'peek-search' }) + '</div>'
      + '<div class="scm-line"><span class="scm-line-k">' + esc(t('Match', 'Совпадение')) + '</span><span data-qa="peek-match">' + matchCell(k.m) + '</span></div></div>'
      + (pos ? sharedPosHtml(k.x, true) : sharedCargoHtml(k.x, true)) + '</div></div>';
  }
  function composeHtml() {
    if (!state.compose) return '';
    return '<div class="scm-modal" data-qa="compose"><div class="scm-pane scm-card scm-modal-box"><div class="scm-title">' + esc(t('Letter', 'Письмо')) + '</div>' + addrHtml() + '<div class="scm-grid">'
      + field('compose', 'to', t('To', 'Кому'), { required: true, wide: true, list: 'emails' }) + field('compose', 'cc', t('Copy', 'Копия'), { list: 'emails' }) + field('compose', 'bcc', t('Blind copy', 'Скрытая копия'), { list: 'emails' })
      + field('compose', 'subject', t('Subject', 'Тема'), { wide: true }) + field('compose', 'body', t('Message', 'Текст'), { wide: true, area: true, rows: 14 })
      + '</div><div class="scm-hint">' + esc(t('The letter opens in your mail program; you send it from there. A copy is kept in «Mail».', 'Письмо откроется в вашей почтовой программе, отправляете вы оттуда. Копия остаётся в разделе «Почта».')) + '</div>'
      + '<div class="scm-actions">' + btn(t('Open in mail', 'Открыть в почте'), 'sendCompose()', { primary: true, qa: 'compose-send' }) + btn(t('Cancel', 'Отмена'), 'cancelCompose()', { qa: 'compose-cancel' }) + '</div></div></div>';
  }
  function settingsHtml() {
    var left = '<div class="scm-pane scm-card" data-qa="settings-form"><div class="scm-title">' + esc(t('Company and letters', 'Компания и письма')) + '</div><div class="scm-grid">'
      + field('sform', 'name', t('Company', 'Компания'), { required: true }) + field('sform', 'email', t('Your e-mail', 'Ваша почта'), { type: 'email' })
      + field('sform', 'phone', t('Phone', 'Телефон')) + field('sform', 'website', t('Website', 'Сайт'), { placeholder: 'https://' })
      + field('sform', 'address', t('Address', 'Адрес'))
      + field('sform', 'cc', t('Always copy to', 'Всегда ставить в копию'), {}) + field('sform', 'bcc', t('Always blind copy to', 'Всегда ставить в скрытую копию'), {})
      + field('sform', 'signature', t('Signature under every letter', 'Подпись под каждым письмом'), { wide: true, area: true, rows: 4 })
      + field('sform', 'blacklist', t('Black list: companies hidden from Bazar (comma separated)', 'Чёрный список: компании, скрытые с Базара (через запятую)'), { wide: true, area: true, rows: 2 })
      + field('sform', 'autotags', t('Automatic tags: one rule per line, «word = tag»', 'Автоматические теги: по правилу в строке, «слово = тег»'), { wide: true, area: true, rows: 3, placeholder: 'sulphur = bulk' })
      + '</div><div class="scm-actions">' + btn(t('Save', 'Сохранить'), 'saveSettings()', { primary: true, qa: 'settings-save' }) + '</div></div>';
    var right = '<div class="scm-pane scm-card"><div class="scm-title">' + esc(t('What this changes', 'На что это влияет')) + '</div><div class="scm-note">'
      + esc(t('The signature is added under every freight request, offer and recap. The copy addresses are put into every letter. Cargo and positions of the companies on the black list are not shown on Bazar. An automatic tag is put on a new or edited cargo when its text has the word of the rule.',
        'Подпись добавляется под каждым запросом фрахта, предложением и рекапом. Адреса копий подставляются в каждое письмо. Грузы и позиции компаний из чёрного списка на Базаре не показываются. Автоматический тег ставится на новый или изменённый груз, если в его тексте есть слово из правила.')) + '</div></div>';
    return frame(left, right, 'stack');
  }
  function portByName(name) { var out = null; state.items.ports.forEach(function (x) { if (clean(x.name).toLowerCase() === clean(name).toLowerCase()) out = x; }); return out; }
  // Great-circle distance in nautical miles; the sea route is longer.
  function miles(a, b) {
    if (!a || !b || a.lat === '' || a.lon === '' || b.lat === '' || b.lon === '' || isNaN(Number(a.lat)) || isNaN(Number(b.lat)) || isNaN(Number(a.lon)) || isNaN(Number(b.lon))) return null;
    var r = Math.PI / 180, la = Number(a.lat) * r, lb = Number(b.lat) * r, d = (Number(b.lon) - Number(a.lon)) * r;
    var x = Math.sin((lb - la) / 2), y = Math.sin(d / 2), h = x * x + Math.cos(la) * Math.cos(lb) * y * y;
    return 2 * 3440.065 * Math.asin(Math.min(1, Math.sqrt(h)));
  }
  function routeTotal() {
    var total = 0, ok = true, legs = [];
    for (var i = 1; i < state.route.length; i++) {
      var m = miles(portByName(state.route[i - 1]), portByName(state.route[i]));
      legs.push(m); if (m === null) ok = false; else total += m;
    }
    return { total: total, ok: ok && legs.length > 0, legs: legs };
  }
  function routesHtml() {
    var r = routeTotal(), h = '<div class="scm-pane scm-card" data-qa="bazar-routes"><div class="scm-note">' + esc(t('Distance is the straight great-circle line between the ports; the sea route is longer.',
      'Расстояние считается по прямой (дуге большого круга) между портами; морской путь длиннее.')) + '</div>';
    state.route.forEach(function (name, i) {
      h += '<div class="scm-route-line"><select class="scm-input" data-qa="route-port-' + i + '" onchange="SkipiChartering.routeSet(' + i + ',this.value)"><option value="">' + esc(t('— port —', '— порт —')) + '</option>';
      state.items.ports.forEach(function (x) { h += '<option value="' + esc(clean(x.name)) + '"' + (clean(x.name) === name ? ' selected' : '') + '>' + esc(clean(x.name)) + '</option>'; });
      h += '</select><span class="scm-route-leg" data-qa="route-leg-' + i + '">' + esc(i === 0 ? '' : r.legs[i - 1] === null ? (state.route[i] && state.route[i - 1] ? t('no coordinates', 'нет координат') : '') : thousands(Math.round(r.legs[i - 1])) + t(' nm', ' миль')) + '</span>'
        + (state.route.length > 2 ? '<button type="button" class="scm-link" onclick="SkipiChartering.routeRemove(' + i + ')">' + esc(t('remove', 'убрать')) + '</button>' : '') + '</div>';
    });
    h += '<div class="scm-actions">' + btn(t('Add a port', 'Добавить порт'), 'routeAdd()', { small: true, qa: 'route-add' })
      + (r.ok ? btn(t('To the calculator', 'В калькулятор'), 'routeToCalc()', { small: true, primary: true, qa: 'route-calc' }) : '') + '</div>';
    if (r.ok) h += '<div class="scm-title" data-qa="route-total">' + esc(thousands(Math.round(r.total)) + t(' nautical miles', ' морских миль')) + '</div>';
    return h + '</div>';
  }
  function rateStatsHtml(x) {
    var same = state.items.rates.filter(function (y) { return clean(y.load_port).toLowerCase() === clean(x.load_port).toLowerCase() && clean(y.discharge_port).toLowerCase() === clean(x.discharge_port).toLowerCase()
      && (y.basis || 'mt') === (x.basis || 'mt') && val(y.rate) > 0; });
    if (same.length < 2) return '';
    var v = same.map(function (y) { return val(y.rate); }), sum = v.reduce(function (a, b) { return a + b; }, 0);
    return '<div class="scm-block">' + esc(t('Same route, your records · ' + same.length, 'Тот же маршрут, ваши записи · ' + same.length)) + '</div><div data-qa="rate-stats">'
      + line(t('Average', 'Средняя'), (sum / v.length).toFixed(2)) + line(t('Lowest / highest', 'Мин. / макс.'), Math.min.apply(null, v) + ' / ' + Math.max.apply(null, v)) + '</div>';
  }
  function ordersBoardHtml() {
    var h = '<div class="scm-thead scm-tr-4">';
    KINDS.orders.cols.forEach(function (c) { h += th(ru() ? c[1] : c[0], ru() ? c[3] : c[2]); });
    h += '</div>';
    if (!state.items.orders.length) h += '<div class="scm-note" data-qa="bazar-orders-empty">' + esc(t('No time-charter orders yet. Press + to add one.', 'Ордеров на тайм-чартер пока нет. Нажмите +, чтобы добавить.')) + '</div>';
    state.items.orders.forEach(function (x) { h += kindRow('orders', x, 'board-order-' + Number(x.id), 'SkipiChartering.openOrder(' + Number(x.id) + ')', false); });
    return h;
  }
  // The working area: a list and what is opened from it. On a computer they stand side by side; on a phone one is shown at a
  // time — the list, or the opened record with a way back; Bazar's two lists are switched by a pair of buttons.
  // ---- Bazar on a phone: a title with «+», one switch, one row of controls, then dense two-column rows ----
  function isPhone() {
    try {
      if (root && root.classList && root.classList.contains('scm-mobile')) return true;
      return !!(global.matchMedia && global.matchMedia('(max-width:700px)').matches);
    } catch (e) { return false; }
  }
  function shortDay(iso) { var m = /^(\d{4})-(\d{2})-(\d{2})/.exec(String(iso || '')); return m ? m[3] + '.' + m[2] + '.' + m[1].slice(2) : ''; }
  function shortSpan(a, b) { var x = shortDay(a), y = shortDay(b); return x && y ? x + '–' + y : (x || y); }
  // How long a listing still stands: 96 hours from the moment it was listed.
  function timeLeft(c) {
    if (timedOut(c)) return t('timed out', 'срок истёк');
    var a = stamp(c.listed_at), b = stamp(nowLocal()); if (a === null || b === null) return '';
    var min = Math.max(0, Math.round((a + 96 * 3600000 - b) / 60000)), d = Math.floor(min / 1440), h = Math.floor(min % 1440 / 60);
    return d ? d + t(' d ', ' д ') + h + t(' h', ' ч') : h + t(' h ', ' ч ') + (min % 60) + t(' min', ' мин');
  }
  function tagChips(v) { return String(v || '').split(',').map(clean).filter(Boolean).slice(0, 3).map(function (x) { return '<span class="scm-tag">#' + esc(x.replace(/^#/, '')) + '</span>'; }).join(''); }
  function dot(source) { return '<i class="scm-dot scm-dot-' + esc(source || 'mine') + '" title="' + esc(sourceName(source || 'mine')) + '"></i>'; }
  function phoneCargoRow(c) {
    var mine = (c.source || 'mine') === 'mine', id = idArg(c), qid = esc(String(c.id));
    var pill = mine && !timedOut(c)
      ? '<select class="scm-pill" data-qa="m-status-' + qid + '" onclick="event.stopPropagation()" onchange="SkipiChartering.setStatus(' + id + ',this.value)">' + CARGO_STATUS.map(function (x) {
        return '<option value="' + x[0] + '"' + ((c.status || 'rfq') === x[0] ? ' selected' : '') + '>' + esc(ru() ? x[2] : x[1]) + '</option>'; }).join('') + '</select>'
      : '<span class="scm-pill">' + esc(timedOut(c) ? t('Timed out', 'Срок истёк') : cargoStatusName(c.status)) + '</span>';
    return '<div class="scm-drow' + ((circ() ? pubState(c) !== 'live' : timedOut(c)) ? ' scm-dim' : '') + (pubState(c) === 'live' ? ' scm-pub' : '') + (isFresh(c) ? ' scm-fresh' : '') + '" data-qa="board-cargo-' + qid + '" role="button" tabindex="0" onclick="SkipiChartering.open(' + id + ')">'
      + '<div class="scm-dcol"><span class="scm-dref">' + ageRing(c) + dot(c.source) + esc(clean(c.ref) || '—') + '</span><b>' + esc(clean(c.cargo_name)) + '</b><span>' + esc(qtyText(c, 40) || '—') + '</span>'
      + '<span class="scm-dsoft">' + esc(clean(c.freight_idea) ? t('Idea ', 'Идея ') + clean(c.freight_idea) : countsText(c)) + ageText(c) + '</span><span class="scm-tags">' + tagChips(c.tags) + statChips(c) + '</span></div>'
      + '<div class="scm-dcol scm-dright">' + pill + '<b>' + esc(portsText(c, 'load')) + '</b><span>' + esc('→ ' + portsText(c, 'discharge')) + '</span><span>' + esc(laycanWindows(c) ? laycanWindows(c).map(function (w) { return shortSpan(w[0], w[1]); }).join(' / ') : (c.laycan_from && !c.laycan_to ? t('from ', 'с ') : '') + shortSpan(c.laycan_from, c.laycan_to) || '—') + '</span>'
      + '<span class="scm-dsoft">' + esc(timeLeft(c)) + '</span></div></div>';
  }
  function phonePosRow(p, n) {
    var id = idArg(p), qid = esc(String(p.id));
    return '<div class="scm-drow' + ((circ() ? pubState(p) !== 'live' : posStale(p)) ? ' scm-dim' : '') + (pubState(p) === 'live' ? ' scm-pub' : '') + (isFresh(p) ? ' scm-fresh' : '') + '" data-qa="board-pos-' + qid + '" role="button" tabindex="0" onclick="SkipiChartering.openPos(' + id + ')">'
      + '<div class="scm-dcol"><span class="scm-dref">' + ageRing(p) + dot(p.source) + esc(clean(p.company) || clean(p.contact_name) || clean(p.ref) || '—') + '</span><b class="scm-dship' + (shipRating(p) ? ' scm-dship-rated' : '') + '"><span class="scm-dship-t">' + esc(posTitle(p)) + '</span>' + shipIcon(p, 'mini') + shipStars(p) + '</b>'
      + '<span>' + esc([posType(p), sizeTxt(p)].filter(Boolean).join(' · ') || '—') + '</span>'
      + '<span class="scm-dsoft">' + esc([clean(p.gear), clean(p.built)].filter(Boolean).join(' · ')) + ageText(p) + '</span><span class="scm-tags">' + tagChips(p.tags) + statChips(p)
        + (n > 1 ? '<span class="scm-chip" data-qa="ship-times-' + qid + '">' + esc(t('came ' + n + ' times, the newest shown', 'приходило ' + n + ' раз, показано последнее')) + '</span>' : '') + '</span></div>'
      + '<div class="scm-dcol scm-dright"><span class="scm-pill' + (datesOdd(p) ? ' scm-odd' : '') + '">' + esc(posStateWord(p)) + '</span><b>' + esc(clean(p.open_place) || areaName(p.open_area) || '—') + '</b>'
      + '<span>' + esc(clean(p.open_place) ? areaName(p.open_area) : '') + '</span><span>' + esc(shortSpan(p.open_from, p.open_to) || '—') + '</span><span class="scm-dsoft">' + esc(clean(p.hire_idea) ? t('Idea ', 'Идея ') + clean(p.hire_idea) : '') + '</span></div></div>';
  }
  function phoneBazarHtml(cargoes, positions) {
    var mineOnly = circ(), left = state.mside !== 'right', board = left ? 'cargo' : 'fleet', special = !mineOnly && (left ? state.btab === 'orders' : state.ftab === 'routes');
    var all = state.src.mine && state.src.received && state.src.market, one = ['mine', 'received', 'market'].filter(function (x) { return state.src[x]; });
    var show = special ? (left ? 'orders' : 'routes') : all || one.length !== 1 ? 'all' : one[0], sort = state.msort[left ? 'left' : 'right'], n = activeCount(state.flt[board]);
    function opt(v, label, cur) { return '<option value="' + v + '"' + (cur === v ? ' selected' : '') + '>' + esc(label) + '</option>'; }
    var h = '<div class="scm-ph" data-qa="bazar-phone"><div class="scm-ph-head"><span class="scm-ph-title">' + esc(mineOnly ? t('My Circulations', 'Мои рассылки') : t('Bazar', 'Базар')) + '</span>'
      + '<button type="button" class="scm-ph-add" data-qa="m-add" title="' + esc(t('Add', 'Добавить')) + '" onclick="SkipiChartering.' + (mineOnly ? 'addCirc()' : left ? (special ? 'newOrder()' : 'newCargo()') : 'newPos()') + '">+</button></div>'
      + pulseHtml() + '<div class="scm-seg">' + ['left', 'right'].map(function (x) {
        return '<button type="button" class="scm-seg-b' + ((x === 'left') === left ? ' scm-on' : '') + '" data-qa="m-side-' + x + '" onclick="SkipiChartering.side(\'' + x + '\')">' + esc(x === 'left' ? t('Cargo', 'Грузы') : t('Fleet', 'Флот')) + '</button>'; }).join('') + '</div>'
      + '<div class="scm-ctl">' + (mineOnly ? '' : '<select class="scm-ctl-b" data-qa="m-show" onchange="SkipiChartering.mshow(this.value)">' + opt('all', t('All', 'Все'), show) + opt('mine', t('Mine', 'Мои'), show)
      + (left ? opt('received', t('Received', 'Полученные'), show) : '') + opt('market', t('Market', 'Рынок'), show) + (left ? opt('orders', t('Orders', 'Ордера'), show) : opt('routes', t('Routes', 'Маршруты'), show)) + '</select>')
      + '<button type="button" class="scm-ctl-b' + (n || state.fpanel === board ? ' scm-on' : '') + '" data-qa="filter-' + board + '"' + (special ? ' disabled' : '') + ' onclick="SkipiChartering.toggleFilter(\'' + board + '\')">' + esc(t('Filter', 'Фильтр') + (n ? ' · ' + n : '')) + '</button>'
      + '<select class="scm-ctl-b" data-qa="m-sort"' + (special ? ' disabled' : '') + ' onchange="SkipiChartering.msortSet(this.value)">' + opt('new', t('Newest', 'Новые'), sort)
      + (left ? opt('laycan', t('Laycan', 'Лейкан'), sort) : opt('dwt', t('Deadweight', 'Дедвейт'), sort) + opt('open', t('Open date', 'Дата'), sort)) + '</select>'
      + '<button type="button" class="scm-ctl-b scm-ctl-i' + (state.msearch ? ' scm-on' : '') + '" data-qa="m-search" title="' + esc(t('Search', 'Поиск')) + '" onclick="SkipiChartering.msearchToggle()"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="11" cy="11" r="6.5"/><path d="M16 16l4.5 4.5"/></svg></button></div>';
    if (state.msearch) h += '<div class="scm-ctl"><input class="scm-input" data-qa="' + (left ? 'bazar-cargo-search' : 'bazar-fleet-search') + '" type="search" placeholder="' + esc(t('Search', 'Поиск')) + '" value="' + esc(left ? state.q : state.fq)
      + '" oninput="SkipiChartering.' + (left ? 'search' : 'fleetSearch') + '(this.value)"></div>';
    if (!special) h += filterPanel(board);
    h += '<div class="scm-dlist" data-qa="' + (left ? 'bazar-cargo' : 'bazar-fleet') + '">';
    if (left && special) h += ordersBoardHtml();
    else if (!left && special) h += routesHtml();
    else if (left) {
      var cs = mineOnly ? cargoes.filter(function (c) { return pubState(c) === 'live'; }).concat(cargoes.filter(function (c) { return pubState(c) !== 'live'; }))
        : byNewest(cargoes.filter(function (c) { return !timedOut(c); })).concat(byNewest(cargoes.filter(function (c) { return !!timedOut(c); })));
      if (sort === 'laycan') cs.sort(function (a, b) { return String(a.laycan_from || a.laycan_to || '9').localeCompare(String(b.laycan_from || b.laycan_to || '9')); });
      if (!cs.length) h += '<div class="scm-note" data-qa="bazar-cargo-empty">' + emptyText(clean(state.q) || n, mineOnly, mineOnly ? t('Nothing published yet. Press «Add» and your cargo goes to Bazar.', 'Пока ничего не опубликовано. Нажмите «Добавить» — груз выйдет на Базар.') : t('No cargo here yet. Press + to add one.', 'Грузов пока нет. Нажмите +, чтобы добавить.'), 'cargo') + '</div>';
      cs.forEach(function (c) { h += phoneCargoRow(c); });
    } else {
      var ps = mineOnly ? positions.filter(function (p) { return pubState(p) === 'live'; }).concat(positions.filter(function (p) { return pubState(p) !== 'live'; }))
        : byNewest(positions.filter(function (p) { return !posStale(p); })).concat(byNewest(positions.filter(posStale)));
      var times = {};   // case 657: one ship — one row on the phone too
      if (!mineOnly) ps = oneRowPerShip(ps).map(function (g) { times[g.x.id] = g.n; return g.x; });
      if (sort === 'dwt') ps.sort(function (a, b) { return num(b.dwt) - num(a.dwt); });
      if (sort === 'open') ps.sort(function (a, b) { return String(a.open_from || a.open_to || '9').localeCompare(String(b.open_from || b.open_to || '9')); });
      if (!ps.length) h += '<div class="scm-note" data-qa="bazar-fleet-empty">' + emptyText(clean(state.fq) || n, mineOnly, mineOnly ? t('Nothing published yet. Press «Add» and your open ship goes to Bazar.', 'Пока ничего не опубликовано. Нажмите «Добавить» — открытое судно выйдет на Базар.') : t('No open positions yet. Press + to add a ship that is open.', 'Открытых позиций пока нет. Нажмите +, чтобы добавить открытое судно.'), 'fleet') + '</div>';
      ps.forEach(function (p) { h += phonePosRow(p, times[p.id]); });
    }
    return h + '</div></div>';
  }
  function splitShare() { return state.split || 11 / 24; }
  function splitStyle() { return state.split ? ' style="--scm-l:' + (state.split * 24).toFixed(3) + 'fr;--scm-r:' + ((1 - state.split) * 24).toFixed(3) + 'fr"' : ''; }
  // While the bar moves, only the two widths change: the lists, the open record, the filters and the scroll stay as they are.
  function splitSet(box, share, bar) {
    share = Math.min(SPLIT_MAX, Math.max(SPLIT_MIN, share));
    state.split = share;
    if (box && box.style && typeof box.style.setProperty === 'function') { box.style.setProperty('--scm-l', (share * 24).toFixed(3) + 'fr'); box.style.setProperty('--scm-r', ((1 - share) * 24).toFixed(3) + 'fr'); }
    if (bar && typeof bar.setAttribute === 'function') bar.setAttribute('aria-valuenow', String(Math.round(share * 100)));
  }
  // v1.20 (case 886): «Map / List переключает содержимое панели подбора». The module has no map: in «Map» it leaves a place in the
  // panel of matches and hands the home that place with the opened record and the same matches the list would show.
  function suitMapCan() { return typeof deps.mapInto === 'function' && !isPhone(); }
  function suitViewSwitch() {
    if (!suitMapCan()) return '';
    return '<span class="scm-seg" data-qa="suit-view">' + [['list', t('List', 'Список')], ['map', t('Map', 'Карта')]].map(function (o) {
      return '<button type="button" class="scm-seg-b' + (state.suitView === o[0] ? ' scm-on' : '') + '" data-qa="suit-view-' + o[0] + '" aria-pressed="' + (state.suitView === o[0]) + '" onclick="SkipiChartering.suitView(\'' + o[0] + '\')">' + esc(o[1]) + '</button>'; }).join('') + '</span>';
  }
  function suitOnMap() { return suitMapCan() && state.suitView === 'map'; }
  // kind — what is open ('cargo' or 'pos'); rows — the list as it stands now (search, filters, «whole market» included)
  function suitMapHtml(kind, rows) {
    var fit = rows.filter(function (r) { return r.m && r.m.fit; });
    state.mapAsk = { kind: kind, own: kind === 'cargo' ? state.cargo : state.pos, ids: fit.map(function (r) { return String(r.x.id); }) };
    // task 149: «54 matches on the map» counted every match, on the map or not; the map itself says how many stand on it and
    // how many have no known port, so the line above it is gone
    return ''
      + '<div class="scm-suit-map" data-qa="suit-map-' + (kind === 'cargo' ? 'fleet' : 'cargo') + '" data-scm-map="1"></div>';
  }
  function placeMap() {
    var ask = state.mapAsk; state.mapAsk = null;
    if (!ask || !root || typeof root.querySelector !== 'function') return;
    var slot = root.querySelector('[data-scm-map]');
    if (!slot) return;
    var open = function (kind, id) { moduleApi.peek(kind === 'cargo' ? 'cargo' : 'pos', id); };
    try { deps.mapInto(slot, { kind: ask.kind, own: ask.own, ids: ask.ids, open: open }); } catch (e) { /* the home's own business */ }
  }
  function frame(left, right, mode) {
    var two = mode === 'two', opened = two ? !!(state.cargo || state.form || state.pos || state.posform || state.pform) : mode === 'opened', bar = '';
    // Case 889 (owner 19.12.2026): on a phone an opened ship lay under the whole list of suitable cargoes (8–47 screens down).
    // The opened record and its actions come first on either side; the bar keeps a way down to the matched list.
    var record = two && !state.form && !state.posform && !state.pform ? (state.cargo ? 'cargo' : state.pos ? 'pos' : '') : '';
    if (opened) bar = '<button type="button" class="scm-mback" data-qa="m-back" onclick="SkipiChartering.back()">‹ ' + esc(t('Back to the list', 'Назад к списку')) + '</button>'
      + (record && !sharedGone(state.cargo) ? '<button type="button" class="scm-mback" data-qa="m-suit" onclick="SkipiChartering.toSuit()">' + esc(record === 'pos' ? t('Suitable cargo', 'Подходящие грузы') : t('Suitable fleet', 'Подходящий флот')) + ' ↓</button>' : '');
    else if (two) bar = ['left', 'right'].map(function (x) {
      return '<button type="button" class="scm-mside' + (state.mside === x ? ' scm-on' : '') + '" data-qa="m-side-' + x + '" onclick="SkipiChartering.side(\'' + x + '\')">' + esc(x === 'left' ? t('Cargo', 'Грузы') : t('Fleet', 'Флот')) + '</button>'; }).join('');
    // v1.20 (case 886): a bar between the halves moves the border; on a phone the halves stand one under the other and it is not drawn
    var split = isPhone() ? '' : '<div class="scm-split" role="separator" aria-orientation="vertical" tabindex="0" data-qa="split" aria-label="' + esc(t('Move the border between the panels', 'Сдвинуть границу между панелями'))
      + '" aria-valuemin="' + SPLIT_MIN * 100 + '" aria-valuemax="' + SPLIT_MAX * 100 + '" aria-valuenow="' + Math.round(splitShare() * 100) + '" title="' + esc(t('Drag to give one side more room; double-click returns the usual width', 'Потяните, чтобы дать одной стороне больше места; двойной щелчок возвращает обычную ширину'))
      + '" onpointerdown="SkipiChartering.splitDown(event)" onkeydown="SkipiChartering.splitKey(event)" ondblclick="SkipiChartering.splitReset()"></div>';
    return '<div class="scm-halves scm-m-' + (two ? (opened ? 'both' : state.mside) : mode) + (record === 'pos' ? ' scm-m-pos' : '') + '"' + splitStyle() + '>' + (bar ? '<div class="scm-mbar">' + bar + '</div>' : '')
      + '<div class="scm-half scm-h1">' + left + '</div>' + split + '<div class="scm-half scm-h2">' + right + '</div></div>';
  }
  function html() {
    var body, intro = '<div class="scm-title">' + esc(t('My cargoes', 'Мои грузы')) + '</div>';
    if (state.view === 'loading') body = '<div class="scm-pane"><div class="scm-note">' + esc(t('Loading…', 'Загружаю…')) + '</div></div>';
    else if (state.view === 'signin') body = '<div class="scm-pane" data-qa="chartering-signin">' + intro + '<div class="scm-note">' + esc(t('Sign in to your Skipi account to open your cargo book.', 'Войдите в аккаунт Skipi, чтобы открыть книгу грузов.')) + '</div></div>';
    else if (state.view === 'offline') body = '<div class="scm-pane" data-qa="chartering-offline">' + intro + '<div class="scm-note">' + esc(t('The cargo book is not available right now. Check the connection.', 'Книга грузов сейчас недоступна. Проверьте связь.')) + '</div>'
      + '<div class="scm-actions">' + btn(t('Try again', 'Повторить'), 'reload()', { qa: 'chartering-retry' }) + '</div></div>';
    else {
      var right = state.pform ? pairFormHtml() : state.form ? cargoFormHtml() : state.cargo ? cargoHtml()
        : bookStatsHtml();
      var titles = { bazar: t('Bazar', 'Базар'), book: t('Cargo', 'Грузы'), circ: t('My Circulations', 'Мои рассылки'), settings: t('Settings', 'Настройки') };
      KIND_ORDER.forEach(function (k) { titles[k] = ru() ? KINDS[k].ru : KINDS[k].en; });
      body = '<div class="scm-shell' + (deps.rail === false ? ' scm-norail' : '') + '">' + railHtml() + '<div class="scm-main"><div class="scm-top" data-qa="chartering-title">' + esc(titles[state.section]) + '</div>' + datalistsHtml()
        + (state.section === 'bazar' || state.section === 'circ' ? bazarHtml() : kindOf() ? itemsHtml() : state.section === 'settings' ? settingsHtml() : frame(listHtml(), right, state.pform || state.form || state.cargo ? 'opened' : 'closed'))
        + '</div>' + offerFormHtml() + peekHtml() + composeHtml() + wizChoiceHtml() + '</div>';
    }
    return '<div class="scm-wrap" data-qa="chartering-module">' + body + '</div>';
  }
  function rerender() { if (root && root.isConnected !== false) { state.mapAsk = null; root.innerHTML = html(); placeMap(); placeFragment(); } }

  // v1.5.1 (owner 06.12.2026: «в порт погрузки и выгрузки нужно добавить валидные ограничения (draft, air draft)»): metres, a plain
  // number within what a port can have — [field, the largest value, an example].
  var PORT_LIMITS = [['load_draft', 25, '9.5'], ['load_air_draft', 80, '40'], ['discharge_draft', 25, '9.5'], ['discharge_air_draft', 80, '40']];
  function portLimit(v, max) { var x = clean(v).replace(',', '.'); return /^\d{1,2}(\.\d{1,2})?$/.test(x) && Number(x) >= 1 && Number(x) <= max; }
  function limitsText(c, side) {
    var d = clean(c[side + '_draft']), a = clean(c[side + '_air_draft']), o = clean(c[side + '_restrictions']);
    return [d ? t('draft up to ', 'осадка до ') + d + ' m' : '', a ? t('air draft up to ', 'надводный габарит до ') + a + ' m' : '', o].filter(Boolean).join(', ');
  }
  // v1.5.2 (owner 06.12.2026: «предлагаем чекбокс ограничений. Draft, Air Draft, Other restrictions… поле ввода числа доступно,
  // если в чек листе пользователь указал чек боксом на наличие такого ограничения»): a checklist; the value is asked only
  // for a ticked restriction; unticking clears it.
  var LIMIT_KINDS = [['draft', 'Draft', 'Осадка', 'm', '9.5'], ['air_draft', 'Air draft', 'Надводный габарит', 'm', '40'], ['restrictions', 'Other restrictions', 'Другие ограничения', '', '']];
  function limitOn(key) { return !!(state.limits[key] || clean((state.form || {})[key])); }
  function limitsHtml(side) {
    var f = state.form || {}, h = '<div class="scm-field scm-wide"><span class="scm-label">' + esc(side === 'load' ? t('Restrictions at the loading port', 'Ограничения в порту погрузки') : t('Restrictions at the discharging port', 'Ограничения в порту выгрузки')) + '</span><div class="scm-limits" data-qa="limits-' + side + '">';
    LIMIT_KINDS.forEach(function (k) {
      var key = side + '_' + k[0], on = limitOn(key), err = state.errors[key];
      h += '<div class="scm-limit"><label class="scm-check"><input type="checkbox" data-qa="limit-' + key + '"' + (on ? ' checked' : '') + ' onchange="SkipiChartering.toggleLimit(\'' + key + '\')"> ' + esc(t(k[1], k[2])) + '</label>';
      if (on) h += '<input class="scm-input scm-limit-value' + (k[3] ? '' : ' scm-limit-text') + '" data-qa="scm-form-' + key + '" type="text" autocomplete="off" placeholder="' + esc(k[3] ? t('metres, e.g. ', 'метры, например ') + k[4] : t('in your words', 'своими словами')) + '" value="' + esc(f[key]) + '" oninput="SkipiChartering.set(\'form\',\'' + key + '\',this.value)">' + (k[3] ? '<span class="scm-limit-unit">m</span>' : '');
      if (err) h += '<div class="scm-err" data-qa="scm-form-' + key + '-error">' + esc(err) + '</div>';
      h += '</div>';
    });
    return h + '</div></div>';
  }
  // v1.19 (case 752): what the second port means — «or» (either of the two) or «then» (both, in turn); «or» until the person says «then».
  function port2ModeHtml(side) {
    var mode = clean((state.form || {})[side + '_port2_mode']) || 'or';
    return '<div class="scm-field"><span class="scm-label">' + esc(t('The second port is', 'Второй порт —')) + '</span><span class="scm-seg" data-qa="port2-mode-' + side + '">'
      + [['or', t('or (either)', 'или (на выбор)')], ['then', t('then (both, in turn)', 'затем (оба по очереди)')]].map(function (o) {
        return '<button type="button" class="scm-seg-b' + (mode === o[0] ? ' scm-on' : '') + '" data-qa="port2-mode-' + side + '-' + o[0] + '" aria-pressed="' + (mode === o[0]) + '" onclick="SkipiChartering.port2Mode(\'' + side + '\',\'' + o[0] + '\')">' + esc(o[1]) + '</button>'; }).join('') + '</span></div>';
  }
  // v1.5.2: one more port on a side — asked for by a link, shown once it is asked for or filled.
  function secondPortHtml(side) {
    var key = side + '_port2';
    if (state.limits[key] || clean((state.form || {})[key])) return field('form', key, side === 'load' ? t('Second port / place of loading', 'Второй порт / место погрузки') : t('Second port / place of discharging', 'Второй порт / место выгрузки'), { list: 'ports' }) + port2ModeHtml(side);
    return '<div class="scm-field"><span class="scm-label">&nbsp;</span><button type="button" class="scm-link scm-port2" data-qa="add-' + key + '" onclick="SkipiChartering.toggleLimit(\'' + key + '\')">+ ' + esc(side === 'load' ? t('Add a second loading port', 'Добавить второй порт погрузки') : t('Add a second discharging port', 'Добавить второй порт выгрузки')) + '</button></div>';
  }
  function pick(src, keys) { var o = {}; keys.forEach(function (k) { o[k] = src[k] == null ? '' : String(src[k]); }); return o; }
  function cargoErrors(f) {
    var e = {}, need = t('Required.', 'Обязательное поле.');
    if (!clean(f.load_port)) e.load_port = need;
    if (!clean(f.discharge_port)) e.discharge_port = need;
    if (!clean(f.cargo_name)) e.cargo_name = need;
    if (!f.id && !clean(f.source)) e.source = t('Choose where the cargo came from.', 'Выберите, откуда груз.');
    if (f.laycan_from && f.laycan_to && f.laycan_to < f.laycan_from) e.laycan_to = t('Earlier than the first date.', 'Раньше первой даты.');
    if (num(f.qty_min) && num(f.qty_max) && num(f.qty_max) < num(f.qty_min)) e.qty_max = t('Less than the first figure.', 'Меньше первого числа.');
    if (clean(f.contact_email) && !validEmail(clean(f.contact_email))) e.contact_email = t('Check the address.', 'Проверьте адрес.');
    PORT_LIMITS.forEach(function (x) { if ((clean(f[x[0]]) || state.limits[x[0]]) && !portLimit(f[x[0]], x[1])) e[x[0]] = t('Metres as a number from 1 to ' + x[1] + ', for example ' + x[2] + '.', 'Метры числом от 1 до ' + x[1] + ', например ' + x[2] + '.'); });
    ['load_restrictions', 'discharge_restrictions'].forEach(function (k) { if (state.limits[k] && !clean(f[k])) e[k] = t('Write the restriction or untick it.', 'Напишите ограничение или снимите отметку.'); });
    return e;
  }
  function pairErrors(f) {
    var e = {};
    if (!clean(f.ship_name)) e.ship_name = t('Required.', 'Обязательное поле.');
    if (clean(f.imo) && !validImo(clean(f.imo))) e.imo = t('This is not a valid IMO number — check the digits.', 'Такого номера ИМО не бывает — проверьте цифры.');
    if (clean(f.contact_email) && !validEmail(clean(f.contact_email))) e.contact_email = t('Check the address.', 'Проверьте адрес.');
    if (f.open_from && f.open_to && f.open_to < f.open_from) e.open_to = t('Earlier than the first date.', 'Раньше первой даты.');
    return e;
  }
  function termRow(id, key) {
    var p = findPair(id); if (!p || !TERM_KEYS.some(function (k) { return k[0] === key; })) return null;
    if (!state.tform || state.tform.pair !== id) state.tform = { pair: id, rows: termsOf(p) };
    return state.tform.rows[key] || (state.tform.rows[key] = { v: '', s: 'open' });
  }
  function findPair(id) { for (var i = 0; i < state.pairs.length; i++) if (state.pairs[i].id === id) return state.pairs[i]; return null; }

  var moduleApi = {
    version: VERSION,
    validImo: validImo,
    requestMail: requestMail,
    offerMail: offerMail,
    match: match, gearState: gearState, passPos: passPos, shipKey: shipKey,
    passCargo: passCargo,
    matchOrder: matchOrder,
    intakeOf: intakeOf, portsText: portsText,
    portOf: portOf,
    calcResult: calcResult,
    recapText: recapText,
    circularMail: circularMail,
    mount: function (container, d) {
      root = container; deps = d || {}; state.dense = denseLoad(); state.split = splitLoad(); state.suitView = suitViewLoad();
      if (state.view !== 'ready') state.view = 'loading';
      rerender(); load(); watchMarket(); watchPulse();
      // v1.10 (case 796): what came while the person was typing is drawn when the field is left, not in the middle of input
      if (root && typeof root.addEventListener === 'function' && !root.scmDrawOnLeave) {
        root.scmDrawOnLeave = true;
        root.addEventListener('focusout', function () { setTimeout(function () { if (state.pendingDraw && !typing()) { state.pendingDraw = false; redrawInPlace(); } }, 0); });
      }
    },
    // v1.10 (case 796): the line of events stops on demand and while the pointer is over it; a click opens the record
    tickerPause: function () { state.evPause = !state.evPause; drawPulse(); },
    tickerHold: function (on) { state.evHold = !!on; },
    openEvent: function (i) {
      var e = state.events[Number(i)]; if (!e) return;
      var c = state.market.cargoes.filter(function (x) { return x.id === e.id; })[0], p = !c && allPositions().filter(function (x) { return x.id === e.id; })[0];
      if (state.section !== 'bazar') moduleApi.go('bazar');
      if (c) moduleApi.open(c.id); else if (p) moduleApi.openPos(p.id);
      else toast(t('This record is no longer on the market.', 'Этой записи уже нет на рынке.'), 'info');
    },
    refreshMarket: function () { loadMarket(true); },
    reload: function () { state.view = 'loading'; rerender(); load(); },
    search: function (v) { state.q = String(v || '').slice(0, 80); rerender(); var el = root && root.querySelector && root.querySelector('[data-qa="cargo-search"],[data-qa="bazar-cargo-search"]'); if (el) { el.focus(); try { el.setSelectionRange(state.q.length, state.q.length); } catch (e) { /* not a text field */ } } },
    showArchive: function (on) { state.archive = !!on; rerender(); },
    fromDb: function (kind) {
      var f = state[kind], v = deps.vessels;
      if (!f || !v || ['iform', 'posform', 'pform'].indexOf(kind) < 0 || (kind === 'iform' && state.section !== 'ships') || state.busy) return;
      var imo = clean(f.imo), name = clean(kind === 'iform' ? f.name : f.ship_name), ask;
      if (validImo(imo) && typeof v.lookup === 'function') ask = Promise.resolve().then(function () { return v.lookup(imo); }).then(function (r) { return r ? [r] : []; });
      else if (name.length >= 3 && typeof v.search === 'function') ask = Promise.resolve().then(function () { return v.search(name); }).then(function (r) { return (r && r.vessels) || []; });
      else { toast(t('Enter the IMO number or at least three letters of the name first.', 'Сначала введите номер ИМО или хотя бы три буквы названия.'), 'warn'); return; }
      state.busy = true; rerender();
      ask.then(function (list) {
        state.busy = false;
        if (!list.length) { state.vpick = null; toast(t('Not found in the ship database. Fill in by hand.', 'В базе судов не найдено. Заполните вручную.'), 'info'); }
        else if (list.length === 1) applyVessel(kind, list[0]);
        else state.vpick = { kind: kind, list: list.slice(0, 8) };
        rerender();
      }, function (err) { state.busy = false; fail(err); rerender(); });
    },
    pickVessel: function (i) { var p = state.vpick; if (!p || !p.list[i]) return; applyVessel(p.kind, p.list[i]); rerender(); },
    // Phone layout: which of Bazar's two lists is shown, and the way back from an opened record or a form.
    side: function (x) { if (x === 'left' || x === 'right') { state.mside = x; state.fpanel = null; state.fltform = null; rerender(); } },
    // Phone Bazar: what the list shows, its order, the search line, the status of an own cargo changed in the list.
    mshow: function (v) {
      var left = state.mside !== 'right';
      if (v === 'orders' && left) state.btab = 'orders';
      else if (v === 'routes' && !left) state.ftab = 'routes';
      else if (['all', 'mine', 'received', 'market'].indexOf(v) >= 0) {
        if (left) state.btab = 'cargo'; else state.ftab = 'fleet';
        ['mine', 'received', 'market'].forEach(function (x) { state.src[x] = v === 'all' || v === x; });
      }
      state.fpanel = null; state.fltform = null; rerender(); freshenMarket();
    },
    msortSet: function (v) { var k = state.mside !== 'right' ? 'left' : 'right'; if ((k === 'left' ? ['new', 'laycan'] : ['new', 'dwt', 'open']).indexOf(v) >= 0) { state.msort[k] = v; rerender(); } },
    msearchToggle: function () { state.msearch = !state.msearch; if (!state.msearch) { state.q = ''; state.fq = ''; } rerender(); },
    setStatus: function (id, status) {
      if (!CARGO_STATUS.some(function (x) { return x[0] === status; })) return;
      call('saveCargo', [{ id: id, status: status }], function (res) { if (res.cargo) state.cargoes = state.cargoes.map(function (c) { return c.id === res.cargo.id ? res.cargo : c; }); });
    },
    back: function () {
      if (state.peek) { state.peek = null; rerender(); return; }
      if (state.form || state.pform || state.posform || state.iform) { state.wiz = null; state.form = null; state.pform = null; state.posform = null; state.iform = null; state.vpick = null; }
      else if (state.cargo) { state.cargo = null; state.pairs = []; }
      else if (state.pos) state.pos = null;
      else if (state.item) state.item = null;
      state.removing = null; state.errors = {}; rerender();
    },
    intermodalResult: intermodalResult,
    voyagePlan: voyagePlan,
    hireMail: hireMail,
    pipe: function (v) { state.pipe = ['requested', 'quoted', 'firm', 'subs', 'fixed', 'starred'].indexOf(v) >= 0 ? v : ''; rerender(); },
    star: function () { var c = state.cargo; if (!c) return; call('saveCargo', [{ id: c.id, starred: c.starred ? '' : '1' }], take); },
    commentDraft: function (about, v) { state.cdraft[about] = String(v || '').slice(0, 500); },
    addComment: function (about) {
      if (!/^(cargo|pos|ships|contacts|ports|orders):\d+$/.test(String(about))) return;
      var text = clean(state.cdraft[about]);
      if (!text) { toast(t('Write the comment first.', 'Сначала напишите комментарий.'), 'warn'); return; }
      call('saveItem', ['comments', { name: text, about: about, date: nowLocal().slice(0, 10) }], function (res) { state.items.comments = res.items || state.items.comments; delete state.cdraft[about]; });
    },
    removeComment: function (id) { call('removeItem', ['comments', id], function (res) { state.items.comments = res.items || []; }); },
    cancelOffer: function () { state.oform = null; state.errors = {}; rerender(); },
    sendOffer: function () {
      var f = state.oform; if (!f) return;
      var p = null, c = null, o = null;
      if (f.kind === 'hire') {
        allPositions().forEach(function (x) { if (x.id === f.target) p = x; }); o = state.item;
        if (state.section !== 'orders' || !o || !p) { state.oform = null; rerender(); return; }
        state.oform = null; compose(hireMail(o, p, f), clean(o.name));
      } else {
        p = state.pos; allCargoes().forEach(function (x) { if (x.id === f.target) c = x; });
        if (!p || !c) { state.oform = null; rerender(); return; }
        state.oform = null; compose(offerMail(c, p, f), clean(c.ref));
      }
    },
    set: function (kind, key, v) { if (state[kind]) { state[kind][key] = String(v == null ? '' : v); delete state.errors[key]; if (kind === 'form' || kind === 'posform') state.touched = state[kind]; } },
    open: function (id) {
      if (keepForm()) return;
      state.form = null; state.pform = null; state.posform = null; state.pos = null; state.removing = null;
      if (typeof id === 'string') { state.market.cargoes.forEach(function (c) { if (c.id === id) { state.cargo = c; state.pairs = []; } }); noteSeen(state.cargo); rerender(); return; }
      call('get', [id], take);
    },
    // A market record: write to who published it, or copy it into the account's own records (the form opens filled, to check and save).
    contactShared: function () { var c = state.cargo && state.cargo.shared ? state.cargo : null, p = !c && state.pos && state.pos.shared ? state.pos : null; if (sharedGone(c)) return; if (c || p) join('contact', c ? 'cargo' : 'pos', c || p); },
    writeShared: function () { var x = state.cargo && state.cargo.shared ? state.cargo : state.pos && state.pos.shared ? state.pos : null; if (sharedGone(x)) return; if (x) noteContact(x); if (x) compose({ to: clean(x.contact_email), subject: sharedSubject(x, x === state.cargo) }, clean(x.ref)); },
    copyShared: function () {
      var c = state.cargo && state.cargo.shared ? state.cargo : null, p = !c && state.pos && state.pos.shared ? state.pos : null;
      if ((c || p) && join('copy', c ? 'cargo' : 'pos', c || p)) return;
      var from = function (x) { return t('From the Skipi market', 'С рынка Skipi') + (clean(x.ref) ? ' ' + clean(x.ref) : '') + (publisher(x) ? '; ' + publisher(x) : ''); };
      if (c) {
        state.form = pick(c, CARGO_FIELDS); state.form.source = 'market'; state.form.status = 'rfq'; state.form.unit = c.unit === 'm3' ? 'm3' : 'mt'; state.form.account = clean(c.account) || clean(c.contact_name);
        state.form.note = from(c); state.cargo = null; state.pairs = [];
      } else if (p) {
        state.posform = pick(p, POS_FIELDS); state.posform.source = 'market'; state.posform.status = 'open'; state.posform.company = clean(p.company) || clean(p.contact_name); state.posform.note = from(p); state.pos = null;
      } else return;
      state.errors = {}; rerender();
    },
    close: function () { state.cargo = null; state.pairs = []; state.removing = null; rerender(); },
    cancel: function () { state.wiz = null; state.form = null; state.pform = null; state.posform = null; state.vpick = null; state.errors = {}; rerender(); },
    go: function (section) {
      if (section !== 'bazar' && section !== 'book' && section !== 'circ' && section !== 'settings' && KIND_ORDER.indexOf(section) < 0) return;
      if (section !== state.section && keepForm()) return;
      state.sform = section === 'settings' ? pick(settings(), SETTINGS_FIELDS) : null;
      state.compose = null; composeThen = null; state.oform = null;
      // Case 659: an open cargo belongs to its section — «My Circulations» never shows a card opened in Bazar,
      // and back in Bazar the card is where it was.
      if (state.section !== section) {
        state.opened[state.section] = { cargo: state.cargo, pairs: state.pairs };
        var back = state.opened[section] || {};
        state.cargo = back.cargo || null; state.pairs = back.pairs || [];
      }
      state.section = section; state.wiz = null; state.form = null; state.pform = null; state.posform = null; state.pos = null; state.removing = null; state.errors = {};
      state.item = null; state.iform = null; state.iq = ''; state.fpanel = null; state.fltform = null; rerender();
      if (section === 'bazar') freshenMarket();
      if (section === 'bazar' || section === 'circ') loadPulse();
      if (section === 'circ') loadStats();
      if (typeof deps.onSection === 'function') { try { deps.onSection(section); } catch (e) { /* the home's own business */ } }
    },
    // For a home that draws the sections in its own rail: the list in order, with labels in the current language and the marks.
    sections: function () { return RAIL.map(function (k) { return { id: k, label: sectionLabel(k), icon: iconSvg(k), active: state.section === k }; }); },
    section: function () { return state.section; },
    itemSearch: function (v) { state.iq = String(v || '').slice(0, 80); rerender(); var el = root && root.querySelector && root.querySelector('[data-qa="items-search"]'); if (el) { el.focus(); try { el.setSelectionRange(state.iq.length, state.iq.length); } catch (e) { /* not a text field */ } } },
    openItem: function (id) {
      var K = kindOf(); if (!K) return;
      state.items[state.section].forEach(function (x) { if (x.id === id) state.item = x; });
      state.iform = null; state.posform = null; state.removing = null; rerender();
    },
    closeItem: function () { state.item = null; state.removing = null; rerender(); },
    newItem: function () { var K = kindOf(); if (!K) return; if (state.section === 'mails') { compose({}, ''); return; } state.iform = pick({}, K.fields.map(function (f) { return f[0]; })); state.posform = null; state.errors = {}; rerender(); },
    editItem: function () { var K = kindOf(); if (!K || !state.item) return; state.iform = pick(state.item, K.fields.map(function (f) { return f[0]; })); state.iform.id = state.item.id; state.errors = {}; rerender(); },
    saveItem: function () {
      var K = kindOf(), f = state.iform, kind = state.section; if (!K || !f) return;
      var e = {};
      K.fields.forEach(function (d) {
        var v = clean(f[d[0]]);
        if (d[3].required && !v) e[d[0]] = t('Required.', 'Обязательное поле.');
        else if (d[3].type === 'email' && v && !validEmail(v)) e[d[0]] = t('Check the address.', 'Проверьте адрес.');
        else if (d[0] === 'imo' && v && !validImo(v)) e[d[0]] = t('This is not a valid IMO number — check the digits.', 'Такого номера ИМО не бывает — проверьте цифры.');
      });
      state.errors = e;
      if (Object.keys(e).length) { rerender(); return; }
      var body = pick(f, K.fields.map(function (d) { return d[0]; })); if (f.id) body.id = f.id;
      call('saveItem', [kind, body], function (res) { state.items[kind] = res.items || state.items[kind]; state.item = res.item || null; state.iform = null; });
    },
    removeItem: function () {
      var kind = state.section; if (!KINDS[kind] || !state.item) return;
      call('removeItem', [kind, state.item.id], function (res) { state.items[kind] = res.items || []; state.item = null; state.removing = null; });
    },
    recalc: function () { rerender(); },
    // ---- negotiation
    history: function (id) { state.hist = state.hist === id ? null : id; state.eform = null; state.tform = null; state.errors = {}; rerender(); },
    newEvent: function (id) { state.hist = id; state.eform = { pair: id, kind: 'quotation', rate: '', valid_until: '', subjects: '', subjects_until: '', note: '' }; state.errors = {}; rerender(); },
    cancelEvent: function () { state.eform = null; state.errors = {}; rerender(); },
    saveEvent: function () {
      var f = state.eform; if (!f || !state.cargo) return;
      var e = {};
      if ((f.kind === 'quotation' || f.kind === 'counter' || f.kind === 'firm') && !clean(f.rate)) e.rate = t('Enter the rate.', 'Укажите ставку.');
      if (f.kind === 'subjects' && !clean(f.subjects)) e.subjects = t('Say which subjects.', 'Укажите, какие сабжекты.');
      if (f.kind === 'note' && !clean(f.note)) e.note = t('Write the note.', 'Напишите заметку.');
      state.errors = e;
      if (Object.keys(e).length) { rerender(); return; }
      // An offer stands for 24 hours and subjects are to be lifted within 24 hours, unless another time is set.
      var offer = f.kind === 'quotation' || f.kind === 'counter' || f.kind === 'firm', subs = f.kind === 'subjects' || f.kind === 'extended';
      call('addEvent', [state.cargo.id, f.pair, { kind: f.kind, rate: clean(f.rate), valid_until: offer ? (f.valid_until || addHours(nowLocal(), 24)) : '', subjects: clean(f.subjects),
        subjects_until: subs ? (f.subjects_until || addHours(nowLocal(), 24)) : '', note: String(f.note || '').trim() }],
        function (res) { take(res); state.eform = null; });
    },
    quickEvent: function (id, kind) {
      if (!state.cargo || ['extended', 'cancelled', 'relaunch'].indexOf(kind) < 0) return;
      // An extension runs from the current deadline, or from now if that has already passed.
      var p = findPair(id), last = '', now = nowLocal();
      ((p && p.events) || []).forEach(function (e) { if (e.subjects_until) last = e.subjects_until; });
      call('addEvent', [state.cargo.id, id, { kind: kind, subjects_until: kind === 'extended' ? addHours(last > now ? last : now, 24) : '' }], take);
    },
    termSet: function (id, key, v) { var r = termRow(id, key); if (r) r.v = String(v == null ? '' : v).slice(0, 300); },
    termState: function (id, key, v) { var r = termRow(id, key); if (r && ['open', 'agreed', 'declined'].indexOf(v) >= 0) r.s = v; },
    saveTerms: function (id) {
      var p = findPair(id); if (!p || !state.cargo) return;
      var rows = state.tform && state.tform.pair === id ? state.tform.rows : termsOf(p), out = {};
      TERM_KEYS.forEach(function (k) { var r = rows[k[0]]; if (r && clean(r.v)) out[k[0]] = { v: clean(r.v), s: r.s || 'open' }; });
      call('savePair', [state.cargo.id, { id: id, terms_table: JSON.stringify(out) }], function (res) { take(res); state.tform = null; });
    },
    // v1.5.2: a restriction of a port (or its second port) is ticked on or off; off clears what was typed
    toggleLimit: function (key) {
      if (!state.form || !/^(load|discharge)_(draft|air_draft|restrictions|port2)$/.test(key)) return;
      var on = !(state.limits[key] || clean(state.form[key]));
      state.limits[key] = on; if (!on) state.form[key] = ''; delete state.errors[key];
      if (/_port2$/.test(key)) state.form[key + '_mode'] = on ? (clean(state.form[key + '_mode']) || 'or') : '';   // v1.19 (case 752)
      rerender();
    },
    // v1.19 (case 752): the second port of a side is «or» (either) or «then» (both, in turn)
    port2Mode: function (side, mode) {
      if (!state.form || (side !== 'load' && side !== 'discharge') || (mode !== 'or' && mode !== 'then')) return;
      state.form[side + '_port2_mode'] = mode; rerender();
    },
    toggleCheck: function (kind, key, code) {
      var f = state[kind]; if (!f) return;
      var list = String(f[key] || '').split(',').filter(Boolean), i = list.indexOf(code);
      if (i >= 0) list.splice(i, 1); else if (FIT.some(function (x) { return x[0] === code; })) list.push(code);
      f[key] = list.join(',');
    },
    // Case 332 (Montline, owner 10.12.2026): the words stay with the cargo as written; a year the words did not give is said aloud.
    laycanWords: function (v) {
      if (!state.form) return;
      var words = clean(v).slice(0, 120), r = parseLaycan(v);
      state.form.laycan_note = words;
      // case 332: dates the words gave leave with the words; a date changed by hand since then stays
      var given = state.wordsDates; state.wordsDates = null;
      if ((!words || spotWords(words) || yearOpen(words)) && given && state.form.laycan_from === given.from && state.form.laycan_to === given.to) { state.form.laycan_from = ''; state.form.laycan_to = ''; }
      if (spotWords(words)) { toast(t('Spot — no dates are set and the word stays with the cargo. The match takes the next 10 days as its window.', 'Spot — даты не ставятся, слово сохранено при грузе. Подбор берёт ближайшие 10 дней.'), 'info'); rerender(); return; }
      if (yearOpen(words)) { toast(t('The year is not confirmed — the dates are left empty and the words stay with the cargo.', 'Год не подтверждён — даты оставлены пустыми, слова сохранены при грузе.'), 'warn'); rerender(); return; }
      // case 332 (Montline 24.12.2026): the month alone is a stated laycan without dates — its ends are not invented
      if (!r && monthOnly(words)) { toast(t('Only the month is given — the dates are left empty and the words stay with the cargo. In the match the month is to be compared by hand.', 'Указан только месяц — даты оставлены пустыми, слова сохранены при грузе. В подборе месяц сверяется вручную.'), 'info'); rerender(); return; }
      if (!r) { if (words) toast(t('Could not read the dates — the words are kept with the cargo. Write like «mid Dec», «10 Dec onwards», «spot».', 'Не удалось прочитать даты — слова сохранены при грузе. Напишите как «mid Dec», «10 Dec onwards», «spot».'), 'warn'); rerender(); return; }
      state.form.laycan_from = r.from; state.form.laycan_to = r.to; state.wordsDates = { from: r.from, to: r.to };
      if (!r.from) toast(t('Only the cancelling date is known — the start is left empty.', 'Известна только дата канцеллинга — начало оставлено пустым.'), 'info');
      else if (!/\b20\d\d\b/.test(words)) toast(t('The year is taken from today — check it.', 'Год взят от сегодняшней даты — проверьте.'), 'info');
      rerender();
    },
    relaunch: function () { var c = state.cargo; if (!c) return; call('saveCargo', [{ id: c.id, listed_at: nowLocal() }], function (res) { take(res); toast(t('Relaunched for 96 hours.', 'Запущено заново на 96 часов.'), 'success'); }); },
    suitMore: function (g) { state.suit[g] = !state.suit[g]; rerender(); },
    peek: function (kind, id) { if ((kind === 'pos' && state.cargo) || (kind === 'cargo' && state.pos)) { state.peek = { kind: kind, id: id }; state.peeked = id; noteSeen(peeked() && peeked().x); rerender(); } },
    peekClose: function () { state.peek = null; rerender(); },
    peekWrite: function () { var k = peeked(); if (!k) return; noteContact(k.x); compose({ to: clean(k.x.contact_email), subject: sharedSubject(k.x, k.kind === 'cargo') }, clean(k.x.ref)); },
    peekSearch: function () { var k = state.peek; if (!k) return; state.peek = null; if (k.kind === 'pos') moduleApi.openPos(k.id); else moduleApi.open(k.id); },
    // v1.20 (case 886): the bar between the panels — the mouse or a finger drags it, the arrow keys move it, a double click returns it
    splitDown: function (ev) {
      var bar = ev && ev.currentTarget, box = bar && bar.parentNode;
      if (!box || typeof box.getBoundingClientRect !== 'function' || typeof bar.addEventListener !== 'function') return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      try { bar.setPointerCapture(ev.pointerId); } catch (e) { /* the bar still follows while the pointer is over it */ }
      var r = box.getBoundingClientRect(), cls = bar.classList;
      if (cls) cls.add('scm-drag');
      var move = function (e) { if (r.width > 0) splitSet(box, (e.clientX - r.left) / r.width, bar); };
      var up = function () { bar.removeEventListener('pointermove', move); bar.removeEventListener('pointerup', up); bar.removeEventListener('pointercancel', up); if (cls) cls.remove('scm-drag'); keep(SPLIT_KEY, state.split); };
      bar.addEventListener('pointermove', move); bar.addEventListener('pointerup', up); bar.addEventListener('pointercancel', up);
    },
    splitKey: function (ev) {
      var k = ev && ev.key, step = k === 'ArrowLeft' ? -0.02 : k === 'ArrowRight' ? 0.02 : 0;
      if (k === 'Home' || k === 'End') step = (k === 'Home' ? SPLIT_MIN : SPLIT_MAX) - splitShare();
      if (!step) return;
      if (typeof ev.preventDefault === 'function') ev.preventDefault();
      var bar = ev.currentTarget; splitSet(bar && bar.parentNode, splitShare() + step, bar); keep(SPLIT_KEY, state.split);
    },
    splitReset: function () { state.split = 0; keep(SPLIT_KEY, 0); rerender(); },
    suitView: function (v) { state.suitView = v === 'map' ? 'map' : 'list'; keep(SUIT_VIEW_KEY, state.suitView); rerender(); },
    dense: function (side, on) {
      if (side !== 'cargo' && side !== 'fleet') return;
      state.dense = { cargo: !!(state.dense && state.dense.cargo), fleet: !!(state.dense && state.dense.fleet) }; state.dense[side] = !!on;
      try { global.localStorage.setItem(DENSE_KEY, JSON.stringify(state.dense)); } catch (e) { /* no storage here: the choice lives for this visit */ }
      rerender();
    },
    denseMore: function (id) { state.denseOpen = state.denseOpen || {}; state.denseOpen[id] = !state.denseOpen[id]; rerender(); },
    suitAll: function (side) {
      var x = side === 'cargo' ? state.pos : side === 'fleet' ? state.cargo : null; if (!x) return;
      state.suitWide = suitWide(side) ? null : { side: side, id: x.id }; rerender();
    },
    sortFleet: function (v) { state.sort = ['match', 'dwt', 'open'].indexOf(v) >= 0 ? v : 'match'; rerender(); },
    parseLaycan: parseLaycan,
    normRates: normRates,
    timedOut: timedOut,
    laycanText: laycanText,
    qtyText: qtyText,
    // ---- documents, voyages, orders
    recapFromPair: function (id) {
      var p = findPair(id), c = state.cargo; if (!p || !c) return;
      var subs = '';
      (p.events || []).forEach(function (e) { if (e.kind === 'subjects') subs = clean(e.subjects); if (e.kind === 'lifted' || e.kind === 'fixed') subs = ''; });
      var tt = termsOf(p), ag = function (k) { return tt[k] && tt[k].s === 'agreed' ? clean(tt[k].v) : ''; };
      var extra = [ag('payment') ? 'Payment of freight: ' + ag('payment') : '', ag('detention') ? 'Detention: ' + ag('detention') : '', ag('other')].filter(Boolean).join('\n');
      var body = pick({ name: [clean(c.ref), clean(p.ship_name)].filter(Boolean).join(' / '), doc_type: 'recap', date: nowLocal().slice(0, 10), status: 'draft', ship: [clean(p.ship_name), p.imo ? 'IMO ' + p.imo : ''].filter(Boolean).join(', '),
        owner: clean(p.contact_company), charterer: clean(c.account), cargo: [clean(c.cargo_name), qty(c)].filter(Boolean).join(', '), load_port: [clean(c.load_port), clean(c.load_details)].filter(Boolean).join(', '),
        discharge_port: [clean(c.discharge_port), clean(c.discharge_details)].filter(Boolean).join(', '), laycan: ag('laycan') || laycanText(c), freight: ag('freight') || clean(p.rate),
        rates: ag('load_rate') || ag('discharge_rate') ? [ag('load_rate'), ag('discharge_rate')].filter(Boolean).join(' / ') : (clean(c.rates) || 'TBC'), demurrage: ag('demurrage'),
        terms: [String(c.terms || '').replace(/\s+$/, ''), extra].filter(Boolean).join('\n'), form: ag('form') || formName(c.contract_form) || 'GENCON',
        commission: ag('commission') || clean(c.commission), subjects: subs, contact_email: clean(p.contact_email), cargo_ref: clean(c.ref) }, KINDS.docs.fields.map(function (f) { return f[0]; }));
      moduleApi.go('docs'); state.iform = body; rerender();
    },
    sendDoc: function () {
      var x = state.item; if (state.section !== 'docs' || !x) return;
      compose({ to: clean(x.contact_email), subject: recapText(x).split('\n')[0], body: recapText(x) }, clean(x.name), function () {
        if ((x.status || 'draft') !== 'draft') return null;
        return api('saveItem', ['docs', { id: x.id, status: 'sent' }]).then(function (res) { state.items.docs = (res && res.items) || state.items.docs; state.item = (res && res.item) || x; });
      });
    },
    printDoc: function () {
      var x = state.item; if (state.section !== 'docs' || !x) return;
      if (typeof deps.print === 'function') deps.print(recapText(x)); else toast(t('Printing is not available here. Send the text by mail instead.', 'Печать здесь недоступна. Отправьте текст письмом.'), 'warn');
    },
    voyageFromDoc: function () {
      var x = state.item; if (state.section !== 'docs' || !x) return;
      var body = pick({ name: [clean(x.ship).split(',')[0], clean(x.load_port).split(',')[0] + ' – ' + clean(x.discharge_port).split(',')[0]].filter(Boolean).join(', '), ship: clean(x.ship).split(',')[0], contract: clean(x.name),
        status: 'planned', load_port: clean(x.load_port).split(',')[0], discharge_port: clean(x.discharge_port).split(',')[0] }, KINDS.voyages.fields.map(function (f) { return f[0]; }));
      moduleApi.go('voyages'); state.iform = body; rerender();
    },
    offerHire: function (posId) {
      var o = state.item, p = null;
      state.positions.forEach(function (x) { if (x.id === posId) p = x; });
      if (state.section !== 'orders' || !o || !p) return;
      state.oform = pick({ delivery: o.delivery || areaName(o.delivery_area), redelivery: o.redelivery, duration: o.period, hire: p.hire_idea, valid_until: addHours(nowLocal(), 24) }, OFFER_FIELDS); state.oform.kind = 'hire'; state.oform.target = posId;
      state.errors = {}; rerender();
    },
    // ---- Bazar filters
    toggleFilter: function (board) {
      if (board !== 'cargo' && board !== 'fleet') return;
      if (state.fpanel === board) { state.fpanel = null; state.fltform = null; }
      else { state.fpanel = board; state.fltform = pick(state.flt[board], FLT_KEYS.concat(['name'])); if (state.flt[board].id) state.fltform.id = state.flt[board].id; }
      state.errors = {}; rerender();
    },
    applyFilter: function () {
      var b = state.fpanel, f = state.fltform; if (!b || !f) return;
      state.flt[b] = pick(f, FLT_KEYS.concat(['name'])); if (f.id) state.flt[b].id = f.id;
      state.fpanel = null; state.fltform = null; rerender();
    },
    clearSearch: function (board) { if (board !== 'cargo' && board !== 'fleet') return; if (board === 'fleet') state.fq = ''; else state.q = ''; state.flt[board] = {}; if (state.fpanel === board) { state.fpanel = null; state.fltform = null; } rerender(); },
    clearFilter: function () { var b = state.fpanel; if (!b) return; state.flt[b] = {}; state.fpanel = null; state.fltform = null; rerender(); },
    saveFilter: function () {
      var b = state.fpanel, f = state.fltform; if (!b || !f) return;
      if (!clean(f.name)) { state.errors = { name: t('Name the filter to save it.', 'Назовите фильтр, чтобы сохранить.') }; rerender(); return; }
      var crit = pick(f, FLT_KEYS), body = { name: clean(f.name), board: b, criteria: JSON.stringify(crit) };
      if (f.id) body.id = f.id;
      call('saveItem', ['filters', body], function (res) {
        state.items.filters = res.items || state.items.filters;
        state.flt[b] = crit; state.flt[b].name = body.name; if (res.item) state.flt[b].id = res.item.id;
        state.fpanel = null; state.fltform = null;
      });
    },
    useFilter: function (id) {
      state.items.filters.forEach(function (x) {
        if (x.id !== id) return;
        var crit = {}; try { crit = JSON.parse(x.criteria) || {}; } catch (e) { crit = {}; }
        if (state.flt[x.board].id === id) state.flt[x.board] = {};
        else { state.flt[x.board] = pick(crit, FLT_KEYS); state.flt[x.board].id = id; state.flt[x.board].name = x.name; }
      });
      state.fpanel = null; state.fltform = null; rerender();
    },
    dropFilter: function () {
      var b = state.fpanel, f = state.fltform; if (!b || !f || !f.id) return;
      call('removeItem', ['filters', f.id], function (res) { state.items.filters = res.items || []; state.flt[b] = {}; state.fpanel = null; state.fltform = null; });
    },
    // A ship from the directory becomes an open position on Bazar: the particulars are carried over.
    positionFromShip: function () {
      var x = state.item; if (state.section !== 'ships' || !x) return;
      state.posform = pick({ ship_name: x.name, imo: x.imo, ship_type: x.ship_type, dwt: x.dwt, dwcc: x.dwcc, capacity: x.capacity, gear: x.gear, built: x.built, flag: x.flag,
        company: x.manager || x.owner, contact_email: x.contact_email, status: 'open', source: 'mine', loa: x.loa, beam: x.beam, draft: x.draft, crane: x.crane, ice_class: x.ice_class, fit: x.fit, hire_idea: x.hire_idea }, POS_FIELDS);
      state.errors = {}; rerender();
    },
    writeTo: function () { var x = state.item; if (!x) return; compose({ to: clean(x.email) }, clean(x.name)); },
    toSuit: function () { var el = root && root.querySelector ? root.querySelector(state.pos ? '.scm-h1' : '.scm-h2') : null; if (el && el.scrollIntoView) el.scrollIntoView({ behavior: 'smooth', block: 'start' }); },
    useAddress: function (i) { var f = state.compose, o = f && f.addr && f.addr.options[i]; if (!o) return; f.to = clean(o.email); delete state.errors.to; rerender(); },
    cancelCompose: function () { state.compose = null; composeThen = null; state.errors = {}; rerender(); },
    sendCompose: function () {
      var f = state.compose; if (!f || state.busy) return;
      var e = {}, bad = function (v) { return String(v || '').split(/[,;]/).map(clean).filter(Boolean).some(function (a) { return !validEmail(a); }); };
      if (!clean(f.to) || bad(f.to)) e.to = !clean(f.to) && f.addr && f.addr.check === 'choose' ? t('Choose the address above or enter it.', 'Выберите адрес выше или впишите его.') : t('Check the address.', 'Проверьте адрес.');
      if (bad(f.cc)) e.cc = t('Check the address.', 'Проверьте адрес.');
      if (bad(f.bcc)) e.bcc = t('Check the address.', 'Проверьте адрес.');
      state.errors = e;
      if (Object.keys(e).length) { rerender(); return; }
      if (typeof deps.openMail !== 'function') { fail('no_mail'); return; }
      var then = composeThen, mail = { to: clean(f.to), cc: clean(f.cc), bcc: clean(f.bcc), subject: clean(f.subject), body: String(f.body || '') };
      state.busy = true; rerender();
      Promise.resolve().then(function () { return deps.openMail(mail); }).then(function () {
        return api('saveItem', ['mails', { name: mail.subject || t('(no subject)', '(без темы)'), to: mail.to, cc: mail.cc, bcc: mail.bcc, body: mail.body, date: nowLocal().slice(0, 10), about: f.about }]);
      }, function () { return Promise.reject('no_mail'); }).then(function (res) {
        state.items.mails = (res && res.items) || state.items.mails;
        return then ? then() : null;
      }).then(function () {
        state.busy = false; state.compose = null; composeThen = null;
        toast(t('The letter is open in your mail program. Send it from there.', 'Письмо открыто в почтовой программе. Отправьте его оттуда.'), 'success'); rerender();
      }, function (err) { state.busy = false; fail(err); rerender(); });
    },
    saveSettings: function () {
      var f = state.sform; if (!f) return;
      var e = {};
      if (!clean(f.name)) e.name = t('Required.', 'Обязательное поле.');
      if (clean(f.email) && !validEmail(clean(f.email))) e.email = t('Check the address.', 'Проверьте адрес.');
      if (clean(f.website) && !siteUrl(f.website)) e.website = t('Check the website address — for example, https://example.com', 'Проверьте адрес сайта — например, https://example.com');
      else if (clean(f.website)) f.website = siteUrl(f.website);
      state.errors = e;
      if (Object.keys(e).length) { rerender(); return; }
      var body = pick(f, SETTINGS_FIELDS); if (settings().id) body.id = settings().id;
      call('saveItem', ['settings', body], function (res) { state.items.settings = res.items || state.items.settings; toast(t('Saved.', 'Сохранено.'), 'success'); });
    },
    addClause: function (i) {
      if (!state.form || !CLAUSES[Number(i)] || i === '') return;
      state.form.terms = (clean(state.form.terms) ? String(state.form.terms).replace(/\s+$/, '') + '\n' : '') + CLAUSES[Number(i)]; rerender();
    },
    bazarTab: function (side, tab) {
      if (side === 'left' && (tab === 'cargo' || tab === 'orders')) state.btab = tab;
      if (side === 'right' && (tab === 'fleet' || tab === 'routes')) state.ftab = tab;
      state.fpanel = null; state.fltform = null; rerender();
    },
    openOrder: function (id) { moduleApi.go('orders'); moduleApi.openItem(id); },
    newOrder: function () { if (join('add', 'order')) return; moduleApi.go('orders'); moduleApi.newItem(); },
    routeSet: function (i, name) { if (i >= 0 && i < state.route.length) { state.route[i] = String(name || ''); rerender(); } },
    routeAdd: function () { state.route.push(''); rerender(); },
    routeRemove: function (i) { if (state.route.length > 2) { state.route.splice(i, 1); rerender(); } },
    routeToCalc: function () {
      var r = routeTotal(); if (!r.ok) return;
      var name = state.route.filter(Boolean).join(' – ');
      moduleApi.go('calcs'); state.iform = pick({ name: name, dist_laden: String(Math.round(r.total)) }, KINDS.calcs.fields.map(function (f) { return f[0]; })); rerender();
    },
    fleetSearch: function (v) { state.fq = String(v || '').slice(0, 80); rerender(); var el = root && root.querySelector && root.querySelector('[data-qa="bazar-fleet-search"]'); if (el) { el.focus(); try { el.setSelectionRange(state.fq.length, state.fq.length); } catch (e) { /* not a text field */ } } },
    toggleSource: function (x) { if (x in state.src) { state.src[x] = !state.src[x]; rerender(); freshenMarket(); } },
    openPos: function (id) {
      if (keepForm()) return;
      var every = allPositions();
      for (var i = 0; i < every.length; i++) if (every[i].id === id) { state.pos = every[i]; state.posform = null; state.removing = null; state.cargo = null; state.pairs = []; state.form = null; state.pform = null; noteSeen(state.pos); rerender(); return; }
    },
    closePos: function () { state.pos = null; state.removing = null; rerender(); },
    // v1.24 (case 825): the card of the ship in the home's Vessel DB. The module only names the ship and says where the press
    // was (a row of the list or the opened card of the position); the home opens the card and brings the person back there.
    openVessel: function (id, card) {
      if (typeof deps.openVessel !== 'function') return;
      var every = allPositions();
      for (var i = 0; i < every.length; i++) if (every[i].id === id) {
        if (shipKnown(every[i])) { try { deps.openVessel({ imo: clean(every[i].imo), name: clean(every[i].ship_name), id: every[i].id, card: !!card }); } catch (e) { /* the home's own business */ } }
        return;
      }
    },
    // Case 335: no source until the person picks it — a received offer must not become «Mine» unnoticed.
    // v1.12 (case 733): the home may hand over what it already knows about the ship (the card of a vessel → «Open a
    // position»); only fields of a position are taken, the rest of the form is typed by the person as before.
    newPos: function (prefill) {
      if (join('add', 'pos')) return;
      var seed = { status: 'open', source: '' };
      if (prefill && typeof prefill === 'object') POS_FIELDS.forEach(function (k) {
        var v = prefill[k];
        if ((typeof v === 'string' || typeof v === 'number') && clean(v)) seed[k] = clean(v).slice(0, 200);
      });
      state.posform = pick(seed, POS_FIELDS); state.pos = prefill && typeof prefill === 'object' ? null : state.pos; state.errors = {}; rerender();
    },
    editPos: function () { if (!state.pos) return; state.posform = pick(state.pos, POS_FIELDS); state.posform.id = state.pos.id; state.errors = {}; rerender(); },
    savePos: function () {
      var f = state.posform; if (!f) return;
      state.errors = pairErrors(f);
      if (!f.id && !clean(f.source)) state.errors.source = t('Choose where the position came from.', 'Выберите, откуда позиция.');
      if (Object.keys(state.errors).length) { rerender(); return; }
      var body = pick(f, POS_FIELDS); if (f.id) body.id = f.id;
      if (!f.id && circ()) body.published = true;   // a position added in «My Circulations» goes to Bazar at once
      call('savePosition', [body], function (res) {
        state.positions = res.positions || state.positions; state.posform = null; state.wiz = null;
        // case 1011: a new position is opened once it is saved — the person sees its number and that it is there
        if (res.position && (state.pos || (!f.id && !body.published))) { state.pos = res.position; if (!f.id) { state.cargo = null; state.pairs = []; } }
        // the home's page may stand scrolled down the long form — the card that takes its place is brought into view (case 1011, live pass 26.12.2026)
        if (!f.id && !body.published && res.position) setTimeout(function () { var el = root && root.querySelector ? root.querySelector('[data-qa="pos-card"]') : null; if (el && el.scrollIntoView) el.scrollIntoView({ block: 'start' }); }, 0);
        if (KINDS[state.section]) toast(t('Position added to Bazar.', 'Позиция добавлена на Базар.'), 'success');
        else if (body.published) toast(t('Published to Bazar.', 'Опубликовано на Базаре.'), 'success');
        else if (!f.id && res.position) toast(t('Position saved', 'Позиция сохранена') + (clean(res.position.ref) ? ' · ' + clean(res.position.ref) : '') + t('. Only you see it.', '. Её видите только вы.'), 'success');
        if (body.published) matchMap('pos', res.position);
      });
    },
    removePos: function () {
      if (!state.pos) return;
      call('removePosition', [state.pos.id], function (res) { state.positions = res.positions || []; state.pos = null; state.removing = null; });
    },
    // From the board: put the position under the open cargo as a ship of the book, then open the letter.
    requestPosition: function (posId) {
      var c = state.cargo, p = null;
      allPositions().forEach(function (x) { if (x.id === posId) p = x; });
      if (!c || !p || state.busy) return;
      if (c.shared) { toast(t('Copy the cargo to your book first — check it and save.', 'Сначала скопируйте груз в свою книгу — проверьте и сохраните.'), 'info'); moduleApi.copyShared(); return; }
      var have = null;
      state.pairs.forEach(function (x) { if (x.position_id === posId) have = x; });
      if (have) { moduleApi.request(have.id); return; }
      call('savePair', [c.id, { ship_name: p.ship_name, imo: p.imo, dwt: p.dwt, open_place: p.open_place || areaName(p.open_area), open_from: p.open_from, open_to: p.open_to,
        contact_company: p.company || p.contact_name, contact_email: p.contact_email, position_id: posId }], function (res) {
        take(res);
        var made = null;
        state.pairs.forEach(function (x) { if (x.position_id === posId) made = x; });
        if (made) setTimeout(function () { moduleApi.request(made.id); }, 0);
      });
    },
    // From the board (v1.31, case 938): ask the publisher of a candidate for what keeps the pair «to confirm».
    askMissing: function (kind, id) {
      var pos = kind === 'pos', x = (pos ? allPositions() : allCargoes()).filter(function (r) { return r.id === id; })[0], base = pos ? state.cargo : state.pos;
      if (!x || !base || state.busy || !validEmail(clean(x.contact_email))) return;
      var keys = askKeysOf(pos ? 'pos' : 'cargo', base, x);
      if (!keys.length) return;
      noteContact(x);
      compose({ to: clean(x.contact_email), subject: sharedSubject(x, !pos), body: askBody(pos ? 'pos' : 'cargo', base, x, keys) }, clean(x.ref));
    },
    // From the board: offer the open position to the side that holds the cargo.
    offerShip: function (cargoId) {
      var p = state.pos, c = null;
      allCargoes().forEach(function (x) { if (x.id === cargoId) c = x; });
      if (!p || !c || state.busy) return;
      state.oform = pick({ commission: c.commission, valid_until: addHours(nowLocal(), 24), nomination: 'named' }, OFFER_FIELDS); state.oform.kind = 'freight'; state.oform.target = cargoId;
      state.errors = {}; rerender();
    },
    // v1.5 «My Circulations»: one «Add», then a cargo or a ship, then the steps of the wizard
    addCirc: function () {
      state.wiz = { kind: '', step: 0 }; state.cargo = null; state.pairs = []; state.pos = null; state.form = null; state.posform = null; state.pform = null;
      state.removing = null; state.errors = {}; rerender();
    },
    wizKind: function (k) {
      if (!state.wiz || (k !== 'cargo' && k !== 'pos')) return;
      state.wiz = { kind: k, step: 0 }; state.mside = k === 'cargo' ? 'left' : 'right';
      if (k === 'cargo') moduleApi.newCargo(); else moduleApi.newPos();
      if (state.form && k === 'cargo') state.form.source = 'mine';      // «My Circulations» publishes the account's own offer
      if (state.posform && k === 'pos') state.posform.source = 'mine';
    },
    wizNext: function () {
      var w = state.wiz; if (!w || !w.kind) return;
      state.errors = wizErrors(w.step);
      if (!Object.keys(state.errors).length && w.step < WIZ[w.kind].steps.length - 1) w.step += 1;
      rerender();
    },
    wizBack: function () {
      var w = state.wiz; if (!w || !w.kind) return;
      if (w.step > 0) w.step -= 1; else { state.wiz = { kind: '', step: 0 }; state.form = null; state.posform = null; state.vpick = null; }
      state.errors = {}; rerender();
    },
    // The record goes to Bazar from any step after the required ones; an error takes the wizard back to its step.
    wizPublish: function () {
      var w = state.wiz; if (!w || !w.kind) return;
      for (var i = 0; i < WIZ[w.kind].steps.length; i++) {
        var e = wizErrors(i);
        if (Object.keys(e).length) { w.step = i; state.errors = e; rerender(); return; }
      }
      if (w.kind === 'cargo') moduleApi.saveCargo(); else moduleApi.savePos();
    },
    newCargo: function () { if (join('add', 'cargo')) return; state.limits = {}; state.form = pick({ unit: 'mt', source: '', status: 'rfq' }, CARGO_FIELDS); state.pform = null; state.errors = {}; rerender(); },
    editCargo: function () { if (!state.cargo) return; state.limits = {}; state.form = pick(state.cargo, CARGO_FIELDS); state.form.id = state.cargo.id; state.errors = {}; rerender(); },
    saveCargo: function () {
      var f = state.form; if (!f) return;
      state.errors = cargoErrors(f);
      if (Object.keys(state.errors).length) { rerender(); return; }
      var body = pick(f, CARGO_FIELDS); if (f.id) body.id = f.id;
      body.tags = autoTags(body); body.rates = normRates(body.rates);
      PORT_LIMITS.forEach(function (x) { body[x[0]] = clean(body[x[0]]).replace(',', '.'); });
      if (!f.id || !body.listed_at) body.listed_at = nowLocal();
      var out = !f.id && circ();   // a cargo added in «My Circulations» goes to Bazar at once
      if (out) body.published = true;
      call('saveCargo', [body], function (res) { take(res); state.form = null; state.wiz = null; toast(out ? t('Published to Bazar.', 'Опубликовано на Базаре.') : t('Cargo saved.', 'Груз сохранён.'), 'success'); if (out) matchMap('cargo', res.cargo); });
    },
    // v1.4: put the open record of the account on the Skipi market, or take it off
    publish: function (kind, on) {
      var said = function () { toast(on ? t('Published to Bazar. Other participants see it for 96 hours.', 'Опубликовано на Базаре. Другие участники видят 96 часов.') : t('Withdrawn from Bazar.', 'Снято с Базара.'), 'success'); };
      if (kind === 'cargo') { if (!state.cargo || state.cargo.shared) return; call('saveCargo', [{ id: state.cargo.id, published: !!on }], function (res) { take(res); said(); if (on) matchMap('cargo', res.cargo); }); return; }
      if (!state.pos || state.pos.shared) return;
      call('savePosition', [{ id: state.pos.id, published: !!on }], function (res) { state.positions = res.positions || state.positions; if (res.position) state.pos = res.position; said(); if (on) matchMap('pos', res.position); });
    },
    // v1.4: the same offer as a letter — the user's mail program opens with the circular, the recipients are his to name
    circulate: function (kind) {
      var x = kind === 'cargo' ? state.cargo : state.pos; if (!x || x.shared) return;
      compose(circularMail(x, kind === 'cargo' ? 'cargo' : 'pos'), kind === 'cargo' ? clean(x.ref) : clean(x.ship_name));
    },
    archive: function (on) {
      if (!state.cargo) return;
      call('saveCargo', [{ id: state.cargo.id, archived: !!on }], function (res) { take(res); state.archive = !!on; });
    },
    askRemove: function (what) { state.removing = what || null; rerender(); },
    removeCargo: function () {
      if (!state.cargo) return;
      var id = state.cargo.id;
      call('removeCargo', [id], function () {
        state.cargoes = state.cargoes.filter(function (c) { return c.id !== id; });
        state.cargo = null; state.pairs = []; state.removing = null; toast(t('Cargo deleted.', 'Груз удалён.'), 'info');
      });
    },
    newPair: function () { if (!state.cargo) return; state.pform = pick({ step: 'new' }, PAIR_FIELDS); state.errors = {}; rerender(); },
    editPair: function (id) { var p = findPair(id); if (!p) return; state.pform = pick(p, PAIR_FIELDS); state.pform.id = p.id; state.errors = {}; rerender(); },
    savePair: function () {
      var f = state.pform; if (!f || !state.cargo) return;
      state.errors = pairErrors(f);
      if (Object.keys(state.errors).length) { rerender(); return; }
      var body = pick(f, PAIR_FIELDS); if (f.id) body.id = f.id;
      call('savePair', [state.cargo.id, body], function (res) { take(res); state.pform = null; });
    },
    removePair: function (id) {
      if (!state.cargo) return;
      call('removePair', [state.cargo.id, id], function (res) { take(res); state.removing = null; });
    },
    step: function (id, step) {
      if (!state.cargo || STEPS.indexOf(step) < 0) return;
      call('savePair', [state.cargo.id, { id: id, step: step }], take);
    },
    // Opens the letter in the user's mail program, then marks the pair «request sent» with today's date.
    request: function (id) {
      var p = findPair(id), c = state.cargo;
      if (!p || !c || state.busy) return;
      if (!validEmail(clean(p.contact_email))) {
        toast(t('Add the e-mail of whom to write to first.', 'Сначала укажите почту, кому писать.'), 'warn');
        moduleApi.editPair(id); state.errors = { contact_email: t('Needed for the freight request.', 'Нужна для запроса фрахта.') }; rerender(); return;
      }
      compose(requestMail(c, p), [clean(c.ref), clean(p.ship_name)].filter(Boolean).join(' / '), function () {
        return api('savePair', [c.id, { id: id, step: p.step === 'new' || p.step === 'dropped' ? 'requested' : p.step, requested: true }]).then(function (res) { take(res || {}); });
      });
    },
    // for tests
    _state: state,
    _html: html
  };
  global.SkipiChartering = moduleApi;
})(typeof window !== 'undefined' ? window : globalThis);

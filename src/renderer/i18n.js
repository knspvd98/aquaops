const LANG_STORAGE_KEY = 'aquaops.lang.v1';

const DICT = {
  en: {
    // Brand & Shell
    'brand.subtitle': 'Water & Sewer Ops',
    'nav.group.dispatch': 'Dispatch & АДС',
    'nav.group.infra': 'GIS & Infrastructure',
    'nav.group.mgmt': 'Control & Admin',
    'nav.desk': 'Dispatch desk',
    'nav.incidents': 'Incidents',
    'nav.dashboard': 'Overview',
    'nav.workOrders': 'Work orders',
    'nav.messages': 'Comm center',
    'nav.customers': 'Subscribers',
    'nav.outages': 'Outages',
    'nav.shifts': 'Shifts & handover',
    'nav.network': 'GIS workstation',
    'nav.assets': 'Assets & PM',
    'nav.crews': 'Workforce & crews',
    'nav.analytics': 'Intelligence',
    'nav.archive': 'Archive',
    'nav.settings': 'Preferences',
    'nav.admin': 'Administration',
    'topbar.refresh': 'Refresh',
    'topbar.signIn': 'Sign in',
    'topbar.signOut': 'Sign out',
    'topbar.newWo': 'New work order',
    'topbar.searchPlaceholder': 'Search orders, Rudny addresses, incidents, outages, assets…',
    'topbar.shiftActive': 'Shift active',
    'topbar.shiftNone': 'No active shift',
    'topbar.demoBadge': 'Synthetic Rudny demo data · OSM addresses (ODbL)',

    // View titles & subtitles
    'view.desk.title': 'Dispatch desk',
    'view.desk.sub': 'Live command queue, Rudny 360° address intelligence, and field control',
    'view.incidents.title': 'Incident command room',
    'view.incidents.sub': 'Multi-crew emergencies, affected buildings, partial restoration, and timeline',
    'view.dashboard.title': 'Operations overview',
    'view.dashboard.sub': 'Live utility readiness, active emergencies, outages, and shift status',
    'view.workOrders.title': 'Work orders & CMMS',
    'view.workOrders.sub': 'Water supply & sewer dispatch, work types, holds, checklists, and supervisory review',
    'view.messages.title': 'Omnichannel communication center',
    'view.messages.sub': 'Telegram bot, resident app, phone enquiries, internal notes, and 1-click dispatch',
    'view.customers.title': 'Subscriber & account registry',
    'view.customers.sub': 'Service accounts, meters, complaint history, and honest billing integration status',
    'view.outages.title': 'Outage management',
    'view.outages.sub': 'Emergency & planned shutoffs, water tankers, partial restoration, and resident enquiries',
    'view.shifts.title': 'Shift management & handover',
    'view.shifts.sub': 'Active shift log, auto-compiled operational snapshot, incoming acknowledgement, and exports',
    'view.network.title': 'Operational GIS workstation',
    'view.network.sub': 'Rudny OSM building catalog, polygon shutoff selection, distance measure, and network layers',
    'view.assets.title': 'Infrastructure assets & PM',
    'view.assets.sub': 'Technical registry, inspection history, and preventive maintenance work generation',
    'view.crews.title': 'Workforce & crew scheduling',
    'view.crews.sub': 'Masters, specializations, equipment, service districts, and conflict-free dispatch',
    'view.analytics.title': 'Operational intelligence',
    'view.analytics.sub': 'Transparent KPI formulas, period trends, click-to-drill-down, and CSV/JSON exports',
    'view.archive.title': 'Operations archive',
    'view.archive.sub': 'Completed work orders and restored service interruptions',
    'view.settings.title': 'Workstation preferences',
    'view.settings.sub': 'Account, language, alert subscriptions, and desktop security',
    'view.admin.title': 'Administration console',
    'view.admin.sub': 'Rudny GIS catalog import, categories & SLA rules, Telegram bot, users, audit log, and backups',

    // Dispatch Desk & 360° Address Intelligence
    'desk.openWork': 'Open work',
    'desk.incidents': 'Incidents',
    'desk.searchPlaceholder': 'Search address, ref, or caller (/)',
    'desk.fieldCrew': 'Field crew',
    'desk.fieldChecklist': 'Field checklist',
    'desk.addTaskPlaceholder': 'Add field task…',
    'desk.addBtn': 'Add',
    'desk.relatedReports': 'Related resident reports',
    'desk.activityTimeline': 'Activity timeline',
    'desk.expandMap': 'Expand map',
    'desk.addressLookupPlaceholder': '360° Rudny address lookup (e.g. Ленина 107, Парковая 48)…',
    'desk.addressLookupBtn': 'Inspect address',
    'desk.activeOutageAlert': 'Active outage affects this address!',
    'desk.logEnquiryBtn': 'Log enquiry on outage',
    'desk.createWoHere': 'Create work order here',
    'desk.all': 'All',
    'desk.waiting': 'Unassigned',
    'desk.urgent': 'High priority',
    'desk.overdue': 'Overdue',
    'desk.mine': 'My queue',
    'desk.waterSupply': 'Water (ХВС)',
    'desk.sewer': 'Sewer',
    'desk.assignCrew': 'Assign crew',
    'desk.openFull': 'Open full record',
    'desk.conversation': 'Conversation',
    'desk.incident': 'Incident',
    'desk.followUp': 'Create follow-up',
    'desk.approve': 'Approve & close',
    'desk.rework': 'Request rework',

    // GIS Workstation
    'gis.layers': 'GIS Layers',
    'gis.layer.buildings': 'Rudny OSM buildings',
    'gis.layer.districts': 'Microdistricts',
    'gis.layer.workOrders': 'Work orders',
    'gis.layer.incidents': 'Incidents',
    'gis.layer.outages': 'Outages',
    'gis.layer.assets': 'Infrastructure assets',
    'gis.layer.crews': 'Field crews (opt-in GPS)',
    'gis.layer.network': 'External utility layer',
    'gis.tool.polygon': 'Draw shutoff polygon',
    'gis.tool.measure': 'Measure distance',
    'gis.tool.clear': 'Clear sketch',
    'gis.tool.createOutage': 'Create outage from selection',
    'gis.tool.createWo': 'Create work order here',
    'gis.attribution': 'Address data: © OpenStreetMap contributors (ODbL 1.0)',

    // Communication Center
    'comm.tab.omnichannel': 'Omnichannel Inbox (Telegram / Phone / App)',
    'comm.tab.legacy': 'Work Order & Support Threads',
    'comm.channel.all': 'All channels',
    'comm.channel.telegram': 'Telegram',
    'comm.channel.mobile': 'Mobile app',
    'comm.channel.phone': 'Phone',
    'comm.channel.internal': 'Internal',
    'comm.syncTelegram': 'Sync Telegram',
    'comm.flushOutbox': 'Retry outbox',
    'comm.searchPlaceholder': 'Search resident, address, message…',
    'comm.composerPlaceholder': 'Write reply or internal dispatcher note…',
    'comm.contextTitle': '360° Operational Context',
    'comm.contextEmpty': 'Select a thread to check Rudny active outages, recent complaints, and dispatch actions.',
    'comm.createRequest': 'Create Request',
    'comm.linkOutage': 'Link to Outage & Send ETA',
    'comm.internalNote': 'Internal note (staff only)',
    'comm.externalReply': 'External reply (resident)',
    'comm.send': 'Send',
    'comm.noThread': 'Select a conversation thread to inspect resident context and respond.',

    // Shifts & Handover
    'shifts.startNew': 'Start new shift',
    'shifts.submitHandover': 'Submit shift handover',
    'shifts.acknowledge': 'Acknowledge handover',
    'shifts.exportCsv': 'Export CSV',
    'shifts.exportJson': 'Export JSON',
    'shifts.outgoingNotes': 'Outgoing shift notes & operational summary',
    'shifts.priorities': 'Priority actions for incoming shift (one per line)',
    'shifts.pendingDecisions': 'Pending engineering / supervisory decisions',
    'shifts.history': 'Handover log',
    'shifts.snapshot': 'Auto-compiled operational snapshot',

    // Assets & PM
    'assets.generateDuePm': 'Generate due PM work orders',
    'assets.addPmSchedule': 'Add PM schedule',
    'assets.register': 'Register asset',

    // Admin
    'admin.importRudny': 'Import 3,121 Rudny OSM addresses',
    'admin.downloadBackup': 'Download SQLite backup',
    'admin.saveTelegram': 'Save Telegram config',
    'admin.addCategory': 'Add category / SLA rule',

    // Statuses & Domains
    'status.new': 'New',
    'status.triaged': 'Triaged',
    'status.assigned': 'Assigned',
    'status.en_route': 'En route',
    'status.on_site': 'On site',
    'status.resolved': 'Resolved',
    'status.closed': 'Closed',
    'priority.low': 'Low',
    'priority.normal': 'Normal',
    'priority.high': 'High',
    'priority.critical': 'Critical',
    'domain.water_supply': 'Water supply (ХВС)',
    'domain.sewer': 'Sewer / Drainage',
    'domain.general': 'General utility',
    'workType.emergency': 'Emergency',
    'workType.routine': 'Routine',
    'workType.inspection': 'Inspection',
    'workType.corrective': 'Corrective',
    'workType.preventive': 'Preventive (PM)',
    'workType.planned_repair': 'Planned repair',
    'workType.replacement': 'Replacement',
    'workType.follow_up': 'Follow-up'
  },
  ru: {
    // Brand & Shell
    'brand.subtitle': 'АДС Водоканал',
    'nav.group.dispatch': 'Диспетчерская АДС',
    'nav.group.infra': 'ГИС и Сети',
    'nav.group.mgmt': 'Управление и Админ',
    'nav.desk': 'Пульт АДС',
    'nav.incidents': 'Инциденты',
    'nav.dashboard': 'Сводка смены',
    'nav.workOrders': 'Наряды и заявки',
    'nav.messages': 'Центр связи',
    'nav.customers': 'Абоненты',
    'nav.outages': 'Отключения',
    'nav.shifts': 'Смены и передача',
    'nav.network': 'ГИС-станция',
    'nav.assets': 'Объекты и ППР',
    'nav.crews': 'Бригады и график',
    'nav.analytics': 'Аналитика',
    'nav.archive': 'Архив',
    'nav.settings': 'Настройки',
    'nav.admin': 'Администрирование',
    'topbar.refresh': 'Обновить',
    'topbar.signIn': 'Войти',
    'topbar.signOut': 'Выйти',
    'topbar.newWo': 'Новая заявка',
    'topbar.searchPlaceholder': 'Поиск заявок, адресов Рудного, инцидентов, отключений, объектов…',
    'topbar.shiftActive': 'Смена активна',
    'topbar.shiftNone': 'Смена не открыта',
    'topbar.demoBadge': 'Синтетический демо-сценарий Рудный · Адреса OSM (ODbL)',

    // View titles & subtitles
    'view.desk.title': 'Пульт диспетчера АДС',
    'view.desk.sub': 'Оперативная очередь заявок, карточка адреса Рудного 360° и управление бригадами АВР',
    'view.incidents.title': 'Штаб инцидентов',
    'view.incidents.sub': 'Крупные аварии, затронутые дома, поэтапное восстановление и журнал событий',
    'view.dashboard.title': 'Оперативная сводка',
    'view.dashboard.sub': 'Состояние водоснабжения и водоотведения, активные отключения и готовность бригад',
    'view.workOrders.title': 'Наряды и заявки (CMMS)',
    'view.workOrders.sub': 'ХВС и водоотведение, типы работ, причины задержек, чек-листы и контроль мастера',
    'view.messages.title': 'Центр обращений (Telegram / Телефон / Приложение)',
    'view.messages.sub': 'Омниканальная переписка с жителями, внутренние заметки и создание заявки в 1 клик',
    'view.customers.title': 'Реестр абонентов и КСК/ОСИ',
    'view.customers.sub': 'Лицевые счета, приборы учета, история обращений и статус интеграции биллинга',
    'view.outages.title': 'Управление отключениями',
    'view.outages.sub': 'Аварийные и плановые отключения, подвоз воды, частичное восстановление и обращения',
    'view.shifts.title': 'Смены и прием-сдача дежурства',
    'view.shifts.sub': 'Текущая смена, автосводка из БД, подтверждение приемки и выгрузка журнала',
    'view.network.title': 'Оперативная ГИС-станция (Рудный)',
    'view.network.sub': 'Каталог зданий OSM Рудного, выделение зоны полигоном, замер расстояний и слои сетей',
    'view.assets.title': 'Инфраструктура и графики ППР',
    'view.assets.sub': 'Реестр водоводов, задвижек, КНС и гидрантов, паспорта и генерация плановых работ',
    'view.crews.title': 'Бригады АВР и планирование',
    'view.crews.sub': 'Мастера, специализации, спецтехника, обслуживаемые микрорайоны и контроль загрузки',
    'view.analytics.title': 'Операционная аналитика',
    'view.analytics.sub': 'Формулы KPI, сравнение периодов, детализация по клику и экспорт CSV/JSON',
    'view.archive.title': 'Оперативный архив',
    'view.archive.sub': 'Завершенные наряды-задания и восстановленные отключения',
    'view.settings.title': 'Параметры рабочего места',
    'view.settings.sub': 'Учетная запись, язык интерфейса, уведомления и защита рабочей станции',
    'view.admin.title': 'Панель администратора',
    'view.admin.sub': 'Импорт каталога адресов Рудного, категории и SLA, Telegram-бот, пользователи, аудит и бэкапы',

    // Dispatch Desk & 360° Address Intelligence
    'desk.openWork': 'Открытые заявки',
    'desk.incidents': 'Инциденты',
    'desk.searchPlaceholder': 'Поиск по адресу, № заявки или заявителю (/)',
    'desk.fieldCrew': 'Бригада АВР',
    'desk.fieldChecklist': 'Чек-лист работ',
    'desk.addTaskPlaceholder': 'Добавить пункт чек-листа…',
    'desk.addBtn': 'Добавить',
    'desk.relatedReports': 'Связанные обращения жителей',
    'desk.activityTimeline': 'Журнал событий',
    'desk.expandMap': 'Развернуть карту',
    'desk.addressLookupPlaceholder': 'Поиск адреса Рудного 360° (напр. Ленина 107, Парковая 48)…',
    'desk.addressLookupBtn': 'Проверить адрес',
    'desk.activeOutageAlert': 'По этому адресу действует отключение!',
    'desk.logEnquiryBtn': 'Зафиксировать обращение к отключению',
    'desk.createWoHere': 'Создать заявку по адресу',
    'desk.all': 'Все',
    'desk.waiting': 'Без бригады',
    'desk.urgent': 'Срочные',
    'desk.overdue': 'Просроченные',
    'desk.mine': 'Мои заявки',
    'desk.waterSupply': 'ХВС',
    'desk.sewer': 'Канализация',
    'desk.assignCrew': 'Назначить бригаду',
    'desk.openFull': 'Полная карточка',
    'desk.conversation': 'Чат',
    'desk.incident': 'Инцидент',
    'desk.followUp': 'Доп. наряд',
    'desk.approve': 'Принять и закрыть',
    'desk.rework': 'На доработку',

    // GIS Workstation
    'gis.layers': 'Слои ГИС',
    'gis.layer.buildings': 'Здания Рудного (OSM)',
    'gis.layer.districts': 'Микрорайоны',
    'gis.layer.workOrders': 'Заявки и наряды',
    'gis.layer.incidents': 'Инциденты',
    'gis.layer.outages': 'Отключения',
    'gis.layer.assets': 'Объекты сети',
    'gis.layer.crews': 'Бригады АВР (GPS по смене)',
    'gis.layer.network': 'Внешний слой сетей',
    'gis.tool.polygon': 'Полигон отключения',
    'gis.tool.measure': 'Линейка',
    'gis.tool.clear': 'Сбросить выделение',
    'gis.tool.createOutage': 'Создать отключение по зоне',
    'gis.tool.createWo': 'Создать заявку здесь',
    'gis.attribution': 'Адресный каталог: © участники OpenStreetMap (ODbL 1.0)',

    // Communication Center
    'comm.tab.omnichannel': 'Омниканальные обращения (Telegram / Телефон / Приложение)',
    'comm.tab.legacy': 'Чаты по нарядам и техподдержка',
    'comm.channel.all': 'Все каналы',
    'comm.channel.telegram': 'Telegram',
    'comm.channel.mobile': 'Приложение',
    'comm.channel.phone': 'Телефон',
    'comm.channel.internal': 'Внутренние',
    'comm.syncTelegram': 'Опросить Telegram',
    'comm.flushOutbox': 'Повторить отправку',
    'comm.searchPlaceholder': 'Поиск жителя, адреса, текста…',
    'comm.composerPlaceholder': 'Введите ответ жителю или внутреннюю заметку…',
    'comm.contextTitle': 'Контекст адреса 360°',
    'comm.contextEmpty': 'Выберите диалог, чтобы проверить активные отключения, заявки и объекты сети.',
    'comm.createRequest': 'Создать заявку',
    'comm.linkOutage': 'Привязать к отключению и ответить с ETA',
    'comm.internalNote': 'Внутренняя заметка (только персонал)',
    'comm.externalReply': 'Ответ жителю',
    'comm.send': 'Отправить',
    'comm.noThread': 'Выберите диалог для просмотра контекста по адресу и ответа абоненту.',

    // Shifts & Handover
    'shifts.startNew': 'Открыть новую смену',
    'shifts.submitHandover': 'Сдать смену',
    'shifts.acknowledge': 'Принять смену',
    'shifts.exportCsv': 'Скачать CSV',
    'shifts.exportJson': 'Скачать JSON',
    'shifts.outgoingNotes': 'Комментарий сдающей смены и сводка обстановки',
    'shifts.priorities': 'Приоритетные задачи следующей смене (по одной в строке)',
    'shifts.pendingDecisions': 'Нерешенные инженерные / управленческие вопросы',
    'shifts.history': 'Журнал приемов-сдач смен',
    'shifts.snapshot': 'Автоматический срез оперативной обстановки',

    // Assets & PM
    'assets.generateDuePm': 'Сформировать наряды ППР по графику',
    'assets.addPmSchedule': 'Добавить график ППР',
    'assets.register': 'Добавить объект',

    // Admin
    'admin.importRudny': 'Импортировать 3 121 адрес Рудного (OSM)',
    'admin.downloadBackup': 'Скачать резервную копию SQLite',
    'admin.saveTelegram': 'Сохранить настройки Telegram',
    'admin.addCategory': 'Добавить категорию / SLA',

    // Statuses & Domains
    'status.new': 'Новая',
    'status.triaged': 'В обработке',
    'status.assigned': 'Назначена',
    'status.en_route': 'В пути',
    'status.on_site': 'На объекте',
    'status.resolved': 'Выполнена',
    'status.closed': 'Закрыта',
    'priority.low': 'Низкий',
    'priority.normal': 'Обычный',
    'priority.high': 'Высокий',
    'priority.critical': 'Аварийный',
    'domain.water_supply': 'Водоснабжение (ХВС)',
    'domain.sewer': 'Водоотведение',
    'domain.general': 'Общее',
    'workType.emergency': 'Аварийная (АВР)',
    'workType.routine': 'Текущая',
    'workType.inspection': 'Обследование',
    'workType.corrective': 'Корректирующая',
    'workType.preventive': 'Плановая (ППР)',
    'workType.planned_repair': 'Плановый ремонт',
    'workType.replacement': 'Замена узла',
    'workType.follow_up': 'Повторный выезд'
  }
};

const listeners = new Set();

export function getLang() {
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved === 'ru' || saved === 'en') return saved;
  } catch { /* ignore */ }
  return 'en';
}

export function setLang(lang) {
  const next = lang === 'ru' ? 'ru' : 'en';
  try { localStorage.setItem(LANG_STORAGE_KEY, next); } catch { /* ignore */ }
  document.documentElement.lang = next;
  localizeDom(document);
  for (const fn of listeners) fn(next);
  return next;
}

export function onLangChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

export function t(key, fallback = '') {
  const lang = getLang();
  return DICT[lang]?.[key] ?? DICT.en[key] ?? fallback ?? key;
}

export function localizeDom(root = document) {
  root.querySelectorAll('[data-i18n]').forEach((el) => {
    const val = t(el.dataset.i18n, el.textContent);
    if (val) el.textContent = val;
  });
  root.querySelectorAll('[data-i18n-placeholder]').forEach((el) => {
    el.setAttribute('placeholder', t(el.dataset.i18nPlaceholder, el.getAttribute('placeholder') || ''));
  });
  root.querySelectorAll('[data-i18n-title]').forEach((el) => {
    el.setAttribute('title', t(el.dataset.i18nTitle, el.getAttribute('title') || ''));
  });
}

export function localizedStatus(status) {
  return t(`status.${status}`, status);
}

export function localizedPriority(priority) {
  return t(`priority.${priority}`, priority);
}

export function localizedDomain(domain) {
  return t(`domain.${domain || 'water_supply'}`, domain || 'water_supply');
}

export function localizedWorkType(workType) {
  return t(`workType.${workType || 'emergency'}`, workType || 'emergency');
}

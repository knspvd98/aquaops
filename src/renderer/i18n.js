import { appConfig } from './config.js';

const LANG_STORAGE_KEY = 'aquaops.lang.v1';

const DICT = {
  en: {
    // Brand & Shell
    'brand.subtitle': 'Water & Wastewater Ops',
    'nav.group.dispatch': 'Dispatch & Operations',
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
    'nav.analytics': 'Analytics',
    'nav.archive': 'Archive',
    'nav.settings': 'Preferences',
    'nav.admin': 'Administration',
    'topbar.refresh': 'Refresh',
    'topbar.signIn': 'Sign in',
    'topbar.signOut': 'Sign out',
    'topbar.newWo': 'New work order',
    'topbar.searchPlaceholder': 'Search workspace…',
    'topbar.shiftActive': 'Shift active',
    'topbar.shiftNone': 'No active shift',
    'topbar.demoBadge': 'Synthetic demonstration environment',

    // View titles & subtitles
    'view.desk.title': 'Dispatch desk',
    'view.desk.sub': 'Live command queue, 360° address intelligence, and field crew control',
    'view.incidents.title': 'Incident command room',
    'view.incidents.sub': 'Multi-crew emergencies, affected buildings, partial restoration, and timeline',
    'view.dashboard.title': 'Operations overview',
    'view.dashboard.sub': 'Live utility readiness, active emergencies, outages, and shift status',
    'view.workOrders.title': 'Work orders',
    'view.workOrders.sub': 'Water supply & wastewater dispatch, work types, holds, checklists, and supervisory review',
    'view.messages.title': 'Communication center',
    'view.messages.sub': 'Phone intake, mobile app, optional Telegram/email/webhooks, internal notes, and 1-click dispatch',
    'view.customers.title': 'Subscriber & account registry',
    'view.customers.sub': 'Service accounts, meters, complaint history, and honest billing integration status',
    'view.outages.title': 'Outage management',
    'view.outages.sub': 'Emergency & planned shutoffs, water tankers, partial restoration, and resident enquiries',
    'view.shifts.title': 'Shift management & handover',
    'view.shifts.sub': 'Active shift log, auto-compiled operational snapshot, incoming acknowledgement, and exports',
    'view.network.title': 'Operational GIS workstation',
    'view.network.sub': 'Address catalog, boundary & network layers, polygon shutoff selection, and distance measurement',
    'view.assets.title': 'Infrastructure assets & PM',
    'view.assets.sub': 'Technical registry, inspection history, and preventive maintenance lifecycle',
    'view.crews.title': 'Workforce & crew scheduling',
    'view.crews.sub': 'Supervisors, specializations, equipment, service territories, and conflict-free dispatch',
    'view.analytics.title': 'Operational analytics',
    'view.analytics.sub': 'Transparent KPI formulas, period trends, click-to-drill-down, and CSV/JSON exports',
    'view.archive.title': 'Operations archive',
    'view.archive.sub': 'Completed work orders and restored service interruptions',
    'view.settings.title': 'Workstation preferences',
    'view.settings.sub': 'Account, language, alert subscriptions, and desktop security',
    'view.admin.title': 'Administration console',
    'view.admin.sub': 'Organization profile, territories, GIS imports, workflows, channels, users, audit log, and backups',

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
    'desk.addressLookupPlaceholder': 'Street and building number',
    'desk.mapOrders': 'Orders',
    'desk.mapCrews': 'Crews',
    'desk.mapAssets': 'Assets',
    'desk.source.phone': 'Phone',
    'desk.source.mobile': 'Mobile app',
    'desk.source.web': 'Web',
    'desk.source.sensor': 'Sensor',
    'desk.source.telegram': 'Telegram',
    'desk.source.walk_in': 'Walk-in',
    'desk.source.manual': 'Manual intake',
    'desk.hold.awaiting_parts': 'Waiting for parts',
    'desk.hold.awaiting_equipment': 'Waiting for equipment',
    'desk.hold.awaiting_excavation_permit': 'Waiting for excavation permit',
    'desk.hold.access_denied': 'Access denied',
    'desk.hold.weather': 'Weather delay',
    'desk.hold.awaiting_shutoff': 'Waiting for a shutoff',
    'desk.hold.third_party_utility': 'Waiting for another utility',
    'desk.hold.other': 'Work on hold',
    'desk.review.pending': 'Awaiting supervisor review',
    'desk.review.approved': 'Approved by supervisor',
    'desk.review.rework_requested': 'Returned for rework',
    'desk.addressLookupBtn': 'Inspect address',
    'desk.activeOutageAlert': 'Active outage at this address',
    'desk.logEnquiryBtn': 'Log enquiry on outage',
    'desk.createWoHere': 'Create work order here',
    'desk.all': 'All',
    'desk.waiting': 'Unassigned',
    'desk.urgent': 'High priority',
    'desk.overdue': 'Overdue',
    'desk.mine': 'My queue',
    'desk.waterSupply': 'Water supply',
    'desk.sewer': 'Wastewater',
    'desk.assignCrew': 'Assign crew',
    'desk.openFull': 'Open full record',
    'desk.conversation': 'Conversation',
    'desk.incident': 'Incident',
    'desk.followUp': 'Create follow-up',
    'desk.approve': 'Approve & close',
    'desk.rework': 'Request rework',

    // GIS Workstation
    'gis.layers': 'GIS Layers',
    'gis.layer.buildings': 'Address points / buildings',
    'gis.layer.boundaries': 'Territory boundaries',
    'gis.layer.features': 'Imported network geometries',
    'gis.layer.districts': 'Service districts',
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
    'gis.attribution': 'Map & address data attribution configured per organization',

    // Communication Center
    'comm.tab.omnichannel': 'Omnichannel Inbox',
    'comm.tab.legacy': 'Work Order & Support Threads',
    'comm.channel.all': 'All channels',
    'comm.channel.telegram': 'Telegram',
    'comm.channel.mobile': 'Mobile app',
    'comm.channel.phone': 'Phone',
    'comm.channel.web': 'Email / Web',
    'comm.channel.internal': 'Internal',
    'comm.syncTelegram': 'Sync Telegram',
    'comm.flushOutbox': 'Retry outbox',
    'comm.searchPlaceholder': 'Search contact, address, message…',
    'comm.composerPlaceholder': 'Write reply or internal dispatcher note…',
    'comm.contextTitle': 'Address and links',
    'comm.loadError': 'Could not load communication threads.',
    'comm.searchLabel': 'Search conversations', 'comm.channelFilter': 'Channel', 'comm.statusFilter': 'Status',
    'comm.allChannels': 'All channels', 'comm.allStatuses': 'All statuses', 'comm.channel.email': 'Email', 'comm.channel.webhook': 'External system', 'comm.channel.crm': 'External CRM',
    'comm.open': 'Open', 'comm.pending': 'Pending', 'comm.resolved': 'Resolved', 'comm.closed': 'Closed', 'comm.blocked': 'Blocked',
    'comm.visibility': 'Message visibility', 'comm.message': 'Message', 'comm.unread': 'Unread messages', 'comm.noteShort': 'Staff note',
    'comm.saveNote': 'Save note', 'comm.sendReply': 'Send reply', 'comm.notePlaceholder': 'Write a note for staff…', 'comm.replyPlaceholder': 'Write a reply…',
    'comm.attachment': 'Attachment', 'comm.attachmentWaiting': 'Download unavailable', 'comm.linkedOutage': 'Linked outage', 'comm.linkedIncident': 'Linked incident',
    'comm.contextEmpty': 'Select a thread to check active outages, recent complaints, and dispatch actions.',
    'comm.createRequest': 'Create Request',
    'comm.linkOutage': 'Link to Outage & Send ETA',
    'comm.internalNote': 'Internal note (staff only)',
    'comm.externalReply': 'External reply (customer)',
    'comm.send': 'Send',
    'comm.noThread': 'Select a conversation thread to inspect address context and respond.',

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
    'shifts.snapshot': 'Operational briefing',

    // Assets & PM
    'assets.generateDuePm': 'Generate due PM work orders',
    'assets.addPmSchedule': 'Add PM schedule',
    'assets.register': 'Register asset',

    // Admin
    'dataset.type.addresses': 'Addresses',
    'dataset.type.infrastructure': 'Infrastructure',
    'dataset.type.boundaries': 'Boundaries',
    'territory.type.service_territory': 'Service territory',
    'territory.type.city': 'City',
    'territory.type.branch': 'Branch',
    'territory.type.dispatch_center': 'Dispatch center',
    'diagnostics.title': 'System health',
    'diagnostics.refresh': 'Refresh health',
    'diagnostics.loading': 'Checking system health…',
    'diagnostics.release': 'API release',
    'diagnostics.storage': 'Database and schema',
    'diagnostics.maintenance': 'Last maintenance check',
    'diagnostics.escalation': 'Last escalation check',
    'diagnostics.unacknowledged': 'Unacknowledged escalations',
    'diagnostics.delivery': 'Queued / failed replies',
    'diagnostics.inactive': 'Inactive',
    'diagnostics.failed': 'Last check failed',
    'diagnostics.awaiting': 'Waiting for first check',
    'diagnostics.unavailable': 'Health details are unavailable. Check your connection and retry.',
    'admin.importRudny': 'Load Rudny Reference Dataset (3,121 OSM)',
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
    'outage.status.scheduled': 'Scheduled',
    'outage.status.active': 'Active',
    'outage.status.resolved': 'Restored',
    'outage.status.cancelled': 'Cancelled',
    'asset.condition.unknown': 'Unknown',
    'asset.condition.good': 'Good',
    'asset.condition.fair': 'Fair',
    'asset.condition.poor': 'Poor',
    'asset.condition.critical': 'Critical',
    'priority.low': 'Low',
    'priority.normal': 'Normal',
    'priority.high': 'High',
    'priority.critical': 'Critical',
    'domain.water_supply': 'Water supply',
    'domain.sewer': 'Wastewater / Sewer',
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
    'assets.ratedPressure': 'Номинальное давление',
    'assets.storageCapacity': 'Объём хранения',
    'gis.addressNearCoordinates': 'Найти адрес по координатам',
    'gis.noCatalogMatch': 'В каталоге нет совпадений. Адрес можно ввести вручную.',
    'provider.configure': 'Настроить подключение',
    'provider.mode': 'Режим',
    'provider.secret': 'Общий секрет',
    'provider.address': 'Адрес входящей почты',
    'provider.hotline': 'Телефон горячей линии',
    'provider.system': 'Внешняя система',
    'provider.save': 'Сохранить подключение',
    'provider.saved': 'Подключение сохранено.',
    'provider.retry': 'Повторить отправку',
    'provider.healthy': 'Работает',
    'provider.available': 'Доступно',
    'provider.setup_required': 'Требуется настройка',
    'provider.awaiting_activity': 'Ожидает подключения',
    'provider.disabled': 'Отключено',
    'provider.degraded': 'Сбой',
    'provider.mode.disabled': 'Отключено',
    'provider.mode.manual': 'Вручную',
    'provider.mode.webhook': 'Входящие через webhook',
    'provider.mode.smtp_relay': 'Почтовый шлюз',
    'provider.mode.api': 'API',
    'provider.mode.relay': 'Двусторонний шлюз',
    'region.terms': 'Терминология организации',
    'region.workOrderLabel': 'Наряды',
    'region.crewLabel': 'Полевые бригады',
    'region.districtLabel': 'Территория',
    'region.waterServiceLabel': 'Водоснабжение',
    'region.sewerServiceLabel': 'Водоотведение',
    'workflow.queue': 'Очередь контроля',
    'workflow.close': 'Закрыть',
    'workflow.awaiting': 'Ожидают проверки руководителя',
    'workflow.escalations': 'Эскалации',
    'workflow.history': 'Показать подтверждённые',
    'workflow.reviewNotes': 'Примечания к проверке',
    'workflow.approve': 'Одобрить и закрыть',
    'workflow.rework': 'Вернуть на доработку',
    'workflow.noReview': 'Нет нарядов, ожидающих проверки.',
    'workflow.unacknowledged': 'Не подтверждено',
    'workflow.breach': 'Срок SLA нарушен',
    'workflow.thresholdReached': 'Достигнут порог эскалации',
    'workflow.note': 'Примечание к подтверждению',
    'workflow.acknowledge': 'Подтвердить',
    'workflow.noEscalations': 'Нет эскалаций.',
    'workflow.slaClock': 'Порядок расчёта срока',
    'workflow.elapsed': 'Календарное время',
    'workflow.working': 'Рабочий календарь',
    'workflow.escalateTo': 'Кому направить эскалацию',
    'workflow.supervisor': 'Руководитель',
    'workflow.escalationsEnabled': 'Автоматическая эскалация',
    'workflow.onBreach': 'Эскалация при нарушении срока SLA',
    'workflow.priority': 'Приоритет',
    'workflow.slaMinutes': 'Базовый срок SLA, мин',
    'workflow.threshold': 'Эскалация через, мин (0 — отключено)',
    'workflow.approval': 'Одобрение руководителя',
    'workflow.approvalByType': 'Дополнительное одобрение по типу работ',
    'workflow.calendar': 'Рабочий календарь',
    'workflow.day0': 'Вс',
    'workflow.day1': 'Пн',
    'workflow.day2': 'Вт',
    'workflow.day3': 'Ср',
    'workflow.day4': 'Чт',
    'workflow.day5': 'Пт',
    'workflow.day6': 'Сб',
    'workflow.calendarStart': 'Начало работы',
    'workflow.calendarEnd': 'Окончание работы',
    'workflow.closures': 'Нерабочие даты (ГГГГ-ММ-ДД, по одной на строку)',
    'workflow.savePolicy': 'Сохранить правила',
    'workflow.templateName': 'Название шаблона',
    'workflow.category': 'Категория работ',
    'workflow.service': 'Служба',
    'workflow.workType': 'Тип работ',
    'workflow.escalationOverride': 'Срок эскалации шаблона, мин (0 — по общим правилам)',
    'workflow.automatic': 'Применять автоматически для этой категории',
    'workflow.templateEnabled': 'Шаблон активен',
    'workflow.checklistLines': 'Пункты чек-листа (по одному на строку)',
    'workflow.skillLines': 'Обязательные навыки (по одному на строку)',
    'workflow.materialLines': 'Плановые материалы (по одному на строку)',
    'workflow.equipmentLines': 'Обязательное оборудование (по одному на строку)',
    'workflow.saveTemplate': 'Сохранить шаблон',
    'workflow.newTemplate': 'Новый шаблон',
    'workflow.saveCategory': 'Сохранить категорию',
    'workflow.newCategory': 'Новая категория',
    'workflow.apply': 'Применить шаблон',
    'workflow.crewSkills': 'Навыки бригады (через запятую)',
    'workflow.autoSelection': 'Применить настройки категории',
    'workflow.applied': 'Шаблон работ применён.',
    'workflow.policySaved': 'Правила работ и эскалаций сохранены.',
    'workflow.templateSaved': 'Шаблон наряда сохранён.',
    'workflow.anyCategory': 'Любая категория (вручную)',
    'workflow.automaticShort': 'Автоматически',
    'workflow.manualShort': 'Вручную',
    'workflow.categorySaved': 'Категория и срок SLA сохранены.',
    // Brand & Shell
    'brand.subtitle': 'Управление водоканалом',
    'nav.group.dispatch': 'Диспетчерская',
    'nav.group.infra': 'ГИС и Сети',
    'nav.group.mgmt': 'Управление и Админ',
    'nav.desk': 'Пульт диспетчера',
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
    'topbar.searchPlaceholder': 'Поиск по рабочей области…',
    'topbar.connected': 'Подключено',
    'topbar.demoWorkspace': 'Демо-среда',
    'topbar.shiftActive': 'Смена активна',
    'topbar.shiftNone': 'Смена не открыта',
    'topbar.demoBadge': 'Синтетическая демонстрационная среда',

    // View titles & subtitles
    'view.desk.title': 'Пульт диспетчера',
    'view.desk.sub': 'Оперативная очередь заявок, карточка адреса 360° и управление бригадами',
    'view.incidents.title': 'Штаб инцидентов',
    'view.incidents.sub': 'Крупные аварии, затронутые дома, поэтапное восстановление и журнал событий',
    'view.dashboard.title': 'Оперативная сводка',
    'view.dashboard.sub': 'Состояние водоснабжения и водоотведения, активные отключения и готовность бригад',
    'view.workOrders.title': 'Наряды и заявки (CMMS)',
    'view.workOrders.sub': 'Водоснабжение и водоотведение, типы работ, причины задержек, чек-листы и контроль мастера',
    'view.messages.title': 'Омниканальный центр обращений',
    'view.messages.sub': 'Телефон, приложение, подключаемые Telegram/Email/Webhooks, внутренние заметки и заявки в 1 клик',
    'view.customers.title': 'Реестр абонентов и лицевых счетов',
    'view.customers.sub': 'Лицевые счета, приборы учёта, история обращений и статус интеграции биллинга',
    'view.outages.title': 'Управление отключениями',
    'view.outages.sub': 'Аварийные и плановые отключения, подвоз воды, частичное восстановление и обращения',
    'view.shifts.title': 'Смены и приём-сдача дежурства',
    'view.shifts.sub': 'Текущая смена, автосводка из БД, подтверждение приёмки и выгрузка журнала',
    'view.network.title': 'Оперативная ГИС-станция',
    'view.network.sub': 'Адресный каталог, границы и слои сетей, выделение зоны полигоном и замер расстояний',
    'view.assets.title': 'Инфраструктура и графики ППР',
    'view.assets.sub': 'Реестр сетей, задвижек, насосных и гидрантов, паспорта и полный цикл ППР',
    'view.crews.title': 'Бригады и планирование',
    'view.crews.sub': 'Мастера, специализации, спецтехника, обслуживаемые территории и контроль загрузки',
    'view.analytics.title': 'Операционная аналитика',
    'view.analytics.sub': 'Формулы KPI, сравнение периодов, детализация по клику и экспорт CSV/JSON',
    'view.archive.title': 'Оперативный архив',
    'view.archive.sub': 'Завершённые наряды-задания и восстановленные отключения',
    'view.settings.title': 'Параметры рабочего места',
    'view.settings.sub': 'Учётная запись, язык интерфейса, уведомления и защита рабочей станции',
    'view.admin.title': 'Панель администратора',
    'view.admin.sub': 'Профиль организации, территории, импорт ГИС, регламенты, каналы связи, пользователи и бэкапы',

    // Dispatch Desk & 360° Address Intelligence
    'desk.openWork': 'Открытые заявки',
    'desk.incidents': 'Инциденты',
    'desk.searchPlaceholder': 'Поиск по адресу, № заявки или заявителю (/)',
    'desk.fieldCrew': 'Выездная бригада',
    'desk.fieldChecklist': 'Чек-лист работ',
    'desk.addTaskPlaceholder': 'Добавить пункт чек-листа…',
    'desk.addBtn': 'Добавить',
    'desk.relatedReports': 'Связанные обращения жителей',
    'desk.activityTimeline': 'Журнал событий',
    'desk.expandMap': 'Развернуть карту',
    'desk.addressLookupPlaceholder': 'Улица и номер дома',
    'desk.mapOrders': 'Наряды',
    'desk.mapCrews': 'Бригады',
    'desk.mapAssets': 'Объекты',
    'desk.revision': 'Версия',
    'desk.coordinatesPending': 'Координаты не указаны',
    'desk.linkedIncident': 'Открыть связанный инцидент',
    'desk.coordinateIncident': 'Управление инцидентом',
    'desk.source.phone': 'Телефон',
    'desk.source.mobile': 'Мобильное приложение',
    'desk.source.web': 'Сайт',
    'desk.source.sensor': 'Датчик',
    'desk.source.telegram': 'Telegram',
    'desk.source.walk_in': 'Личный приём',
    'desk.source.manual': 'Ввод диспетчером',
    'desk.hold.awaiting_parts': 'Ожидание материалов',
    'desk.hold.awaiting_equipment': 'Ожидание оборудования',
    'desk.hold.awaiting_excavation_permit': 'Ожидание разрешения на раскопки',
    'desk.hold.access_denied': 'Нет доступа на объект',
    'desk.hold.weather': 'Задержка из-за погоды',
    'desk.hold.awaiting_shutoff': 'Ожидание отключения',
    'desk.hold.third_party_utility': 'Ожидание смежной службы',
    'desk.hold.other': 'Работы приостановлены',
    'desk.followUpFlagged': 'Нужен повторный выезд',
    'desk.review.pending': 'Ожидает проверки руководителя',
    'desk.review.approved': 'Одобрено руководителем',
    'desk.review.rework_requested': 'Возвращено на доработку',
    'desk.addressLookupBtn': 'Проверить адрес',
    'desk.activeOutageAlert': 'По этому адресу действует отключение',
    'desk.logEnquiryBtn': 'Зафиксировать обращение к отключению',
    'desk.createWoHere': 'Создать заявку по адресу',
    'desk.all': 'Все',
    'desk.waiting': 'Без бригады',
    'desk.urgent': 'Срочные',
    'desk.overdue': 'Просроченные',
    'desk.mine': 'Мои заявки',
    'desk.waterSupply': 'Водоснабжение',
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
    'gis.layer.buildings': 'Адресные точки и здания',
    'gis.layer.boundaries': 'Границы территорий',
    'gis.layer.features': 'Импортированные сети',
    'gis.layer.districts': 'Районы обслуживания',
    'gis.layer.workOrders': 'Заявки и наряды',
    'gis.layer.incidents': 'Инциденты',
    'gis.layer.outages': 'Отключения',
    'gis.layer.assets': 'Объекты сети',
    'gis.layer.crews': 'Выездные бригады (GPS по смене)',
    'gis.layer.network': 'Внешний слой сетей',
    'gis.tool.polygon': 'Полигон отключения',
    'gis.tool.measure': 'Линейка',
    'gis.tool.clear': 'Сбросить выделение',
    'gis.tool.createOutage': 'Создать отключение по зоне',
    'gis.tool.createWo': 'Создать заявку здесь',
    'gis.attribution': 'Атрибуция карты и данных настраивается на уровне организации',

    // Communication Center
    'comm.tab.omnichannel': 'Омниканальные обращения',
    'comm.tab.legacy': 'Чаты по нарядам и техподдержка',
    'comm.channel.all': 'Все каналы',
    'comm.channel.telegram': 'Telegram',
    'comm.channel.mobile': 'Приложение',
    'comm.channel.phone': 'Телефон',
    'comm.channel.web': 'Email / Веб',
    'comm.channel.internal': 'Внутренние',
    'comm.syncTelegram': 'Опросить Telegram',
    'comm.flushOutbox': 'Повторить отправку',
    'comm.searchPlaceholder': 'Поиск контакта, адреса, текста…',
    'comm.composerPlaceholder': 'Введите ответ абоненту или внутреннюю заметку…',
    'comm.contextTitle': 'Адрес и связи',
    'comm.loadError': 'Не удалось загрузить диалоги.',
    'comm.searchLabel': 'Поиск диалогов', 'comm.channelFilter': 'Канал', 'comm.statusFilter': 'Статус',
    'comm.allChannels': 'Все каналы', 'comm.allStatuses': 'Все статусы', 'comm.channel.email': 'Эл. почта', 'comm.channel.webhook': 'Внешняя система', 'comm.channel.crm': 'Внешняя CRM',
    'comm.open': 'Открыт', 'comm.pending': 'На рассмотрении', 'comm.resolved': 'Обработан', 'comm.closed': 'Закрыт', 'comm.blocked': 'Заблокирован',
    'comm.visibility': 'Получатели сообщения', 'comm.message': 'Сообщение', 'comm.unread': 'Непрочитанные сообщения', 'comm.noteShort': 'Служебная заметка',
    'comm.saveNote': 'Сохранить заметку', 'comm.sendReply': 'Отправить ответ', 'comm.notePlaceholder': 'Напишите заметку для сотрудников…', 'comm.replyPlaceholder': 'Напишите ответ…',
    'comm.attachment': 'Вложение', 'comm.attachmentWaiting': 'Вложение пока недоступно', 'comm.linkedOutage': 'Связанное отключение', 'comm.linkedIncident': 'Связанная авария',
    'comm.contextEmpty': 'Выберите диалог, чтобы проверить активные отключения, заявки и объекты сети.',
    'comm.createRequest': 'Создать заявку',
    'comm.linkOutage': 'Привязать к отключению и ответить с ETA',
    'comm.internalNote': 'Внутренняя заметка (только персонал)',
    'comm.externalReply': 'Ответ абоненту',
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
    'shifts.pendingDecisions': 'Нерешённые инженерные / управленческие вопросы',
    'shifts.history': 'Журнал приёмов-сдач смен',
    'shifts.snapshot': 'Оперативная сводка',

    // Assets & PM
    'assets.generateDuePm': 'Сформировать наряды ППР по графику',
    'assets.addPmSchedule': 'Добавить график ППР',
    'assets.register': 'Добавить объект',

    // Admin
    'dataset.type.addresses': 'Адреса',
    'dataset.type.infrastructure': 'Инфраструктура',
    'dataset.type.boundaries': 'Границы',
    'territory.type.service_territory': 'Зона обслуживания',
    'territory.type.city': 'Город',
    'territory.type.branch': 'Филиал',
    'territory.type.dispatch_center': 'Диспетчерский центр',
    'diagnostics.title': 'Состояние системы',
    'diagnostics.refresh': 'Обновить состояние',
    'diagnostics.loading': 'Проверка состояния…',
    'diagnostics.release': 'Версия API',
    'diagnostics.storage': 'База данных и схема',
    'diagnostics.maintenance': 'Последняя проверка ППР',
    'diagnostics.escalation': 'Последняя проверка эскалаций',
    'diagnostics.unacknowledged': 'Неподтверждённые эскалации',
    'diagnostics.delivery': 'В очереди / с ошибкой',
    'diagnostics.inactive': 'Не запущено',
    'diagnostics.failed': 'Ошибка последней проверки',
    'diagnostics.awaiting': 'Ожидание первой проверки',
    'diagnostics.unavailable': 'Не удалось получить данные. Проверьте подключение и повторите попытку.',
    'admin.importRudny': 'Загрузить эталонный каталог Рудного (3 121 OSM)',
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
    'outage.status.scheduled': 'Запланировано',
    'outage.status.active': 'Действует',
    'outage.status.resolved': 'Восстановлено',
    'outage.status.cancelled': 'Отменено',
    'asset.condition.unknown': 'Неизвестно',
    'asset.condition.good': 'Хорошее',
    'asset.condition.fair': 'Удовлетворительное',
    'asset.condition.poor': 'Плохое',
    'asset.condition.critical': 'Критическое',
    'asset.status.operational': 'В эксплуатации',
    'asset.status.maintenance': 'На обслуживании',
    'asset.status.out_of_service': 'Не работает',
    'asset.status.retired': 'Выведен из эксплуатации',
    'asset.type.water_main': 'Водовод',
    'asset.type.sewer_line': 'Канализационный коллектор',
    'asset.type.valve': 'Задвижка',
    'asset.type.hydrant': 'Гидрант',
    'asset.type.manhole': 'Смотровой колодец',
    'asset.type.pumping_station': 'Насосная станция',
    'asset.type.reservoir': 'Резервуар',
    'asset.type.meter': 'Счётчик',
    'asset.type.pipe': 'Трубопровод',
    'asset.type.pump': 'Насос',
    'asset.type.sensor': 'Датчик',
    'asset.type.other': 'Другое',
    'priority.low': 'Низкий',
    'priority.normal': 'Обычный',
    'priority.high': 'Высокий',
    'priority.critical': 'Аварийный',
    'domain.water_supply': 'Водоснабжение',
    'domain.sewer': 'Водоотведение',
    'domain.general': 'Общее',
    'workType.emergency': 'Аварийная',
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
const originalContent = new WeakMap();
let orgDefaultLang = 'en';
let userPreferredLang = null;

export function registerLocale(code, translations) {
  const key = String(code || '').trim().toLowerCase();
  if (!key || !translations || typeof translations !== 'object') return;
  DICT[key] = { ...(DICT[key] || {}), ...translations };
}

export function getAvailableLocales() {
  return Object.keys(DICT);
}

export function setOrgDefaultLang(lang) {
  const key = String(lang || '').trim().toLowerCase();
  orgDefaultLang = DICT[key] ? key : 'en';
}

export function setUserPreferredLang(lang) {
  userPreferredLang = DICT[lang] ? lang : '';
}

export function getLang() {
  if (userPreferredLang !== null) return userPreferredLang || orgDefaultLang;
  try {
    const saved = localStorage.getItem(LANG_STORAGE_KEY);
    if (saved && DICT[saved]) return saved;
  } catch { /* ignore */ }
  return orgDefaultLang || 'en';
}

export function setLang(lang) {
  const key = String(lang || '').trim().toLowerCase();
  const next = DICT[key] ? key : 'en';
  if (userPreferredLang !== null) {
    userPreferredLang = next;
  } else {
    try { localStorage.setItem(LANG_STORAGE_KEY, next); } catch { /* ignore */ }
  }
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
  const fallback = (element, key, value) => {
    if (!originalContent.has(element)) originalContent.set(element, {});
    const values = originalContent.get(element);
    values[key] ??= value;
    return values[key];
  };
  for (const el of root.querySelectorAll('[data-i18n]')) {
    const original = fallback(el, 'text', el.textContent);
    el.textContent = appConfig.terminology[el.dataset.orgTerm] || t(el.dataset.i18n, original);
  }
  for (const attr of ['placeholder', 'title', 'aria-label']) {
    for (const el of root.querySelectorAll(`[data-i18n-${attr}]`)) {
      const original = fallback(el, attr, el.getAttribute(attr) || '');
      el.setAttribute(attr, t(el.getAttribute(`data-i18n-${attr}`), original));
    }
  }
}

export function localeTag(lang = getLang()) {
  return lang === 'ru' ? 'ru-RU' : 'en-US';
}

export function formatNumber(value, lang = getLang()) {
  const num = Number(value);
  if (!Number.isFinite(num)) return '0';
  return new Intl.NumberFormat(localeTag(lang)).format(num);
}

export function formatCurrencyAmount(cents, currency = 'USD', lang = getLang()) {
  const amount = Number(cents || 0) / 100;
  try {
    return new Intl.NumberFormat(localeTag(lang), { style: 'currency', currency }).format(amount);
  } catch {
    return `${currency} ${amount.toFixed(2)}`;
  }
}

export function formatOrgDateTime(iso, timeZone = 'UTC', lang = getLang()) {
  if (!iso) return '—';
  try {
    return new Intl.DateTimeFormat(localeTag(lang), {
      timeZone,
      year: 'numeric',
      month: 'short',
      day: 'numeric',
      hour: '2-digit',
      minute: '2-digit'
    }).format(new Date(iso));
  } catch {
    return new Date(iso).toLocaleString(localeTag(lang));
  }
}

export function localizedStatus(status) {
  return t(`status.${status}`, status);
}

export function localizedPriority(priority) {
  return t(`priority.${priority}`, priority);
}

export function localizedDomain(domain) {
  if (domain === 'water_supply' && appConfig.terminology.waterServiceLabel) return appConfig.terminology.waterServiceLabel;
  if (domain === 'sewer' && appConfig.terminology.sewerServiceLabel) return appConfig.terminology.sewerServiceLabel;
  return t(`domain.${domain || 'water_supply'}`, domain || 'water_supply');
}

export function localizedWorkType(workType) {
  return t(`workType.${workType || 'emergency'}`, workType || 'emergency');
}

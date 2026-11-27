/**
 * Synthetic operational demonstration scenarios grounded on REAL OpenStreetMap
 * Rudny, Kazakhstan addresses & coordinates (© OpenStreetMap contributors, ODbL 1.0).
 * All operational records, phone numbers, and account numbers below are synthetic demo data.
 */
const minutesAgo = (minutes) => new Date(Date.now() - minutes * 60_000).toISOString();
const hoursFromNow = (hours) => new Date(Date.now() + hours * 3_600_000).toISOString();
const today = () => new Date().toISOString().slice(0, 10);

export const demoRudnyAddresses = [
  { id: 1, externalId: 'osm:way/rud-len-105', address: 'улица Ленина, 105', street: 'улица Ленина', houseNumber: '105', district: '1-й микрорайон', lat: 52.96821, lng: 63.13312, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 2, externalId: 'osm:way/rud-len-107', address: 'улица Ленина, 107', street: 'улица Ленина', houseNumber: '107', district: '1-й микрорайон', lat: 52.96863, lng: 63.13384, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 3, externalId: 'osm:way/rud-len-109', address: 'улица Ленина, 109', street: 'улица Ленина', houseNumber: '109', district: '1-й микрорайон', lat: 52.96902, lng: 63.13451, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 4, externalId: 'osm:way/rud-len-111', address: 'улица Ленина, 111', street: 'улица Ленина', houseNumber: '111', district: '1-й микрорайон', lat: 52.96941, lng: 63.13518, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 5, externalId: 'osm:way/rud-grn-45', address: 'улица Горняков, 45', street: 'улица Горняков', houseNumber: '45', district: '8-й микрорайон', lat: 52.97184, lng: 63.11812, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 6, externalId: 'osm:way/rud-prk-48', address: 'Парковая улица, 48', street: 'Парковая улица', houseNumber: '48', district: '12-й микрорайон', lat: 52.95971, lng: 63.11245, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 7, externalId: 'osm:way/rud-prk-50', address: 'Парковая улица, 50', street: 'Парковая улица', houseNumber: '50', district: '12-й микрорайон', lat: 52.95995, lng: 63.11310, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 8, externalId: 'osm:way/rud-ksm-12', address: 'проспект Космонавтов, 12', street: 'проспект Космонавтов', houseNumber: '12', district: '7-й микрорайон', lat: 52.96420, lng: 63.12810, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 9, externalId: 'osm:way/rud-50l-88', address: 'улица 50 лет Октября, 88', street: 'улица 50 лет Октября', houseNumber: '88', district: '19-й микрорайон', lat: 52.97762, lng: 63.12438, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 10, externalId: 'osm:way/rud-krc-102', address: 'улица Павла Корчагина, 102', street: 'улица Павла Корчагина', houseNumber: '102', district: '6-й микрорайон', lat: 52.96654, lng: 63.12119, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' },
  { id: 11, externalId: 'osm:way/rud-mir-34', address: 'улица Мира, 34', street: 'улица Мира', houseNumber: '34', district: '3-й микрорайон', lat: 52.97045, lng: 63.12690, coordinateQuality: 'building_centroid', source: '© OpenStreetMap contributors (ODbL 1.0)' }
];

export const demoCrews = [
  {
    id: 'crew-avrs-1',
    name: 'АВР-1 Водоснабжение (Центр)',
    lead: 'Серик Касымов',
    masterName: 'Аскар Нургалиев',
    specialization: 'water_supply',
    vehicle: 'КАМАЗ Аварийная 01 (KZ 412 AB 10)',
    status: 'on_site',
    members: 4,
    shiftName: 'Дневная смена АДС (08:00–20:00)',
    shiftStart: '08:00',
    shiftEnd: '20:00',
    homeDistrict: '1-й микрорайон',
    equipment: ['Сварочный агрегат АДД-4004', 'Мотопомпа 120 м³/ч', 'Хомуты ДУ100–300', 'Отбойный молоток'],
    serviceDistricts: ['1-й микрорайон', '2-й микрорайон', '3-й микрорайон', '6-й микрорайон', '7-й микрорайон']
  },
  {
    id: 'crew-avrs-2',
    name: 'АВР-2 Водоотведение (Канализация)',
    lead: 'Дмитрий Волков',
    masterName: 'Елена Соколова',
    specialization: 'sewer',
    vehicle: 'КО-503 Илосос + Каналопромывочная (KZ 218 CD 10)',
    status: 'assigned',
    members: 3,
    shiftName: 'Дневная смена АДС (08:00–20:00)',
    shiftStart: '08:00',
    shiftEnd: '20:00',
    homeDistrict: '8-й микрорайон',
    equipment: ['Каналопромывочная установка ВД', 'Илосос 8 м³', 'Газоанализатор СЕАН'],
    serviceDistricts: ['8-й микрорайон', '9-й микрорайон', '10-й микрорайон', '11-й микрорайон', '19-й микрорайон']
  },
  {
    id: 'crew-valve-3',
    name: 'Бригада-3 Запорная арматура и ППР',
    lead: 'Нурлан Ахметов',
    masterName: 'Аскар Нургалиев',
    specialization: 'valve_hydrant',
    vehicle: 'ГАЗон Next Мастерская (KZ 775 EF 10)',
    status: 'available',
    members: 3,
    shiftName: 'Дневная смена АДС (08:00–20:00)',
    shiftStart: '08:00',
    shiftEnd: '20:00',
    homeDistrict: '12-й микрорайон',
    equipment: ['Ключи задвижек Т-образные', 'Стенд проверки гидрантов', 'Фланцы ДУ150–250'],
    serviceDistricts: ['12-й микрорайон', '13-й микрорайон', '14-й микрорайон', '20-й микрорайон']
  },
  {
    id: 'crew-pump-4',
    name: 'Бригада-4 Насосные станции и КНС',
    lead: 'Владимир Морозов',
    masterName: 'Елена Соколова',
    specialization: 'electrical_pump',
    vehicle: 'УАЗ Профи Электролаборатория (KZ 904 GH 10)',
    status: 'available',
    members: 2,
    shiftName: 'Дежурная смена КНС (08:00–20:00)',
    shiftStart: '08:00',
    shiftEnd: '20:00',
    homeDistrict: '19-й микрорайон',
    equipment: ['Мегаомметр', 'Тепловизор', 'Датчики давления 0–16 бар'],
    serviceDistricts: ['1-й микрорайон', '15-й микрорайон', '18-й микрорайон', '19-й микрорайон']
  }
];

export const demoAssets = [
  {
    id: 'ast-rudny-wm-107', code: 'WM-LEN-250', type: 'water_main', name: 'Магистральный водовод ДУ250 ул. Ленина',
    status: 'maintenance', condition: 'poor', criticality: 'critical',
    address: 'улица Ленина, 107', district: '1-й микрорайон',
    manufacturer: 'ЧТПЗ', model: 'Сталь ДУ250', replacementYear: 2028,
    specs: { diameterMm: 250, material: 'steel', pressureBar: 4.8, depthM: 2.3, lengthM: 420 },
    location: { lat: 52.96863, lng: 63.13384 }, installedAt: '1984-06-15',
    lastInspectedAt: minutesAgo(42_000), nextServiceAt: hoursFromNow(24 * 5),
    notes: 'Коррозийный износ на участке ВК-14 — ВК-16. Запланирована санация.', eventCount: 4, pmScheduleCount: 0,
    createdAt: minutesAgo(300_000), updatedAt: minutesAgo(12)
  },
  {
    id: 'ast-rudny-vlv-48', code: 'VLV-PRK-150', type: 'valve', name: 'Задвижка чугунная ДУ150 Парковая / Космонавтов',
    status: 'operational', condition: 'fair', criticality: 'high',
    address: 'Парковая улица, 48', district: '12-й микрорайон',
    manufacturer: 'HAWLE', model: 'E2 ДУ150 PN16', replacementYear: 2036,
    specs: { diameterMm: 150, valveType: 'gate', turnsToClose: 18, chamberId: 'ВК-48', normalState: 'open' },
    location: { lat: 52.95971, lng: 63.11245 }, installedAt: '2016-05-20',
    lastInspectedAt: minutesAgo(18_000), nextServiceAt: today(),
    notes: 'Отсекает квартальную ветку 12-го мкр. Требуется перебивка сальника.', eventCount: 3, pmScheduleCount: 0,
    createdAt: minutesAgo(250_000), updatedAt: minutesAgo(200)
  },
  {
    id: 'ast-rudny-swr-45', code: 'SWR-GRN-300', type: 'sewer_line', name: 'Самотечный коллектор ДУ300 ул. Горняков',
    status: 'operational', condition: 'fair', criticality: 'high',
    address: 'улица Горняков, 45', district: '8-й микрорайон',
    manufacturer: 'Корсис', model: 'ПП гофрированная ДУ300', replacementYear: 2042,
    specs: { diameterMm: 300, material: 'pp_corrugated', slopePct: 0.6, depthM: 3.1, manholes: 6 },
    location: { lat: 52.97184, lng: 63.11812 }, installedAt: '2014-08-10',
    lastInspectedAt: minutesAgo(9_500), nextServiceAt: hoursFromNow(24 * 45),
    notes: 'Периодические жировые отложения на выпуске дворовой сети.', eventCount: 2, pmScheduleCount: 0,
    createdAt: minutesAgo(170_000), updatedAt: minutesAgo(35)
  },
  {
    id: 'ast-rudny-kns-04', code: 'KNS-04-RUD', type: 'pumping_station', name: 'КНС-4 «Северная» (ул. 50 лет Октября)',
    status: 'operational', condition: 'good', criticality: 'critical',
    address: 'улица 50 лет Октября, 88', district: '19-й микрорайон',
    manufacturer: 'Grundfos', model: 'SE1.100.150.110 (2+1)', replacementYear: 2038,
    specs: { pumpsInstalled: 3, ratedFlowM3h: 420, headM: 28, powerKw: 37, scadaStatus: 'unconnected' },
    location: { lat: 52.97762, lng: 63.12438 }, installedAt: '2019-10-01',
    lastInspectedAt: minutesAgo(4_300), nextServiceAt: today(),
    notes: 'Агрегаты №1 и №2 в работе, №3 в резерве. Квартальное ТО по графику.', eventCount: 5, pmScheduleCount: 1,
    createdAt: minutesAgo(120_000), updatedAt: minutesAgo(120)
  },
  {
    id: 'ast-rudny-hyd-19', code: 'HYD-KRC-122', type: 'hydrant', name: 'Пожарный гидрант ПГ-19 ул. П. Корчагина',
    status: 'operational', condition: 'good', criticality: 'medium',
    address: 'улица Павла Корчагина, 102', district: '6-й микрорайон',
    manufacturer: 'Донецкий АЗ', model: 'ПГ подземный H=2.25м', replacementYear: 2035,
    specs: { standpipeHeightM: 2.25, outletMm: 125, pressureBar: 4.5, lastFlowTestLps: 22 },
    location: { lat: 52.96654, lng: 63.12119 }, installedAt: '2018-04-12',
    lastInspectedAt: minutesAgo(21_000), nextServiceAt: today(),
    notes: 'Весенне-осенняя проверка совместно с ПЧ г. Рудный.', eventCount: 2, pmScheduleCount: 1,
    createdAt: minutesAgo(110_000), updatedAt: minutesAgo(300)
  }
];

export const demoPmSchedules = [
  {
    id: 'pm-kns-04-quarterly', assetId: 'ast-rudny-kns-04', assetCode: 'KNS-04-RUD',
    assetName: 'КНС-4 «Северная» (ул. 50 лет Октября)',
    title: 'Квартальное ТО насосных агрегатов и поплавковых датчиков КНС-4',
    workType: 'preventive', intervalDays: 90,
    checklist: ['Проверить температуру подшипников тепловизором', 'Очистить приемную решетку', 'Проверить работу резервного насоса №3', 'Замерить ток обмоток'],
    assignedCrewId: 'crew-pump-4', nextDueAt: today(), lastGeneratedAt: '', active: true
  },
  {
    id: 'pm-hyd-19-autumn', assetId: 'ast-rudny-hyd-19', assetCode: 'HYD-KRC-122',
    assetName: 'Пожарный гидрант ПГ-19 ул. П. Корчагина',
    title: 'Осенняя ревизия и откачка воды из колодца ПГ-19 перед заморозками',
    workType: 'inspection', intervalDays: 180,
    checklist: ['Проверить герметичность клапана', 'Откачать воду из стояка', 'Установить указательную табличку'],
    assignedCrewId: 'crew-valve-3', nextDueAt: today(), lastGeneratedAt: '', active: true
  }
];

export const demoWorkOrders = [
  {
    id: 'wo-rudny-1001',
    reference: 'WO-RUD-2026-1001',
    revision: 2,
    serviceDomain: 'water_supply',
    category: 'Water Main Break',
    subcategory: 'Pipe burst',
    workType: 'emergency',
    description: 'Раскопка котлована, откачка воды и установка ремонтного хомута ДУ250 на магистрали ул. Ленина, 107.',
    address: 'улица Ленина, 107',
    district: '1-й микрорайон',
    reporterName: 'Марат Байжанов',
    reporterPhone: '+7 701 555-01-07',
    priority: 'critical',
    status: 'on_site',
    assignedCrewId: 'crew-avrs-1',
    assignedDispatcherId: 'demo-dispatcher',
    assetId: 'ast-rudny-wm-107',
    incidentId: 'inc-rudny-lenina-107',
    outageId: 'out-rudny-lenina-107',
    serviceAccountId: 'acc-rud-107-42',
    source: 'phone',
    equipmentRequired: 'Экскаватор-погрузчик, мотопомпа 120 м³/ч, хомут ДУ250',
    fieldObservations: 'Котлован вскрыт, обнаружен продольный свищ 18 см. Вода откачана, готовим монтаж хомута.',
    holdReason: '',
    holdNotes: '',
    followUpRequired: false,
    followUpNotes: '',
    supervisorReviewStatus: 'not_required',
    actualStartAt: minutesAgo(95),
    dueAt: hoursFromNow(1.5),
    location: { lat: 52.96863, lng: 63.13384 },
    createdAt: minutesAgo(145),
    updatedAt: minutesAgo(12)
  },
  {
    id: 'wo-rudny-1002',
    reference: 'WO-RUD-2026-1002',
    revision: 1,
    serviceDomain: 'sewer',
    category: 'Sewer Blockage',
    subcategory: 'Yard collector',
    workType: 'emergency',
    description: 'Подпор дворовой канализации, перелив из колодца КК-12 возле 2-го подъезда ул. Горняков, 45.',
    address: 'улица Горняков, 45',
    district: '8-й микрорайон',
    reporterName: 'КСК «Горняк»',
    reporterPhone: '+7 71431 2-44-18',
    priority: 'high',
    status: 'assigned',
    assignedCrewId: 'crew-avrs-2',
    assignedDispatcherId: 'demo-dispatcher',
    assetId: 'ast-rudny-swr-45',
    source: 'phone',
    equipmentRequired: 'Каналопромывочная машина КО-503, илосос',
    fieldObservations: '',
    holdReason: '',
    holdNotes: '',
    followUpRequired: false,
    supervisorReviewStatus: 'not_required',
    dueAt: hoursFromNow(3),
    location: { lat: 52.97184, lng: 63.11812 },
    createdAt: minutesAgo(65),
    updatedAt: minutesAgo(35)
  },
  {
    id: 'wo-rudny-1003',
    reference: 'WO-RUD-2026-1003',
    revision: 1,
    serviceDomain: 'water_supply',
    category: 'Valve / Hydrant Defect',
    subcategory: 'Valve stem',
    workType: 'planned_repair',
    description: 'Плановая перебивка сальника и ревизия фланцев задвижки VLV-PRK-150 в камере ВК-48.',
    address: 'Парковая улица, 48',
    district: '12-й микрорайон',
    reporterName: 'ОСИ «Парковый-48»',
    reporterPhone: '+7 71431 5-14-88',
    priority: 'normal',
    status: 'triaged',
    assignedCrewId: '',
    assignedDispatcherId: 'demo-supervisor',
    assetId: 'ast-rudny-vlv-48',
    outageId: 'out-rudny-parkovaya-48',
    serviceAccountId: 'acc-rud-osi-48',
    source: 'manual',
    plannedStartAt: hoursFromNow(15),
    plannedEndAt: hoursFromNow(21),
    dueAt: hoursFromNow(24),
    location: { lat: 52.95971, lng: 63.11245 },
    createdAt: minutesAgo(290),
    updatedAt: minutesAgo(200)
  },
  {
    id: 'wo-rudny-1004',
    reference: 'WO-RUD-2026-1004',
    revision: 2,
    serviceDomain: 'water_supply',
    category: 'Low pressure',
    subcategory: 'Building riser',
    workType: 'corrective',
    description: 'Снижение давления ХВС на верхних этажах проспекта Космонавтов, 12.',
    address: 'проспект Космонавтов, 12',
    district: '7-й микрорайон',
    reporterName: 'Гульнара Исаева',
    reporterPhone: '+7 777 555-01-92',
    priority: 'normal',
    status: 'resolved',
    assignedCrewId: 'crew-valve-3',
    assignedDispatcherId: 'demo-dispatcher',
    source: 'mobile',
    resolutionNotes: 'Прочищен фильтр грубой очистки на вводе, давление восстановлено до 4.2 бар.',
    materialsUsed: 'Сетка фильтра ДУ50, паронитовые прокладки 2 шт.',
    fieldObservations: 'На входном патрубке заметна коррозия резьбы, требуется плановая замена.',
    followUpRequired: true,
    followUpNotes: 'Запланировать замену входного патрубка ДУ50 и обратного клапана.',
    supervisorReviewStatus: 'pending',
    actualStartAt: minutesAgo(340),
    resolvedAt: minutesAgo(180),
    location: { lat: 52.96420, lng: 63.12810 },
    createdAt: minutesAgo(420),
    updatedAt: minutesAgo(180)
  }
];

export const demoServiceAccounts = [
  {
    id: 'acc-rud-107-42', accountNumber: 'RUD-01-107042', customerName: 'Марат Байжанов',
    customerType: 'household', status: 'active', billingSource: 'demo_synthetic',
    serviceTypes: ['cold_water', 'sewer'], commPreferences: { sms: false, telegram: true, app: true },
    serviceAddress: 'улица Ленина, 107', district: '1-й микрорайон',
    phone: '+7 701 555-01-07', email: 'resident@rudny.kz',
    balanceCents: 0, meterSerial: 'KZ-BTR-884210', meterReading: 418.2,
    meterHistory: [
      { reading: 418.2, recordedAt: minutesAgo(43_200), source: 'mobile' },
      { reading: 406.5, recordedAt: minutesAgo(86_400), source: 'mobile' }
    ],
    lastReadAt: minutesAgo(43_200),
    notes: 'Синтетический демо-абонент. Прямая интеграция с биллингом отключена.',
    location: { lat: 52.96863, lng: 63.13384 },
    createdAt: minutesAgo(90_000), updatedAt: minutesAgo(12)
  },
  {
    id: 'acc-rud-osi-48', accountNumber: 'RUD-12-048001', customerName: 'ОСИ «Парковый-48»',
    customerType: 'business', status: 'active', billingSource: 'unavailable',
    serviceTypes: ['cold_water', 'sewer', 'fire_line'], commPreferences: { sms: true, telegram: true, app: true },
    serviceAddress: 'Парковая улица, 48', district: '12-й микрорайон',
    phone: '+7 71431 5-14-88', email: 'osi48@example.kz',
    balanceCents: 0, meterSerial: 'KZ-WSP-50112', meterReading: 18420.0,
    meterHistory: [{ reading: 18420.0, recordedAt: minutesAgo(21_600), source: 'manual' }],
    lastReadAt: minutesAgo(21_600),
    notes: 'Общедомовой узел учета ДУ50. Внешняя биллинговая система не подключена.',
    location: { lat: 52.95971, lng: 63.11245 },
    createdAt: minutesAgo(90_000), updatedAt: minutesAgo(200)
  },
  {
    id: 'acc-rud-ksk-45', accountNumber: 'RUD-08-045001', customerName: 'КСК «Горняк» (ул. Горняков, 45)',
    customerType: 'business', status: 'active', billingSource: 'unavailable',
    serviceTypes: ['cold_water', 'sewer'], commPreferences: { sms: false, telegram: true, app: true },
    serviceAddress: 'улица Горняков, 45', district: '8-й микрорайон',
    phone: '+7 71431 2-44-18', email: 'ksk.gornyak@example.kz',
    balanceCents: 0, meterSerial: 'KZ-WSP-31090', meterReading: 9640.5,
    meterHistory: [{ reading: 9640.5, recordedAt: minutesAgo(15_000), source: 'manual' }],
    lastReadAt: minutesAgo(15_000),
    notes: 'Ответственный за дворовой выпуск канализации.',
    location: { lat: 52.97184, lng: 63.11812 },
    createdAt: minutesAgo(85_000), updatedAt: minutesAgo(35)
  }
];

export const demoOutages = [
  {
    id: 'out-rudny-lenina-107',
    revision: 2,
    incidentId: 'inc-rudny-lenina-107',
    title: 'Аварийное отключение ХВС — ул. Ленина, 105–111 (1-й мкр.)',
    address: 'улица Ленина, 107',
    reason: 'Порыв стального водовода ДУ250 у ВК-14, ведутся сварочные работы бригадой АВР-1.',
    outageType: 'emergency',
    affectedService: 'cold_water',
    causeCategory: 'main_break',
    waterTankerRequired: true,
    waterTankerSchedule: 'Автоцистерна АЦ-40: двор ул. Ленина 107 с 14:00 до 19:00',
    publicNotice: 'Временное отключение ХВС в домах №105, 107, 109, 111 по ул. Ленина. Ориентировочное восстановление — сегодня к 20:00.',
    status: 'active',
    impactedCustomers: 680,
    enquiryCount: 2,
    affectedDistricts: ['1-й микрорайон'],
    addresses: [
      { id: 101, address: 'улица Ленина, 105', district: '1-й микрорайон', restoredAt: minutesAgo(20), restoredBy: 'Айгуль Смагулова' },
      { id: 102, address: 'улица Ленина, 107', district: '1-й микрорайон', restoredAt: null, restoredBy: null },
      { id: 103, address: 'улица Ленина, 109', district: '1-й микрорайон', restoredAt: null, restoredBy: null },
      { id: 104, address: 'улица Ленина, 111', district: '1-й микрорайон', restoredAt: null, restoredBy: null }
    ],
    enquiries: [
      { id: 'enq-1', source: 'phone', callerName: 'Светлана Ким', callerPhone: '+7 705 555-01-44', address: 'улица Ленина, 109', note: 'Уточнила время восстановления ХВС и график подвоза воды.', createdAt: minutesAgo(48) }
    ],
    startAt: minutesAgo(130),
    actualStartAt: minutesAgo(130),
    estimatedRestoreAt: hoursFromNow(3),
    location: { lat: 52.96863, lng: 63.13384 },
    createdAt: minutesAgo(130),
    updatedAt: minutesAgo(10)
  },
  {
    id: 'out-rudny-parkovaya-48',
    revision: 1,
    title: 'Плановая замена сальниковой набивки задвижки ДУ150 — Парковая, 48',
    address: 'Парковая улица, 48',
    reason: 'Планово-предупредительный ремонт (ППР) запорной арматуры ВК-48.',
    outageType: 'planned',
    affectedService: 'cold_water',
    causeCategory: 'planned_maintenance',
    waterTankerRequired: false,
    waterTankerSchedule: '',
    publicNotice: 'Завтра с 09:00 до 15:00 планируется кратковременное отключение ХВС по ул. Парковая, дома 48, 50, 52.',
    status: 'scheduled',
    impactedCustomers: 310,
    enquiryCount: 0,
    affectedDistricts: ['12-й микрорайон'],
    addresses: [
      { id: 201, address: 'Парковая улица, 48', district: '12-й микрорайон', restoredAt: null, restoredBy: null },
      { id: 202, address: 'Парковая улица, 50', district: '12-й микрорайон', restoredAt: null, restoredBy: null },
      { id: 203, address: 'Парковая улица, 52', district: '12-й микрорайон', restoredAt: null, restoredBy: null }
    ],
    enquiries: [],
    startAt: hoursFromNow(15),
    scheduledStartAt: hoursFromNow(15),
    estimatedRestoreAt: hoursFromNow(21),
    location: { lat: 52.95971, lng: 63.11245 },
    createdAt: minutesAgo(300),
    updatedAt: minutesAgo(300)
  }
];

export const demoLocations = [
  {
    userId: 'usr-rudny-crew1', displayName: 'Серик Касымов (АВР-1)', role: 'crew',
    crewId: 'crew-avrs-1', crewName: 'АВР-1 Водоснабжение (Центр)', crewStatus: 'on_site', activeAssignments: 1,
    location: { lat: 52.96870, lng: 63.13395 }, accuracy: 12, recordedAt: minutesAgo(3)
  },
  {
    userId: 'usr-rudny-crew2', displayName: 'Дмитрий Волков (АВР-2)', role: 'crew',
    crewId: 'crew-avrs-2', crewName: 'АВР-2 Водоотведение (Канализация)', crewStatus: 'assigned', activeAssignments: 1,
    location: { lat: 52.97110, lng: 63.11720 }, accuracy: 18, recordedAt: minutesAgo(6)
  }
];

export const demoMessages = [
  {
    id: 'demo-msg-1', workOrderId: 'wo-rudny-1001',
    author: { id: 'usr-rudny-res1', displayName: 'Марат Байжанов', role: 'resident' },
    body: 'Вода заливает проезд между 107 и 109 домами по ул. Ленина. Бригада уже на месте?',
    visibility: 'shared', createdAt: minutesAgo(28), read: false
  },
  {
    id: 'demo-msg-2', workOrderId: 'wo-rudny-1001',
    author: { id: 'demo-dispatcher', displayName: 'Айгуль Смагулова (АДС)', role: 'dispatcher' },
    body: 'Да, бригада АВР-1 на объекте, задвижка ВК-14 перекрыта, ведется откачка и монтаж хомута ДУ250.',
    visibility: 'shared', createdAt: minutesAgo(20), read: true
  }
];

export const demoCommThreads = [
  {
    id: 'thr-tg-lenina-109', channel: 'telegram', externalChatId: 'tg-demo-550109',
    participantName: 'Ольга Петрова (@olga_rudny)', participantPhone: '+7 705 555-01-88',
    participantAddress: 'улица Ленина, 109', status: 'open', blocked: false, unreadCount: 1,
    linkedOutage: { id: 'out-rudny-lenina-107', title: 'Аварийное отключение ХВС — ул. Ленина, 105–111', status: 'active', estimatedRestoreAt: hoursFromNow(3) },
    linkedWorkOrder: null, linkedIncident: null,
    lastMessagePreview: 'Здравствуйте! На ул. Ленина 109 нет холодной воды с обеда. Подскажите, когда включат и где стоит водовоз?',
    lastMessageAt: minutesAgo(8),
    messages: [
      { id: 'cm-1', senderType: 'resident', senderName: 'Ольга Петрова (@olga_rudny)', body: 'Здравствуйте! На ул. Ленина 109 нет холодной воды с обеда. Подскажите, когда включат и где стоит водовоз?', visibility: 'external', deliveryStatus: 'received', createdAt: minutesAgo(8) },
      { id: 'cm-2', senderType: 'staff', senderName: 'Айгуль Смагулова (АДС)', body: 'Внутренняя заметка: дом 109 входит в зону отключения ВК-14. Водовоз АЦ-40 стоит во дворе дома 107.', visibility: 'internal', deliveryStatus: 'sent', createdAt: minutesAgo(5) }
    ]
  },
  {
    id: 'thr-tg-mira-34', channel: 'telegram', externalChatId: 'tg-demo-550234',
    participantName: 'Тимур Жумабаев (@timur_rk)', participantPhone: '+7 701 555-01-34',
    participantAddress: 'улица Мира, 34', status: 'open', blocked: false, unreadCount: 1,
    linkedOutage: null, linkedWorkOrder: null, linkedIncident: null,
    lastMessagePreview: 'Добрый день! Во дворе ул. Мира 34 просела крышка канализационного люка возле детской площадки.',
    lastMessageAt: minutesAgo(18),
    messages: [
      { id: 'cm-3', senderType: 'resident', senderName: 'Тимур Жумабаев (@timur_rk)', body: 'Добрый день! Во дворе ул. Мира 34 просела крышка канализационного люка возле детской площадки, опасно для прохода.', visibility: 'external', deliveryStatus: 'received', createdAt: minutesAgo(18) }
    ]
  }
];

export const demoShifts = {
  current: {
    id: 'shf-rudny-day-curr',
    shiftName: 'Дневная смена АДС (08:00–20:00)',
    startedAt: minutesAgo(240),
    status: 'active',
    leadDispatcherName: 'Айгуль Смагулова (Диспетчер АДС)',
    summaryNotes: 'В работе порыв ДУ250 на ул. Ленина 107 и подпор канализации ул. Горняков 45.'
  },
  handovers: [
    {
      id: 'hnd-rudny-001',
      outgoingUserName: 'Елена Соколова (Нач. АДС)',
      incomingUserName: 'Айгуль Смагулова (Диспетчер АДС)',
      outgoingNotes: 'Ночная смена прошла штатно. На завтра запланирована ревизия задвижки Парковая, 48.',
      priorities: ['Контроль уведомления ОСИ «Парковый-48»', 'Проверить квартальное ТО КНС-4'],
      pendingDecisions: 'Согласовать с главным инженером график замены участка ДУ250 по ул. Ленина.',
      status: 'acknowledged',
      submittedAt: minutesAgo(240),
      acknowledgedAt: minutesAgo(235),
      snapshot: {
        counts: { activeIncidents: 0, activeOutages: 0, scheduledOutages: 1, overdueRestorations: 0, openWorkOrders: 2, unassignedWorkOrders: 0, unreadCommunications: 0, duePmSchedules: 2 }
      }
    }
  ]
};

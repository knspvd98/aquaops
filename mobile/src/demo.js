export const demoResidentOrders = [
  {
    id: 'wo-rudny-1001',
    reference: 'WO-RUD-2026-1001',
    revision: 2,
    serviceDomain: 'water_supply',
    category: 'Water Main Break',
    workType: 'emergency',
    description: 'Порыв магистрального водовода ДУ250 возле дома №107, бригада АВР-1 ведет монтаж хомута.',
    address: 'улица Ленина, 107 (1-й микрорайон)',
    status: 'on_site',
    priority: 'critical',
    assignedCrewId: 'crew-avrs-1',
    location: { lat: 52.96863, lng: 63.13384 },
    createdAt: new Date(Date.now() - 145 * 60_000).toISOString()
  }
];

export const demoOutages = [
  {
    id: 'out-rudny-lenina-107',
    title: 'Аварийное отключение ХВС — ул. Ленина, 105–111 (1-й мкр.)',
    address: 'улица Ленина, 107',
    reason: 'Порыв стального водовода ДУ250 у ВК-14. Подвоз воды во дворе дома №107 (АЦ-40).',
    outageType: 'emergency',
    affectedService: 'cold_water',
    waterTankerRequired: true,
    waterTankerSchedule: 'Автоцистерна АЦ-40: двор ул. Ленина 107 с 14:00 до 19:00',
    status: 'active',
    impactedCustomers: 680,
    estimatedRestoreAt: new Date(Date.now() + 180 * 60_000).toISOString(),
    restorationProgress: { restored: 1, total: 4, remaining: 3, partial: true, percent: 25 }
  },
  {
    id: 'out-rudny-parkovaya-48',
    title: 'Плановая ревизия задвижки ДУ150 — Парковая, 48–52',
    address: 'Парковая улица, 48',
    reason: 'Планово-предупредительный ремонт (ППР) запорной арматуры ВК-48.',
    outageType: 'planned',
    affectedService: 'cold_water',
    status: 'scheduled',
    impactedCustomers: 310,
    estimatedRestoreAt: new Date(Date.now() + 21 * 3_600_000).toISOString(),
    restorationProgress: { restored: 0, total: 3, remaining: 3, partial: false, percent: 0 }
  }
];

export const demoCrewOrders = [
  {
    id: 'wo-rudny-1001',
    reference: 'WO-RUD-2026-1001',
    revision: 2,
    serviceDomain: 'water_supply',
    category: 'Water Main Break',
    workType: 'emergency',
    description: 'Раскопка котлована, откачка воды и установка ремонтного хомута ДУ250 на магистрали ул. Ленина, 107.',
    address: 'улица Ленина, 107',
    district: '1-й микрорайон',
    status: 'on_site',
    priority: 'critical',
    assignedCrewId: 'crew-avrs-1',
    equipmentRequired: 'Экскаватор-погрузчик, мотопомпа 120 м³/ч, хомут ДУ250',
    fieldObservations: 'Котлован вскрыт, обнаружен продольный свищ 18 см. Вода откачана.',
    checklistTotal: 4,
    checklistCompleted: 2,
    location: { lat: 52.96863, lng: 63.13384 },
    reporterName: 'Марат Байжанов',
    reporterPhone: '+7 701 555-01-07',
    createdAt: new Date(Date.now() - 145 * 60_000).toISOString()
  },
  {
    id: 'wo-rudny-1002',
    reference: 'WO-RUD-2026-1002',
    revision: 1,
    serviceDomain: 'sewer',
    category: 'Sewer Blockage',
    workType: 'emergency',
    description: 'Подпор дворовой канализации, перелив из колодца КК-12 возле 2-го подъезда ул. Горняков, 45.',
    address: 'улица Горняков, 45',
    district: '8-й микрорайон',
    status: 'assigned',
    priority: 'high',
    assignedCrewId: 'crew-avrs-2',
    equipmentRequired: 'Каналопромывочная машина КО-503, илосос',
    location: { lat: 52.97184, lng: 63.11812 },
    reporterName: 'КСК «Горняк»',
    reporterPhone: '+7 71431 2-44-18',
    createdAt: new Date(Date.now() - 65 * 60_000).toISOString()
  }
];

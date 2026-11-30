const { randomUUID } = require('node:crypto');
const { DEFAULT_ORGANIZATION, openDatabase } = require('../db');
const { hashPassword } = require('../security');
const { DEFAULT_CATEGORIES } = require('../domains/categories');
const { canonicalAddressKey, normalizeAddressKey } = require('../gis/address-match');
const { importRudnyCatalogForOrganization } = require('../gis/routes');

function importRudnyCatalogIntoDb(db, organizationId) {
  try {
    const result = importRudnyCatalogForOrganization(db, organizationId);
    return result.imported || 0;
  } catch {
    return 0;
  }
}

function seedRudnyOperationalWorkspace(db, options = {}) {
  const orgId = options.organizationId || DEFAULT_ORGANIZATION.id;
  const now = new Date();
  const iso = (offsetMinutes = 0) => new Date(now.getTime() + offsetMinutes * 60_000).toISOString();
  const today = now.toISOString().slice(0, 10);
  const passwordHash = hashPassword(options.password || 'RudnyOps2026!');

  // 1. Update organization metadata to Rudny Vodokanal (preserving slug 'demo-water' if requested)
  db.prepare(`
    UPDATE organizations SET name = ?, updated_at = ? WHERE id = ?
  `).run('ГКП «Рудненский Водоканал» (Demo)', iso(), orgId);

  // 2. Import 3,121 real Rudny OSM addresses
  const importedAddresses = importRudnyCatalogIntoDb(db, orgId);

  // 3. Seed Rudny crews with specializations, masters, equipment, and districts
  const crews = [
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
      equipment: ['Каналопромывочная установка высокого давления', 'Илосос 8 м³', 'Газоанализатор СЕАН', 'Страховочная тренога'],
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
      equipment: ['Ключи задвижек Т-образные', 'Стенд проверки гидрантов', 'Набор прокладок и фланцев ДУ150–250'],
      serviceDistricts: ['12-й микрорайон', '13-й микрорайон', '14-й микрорайон', '20-й микрорайон', '29-й микрорайон']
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
      homeDistrict: 'Промзона / КНС',
      equipment: ['Мегаомметр', 'Тепловизор', 'Датчики давления 0–16 бар', 'Запасные пускатели'],
      serviceDistricts: ['1-й микрорайон', '15-й микрорайон', '18-й микрорайон', 'Качарская ветка']
    }
  ];

  db.transaction(() => {
    // Replace placeholder crews with Rudny crews if untouched
    const existingWos = db.prepare('SELECT COUNT(*) AS count FROM work_orders WHERE organization_id = ?').get(orgId).count;
    if (existingWos === 0) {
      db.prepare("DELETE FROM crews WHERE organization_id = ? AND id IN ('crew-north','crew-central','crew-south')").run(orgId);
    }
    const upsertCrew = db.prepare(`
      INSERT INTO crews (
        id, name, lead, master_name, specialization, equipment_json, service_districts_json,
        vehicle, status, members, shift_name, shift_start, shift_end, home_district, updated_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, lead = excluded.lead, master_name = excluded.master_name,
        specialization = excluded.specialization, equipment_json = excluded.equipment_json,
        service_districts_json = excluded.service_districts_json, vehicle = excluded.vehicle,
        status = excluded.status, members = excluded.members, shift_name = excluded.shift_name,
        home_district = excluded.home_district, updated_at = excluded.updated_at
    `);
    for (const c of crews) {
      upsertCrew.run(
        c.id, c.name, c.lead, c.masterName, c.specialization,
        JSON.stringify(c.equipment), JSON.stringify(c.serviceDistricts),
        c.vehicle, c.status, c.members, c.shiftName, c.shiftStart, c.shiftEnd, c.homeDistrict, iso(), orgId
      );
    }

    // 4. Seed Rudny Users (Admin, Supervisor, Dispatcher, 2 Field Crew leads, Resident)
    const users = [
      { id: 'usr-rudny-admin', email: 'admin@rudvodokanal.kz', name: 'Аскар Нургалиев (Гл. инженер)', phone: '+7 71431 4-01-00', role: 'admin', crewId: null },
      { id: 'usr-rudny-super', email: 'supervisor@rudvodokanal.kz', name: 'Елена Соколова (Нач. АДС)', phone: '+7 71431 4-01-05', role: 'supervisor', crewId: null },
      { id: 'usr-rudny-disp', email: 'dispatcher@rudvodokanal.kz', name: 'Айгуль Смагулова (Диспетчер АДС)', phone: '+7 71431 4-01-09', role: 'dispatcher', crewId: null },
      { id: 'usr-rudny-crew1', email: 'crew1@rudvodokanal.kz', name: 'Серик Касымов (АВР-1)', phone: '+7 71431 4-02-11', role: 'crew', crewId: 'crew-avrs-1' },
      { id: 'usr-rudny-crew2', email: 'crew2@rudvodokanal.kz', name: 'Дмитрий Волков (АВР-2)', phone: '+7 71431 4-02-12', role: 'crew', crewId: 'crew-avrs-2' },
      { id: 'usr-rudny-res1', email: 'resident@rudny.kz', name: 'Марат Байжанов', phone: '+7 701 555-01-07', role: 'resident', crewId: null }
    ];
    const upsertUser = db.prepare(`
      INSERT INTO users (
        id, email, password_hash, display_name, phone, role, crew_id,
        account_status, must_change_password, created_at, updated_at, organization_id
      ) VALUES (?, ?, ?, ?, ?, ?, ?, 'active', 0, ?, ?, ?)
      ON CONFLICT(email) DO UPDATE SET
        display_name = excluded.display_name, phone = excluded.phone,
        role = excluded.role, crew_id = excluded.crew_id, updated_at = excluded.updated_at
    `);
    for (const u of users) {
      upsertUser.run(u.id, u.email, passwordHash, u.name, u.phone, u.role, u.crewId, iso(-1440), iso(), orgId);
    }

    const adminId = db.prepare("SELECT id FROM users WHERE email = 'admin@rudvodokanal.kz'").get().id;
    const superId = db.prepare("SELECT id FROM users WHERE email = 'supervisor@rudvodokanal.kz'").get().id;
    const dispId = db.prepare("SELECT id FROM users WHERE email = 'dispatcher@rudvodokanal.kz'").get().id;
    const crew1UserId = db.prepare("SELECT id FROM users WHERE email = 'crew1@rudvodokanal.kz'").get().id;
    const res1UserId = db.prepare("SELECT id FROM users WHERE email = 'resident@rudny.kz'").get().id;

    // 5. Workspace settings grounded in Rudny, Kazakhstan
    const workspaceSettings = {
      profile: 'rudny',
      brandName: 'ГКП «Рудненский Водоканал»',
      name: 'ГКП «Рудненский Водоканал» — АДС',
      country: 'Kazakhstan',
      region: 'Рудный, Костанайская область, Казахстан',
      center: [52.9720, 63.1162],
      zoom: 13,
      timezone: 'Asia/Qostanay',
      defaultLanguage: 'ru',
      currency: 'KZT',
      measurementSystem: 'metric',
      addressFormat: 'street_first',
      servicesEnabled: ['water_supply', 'sewer'],
      workingHours: { shiftStart: '08:00', shiftEnd: '20:00', shiftPattern: '12h_2shift' },
      tileUrl: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
      tileAttribution: '© OpenStreetMap contributors (ODbL 1.0)',
      networkUrl: '',
      networkSourceName: 'OpenStreetMap Rudny Address Catalog (ODbL 1.0)',
      networkSourceUrl: 'https://www.openstreetmap.org/copyright',
      savedViews: [
        { label: 'Весь Рудный', center: [52.9720, 63.1162], zoom: 13 },
        { label: '1-й мкр. / ул. Ленина', center: [52.9686, 63.1338], zoom: 16 },
        { label: '8-й мкр. / ул. Горняков', center: [52.9718, 63.1181], zoom: 16 },
        { label: '12-й мкр. / Парковая', center: [52.9597, 63.1125], zoom: 16 },
        { label: '19-й мкр. / КНС-4', center: [52.9776, 63.1244], zoom: 15 }
      ],
      onboardingCompleted: true,
      isDemo: true,
      demoDatasetNotice: 'Synthetic operational scenarios grounded on real OpenStreetMap Rudny addresses (ODbL 1.0).'
    };
    db.prepare(`
      INSERT INTO organization_settings (organization_id, config_json, updated_by, updated_at)
      VALUES (?, ?, ?, ?)
      ON CONFLICT(organization_id) DO UPDATE SET config_json = excluded.config_json, updated_at = excluded.updated_at
    `).run(orgId, JSON.stringify(workspaceSettings), adminId, iso());

    db.prepare(`
      INSERT OR IGNORE INTO organization_territories (
        id, organization_id, name, code, territory_type, country, region, timezone,
        center_lat, center_lng, zoom, active, created_at, updated_at
      ) VALUES
        ('terr-rudny-city', ?, 'Рудный (Основная территория)', 'RUD', 'city', 'Kazakhstan', 'Костанайская область', 'Asia/Qostanay', 52.9720, 63.1162, 13, 1, ?, ?),
        ('terr-rudny-ads', ?, 'Центральная диспетчерская АДС', 'ADS-1', 'dispatch_center', 'Kazakhstan', 'Костанайская область', 'Asia/Qostanay', 52.9686, 63.1338, 15, 1, ?, ?)
    `).run(orgId, iso(-10000), iso(), orgId, iso(-10000), iso());

    // 6. Seed default bilingual categories + SLA rules
    const existingCats = db.prepare('SELECT COUNT(*) AS count FROM organization_categories WHERE organization_id = ?').get(orgId).count;
    if (existingCats === 0) {
      const insCat = db.prepare(`
        INSERT INTO organization_categories (
          id, organization_id, service_domain, name_en, name_ru, subcategories_json,
          default_priority, sla_minutes, active, sort_order, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?)
      `);
      DEFAULT_CATEGORIES.forEach((c, idx) => {
        insCat.run(randomUUID(), orgId, c.serviceDomain, c.nameEn, c.nameRu, JSON.stringify(c.subcategories), c.defaultPriority, c.slaMinutes, idx, iso());
      });
    }

    // 7. Seed realistic Rudny infrastructure assets (with explicit coordinates on real Rudny streets)
    const assets = [
      {
        id: 'ast-rudny-wm-107', code: 'WM-LEN-250', type: 'water_main', name: 'Магистральный водовод ДУ250 ул. Ленина',
        status: 'maintenance', condition: 'poor', criticality: 'critical',
        address: 'улица Ленина, 107', district: '1-й микрорайон',
        manufacturer: 'ЧТПЗ', model: 'Сталь ДУ250', replacementYear: 2028,
        specs: { diameterMm: 250, material: 'steel', pressureBar: 4.8, depthM: 2.3, lengthM: 420 },
        lat: 52.96863, lng: 63.13384, installedAt: '1984-06-15', lastInspectedAt: '2026-09-12', nextServiceAt: '2026-12-01',
        notes: 'Коррозийный износ на участке камеры ВК-14 — ВК-16. Запланирована санация.'
      },
      {
        id: 'ast-rudny-vlv-48', code: 'VLV-PRK-150', type: 'valve', name: 'Задвижка чугунная ДУ150 Парковая / Космонавтов',
        status: 'operational', condition: 'fair', criticality: 'high',
        address: 'Парковая улица, 48', district: '12-й микрорайон',
        manufacturer: 'HAWLE', model: 'E2 ДУ150 PN16', replacementYear: 2036,
        specs: { diameterMm: 150, valveType: 'gate', turnsToClose: 18, chamberId: 'ВК-48', normalState: 'open' },
        lat: 52.95971, lng: 63.11245, installedAt: '2016-05-20', lastInspectedAt: '2026-06-01', nextServiceAt: today,
        notes: 'Отсекает квартальную ветку 12-го микрорайона. Требуется ревизия сальника.'
      },
      {
        id: 'ast-rudny-swr-45', code: 'SWR-GRN-300', type: 'sewer_line', name: 'Самотечный коллектор ДУ300 ул. Горняков',
        status: 'operational', condition: 'fair', criticality: 'high',
        address: 'улица Горняков, 45', district: '8-й микрорайон',
        manufacturer: 'Корсис', model: 'ПП гофрированная ДУ300', replacementYear: 2042,
        specs: { diameterMm: 300, material: 'pp_corrugated', slopePct: 0.6, depthM: 3.1, manholes: 6 },
        lat: 52.97184, lng: 63.11812, installedAt: '2014-08-10', lastInspectedAt: '2026-10-03', nextServiceAt: '2027-01-15',
        notes: 'Периодические жировые отложения на выпуске дворовой сети.'
      },
      {
        id: 'ast-rudny-kns-04', code: 'KNS-04-RUD', type: 'pumping_station', name: 'КНС-4 «Северная» (ул. 50 лет Октября)',
        status: 'operational', condition: 'good', criticality: 'critical',
        address: 'улица 50 лет Октября, 88', district: '19-й микрорайон',
        manufacturer: 'Grundfos', model: 'SE1.100.150.110 (2+1)', replacementYear: 2038,
        specs: { pumpsInstalled: 3, ratedFlowM3h: 420, headM: 28, powerKw: 37, scadaStatus: 'unconnected' },
        lat: 52.97762, lng: 63.12438, installedAt: '2019-10-01', lastInspectedAt: '2026-11-10', nextServiceAt: today,
        notes: 'Агрегаты №1 и №2 в работе, №3 в резерве. Плановое ТО подшипников и датчиков уровня.'
      },
      {
        id: 'ast-rudny-hyd-19', code: 'HYD-KRC-122', type: 'hydrant', name: 'Пожарный гидрант ПГ-19 ул. П. Корчагина',
        status: 'operational', condition: 'good', criticality: 'medium',
        address: 'улица Павла Корчагина, 102', district: '6-й микрорайон',
        manufacturer: 'Донецкий АЗ', model: 'ПГ подземный H=2.25м', replacementYear: 2035,
        specs: { standpipeHeightM: 2.25, outletMm: 125, pressureBar: 4.5, lastFlowTestLps: 22 },
        lat: 52.96654, lng: 63.12119, installedAt: '2018-04-12', lastInspectedAt: '2026-05-15', nextServiceAt: '2026-11-15',
        notes: 'Весенне-осенняя проверка совместно с ПЧ г. Рудный.'
      }
    ];

    const upsertAsset = db.prepare(`
      INSERT INTO network_assets (
        id, organization_id, asset_code, type, name, status, condition, criticality,
        address, district, manufacturer, model, specs_json, replacement_year,
        latitude, longitude, installed_at, last_inspected_at, next_service_at,
        notes, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(id) DO UPDATE SET
        name = excluded.name, status = excluded.status, condition = excluded.condition,
        specs_json = excluded.specs_json, next_service_at = excluded.next_service_at, updated_at = excluded.updated_at
    `);
    for (const a of assets) {
      upsertAsset.run(
        a.id, orgId, a.code, a.type, a.name, a.status, a.condition, a.criticality,
        a.address, a.district, a.manufacturer, a.model, JSON.stringify(a.specs), a.replacementYear,
        a.lat, a.lng, a.installedAt, a.lastInspectedAt, a.nextServiceAt, a.notes, adminId, iso(-10000), iso()
      );
    }

    // 8. Seed Preventive Maintenance Schedules (one DUE today for immediate generation demo!)
    const upsertPm = db.prepare(`
      INSERT OR IGNORE INTO asset_pm_schedules (
        id, organization_id, asset_id, title, work_type, interval_days, checklist_json,
        assigned_crew_id, next_due_at, active, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1, ?, ?, ?)
    `);
    upsertPm.run(
      'pm-kns-04-quarterly', orgId, 'ast-rudny-kns-04',
      'Квартальное ТО насосных агрегатов и поплавковых датчиков КНС-4', 'preventive', 90,
      JSON.stringify(['Проверить температуру подшипников тепловизором', 'Очистить приемную решетку', 'Проверить работу резервного насоса №3', 'Замерить ток обмоток и сопротивление изоляции']),
      'crew-pump-4', today, adminId, iso(-2880), iso()
    );
    upsertPm.run(
      'pm-hyd-19-autumn', orgId, 'ast-rudny-hyd-19',
      'Осенняя ревизия и откачка воды из колодца ПГ-19 перед заморозками', 'inspection', 180,
      JSON.stringify(['Проверить герметичность клапана', 'Откачать воду из стояка', 'Установить указательную табличку']),
      'crew-valve-3', today, adminId, iso(-2880), iso()
    );

    // 9. Seed Rudny Service Accounts (honest billingSource = 'demo_synthetic')
    const upsertAcc = db.prepare(`
      INSERT OR IGNORE INTO service_accounts (
        id, organization_id, account_number, customer_name, customer_type, status,
        billing_source, service_types_json, comm_preferences_json, meter_history_json, notes,
        service_address, district, phone, email, contact_user_id, balance_cents,
        meter_serial, meter_reading, last_read_at, latitude, longitude, created_by, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `);
    upsertAcc.run(
      'acc-rud-107-42', orgId, 'RUD-01-107042', 'Марат Байжанов', 'household', 'active',
      'demo_synthetic', JSON.stringify(['cold_water', 'sewer']), JSON.stringify({ sms: false, telegram: true, app: true }),
      JSON.stringify([
        { reading: 418.2, recordedAt: iso(-43200), source: 'mobile' },
        { reading: 406.5, recordedAt: iso(-86400), source: 'mobile' }
      ]),
      'Синтетический демо-абонент. Прямая интеграция с биллингом отключена.',
      'улица Ленина, 107', '1-й микрорайон', '+7 701 555-01-07', 'resident@rudny.kz', res1UserId, 0,
      'KZ-BTR-884210', 418.2, iso(-43200), 52.96863, 63.13384, adminId, iso(-90000), iso()
    );
    upsertAcc.run(
      'acc-rud-osi-48', orgId, 'RUD-12-048001', 'ОСИ «Парковый-48»', 'business', 'active',
      'unavailable', JSON.stringify(['cold_water', 'sewer', 'fire_line']), JSON.stringify({ sms: true, telegram: true, app: true }),
      JSON.stringify([{ reading: 18420.0, recordedAt: iso(-21600), source: 'manual' }]),
      'Общедомовой узел учета ДУ50. Биллинговая система не подключена.',
      'Парковая улица, 48', '12-й микрорайон', '+7 71431 5-14-88', 'osi48@example.kz', null, 0,
      'KZ-WSP-50112', 18420.0, iso(-21600), 52.95971, 63.11245, adminId, iso(-90000), iso()
    );

    // 10. Interconnected Operational Scenarios (only insert if empty so re-running is idempotent)
    const hasScenario = db.prepare("SELECT id FROM incidents WHERE id = 'inc-rudny-lenina-107'").get();
    if (!hasScenario) {
      // Scenario A: Major Emergency Water Main Break on ул. Ленина, 107 (Incident + Outage + Partial Restoration + 2 WOs + Telegram Enquiry)
      db.prepare(`
        INSERT INTO incidents (
          id, organization_id, reference, title, description, category, priority, status,
          address, district, latitude, longitude,
          created_by, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'inc-rudny-lenina-107', orgId, 'INC-2026-0412',
        'Порыв магистрального водовода ДУ250 — ул. Ленина, 107 (1-й мкр.)',
        'Выход воды на проезжую часть у камеры ВК-14. Перекрыта задвижка на вводе в квартал, организован подвоз воды.',
        'Water Main Break', 'critical', 'in_progress',
        'улица Ленина, 107', '1-й микрорайон', 52.96863, 63.13384,
        dispId, iso(-145), iso(-12)
      );

      db.prepare(`
        INSERT INTO outages (
          id, title, address, reason, outage_type, affected_service, cause_category,
          responsible_master_id, water_tanker_required, water_tanker_schedule, public_notice,
          status, impacted_customers, start_at, actual_start_at, estimated_restore_at,
          affected_districts, incident_id, latitude, longitude, created_by, created_at, updated_at, organization_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'out-rudny-lenina-107',
        'Аварийное отключение ХВС — ул. Ленина, 105–111 (1-й мкр.)',
        'улица Ленина, 107',
        'Порыв стального водовода ДУ250 у ВК-14, ведутся сварочные работы бригадой АВР-1.',
        'emergency', 'cold_water', 'main_break',
        adminId, 1, 'Автоцистерна АЦ-40: двор ул. Ленина 107 с 14:00 до 19:00',
        'Временное отключение ХВС в домах №105, 107, 109, 111 по ул. Ленина. Ориентировочное восстановление — сегодня к 20:00. Подвоз воды во дворе дома №107.',
        'active', 680, iso(-130), iso(-130), iso(180),
        JSON.stringify(['1-й микрорайон']), 'inc-rudny-lenina-107', 52.96863, 63.13384,
        dispId, iso(-130), iso(-10), orgId
      );

      const insOutAddr = db.prepare(`
        INSERT OR IGNORE INTO outage_addresses (outage_id, address, address_key, district, restored_at, restored_by)
        VALUES (?, ?, ?, ?, ?, ?)
      `);
      insOutAddr.run('out-rudny-lenina-107', 'улица Ленина, 105', normalizeAddressKey('улица Ленина, 105'), '1-й микрорайон', iso(-20), dispId);
      insOutAddr.run('out-rudny-lenina-107', 'улица Ленина, 107', normalizeAddressKey('улица Ленина, 107'), '1-й микрорайон', null, null);
      insOutAddr.run('out-rudny-lenina-107', 'улица Ленина, 109', normalizeAddressKey('улица Ленина, 109'), '1-й микрорайон', null, null);
      insOutAddr.run('out-rudny-lenina-107', 'улица Ленина, 111', normalizeAddressKey('улица Ленина, 111'), '1-й микрорайон', null, null);

      db.prepare(`
        INSERT INTO outage_enquiries (
          id, organization_id, outage_id, source, caller_name, caller_phone, address, note, created_by, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'enq-rudny-001', orgId, 'out-rudny-lenina-107', 'phone', 'Светлана Ким', '+7 705 555-01-44',
        'улица Ленина, 109', 'Уточнила время восстановления ХВС и график подвоза воды.', dispId, iso(-48)
      );

      // Primary WO for Scenario A
      db.prepare(`
        INSERT INTO work_orders (
          id, reference, service_domain, category, subcategory, work_type, description, address, district,
          reporter_name, reporter_phone, priority, status, assigned_crew_id, assigned_dispatcher_id, responsible_master_id,
          source, latitude, longitude, created_by, created_at, updated_at, organization_id,
          asset_id, incident_id, outage_id, service_account_id, equipment_required, field_observations,
          actual_start_at, due_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'wo-rudny-1001', 'WO-RUD-2026-1001', 'water_supply', 'Water Main Break', 'Pipe burst', 'emergency',
        'Раскопка котлована, откачка воды и установка ремонтного хомута ДУ250 на магистрали ул. Ленина, 107.',
        'улица Ленина, 107', '1-й микрорайон', 'Марат Байжанов', '+7 701 555-01-07',
        'critical', 'on_site', 'crew-avrs-1', dispId, adminId,
        'phone', 52.96863, 63.13384, res1UserId, iso(-145), iso(-12), orgId,
        'ast-rudny-wm-107', 'inc-rudny-lenina-107', 'out-rudny-lenina-107', 'acc-rud-107-42',
        'Экскаватор-погрузчик, мотопомпа 120 м³/ч, хомут ДУ250',
        'Котлован вскрыт, обнаружен продольный свищ 18 см. Вода откачана, готовим монтаж хомута.',
        iso(-95), iso(90)
      );

      const insCheck = db.prepare(`
        INSERT INTO work_order_checklist (id, work_order_id, organization_id, label, completed, completed_by, completed_at, sort_order, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `);
      insCheck.run(randomUUID(), 'wo-rudny-1001', orgId, 'Перекрыть задвижки в камерах ВК-14 и ВК-16', 1, crew1UserId, iso(-110), 0, iso(-140));
      insCheck.run(randomUUID(), 'wo-rudny-1001', orgId, 'Откачать воду и оградить котлован', 1, crew1UserId, iso(-75), 1, iso(-140));
      insCheck.run(randomUUID(), 'wo-rudny-1001', orgId, 'Смонтировать ремонтный хомут ДУ250 и опрессовать', 0, null, null, 2, iso(-140));
      insCheck.run(randomUUID(), 'wo-rudny-1001', orgId, 'Промыть линию и открыть подачу на дома 107–111', 0, null, null, 3, iso(-140));

      // Scenario B: Sewer Blockage on ул. Горняков, 45
      db.prepare(`
        INSERT INTO work_orders (
          id, reference, service_domain, category, subcategory, work_type, description, address, district,
          reporter_name, reporter_phone, priority, status, assigned_crew_id, assigned_dispatcher_id, responsible_master_id,
          source, latitude, longitude, created_by, created_at, updated_at, organization_id,
          asset_id, equipment_required, due_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'wo-rudny-1002', 'WO-RUD-2026-1002', 'sewer', 'Sewer Blockage', 'Yard collector', 'emergency',
        'Подпор дворовой канализации, перелив из колодца КК-12 возле 2-го подъезда ул. Горняков, 45.',
        'улица Горняков, 45', '8-й микрорайон', 'КСК «Горняк»', '+7 71431 2-44-18',
        'high', 'assigned', 'crew-avrs-2', dispId, superId,
        'phone', 52.97184, 63.11812, dispId, iso(-65), iso(-35), orgId,
        'ast-rudny-swr-45', 'Каналопромывочная машина КО-503, илосос', iso(175)
      );

      // Scenario C: Planned Valve Repair on Парковая улица, 48 (Scheduled Outage + Planned WO)
      db.prepare(`
        INSERT INTO outages (
          id, title, address, reason, outage_type, affected_service, cause_category,
          responsible_master_id, water_tanker_required, water_tanker_schedule, public_notice,
          status, impacted_customers, start_at, scheduled_start_at, estimated_restore_at,
          affected_districts, latitude, longitude, created_by, created_at, updated_at, organization_id
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'out-rudny-parkovaya-48',
        'Плановая замена сальниковой набивки задвижки ДУ150 — Парковая, 48',
        'Парковая улица, 48',
        'Планово-предупредительный ремонт (ППР) запорной арматуры ВК-48.',
        'planned', 'cold_water', 'planned_maintenance',
        adminId, 0, '',
        'Завтра с 09:00 до 15:00 планируется кратковременное отключение ХВС по ул. Парковая, дома 48, 50, 52.',
        'scheduled', 310, iso(900), iso(900), iso(1260),
        JSON.stringify(['12-й микрорайон']), 52.95971, 63.11245,
        superId, iso(-300), iso(-300), orgId
      );
      insOutAddr.run('out-rudny-parkovaya-48', 'Парковая улица, 48', normalizeAddressKey('Парковая улица, 48'), '12-й микрорайон', null, null);
      insOutAddr.run('out-rudny-parkovaya-48', 'Парковая улица, 50', normalizeAddressKey('Парковая улица, 50'), '12-й микрорайон', null, null);
      insOutAddr.run('out-rudny-parkovaya-48', 'Парковая улица, 52', normalizeAddressKey('Парковая улица, 52'), '12-й микрорайон', null, null);

      db.prepare(`
        INSERT INTO work_orders (
          id, reference, service_domain, category, subcategory, work_type, description, address, district,
          reporter_name, reporter_phone, priority, status, assigned_crew_id, assigned_dispatcher_id, responsible_master_id,
          source, latitude, longitude, created_by, created_at, updated_at, organization_id,
          asset_id, outage_id, service_account_id, planned_start_at, planned_end_at, due_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'wo-rudny-1003', 'WO-RUD-2026-1003', 'water_supply', 'Valve / Hydrant Defect', 'Valve stem', 'planned_repair',
        'Плановая перебивка сальника и ревизия фланцев задвижки VLV-PRK-150 в камере ВК-48.',
        'Парковая улица, 48', '12-й микрорайон', 'ОСИ «Парковый-48»', '+7 71431 5-14-88',
        'normal', 'triaged', 'crew-valve-3', dispId, adminId,
        'manual', 52.95971, 63.11245, superId, iso(-290), iso(-200), orgId,
        'ast-rudny-vlv-48', 'out-rudny-parkovaya-48', 'acc-rud-osi-48', iso(900), iso(1260), iso(1440)
      );

      // Scenario D: Resolved WO awaiting supervisory review (with follow-up flag!)
      db.prepare(`
        INSERT INTO work_orders (
          id, reference, service_domain, category, subcategory, work_type, description, address, district,
          reporter_name, reporter_phone, priority, status, assigned_crew_id, assigned_dispatcher_id,
          source, latitude, longitude, created_by, created_at, updated_at, organization_id,
          resolution_notes, materials_used, field_observations, follow_up_required, follow_up_notes,
          supervisor_review_status, actual_start_at, resolved_at, due_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'wo-rudny-1004', 'WO-RUD-2026-1004', 'water_supply', 'Low pressure', 'Building riser', 'corrective',
        'Снижение давления ХВС на верхних этажах ул. Космонавтов, 12.',
        'проспект Космонавтов, 12', '7-й микрорайон', 'Гульнара Исаева', '+7 777 555-01-92',
        'normal', 'resolved', 'crew-valve-3', dispId,
        'mobile', 52.96420, 63.12810, dispId, iso(-420), iso(-180), orgId,
        'Прочищен фильтр грубой очистки на вводе, давление восстановлено до 4.2 бар.',
        'Сетка фильтра ДУ50, паронитовые прокладки 2 шт.',
        'На входном патрубке заметна коррозия резьбы, требуется плановая замена в следующем месяце.',
        1, 'Запланировать замену входного патрубка ДУ50 и обратного клапана.',
        'pending', iso(-340), iso(-180), iso(120)
      );

      // 11. Telegram demo config + realistic omnichannel communication threads
      db.prepare(`
        INSERT OR IGNORE INTO telegram_configs (
          organization_id, mode, bot_username, last_error, updated_by, updated_at
        ) VALUES (?, 'demo', 'rudny_vodokanal_ads_bot', '', ?, ?)
      `).run(orgId, adminId, iso());

      db.prepare(`
        INSERT OR IGNORE INTO comm_threads (
          id, organization_id, channel, external_chat_id, participant_name, participant_phone,
          participant_address, linked_outage_id, assigned_staff_id, status, unread_count, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'thr-tg-lenina-109', orgId, 'telegram', 'tg-demo-550109', 'Ольга Петрова (@olga_rudny)', '+7 705 555-01-88',
        'улица Ленина, 109', 'out-rudny-lenina-107', dispId, 'open', 1, iso(-8), iso(-40), iso(-8)
      );
      db.prepare(`
        INSERT OR IGNORE INTO comm_messages (
          id, organization_id, thread_id, sender_type, sender_id, sender_name, body, visibility, delivery_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), orgId, 'thr-tg-lenina-109', 'resident', 'tg-demo-550109', 'Ольга Петрова (@olga_rudny)',
        'Здравствуйте! На ул. Ленина 109 нет холодной воды с обеда. Подскажите, когда включат и где стоит водовоз?',
        'external', 'received', iso(-8)
      );
      db.prepare(`
        INSERT OR IGNORE INTO comm_messages (
          id, organization_id, thread_id, sender_type, sender_id, sender_name, body, visibility, delivery_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), orgId, 'thr-tg-lenina-109', 'staff', dispId, 'Айгуль Смагулова (Диспетчер АДС)',
        'Внутренняя заметка: дом 109 входит в зону отключения out-rudny-lenina-107 (ВК-14). Бригада АВР-1 ставит хомут.',
        'internal', 'sent', iso(-6)
      );

      db.prepare(`
        INSERT OR IGNORE INTO comm_threads (
          id, organization_id, channel, external_chat_id, participant_name, participant_phone,
          participant_address, assigned_staff_id, status, unread_count, last_message_at, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'thr-tg-mira-34', orgId, 'telegram', 'tg-demo-550234', 'Тимур Жумабаев (@timur_rk)', '+7 701 555-01-34',
        'улица Мира, 34', dispId, 'open', 1, iso(-18), iso(-18), iso(-18)
      );
      db.prepare(`
        INSERT OR IGNORE INTO comm_messages (
          id, organization_id, thread_id, sender_type, sender_id, sender_name, body, visibility, delivery_status, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        randomUUID(), orgId, 'thr-tg-mira-34', 'resident', 'tg-demo-550234', 'Тимур Жумабаев (@timur_rk)',
        'Добрый день! Во дворе ул. Мира 34 просела крышка канализационного люка возле детской площадки, опасно для прохода.',
        'external', 'received', iso(-18)
      );

      // 12. Active Shift + Previous Handover
      db.prepare(`
        INSERT OR IGNORE INTO shifts (
          id, organization_id, shift_name, started_at, ended_at, status, lead_dispatcher_id, staff_ids_json, summary_notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'shf-rudny-night-prev', orgId, 'Ночная смена АДС (20:00–08:00)', iso(-960), iso(-240), 'handed_over',
        superId, JSON.stringify([superId]), 'Ночная смена прошла штатно. Давление на ВНС-2 стабильно 4.6 бар.', iso(-960), iso(-240)
      );
      db.prepare(`
        INSERT OR IGNORE INTO shifts (
          id, organization_id, shift_name, started_at, status, lead_dispatcher_id, staff_ids_json, summary_notes, created_at, updated_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'shf-rudny-day-curr', orgId, 'Дневная смена АДС (08:00–20:00)', iso(-240), 'active',
        dispId, JSON.stringify([dispId, superId]), 'В работе порыв ДУ250 на ул. Ленина 107 и подпор канализации ул. Горняков 45.', iso(-240), iso(-10)
      );
      db.prepare(`
        INSERT OR IGNORE INTO shift_handovers (
          id, organization_id, from_shift_id, to_shift_id, outgoing_user_id, incoming_user_id,
          snapshot_json, outgoing_notes, priorities_json, pending_decisions, status, submitted_at, acknowledged_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(
        'hnd-rudny-001', orgId, 'shf-rudny-night-prev', 'shf-rudny-day-curr', superId, dispId,
        JSON.stringify({
          compiledAt: iso(-240),
          counts: { activeIncidents: 0, activeOutages: 0, scheduledOutages: 1, overdueRestorations: 0, openWorkOrders: 2, unassignedWorkOrders: 0, unreadCommunications: 0, duePmSchedules: 2 }
        }),
        'Передано без аварийных отключений. На завтра запланирована ревизия задвижки Парковая, 48.',
        JSON.stringify(['Контроль уведомления ОСИ «Парковый-48»', 'Проверить квартальное ТО КНС-4']),
        'Согласовать с главным инженером график замены участка ДУ250 по ул. Ленина.',
        'acknowledged', iso(-240), iso(-235)
      );
      // Backfill canonical_address_key on all seeded operational records for exact indexed 360° matching
      for (const [table, idCol, addrCol] of [
        ['work_orders', 'id', 'address'],
        ['incidents', 'id', 'address'],
        ['outages', 'id', 'address'],
        ['outage_addresses', 'id', 'address'],
        ['network_assets', 'id', 'address'],
        ['service_accounts', 'id', 'service_address'],
        ['comm_threads', 'id', 'participant_address']
      ]) {
        const rows = db.prepare(`SELECT ${idCol} AS rid, ${addrCol} AS addr FROM ${table} WHERE canonical_address_key = ''`).all();
        const upd = db.prepare(`UPDATE ${table} SET canonical_address_key = ? WHERE ${idCol} = ?`);
        for (const r of rows) {
          const key = canonicalAddressKey(r.addr);
          if (key) upd.run(key, r.rid);
        }
      }
    }
  }).immediate();

  return { importedAddresses, orgId };
}

if (require.main === module) {
  const dbPath = process.argv[2] || process.env.AQUAOPS_DB_PATH;
  const db = openDatabase(dbPath);
  const result = seedRudnyOperationalWorkspace(db);
  console.log(JSON.stringify({ seeded: true, database: db.name, ...result }));
  db.close();
}

module.exports = { importRudnyCatalogIntoDb, seedRudnyOperationalWorkspace };

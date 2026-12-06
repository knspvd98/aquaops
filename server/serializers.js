function locationFrom(row) {
  return Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
    ? { lat: row.latitude, lng: row.longitude }
    : null;
}

function parseJsonArray(value) {
  if (Array.isArray(value)) return value;
  if (!value) return [];
  try {
    const parsed = JSON.parse(value);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function parseJsonObject(value, fallback = {}) {
  if (value && typeof value === 'object' && !Array.isArray(value)) return value;
  if (!value) return fallback;
  try {
    const parsed = JSON.parse(value);
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : fallback;
  } catch {
    return fallback;
  }
}

function parseJsonNullable(value) {
  if (value && typeof value === 'object') return value;
  if (!value) return null;
  try {
    return JSON.parse(value);
  } catch {
    return null;
  }
}

function workOrder(row) {
  return {
    id: row.id,
    reference: row.reference,
    revision: Number(row.revision || 1),
    serviceDomain: row.service_domain || 'water_supply',
    category: row.category,
    subcategory: row.subcategory || '',
    workType: row.work_type || 'emergency',
    description: row.description,
    address: row.address,
    district: row.district || '',
    reporterName: row.reporter_name,
    reporterPhone: row.reporter_phone,
    priority: row.priority,
    status: row.status,
    assignedCrewId: row.assigned_crew_id || '',
    assignedDispatcherId: row.assigned_dispatcher_id || '',
    responsibleMasterId: row.responsible_master_id || '',
    assetId: row.asset_id || '',
    serviceAccountId: row.service_account_id || '',
    pipeId: row.pipe_id || '',
    nodeId: row.node_id || '',
    incidentId: row.incident_id || '',
    outageId: row.outage_id || '',
    source: row.source,
    sourceChannelId: row.source_channel_id || '',
    attachmentCount: Number(row.attachment_count || 0),
    checklistTotal: Number(row.checklist_total || 0),
    checklistCompleted: Number(row.checklist_completed || 0),
    resolutionNotes: row.resolution_notes || '',
    materialsUsed: row.materials_used || '',
    equipmentRequired: row.equipment_required || '',
    fieldObservations: row.field_observations || '',
    holdReason: row.hold_reason || '',
    holdNotes: row.hold_notes || '',
    followUpRequired: Boolean(row.follow_up_required),
    followUpNotes: row.follow_up_notes || '',
    workflowTemplateId: row.workflow_template_id || '',
    workflowTemplateName: row.workflow_template_name || '',
    approvalRequired: Boolean(row.workflow_approval_required),
    escalationDueAt: row.escalation_due_at || '',
    requiredSkills: parseJsonArray(row.required_skills_json),
    requiredMaterials: parseJsonArray(row.required_materials_json),
    crewAcceptedAt: row.crew_accepted_at || '',
    crewAcceptedBy: row.crew_accepted_by || '',
    supervisorReviewStatus: row.supervisor_review_status || 'not_required',
    supervisorReviewedBy: row.supervisor_reviewed_by || '',
    supervisorReviewedAt: row.supervisor_reviewed_at || '',
    supervisorReviewNotes: row.supervisor_review_notes || '',
    plannedStartAt: row.planned_start_at || '',
    plannedEndAt: row.planned_end_at || '',
    actualStartAt: row.actual_start_at || '',
    dueAt: row.due_at || '',
    resolvedAt: row.resolved_at || '',
    closedAt: row.closed_at || '',
    location: locationFrom(row),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function serviceAccount(row) {
  return {
    id: row.id,
    accountNumber: row.account_number,
    customerName: row.customer_name,
    customerType: row.customer_type,
    status: row.status,
    serviceAddress: row.service_address,
    district: row.district || '',
    phone: row.phone || row.contact_phone || '',
    email: row.email || row.contact_email || '',
    contactUserId: row.contact_user_id || '',
    balanceCents: Number(row.balance_cents || 0),
    billingSource: row.billing_source || 'unavailable',
    serviceTypes: parseJsonArray(row.service_types_json).length
      ? parseJsonArray(row.service_types_json)
      : ['cold_water', 'sewer'],
    commPreferences: parseJsonObject(row.comm_preferences_json, { sms: false, telegram: true, app: true }),
    meterSerial: row.meter_serial || '',
    meterReading: row.meter_reading === null || row.meter_reading === undefined ? null : Number(row.meter_reading),
    meterHistory: parseJsonArray(row.meter_history_json),
    lastReadAt: row.last_read_at || '',
    serviceNodeId: row.service_node_id || '',
    notes: row.notes || '',
    location: locationFrom(row),
    openReports: Number(row.open_reports || 0),
    totalReports: Number(row.total_reports || 0),
    lastReportAt: row.last_report_at || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function asset(row) {
  return {
    id: row.id,
    code: row.asset_code,
    type: row.type,
    name: row.name,
    status: row.status,
    condition: row.condition,
    criticality: row.criticality || 'medium',
    address: row.address,
    district: row.district || '',
    manufacturer: row.manufacturer || '',
    model: row.model || '',
    specs: parseJsonObject(row.specs_json, {}),
    geometry: parseJsonNullable(row.geometry_json),
    replacementYear: row.replacement_year === null || row.replacement_year === undefined ? null : Number(row.replacement_year),
    location: locationFrom(row),
    installedAt: row.installed_at,
    lastInspectedAt: row.last_inspected_at,
    nextServiceAt: row.next_service_at,
    notes: row.notes,
    eventCount: Number(row.event_count || 0),
    pmScheduleCount: Number(row.pm_schedule_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function pmSchedule(row) {
  return {
    id: row.id,
    assetId: row.asset_id,
    assetCode: row.asset_code || '',
    assetName: row.asset_name || '',
    title: row.title,
    workType: row.work_type || 'preventive',
    intervalDays: Number(row.interval_days || 90),
    checklist: parseJsonArray(row.checklist_json),
    assignedCrewId: row.assigned_crew_id || '',
    nextDueAt: row.next_due_at,
    lastGeneratedAt: row.last_generated_at || '',
    active: Boolean(row.active),
    createdBy: row.created_by,
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function outage(row, addresses = null, notifications = null, enquiries = null) {
  const restoredCount = Array.isArray(addresses)
    ? addresses.filter((item) => Boolean(item.restoredAt || item.restored_at)).length
    : Number(row.restored_address_count || 0);
  const totalCount = Array.isArray(addresses)
    ? addresses.length
    : Number(row.total_address_count || 0);
  const partialRestoration = totalCount > 0 && restoredCount > 0 && restoredCount < totalCount;
  const payload = {
    id: row.id,
    revision: Number(row.revision || 1),
    incidentId: row.incident_id || '',
    linkedWorkOrderId: row.linked_work_order_id || '',
    title: row.title,
    address: row.address,
    reason: row.reason,
    outageType: row.outage_type || 'emergency',
    affectedService: row.affected_service || 'cold_water',
    causeCategory: row.cause_category || 'main_break',
    responsibleMasterId: row.responsible_master_id || '',
    waterTankerRequired: Boolean(row.water_tanker_required),
    waterTankerSchedule: row.water_tanker_schedule || '',
    publicNotice: row.public_notice || '',
    polygon: parseJsonNullable(row.polygon_json),
    status: row.status,
    impactedCustomers: Number(row.impacted_customers || 0),
    enquiryCount: Array.isArray(enquiries) ? enquiries.length : Number(row.enquiry_count || 0),
    startAt: row.start_at,
    scheduledStartAt: row.scheduled_start_at || '',
    actualStartAt: row.actual_start_at || '',
    estimatedRestoreAt: row.estimated_restore_at || '',
    revisedRestoreAt: row.revised_restore_at || '',
    actualRestoreAt: row.actual_restore_at || '',
    affectedDistricts: parseJsonArray(row.affected_districts),
    affectedPipeIds: parseJsonArray(row.affected_pipe_ids_json),
    closedValveIds: parseJsonArray(row.closed_valve_ids_json),
    affectedAccountIds: parseJsonArray(row.affected_account_ids_json),
    cancelledAt: row.cancelled_at || '',
    cancellationReason: row.cancellation_reason || '',
    restorationProgress: {
      restored: restoredCount,
      total: totalCount,
      remaining: Math.max(0, totalCount - restoredCount),
      partial: partialRestoration,
      percent: totalCount > 0 ? Math.round((restoredCount / totalCount) * 100) : (row.status === 'resolved' ? 100 : 0)
    },
    location: locationFrom(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
  if (Array.isArray(addresses)) payload.addresses = addresses;
  if (Array.isArray(notifications)) payload.notifications = notifications;
  if (Array.isArray(enquiries)) payload.enquiries = enquiries;
  return payload;
}

function crew(row) {
  return {
    skills: parseJsonArray(row.skills_json),
    id: row.id,
    name: row.name,
    lead: row.lead,
    masterName: row.master_name || '',
    specialization: row.specialization || 'water_supply',
    equipment: parseJsonArray(row.equipment_json),
    serviceDistricts: parseJsonArray(row.service_districts_json),
    vehicle: row.vehicle,
    status: row.status,
    members: Number(row.members || 0),
    shiftName: row.shift_name || 'Day shift',
    shiftStart: row.shift_start || '08:00',
    shiftEnd: row.shift_end || '20:00',
    homeDistrict: row.home_district || '',
    updatedAt: row.updated_at
  };
}

function message(row) {
  return {
    id: row.id,
    workOrderId: row.work_order_id,
    author: {
      id: row.author_id,
      displayName: row.author_name || 'AquaOps user',
      role: row.author_role || 'resident'
    },
    body: row.body,
    visibility: row.visibility,
    createdAt: row.created_at,
    read: Boolean(row.read_at) || Boolean(row.is_own)
  };
}

function supportMessage(row) {
  return {
    id: row.id,
    threadId: row.thread_id,
    author: {
      id: row.author_id,
      displayName: row.author_name || 'AquaOps user',
      role: row.author_role || 'resident'
    },
    body: row.body,
    createdAt: row.created_at,
    read: Boolean(row.read_at) || Boolean(row.is_own)
  };
}

function supportThread(row) {
  return {
    id: row.id,
    status: row.status,
    resident: {
      id: row.resident_id,
      displayName: row.resident_name || '',
      email: row.resident_email || '',
      phone: row.resident_phone || ''
    },
    assignedStaff: row.assigned_staff_id ? {
      id: row.assigned_staff_id,
      displayName: row.assigned_staff_name || ''
    } : null,
    lastMessage: row.last_message_id ? supportMessage({
      id: row.last_message_id,
      thread_id: row.id,
      author_id: row.last_author_id,
      author_name: row.last_author_name,
      author_role: row.last_author_role,
      body: row.last_message_body,
      created_at: row.last_message_at,
      read_at: row.last_message_read_at,
      is_own: row.last_author_id === row.current_user_id ? 1 : 0
    }) : null,
    unreadCount: Number(row.unread_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function operationalLocation(row) {
  return {
    userId: row.user_id,
    displayName: row.display_name,
    preferredLanguage: row.preferred_language || '',
    role: row.role,
    crewId: row.crew_id || '',
    crewName: row.crew_name || '',
    crewStatus: row.crew_status || '',
    activeAssignments: Number(row.active_assignments || 0),
    location: { lat: row.latitude, lng: row.longitude },
    accuracy: row.accuracy,
    recordedAt: row.recorded_at
  };
}

function user(row) {
  return {
    id: row.id,
    email: row.email,
    displayName: row.display_name,
    phone: row.phone,
    role: row.role,
    organizationId: row.organization_id || '',
    accountStatus: row.account_status || 'active',
    crewId: row.crew_id || '',
    mustChangePassword: Boolean(row.must_change_password)
  };
}

function checklistItem(row) {
  return {
    id: row.id,
    workOrderId: row.work_order_id,
    label: row.label,
    completed: Boolean(row.completed),
    completedBy: row.completed_by || '',
    completedByName: row.completed_by_name || '',
    completedAt: row.completed_at || '',
    sortOrder: Number(row.sort_order || 0),
    createdAt: row.created_at
  };
}

function pressureZone(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name,
    zoneType: row.zone_type,
    nominalPressureBar: row.nominal_pressure_bar === null || row.nominal_pressure_bar === undefined ? null : Number(row.nominal_pressure_bar),
    minPressureBar: row.min_pressure_bar === null || row.min_pressure_bar === undefined ? null : Number(row.min_pressure_bar),
    maxPressureBar: row.max_pressure_bar === null || row.max_pressure_bar === undefined ? null : Number(row.max_pressure_bar),
    sourceHeadM: row.source_head_m === null || row.source_head_m === undefined ? null : Number(row.source_head_m),
    color: row.color || '#087e72',
    polygon: parseJsonArray(row.polygon_json),
    notes: row.notes || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function networkNode(row) {
  return {
    id: row.id,
    code: row.code,
    type: row.type,
    name: row.name,
    status: row.status,
    valveState: row.valve_state || null,
    elevationM: row.elevation_m === null || row.elevation_m === undefined ? null : Number(row.elevation_m),
    depthM: row.depth_m === null || row.depth_m === undefined ? null : Number(row.depth_m),
    pressureZoneId: row.pressure_zone_id || '',
    address: row.address || '',
    location: locationFrom(row),
    installedAt: row.installed_at || '',
    verifiedAt: row.verified_at || '',
    verifiedBy: row.verified_by || '',
    notes: row.notes || '',
    assetId: row.asset_id || '',
    linkedAccounts: Number(row.linked_accounts || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function networkPipe(row) {
  return {
    id: row.id,
    code: row.code,
    name: row.name || '',
    startNodeId: row.start_node_id,
    endNodeId: row.end_node_id,
    diameterMm: Number(row.diameter_mm || 150),
    material: row.material || 'unknown',
    pipeClass: row.pipe_class || 'distribution',
    status: row.status || 'operational',
    condition: row.condition || 'unknown',
    lengthM: Number(row.length_m || 0),
    roughness: row.roughness === null || row.roughness === undefined ? null : Number(row.roughness),
    depthM: row.depth_m === null || row.depth_m === undefined ? null : Number(row.depth_m),
    installedYear: row.installed_year === null || row.installed_year === undefined ? null : Number(row.installed_year),
    pressureZoneId: row.pressure_zone_id || '',
    coordinates: parseJsonArray(row.coordinates_json),
    breakCount: Number(row.break_count || 0),
    notes: row.notes || '',
    assetId: row.asset_id || '',
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

module.exports = {
  asset,
  checklistItem,
  crew,
  locationFrom,
  message,
  networkNode,
  networkPipe,
  operationalLocation,
  outage,
  parseJsonArray,
  parseJsonNullable,
  parseJsonObject,
  pmSchedule,
  pressureZone,
  serviceAccount,
  supportMessage,
  supportThread,
  user,
  workOrder
};

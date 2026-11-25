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

function workOrder(row) {
  return {
    id: row.id,
    reference: row.reference,
    revision: Number(row.revision || 1),
    category: row.category,
    description: row.description,
    address: row.address,
    district: row.district || '',
    reporterName: row.reporter_name,
    reporterPhone: row.reporter_phone,
    priority: row.priority,
    status: row.status,
    assignedCrewId: row.assigned_crew_id || '',
    assignedDispatcherId: row.assigned_dispatcher_id || '',
    assetId: row.asset_id || '',
    serviceAccountId: row.service_account_id || '',
    incidentId: row.incident_id || '',
    source: row.source,
    attachmentCount: Number(row.attachment_count || 0),
    checklistTotal: Number(row.checklist_total || 0),
    checklistCompleted: Number(row.checklist_completed || 0),
    resolutionNotes: row.resolution_notes || '',
    materialsUsed: row.materials_used || '',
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
    meterSerial: row.meter_serial || '',
    meterReading: row.meter_reading === null || row.meter_reading === undefined ? null : Number(row.meter_reading),
    lastReadAt: row.last_read_at || '',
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
    address: row.address,
    location: locationFrom(row),
    installedAt: row.installed_at,
    lastInspectedAt: row.last_inspected_at,
    nextServiceAt: row.next_service_at,
    notes: row.notes,
    eventCount: Number(row.event_count || 0),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function outage(row, addresses = null, notifications = null) {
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
    status: row.status,
    impactedCustomers: Number(row.impacted_customers || 0),
    startAt: row.start_at,
    scheduledStartAt: row.scheduled_start_at || '',
    actualStartAt: row.actual_start_at || '',
    estimatedRestoreAt: row.estimated_restore_at || '',
    revisedRestoreAt: row.revised_restore_at || '',
    actualRestoreAt: row.actual_restore_at || '',
    affectedDistricts: parseJsonArray(row.affected_districts),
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
  return payload;
}

function crew(row) {
  return {
    id: row.id,
    name: row.name,
    lead: row.lead,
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

module.exports = {
  asset,
  checklistItem,
  crew,
  locationFrom,
  message,
  operationalLocation,
  outage,
  serviceAccount,
  supportMessage,
  supportThread,
  user,
  workOrder
};

function locationFrom(row) {
  return Number.isFinite(row.latitude) && Number.isFinite(row.longitude)
    ? { lat: row.latitude, lng: row.longitude }
    : null;
}

function workOrder(row) {
  return {
    id: row.id,
    reference: row.reference,
    revision: row.revision,
    category: row.category,
    description: row.description,
    address: row.address,
    reporterName: row.reporter_name,
    reporterPhone: row.reporter_phone,
    priority: row.priority,
    status: row.status,
    assignedCrewId: row.assigned_crew_id || '',
    assignedDispatcherId: row.assigned_dispatcher_id || '',
    assetId: row.asset_id || '',
    serviceAccountId: row.service_account_id || '',
    source: row.source,
    attachmentCount: Number(row.attachment_count || 0),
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

function outage(row) {
  return {
    id: row.id,
    title: row.title,
    address: row.address,
    reason: row.reason,
    status: row.status,
    impactedCustomers: row.impacted_customers,
    startAt: row.start_at,
    estimatedRestoreAt: row.estimated_restore_at,
    location: locationFrom(row),
    createdAt: row.created_at,
    updatedAt: row.updated_at
  };
}

function crew(row) {
  return {
    id: row.id,
    name: row.name,
    lead: row.lead,
    vehicle: row.vehicle,
    status: row.status,
    members: row.members,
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

module.exports = { asset, crew, message, operationalLocation, outage, serviceAccount, supportMessage, supportThread, user, workOrder };

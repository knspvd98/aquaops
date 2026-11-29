import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { useCallback, useEffect, useState } from 'react';
import {
  ActivityIndicator,
  ActionSheetIOS,
  Alert,
  Image,
  Keyboard,
  KeyboardAvoidingView,
  Linking,
  Modal,
  Platform,
  Pressable,
  RefreshControl,
  ScrollView,
  StyleSheet,
  Text,
  TextInput,
  View
} from 'react-native';
import { SafeAreaProvider, SafeAreaView } from 'react-native-safe-area-context';
import {
  API_URL,
  attachmentImageSource,
  changePassword,
  createSupportThread,
  createWorkOrder,
  discardFailedCrewOp,
  discardFailedOfflineReport,
  discardOfflineConflict,
  findOutageForAddress,
  flushOfflineCrewUpdates,
  flushOfflineReports,
  getMessages,
  getNotifications,
  getOfflineCrewSummary,
  getOfflineReportSummary,
  getOutages,
  getReportCategories,
  getSupportMessages,
  getSupportThreads,
  getWorkOrderAttachments,
  getWorkOrderChecklist,
  getWorkOrders,
  getWorkspaceSettings,
  logOutageEnquiry,
  lookupOrganization,
  markAllNotificationsRead,
  markMessagesRead,
  markNotificationRead,
  markSupportMessagesRead,
  queueOfflineCrewUpdate,
  queueOfflineReport,
  registerPushSubscription,
  registerResident,
  resetCorruptedOfflineQueue,
  restoreSession,
  readOperationsCache,
  saveServerConnection,
  writeOperationsCache,
  retryFailedCrewOp,
  retryFailedOfflineReport,
  retryOfflineConflict,
  sendMessage,
  sendSupportMessage,
  shareOperationalLocation,
  signIn,
  signOut,
  stopSharingOperationalLocation,
  updatePreferredLanguage,
  toggleWorkOrderChecklist,
  updateWorkOrder,
  uploadWorkOrderAttachment
} from './src/api';
import { demoCrewOrders, demoOutages, demoResidentOrders } from './src/demo';
import { getMobileLanguage, setMobileLanguage, tr } from './src/locale';

const CITY_NAME = process.env.EXPO_PUBLIC_CITY_NAME || 'AquaOps Utility Operations';
const ORGANIZATION_SLUG = process.env.EXPO_PUBLIC_ORGANIZATION_SLUG || '';
const FIELD_LOCATION_TASK = 'aquaops-field-location';

TaskManager.defineTask(FIELD_LOCATION_TASK, async ({ data, error }) => {
  if (error) return;
  const latest = data?.locations?.at(-1);
  if (!latest) return;
  await shareOperationalLocation(
    { lat: latest.coords.latitude, lng: latest.coords.longitude },
    latest.coords.accuracy
  ).catch(() => {});
});

Notifications.setNotificationHandler({
  handleNotification: async () => ({
    shouldShowBanner: true,
    shouldShowList: true,
    shouldPlaySound: true,
    shouldSetBadge: false
  })
});

async function enablePushNotifications() {
  if (!Device.isDevice) return '';
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync('operations', {
      name: 'Operational updates',
      importance: Notifications.AndroidImportance.HIGH,
      vibrationPattern: [0, 180, 120, 180]
    });
  }
  let permission = await Notifications.getPermissionsAsync();
  if (permission.status !== 'granted') permission = await Notifications.requestPermissionsAsync();
  if (permission.status !== 'granted') return '';
  const projectId = process.env.EXPO_PUBLIC_EAS_PROJECT_ID || Constants.easConfig?.projectId || Constants.expoConfig?.extra?.eas?.projectId;
  if (!projectId) return '';
  const result = await Notifications.getExpoPushTokenAsync({ projectId });
  return result.data;
}

const colors = {
  background: '#F5F7FA',
  panel: '#FFFFFF',
  panelSoft: '#F7F9FC',
  border: '#E1E7EF',
  text: '#243247',
  muted: '#56647B',
  accent: '#1355CC',
  accentSoft: '#E9F1FF',
  accentBorder: '#C2D6FF',
  critical: '#B32734',
  criticalSoft: '#FFF2F3',
  warning: '#935319',
  warningSoft: '#FFF6E7',
  resolved: '#1A7153',
  white: '#FFFFFF'
};

const radius = { control: 12, surface: 18, sheet: 26, pill: 999 };

const categories = [
  'Water Main Break', 'Leak', 'No water', 'Low pressure', 'Water quality',
  'Sewer Blockage', 'Manhole / Chamber Defect', 'Meter issue', 'Other'
];
const HOLD_OPTIONS = [
  ['', 'Active'],
  ['awaiting_parts', 'Awaiting parts'],
  ['awaiting_equipment', 'Equipment'],
  ['access_denied', 'Access denied'],
  ['awaiting_shutoff', 'Shutoff']
];
const statusLabels = {
  pending_sync: 'Waiting for connection',
  new: 'Received',
  triaged: 'Reviewed',
  assigned: 'Assigned',
  en_route: 'En route',
  on_site: 'On site',
  resolved: 'Resolved',
  closed: 'Closed'
};

function isNetworkFailure(error) {
  return Boolean(
    error?.isNetworkError ||
    error?.status === 0 ||
    /network request failed|failed to fetch|network error|load failed/i.test(String(error?.message || ''))
  );
}

function Brand({ compact = false, caption = tr("Water Utility Operations") }) {
  return (
    <View style={styles.brand}>
      <View style={[styles.logo, compact && styles.logoCompact]}>
        <View style={styles.logoDrop} />
        <View style={styles.logoDropSmall} />
      </View>
      <View style={styles.brandCopy}>
        <Text style={styles.brandName}>AquaOps</Text>
        <Text style={styles.brandCaption} numberOfLines={1} accessibilityLabel={caption}>{caption}</Text>
      </View>
    </View>
  );
}

function PrimaryButton({ title, onPress, disabled, busy = false, tone = 'primary', style }) {
  return (
    <Pressable
      disabled={disabled || busy}
      accessibilityRole="button"
      accessibilityLabel={title}
      accessibilityState={{ disabled: disabled || busy, busy }}
      onPress={onPress}
      style={({ pressed }) => [
        styles.button,
        styles[`button_${tone}`],
        pressed && styles.pressed,
        (disabled || busy) && styles.disabled,
        style
      ]}
    >
      {busy
        ? <ActivityIndicator color={tone === 'ghost' ? colors.accent : colors.white} />
        : <Text style={[styles.buttonText, tone === 'ghost' && styles.buttonTextGhost]}>{title}</Text>}
    </Pressable>
  );
}

function Welcome({ onDemo, onConnect, onLanguage }) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.welcome}>
        <View style={styles.languageRow}>
          <Brand />
          <LanguageSwitch onLanguage={onLanguage} />
        </View>
        <View style={styles.welcomeServicePanel}>
          <Text accessibilityRole="header" style={styles.welcomeTitle}>{tr("Connect to your utility")}</Text>
          <PrimaryButton title={tr("Sign in or create account")} onPress={onConnect} />
        </View>
        <View style={styles.demoOptions}>
          <Text style={styles.sectionTitleText}>{tr("On-device demo")}</Text>
          <Pressable accessibilityRole="button" style={styles.demoChoice} onPress={() => onDemo('resident')}>
            <Text style={styles.linkAction}>{tr("Resident mode")}</Text>
            <Text style={styles.sectionAction}>›</Text>
          </Pressable>
          <Pressable accessibilityRole="button" style={styles.demoChoice} onPress={() => onDemo('crew')}>
            <Text style={styles.linkAction}>{tr("Field crew mode")}</Text>
            <Text style={styles.sectionAction}>›</Text>
          </Pressable>
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function AuthModal({ visible, onClose, onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [orgPreview, setOrgPreview] = useState('');
  const [serverEditor, setServerEditor] = useState(false);
  const [serverAddress, setServerAddress] = useState('');
  async function connectServer() {
    setBusy(true); setError('');
    try {
      await saveServerConnection(serverAddress);
      setForm((current) => ({ ...current, organizationSlug: '', email: '', password: '' }));
      setOrgPreview('');
      setServerEditor(false);
    } catch (requestError) {
      setError(tr(requestError.message));
    } finally {
      setBusy(false);
    }
  }
  const [form, setForm] = useState({ organizationSlug: ORGANIZATION_SLUG, displayName: '', phone: '', email: '', password: '' });
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

  async function verifyOrg() {
    if (!form.organizationSlug.trim()) return setOrgPreview('');
    try {
      const org = await lookupOrganization(form.organizationSlug);
      setOrgPreview(org.name);
    } catch {
      setOrgPreview(tr('Workspace ID not found'));
    }
  }

  async function submit() {
    setBusy(true); setError('');
    try {
      const user = mode === 'register' ? await registerResident(form) : await signIn(form.email, form.password);
      onAuthenticated(user);
      onClose();
    } catch (requestError) {
      setError(requestError.message);
    } finally { setBusy(false); }
  }

  return (
    <Modal visible={visible} animationType="slide" transparent onRequestClose={onClose}>
      <KeyboardAvoidingView style={styles.modalBackdrop} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.sheet}>
          <View style={styles.sheetHandle} />
          <View style={styles.sheetHeader}>
            <View>
              <Text style={styles.sheetTitle}>{serverEditor ? tr("Server connection") : mode === 'login' ? tr("Sign in") : tr("Create resident account")}</Text>
            </View>
            <Pressable accessibilityLabel={tr("Close")} onPress={onClose}><Text style={styles.close}>×</Text></Pressable>
          </View>
          {serverEditor ? (
            <>
              <Field label={tr("Server address")} value={serverAddress} onChangeText={setServerAddress} autoCapitalize="none" keyboardType="url" />
              {!!error && <Text style={styles.errorText} accessibilityLiveRegion="polite">{error}</Text>}
              <PrimaryButton title={tr("Check and save server")} onPress={connectServer} disabled={busy} />
              <Pressable onPress={() => { setServerEditor(false); setError(''); }}><Text style={styles.switchText}>{tr("Back to sign in")}</Text></Pressable>
            </>
          ) : <>
          {mode === 'register' && (
            <>
              <Field
                label={tr("Utility Workspace ID")}
                value={form.organizationSlug}
                onChangeText={(value) => set('organizationSlug', value.toLowerCase())}
                onBlur={verifyOrg}
                autoCapitalize="none"
                hint={orgPreview || tr('Provided by your utility')}
              />
              <Field label={tr("Name")} value={form.displayName} onChangeText={(value) => set('displayName', value)} autoComplete="name" />
              <Field label={tr("Phone (optional)")} value={form.phone} onChangeText={(value) => set('phone', value)} keyboardType="phone-pad" />
            </>
          )}
          <Field label={tr("Email")} value={form.email} onChangeText={(value) => set('email', value)} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
          <Field label={tr("Password")} value={form.password} onChangeText={(value) => set('password', value)} secureTextEntry autoComplete={mode === 'login' ? 'current-password' : 'new-password'} hint={mode === 'register' ? tr("At least 12 characters") : undefined} />
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          <PrimaryButton title={mode === 'login' ? tr("Sign in") : tr("Create account")} onPress={submit} disabled={busy} style={styles.sheetButton} />
          <Pressable onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}>
            <Text style={styles.switchText}>{mode === 'login' ? tr("New resident? Create an account") : tr("Already registered? Sign in")}</Text>
          </Pressable>
          <Pressable accessibilityRole="button" disabled={busy} onPress={() => { setServerAddress(API_URL); setError(''); setServerEditor(true); }}>
            <Text style={styles.switchText}>{tr("Change server")}</Text>
          </Pressable>
          <Text style={styles.serverText} numberOfLines={2}>{API_URL}</Text>
          </>}
        </View>
      </KeyboardAvoidingView>
    </Modal>
  );
}

function RequiredPasswordChange({ user, onComplete, onSignOut }) {
  const [currentPassword, setCurrentPassword] = useState('');
  const [newPassword, setNewPassword] = useState('');
  const [confirmPassword, setConfirmPassword] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');

  async function submit() {
    if (newPassword !== confirmPassword) return setError('The new passwords do not match.');
    setBusy(true); setError('');
    try {
      await changePassword(currentPassword, newPassword);
      onComplete({ ...user, mustChangePassword: false });
    } catch (requestError) {
      setError(requestError.message);
    } finally { setBusy(false); }
  }

  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.passwordChangeScreen}>
        <Brand />
        <View style={styles.welcomeServicePanel}>
          <Text style={styles.sheetTitle}>{tr("Change temporary password")}</Text>
          <Text style={styles.pageCopy}>{tr("Set a private password before accessing reports or operational messages.")}</Text>
          <Field label={tr("Temporary password")} value={currentPassword} onChangeText={setCurrentPassword} secureTextEntry autoComplete="current-password" />
          <Field label={tr("New password")} value={newPassword} onChangeText={setNewPassword} secureTextEntry autoComplete="new-password" hint={tr("At least 12 characters")} />
          <Field label={tr("Confirm new password")} value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry autoComplete="new-password" />
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          <PrimaryButton title={tr("Change password")} onPress={submit} disabled={busy} />
          <PrimaryButton title={tr("Sign out")} onPress={onSignOut} tone="ghost" style={styles.passwordSignOut} />
        </View>
      </ScrollView>
    </SafeAreaView>
  );
}

function Field({ label, hint, style, onFocus, onBlur, ...inputProps }) {
  const [focused, setFocused] = useState(false);
  return (
    <View style={styles.field}>
      <View style={styles.fieldLabelRow}>
        <Text style={styles.fieldLabel}>{tr(label)}</Text>
        {!!hint && <Text style={styles.fieldHint}>{hint}</Text>}
      </View>
      <TextInput accessibilityLabel={label} placeholderTextColor={colors.muted} selectionColor={colors.accent}
        {...inputProps}
        style={[styles.input, style, focused && styles.inputFocused]}
        onFocus={(event) => { setFocused(true); onFocus?.(event); }}
        onBlur={(event) => { setFocused(false); onBlur?.(event); }} />
    </View>
  );
}

function ScreenModal({ children, ...props }) {
  return (
    <Modal {...props}>
      <SafeAreaProvider>{children}</SafeAreaProvider>
    </Modal>
  );
}

function OrderStatus({ status }) {
  let tone = colors.text;
  if (['resolved', 'closed'].includes(status)) tone = colors.resolved;
  if (status === 'pending_sync') tone = colors.muted;
  if (['new', 'triaged', 'assigned'].includes(status)) tone = colors.accent;
  return <Text style={[styles.statusText, { color: tone }]}>{tr(statusLabels[status] || status)}</Text>;
}

function OutageCard({ item, timeZone, lead = false }) {
  const isPlanned = item.outageType === 'planned';
  const progress = item.restorationProgress;
  const eta = item.revisedRestoreAt || item.estimatedRestoreAt;
  return (
    <View style={[styles.noticeCard, lead && styles.serviceNotice]}>
      <View style={styles.noticeTop}>
        <Text style={[styles.noticeType, !isPlanned && item.status === 'active' && { color: colors.critical }]}>
          {item.status === 'cancelled' ? tr("Cancelled") : item.status === 'resolved' ? tr("Resolved") : isPlanned ? tr("Planned outage") : tr("Emergency outage")}
        </Text>
        <Text style={styles.noticeImpact}>{item.impactedCustomers} {tr("customers")}</Text>
      </View>
      <Text style={[styles.noticeTitle, lead && styles.serviceNoticeTitle]}>{item.title}</Text>
      <Text style={styles.noticeText}>{item.address}</Text>
      {progress && progress.total > 0 && (
        <View style={styles.progressRow}>
          <View style={styles.progressTrack}>
            <View style={[styles.progressFill, { width: `${progress.percent}%` }]} />
          </View>
          <Text style={styles.progressLabel}>
            {progress.restored}/{progress.total} {tr("restored")}{progress.partial ? ` (${tr("partial")})` : ''}
          </Text>
        </View>
      )}
      <Text style={styles.noticeRestore}>
        {item.status === 'resolved'
          ? tr("Service restored")
          : item.status === 'cancelled'
            ? (item.cancellationReason || '')
            : eta
              ? `${tr(item.revisedRestoreAt ? 'Revised restoration:' : 'Estimated restoration:')} ${new Date(eta).toLocaleString(getMobileLanguage(), { timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}`
              : tr("Restoration time pending")}
      </Text>
    </View>
  );
}

function ResidentReportRow({ item, onMessage }) {
  return (
    <View style={styles.orderCard}>
      <View style={styles.noticeTop}>
        <Text style={styles.reportRowTitle}>{tr(item.category)}</Text>
        <OrderStatus status={item.status} />
      </View>
      <Text style={styles.orderAddress}>{item.address}</Text>
      <Text numberOfLines={2} style={styles.orderDescription}>{item.description}</Text>
      <View style={styles.recordFacts}>
        {!!item.reference && <Text style={styles.reference}>{item.reference}</Text>}
        {item.attachmentCount > 0 && <Text style={styles.attachmentCount}>{tr("Attachments")} {item.attachmentCount}</Text>}
      </View>
      {onMessage && item.status !== 'pending_sync' && (
        <Pressable accessibilityRole="button" style={styles.messageLink} onPress={() => onMessage(item)}>
          <Text style={styles.messageLinkText}>{tr("Message dispatch")}</Text>
        </Pressable>
      )}
    </View>
  );
}

const isUrgentJob = (item) => ['high', 'critical'].includes(item.priority);
const nextJobLabel = (item) => ({
  assigned: item.crewAcceptedAt ? 'Start route' : 'Review assignment',
  en_route: 'Arrive on site',
  on_site: 'Continue on-site work'
})[item.status] || 'Open work order';

const JOB_FILTERS = [['all', 'All assignments'], ['urgent', 'Urgent / High'], ['in_progress', 'In Progress']];

function ChoiceMenu({ label, options, value, count, onChange }) {
  const [expanded, setExpanded] = useState(false);
  const selected = options.find(option => option[0] === value);
  const current = tr(selected?.[1] || value);
  function open() {
    if (Platform.OS !== 'ios') {
      setExpanded(!expanded);
      return;
    }
    setExpanded(true);
    ActionSheetIOS.showActionSheetWithOptions({
      title: tr(label),
      options: [...options.map(([key, title]) => (key === value ? '✓  ' : '') + tr(title)), tr('Cancel')],
      cancelButtonIndex: options.length,
      userInterfaceStyle: 'light'
    }, index => {
      setExpanded(false);
      if (options[index]) onChange(options[index][0]);
    });
  }
  return (
    <View style={styles.choiceMenu}>
      <Pressable style={styles.choiceTrigger} accessibilityRole="button"
        accessibilityLabel={`${tr(label)}, ${current}`} accessibilityState={{ expanded }} onPress={open}>
        <Text style={styles.choiceValue}>{current}{count != null ? ` · ${count}` : ''}</Text>
        <Text accessible={false} style={styles.choiceArrow}>⌄</Text>
      </Pressable>
      {Platform.OS !== 'ios' && expanded && options.map(([key, title]) => (
        <Pressable key={key} style={styles.choiceOption} accessibilityRole="radio"
          accessibilityState={{ checked: key === value }} onPress={() => { onChange(key); setExpanded(false); }}>
          <Text style={styles.orderAddress}>{tr(title)}</Text>
          {key === value && <Text style={styles.choiceArrow}>✓</Text>}
        </Pressable>
      ))}
    </View>
  );
}

function CrewAssignment({ item, lead, onOpen }) {
  return (
    <Pressable accessibilityRole="button" onPress={onOpen}
      style={({ pressed }) => [styles.assignmentRow, lead && styles.assignmentLead, pressed && styles.pressed]}>
      <View style={styles.noticeTop}>
        <OrderStatus status={item.status} />
        {isUrgentJob(item) && <Text style={item.priority === 'critical' ? styles.criticalText : styles.highPriorityText}>{tr(item.priority === 'critical' ? 'Critical' : 'High priority')}</Text>}
      </View>
      <Text style={[styles.orderCategory, lead && styles.assignmentTitle]}>{item.address || tr(item.category)}</Text>
      {!!item.address && <Text style={styles.orderAddress}>{tr(item.category)}</Text>}
      {lead && !!item.description && <Text style={styles.orderDescription} numberOfLines={2}>{item.description}</Text>}
      <View style={styles.recordFacts}>
        <Text style={styles.reference}>{item.reference}</Text>
        {item.checklistTotal > 0 && <Text style={styles.attachmentCount}>{tr("Checklist")} {item.checklistCompleted || 0}/{item.checklistTotal}</Text>}
      </View>
      {lead ? (
        <View style={styles.assignmentAction}>
          <Text style={styles.buttonText}>{tr(nextJobLabel(item))}</Text>
          <Text style={styles.assignmentArrow} accessibilityElementsHidden importantForAccessibility="no">›</Text>
        </View>
      ) : <Text style={styles.assignmentLink}>{tr(nextJobLabel(item))} ›</Text>}
    </Pressable>
  );
}

function CrewJobModal({ item, demo, onClose, onUpdated, onQueued, onMessage }) {
  const [checklist, setChecklist] = useState([]);
  const [resolutionNotes, setResolutionNotes] = useState(item?.resolutionNotes || '');
  const [materialsUsed, setMaterialsUsed] = useState(item?.materialsUsed || '');
  const [fieldObservations, setFieldObservations] = useState(item?.fieldObservations || '');
  const [holdReason, setHoldReason] = useState(item?.holdReason || '');
  const [followUpRequired, setFollowUpRequired] = useState(Boolean(item?.followUpRequired));
  const [conflictRecord, setConflictRecord] = useState(null);
  const [retryIntent, setRetryIntent] = useState(null);
  const [completionOpen, setCompletionOpen] = useState(item?.status === 'on_site');
  const [requirementsOpen, setRequirementsOpen] = useState(false);
  const [checklistState, setChecklistState] = useState('loading');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!item) return;
    setResolutionNotes(item.resolutionNotes || '');
    setMaterialsUsed(item.materialsUsed || '');
    setFieldObservations(item.fieldObservations || '');
    setHoldReason(item.holdReason || '');
    setFollowUpRequired(Boolean(item.followUpRequired));
    setConflictRecord(null);
    setRetryIntent(null);
    setCompletionOpen(item.status === 'on_site');
    setRequirementsOpen(false);
    setChecklistState('loading');
    setChecklist([]);
    if (demo) {
      setChecklistState('ready');
      setChecklist([
        { id: 'd1', label: 'Перекрыть задвижки в камерах ВК-14 и ВК-16', completed: true },
        { id: 'd2', label: 'Откачать воду и оградить котлован', completed: true },
        { id: 'd3', label: 'Смонтировать ремонтный хомут ДУ250 и опрессовать', completed: false },
        { id: 'd4', label: 'Промыть линию и открыть подачу на дома 107–111', completed: false }
      ]);
      return;
    }
    let active = true;
    getWorkOrderChecklist(item.id)
      .then((rows) => {
        if (!active) return;
        setChecklist(rows);
        setChecklistState('ready');
      })
      .catch(() => { if (active) setChecklistState('unavailable'); });
    return () => { active = false; };
  }, [demo, item?.id]);

  if (!item) return null;
  const nextStatus = { assigned: 'en_route', en_route: 'on_site', on_site: 'resolved' }[item.status];
  const nextLabel = { en_route: 'Start route', on_site: 'Arrive on site', resolved: 'Complete Work Order' }[nextStatus];
  const canAccept = !demo && item.status === 'assigned' && !item.crewAcceptedAt;
  const hasRequirements = Boolean(item.requiredSkills?.length || item.requiredMaterials?.length || item.equipmentRequired);
  const completedChecks = checklist.filter(({ completed }) => completed).length;

  async function toggleCheck(checkItem) {
    const nextCompleted = !checkItem.completed;
    setChecklist((cur) => cur.map((c) => c.id === checkItem.id ? { ...c, completed: nextCompleted } : c));
    if (demo) return;
    setBusy(true);
    try {
      await toggleWorkOrderChecklist(item.id, checkItem.id, nextCompleted, item.revision ?? 1);
      await onUpdated?.();
    } catch (error) {
      if (error.status === 409 && error.current) {
        setConflictRecord(error.current);
        if (Array.isArray(error.checklist)) setChecklist(error.checklist);
        Alert.alert(tr("Work order updated"), tr("Another operator updated this job. Review the refreshed checklist and try again."));
        await onUpdated?.();
      } else if (isNetworkFailure(error)) {
        try {
          const summary = await queueOfflineCrewUpdate({
            kind: 'checklist_toggle',
            workOrderId: item.id,
            workOrderReference: item.reference,
            itemId: checkItem.id,
            itemLabel: checkItem.label,
            completed: nextCompleted,
            expectedRevision: item.revision ?? 1
          });
          onQueued?.(summary);
          Alert.alert(tr("Saved offline"), tr("Checklist change will synchronize when connection returns."));
        } catch (queueErr) {
          setChecklist((cur) => cur.map((c) => c.id === checkItem.id ? { ...c, completed: checkItem.completed } : c));
          Alert.alert(tr("Queue limit reached"), queueErr.message);
        }
      } else {
        setChecklist((cur) => cur.map((c) => c.id === checkItem.id ? { ...c, completed: checkItem.completed } : c));
        Alert.alert(tr("Update failed"), error.message);
      }
    } finally {
      setBusy(false);
    }
  }

  async function addPhoto() {
    try {
      const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
      if (result.canceled) return;
      const asset = result.assets?.[0];
      if (!asset) return;
      if (asset.fileSize && asset.fileSize > 8 * 1024 * 1024) {
        return Alert.alert(tr("File too large"), tr("Site photos must be 8 MB or smaller."));
      }
      if (demo) return Alert.alert(tr("Demo mode"), tr("Photo evidence attaches when connected to the server."));
      setBusy(true);
      try {
        await uploadWorkOrderAttachment(item.id, asset);
        Alert.alert(tr("Photo uploaded"), tr("Evidence attached to this work order."));
        await onUpdated?.();
      } catch (uploadErr) {
        if (isNetworkFailure(uploadErr)) {
          const summary = await queueOfflineCrewUpdate({
            kind: 'attachment',
            workOrderId: item.id,
            workOrderReference: item.reference,
            attachment: asset
          });
          onQueued?.(summary);
          Alert.alert(tr("Photo queued offline"), tr("Site photo is queued and will upload when connection returns."));
        } else {
          Alert.alert(tr("Upload failed"), uploadErr.message);
        }
      }
    } catch (error) {
      Alert.alert(tr("Upload failed"), error.message);
    } finally { setBusy(false); }
  }

  async function submitUpdate(targetStatus = item.status, overrideRevision = null, acceptAssignment = false) {
    const payload = {
      status: targetStatus,
      resolutionNotes: resolutionNotes.trim(),
      materialsUsed: materialsUsed.trim(),
      fieldObservations: fieldObservations.trim(),
      holdReason,
      followUpRequired,
      expectedRevision: overrideRevision ?? item.revision ?? 1,
      ...(acceptAssignment ? { acceptAssignment: true } : {})
    };
    setBusy(true);
    setConflictRecord(null);
    setRetryIntent(null);
    try {
      if (demo) {
        onUpdated({ ...item, ...payload, revision: (item.revision || 1) + 1 });
        onClose();
        return;
      }
      await updateWorkOrder(item.id, payload);
      await onUpdated();
      onClose();
    } catch (error) {
      if (error.status === 409 && error.current) {
        // Preserve user's field notes, materials, and exact intended status (never silently advance status)
        setConflictRecord(error.current);
        setRetryIntent({ status: targetStatus === item.status ? error.current.status : targetStatus, acceptAssignment });
      } else if (isNetworkFailure(error)) {
        try {
          const summary = await queueOfflineCrewUpdate({
            kind: 'work_order_patch',
            workOrderId: item.id,
            workOrderReference: item.reference,
            payload
          });
          onQueued?.(summary);
          Alert.alert(tr("Saved offline"), tr("Your field update is queued safely and will sync when online."));
          onClose();
        } catch (queueErr) {
          Alert.alert(tr("Queue limit reached"), queueErr.message);
        }
      } else {
        Alert.alert(tr("Could not update job"), error.message);
      }
    } finally { setBusy(false); }
  }

  return (
    <ScreenModal visible={Boolean(item)} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.reportScreen}>
        <View style={styles.reportHeader}>
          <Pressable onPress={onClose} accessibilityRole="button" accessibilityLabel={tr("Close job details")}><Text style={styles.cancelText}>{tr("Close")}</Text></Pressable>
          <Text style={styles.reportHeaderTitle}>{item.reference}</Text>
          <Pressable onPress={() => onMessage(item)} accessibilityRole="button" accessibilityLabel={tr("Open job chat")}><Text style={styles.linkAction}>{tr("Chat")}</Text></Pressable>
        </View>
        <KeyboardAvoidingView style={styles.jobWorkspace} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <ScrollView contentContainerStyle={styles.reportForm} keyboardShouldPersistTaps="handled">
            <View style={styles.jobBrief}>
              <View style={styles.recordFacts}>
                <OrderStatus status={item.status} />
                {isUrgentJob(item) && <Text style={item.priority === 'critical' ? styles.criticalText : styles.highPriorityText}>{tr(item.priority === 'critical' ? 'Critical' : 'High priority')}</Text>}
              </View>
              <Text accessibilityRole="header" style={styles.jobAddress}>{item.address || tr(item.category)}</Text>
              {!!item.address && <Text style={styles.orderCategory}>{tr(item.category)}</Text>}
              <Text style={styles.orderDescription}>{item.description}</Text>
              {Boolean(item.reporterName || item.reporterPhone) && (
                <Text style={styles.attachmentCount}>{[item.reporterName, item.reporterPhone].filter(Boolean).join(' · ')}</Text>
              )}
            </View>

            {item.location && (
              <PrimaryButton
                title={tr("Open Turn-by-Turn Navigation ↗")}
                tone="ghost"
                onPress={() => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${item.location.lat},${item.location.lng}`).catch(() => Alert.alert(tr("Maps unavailable"), tr("Could not open turn-by-turn navigation.")))}
              />
            )}

            {conflictRecord && (
              <View style={styles.conflictBox}>
                <Text style={styles.conflictTitle}>{tr("Concurrent update detected")}</Text>
                <Text style={styles.conflictBody}>
                  {tr("Latest dispatch status")} · {tr(statusLabels[conflictRecord.status] || conflictRecord.status)} ({tr("Revision")} {conflictRecord.revision}). {tr("Your notes and materials are still here.")}
                </Text>
                {retryIntent && (
                  <PrimaryButton
                    title={tr("Apply my changes on latest revision")}
                    onPress={() => submitUpdate(retryIntent.status, conflictRecord.revision, retryIntent.acceptAssignment)}
                    disabled={busy}
                  />
                )}
              </View>
            )}

            {item.approvalRequired && <Text style={styles.pageCopy}>
              {item.supervisorReviewStatus === 'pending' ? tr("Awaiting supervisor review") : tr("Supervisor approval is required to close this job.")}
            </Text>}
            {!!item.crewAcceptedAt && <Text style={styles.pageCopy}>{tr("Assignment accepted")}</Text>}
            {hasRequirements && (
              <View style={styles.jobSection}>
                <Pressable accessibilityRole="button" accessibilityState={{ expanded: requirementsOpen }}
                  onPress={() => setRequirementsOpen((open) => !open)} style={styles.jobSectionToggle}>
                  <Text style={styles.sectionTitleText}>{tr("Job requirements")}</Text>
                  <Text style={styles.linkAction}>{requirementsOpen ? '−' : '+'}</Text>
                </Pressable>
                {requirementsOpen && (
                  <View style={styles.jobSectionBody}>
                    {!!item.requiredSkills?.length && <Text style={styles.pageCopy}>{tr("Skills:")} {item.requiredSkills.join(', ')}</Text>}
                    {!!item.requiredMaterials?.length && <Text style={styles.pageCopy}>{tr("Planned materials:")} {item.requiredMaterials.join(', ')}</Text>}
                    {!!item.equipmentRequired && <Text style={styles.pageCopy}>{item.equipmentRequired}</Text>}
                  </View>
                )}
              </View>
            )}
            <View style={styles.fieldChecklist}>
            <View style={styles.jobSectionToggle}>
              <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Field checklist")}</Text>
              {checklist.length > 0 && <Text style={styles.attachmentCount}>{completedChecks}/{checklist.length}</Text>}
            </View>
            {checklist.length ? checklist.map((c) => (
              <Pressable
                key={c.id}
                onPress={() => toggleCheck(c)}
                disabled={busy}
                accessibilityRole="checkbox"
                accessibilityState={{ checked: Boolean(c.completed), disabled: busy }}
                accessibilityLabel={c.label}
                style={styles.checkRow}
              >
                <View style={[styles.checkBox, c.completed && styles.checkBoxDone]}>
                  <Text style={styles.checkMark}>{c.completed ? '✓' : ''}</Text>
                </View>
                <Text style={[styles.checkLabel, c.completed && styles.checkLabelDone]}>{c.label}</Text>
              </Pressable>
            )) : (
              <Text style={styles.pageCopy}>{tr({
                loading: "Loading the checklist…",
                unavailable: "Checklist unavailable. Reconnect and reopen this work order.",
                ready: "No checklist tasks assigned."
              }[checklistState])}</Text>
            )}
            </View>

            <View style={styles.jobSection}>
              <Pressable accessibilityRole="button" accessibilityState={{ expanded: completionOpen }}
                onPress={() => setCompletionOpen((open) => !open)} style={styles.jobSectionToggle}>
                <Text style={styles.sectionTitleText}>{tr("Field notes and completion")}</Text>
                <Text style={styles.linkAction}>{completionOpen ? '−' : '+'}</Text>
              </Pressable>
              {completionOpen && <View style={styles.jobSectionBody}>
            <Field
              label={tr("Materials used")}
              value={materialsUsed}
              onChangeText={setMaterialsUsed}
              placeholder={tr("e.g. repair clamp, EPDM gaskets")}
            />
            <Field
              label={tr("Field observations")}
              value={fieldObservations}
              onChangeText={setFieldObservations}
              placeholder={tr("Pipe condition, pressure reading, excavation notes")}
              multiline
              numberOfLines={3}
              textAlignVertical="top"
            />
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>{tr("Work hold")}</Text>
              <ChoiceMenu label="Work hold" options={HOLD_OPTIONS} value={holdReason} onChange={setHoldReason} />
            </View>
            <Pressable
              onPress={() => setFollowUpRequired((v) => !v)}
              accessibilityRole="checkbox"
              accessibilityState={{ checked: followUpRequired }}
              style={styles.checkRow}
            >
              <View style={[styles.checkBox, followUpRequired && styles.checkBoxDone]}>
                <Text style={styles.checkMark}>{followUpRequired ? '✓' : ''}</Text>
              </View>
              <Text style={styles.checkLabel}>{tr("Flag follow-up / permanent repair required")}</Text>
            </Pressable>
            <Field
              label={tr("Field resolution notes")}
              value={resolutionNotes}
              onChangeText={setResolutionNotes}
              placeholder={tr("Record findings, pressure readings, and repair outcome")}
              multiline
              numberOfLines={4}
              textAlignVertical="top"
            />

              </View>}
            </View>
            <View style={styles.jobEvidence}>
              <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Site photos")}</Text>
              {!!item.attachmentCount && <Text style={styles.attachmentCount}>{tr("Attachments")} {item.attachmentCount}</Text>}
              <PrimaryButton title={tr("Attach Site Photo")} tone="ghost" onPress={addPhoto} disabled={busy} />
            </View>
          </ScrollView>
          <View style={styles.jobFooter}>
            <PrimaryButton title={tr("Save notes")} tone={nextStatus ? 'ghost' : 'primary'} onPress={() => submitUpdate(item.status)} disabled={busy} />
            {canAccept && (
              <PrimaryButton title={tr("Accept assignment")} onPress={() => submitUpdate(item.status, null, true)} disabled={busy} style={styles.jobPrimaryAction} />
            )}
            {nextStatus && !canAccept && (
              <PrimaryButton title={tr(nextLabel)} onPress={() => submitUpdate(nextStatus)} disabled={busy} style={styles.jobPrimaryAction} />
            )}
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ScreenModal>
  );
}

function SyncStatusBanner({ summary, sessionExpired, onOpenQueue, onReauth }) {
  if (!summary && !sessionExpired) return null;
  const hasIssues = Boolean(
    sessionExpired ||
    summary?.storageCorrupted ||
    summary?.authSuspended ||
    summary?.totalCount > 0 ||
    summary?.nearCapacity ||
    summary?.atCapacity
  );
  if (!hasIssues) return null;
  const urgent = Boolean(sessionExpired || summary?.storageCorrupted || summary?.authSuspended || summary?.conflictCount > 0 || summary?.failedCount > 0 || summary?.atCapacity);
  const parts = [];
  if (summary?.pendingCount > 0) parts.push(`${summary.pendingCount} pending`);
  if (summary?.conflictCount > 0) parts.push(`${summary.conflictCount} conflict${summary.conflictCount === 1 ? '' : 's'}`);
  if (summary?.failedCount > 0) parts.push(`${summary.failedCount} failed`);
  return (
    <Pressable
      onPress={sessionExpired || summary?.authSuspended ? onReauth : onOpenQueue}
      style={[styles.offlineBanner, urgent && styles.offlineBannerUrgent]}
    >
      <View style={styles.offlineBannerRow}>
        <Text style={[styles.offlineBannerTitle, urgent && { color: colors.critical }]}>
          {summary?.storageCorrupted
            ? 'Offline queue storage corrupted — recovery required'
            : sessionExpired || summary?.authSuspended
              ? 'Sync paused — sign in to resume'
              : summary?.atCapacity
                ? `Offline queue full (${summary.totalCount}/${summary.maxCapacity})`
                : summary?.conflictCount > 0
                  ? 'Sync conflicts require review'
                  : summary?.failedCount > 0
                    ? 'Failed offline operations need review'
                    : 'Offline queue waiting to sync'}
        </Text>
        <Text style={[styles.linkAction, urgent && { color: colors.critical }]}>
          {sessionExpired || summary?.authSuspended ? tr("Sign in") : 'Review →'}
        </Text>
      </View>
      <Text style={styles.offlineBannerText}>
        {summary?.storageCorrupted
          ? 'Damaged data was preserved for recovery and not overwritten.'
          : parts.length
            ? `${parts.join(' · ')} (${summary.totalCount}/${summary.maxCapacity})`
            : 'All queued work is preserved on this device.'}
        {summary?.nearCapacity ? ' · Approaching offline storage limit.' : ''}
      </Text>
    </Pressable>
  );
}

const reconciliationFields = [
  { key: 'materialsUsed', label: 'Materials used' },
  { key: 'fieldObservations', label: 'Field observations', multiline: true },
  { key: 'resolutionNotes', label: 'Field resolution notes', multiline: true }
];

function conflictFieldValue(conflict, edits, key) {
  return edits?.[key] ?? conflict.originalMutation?.payload?.[key] ?? conflict.currentServerRecord?.[key] ?? '';
}

function WorkOrderReconciliation({ conflict, edits, onEdit }) {
  const mutation = conflict.originalMutation;
  const server = conflict.currentServerRecord;
  const isOrder = mutation.kind === 'work_order_patch';
  const formatStatus = (status) => status ? tr(statusLabels[status] || status) : '—';

  return (
    <>
      <View style={styles.syncRecord}>
        <Text accessibilityRole="header" style={styles.syncRecordTitle}>{conflict.workOrderReference || conflict.workOrderId}</Text>
        <Text style={styles.orderDescription}>{conflict.conflictReason}</Text>
        <View style={styles.revisionComparison}>
          <View style={styles.revisionColumn}>
            <Text style={styles.fieldHint}>{tr("Queued from")}</Text>
            <Text style={styles.revisionValue}>{tr("Revision")} {conflict.originalRevision ?? '—'}</Text>
            {isOrder && !!mutation.payload?.status && <Text style={styles.orderDescription}>{formatStatus(mutation.payload.status)}</Text>}
          </View>
          <View style={[styles.revisionColumn, styles.revisionServer]}>
            <Text style={styles.fieldHint}>{tr("Current on server")}</Text>
            <Text style={styles.revisionValue}>{tr("Revision")} {server?.revision ?? '—'}</Text>
            {isOrder && !!server?.status && <Text style={styles.orderDescription}>{formatStatus(server.status)}</Text>}
          </View>
        </View>
      </View>
      {isOrder && (
        <View style={styles.syncFields}>
          <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Changes to send")}</Text>
          {reconciliationFields.map(({ key, label, multiline }) => {
            const value = conflictFieldValue(conflict, edits, key);
            const queuedValue = conflictFieldValue(conflict, null, key);
            const serverValue = server?.[key] ?? '';
            const differs = server && queuedValue !== serverValue;
            return (
              <View key={key} style={styles.syncField}>
                <Field label={tr(label)} value={value} onChangeText={(next) => onEdit(key, next)}
                  multiline={multiline} numberOfLines={multiline ? 2 : undefined}
                  textAlignVertical={multiline ? 'top' : undefined}
                  style={multiline ? [styles.input, styles.syncMultiline] : styles.input} />
                {differs && (
                  <View style={styles.syncServerValue}>
                    <View style={styles.syncServerCopy}>
                      <Text style={styles.fieldHint}>{tr("On server")}</Text>
                      <Text style={styles.orderDescription}>{serverValue || tr("No value recorded")}</Text>
                    </View>
                    {value !== serverValue && (
                      <Pressable accessibilityRole="button"
                        accessibilityLabel={tr("Use server value for {field}").replace('{field}', tr(label))}
                        onPress={() => onEdit(key, serverValue)} style={styles.syncLink}>
                        <Text style={styles.linkAction}>{tr("Use server value")}</Text>
                      </Pressable>
                    )}
                  </View>
                )}
              </View>
            );
          })}
        </View>
      )}
      {mutation.kind === 'checklist_toggle' && (
        <View style={styles.syncFields}>
          <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Checklist change")}</Text>
          <Text style={styles.orderDescription}>{mutation.itemLabel || mutation.itemId} · {tr(mutation.completed ? "Mark complete" : "Mark open")}</Text>
        </View>
      )}
    </>
  );
}

function SyncQueueModal({ visible, isResident, summary, sessionExpired, onClose, onReauth, onSyncNow, onRefreshSummary }) {
  const [busyId, setBusyId] = useState('');
  const [selectedConflictId, setSelectedConflictId] = useState(null);
  const [conflictEdits, setConflictEdits] = useState({});

  if (!visible) return null;
  const conflicts = summary?.conflicts || [];
  const failedItems = (summary?.items || []).filter((i) => i.status === 'failed');
  const pendingItems = (summary?.items || []).filter((i) => i.status === 'pending');
  const selectedConflict = conflicts.find(({ id }) => id === selectedConflictId);
  const reviewBusy = selectedConflict && busyId === selectedConflict.id;

  function closeQueue() {
    Keyboard.dismiss();
    setSelectedConflictId(null);
    onClose();
  }

  function backToQueue() {
    Keyboard.dismiss();
    setSelectedConflictId(null);
  }

  function updateConflictField(key, value) {
    setConflictEdits((edits) => ({
      ...edits,
      [selectedConflict.id]: { ...edits[selectedConflict.id], [key]: value }
    }));
  }

  async function handleRetryConflict(conflict) {
    Keyboard.dismiss();
    setBusyId(conflict.id);
    try {
      const mut = conflict.originalMutation;
      const overrides = {};
      if (mut.kind === 'work_order_patch') {
        const latestRev = conflict.currentServerRecord?.revision ?? conflict.originalRevision;
        overrides.expectedRevision = latestRev;
        overrides.payload = {
          status: mut.payload?.status || conflict.currentServerRecord?.status,
          ...Object.fromEntries(reconciliationFields.map(({ key }) =>
            [key, conflictFieldValue(conflict, conflictEdits[conflict.id], key)]))
        };
      } else if (mut.kind === 'checklist_toggle') {
        overrides.expectedRevision = conflict.currentServerRecord?.revision ?? conflict.originalRevision;
      }
      await retryOfflineConflict(conflict.id, overrides);
      await onSyncNow?.();
      await onRefreshSummary?.();
    } catch (err) {
      Alert.alert(tr("Retry failed"), err.message);
    } finally { setBusyId(''); }
  }

  function handleDiscardConflict(conflict) {
    Alert.alert(
      tr("Discard unsynced update?"),
      tr("This will permanently discard your queued offline change and keep the server version."),
      [
        { text: tr("Keep"), style: 'cancel' },
        {
          text: tr("Discard"),
          style: 'destructive',
          onPress: async () => {
            setBusyId(conflict.id);
            try {
              await discardOfflineConflict(conflict.id);
              await onRefreshSummary?.();
            } finally { setBusyId(''); }
          }
        }
      ]
    );
  }

  async function handleReattachPhoto(item) {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], quality: 0.85 });
    if (result.canceled || !result.assets?.[0]) return;
    const asset = result.assets[0];
    if (asset.fileSize && asset.fileSize > 8 * 1024 * 1024) {
      return Alert.alert(tr("Photo is too large"), tr("Choose an image smaller than 8 MB."));
    }
    setBusyId(item.id);
    try {
      if (isResident) await retryFailedOfflineReport(item.id, { attachment: asset });
      else await retryFailedCrewOp(item.id, { attachment: asset });
      await onSyncNow?.();
      await onRefreshSummary?.();
    } catch (err) {
      Alert.alert(tr("Retry failed"), err.message);
    } finally { setBusyId(''); }
  }

  async function handleRetryFailed(item, overrides = {}) {
    setBusyId(item.id);
    try {
      if (isResident) await retryFailedOfflineReport(item.id, overrides);
      else await retryFailedCrewOp(item.id, overrides);
      await onSyncNow?.();
      await onRefreshSummary?.();
    } catch (err) {
      Alert.alert(tr("Retry failed"), err.message);
    } finally { setBusyId(''); }
  }

  function handleDiscardFailed(item) {
    Alert.alert(
      tr("Discard failed operation?"),
      tr("This removes the failed offline item from this device permanently."),
      [
        { text: tr("Cancel"), style: 'cancel' },
        {
          text: tr("Discard"),
          style: 'destructive',
          onPress: async () => {
            setBusyId(item.id);
            try {
              if (isResident) await discardFailedOfflineReport(item.id);
              else await discardFailedCrewOp(item.id);
              await onRefreshSummary?.();
            } finally { setBusyId(''); }
          }
        }
      ]
    );
  }

  return (
    <ScreenModal visible={visible} animationType="slide" onRequestClose={selectedConflict ? backToQueue : closeQueue}>
      <SafeAreaView style={styles.reportScreen}>
        <KeyboardAvoidingView style={styles.jobWorkspace} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.syncHeader}>
            <Pressable accessibilityRole="button" onPress={selectedConflict ? backToQueue : closeQueue} style={styles.syncLink}>
              <Text style={styles.linkAction}>{tr(selectedConflict ? "Back to sync" : "Close")}</Text>
            </Pressable>
            {!selectedConflict && (
              <Pressable accessibilityRole="button" onPress={() => onSyncNow?.()} style={styles.syncLink}>
                <Text style={styles.linkAction}>{tr("Sync now")}</Text>
              </Pressable>
            )}
          </View>
          {selectedConflict ? (
            <>
              <ScrollView contentContainerStyle={styles.syncBody} keyboardShouldPersistTaps="handled"
                keyboardDismissMode="on-drag" automaticallyAdjustKeyboardInsets={false}>
                <WorkOrderReconciliation conflict={selectedConflict} edits={conflictEdits[selectedConflict.id]} onEdit={updateConflictField} />
              </ScrollView>
              <View style={styles.syncFooter}>
                <Pressable accessibilityRole="button" accessibilityState={{ disabled: Boolean(reviewBusy) }} disabled={reviewBusy}
                  style={styles.syncLink} onPress={() => handleDiscardConflict(selectedConflict)}>
                  <Text style={styles.syncDiscard}>{tr("Discard update")}</Text>
                </Pressable>
                <PrimaryButton title={tr("Send reconciled update")} onPress={() => handleRetryConflict(selectedConflict)}
                  busy={Boolean(reviewBusy)} style={styles.syncPrimary} />
              </View>
            </>
          ) : (
            <ScrollView contentContainerStyle={styles.syncBody}>
              <View style={styles.syncRecord}>
                <Text accessibilityRole="header" style={styles.syncRecordTitle}>{tr("Offline sync")}</Text>
                <Text style={styles.orderDescription}>
                  {summary?.atCapacity ? tr("Offline storage is full") : tr("Saved on this device")} · {summary?.totalCount || 0} / {summary?.maxCapacity || 50}
                </Text>
              </View>

              {summary?.storageCorrupted && (
                <View style={styles.failedBox}>
                  <Text style={[styles.conflictTitle, { color: colors.critical }]}>{tr("Storage corruption detected")}</Text>
                  <Text style={styles.conflictBody}>
                    {summary.storageError || 'Persisted offline queue JSON could not be parsed. The damaged payload has been preserved for recovery.'}
                  </Text>
                  <PrimaryButton
                    title={tr("Archive damaged backup & reset queue")}
                    onPress={() => Alert.alert(
                      tr("Reset corrupted offline queue?"),
                      tr("The damaged data stays preserved in the recovery backup key, and the active queue will be reset so you can resume offline work."),
                      [
                        { text: tr("Cancel"), style: 'cancel' },
                        {
                          text: 'Archive & reset',
                          style: 'destructive',
                          onPress: async () => {
                            await resetCorruptedOfflineQueue(isResident ? 'report' : 'crew', { preserveBackup: true });
                            await onRefreshSummary?.();
                          }
                        }
                      ]
                    )}
                  />
                </View>
              )}

              {(sessionExpired || summary?.authSuspended) && (
                <View style={styles.conflictBox}>
                  <Text style={styles.conflictTitle}>{tr("Synchronization suspended (401)")}</Text>
                  <Text style={styles.conflictBody}>
                    {summary?.authSuspendedReason || 'Your session expired. Queued operations are preserved safely on this device.'}
                  </Text>
                  <PrimaryButton title={tr("Sign in to resume sync")} onPress={onReauth} />
                </View>
              )}

              {conflicts.length > 0 && (
                <View style={styles.syncGroup}>
                  <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Needs review")} ({conflicts.length})</Text>
                  {conflicts.map((conflict) => (
                    <Pressable key={conflict.id} accessibilityRole="button"
                      onPress={() => setSelectedConflictId(conflict.id)}
                      style={({ pressed }) => [styles.syncRow, pressed && styles.pressed]}>
                      <View style={styles.syncRecord}>
                        <Text style={styles.reference}>{conflict.workOrderReference || conflict.workOrderId}</Text>
                        <Text style={styles.orderDescription}>{conflict.conflictReason}</Text>
                      </View>
                      <Text style={styles.linkAction}>{tr("Review changes")} ›</Text>
                    </Pressable>
                  ))}
                </View>
              )}

              {failedItems.length > 0 && (
                <>
                  <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Failed operations")} ({failedItems.length})</Text>
                  {failedItems.map((item) => (
                    <View key={item.id} style={styles.failedBox}>
                      <View style={styles.orderCardTop}>
                        <Text style={[styles.conflictTitle, { color: colors.critical }]}>
                          {item.createdOrderReference || item.workOrderReference || item.payload?.reference || item.kind}
                        </Text>
                        <Text style={styles.fieldHint}>{item.errorCategory}{item.errorStatus ? ` (${item.errorStatus})` : ''}</Text>
                      </View>
                      <Text style={styles.conflictBody}>{item.errorMessage || 'Operation rejected by server.'}</Text>
                      {item.createdOrderId ? (
                        <Text style={styles.fieldHint}>{tr("Report already created on server; only the photo attachment needs action.")} </Text>
                      ) : null}
                      <View style={styles.queueActionRow}>
                        {(item.stage === 'upload_attachment' || item.kind === 'attachment') && (
                          <PrimaryButton
                            title={tr("Pick photo")}
                            tone="ghost"
                            onPress={() => handleReattachPhoto(item)}
                            disabled={busyId === item.id}
                          />
                        )}
                        {item.createdOrderId && item.stage === 'upload_attachment' && (
                          <PrimaryButton
                            title={tr("Finish w/o photo")}
                            tone="ghost"
                            onPress={() => handleRetryFailed(item, { dropAttachment: true })}
                            disabled={busyId === item.id}
                          />
                        )}
                        <PrimaryButton
                          title={tr("Retry")}
                          onPress={() => handleRetryFailed(item)}
                          disabled={busyId === item.id}
                          style={{ flex: 1 }}
                        />
                        <PrimaryButton
                          title={tr("Discard")}
                          tone="ghost"
                          onPress={() => handleDiscardFailed(item)}
                          disabled={busyId === item.id}
                        />
                      </View>
                    </View>
                  ))}
                </>
              )}

              {pendingItems.length > 0 && (
                <>
                  <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("Pending sync")} ({pendingItems.length})</Text>
                  {pendingItems.map((item) => (
                    <View key={item.id} style={styles.orderCard}>
                      <View style={styles.orderCardTop}>
                        <Text style={styles.reference}>{item.workOrderReference || item.payload?.reference || item.kind}</Text>
                        <Text style={styles.fieldHint}>{tr("Attempts:")} {item.attemptCount || 0}</Text>
                      </View>
                      <Text style={styles.orderDescription}>
                        {item.kind === 'resident_report'
                          ? `${item.payload?.category || 'Report'} · ${item.payload?.address || ''}${item.createdOrderId ? ' (uploading photo)' : ''}`
                          : item.kind === 'work_order_patch'
                            ? `Update status → ${statusLabels[item.payload?.status] || item.payload?.status}`
                            : item.kind === 'checklist_toggle'
                              ? `Checklist: ${item.itemLabel || item.itemId}`
                              : item.kind === 'attachment'
                                ? `Upload photo: ${item.attachment?.fileName || 'image'}`
                                : `Message: ${item.body || ''}`}
                      </Text>
                      {item.nextRetryAt && (
                        <Text style={styles.fieldHint}>{tr("Next retry:")} {new Date(item.nextRetryAt).toLocaleTimeString(getMobileLanguage(), { hour: '2-digit', minute: '2-digit', second: '2-digit' })}
                          {item.errorCategory === 'rate_limited' ? ' (rate-limited 429)' : ''}
                        </Text>
                      )}
                    </View>
                  ))}
                </>
              )}

              {!conflicts.length && !failedItems.length && !pendingItems.length && !(sessionExpired || summary?.authSuspended || summary?.storageCorrupted) && (
                <EmptyState title={tr("All synchronized")} text={tr("No pending operations, conflicts, or failures on this device.")} />
              )}
            </ScrollView>
          )}
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ScreenModal>
  );
}

function ResidentHome({ orders, outages, timeZone, syncSummary, sessionExpired, onOpenQueue, onReauth, onReport, onMessage, onOpenOutages, onOpenReports, refreshing, onRefresh }) {
  const active = orders.filter((item) => !['resolved', 'closed'].includes(item.status));
  const notices = outages.filter((item) => ['active', 'scheduled'].includes(item.status));
  const lead = notices.find((item) => item.status === 'active' && item.outageType === 'emergency') ||
    notices.find((item) => item.status === 'active') || notices[0];
  return (
    <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}>
      <Text accessibilityRole="header" style={styles.pageTitle}>{tr("Service updates")}</Text>
      <SyncStatusBanner summary={syncSummary} sessionExpired={sessionExpired} onOpenQueue={onOpenQueue} onReauth={onReauth} />
      <View style={styles.serviceOverview}>
        {lead ? <OutageCard item={lead} timeZone={timeZone} lead /> : (
          <View style={styles.serviceNotice}>
            <Text accessibilityRole="header" style={styles.serviceNoticeTitle}>{tr("No current or scheduled notices")}</Text>
            <Text style={styles.orderDescription}>{tr("Check this page for published service interruptions.")}</Text>
          </View>
        )}
        <Pressable accessibilityRole="button" style={styles.homeLink} onPress={onOpenOutages}>
          <Text style={styles.linkAction}>{tr("View service notices")}</Text>
          <Text style={styles.homeCount}>{notices.length}  ›</Text>
        </Pressable>
      </View>
      <View style={styles.residentReportAction}>
        <PrimaryButton title={tr("Report a water issue")} onPress={onReport} />
      </View>
      <View style={styles.residentReports}>
        <Pressable accessibilityRole="button" style={styles.homeLink} onPress={onOpenReports}>
          <Text accessibilityRole="header" style={styles.sectionTitleText}>{tr("My reports")}</Text>
          <Text style={styles.homeCount}>{active.length}  ›</Text>
        </Pressable>
        {orders[0] ? <ResidentReportRow item={orders[0]} onMessage={onMessage} />
          : <Text style={styles.pageCopy}>{tr("Your submitted service reports will appear here.")}</Text>}
      </View>
    </ScrollView>
  );
}

function CrewJobs({ orders, syncSummary, sessionExpired, onOpenQueue, onReauth, onOpenJob, onShareLocation, locationSharing, refreshing, onRefresh }) {
  const [filter, setFilter] = useState('all');
  const inProgress = (item) => ['on_site', 'en_route'].includes(item.status);
  const matching = orders.filter(item => filter === 'urgent' ? isUrgentJob(item) : filter === 'in_progress' ? inProgress(item) : true);
  const active = matching.filter(item => !['resolved', 'closed'].includes(item.status));
  const lead = active.find(item => item.status === 'on_site') || active.find(item => item.status === 'en_route') ||
    active.find(isUrgentJob) || active[0];
  const remaining = matching.filter(item => item.id !== lead?.id);
  return (
    <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.accent} />}>
      <Text accessibilityRole="header" style={styles.pageTitle}>{tr("Assigned work orders")}</Text>
      <View style={styles.shiftCard}>
        <ChoiceMenu label="Filter assignments" options={JOB_FILTERS} value={filter} count={matching.length} onChange={setFilter} />
        <Pressable accessibilityRole="switch" accessibilityState={{ checked: locationSharing }} accessibilityLabel={tr("Share field location")}
          style={styles.shiftLive} onPress={onShareLocation}>
          <View style={[styles.liveDot, !locationSharing && { backgroundColor: colors.muted }]} />
          <Text style={styles.gpsState}>{tr(locationSharing ? 'GPS On' : 'GPS Off')}</Text>
        </Pressable>
      </View>
      <SyncStatusBanner summary={syncSummary} sessionExpired={sessionExpired} onOpenQueue={onOpenQueue} onReauth={onReauth} />
      {lead && <CrewAssignment item={lead} lead onOpen={() => onOpenJob(lead)} />}
      <View style={styles.crewQueue}>
        {remaining.length > 0
          ? remaining.map((item) => <CrewAssignment key={item.id} item={item} onOpen={() => onOpenJob(item)} />)
          : !lead && <EmptyState title={tr("No matching jobs")} text={tr("Dispatch assignments will appear here automatically.")} />}
      </View>
    </ScrollView>
  );
}

function EmptyState({ title, text }) {
  return <View style={styles.empty}><Text style={styles.emptyTitle}>{title}</Text><Text style={styles.emptyText}>{text}</Text></View>;
}

function LanguageSwitch({ onLanguage }) {
  const ru = getMobileLanguage() === 'ru';
  return <PrimaryButton title={ru ? 'English' : 'Русский'} tone="ghost" onPress={() => onLanguage(ru ? 'en' : 'ru')} />;
}

function Account({ user, demo, onSignOut, onLanguage, connected }) {
  return (
    <ScrollView contentContainerStyle={styles.screenContent}>
      <View style={styles.accountHero}>
        <Text accessibilityRole="header" style={styles.pageTitle}>{user.displayName}</Text>
        <Text style={styles.accountRole}>{tr(user.role === 'crew' ? 'Field crew' : 'Resident')}</Text>
      </View>
      <View style={styles.accountPanel}>
        <AccountRow label={tr("Organization")} value={demo ? tr("On-device demo") : user.organization?.name || 'AquaOps workspace'} />
        <AccountRow label={tr("Workspace ID")} value={demo ? 'demo' : user.organization?.slug || '—'} />
        <AccountRow label={tr("Synchronization")} value={demo ? tr('Local only') : tr(connected ? 'Connected' : 'Continue offline')} />
        <AccountRow label={tr("Server")} value={demo ? 'Not connected' : API_URL} />
      </View>
      <LanguageSwitch onLanguage={onLanguage} />
      <PrimaryButton title={demo ? tr('Exit demo') : tr("Sign out")} tone="ghost" onPress={onSignOut} />
    </ScrollView>
  );
}
function AccountRow({ label, value }) {
  return <View style={styles.accountRow}><Text style={styles.accountLabel}>{tr(label)}</Text><Text numberOfLines={2} style={styles.accountValue}>{value}</Text></View>;
}

function ReportModal({ visible, demo, configuredCategories, outages = [], onClose, onSubmit, onLogOutageEnquiry }) {
  const [category, setCategory] = useState('Leak');
  const [categoryOpen, setCategoryOpen] = useState(false);
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState('');
  const [location, setLocation] = useState(null);
  const [attachment, setAttachment] = useState(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);
  const [addressMatch, setAddressMatch] = useState(null);
  const categoryOptions = configuredCategories?.length ? configuredCategories : categories.map((nameEn) => ({ nameEn, nameRu: tr(nameEn) }));
  const selectedCategory = categoryOptions.find((option) => option.nameEn === category) || categoryOptions[0];
  const categoryLabel = (option) => getMobileLanguage() === 'ru' ? option.nameRu : option.nameEn;

  function close() {
    setCategoryOpen(false);
    onClose();
  }

  const cleanAddress = address.trim();
  const activeOutageMatch = demo
    ? outages.find((item) => ['active', 'scheduled'].includes(item.status) && cleanAddress &&
        String(item.address || '').trim().toLowerCase() === cleanAddress.toLowerCase())
    : addressMatch?.address === cleanAddress ? addressMatch.outage : null;

  useEffect(() => {
    if (!visible || demo || cleanAddress.length < 3) return undefined;
    let active = true;
    const lookup = setTimeout(() => {
      findOutageForAddress(cleanAddress).then((outage) => {
        if (active) setAddressMatch({ address: cleanAddress, outage });
      }).catch(() => {
        if (active) setAddressMatch(null);
      });
    }, 300);
    return () => { active = false; clearTimeout(lookup); };
  }, [cleanAddress, demo, visible]);

  async function captureLocation() {
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') throw new Error('Location permission was not granted.');
      const result = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setLocation({ lat: result.coords.latitude, lng: result.coords.longitude });
    } catch (error) { Alert.alert(tr("Location unavailable"), error.message); } finally { setLocating(false); }
  }

  async function selectPhoto() {
    const result = await ImagePicker.launchImageLibraryAsync({ mediaTypes: ['images'], allowsEditing: false, quality: 0.85 });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset.fileSize && asset.fileSize > 8 * 1024 * 1024) {
      Alert.alert(tr("Photo is too large"), tr("Choose an image smaller than 8 MB."));
      return;
    }
    setAttachment(asset);
  }

  async function submit() {
    if (address.trim().length < 3 || description.trim().length < 5) return Alert.alert(tr("More detail needed"), tr("Add an address and a short description."));
    setBusy(true);
    try {
      await onSubmit({ category: selectedCategory.nameEn, description, address, location, attachment });
      setDescription(''); setAddress(''); setLocation(null); setAttachment(null); close();
    } catch (error) { Alert.alert(tr("Could not send report"), error.message); } finally { setBusy(false); }
  }

  return (
    <ScreenModal visible={visible} animationType="slide" onRequestClose={close}>
      <SafeAreaView style={styles.reportScreen}>
        <KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.reportHeader}>
            <Pressable accessibilityRole="button" onPress={close}><Text style={styles.cancelText}>{tr("Cancel")}</Text></Pressable>
            <Text style={styles.reportHeaderTitle}>{tr("New service report")}</Text>
            <View style={{ width: 50 }} />
          </View>
          <ScrollView contentContainerStyle={styles.reportForm} keyboardShouldPersistTaps="handled">
            <View style={styles.field}>
              <Text style={styles.fieldLabel}>{tr("Issue category")}</Text>
              <Pressable
                accessibilityRole="button"
                accessibilityLabel={`${tr("Issue category")}, ${categoryLabel(selectedCategory)}`}
                accessibilityState={{ expanded: categoryOpen }}
                onPress={() => setCategoryOpen((current) => !current)}
                style={[styles.input, styles.categoryControl]}
              >
                <Text style={styles.categoryValue}>{categoryLabel(selectedCategory)}</Text>
                <Text style={styles.sectionAction}>{categoryOpen ? '▴' : '▾'}</Text>
              </Pressable>
              {categoryOpen && categoryOptions.map((item) => (
                <Pressable
                  key={item.id || item.nameEn}
                  accessibilityRole="button"
                  accessibilityState={{ selected: selectedCategory.nameEn === item.nameEn }}
                  onPress={() => { setCategory(item.nameEn); setCategoryOpen(false); }}
                  style={styles.categoryOption}
                >
                  <Text style={styles.categoryValue}>{categoryLabel(item)}</Text>
                  {selectedCategory.nameEn === item.nameEn && <Text style={styles.sectionAction}>✓</Text>}
                </Pressable>
              ))}
            </View>
            <Field label={tr("Service address or landmark")} value={address} onChangeText={setAddress} placeholder={tr("Street address, building, or landmark")} />
            {activeOutageMatch && (
              <View style={styles.conflictBox}>
                <Text style={styles.conflictTitle}>{tr("Active outage in your service area:")} {activeOutageMatch.title}</Text>
                <Text style={styles.conflictBody}>
                  {activeOutageMatch.reason || activeOutageMatch.address}
                  {activeOutageMatch.waterTankerSchedule ? `\nWater tanker: ${activeOutageMatch.waterTankerSchedule}` : ''}
                </Text>
                <PrimaryButton
                  title={tr("Log enquiry on this outage (avoid duplicate)")}
                  tone="ghost"
                  disabled={busy}
                  onPress={async () => {
                    setBusy(true);
                    try {
                      await onLogOutageEnquiry?.(activeOutageMatch.id, address.trim() || activeOutageMatch.address, description.trim());
                      setDescription(''); setAddress(''); close();
                    } catch (e) {
                      Alert.alert(tr("Could not log enquiry"), e.message);
                    } finally { setBusy(false); }
                  }}
                />
              </View>
            )}
            <Field label={tr("Description")} value={description} onChangeText={setDescription} placeholder={tr("Describe what you see, hear, or notice")} multiline numberOfLines={5} textAlignVertical="top" />
            <View style={styles.homeLinks}>
              <Pressable accessibilityRole="button" style={styles.homeLink} onPress={captureLocation} disabled={locating}>
                <View style={styles.attachmentLabel}>
                  <Text style={styles.linkAction}>{tr(location ? 'GPS coordinates attached' : 'Attach current GPS location')}</Text>
                  {location && <Text style={styles.fieldHint}>{location.lat.toFixed(5)}, {location.lng.toFixed(5)}</Text>}
                </View>
                {locating ? <ActivityIndicator color={colors.accent} /> : <Text style={styles.sectionAction}>{location ? '✓' : '+'}</Text>}
              </Pressable>
              <Pressable accessibilityRole="button" style={styles.homeLink} onPress={selectPhoto}>
                <View style={styles.attachmentLabel}>
                  <Text style={styles.linkAction}>{tr(attachment ? 'Photo attached' : 'Attach photo evidence')}</Text>
                  <Text numberOfLines={1} style={styles.fieldHint}>{attachment ? (attachment.fileName || tr("Selected image")) : tr("JPEG, PNG, or WebP up to 8 MB")}</Text>
                </View>
                <Text style={styles.sectionAction}>{attachment ? '✓' : '+'}</Text>
              </Pressable>
            </View>
            <Text style={styles.privacyText}>{tr("Your report and photos are visible only to authorized utility staff and the assigned field crew.")}</Text>
            <PrimaryButton title={tr("Submit report")} onPress={submit} disabled={busy} />
          </ScrollView>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ScreenModal>
  );
}

function MessageModal({ item, user, demo, timeZone, onClose, onQueued }) {
  const [messages, setMessages] = useState([]);
  const [attachments, setAttachments] = useState([]);
  const [body, setBody] = useState('');
  const [visibility, setVisibility] = useState('shared');
  const [busy, setBusy] = useState(false);

  const load = useCallback(async () => {
    if (!item) return;
    if (demo) {
      setMessages([{
        id: 'demo-welcome',
        author: { id: 'demo-dispatch', displayName: 'Dispatch', role: 'dispatcher' },
        body: 'This conversation stays attached to the report. Dispatch and the assigned crew can respond here.',
        visibility: 'shared', createdAt: new Date(Date.now() - 8 * 60_000).toISOString()
      }]);
      setAttachments([]);
      return;
    }
    await markMessagesRead(item.id);
    const [nextMessages, nextAttachments] = await Promise.all([getMessages(item.id), getWorkOrderAttachments(item.id)]);
    setMessages(nextMessages);
    setAttachments(nextAttachments);
  }, [demo, item]);

  useEffect(() => { load().catch((error) => Alert.alert(tr("Messages unavailable"), error.message)); }, [load]);

  async function submit() {
    const text = body.trim();
    if (!text) return;
    setBusy(true);
    try {
      if (demo) {
        setMessages((current) => [...current, {
          id: `demo-message-${Date.now()}`,
          author: { id: user.id, displayName: user.displayName, role: user.role },
          body: text, visibility, createdAt: new Date().toISOString()
        }]);
      } else {
        await sendMessage(item.id, text, visibility);
        await load();
      }
      setBody('');
    } catch (error) {
      if (user.role !== 'resident' && isNetworkFailure(error)) {
        try {
          const summary = await queueOfflineCrewUpdate({
            kind: 'message',
            workOrderId: item.id,
            workOrderReference: item.reference,
            body: text,
            visibility
          });
          onQueued?.(summary);
          setBody('');
          Alert.alert(tr("Queued offline"), tr("Message will send automatically when online."));
        } catch (queueErr) {
          Alert.alert(tr("Queue limit reached"), queueErr.message);
        }
      } else {
        Alert.alert(tr("Message not sent"), error.message);
      }
    } finally { setBusy(false); }
  }

  return (
    <ScreenModal visible={Boolean(item)} animationType="slide" onRequestClose={onClose}>
      <SafeAreaView style={styles.messageScreen}>
        <View style={styles.reportHeader}>
          <Pressable onPress={onClose}><Text style={styles.cancelText}>{tr("Close")}</Text></Pressable>
          <View style={styles.messageHeaderCopy}>
            <Text numberOfLines={1} style={styles.reportHeaderTitle}>{item?.address || tr('Messages')}</Text>
            <Text numberOfLines={1} style={styles.messageHeaderAddress}>{item?.reference}</Text>
          </View>
          <View style={{ width: 50 }} />
        </View>
        <ScrollView contentContainerStyle={styles.messageList}>
          {attachments.length > 0 && (
            <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.mobileAttachments}>
              {attachments.map((attachment) => attachment.mimeType.startsWith('image/')
                ? <View key={attachment.id} style={styles.mobileAttachment}><Image source={attachmentImageSource(attachment.id)} style={styles.mobileAttachmentImage} /><Text numberOfLines={1} style={styles.mobileAttachmentName}>{attachment.name}</Text></View>
                : <View key={attachment.id} style={styles.mobileAttachmentFile}><Text style={styles.mobileAttachmentFileType}>PDF</Text><Text numberOfLines={2} style={styles.mobileAttachmentName}>{attachment.name}</Text></View>)}
            </ScrollView>
          )}
          {messages.length ? messages.map((message) => {
            const own = message.author.id === user.id;
            return (
              <View key={message.id} style={[styles.mobileMessage, own && styles.mobileMessageOwn, message.visibility === 'internal' && styles.mobileMessageInternal]}>
                <View style={styles.mobileMessageMeta}>
                  <Text style={styles.mobileMessageAuthor}>{message.author.displayName}</Text>
                  <Text style={styles.mobileMessageTime}>{message.visibility === 'internal' ? 'Internal · ' : ''}{new Date(message.createdAt).toLocaleTimeString(getMobileLanguage(), { timeZone, hour: '2-digit', minute: '2-digit' })}</Text>
                </View>
                <Text style={styles.mobileMessageBody}>{message.body}</Text>
              </View>
            );
          }) : <EmptyState title={tr("No messages yet")} text={tr("Send an update to dispatch.")} />}
        </ScrollView>
        <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
          <View style={styles.mobileComposer}>
            {user.role !== 'resident' && (
              <View style={styles.visibilityRow}>
                <Pressable onPress={() => setVisibility('shared')} style={[styles.visibilityChoice, visibility === 'shared' && styles.visibilityChoiceActive]}><Text style={styles.visibilityText}>{tr("Customer update")}</Text></Pressable>
                <Pressable onPress={() => setVisibility('internal')} style={[styles.visibilityChoice, visibility === 'internal' && styles.visibilityChoiceActive]}><Text style={styles.visibilityText}>{tr("Internal crew/staff")}</Text></Pressable>
              </View>
            )}
            <TextInput value={body} onChangeText={setBody} multiline maxLength={2000} placeholder={tr("Write a message")} placeholderTextColor={colors.muted} style={styles.messageInput} />
            <PrimaryButton title={tr("Send message")} onPress={submit} busy={busy} disabled={!body.trim()} />
          </View>
        </KeyboardAvoidingView>
      </SafeAreaView>
    </ScreenModal>
  );
}

function SupportScreen({ user, demo, timeZone }) {
  const [thread, setThread] = useState(null);
  const [messages, setMessages] = useState([]);
  const [body, setBody] = useState('');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const load = useCallback(async () => {
    if (demo) {
      const demoThread = { id: 'demo-support', status: 'open' };
      setThread(demoThread);
      setMessages((current) => current.length ? current : [{
        id: 'demo-support-welcome', threadId: demoThread.id,
        author: { id: 'demo-dispatch', displayName: 'Dispatch', role: 'dispatcher' },
        body: 'General service channel for questions not tied to a specific report.',
        createdAt: new Date(Date.now() - 5 * 60_000).toISOString(), read: true
      }]);
      setLoading(false);
      return;
    }
    let [activeThread] = await getSupportThreads();
    if (!activeThread) activeThread = await createSupportThread();
    await markSupportMessagesRead(activeThread.id);
    const nextMessages = await getSupportMessages(activeThread.id);
    setThread(activeThread);
    setMessages(nextMessages);
    setLoading(false);
  }, [demo]);

  useEffect(() => {
    load().catch((error) => { setLoading(false); Alert.alert(tr("Support unavailable"), error.message); });
    if (demo) return undefined;
    const timer = setInterval(() => load().catch(() => {}), 10_000);
    return () => clearInterval(timer);
  }, [demo, load]);

  async function submit() {
    const text = body.trim();
    if (!text || !thread) return;
    setBusy(true);
    try {
      if (demo) {
        setMessages((current) => [...current, {
          id: `demo-support-${Date.now()}`, threadId: thread.id,
          author: { id: user.id, displayName: user.displayName, role: user.role },
          body: text, createdAt: new Date().toISOString(), read: true
        }]);
      } else {
        await sendSupportMessage(thread.id, text);
        await load();
      }
      setBody('');
    } catch (error) {
      Alert.alert(tr("Message not sent"), error.message);
    } finally { setBusy(false); }
  }

  return (
    <View style={styles.supportScreen}>
      <View style={styles.supportHeader}>
        <View>
          <Text style={styles.pageTitle}>{tr("Dispatch support")}</Text>
          <Text style={styles.pageCopy}>{tr("General water service questions")}</Text>
        </View>
        <View style={styles.supportState}>
          <View style={styles.liveDot} />
          <Text style={styles.supportStateText}>{tr(thread?.status === 'closed' ? 'Closed' : 'Open')}</Text>
        </View>
      </View>
      <ScrollView style={styles.supportMessageScroll} contentContainerStyle={styles.messageList}>
        {loading ? <ActivityIndicator color={colors.accent} /> : messages.length ? messages.map((message) => {
          const own = message.author.id === user.id;
          return (
            <View key={message.id} style={[styles.mobileMessage, own && styles.mobileMessageOwn]}>
              <View style={styles.mobileMessageMeta}>
                <Text style={styles.mobileMessageAuthor}>{message.author.displayName}</Text>
                <Text style={styles.mobileMessageTime}>{new Date(message.createdAt).toLocaleTimeString(getMobileLanguage(), { timeZone, hour: '2-digit', minute: '2-digit' })}</Text>
              </View>
              <Text style={styles.mobileMessageBody}>{message.body}</Text>
            </View>
          );
        }) : <EmptyState title={tr("Start a conversation")} text={tr("Ask dispatch about service, meters, or outages.")} />}
      </ScrollView>
      <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}>
        <View style={styles.mobileComposer}>
          <TextInput value={body} onChangeText={setBody} multiline maxLength={2000} placeholder={tr("Write to dispatch")} placeholderTextColor={colors.muted} style={styles.messageInput} />
          <PrimaryButton title={tr("Send message")} onPress={submit} busy={busy} disabled={loading || !body.trim()} />
        </View>
      </KeyboardAvoidingView>
    </View>
  );
}

function NotificationsScreen({ notifications, timeZone, onOpen, onReadAll }) {
  const unread = notifications.filter((item) => !item.read).length;
  return (
    <ScrollView contentContainerStyle={styles.screenContent}>
      <View style={styles.notificationsHeader}>
        <View>
          <Text style={styles.pageTitle}>{tr("Notifications")}</Text>
          <Text style={styles.pageCopy}>{unread ? `${tr('Unread')}: ${unread}` : tr('All caught up.')}</Text>
        </View>
        {unread > 0 && <Pressable accessibilityRole="button" onPress={onReadAll} style={styles.markRead}><Text style={styles.linkAction}>{tr("Mark all read")}</Text></Pressable>}
      </View>
      {notifications.length ? notifications.map((item) => (
        <Pressable key={item.id} accessibilityRole="button" accessibilityHint={item.read ? undefined : tr("Unread")} onPress={() => onOpen(item)} style={[styles.notificationItem, !item.read && styles.notificationItemUnread]}>
          <View style={[styles.notificationMarker, !item.read && styles.notificationMarkerUnread]} />
          <View style={styles.notificationCopy}>
            <View style={styles.notificationTop}>
              <Text style={styles.notificationTitle}>{item.title}</Text>
              <Text style={styles.notificationTime}>{new Date(item.createdAt).toLocaleString(getMobileLanguage(), { timeZone, month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</Text>
            </View>
            <Text style={styles.notificationBody}>{item.body}</Text>
          </View>
        </Pressable>
      )) : <EmptyState title={tr("No notifications")} text={tr("Updates and outage alerts will appear here.")} />}
    </ScrollView>
  );
}

const navigationIcons = {
  home: require('./assets/navigation/home.png'),
  requests: require('./assets/navigation/reports.png'),
  jobs: require('./assets/navigation/jobs.png'),
  outages: require('./assets/navigation/outages.png'),
  support: require('./assets/navigation/chat.png'),
  alerts: require('./assets/navigation/alerts.png'),
  account: require('./assets/navigation/profile.png')
};

function BottomNav({ role, active, onChange, unread = 0 }) {
  const tabs = role === 'resident'
    ? [['home', 'Home'], ['requests', 'Reports'], ['outages', 'Outages'], ['support', 'Chat'], ['alerts', 'Alerts'], ['account', 'Profile']]
    : [['jobs', 'Jobs'], ['outages', 'Outages'], ['alerts', 'Alerts'], ['account', 'Profile']];
  return (
    <View style={styles.bottomNav}>
      {tabs.map(([key, label]) => (
        <Pressable
          key={key}
          onPress={() => onChange(key)}
          style={styles.navTab}
          accessibilityRole="tab"
          accessibilityLabel={tr(label)}
          accessibilityState={{ selected: active === key }}
        >
          <View style={[styles.navPill, active === key && styles.navPillActive]}>
            <Image accessible={false} source={navigationIcons[key]}
              style={[styles.navIcon, active === key && styles.navIconActive]} />
            {key === 'alerts' && unread > 0 && (
              <View style={styles.navBadge}><Text style={styles.navBadgeText}>{Math.min(unread, 99)}</Text></View>
            )}
          </View>
          <Text numberOfLines={1} adjustsFontSizeToFit minimumFontScale={0.75}
            style={[styles.navText, active === key && styles.navTextActive]}>{tr(label)}</Text>
        </Pressable>
      ))}
    </View>
  );
}

function MainApp({ user, demo, onExit, onReauthenticated, onLanguage, onOrganizationLanguage }) {
  const [tab, setTab] = useState(user.role === 'resident' ? 'home' : 'jobs');
  const [orders, setOrders] = useState(demo ? (user.role === 'resident' ? demoResidentOrders : demoCrewOrders) : []);
  const [outages, setOutages] = useState(demo ? demoOutages : []);
  const [refreshing, setRefreshing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [queueModalOpen, setQueueModalOpen] = useState(false);
  const [reauthOpen, setReauthOpen] = useState(Boolean(user.sessionExpired));
  const [sessionExpired, setSessionExpired] = useState(Boolean(user.sessionExpired));
  const [selectedJobId, setSelectedJobId] = useState(null);
  const [messageItem, setMessageItem] = useState(null);
  const [locationSharing, setLocationSharing] = useState(false);
  const [syncSummary, setSyncSummary] = useState(null);
  const selectedJob = orders.find((o) => o.id === selectedJobId) || null;
  const [notifications, setNotifications] = useState(demo ? [{
    id: 'demo-alert', kind: 'report', title: 'Crew assigned', body: 'A field crew has been assigned to your latest report.',
    entityType: 'work_order', entityId: (user.role === 'resident' ? demoResidentOrders : demoCrewOrders)[0]?.id || '',
    read: false, createdAt: new Date(Date.now() - 18 * 60_000).toISOString()
  }] : []);
  const [serviceArea, setServiceArea] = useState(user.organization?.name || CITY_NAME);
  const [timeZone, setTimeZone] = useState('UTC');
  const [reportCategories, setReportCategories] = useState([]);
  const [connected, setConnected] = useState(!user.offlineBoot);
  const isResident = user.role === 'resident';

  const refreshQueueSummary = useCallback(async () => {
    if (demo) return null;
    const summary = isResident ? await getOfflineReportSummary() : await getOfflineCrewSummary();
    setSyncSummary(summary);
    if (summary.authSuspended) setSessionExpired(true);
    return summary;
  }, [demo, isResident]);

  useEffect(() => {
    if (isResident || demo) return;
    Location.hasStartedLocationUpdatesAsync(FIELD_LOCATION_TASK)
      .then(setLocationSharing)
      .catch(() => setLocationSharing(false));
  }, [demo, isResident]);

  const load = useCallback(async ({ forceFlush = false } = {}) => {
    if (demo) return;
    if (sessionExpired) {
      await refreshQueueSummary();
      return;
    }
    const outbox = isResident
      ? await flushOfflineReports({ force: forceFlush })
      : await flushOfflineCrewUpdates({ force: forceFlush });
    setSyncSummary(outbox);
    if (outbox.suspended || outbox.authSuspended) {
      setSessionExpired(true);
      return;
    }
    const [nextOrders, nextOutages, nextNotifications, workspaceSettings, nextCategories] = await Promise.all([
      getWorkOrders(), getOutages(), getNotifications(), getWorkspaceSettings(),
      isResident ? getReportCategories() : Promise.resolve([])
    ]);
    const queuedOrders = isResident
      ? (outbox.items || []).filter((i) => !i.createdOrderId).map((item) => ({
          ...item.payload, id: item.id, status: 'pending_sync', createdAt: item.queuedAt,
          updatedAt: item.queuedAt, attachmentCount: item.attachment ? 1 : 0
        }))
      : [];
    setOrders([...queuedOrders, ...nextOrders]);
    setOutages(nextOutages);
    setNotifications(nextNotifications);
    setReportCategories(nextCategories);
    setConnected(true);
    if (workspaceSettings?.defaultLanguage) onOrganizationLanguage(workspaceSettings.defaultLanguage);
    void writeOperationsCache({ orders: nextOrders.slice(0, 30), outages: nextOutages.slice(0, 12), workspaceSettings, reportCategories: nextCategories });
    if (workspaceSettings?.name) setServiceArea(workspaceSettings.name);
    setTimeZone(workspaceSettings?.timezone || 'UTC');
  }, [demo, isResident, onOrganizationLanguage, refreshQueueSummary, sessionExpired]);

  useEffect(() => {
    load().catch((error) => {
      if (error?.status === 401) {
        // Suspend sync WITHOUT signing out or wiping queued work
        setSessionExpired(true);
        refreshQueueSummary().catch(() => {});
        return;
      }
      refreshQueueSummary().catch(() => {});
      if (!isNetworkFailure(error)) {
        Alert.alert(tr("Sync failed"), error.message);
      } else {
        setConnected(false);
        readOperationsCache().then((cached) => {
          if (!cached) return;
          setOrders(cached.orders || []);
          setOutages(cached.outages || []);
          setReportCategories(cached.reportCategories || []);
          setServiceArea(cached.workspaceSettings?.name || user.organization?.name || CITY_NAME);
          setTimeZone(cached.workspaceSettings?.timezone || 'UTC');
          if (cached.workspaceSettings?.defaultLanguage) onOrganizationLanguage(cached.workspaceSettings.defaultLanguage);
        });
      }
    });
  }, [load, onOrganizationLanguage, refreshQueueSummary, user.organization?.name]);
  useEffect(() => {
    if (demo) return undefined;
    const timer = setInterval(() => load().catch((error) => {
      if (error?.status === 401) setSessionExpired(true);
      if (isNetworkFailure(error)) setConnected(false);
    }), 10_000);
    return () => clearInterval(timer);
  }, [demo, load]);
  useEffect(() => {
    if (demo) return undefined;
    let active = true;
    enablePushNotifications().then((pushToken) => {
      if (active && pushToken) return registerPushSubscription(pushToken, Platform.OS);
      return null;
    }).catch(() => {});
    const receivedSubscription = Notifications.addNotificationReceivedListener(() => { load().catch(() => {}); });
    const responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data || {};
      if (data.entityType === 'support_thread' && isResident) setTab('support');
      else if (data.entityType === 'work_order') setTab(isResident ? 'requests' : 'jobs');
      else if (data.entityType === 'outage') setTab('outages');
      else setTab('alerts');
      load().catch(() => {});
    });
    return () => { active = false; receivedSubscription.remove(); responseSubscription.remove(); };
  }, [demo, isResident, load]);

  async function refresh() {
    setRefreshing(true);
    try { await load({ forceFlush: true }); } catch (error) {
      if (error?.status === 401) setSessionExpired(true);
    } finally { setRefreshing(false); }
  }

  async function submitReport(details) {
    const { attachment, ...reportDetails } = details;
    const clientRequestId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2, 10)}`;
    const payload = { ...reportDetails, clientRequestId, reference: `WO-${new Date().toISOString().slice(0, 10).replaceAll('-', '')}-${Math.random().toString(36).slice(2, 6).toUpperCase()}`, priority: 'normal', status: 'new', source: 'mobile' };
    if (demo) {
      setOrders((current) => [{ ...payload, attachmentCount: attachment ? 1 : 0, id: `demo-${Date.now()}`, revision: 1, createdAt: new Date().toISOString() }, ...current]);
    } else {
      let created = null;
      try {
        created = await createWorkOrder(payload, clientRequestId);
        if (attachment) {
          const attKey = `att-${clientRequestId}`;
          await uploadWorkOrderAttachment(created.id, attachment, attKey);
        }
        await load();
      } catch (error) {
        if (!isNetworkFailure(error) && error?.status !== 401 && error?.status !== 429 && (!error?.status || error.status < 500)) {
          throw error;
        }
        const queued = await queueOfflineReport(payload, attachment);
        if (created?.id) {
          // Work order already succeeded; immediately flush or record attachment stage cleanly
          await flushOfflineReports({ force: true }).catch(() => {});
        }
        await refreshQueueSummary();
        if (!created?.id) {
          setOrders((current) => [{
            ...payload, id: queued.id, status: 'pending_sync', createdAt: queued.queuedAt,
            updatedAt: queued.queuedAt, attachmentCount: attachment ? 1 : 0
          }, ...current]);
        }
        Alert.alert(tr("Saved offline"), tr("This report is stored safely and will synchronize automatically when connection returns."));
      }
    }
  }

  function confirmSignOut() {
    if (!demo && ((syncSummary?.totalCount || 0) > 0 || syncSummary?.storageCorrupted)) {
      Alert.alert(
        tr("Unsynchronized work on device"),
        `You have ${syncSummary.totalCount || 0} unsynchronized item${syncSummary.totalCount === 1 ? '' : 's'}. You can keep them safely isolated for your next sign-in or permanently discard them.`,
        [
          { text: tr("Cancel"), style: 'cancel' },
          { text: 'Sign out & keep queued work', onPress: () => onExit({ unsyncedPolicy: 'preserve' }) },
          { text: 'Sign out & discard', style: 'destructive', onPress: () => onExit({ unsyncedPolicy: 'discard_confirmed' }) }
        ]
      );
      return;
    }
    onExit({ unsyncedPolicy: 'preserve' });
  }

  async function toggleLocationSharing() {
    if (locationSharing) {
      if (!demo) {
        if (await Location.hasStartedLocationUpdatesAsync(FIELD_LOCATION_TASK)) {
          await Location.stopLocationUpdatesAsync(FIELD_LOCATION_TASK);
        }
        await stopSharingOperationalLocation().catch(() => {});
      }
      setLocationSharing(false);
      return;
    }
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') throw new Error('Location permission was not granted.');
      if (!demo) {
        const backgroundPermission = await Location.requestBackgroundPermissionsAsync();
        if (backgroundPermission.status !== 'granted') throw new Error('Background location permission was not granted.');
        const result = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
        await shareOperationalLocation({ lat: result.coords.latitude, lng: result.coords.longitude }, result.coords.accuracy);
        await Location.startLocationUpdatesAsync(FIELD_LOCATION_TASK, {
          accuracy: Location.Accuracy.Balanced,
          timeInterval: 30_000,
          distanceInterval: 75,
          pausesUpdatesAutomatically: true,
          showsBackgroundLocationIndicator: true,
          foregroundService: {
            notificationTitle: 'AquaOps field shift',
            notificationBody: 'Working position is shared with authorized dispatchers.'
          }
        });
      }
      setLocationSharing(true);
      Alert.alert(tr("GPS shift tracking active"), demo ? 'Demo mode does not transmit coordinates.' : 'Authorized dispatchers can view your shift position until you stop sharing.');
    } catch (error) {
      Alert.alert(tr("Location unavailable"), error.message);
    }
  }

  async function openNotification(item) {
    if (!item.read) {
      if (!demo) await markNotificationRead(item.id).catch(() => {});
      setNotifications((current) => current.map((n) => n.id === item.id ? { ...n, read: true } : n));
    }
    if (item.entityType === 'work_order') {
      const order = orders.find((candidate) => candidate.id === item.entityId);
      if (order) setMessageItem(order);
    } else if (item.entityType === 'support_thread' && isResident) {
      setTab('support');
    } else if (item.entityType === 'outage') {
      setTab('outages');
    }
  }

  async function readAllNotifications() {
    if (!demo) await markAllNotificationsRead().catch((error) => Alert.alert(tr("Notifications unavailable"), error.message));
    setNotifications((current) => current.map((item) => ({ ...item, read: true })));
  }

  useEffect(() => {
    if (!demo) refreshQueueSummary().catch(() => {});
  }, [demo, refreshQueueSummary]);

  return (
    <SafeAreaView style={styles.safeArea}>
      <StatusBar style="dark" />
      <View style={styles.appHeader}>
        <Brand compact caption={demo ? tr("On-device demo") : serviceArea} />
      </View>
      <View style={{ flex: 1 }}>
        {isResident && tab === 'home' && (
          <ResidentHome
            orders={orders}
            outages={outages}
            timeZone={timeZone}
            syncSummary={syncSummary}
            sessionExpired={sessionExpired}
            onOpenQueue={() => setQueueModalOpen(true)}
            onReauth={() => setReauthOpen(true)}
            onReport={() => setReporting(true)}
            onMessage={setMessageItem}
            onOpenOutages={() => setTab('outages')}
            onOpenReports={() => setTab('requests')}
            refreshing={refreshing}
            onRefresh={refresh}
          />
        )}
        {isResident && tab === 'requests' && (
          <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}>
            <Text style={styles.pageTitle}>{tr("My reports")}</Text>
            <SyncStatusBanner summary={syncSummary} sessionExpired={sessionExpired} onOpenQueue={() => setQueueModalOpen(true)} onReauth={() => setReauthOpen(true)} />
            {orders.length ? orders.map((item) => <ResidentReportRow key={item.id} item={item} onMessage={setMessageItem} />) : <EmptyState title={tr("No reports yet")} text={tr("Tap Report on the Home tab to submit an issue.")} />}
          </ScrollView>
        )}
        {tab === 'outages' && (
          <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.accent} />}>
            <Text style={styles.pageTitle}>{tr("Service outages")}</Text>
            {outages.length ? outages.map((item) => <OutageCard key={item.id} item={item} timeZone={timeZone} />) : <EmptyState title={tr("No active outages")} text={tr("Normal water service across monitored areas.")} />}
          </ScrollView>
        )}
        {isResident && tab === 'support' && <SupportScreen user={user} demo={demo} timeZone={timeZone} />}
        {!isResident && tab === 'jobs' && (
          <CrewJobs
            orders={orders}
            syncSummary={syncSummary}
            sessionExpired={sessionExpired}
            onOpenQueue={() => setQueueModalOpen(true)}
            onReauth={() => setReauthOpen(true)}
            onOpenJob={(job) => setSelectedJobId(job.id)}
            onShareLocation={toggleLocationSharing}
            locationSharing={locationSharing}
            refreshing={refreshing}
            onRefresh={refresh}
          />
        )}
        {tab === 'alerts' && <NotificationsScreen notifications={notifications} timeZone={timeZone} onOpen={openNotification} onReadAll={readAllNotifications} />}
        {tab === 'account' && <Account user={user} demo={demo} onSignOut={confirmSignOut} onLanguage={onLanguage} connected={connected} />}
      </View>
      <BottomNav role={user.role} active={tab} onChange={setTab} unread={notifications.filter((item) => !item.read).length} />
      <ReportModal
        visible={reporting}
        demo={demo}
        configuredCategories={reportCategories}
        outages={outages}
        onClose={() => setReporting(false)}
        onSubmit={submitReport}
        onLogOutageEnquiry={async (outageId, addr, note) => {
          if (demo) {
            Alert.alert(tr("Enquiry logged"), tr("Your address has been registered against the active outage."));
            return;
          }
          await logOutageEnquiry(outageId, { source: 'mobile', address: addr, note: note || 'Resident confirmed no water during active outage' });
          Alert.alert(tr("Enquiry logged"), tr("Dispatch has logged your enquiry on the active outage and will update you on restoration."));
          await load();
        }}
      />
      <CrewJobModal
        item={selectedJob}
        demo={demo}
        onClose={() => setSelectedJobId(null)}
        onQueued={setSyncSummary}
        onUpdated={(updated) => {
          if (demo && updated) setOrders((cur) => cur.map((o) => o.id === updated.id ? updated : o));
          else return load();
        }}
        onMessage={(item) => {
          setSelectedJobId(null);
          setTimeout(() => setMessageItem(item), 250);
        }}
      />
      <SyncQueueModal
        visible={queueModalOpen}
        isResident={isResident}
        summary={syncSummary}
        sessionExpired={sessionExpired}
        onClose={() => setQueueModalOpen(false)}
        onReauth={() => { setQueueModalOpen(false); setReauthOpen(true); }}
        onSyncNow={() => load({ forceFlush: true })}
        onRefreshSummary={refreshQueueSummary}
      />
      <AuthModal
        visible={reauthOpen}
        onClose={() => setReauthOpen(false)}
        onAuthenticated={(authenticated) => {
          setSessionExpired(false);
          setReauthOpen(false);
          onReauthenticated?.(authenticated);
          load({ forceFlush: true }).catch(() => {});
        }}
      />
      <MessageModal timeZone={timeZone} item={messageItem} user={user} demo={demo} onClose={() => setMessageItem(null)} onQueued={setSyncSummary} />
    </SafeAreaView>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [demo, setDemo] = useState(false);
  const [authOpen, setAuthOpen] = useState(false);
  const [loading, setLoading] = useState(true);
  const [language, setLanguage] = useState('en');
  const [overrideLanguage, setOverrideLanguage] = useState('');
  setMobileLanguage(overrideLanguage || user?.preferredLanguage || language);
  const organizationLanguage = useCallback((next) => setLanguage(next === 'ru' ? 'ru' : 'en'), []);

  async function chooseLanguage(next) {
    setOverrideLanguage(next);
    if (!demo && user) await updatePreferredLanguage(next).catch(() => {});
  }

  useEffect(() => {
    restoreSession().then((restored) => { if (restored) setUser(restored); }).finally(() => setLoading(false));
  }, []);

  async function handleExit(options = { unsyncedPolicy: 'preserve' }) {
    if (!demo) {
      try {
        if (await Location.hasStartedLocationUpdatesAsync(FIELD_LOCATION_TASK)) {
          await Location.stopLocationUpdatesAsync(FIELD_LOCATION_TASK);
        }
      } catch { /* ignore when background location not active */ }
      await stopSharingOperationalLocation().catch(() => {});
      await signOut(options);
    }
    setUser(null); setDemo(false); setLanguage('en'); setOverrideLanguage('');
  }

  return (
    <SafeAreaProvider>
      {loading ? (
        <SafeAreaView style={styles.loading}><ActivityIndicator size="large" color={colors.accent} /></SafeAreaView>
      ) : user ? (
        user.mustChangePassword && !demo
          ? <RequiredPasswordChange user={user} onComplete={setUser} onSignOut={handleExit} />
          : <MainApp key={user.organization?.id + ':' + user.id} user={user} demo={demo} onExit={handleExit} onReauthenticated={setUser} onLanguage={chooseLanguage} onOrganizationLanguage={organizationLanguage} />
      ) : (
        <>
          <Welcome onLanguage={chooseLanguage} onConnect={() => setAuthOpen(true)} onDemo={(role) => {
            setDemo(true);
            setUser({ id: `demo-${role}`, role, displayName: role === 'crew' ? 'Central Repair Crew' : 'Demo Resident' });
          }} />
          <AuthModal visible={authOpen} onClose={() => setAuthOpen(false)} onAuthenticated={(authenticated) => { setDemo(false); setOverrideLanguage(''); setLanguage('en'); setUser(authenticated); }} />
        </>
      )}
    </SafeAreaProvider>
  );
}

const styles = StyleSheet.create({
  safeArea: { flex: 1, backgroundColor: colors.background },
  loading: { flex: 1, alignItems: 'center', justifyContent: 'center', backgroundColor: colors.background },
  brand: { flexDirection: 'row', alignItems: 'center', flexShrink: 1, minWidth: 0, gap: 10 },
  brandCopy: { flexShrink: 1, minWidth: 0 },
  logo: { width: 34, height: 34, borderRadius: 10, backgroundColor: colors.accent, alignItems: 'center', justifyContent: 'center' },
  logoCompact: { width: 30, height: 30, borderRadius: 7 },
  logoDrop: { width: 12, height: 12, borderTopLeftRadius: 6, borderTopRightRadius: 6, borderBottomRightRadius: 6, borderBottomLeftRadius: 2, backgroundColor: colors.white, transform: [{ translateY: -2 }] },
  logoDropSmall: { width: 16, height: 3, borderRadius: 2, backgroundColor: '#ffffffaa', marginTop: 2 },
  brandName: { fontSize: 16, fontWeight: '700', color: colors.text, letterSpacing: -0.3 },
  brandCaption: { fontSize: 11, color: colors.muted },
  welcome: { padding: 24, gap: 32 },
  languageRow: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 12 },
  welcomeServicePanel: { paddingTop: 20, gap: 16 },
  welcomeTitle: { fontSize: 27, fontWeight: '600', color: colors.text, letterSpacing: -0.5 },
  demoOptions: { gap: 2 },
  demoChoice: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', minHeight: 46, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  button: { minHeight: 48, borderRadius: radius.pill, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 17, paddingVertical: 6 },
  button_primary: { backgroundColor: colors.accent },
  button_ghost: { backgroundColor: colors.accentSoft },
  buttonText: { color: colors.white, fontSize: 14, fontWeight: '600', textAlign: 'center' },
  buttonTextGhost: { color: colors.accent },
  pressed: { opacity: 0.85 },
  disabled: { opacity: 0.5 },
  modalBackdrop: { flex: 1, justifyContent: 'flex-end', backgroundColor: '#111B2E65' },
  sheet: { backgroundColor: colors.panel, borderTopLeftRadius: radius.sheet, borderTopRightRadius: radius.sheet, padding: 20, gap: 12 },
  sheetHandle: { width: 38, height: 4, borderRadius: 2, backgroundColor: colors.border, alignSelf: 'center' },
  sheetHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  sheetTitle: { fontSize: 20, fontWeight: '600', color: colors.text },
  close: { fontSize: 28, color: colors.muted, paddingHorizontal: 6 },
  field: { gap: 5 },
  fieldLabelRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  fieldLabel: { fontSize: 12, fontWeight: '500', color: colors.text },
  fieldHint: { fontSize: 11, color: colors.muted },
  input: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.control, paddingHorizontal: 12, paddingVertical: 10, fontSize: 14, color: colors.text, minHeight: 44, backgroundColor: colors.panelSoft },
  inputFocused: { borderColor: colors.accent, backgroundColor: colors.panel },
  errorText: { color: colors.critical, fontSize: 13, fontWeight: '500' },
  sheetButton: { marginTop: 4 },
  switchText: { color: colors.accent, textAlign: 'center', fontSize: 13, fontWeight: '600', paddingVertical: 6 },
  serverText: { fontSize: 11, color: colors.muted, textAlign: 'center' },
  passwordChangeScreen: { padding: 20, gap: 16 },
  passwordSignOut: { marginTop: 4 },
  appHeader: { paddingHorizontal: 16, paddingVertical: 10, backgroundColor: colors.panel, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  liveDot: { width: 7, height: 7, borderRadius: 4, backgroundColor: colors.resolved },
  screenContent: { padding: 16, gap: 14 },
  serviceOverview: { backgroundColor: colors.panel, paddingHorizontal: 14, borderRadius: radius.surface },
  serviceNotice: { gap: 7, paddingVertical: 15 },
  serviceNoticeTitle: { fontSize: 20, fontWeight: '600', color: colors.text },
  residentReportAction: { paddingVertical: 4 },
  residentReports: { gap: 8 },
  assignmentLead: { backgroundColor: colors.panel, borderRadius: radius.surface, paddingHorizontal: 16, paddingVertical: 16 },
  assignmentAction: { marginTop: 7, minHeight: 42, maxWidth: '100%', alignSelf: 'flex-start', paddingVertical: 6, paddingHorizontal: 15, gap: 8, flexDirection: 'row', alignItems: 'center', borderRadius: radius.pill, backgroundColor: colors.accent },
  assignmentArrow: { fontSize: 20, lineHeight: 22, color: colors.white },
  assignmentTitle: { fontSize: 22, lineHeight: 28 },
  assignmentLink: { fontSize: 13, color: colors.accent, marginTop: 3 },
  reportRowTitle: { flexShrink: 1, fontSize: 16, fontWeight: '600', color: colors.text },
  assignmentRow: { minHeight: 56, gap: 5, paddingVertical: 12, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  crewQueue: { gap: 2 },
  highPriorityText: { color: colors.warning, fontSize: 12, fontWeight: '600' },
  jobBrief: { gap: 8, paddingBottom: 10 },
  jobAddress: { fontSize: 24, lineHeight: 30, fontWeight: '600', color: colors.text },
  jobSection: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border },
  jobSectionToggle: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 10, minHeight: 46 },
  jobSectionBody: { gap: 12, paddingBottom: 10 },
  fieldChecklist: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingBottom: 8 },
  jobEvidence: { borderTopWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingVertical: 12, gap: 7, alignItems: 'flex-start' },
  reportAction: { alignSelf: 'flex-start' },
  homeLink: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, minHeight: 44, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  homeCount: { color: colors.muted, fontSize: 13, fontVariant: ['tabular-nums'] },
  noticeCard: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: 12, gap: 6 },
  noticeTop: { gap: 6, flexWrap: 'wrap', flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  noticeType: { fontSize: 12, fontWeight: '600', color: colors.muted },
  noticeImpact: { fontSize: 11, color: colors.muted },
  noticeTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  noticeText: { fontSize: 13, color: colors.muted },
  noticeRestore: { fontSize: 12, color: colors.text, fontWeight: '500' },
  progressRow: { gap: 4, marginVertical: 4 },
  progressTrack: { height: 6, borderRadius: 3, backgroundColor: colors.border, overflow: 'hidden' },
  progressFill: { height: 6, backgroundColor: colors.resolved },
  progressLabel: { fontSize: 11, color: colors.muted },
  sectionTitleText: { fontSize: 14, fontWeight: '600', color: colors.text },
  orderCard: { borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: 12, gap: 6 },
  orderCardTop: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  reference: { fontSize: 11, fontWeight: '500', color: colors.muted },
  statusText: { fontSize: 12, fontWeight: '500' },
  orderCategory: { fontSize: 16, fontWeight: '600', color: colors.text },
  orderAddress: { fontSize: 13, color: colors.text },
  orderDescription: { fontSize: 13, color: colors.muted, lineHeight: 18 },
  recordFacts: { alignItems: 'baseline', flexDirection: 'row', flexWrap: 'wrap', gap: 10 },
  criticalText: { fontSize: 12, color: colors.critical, fontWeight: '600' },
  attachmentCount: { fontSize: 12, color: colors.muted },
  linkAction: { color: colors.accent, fontSize: 13, fontWeight: '500' },
  messageLink: { minHeight: 44, alignItems: 'flex-start', justifyContent: 'center' },
  messageLinkText: { color: colors.accent, fontSize: 13, fontWeight: '500' },
  shiftCard: { flexDirection: 'row', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 4 },
  shiftLive: { flexDirection: 'row', alignItems: 'center', gap: 6, minHeight: 44 },
  gpsState: { fontSize: 13, color: colors.muted },
  choiceMenu: { maxWidth: '100%' },
  choiceTrigger: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 9, paddingHorizontal: 10 },
  choiceValue: { flexShrink: 1, fontSize: 14, color: colors.accent },
  choiceArrow: { fontSize: 16, color: colors.accent },
  choiceOption: { minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: 8, paddingHorizontal: 10 },
  offlineBanner: { backgroundColor: colors.warningSoft, borderColor: colors.warning, borderWidth: 1, borderRadius: 8, padding: 11, gap: 4 },
  offlineBannerUrgent: { backgroundColor: colors.criticalSoft, borderColor: colors.critical },
  offlineBannerRow: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8 },
  offlineBannerTitle: { fontSize: 13, fontWeight: '600', color: colors.warning, flex: 1 },
  offlineBannerText: { fontSize: 12, fontWeight: '500', color: colors.text },
  failedBox: { backgroundColor: colors.criticalSoft, borderColor: colors.critical, borderWidth: 1, borderRadius: 8, padding: 12, gap: 8 },
  syncHeader: { flexDirection: 'row', justifyContent: 'space-between', paddingHorizontal: 18, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border },
  syncBody: { paddingHorizontal: 18, paddingVertical: 16, gap: 16 },
  syncRecord: { gap: 6 },
  syncRecordTitle: { fontSize: 25, fontWeight: '600', color: colors.text },
  syncLink: { minHeight: 44, justifyContent: 'center', alignSelf: 'flex-start' },
  syncDiscard: { fontSize: 13, fontWeight: '600', color: colors.critical },
  syncGroup: { gap: 8 },
  syncRow: { minHeight: 60, paddingVertical: 12, paddingHorizontal: 12, gap: 8, borderRadius: radius.control, backgroundColor: colors.panel },
  revisionComparison: { flexDirection: 'row', marginTop: 8, backgroundColor: colors.panel },
  revisionColumn: { flex: 1, padding: 12, gap: 3 },
  revisionServer: { borderLeftWidth: StyleSheet.hairlineWidth, borderLeftColor: colors.border },
  revisionValue: { fontSize: 16, fontWeight: '600', color: colors.text },
  syncFields: { gap: 10 },
  syncField: { gap: 5, paddingTop: 8, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  syncMultiline: { minHeight: 68 },
  syncServerValue: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, paddingHorizontal: 9, paddingVertical: 4, backgroundColor: colors.accentSoft },
  syncServerCopy: { gap: 3, flexGrow: 1, flexShrink: 1, flexBasis: 164 },
  syncFooter: { flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 12, paddingHorizontal: 18, paddingVertical: 8, backgroundColor: colors.panel, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  syncPrimary: { flexGrow: 1, flexShrink: 1, flexBasis: 180 },
  queueActionRow: { flexDirection: 'row', alignItems: 'center', gap: 8, flexWrap: 'wrap' },
  conflictBox: { backgroundColor: colors.warningSoft, borderColor: colors.warning, borderWidth: 1, borderRadius: 8, padding: 12, gap: 8 },
  conflictTitle: { fontSize: 14, fontWeight: '700', color: colors.warning },
  conflictBody: { fontSize: 12, color: colors.text, lineHeight: 17 },
  checkRow: { flexDirection: 'row', alignItems: 'center', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingVertical: 10, minHeight: 44 },
  checkBox: { width: 22, height: 22, borderRadius: 4, borderWidth: 1.5, borderColor: colors.muted, alignItems: 'center', justifyContent: 'center' },
  checkBoxDone: { backgroundColor: colors.resolved, borderColor: colors.resolved },
  checkMark: { color: colors.white, fontWeight: '700', fontSize: 13 },
  checkLabel: { flex: 1, fontSize: 13, color: colors.text },
  checkLabelDone: { textDecorationLine: 'line-through', color: colors.muted },
  empty: { paddingVertical: 20, gap: 5, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  emptyTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  emptyText: { fontSize: 13, color: colors.muted },
  accountHero: { gap: 5, paddingVertical: 4 },
  accountRole: { fontSize: 12, color: colors.muted, textTransform: 'capitalize' },
  accountPanel: { backgroundColor: colors.panel, borderRadius: radius.surface, borderWidth: 1, borderColor: colors.border, paddingHorizontal: 14 },
  accountRow: { flexDirection: 'row', justifyContent: 'space-between', paddingVertical: 12, borderBottomWidth: 1, borderBottomColor: colors.border, gap: 12 },
  accountLabel: { fontSize: 12, color: colors.muted },
  accountValue: { fontSize: 12, fontWeight: '500', color: colors.text, flexShrink: 1, textAlign: 'right' },
  reportScreen: { flex: 1, backgroundColor: colors.background },
  reportHeader: { flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', padding: 14, backgroundColor: colors.panel, borderBottomWidth: 1, borderBottomColor: colors.border },
  cancelText: { color: colors.muted, fontSize: 14, fontWeight: '500' },
  reportHeaderTitle: { fontSize: 15, fontWeight: '600', color: colors.text },
  reportForm: { padding: 16, gap: 14 },
  categoryControl: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, minHeight: 44 },
  categoryValue: { flexShrink: 1, fontSize: 14, color: colors.text },
  categoryOption: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', gap: 8, minHeight: 42, borderBottomWidth: StyleSheet.hairlineWidth, borderBottomColor: colors.border, paddingHorizontal: 12 },
  attachmentLabel: { flexShrink: 1, minWidth: 0, paddingVertical: 6 },
  jobWorkspace: { flex: 1 },
  jobFooter: { flexDirection: 'row', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end', padding: 12, backgroundColor: colors.panel, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border },
  jobPrimaryAction: { flexGrow: 1 },
  privacyText: { fontSize: 12, color: colors.muted, lineHeight: 17 },
  messageScreen: { flex: 1, backgroundColor: colors.background },
  messageHeaderCopy: { alignItems: 'center', flex: 1, paddingHorizontal: 8 },
  messageHeaderAddress: { fontSize: 11, color: colors.muted },
  messageList: { padding: 14, gap: 10 },
  mobileAttachments: { gap: 10, paddingBottom: 6 },
  mobileAttachment: { width: 110, gap: 4 },
  mobileAttachmentImage: { width: 110, height: 82, borderRadius: 6, backgroundColor: colors.border },
  mobileAttachmentFile: { width: 110, height: 82, borderRadius: 6, backgroundColor: colors.panel, borderWidth: 1, borderColor: colors.border, alignItems: 'center', justifyContent: 'center', padding: 6 },
  mobileAttachmentFileType: { fontSize: 12, fontWeight: '700', color: colors.accent },
  mobileAttachmentName: { fontSize: 11, color: colors.muted },
  mobileMessage: { backgroundColor: colors.panel, borderRadius: 14, borderWidth: 1, borderColor: colors.border, padding: 12, gap: 4, maxWidth: '88%' },
  mobileMessageOwn: { alignSelf: 'flex-end', backgroundColor: colors.accentSoft, borderColor: colors.accentBorder },
  mobileMessageInternal: { backgroundColor: colors.warningSoft, borderColor: '#EBD1A7' },
  mobileMessageMeta: { flexDirection: 'row', justifyContent: 'space-between', gap: 12 },
  mobileMessageAuthor: { fontSize: 11, fontWeight: '500', color: colors.text },
  mobileMessageTime: { fontSize: 10, color: colors.muted },
  mobileMessageBody: { fontSize: 13, color: colors.text, lineHeight: 18 },
  mobileComposer: { padding: 12, backgroundColor: colors.panel, borderTopWidth: 1, borderTopColor: colors.border, gap: 8 },
  visibilityRow: { flexDirection: 'row', gap: 8 },
  visibilityChoice: { flex: 1, paddingVertical: 7, borderRadius: radius.pill, borderWidth: 1, borderColor: colors.border, alignItems: 'center' },
  visibilityChoiceActive: { backgroundColor: colors.accentSoft, borderColor: colors.accent },
  visibilityText: { fontSize: 12, fontWeight: '600', color: colors.text },
  messageInput: { borderWidth: 1, borderColor: colors.border, borderRadius: radius.control, padding: 10, minHeight: 44, maxHeight: 100, color: colors.text, backgroundColor: colors.panelSoft },
  supportScreen: { flex: 1 },
  supportHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center', padding: 16, backgroundColor: colors.panel, borderBottomWidth: 1, borderBottomColor: colors.border },
  supportState: { flexDirection: 'row', alignItems: 'center', gap: 6 },
  supportStateText: { fontSize: 12, fontWeight: '500', color: colors.text },
  supportMessageScroll: { flex: 1 },
  pageTitle: { fontSize: 24, fontWeight: '600', color: colors.text, letterSpacing: -0.55 },
  pageCopy: { fontSize: 13, color: colors.muted, marginTop: 2 },
  notificationsHeader: { flexDirection: 'row', justifyContent: 'space-between', alignItems: 'center' },
  notificationItem: { flexDirection: 'row', gap: 10, borderBottomWidth: StyleSheet.hairlineWidth, borderColor: colors.border, paddingVertical: 12, paddingHorizontal: 8 },
  notificationItemUnread: { backgroundColor: colors.panel },
  notificationMarker: { width: 6, height: 6, borderRadius: 3, marginTop: 6 },
  notificationMarkerUnread: { backgroundColor: colors.accent },
  markRead: { minHeight: 44, justifyContent: 'center' },
  notificationCopy: { flex: 1, gap: 3 },
  notificationTop: { flexDirection: 'row', justifyContent: 'space-between', gap: 8 },
  notificationTitle: { fontSize: 13, fontWeight: '600', color: colors.text, flex: 1 },
  notificationTime: { fontSize: 11, color: colors.muted },
  notificationBody: { fontSize: 12, color: colors.muted },
  bottomNav: { flexDirection: 'row', backgroundColor: colors.panel, borderTopWidth: StyleSheet.hairlineWidth, borderTopColor: colors.border, paddingTop: 6, paddingBottom: 4, paddingHorizontal: 6 },
  navTab: { flex: 1, minWidth: 0, minHeight: 52, gap: 2, alignItems: 'center', justifyContent: 'center' },
  navPill: { width: 44, maxWidth: '100%', height: 30, alignItems: 'center', justifyContent: 'center', borderRadius: radius.pill },
  navPillActive: { backgroundColor: colors.accentSoft },
  navIcon: { width: 21, height: 21, tintColor: colors.muted },
  navIconActive: { tintColor: colors.accent },
  navText: { fontSize: 11, fontWeight: '500', color: colors.muted },
  navTextActive: { color: colors.accent, fontWeight: '600' },
  navBadge: { position: 'absolute', top: -2, right: 0, backgroundColor: colors.critical, borderRadius: 8, minWidth: 16, height: 16, alignItems: 'center', justifyContent: 'center', paddingHorizontal: 4 },
  navBadgeText: { color: colors.white, fontSize: 10, fontWeight: '700' }
});

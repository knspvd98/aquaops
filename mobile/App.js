import { StatusBar } from 'expo-status-bar';
import Constants from 'expo-constants';
import * as Device from 'expo-device';
import * as ImagePicker from 'expo-image-picker';
import * as Location from 'expo-location';
import * as Notifications from 'expo-notifications';
import * as TaskManager from 'expo-task-manager';
import { useCallback, useEffect, useMemo, useState } from 'react';
import {
  ActivityIndicator,
  Alert,
  Image,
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
  flushOfflineReports,
  getOutages,
  getWorkOrderAttachments,
  getWorkspaceSettings,
  getMessages,
  getNotifications,
  getSupportMessages,
  getSupportThreads,
  getWorkOrders,
  markMessagesRead,
  markAllNotificationsRead,
  markNotificationRead,
  markSupportMessagesRead,
  queueOfflineReport,
  registerResident,
  registerPushSubscription,
  restoreSession,
  sendMessage,
  sendSupportMessage,
  shareOperationalLocation,
  signIn,
  signOut,
  stopSharingOperationalLocation,
  updateWorkOrder,
  uploadWorkOrderAttachment
} from './src/api';
import { demoCrewOrders, demoResidentOrders } from './src/demo';

const CITY_NAME = process.env.EXPO_PUBLIC_CITY_NAME || 'Your service area';
const ORGANIZATION_SLUG = process.env.EXPO_PUBLIC_ORGANIZATION_SLUG || '';
const FIELD_LOCATION_TASK = 'aquaops-field-location';

TaskManager.defineTask(FIELD_LOCATION_TASK, async ({ data, error }) => {
  // The task restores its API session from secure storage, so shift updates can
  // continue after the application UI moves to the background.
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
  background: '#f3f5f6', panel: '#ffffff', panelSoft: '#f7f8f9', border: '#d9dfe2',
  text: '#24323a', muted: '#66757d', cyan: '#176b87', blue: '#375d83', amber: '#9a6414',
  red: '#b33a3a', green: '#327048', white: '#ffffff'
};

const categories = ['Leak', 'No water', 'Low pressure', 'Water quality', 'Meter issue', 'Street flooding', 'Other'];
const statusLabels = { pending_sync: 'Waiting for connection', new: 'Received', triaged: 'Reviewed', assigned: 'Crew assigned', en_route: 'Crew en route', on_site: 'Crew on site', resolved: 'Resolved', closed: 'Closed' };

function Brand({ compact = false }) {
  return (
    <View style={styles.brand}>
      <View style={[styles.logo, compact && styles.logoCompact]}><View style={styles.logoDrop} /><View style={styles.logoDropSmall} /></View>
      <View><Text style={styles.brandName}>AquaOps</Text><Text style={styles.brandCaption}>Service operations</Text></View>
    </View>
  );
}

function PrimaryButton({ title, onPress, disabled, tone = 'primary', style }) {
  return (
    <Pressable disabled={disabled} onPress={onPress} style={({ pressed }) => [styles.button, styles[`button_${tone}`], pressed && styles.pressed, disabled && styles.disabled, style]}>
      {disabled ? <ActivityIndicator color={colors.white} /> : <Text style={[styles.buttonText, tone === 'ghost' && styles.buttonTextGhost]}>{title}</Text>}
    </Pressable>
  );
}

function Welcome({ onDemo, onConnect }) {
  return (
    <SafeAreaView style={styles.safeArea}>
      <ScrollView contentContainerStyle={styles.welcome}>
        <Brand />
        <View style={styles.welcomeServicePanel}><Text style={styles.welcomeEyebrow}>Resident and field service workspace</Text><Text style={styles.welcomeTitle}>Water service support in one place.</Text><Text style={styles.welcomeCopy}>Report an issue, receive dispatch updates, or manage assigned field work without switching to a separate chat app.</Text><View style={styles.welcomeCapabilities}><Text style={styles.welcomeCapability}>Report and locate service issues</Text><Text style={styles.welcomeCapability}>Message dispatch on each report</Text><Text style={styles.welcomeCapability}>Track status and field response</Text></View></View>
        <PrimaryButton title="Sign in or create account" onPress={onConnect} />
        <View style={styles.demoRow}>
          <Pressable style={styles.demoChoice} onPress={() => onDemo('resident')}><Text style={styles.demoChoiceTitle}>Resident demo</Text><Text style={styles.demoChoiceText}>Report and track issues</Text></Pressable>
          <Pressable style={styles.demoChoice} onPress={() => onDemo('crew')}><Text style={styles.demoChoiceTitle}>Crew demo</Text><Text style={styles.demoChoiceText}>Manage field jobs</Text></Pressable>
        </View>
        <Text style={styles.demoNote}>Demo activity stays on this phone. Connect an account to synchronize with dispatch.</Text>
      </ScrollView>
    </SafeAreaView>
  );
}

function AuthModal({ visible, onClose, onAuthenticated }) {
  const [mode, setMode] = useState('login');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [form, setForm] = useState({ organizationSlug: ORGANIZATION_SLUG, displayName: '', phone: '', email: '', password: '' });
  const set = (key, value) => setForm((current) => ({ ...current, [key]: value }));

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
          <View style={styles.sheetHeader}><View><Text style={styles.eyebrow}>SHARED WORKSPACE</Text><Text style={styles.sheetTitle}>{mode === 'login' ? 'Welcome back' : 'Create resident account'}</Text></View><Pressable onPress={onClose}><Text style={styles.close}>×</Text></Pressable></View>
          {mode === 'register' && <><Field label="Workspace ID" value={form.organizationSlug} onChangeText={(value) => set('organizationSlug', value.toLowerCase())} autoCapitalize="none" hint="Provided by your utility" /><Field label="Name" value={form.displayName} onChangeText={(value) => set('displayName', value)} autoComplete="name" /><Field label="Phone" value={form.phone} onChangeText={(value) => set('phone', value)} keyboardType="phone-pad" /></>}
          <Field label="Email" value={form.email} onChangeText={(value) => set('email', value)} autoCapitalize="none" keyboardType="email-address" autoComplete="email" />
          <Field label="Password" value={form.password} onChangeText={(value) => set('password', value)} secureTextEntry autoComplete={mode === 'login' ? 'current-password' : 'new-password'} hint={mode === 'register' ? 'At least 12 characters' : undefined} />
          {!!error && <Text style={styles.errorText}>{error}</Text>}
          <PrimaryButton title={mode === 'login' ? 'Sign in' : 'Create account'} onPress={submit} disabled={busy} style={styles.sheetButton} />
          <Pressable onPress={() => { setMode(mode === 'login' ? 'register' : 'login'); setError(''); }}><Text style={styles.switchText}>{mode === 'login' ? 'New resident? Create an account' : 'Already registered? Sign in'}</Text></Pressable>
          <Text style={styles.serverText}>Server: {API_URL}</Text>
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
    } finally {
      setBusy(false);
    }
  }

  return <SafeAreaView style={styles.safeArea}><ScrollView contentContainerStyle={styles.passwordChangeScreen}><Brand /><View style={styles.welcomeServicePanel}><Text style={styles.welcomeEyebrow}>ACCOUNT SECURITY</Text><Text style={styles.sheetTitle}>Change temporary password</Text><Text style={styles.welcomeCopy}>Set a private password before accessing reports or operational messages.</Text><Field label="Temporary password" value={currentPassword} onChangeText={setCurrentPassword} secureTextEntry autoComplete="current-password" /><Field label="New password" value={newPassword} onChangeText={setNewPassword} secureTextEntry autoComplete="new-password" hint="At least 12 characters" /><Field label="Confirm new password" value={confirmPassword} onChangeText={setConfirmPassword} secureTextEntry autoComplete="new-password" />{!!error && <Text style={styles.errorText}>{error}</Text>}<PrimaryButton title="Change password" onPress={submit} disabled={busy} /><PrimaryButton title="Sign out" onPress={onSignOut} tone="ghost" style={styles.passwordSignOut} /></View></ScrollView></SafeAreaView>;
}

function Field({ label, hint, ...inputProps }) {
  return <View style={styles.field}><View style={styles.fieldLabelRow}><Text style={styles.fieldLabel}>{label}</Text>{hint && <Text style={styles.fieldHint}>{hint}</Text>}</View><TextInput placeholderTextColor="#60778a" style={styles.input} {...inputProps} /></View>;
}

function StatusChip({ status }) {
  const tone = ['resolved', 'closed'].includes(status) ? colors.green : ['on_site', 'en_route'].includes(status) ? colors.amber : colors.blue;
  return <View style={[styles.statusChip, { backgroundColor: `${tone}18` }]}><View style={[styles.statusDot, { backgroundColor: tone }]} /><Text style={[styles.statusText, { color: tone }]}>{statusLabels[status] || status}</Text></View>;
}

function OrderCard({ item, crew, onStatus, onMessage }) {
  const critical = item.priority === 'critical';
  return (
    <View style={[styles.orderCard, critical && styles.orderCardCritical]}>
      <View style={styles.orderCardTop}><Text style={styles.reference}>{item.reference}</Text><StatusChip status={item.status} /></View>
      <Text style={styles.orderCategory}>{item.category}</Text><Text style={styles.orderAddress}>{item.address}</Text><Text numberOfLines={2} style={styles.orderDescription}>{item.description}</Text>{item.attachmentCount > 0 && <Text style={styles.attachmentCount}>{item.attachmentCount} attachment{item.attachmentCount === 1 ? '' : 's'}</Text>}
      {crew && <View style={styles.jobMeta}><Text style={styles.jobMetaText}>{item.reporterName || 'Resident report'}</Text><Text style={styles.jobMetaText}>{item.reporterPhone || 'No phone'}</Text></View>}
      {crew && <View style={styles.jobActions}>
        {item.location && <Pressable onPress={() => Linking.openURL(`https://www.google.com/maps/dir/?api=1&destination=${item.location.lat},${item.location.lng}`)}><Text style={styles.linkAction}>Open route ↗</Text></Pressable>}
        {onMessage && <Pressable onPress={() => onMessage(item)}><Text style={styles.linkAction}>Messages</Text></Pressable>}
        {onStatus && <PrimaryButton title={item.status === 'assigned' ? 'Start route' : item.status === 'en_route' ? 'Arrive on site' : item.status === 'on_site' ? 'Resolve' : 'Update'} onPress={() => onStatus(item)} style={styles.smallAction} />}
      </View>}
      {!crew && onMessage && <Pressable style={styles.messageLink} onPress={() => onMessage(item)}><Text style={styles.messageLinkText}>Message dispatch</Text><Text style={styles.messageLinkArrow}>→</Text></Pressable>}
    </View>
  );
}

function ResidentHome({ user, orders, outages, onReport, onMessage, refreshing, onRefresh }) {
  const active = orders.filter((item) => !['resolved', 'closed'].includes(item.status));
  const activeOutage = outages.find((item) => item.status === 'active');
  return (
    <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.cyan} />}>
      <Text style={styles.greeting}>Hello, {user.displayName?.split(' ')[0] || 'neighbor'}.</Text>
      <Text style={styles.screenLead}>How can we help today?</Text>
      <Pressable style={styles.reportHero} onPress={onReport}>
        <View style={styles.reportIcon}><Text style={styles.reportIconText}>!</Text></View>
        <View style={styles.reportCopy}><Text style={styles.reportTitle}>Report a water issue</Text><Text style={styles.reportText}>Leaks, pressure, quality, meters, or flooding</Text></View><Text style={styles.reportArrow}>→</Text>
      </Pressable>
      <View style={styles.quickGrid}><View style={styles.quickCard}><Text style={styles.quickValue}>{active.length}</Text><Text style={styles.quickLabel}>Active reports</Text></View><View style={styles.quickCard}><Text style={styles.quickValue}>{activeOutage ? activeOutage.impactedCustomers : 0}</Text><Text style={styles.quickLabel}>Nearby impact</Text></View></View>
      {activeOutage && <View style={styles.noticeCard}><View style={styles.noticeTop}><Text style={styles.noticeEyebrow}>ACTIVE OUTAGE</Text><Text style={styles.noticeImpact}>{activeOutage.impactedCustomers} customers</Text></View><Text style={styles.noticeTitle}>{activeOutage.title}</Text><Text style={styles.noticeText}>{activeOutage.address}</Text><Text style={styles.noticeRestore}>{activeOutage.estimatedRestoreAt ? `Estimated restoration ${new Date(activeOutage.estimatedRestoreAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : 'Restoration estimate pending'}</Text></View>}
      <SectionTitle title="Recent reports" action={orders.length ? 'See all' : ''} />
      {orders.length ? orders.slice(0, 2).map((item) => <OrderCard key={item.id} item={item} onMessage={onMessage} />) : <EmptyState title="No reports yet" text="Your submitted service reports will appear here." />}
    </ScrollView>
  );
}

function CrewJobs({ orders, onStatus, onMessage, onShareLocation, locationSharing, refreshing, onRefresh }) {
  const critical = orders.filter((item) => item.priority === 'critical').length;
  return (
    <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} tintColor={colors.cyan} />}>
      <View style={styles.shiftCard}><View><Text style={styles.eyebrow}>Today’s shift</Text><Text style={styles.shiftTitle}>{orders.length} active assignments</Text></View><Pressable style={styles.shiftLive} onPress={onShareLocation}><View style={[styles.liveDot, !locationSharing && { backgroundColor: colors.muted }]} /><Text style={styles.shiftLiveText}>{locationSharing ? 'Location on' : 'Location off'}</Text></Pressable></View>
      {critical > 0 && <View style={styles.priorityBanner}><Text style={styles.priorityBannerTitle}>{critical} critical job{critical > 1 ? 's' : ''}</Text><Text style={styles.priorityBannerText}>Review safety risks before departure.</Text></View>}
      <SectionTitle title="Assigned work" action="Priority order" />
      {orders.length ? orders.map((item) => <OrderCard key={item.id} item={item} crew onStatus={onStatus} onMessage={onMessage} />) : <EmptyState title="No active jobs" text="Dispatch assignments will appear here automatically." />}
    </ScrollView>
  );
}

function SectionTitle({ title, action }) { return <View style={styles.sectionTitle}><Text style={styles.sectionTitleText}>{title}</Text><Text style={styles.sectionAction}>{action}</Text></View>; }
function EmptyState({ title, text }) { return <View style={styles.empty}><Text style={styles.emptySymbol}>≈</Text><Text style={styles.emptyTitle}>{title}</Text><Text style={styles.emptyText}>{text}</Text></View>; }

function Account({ user, demo, onSignOut }) {
  return <ScrollView contentContainerStyle={styles.screenContent}><View style={styles.accountHero}><View style={styles.accountAvatar}><Text style={styles.accountInitials}>{(user.displayName || 'Aqua User').split(' ').map((part) => part[0]).join('').slice(0, 2)}</Text></View><Text style={styles.accountName}>{user.displayName}</Text><Text style={styles.accountRole}>{user.role?.replace('_', ' ')}</Text></View><View style={styles.accountPanel}><AccountRow label="Organization" value={demo ? 'On-device demo' : user.organization?.name || 'AquaOps workspace'} /><AccountRow label="Workspace ID" value={demo ? 'demo' : user.organization?.slug || '—'} /><AccountRow label="Synchronization" value={demo ? 'Local only' : 'Connected'} /><AccountRow label="Server" value={demo ? 'Not connected' : API_URL} /><AccountRow label="Privacy" value="Location is shared only with authorized operations staff" /></View><PrimaryButton title={demo ? 'Exit demo' : 'Sign out'} tone="ghost" onPress={onSignOut} /></ScrollView>;
}
function AccountRow({ label, value }) { return <View style={styles.accountRow}><Text style={styles.accountLabel}>{label}</Text><Text numberOfLines={1} style={styles.accountValue}>{value}</Text></View>; }

function ReportModal({ visible, onClose, onSubmit }) {
  const [category, setCategory] = useState('Leak');
  const [description, setDescription] = useState('');
  const [address, setAddress] = useState('');
  const [location, setLocation] = useState(null);
  const [attachment, setAttachment] = useState(null);
  const [locating, setLocating] = useState(false);
  const [busy, setBusy] = useState(false);

  async function captureLocation() {
    setLocating(true);
    try {
      const permission = await Location.requestForegroundPermissionsAsync();
      if (permission.status !== 'granted') throw new Error('Location permission was not granted.');
      const result = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      setLocation({ lat: result.coords.latitude, lng: result.coords.longitude });
    } catch (error) { Alert.alert('Location unavailable', error.message); } finally { setLocating(false); }
  }

  async function selectPhoto() {
    const result = await ImagePicker.launchImageLibraryAsync({
      mediaTypes: ['images'], allowsEditing: false, quality: 0.85
    });
    if (result.canceled) return;
    const asset = result.assets[0];
    if (asset.fileSize && asset.fileSize > 8 * 1024 * 1024) {
      Alert.alert('Photo is too large', 'Choose an image smaller than 8 MB.');
      return;
    }
    setAttachment(asset);
  }

  async function submit() {
    if (address.trim().length < 3 || description.trim().length < 5) return Alert.alert('More detail needed', 'Add an address and a short description.');
    setBusy(true);
    try {
      await onSubmit({ category, description, address, location, attachment });
      setDescription(''); setAddress(''); setLocation(null); setAttachment(null); onClose();
    } catch (error) { Alert.alert('Could not send report', error.message); } finally { setBusy(false); }
  }

  return <Modal visible={visible} animationType="slide" onRequestClose={onClose}><SafeAreaView style={styles.reportScreen}><KeyboardAvoidingView style={{ flex: 1 }} behavior={Platform.OS === 'ios' ? 'padding' : undefined}><View style={styles.reportHeader}><Pressable onPress={onClose}><Text style={styles.cancelText}>Cancel</Text></Pressable><Text style={styles.reportHeaderTitle}>New report</Text><View style={{ width: 50 }} /></View><ScrollView contentContainerStyle={styles.reportForm}><Text style={styles.reportStep}>WHAT HAPPENED?</Text><ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.categoryRow}>{categories.map((item) => <Pressable key={item} onPress={() => setCategory(item)} style={[styles.categoryChip, category === item && styles.categoryChipActive]}><Text style={[styles.categoryText, category === item && styles.categoryTextActive]}>{item}</Text></Pressable>)}</ScrollView><Field label="Address or nearby landmark" value={address} onChangeText={setAddress} placeholder="Where is the issue?" /><Field label="What should the crew know?" value={description} onChangeText={setDescription} placeholder="Describe what you can see, hear, or smell" multiline numberOfLines={5} textAlignVertical="top" /><Pressable style={[styles.locationButton, location && styles.locationButtonActive]} onPress={captureLocation}><View><Text style={styles.locationTitle}>{location ? 'Location attached' : 'Attach current location'}</Text><Text style={styles.locationText}>{location ? `${location.lat.toFixed(5)}, ${location.lng.toFixed(5)}` : 'Helps the crew find the issue faster'}</Text></View>{locating ? <ActivityIndicator color={colors.cyan} /> : <Text style={styles.locationGlyph}>{location ? '✓' : '◎'}</Text>}</Pressable><Pressable style={[styles.locationButton, attachment && styles.locationButtonActive]} onPress={selectPhoto}><View><Text style={styles.locationTitle}>{attachment ? 'Photo selected' : 'Attach a photo'}</Text><Text numberOfLines={1} style={styles.locationText}>{attachment ? (attachment.fileName || 'Selected image') : 'JPEG, PNG, or WebP up to 8 MB'}</Text></View><Text style={styles.locationGlyph}>{attachment ? '✓' : '+'}</Text></Pressable><View style={styles.privacyNote}><Text style={styles.privacyText}>Your contact details and evidence files are visible only to authorized utility staff and the assigned crew.</Text></View><PrimaryButton title="Send report" onPress={submit} disabled={busy} /></ScrollView></KeyboardAvoidingView></SafeAreaView></Modal>;
}

function MessageModal({ item, user, demo, onClose }) {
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

  useEffect(() => { load().catch((error) => Alert.alert('Messages unavailable', error.message)); }, [load]);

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
      Alert.alert('Message not sent', error.message);
    } finally {
      setBusy(false);
    }
  }

  return <Modal visible={Boolean(item)} animationType="slide" onRequestClose={onClose}><SafeAreaView style={styles.messageScreen}>
    <View style={styles.reportHeader}><Pressable onPress={onClose}><Text style={styles.cancelText}>Close</Text></Pressable><View style={styles.messageHeaderCopy}><Text numberOfLines={1} style={styles.reportHeaderTitle}>{item?.reference || 'Messages'}</Text><Text numberOfLines={1} style={styles.messageHeaderAddress}>{item?.address}</Text></View><View style={{ width: 50 }} /></View>
    <ScrollView contentContainerStyle={styles.messageList}>{attachments.length > 0 && <ScrollView horizontal showsHorizontalScrollIndicator={false} contentContainerStyle={styles.mobileAttachments}>{attachments.map((attachment) => attachment.mimeType.startsWith('image/') ? <View key={attachment.id} style={styles.mobileAttachment}><Image source={attachmentImageSource(attachment.id)} style={styles.mobileAttachmentImage} /><Text numberOfLines={1} style={styles.mobileAttachmentName}>{attachment.name}</Text></View> : <View key={attachment.id} style={styles.mobileAttachmentFile}><Text style={styles.mobileAttachmentFileType}>PDF</Text><Text numberOfLines={2} style={styles.mobileAttachmentName}>{attachment.name}</Text></View>)}</ScrollView>}{messages.length ? messages.map((message) => {
      const own = message.author.id === user.id;
      return <View key={message.id} style={[styles.mobileMessage, own && styles.mobileMessageOwn, message.visibility === 'internal' && styles.mobileMessageInternal]}><View style={styles.mobileMessageMeta}><Text style={styles.mobileMessageAuthor}>{message.author.displayName}</Text><Text style={styles.mobileMessageTime}>{message.visibility === 'internal' ? 'Internal · ' : ''}{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text></View><Text style={styles.mobileMessageBody}>{message.body}</Text></View>;
    }) : <EmptyState title="No messages yet" text="Send an update to dispatch." />}</ScrollView>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}><View style={styles.mobileComposer}>{user.role !== 'resident' && <View style={styles.visibilityRow}><Pressable onPress={() => setVisibility('shared')} style={[styles.visibilityChoice, visibility === 'shared' && styles.visibilityChoiceActive]}><Text style={styles.visibilityText}>Customer update</Text></Pressable><Pressable onPress={() => setVisibility('internal')} style={[styles.visibilityChoice, visibility === 'internal' && styles.visibilityChoiceActive]}><Text style={styles.visibilityText}>Internal note</Text></Pressable></View>}<TextInput value={body} onChangeText={setBody} multiline maxLength={2000} placeholder="Write a message" placeholderTextColor={colors.muted} style={styles.messageInput} /><PrimaryButton title="Send message" onPress={submit} disabled={busy || !body.trim()} /></View></KeyboardAvoidingView>
  </SafeAreaView></Modal>;
}

function SupportScreen({ user, demo }) {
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
        body: 'This channel is for general service questions. Use a report conversation for updates about a specific issue.',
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
    load().catch((error) => { setLoading(false); Alert.alert('Support unavailable', error.message); });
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
      Alert.alert('Message not sent', error.message);
    } finally {
      setBusy(false);
    }
  }

  return <View style={styles.supportScreen}>
    <View style={styles.supportHeader}><View><Text style={styles.pageTitle}>Contact dispatch</Text><Text style={styles.pageCopy}>General questions that are not tied to a report.</Text></View><View style={styles.supportState}><View style={styles.liveDot} /><Text style={styles.supportStateText}>{thread?.status === 'closed' ? 'Closed' : 'Open'}</Text></View></View>
    <ScrollView style={styles.supportMessageScroll} contentContainerStyle={styles.messageList}>
      {loading ? <ActivityIndicator color={colors.cyan} /> : messages.length ? messages.map((message) => {
        const own = message.author.id === user.id;
        return <View key={message.id} style={[styles.mobileMessage, own && styles.mobileMessageOwn]}><View style={styles.mobileMessageMeta}><Text style={styles.mobileMessageAuthor}>{message.author.displayName}</Text><Text style={styles.mobileMessageTime}>{new Date(message.createdAt).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}</Text></View><Text style={styles.mobileMessageBody}>{message.body}</Text></View>;
      }) : <EmptyState title="Start a conversation" text="Ask dispatch about service, billing directions, or an outage notice." />}
    </ScrollView>
    <KeyboardAvoidingView behavior={Platform.OS === 'ios' ? 'padding' : undefined}><View style={styles.mobileComposer}><TextInput value={body} onChangeText={setBody} multiline maxLength={2000} placeholder="Write to dispatch" placeholderTextColor={colors.muted} style={styles.messageInput} /><PrimaryButton title="Send message" onPress={submit} disabled={busy || loading || !body.trim()} /></View></KeyboardAvoidingView>
  </View>;
}

function NotificationsScreen({ notifications, onOpen, onReadAll }) {
  const unread = notifications.filter((item) => !item.read).length;
  return <ScrollView contentContainerStyle={styles.screenContent}>
    <View style={styles.notificationsHeader}><View><Text style={styles.pageTitle}>Notifications</Text><Text style={styles.pageCopy}>{unread ? `${unread} unread operational update${unread === 1 ? '' : 's'}` : 'You are up to date.'}</Text></View>{unread > 0 && <Pressable onPress={onReadAll}><Text style={styles.sectionAction}>Mark all read</Text></Pressable>}</View>
    {notifications.length ? notifications.map((item) => <Pressable key={item.id} onPress={() => onOpen(item)} style={[styles.notificationItem, !item.read && styles.notificationItemUnread]}>
      <View style={[styles.notificationMarker, !item.read && styles.notificationMarkerUnread]} />
      <View style={styles.notificationCopy}><View style={styles.notificationTop}><Text style={styles.notificationTitle}>{item.title}</Text><Text style={styles.notificationTime}>{new Date(item.createdAt).toLocaleString([], { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' })}</Text></View><Text style={styles.notificationBody}>{item.body}</Text></View>
    </Pressable>) : <EmptyState title="No notifications" text="Report updates, messages, and outage alerts will appear here." />}
  </ScrollView>;
}

function BottomNav({ role, active, onChange, unread = 0 }) {
  const tabs = role === 'resident' ? [['home','Home'],['requests','Reports'],['support','Support'],['alerts','Alerts'],['account','Account']] : [['jobs','Jobs'],['alerts','Alerts'],['account','Account']];
  const glyph = (key) => key === 'home' ? '⌂' : key === 'requests' || key === 'jobs' ? '≡' : key === 'support' ? '□' : key === 'alerts' ? '!' : '○';
  return <View style={styles.bottomNav}>{tabs.map(([key,label]) => <Pressable key={key} onPress={() => onChange(key)} style={styles.navTab}><View style={[styles.navGlyph, active === key && styles.navGlyphActive]}><Text style={[styles.navGlyphText, active === key && styles.navGlyphTextActive]}>{glyph(key)}</Text>{key === 'alerts' && unread > 0 && <View style={styles.navBadge}><Text style={styles.navBadgeText}>{Math.min(unread, 99)}</Text></View>}</View><Text style={[styles.navText, active === key && styles.navTextActive]}>{label}</Text></Pressable>)}</View>;
}

function MainApp({ user, demo, onExit }) {
  const [tab, setTab] = useState(user.role === 'resident' ? 'home' : 'jobs');
  const [orders, setOrders] = useState(user.role === 'resident' ? demoResidentOrders : demoCrewOrders);
  const [outages, setOutages] = useState([]);
  const [refreshing, setRefreshing] = useState(false);
  const [reporting, setReporting] = useState(false);
  const [messageItem, setMessageItem] = useState(null);
  const [locationSharing, setLocationSharing] = useState(false);
  const [notifications, setNotifications] = useState(demo ? [{
    id: 'demo-alert', kind: 'report', title: 'Crew assigned', body: 'A field crew has been assigned to your latest report.',
    entityType: 'work_order', entityId: (user.role === 'resident' ? demoResidentOrders : demoCrewOrders)[0]?.id || '',
    read: false, createdAt: new Date(Date.now() - 18 * 60_000).toISOString()
  }] : []);
  const [serviceArea, setServiceArea] = useState(CITY_NAME);
  const isResident = user.role === 'resident';

  useEffect(() => {
    if (isResident || demo) return;
    Location.hasStartedLocationUpdatesAsync(FIELD_LOCATION_TASK)
      .then(setLocationSharing)
      .catch(() => setLocationSharing(false));
  }, [demo, isResident]);

  const load = useCallback(async () => {
    if (demo) return;
    const outbox = isResident ? await flushOfflineReports() : { items: [] };
    const [nextOrders, nextOutages, nextNotifications, workspaceSettings] = await Promise.all([
      getWorkOrders(), getOutages(), getNotifications(), getWorkspaceSettings()
    ]);
    const queuedOrders = outbox.items.map((item) => ({
      ...item.payload, id: item.id, status: 'pending_sync', createdAt: item.queuedAt,
      updatedAt: item.queuedAt, attachmentCount: item.attachment ? 1 : 0
    }));
    setOrders([...queuedOrders, ...nextOrders]); setOutages(nextOutages); setNotifications(nextNotifications);
    if (workspaceSettings?.name) setServiceArea(workspaceSettings.name);
  }, [demo, isResident]);
  useEffect(() => { load().catch((error) => Alert.alert('Sync failed', error.message)); }, [load]);
  useEffect(() => {
    if (demo) return undefined;
    const timer = setInterval(() => load().catch(() => {}), 10_000);
    return () => clearInterval(timer);
  }, [demo, load]);
  useEffect(() => {
    if (demo) return undefined;
    let active = true;
    enablePushNotifications().then((pushToken) => {
      if (active && pushToken) return registerPushSubscription(pushToken, Platform.OS);
      return null;
    }).catch(() => {});
    const receivedSubscription = Notifications.addNotificationReceivedListener(() => {
      load().catch(() => {});
    });
    const responseSubscription = Notifications.addNotificationResponseReceivedListener((response) => {
      const data = response.notification.request.content.data || {};
      if (data.entityType === 'support_thread' && isResident) setTab('support');
      else if (data.entityType === 'work_order') setTab(isResident ? 'requests' : 'jobs');
      else setTab('alerts');
      load().catch(() => {});
    });
    return () => {
      active = false;
      receivedSubscription.remove();
      responseSubscription.remove();
    };
  }, [demo, isResident, load]);

  async function refresh() { setRefreshing(true); try { await load(); } finally { setRefreshing(false); } }
  async function submitReport(details) {
    const { attachment, ...reportDetails } = details;
    const clientRequestId = `mobile-${Date.now()}-${Math.random().toString(36).slice(2,10)}`;
    const payload = { ...reportDetails, clientRequestId, reference: `WO-${new Date().toISOString().slice(0,10).replaceAll('-','')}-${Math.random().toString(36).slice(2,6).toUpperCase()}`, priority: 'normal', status: 'new', source: 'mobile' };
    if (demo) {
      setOrders((current) => [{ ...payload, attachmentCount: attachment ? 1 : 0, id: `demo-${Date.now()}`, createdAt: new Date().toISOString() }, ...current]);
    } else {
      try {
        const created = await createWorkOrder(payload);
        if (attachment) await uploadWorkOrderAttachment(created.id, attachment);
        await load();
      } catch (error) {
        if (!/network request failed|failed to fetch|network error/i.test(error.message)) throw error;
        const queued = await queueOfflineReport(payload, attachment);
        setOrders((current) => [{
          ...payload, id: queued.id, status: 'pending_sync', createdAt: queued.queuedAt,
          updatedAt: queued.queuedAt, attachmentCount: attachment ? 1 : 0
        }, ...current]);
        Alert.alert('Saved offline', 'This report is stored on the phone and will be sent automatically when the connection returns.');
      }
    }
  }
  async function advance(item) {
    const next = { assigned: 'en_route', en_route: 'on_site', on_site: 'resolved' }[item.status];
    if (!next) return;
    if (demo) setOrders((current) => current.map((order) => order.id === item.id ? { ...order, status: next } : order));
    else { await updateWorkOrder(item.id, { status: next }); await load(); }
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
      const result = await Location.getCurrentPositionAsync({ accuracy: Location.Accuracy.Balanced });
      if (!demo) {
        await shareOperationalLocation({ lat: result.coords.latitude, lng: result.coords.longitude }, result.coords.accuracy);
        const backgroundPermission = await Location.requestBackgroundPermissionsAsync();
        if (backgroundPermission.status !== 'granted') throw new Error('Background location permission was not granted.');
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
      Alert.alert('Location sharing enabled', demo ? 'Demo mode does not send coordinates to a server.' : 'During this shift, authorized dispatchers can see the working position. Stop sharing from this screen at any time.');
    } catch (error) {
      Alert.alert('Location unavailable', error.message);
    }
  }

  async function openNotification(item) {
    if (!item.read) {
      if (!demo) await markNotificationRead(item.id).catch(() => {});
      setNotifications((current) => current.map((notification) => notification.id === item.id ? { ...notification, read: true } : notification));
    }
    if (item.entityType === 'work_order') {
      const order = orders.find((candidate) => candidate.id === item.entityId);
      if (order) setMessageItem(order);
    } else if (item.entityType === 'support_thread' && isResident) {
      setTab('support');
    } else if (item.entityType === 'outage') {
      setTab(isResident ? 'home' : 'jobs');
    }
  }

  async function readAllNotifications() {
    if (!demo) await markAllNotificationsRead().catch((error) => Alert.alert('Notifications unavailable', error.message));
    setNotifications((current) => current.map((item) => ({ ...item, read: true })));
  }

  return <SafeAreaView style={styles.safeArea}><StatusBar style="dark" /><View style={styles.appHeader}><Brand compact /><View style={styles.cityTag}><View style={styles.liveDot} /><Text style={styles.cityText}>{serviceArea}</Text></View></View><View style={{ flex: 1 }}>
    {isResident && tab === 'home' && <ResidentHome user={user} orders={orders} outages={outages} onReport={() => setReporting(true)} onMessage={setMessageItem} refreshing={refreshing} onRefresh={refresh} />}
    {isResident && tab === 'requests' && <ScrollView contentContainerStyle={styles.screenContent} refreshControl={<RefreshControl refreshing={refreshing} onRefresh={refresh} tintColor={colors.cyan} />}><Text style={styles.pageTitle}>My reports</Text><Text style={styles.pageCopy}>Every update from dispatch and the assigned crew appears here.</Text>{orders.length ? orders.map((item) => <OrderCard key={item.id} item={item} onMessage={setMessageItem} />) : <EmptyState title="No reports yet" text="Use the report button when you need help." />}</ScrollView>}
    {isResident && tab === 'support' && <SupportScreen user={user} demo={demo} />}
    {!isResident && tab === 'jobs' && <CrewJobs orders={orders} onStatus={advance} onMessage={setMessageItem} onShareLocation={toggleLocationSharing} locationSharing={locationSharing} refreshing={refreshing} onRefresh={refresh} />}
    {tab === 'alerts' && <NotificationsScreen notifications={notifications} onOpen={openNotification} onReadAll={readAllNotifications} />}
    {tab === 'account' && <Account user={user} demo={demo} onSignOut={onExit} />}
  </View><BottomNav role={user.role} active={tab} onChange={setTab} unread={notifications.filter((item) => !item.read).length} />{isResident && <ReportModal visible={reporting} onClose={() => setReporting(false)} onSubmit={submitReport} />}<MessageModal item={messageItem} user={user} demo={demo} onClose={() => setMessageItem(null)} /></SafeAreaView>;
}

export default function App() {
  const [loading, setLoading] = useState(true);
  const [user, setUser] = useState(null);
  const [demoRole, setDemoRole] = useState('');
  const [authVisible, setAuthVisible] = useState(false);
  useEffect(() => { restoreSession().then(setUser).finally(() => setLoading(false)); }, []);
  const activeUser = useMemo(() => user || (demoRole ? { id: 'demo', displayName: demoRole === 'resident' ? 'Alex Resident' : 'Morgan Crew Lead', role: demoRole } : null), [user, demoRole]);
  async function exit() {
    if (user) {
      if (await Location.hasStartedLocationUpdatesAsync(FIELD_LOCATION_TASK).catch(() => false)) {
        await Location.stopLocationUpdatesAsync(FIELD_LOCATION_TASK).catch(() => {});
        await stopSharingOperationalLocation().catch(() => {});
      }
      await signOut();
    }
    setUser(null); setDemoRole('');
  }
  if (loading) return <SafeAreaProvider><View style={styles.loading}><Brand /><ActivityIndicator color={colors.cyan} /></View></SafeAreaProvider>;
  return <SafeAreaProvider>{user?.mustChangePassword ? <RequiredPasswordChange user={user} onComplete={setUser} onSignOut={exit} /> : activeUser ? <MainApp user={activeUser} demo={!user} onExit={exit} /> : <><Welcome onDemo={setDemoRole} onConnect={() => setAuthVisible(true)} /><AuthModal visible={authVisible} onClose={() => setAuthVisible(false)} onAuthenticated={setUser} /></>}</SafeAreaProvider>;
}

const styles = StyleSheet.create({
  safeArea:{flex:1,backgroundColor:colors.background},loading:{flex:1,alignItems:'center',justifyContent:'center',gap:24,backgroundColor:colors.background},brand:{flexDirection:'row',alignItems:'center',gap:10},logo:{width:40,height:40,borderRadius:6,backgroundColor:colors.cyan,overflow:'hidden'},logoCompact:{width:32,height:32,borderRadius:5},logoDrop:{position:'absolute',left:7,top:10,width:19,height:19,borderWidth:3,borderColor:'#ffffff',borderRadius:12,transform:[{rotate:'-30deg'}]},logoDropSmall:{position:'absolute',right:4,bottom:5,width:11,height:11,borderWidth:3,borderColor:'#ffffff',borderRadius:8},brandName:{color:colors.text,fontSize:17,fontWeight:'800',letterSpacing:-.3},brandCaption:{color:colors.muted,fontSize:9,fontWeight:'500',marginTop:1},
  welcome:{padding:22,paddingBottom:36},passwordChangeScreen:{padding:22,paddingBottom:36},passwordSignOut:{marginTop:9},welcomeServicePanel:{marginTop:48,marginBottom:20,padding:18,borderRadius:7,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel},welcomeEyebrow:{color:colors.cyan,fontSize:11,fontWeight:'700'},welcomeTitle:{color:colors.text,fontSize:28,lineHeight:33,fontWeight:'800',letterSpacing:-.7,marginTop:10},welcomeCopy:{color:colors.muted,fontSize:13,lineHeight:20,marginTop:12,marginBottom:14},welcomeCapabilities:{gap:9,marginTop:18,paddingTop:15,borderTopWidth:1,borderTopColor:colors.border},welcomeCapability:{color:colors.text,fontSize:12},button:{height:46,borderRadius:6,alignItems:'center',justifyContent:'center',paddingHorizontal:16},button_primary:{backgroundColor:colors.cyan},button_ghost:{backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border},buttonText:{color:colors.white,fontSize:13,fontWeight:'700'},buttonTextGhost:{color:colors.text},pressed:{opacity:.72},disabled:{opacity:.5},demoRow:{flexDirection:'row',gap:9,marginTop:10},demoChoice:{flex:1,padding:13,borderRadius:6,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel},demoChoiceTitle:{color:colors.text,fontSize:12,fontWeight:'700'},demoChoiceText:{color:colors.muted,fontSize:10,marginTop:4},demoNote:{color:colors.muted,fontSize:10,lineHeight:15,textAlign:'center',marginTop:13},
  modalBackdrop:{flex:1,justifyContent:'flex-end',backgroundColor:'rgba(35,47,54,.48)'},sheet:{backgroundColor:colors.panel,borderTopLeftRadius:9,borderTopRightRadius:9,padding:20,paddingBottom:30,borderWidth:1,borderColor:colors.border},sheetHandle:{width:38,height:3,borderRadius:2,backgroundColor:colors.border,alignSelf:'center',marginBottom:18},sheetHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:18},eyebrow:{color:colors.muted,fontSize:10,fontWeight:'600'},sheetTitle:{color:colors.text,fontSize:21,fontWeight:'800',letterSpacing:-.4,marginTop:3},close:{color:colors.muted,fontSize:28,fontWeight:'300'},field:{marginBottom:12},fieldLabelRow:{flexDirection:'row',justifyContent:'space-between',marginBottom:5},fieldLabel:{color:colors.text,fontSize:10,fontWeight:'600'},fieldHint:{color:colors.muted,fontSize:9},input:{minHeight:46,borderRadius:5,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel,color:colors.text,fontSize:13,paddingHorizontal:11,paddingVertical:10},errorText:{color:colors.red,fontSize:11,lineHeight:16,marginBottom:10},sheetButton:{marginTop:4},switchText:{color:colors.cyan,fontSize:11,fontWeight:'700',textAlign:'center',padding:15},serverText:{color:colors.muted,fontSize:8,textAlign:'center'},
  appHeader:{height:58,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:16,borderBottomWidth:1,borderBottomColor:colors.border,backgroundColor:colors.panel},cityTag:{flexDirection:'row',alignItems:'center',gap:6,paddingHorizontal:8,paddingVertical:6,borderRadius:4,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel},liveDot:{width:7,height:7,borderRadius:4,backgroundColor:colors.green},cityText:{color:colors.muted,fontSize:10,fontWeight:'600'},hiddenRefresh:{position:'absolute',height:1,width:1,opacity:0},screenContent:{padding:16,paddingBottom:25},greeting:{color:colors.text,fontSize:23,fontWeight:'800',letterSpacing:-.5,marginTop:5},screenLead:{color:colors.muted,fontSize:12,marginTop:3,marginBottom:16},reportHero:{minHeight:88,flexDirection:'row',alignItems:'center',padding:14,borderRadius:7,backgroundColor:colors.panel,borderWidth:1,borderColor:'#9fb7c0'},reportIcon:{width:42,height:42,borderRadius:5,alignItems:'center',justifyContent:'center',backgroundColor:colors.cyan},reportIconText:{color:colors.white,fontSize:20,fontWeight:'900'},reportCopy:{flex:1,marginLeft:11},reportTitle:{color:colors.text,fontSize:14,fontWeight:'800'},reportText:{color:colors.muted,fontSize:10,lineHeight:15,marginTop:3},reportArrow:{color:colors.cyan,fontSize:20},quickGrid:{flexDirection:'row',gap:9,marginTop:9},quickCard:{flex:1,padding:13,borderRadius:6,backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border},quickValue:{color:colors.text,fontSize:21,fontWeight:'800'},quickLabel:{color:colors.muted,fontSize:10,marginTop:3},noticeCard:{marginTop:14,padding:14,borderRadius:6,backgroundColor:'#f9eaea',borderWidth:1,borderColor:'#e3b8b8'},noticeTop:{flexDirection:'row',justifyContent:'space-between'},noticeEyebrow:{color:colors.red,fontSize:9,fontWeight:'700'},noticeImpact:{color:colors.red,fontSize:9},noticeTitle:{color:colors.text,fontSize:14,fontWeight:'800',marginTop:10},noticeText:{color:colors.muted,fontSize:11,marginTop:4},noticeRestore:{color:colors.red,fontSize:10,fontWeight:'700',marginTop:10},sectionTitle:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:22,marginBottom:9},sectionTitleText:{color:colors.text,fontSize:15,fontWeight:'800'},sectionAction:{color:colors.cyan,fontSize:10,fontWeight:'700'},
  orderCard:{padding:13,borderRadius:6,backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border,marginBottom:9},orderCardCritical:{borderLeftWidth:3,borderLeftColor:colors.red},orderCardTop:{flexDirection:'row',alignItems:'center',justifyContent:'space-between'},reference:{color:colors.muted,fontSize:9,fontWeight:'700'},statusChip:{flexDirection:'row',alignItems:'center',gap:5,paddingHorizontal:7,paddingVertical:4,borderRadius:4},statusDot:{width:5,height:5,borderRadius:3},statusText:{fontSize:8,fontWeight:'700'},orderCategory:{color:colors.text,fontSize:14,fontWeight:'800',marginTop:10},orderAddress:{color:colors.text,fontSize:11,marginTop:4},orderDescription:{color:colors.muted,fontSize:10,lineHeight:15,marginTop:7},attachmentCount:{color:colors.cyan,fontSize:9,fontWeight:'700',marginTop:7},jobMeta:{flexDirection:'row',justifyContent:'space-between',paddingTop:10,marginTop:10,borderTopWidth:1,borderTopColor:colors.border},jobMetaText:{color:colors.muted,fontSize:9},jobActions:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginTop:11},linkAction:{color:colors.cyan,fontSize:10,fontWeight:'700'},smallAction:{height:36,paddingHorizontal:12},empty:{alignItems:'center',padding:28,borderRadius:6,borderWidth:1,borderStyle:'dashed',borderColor:colors.border},emptySymbol:{color:colors.muted,fontSize:25},emptyTitle:{color:colors.text,fontSize:13,fontWeight:'800',marginTop:6},emptyText:{color:colors.muted,fontSize:10,textAlign:'center',marginTop:4},
  shiftCard:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',padding:14,borderRadius:6,backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border},shiftTitle:{color:colors.text,fontSize:16,fontWeight:'800',marginTop:4},shiftLive:{flexDirection:'row',alignItems:'center',gap:6,paddingHorizontal:8,paddingVertical:6,borderRadius:4,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panelSoft},shiftLiveText:{color:colors.green,fontSize:9,fontWeight:'700'},priorityBanner:{padding:13,borderRadius:6,backgroundColor:'#f9eaea',borderWidth:1,borderColor:'#e3b8b8',marginTop:9},priorityBannerTitle:{color:colors.red,fontSize:12,fontWeight:'800'},priorityBannerText:{color:colors.red,fontSize:10,marginTop:3},pageTitle:{color:colors.text,fontSize:24,fontWeight:'800',letterSpacing:-.5,marginTop:5},pageCopy:{color:colors.muted,fontSize:11,lineHeight:17,marginTop:5,marginBottom:16},
  accountHero:{alignItems:'center',padding:8},accountAvatar:{width:66,height:66,borderRadius:7,alignItems:'center',justifyContent:'center',backgroundColor:'#e7f1f4',borderWidth:1,borderColor:'#9fb7c0'},accountInitials:{color:colors.cyan,fontSize:19,fontWeight:'800'},accountName:{color:colors.text,fontSize:20,fontWeight:'800',marginTop:11},accountRole:{color:colors.muted,fontSize:10,marginTop:3},accountPanel:{borderRadius:6,backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border,marginVertical:20,paddingHorizontal:13},accountRow:{minHeight:50,flexDirection:'row',alignItems:'center',justifyContent:'space-between',borderBottomWidth:1,borderBottomColor:colors.border},accountLabel:{color:colors.muted,fontSize:10},accountValue:{maxWidth:'58%',color:colors.text,fontSize:10,fontWeight:'700',textAlign:'right'},
  reportScreen:{flex:1,backgroundColor:colors.background},reportHeader:{height:56,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:16,borderBottomWidth:1,borderBottomColor:colors.border,backgroundColor:colors.panel},cancelText:{color:colors.cyan,fontSize:11,fontWeight:'700'},reportHeaderTitle:{color:colors.text,fontSize:14,fontWeight:'800'},reportForm:{padding:16,paddingBottom:35},reportStep:{color:colors.muted,fontSize:10,fontWeight:'700',marginBottom:10},categoryRow:{gap:7,paddingBottom:16},categoryChip:{paddingHorizontal:12,paddingVertical:8,borderRadius:5,backgroundColor:colors.panel,borderWidth:1,borderColor:colors.border},categoryChipActive:{backgroundColor:'#e7f1f4',borderColor:'#9fb7c0'},categoryText:{color:colors.muted,fontSize:10,fontWeight:'700'},categoryTextActive:{color:colors.cyan},locationButton:{minHeight:64,flexDirection:'row',alignItems:'center',justifyContent:'space-between',padding:13,borderRadius:6,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel,marginTop:3},locationButtonActive:{borderColor:'#9fb7c0',backgroundColor:'#e7f1f4'},locationTitle:{color:colors.text,fontSize:11,fontWeight:'800'},locationText:{color:colors.muted,fontSize:9,marginTop:3},locationGlyph:{color:colors.cyan,fontSize:20},privacyNote:{padding:12,marginVertical:13,borderRadius:5,backgroundColor:'#eaf0f7'},privacyText:{color:colors.muted,fontSize:9,lineHeight:14},
  bottomNav:{height:66,flexDirection:'row',borderTopWidth:1,borderTopColor:colors.border,backgroundColor:colors.panel,paddingHorizontal:14,paddingTop:6},navTab:{flex:1,alignItems:'center'},navGlyph:{position:'relative',width:27,height:27,alignItems:'center',justifyContent:'center',borderRadius:4},navGlyphActive:{backgroundColor:'#e7f1f4'},navGlyphText:{color:colors.muted,fontSize:16},navGlyphTextActive:{color:colors.cyan},navText:{color:colors.muted,fontSize:8,fontWeight:'600',marginTop:2},navTextActive:{color:colors.cyan},navBadge:{position:'absolute',right:-8,top:-3,minWidth:16,height:16,paddingHorizontal:4,borderRadius:8,alignItems:'center',justifyContent:'center',backgroundColor:colors.red,borderWidth:1,borderColor:colors.panel},navBadgeText:{color:colors.white,fontSize:8,fontWeight:'800'},
  notificationsHeader:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',marginBottom:10},notificationItem:{minHeight:72,flexDirection:'row',gap:10,padding:12,borderWidth:1,borderColor:colors.border,borderRadius:6,backgroundColor:colors.panel,marginBottom:8},notificationItemUnread:{borderColor:'#a9c3cc',backgroundColor:'#f2f7f8'},notificationMarker:{width:3,borderRadius:2,backgroundColor:colors.border},notificationMarkerUnread:{backgroundColor:colors.cyan},notificationCopy:{flex:1},notificationTop:{flexDirection:'row',alignItems:'flex-start',justifyContent:'space-between',gap:8},notificationTitle:{flex:1,color:colors.text,fontSize:12,fontWeight:'800'},notificationTime:{color:colors.muted,fontSize:8},notificationBody:{color:colors.muted,fontSize:10,lineHeight:15,marginTop:5},
  messageLink:{marginTop:13,paddingTop:11,borderTopWidth:1,borderTopColor:colors.border,flexDirection:'row',alignItems:'center',justifyContent:'space-between'},messageLinkText:{color:colors.cyan,fontSize:11,fontWeight:'800'},messageLinkArrow:{color:colors.cyan,fontSize:16},
  messageScreen:{flex:1,backgroundColor:colors.background},messageHeaderCopy:{flex:1,alignItems:'center',paddingHorizontal:8},messageHeaderAddress:{color:colors.muted,fontSize:9,marginTop:2,maxWidth:240},messageList:{flexGrow:1,padding:14,justifyContent:'flex-end'},mobileAttachments:{gap:8,paddingBottom:12},mobileAttachment:{width:96,padding:4,borderRadius:5,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel},mobileAttachmentImage:{width:86,height:72,borderRadius:3,backgroundColor:colors.panelSoft},mobileAttachmentFile:{width:96,height:100,alignItems:'center',justifyContent:'center',padding:7,borderRadius:5,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel},mobileAttachmentFileType:{color:colors.red,fontSize:12,fontWeight:'800'},mobileAttachmentName:{color:colors.muted,fontSize:8,marginTop:5},mobileMessage:{maxWidth:'84%',alignSelf:'flex-start',padding:10,borderRadius:6,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel,marginBottom:8},mobileMessageOwn:{alignSelf:'flex-end',borderColor:'#b9d2da',backgroundColor:'#edf5f7'},mobileMessageInternal:{borderStyle:'dashed',backgroundColor:'#f4f1fa'},mobileMessageMeta:{flexDirection:'row',alignItems:'center',justifyContent:'space-between',gap:14},mobileMessageAuthor:{color:colors.text,fontSize:9,fontWeight:'800'},mobileMessageTime:{color:colors.muted,fontSize:8},mobileMessageBody:{color:colors.text,fontSize:12,lineHeight:18,marginTop:5},mobileComposer:{padding:12,borderTopWidth:1,borderTopColor:colors.border,backgroundColor:colors.panel},messageInput:{minHeight:64,maxHeight:120,borderRadius:5,borderWidth:1,borderColor:colors.border,backgroundColor:colors.panel,color:colors.text,fontSize:12,padding:10,textAlignVertical:'top',marginBottom:8},visibilityRow:{flexDirection:'row',gap:7,marginBottom:8},visibilityChoice:{flex:1,paddingVertical:7,borderRadius:5,borderWidth:1,borderColor:colors.border,alignItems:'center'},visibilityChoiceActive:{borderColor:'#9fb7c0',backgroundColor:'#e7f1f4'},visibilityText:{color:colors.muted,fontSize:9,fontWeight:'700'},
  supportScreen:{flex:1,backgroundColor:colors.background},supportHeader:{minHeight:88,flexDirection:'row',alignItems:'center',justifyContent:'space-between',paddingHorizontal:16,paddingTop:4,borderBottomWidth:1,borderBottomColor:colors.border,backgroundColor:colors.panel},supportState:{flexDirection:'row',alignItems:'center',gap:5,paddingHorizontal:8,paddingVertical:6,borderRadius:4,borderWidth:1,borderColor:colors.border},supportStateText:{color:colors.muted,fontSize:9,fontWeight:'700'},supportMessageScroll:{flex:1}
});

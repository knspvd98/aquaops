# AquaOps Mobile — Physical Device & Simulator Verification Runbook

This guide provides a reproducible, non-destructive workflow for validating the AquaOps mobile application (`mobile/`) on a physical iPhone/Android device or a healthy iOS Simulator against a live Rudny operational backend.

## Prerequisites

- **Node.js 22.13+** (required by Expo SDK 58 CLI for `fs.promises.glob`).
- **Expo Go** (SDK 58 compatible) installed on the test iPhone or Android device, OR a healthy Xcode iOS 18.x Simulator runtime.
- Both your workstation and test phone on the same local Wi-Fi network (or USB tunnel).

## Step 1 — Start the Seeded Rudny Operational API on LAN

From the repository root:

```bash
AQUAOPS_DB_PATH=/tmp/aquaops-mobile-qa.sqlite node server/scripts/seed-rudny-demo.js
AQUAOPS_DB_PATH=/tmp/aquaops-mobile-qa.sqlite HOST=0.0.0.0 PORT=8787 node server/index.js
```

Find your workstation LAN IP (macOS):

```bash
ipconfig getifaddr en0
```

Verify the API responds from the LAN IP:

```bash
curl -s "http://<YOUR_LAN_IP>:8787/health"
```

## Step 2 — Start Expo Metro Bundler

```bash
cd mobile
cp -n .env.example .env
# Set EXPO_PUBLIC_API_URL=http://<YOUR_LAN_IP>:8787 in mobile/.env
npx expo start --lan
```

Scan the displayed QR code with the **Camera** app (iOS, opens Expo Go) or **Expo Go** (Android).

## Step 3 — Interactive Acceptance Checklist (Resident & Field Crew)

### A. Resident Workflow (`resident@rudny.kz` / `RudnyOps2026!`)
1. **Sign in**: verify city label shows `Рудный · Rudny Vodokanal` and Rudny active outages load.
2. **Active outage pre-report warning**: tap **Report issue**, enter `улица Ленина, 107`, confirm the active outage banner appears, and tap **Log enquiry on this outage (avoid duplicate)** → verify enquiry is recorded without creating a duplicate work order.
3. **Offline report & reconnect**: enable Airplane Mode, submit a sewer report (`улица Горняков, 45`), verify queued badge increments, disable Airplane Mode, tap **Sync**, verify report appears on desktop Dispatch Desk with `Idempotency-Key` protection.
4. **Unified resident messaging**: open **Support** chat, send a message, verify it appears in desktop **Comm center** (`channel: mobile`), reply from desktop Comm center, and confirm the reply arrives inside the mobile resident chat.

### B. Field Crew Workflow (`crew1@rudvodokanal.kz` / `RudnyOps2026!`)
1. **Job queue & filters**: verify `All` / `Urgent / High` / `In Progress` chips filter Rudny jobs (`WO-RUD-2026-1001`).
2. **CMMS execution & checklist**: open assigned work order, toggle checklist steps, enter `fieldObservations`, `materialsUsed`, `holdReason`, and `followUpRequired`, attach a site photo, and save.
3. **Opt-in shift GPS**: enable shift GPS sharing (crew-only), confirm position appears on desktop GIS workstation, then disable GPS sharing.
4. **Durable HTTP 409 conflict reconciliation**: edit the same work order on desktop (bumping `revision`), enable Airplane Mode on mobile, submit a conflicting update, reconnect, verify **Sync Queue & Conflicts (`SyncQueueModal`)** preserves the intended operation durably and allows inspecting, retrying against the new revision, or explicitly discarding.

## Local iOS Simulator Diagnostic Note

On macOS hosts where `CoreSimulator` reports `NSPOSIXErrorDomain Code=60` (`_LSDispatchWithTimeout` / `Data Migration Failed`) or `simdiskimaged` connection errors, do **not** erase existing devices without authorization. Check non-destructively with:

```bash
export DEVELOPER_DIR=/Applications/Xcode.app/Contents/Developer
xcrun simctl runtime list
xcrun simctl list devices available
tail -n 50 ~/Library/Logs/CoreSimulator/CoreSimulator.log
```

On 28 November 2026, Expo Go on the iOS 18.3 simulator used a live local API. A Clearwater crew member accepted an assigned order, completed the checklist, saved materials and observations, uploaded a selected fixture image, and submitted the order for review. The crew workflow survived a restart while the API was stopped and recovered a revision conflict after reconnecting. A packaged desktop supervisor closed the order. The same simulator switched to the Rudny resident account and showed building-specific outage information. Physical camera capture, push delivery, and background location remain in the device acceptance matrix.

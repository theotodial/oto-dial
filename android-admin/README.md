# Otodial Admin (Android)

Owner-only admin console for otodial.com, separate from the customer **Otodial** app.

| | |
|---|---|
| Package | `com.otodial.admin` (does not replace the customer app `com.otodial.app`) |
| Version | 1.0.0 (1) · minSdk 26 · target 35 |
| Stack | Kotlin, Jetpack Compose, Material 3, HttpURLConnection + org.json (no third-party networking) |
| Backend | `https://otodial.com`: the same `/api/admin/*` routes the web admin (`/adminbobby`) uses |

## Design: "Otodial Command"
This design is original to Otodial Admin. Surfaces are graphite and slate, the accent is deep indigo/violet (#4F46E5 light, #8B83FF dark), and statuses use emerald, amber and coral. Numerals use tabular figures. The bottom navigation is flat, docked and edge-to-edge. The app supports Light, Dark and System themes.

## Modules (web-admin parity)
Native screens:
- Dashboard: net-profit pulse, needs-attention queue, vitals and revenue vs. cost.
- Analytics: KPIs, revenue/cost/profit trend, call and SMS volume, cost split, unit economics, subscriptions, risk, website traffic and an optional live Telnyx toggle.
- Support: ticket queue, triage, reply, status, priority, internal notes and subscription repair. Also identity (KYC) review with approve, reject and reopen.
- Users: search, filter and sort. User detail covers plan, credits, usage, economics, numbers, activity and features. Actions cover account (rename, email, verify, password, suspend, ban), subscription (assign/change plan, trial, load credits, cancel, resume), telecom (assign number, SMS hold, block calls/SMS) and delete.
- Call logs, SMS logs, SMS approval, phone numbers, notifications, activation failures (resolve, repair, reconcile), Stripe (report, payments, paid users), OTO Agents (start, pause, resume, stop), affiliates (approve, reject), admin team (activate, deactivate) and blog (list, delete).

Report explorers (readable formatting, secrets masked): Telnyx (+ sync), live activity (+ sync), billing reconciliation, profitability (+ refresh), system health, launch health, website analytics, site builder, SEO and environment.

The web-admin UI is a large-canvas editor in a few places: blog rich text, site builder, Stripe refunds and KYC document images. For these, the app opens the same page in an authenticated in-app web console. The console is limited to otodial.com hosts and reuses the app's admin session.

Each module only shows if the admin's `adminRoles` allow it, using the same rules as backend `getRequiredAdminRolesForPath`. Environment is primary-admin only. Every mutation asks for confirmation. Ban, cancel and delete also require typing a word.

## Security
- Login uses `POST /api/admin/auth/login` and accepts only `role=admin` with at least one admin area.
- `/api/admin/auth/me` re-validates the session. A 401 signs you out.
- The JWT is stored AES-256-GCM encrypted with a key held in the Android Keystore.
- Backups and cleartext traffic are disabled.

## Build
```
export JAVA_HOME=/path/to/jdk21 ANDROID_HOME=/path/to/sdk
./gradlew testDebugUnitTest                      # unit + screenshot tests
OTODIAL_ADMIN_SCREENS_DIR=/abs/dir ./gradlew recordRoborazziDebug   # Light/Dark screenshots
./gradlew assembleRelease                        # needs keystore.properties (git-ignored)
```
`keystore.properties` (never committed):
```
storeFile=/abs/path/otodial-admin-release.jks
storePassword=…
keyAlias=otodial-admin
keyPassword=…
```
You can also use the env vars `OTODIAL_ADMIN_KEYSTORE_FILE`, `OTODIAL_ADMIN_KEYSTORE_PASSWORD`, `OTODIAL_ADMIN_KEY_ALIAS` and `OTODIAL_ADMIN_KEY_PASSWORD`.

See [BACKEND_AUDIT.md](BACKEND_AUDIT.md) for backend issues found during the endpoint audit.

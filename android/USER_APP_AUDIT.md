# Otodial User App (com.otodial.app): v1.3.0 audit and upgrade

Scope: Android user app only. The Admin app and \`main\` were not touched. The baseline is v1.2.0 (\`f19f75a\`). Everything in v1.2 is unchanged: round dialer keys, the docked 5-tab bar, Activity and call animations, the fast Inbox, and in-app Help & support.

## 1. Audit of v1.2.0 (before)

| Area | v1.2.0 state | Problem |
|---|---|---|
| Signup / create account | One form with name, email and password. It sent only \`{name,email,password}\` to \`POST /api/auth/register\`. | No firstName, lastName, phone or country reached MongoDB. Email was not lowercased (backend login matches the raw email, so mixed-case signups could not log in from another client). No terms consent, no strength meter and no friendly errors. |
| Email verification | None in the app. The backend sends a link at register. | No "check your inbox" screen, no resend (\`/api/auth/resend-verification\`), and no status refresh. |
| Plans / billing / Stripe | "Manage plan" opened **otodial.com/billing in the external browser**. | No plan list, no in-app checkout, no receipts, no card management. |
| Buying a number | "Get a number" opened the browser at /buy-number. | No native search or purchase. |
| ID verification (KYC) | Profile said "available on otodial.com" and opened the browser at /settings. | No submission inside the app. |
| Profile picture | Initials only. | No upload, and the backend \`profilePicture\` was never shown. |
| Forgot password | Opened the browser. | No in-app reset. |
| Edit profile / change password | None. | — |
| Post-signup guidance | None. A new user landed on an empty dialer with no plan and no number. | Calls failed with "get a number". |

### Backend findings (read-only, \`tenant-isolation\`)

**Existing endpoints the app now uses:**
- \`/api/auth/register\`, \`resend-verification\`, \`forgot-password\`, \`reset-password\`
- \`/api/users/profile\` (GET and PATCH), \`change-password\`, \`upload-profile-picture\`, \`upload-verification\`
- \`/api/subscription/plans\`, \`/addons\`, \`/current\`
- \`/api/stripe/checkout\` and \`/checkout/addon\`
- \`/api/numbers/search\`, \`/purchase\`, \`/supported-countries\`

**Missing endpoints:**
- No user invoice endpoint and no Stripe Billing Portal.
- Added additively: \`GET /api/stripe/invoices\` and \`POST /api/stripe/portal\`. See section 4.

**Security observations.** These are pre-existing. They are reported here and were **not** changed, because fixing them is not an additive change. They need an owner decision.
1. \`POST /api/subscription/buy\` gives any user with no subscription a free Basic plan.
2. \`POST /api/subscription/reset-usage\` lets any user reset their own usage counters.
3. \`POST /api/subscription/cancel\` only marks the DB record as cancelled. **Stripe keeps billing.** The new Billing Portal is the correct way to cancel.
4. \`POST /api/wallet/topup\` lets any user add legacy wallet balance.
5. KYC auto-approval (\`identityVerificationAiService\`) trusts the liveness result that the client reports. It approves when \`passed && livenessScore>=70\` and the name matches at least 40%, unless face match is required.
   - The web uses the same rule when it cannot read a face on the ID.
   - Android has no ID face-match, so it sends \`faceMatchRequired:false\`. As a result, Android submissions that pass the live check are auto-approved like the web.
   - For manual review of every mobile submission, change the server rule. The client must not be trusted for this.
6. \`authenticateUser\` caches the whole user in Redis, including the base64 KYC images. This is memory-heavy, and those images do not need to be cached.
7. Register does not lowercase or trim the email, and there is no length check on the password (only reset enforces 6). The app now normalizes the email and enforces 8–128 characters.

## 2. What v1.3.0 adds (all native, nothing opens an external browser)

| Feature | Implementation |
|---|---|
| **Signup redesign** (light and dark) | \`SignupScreen\`:<br>• first and last name, email, password with a strength meter and checks<br>• country picker (flags, 100 countries, search by name or dial code)<br>• optional phone, referral code<br>• terms and privacy consent (opens in the in-app browser)<br>• inline validation and friendly server errors<br>• Google signup |
| **Real MongoDB registration** | \`SignupForm.payload()\` sends \`email\` (trimmed, lowercased), \`password\`, \`firstName\`, \`lastName\`, \`name\`, \`phone\` (E.164) and \`affiliateCode\` to \`/api/auth/register\`. Country is then saved through \`PATCH /api/users/profile\`. Verified end to end against a real MongoDB (section 5). |
| **Email verification** | \`VerifyEmailScreen\`: open the email app, resend with a 45 s cooldown that matches the server, and "I've verified" check. It re-checks automatically on resume. A Profile row and the setup step link here. |
| **Onboarding checklist** | \`SetupScreen\` appears after signup: Verify email → Choose plan → Get number → Verify identity. Each step is skippable, progress is shown as a ring, and a "Finish setting up" card stays on Profile until all four are done. |
| **Plans & Billing hub** | \`BillingScreen\`:<br>• current plan card with credit and SMS meters and the renewal date<br>• Calling vs SMS-campaign plans (the trial plan and the legacy $119.99 plan are hidden, as on the web; coming-soon plans are disabled)<br>• top-ups, billing history, Manage billing (Stripe Portal), billing ticket<br>• pull to refresh |
| **In-app Stripe** | \`InAppBrowser\` (WebView):<br>• JS and DOM storage on, third-party cookies for 3-D Secure, no multiple windows, no file or content access<br>• lock and host bar, progress bar<br>• bank-app \`intent:\` hand-off<br>• \`javascript:\`, \`file:\` and \`content:\` blocked<br>• "Leave checkout?" confirmation<br><br>Stripe's \`success_url\` / \`cancel_url\` (\`otodial.com/billing?success|cancel\`) are intercepted in \`shouldOverrideUrlLoading\` and \`onPageStarted\`. \`PaymentResultScreen\` then polls bootstrap until the webhook has activated the plan (or the plan name changed after a switch). |
| **Buy a number** | \`BuyNumberScreen\`:<br>• search by area code, digits, or city/state (306 US area codes, with suggestion chips) and by country<br>• confirm sheet, then purchase, then a success screen; the line reconnects with the new caller ID<br>• "choose a plan first", "number limit reached" and "coming soon" states<br><br>Dialing with no number now opens this screen. |
| **ID verification (KYC)** | \`KycScreen\` is a 4-step wizard:<br>1. Details: individual or business, legal name, date of birth (date picker, 18+), country, address.<br>2. Documents: type chips; front, back and business document from the camera or gallery, EXIF-rotated and compressed.<br>3. Live selfie: CameraX plus on-device ML Kit face tracking with the web's challenges (center → turn → other side → hold), auto-capture, and the web's scoring.<br>4. Review and consent, then upload with progress.<br><br>It also shows Pending, Approved and Rejected status, with the reviewer's note and a resubmit option. |
| **Profile picture** | Camera or gallery (system photo picker, no storage permission), resized to 512 px JPEG, sent to \`POST /api/users/upload-profile-picture\`. It is shown on Profile, Edit profile and every tab header (\`LocalMyPhoto\`). |
| **Forgot password** | In-app flow: email → "check your inbox" → paste the reset link (or token) plus a new password → done. Uses \`/api/auth/forgot-password\` and \`/api/auth/reset-password\`. |
| **Edit profile / change password** | First and last name, phone, country, and password (current/new/confirm, strength meter), plus a "reset by email" link for Google accounts. |
| **Profile** | Photo avatar with a camera badge, setup progress card, Plans & billing (in-app), Edit profile, Verify email, Identity verification status row, and the privacy policy in-app. |

New permissions: \`CAMERA\` (the live selfie and the "Take a photo" option; requested only when used). \`camera\` features are \`required=false\`.

New libraries: CameraX 1.4.1, Play-services ML Kit face detection 17.1.0 (unbundled model, small APK impact), ExifInterface.

## 3. Not built (and why)
- **Release a number**: there is no user endpoint for it on the backend. Support can do it.
- **Server-side face match** for mobile KYC: needs a backend decision (see security note 5).
- **Account deletion UI**: \`DELETE /api/users/account\` exists, but this was not requested and it is destructive. Left for a follow-up.

## 4. Backend (additive) - \`GET /api/stripe/invoices\`, \`POST /api/stripe/portal\`
- Code is in \`backend/src/services/billingSelfService.js\`, with 2 routes added in \`stripeCheckoutRoutes.js\` and 6 node tests.
- Invoices returns only the caller's own records and strips customer IDs, IPs and metadata.
- Portal returns a clear 400, 502 or 503 instead of throwing.
- The app works without them: billing history shows empty, and "Manage billing" falls back to a billing ticket.

## 5. Verification
- \`./gradlew testDebugUnitTest\`: all suites pass, including \`V13Test\` (25 tests covering signup payload and validation, email rules, password strength, countries, reset links, plan/subscription/invoice parsing, Stripe URL interception, money, number query/parse, area codes, KYC steps/payload/status, the liveness state machine, image math and JPEG budget, and setup progress) and 83 Roborazzi light and dark screenshots.
- Local end-to-end run against a real MongoDB (mongodb-memory-server) with the real backend routes and the exact Android payloads:
  - register returns 200 with a token
  - the user document has firstName, lastName, name, phone (E.164), a bcrypt password and \`isEmailVerified:false\`
  - PATCH country is saved; duplicate register returns 400; login returns 200
  - GET profile, upload profile picture (stored), wrong current password returns 401
  - KYC upload returns 200 and is stored; resubmit returns 409
  - invoices returns only the caller's rows; portal without Stripe returns 503; no auth returns 401

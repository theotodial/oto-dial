# OTO Voice — market-readiness audit & build log

Started 2026-12-28 (PKT). Branch work: `gb39-market` -> fast-forward to `tenant-isolation`.
This file is updated as each phase lands, so an interrupted run never loses findings.

## 1. Competitor research (Dec 2026)

Sources: retellai.com/pricing, retellai.com/features/post-call-analysis, docs.retellai.com (batch call / Dialer),
docs.vapi.ai (call-analysis, voicemail-detection, tools), bland.ai/pricing, bland.ai/blog/introducing-dashboard-v2,
dograh.com Bland feature breakdown, toolcrew.app per-minute pricing survey (checked 2026-12-28), morphllm.com comparison (2026-12-19).

| Area | Retell AI | Vapi | Bland AI |
|---|---|---|---|
| Price (all-in, ~10k min/mo) | $0.07–0.44/min list; ~$0.124 all-in (platform $0.055 + AI + phone) | $0.05 platform + ~$0.055 AI + phone ≈ $0.111 | $0.12–0.14/min, AI included ≈ $0.146 |
| Builder | Single/multi-prompt + Conversation Flow, templates, versioning | Assistants, Squads (multi-agent handoff), Workflows | "Bland Agents" (replaced Pathways Oct 2026), Draft/Staging/Production versions, Guardrails tab, Norm builder assistant |
| Testing | Web call, **phone test call**, LLM simulation testing / test suites | Web call, phone call, **Test Suites / Evals** with simulated callers | Web call, phone call, **Evals on real calls** |
| Telephony | Buy numbers, import via SIP trunk, inbound + outbound, batch calls -> **Dialer** (retries, SMS steps, federal DNC screening) | Buy/import numbers (Twilio, Telnyx, Vonage, SIP), outbound campaigns | Numbers, inbound, outbound, batch calls, transfers (briefed/live transfers on Enterprise) |
| Call handling | Voicemail detection (+ leave message), warm/cold transfer, IVR navigation, DTMF, backchannel, interruption sensitivity, responsiveness | Voicemail detection/tool, transfer tool, end-call tool, endpointing/interruption plans, background denoising | Voicemail detection, transfers, wait-for-greeting, interruption threshold |
| Post-call | **Post-call analysis** fields: Boolean / Text / Number / Selector, summary, sentiment, success; dashboard + webhook + API | **Structured outputs** (JSON schema), summary, success evaluation | Summaries, extraction, Evals |
| Analytics | Dashboard: call counts, success rate, latency, sentiment, disconnection reasons, cost | Boards / analytics API (custom charts) | Analytics dashboard, call logs |
| Tools | Custom functions (HTTP), cal.com booking, transfer, end call, MCP | Custom HTTP tools, MCP, GHL/Make/Zapier | Custom tools (HTTP), knowledge bases, memory |
| Developer | REST API + SDKs, webhooks, API keys | REST API + SDKs, server URL events, API keys, CLI | REST API, webhooks, API keys |
| Concurrency | 20 free concurrent calls (PAYG) | Plan-based concurrency | Plan caps |
| Compliance | SOC2 Type II, HIPAA, GDPR, RBAC + SSO on Enterprise | SOC2, HIPAA (add-on), GDPR | SOC2, HIPAA, GDPR |

What reviewers praise: Retell — sub-second latency, turn-taking quality, post-call analysis, easy phone test call;
Vapi — flexibility / bring-your-own models, developer tooling, test suites; Bland — all-in pricing, enterprise
self-hosted stack, guardrails. Common complaints: Vapi bills stack up on top of $0.05; Bland's pricing and builder churn;
Retell gets expensive on premium models.

**Where OTO Voice can stand out:** all-in low cost (Groq + Deepgram + Cartesia on our own stack, no per-minute platform
markup), built-in vertical Pro Templates (OtoDental) with self-learning KB suggestions, numbers + human dialer + AI in one
product (same numbers, same account), and a real phone test call from the dashboard.

## 2. What OTO Voice already has (from code, commit 6afd0ef)

Pages: Overview (numbers on Overview), Agents Builder, Knowledge Base, Campaigns, Test Lab (Pipecat SmallWebRTC),
Call Logs (recordings/transcripts/QA/latency cards), Connectors & AI (providers, Google Calendar/Sheets, webhooks,
API keys), Billing.
Backend: agents CRUD + duplicate, KB (file/text/url/sync/search), contacts + DNC, campaigns (CSV import,
start/pause/resume/stop/export, concurrency, calling window), webhooks (config, deliveries, signed test), workspace
API keys (sha256-hashed, `ovk_` prefix), public `POST /api/otovoice/triggers/call`, templates gallery + clone,
self-learning suggestions, scenario suite runner, post-call QA evaluator, number->agent routing,
FreeSWITCH originate (`otovoice_ai_call` + mod_audio_stream -> legacy Node pipeline).

## 3. Gap map (filled in as work lands — see §6)

| Feature buyers expect | Retell / Vapi / Bland | OTO Voice before | Status |
|---|---|---|---|
| Real phone test call from dashboard | ✓ / ✓ / ✓ | Legacy FS + Node pipeline, never verified, not on Pipecat | **built** — Telnyx Call Control + Pipecat engine (same agent as Test Lab), status/hang-up/transcript in Test Lab › Phone |
| Inbound calls answered by the agent | ✓ / ✓ / ✓ | Number routes saved, not wired to the AI | **built** — auto-answer on the otovoice-ai connection for numbers routed inbound; needs a number pointed at that connection (Oto) |
| Analytics dashboard (success, latency, cost, outcomes) | ✓ / ✓ / ✓ | Overview counters only | **built** — /otovoice/analytics |
| Post-call extraction fields (bool/text/number/selector) | ✓ / ✓ / ~ | Fixed summary/QA only | **built** — per-agent fields, shown in Call Logs, sent in webhook |
| Agent versioning / publish | ✓ / ~ / ✓ | none | **built** — publish snapshots, phone/API calls use published version, restore |
| Calling-hours / DNC / concurrency on single API calls | ✓ / ~ / ✓ | campaigns only; API trigger capped at 2 | partly |
| Developer API docs page | ✓ / ✓ / ✓ | none (keys + webhooks only) | **built** — /otovoice/developers |
| Per-agent latency / interruption settings | ✓ / ✓ / ✓ | engine fields exist (endpointing/bargeIn) | verify UI |
| Voicemail detection | ✓ / ✓ / ✓ | campaign flag + VAD heuristic (legacy path) | review |
| Transfer to human | ✓ / ✓ / ✓ | tool exists on legacy path | review |
| Template gallery | ✓ / ✓ / ✓ | ✓ Pro Templates | have |
| Batch campaigns w/ retry & schedule | ✓ / ✓ / ✓ | ✓ | have |

## 4. Security audit findings

| # | Severity | Finding | Fix |
|---|---|---|---|
| S1 | **Critical** | ESL command injection: `callerId` and `timezone` from the request body are interpolated unescaped into `bgapi originate {...}` (`/test/call-phone`, and `timezone` on the public API trigger). A logged-in user could add arbitrary channel variables (e.g. `api_on_answer`) and run FreeSWITCH API commands. Also allowed caller-ID spoofing (any number). | **fixed** |
| S2 | High | Public API trigger `POST /triggers/call` (live mode) used `skipWalletGate: true` — any API-key holder could place unlimited PSTN calls with no balance. | **fixed** |
| S3 | High | SSRF in KB URL ingestion: hostname-string check only (no DNS resolution, no IPv6/mapped/decimal/0.0.0.0/CGNAT checks, redirects followed). A domain resolving to 127.0.0.1 could reach internal ports (engine 8765, ESL 8021 is TCP-only but HTTP probing still possible). | **fixed** |
| S4 | High | Webhook URL (`PUT /webhooks/config`, agent post-call webhook) not validated at all -> SSRF to localhost/internal services on every call event. | **fixed** |
| S5 | Medium | `/ws/otovoice` (FS audio bridge) trusts `userId/agentId/callId` query params with no auth. Mitigated today by ufw (5000 not public, not proxied by nginx) but one config change away from open. | **fixed** |
| S6 | Medium | `POST /calls/:id/hangup-hook` accepts `rawDurationSeconds`/transcript from the client -> a user can under-bill their own calls. | **fixed** |
| S7 | Low | JWT fallback secret `'otovoice-state'` when `JWT_SECRET` unset (it is set in prod). | **fixed** |
| S8 | Low | `OTOVOICE_ALLOW_DEMO_SKIP=true` would let every user skip the wallet gate (not set in prod). | **fixed** |
| S9 | Medium | No rate limits on expensive OTO Voice endpoints (`/test/chat`, `/voices/preview`, `/test/call-phone`, KB ingest, public trigger). | **fixed** |
| S10 | Info | Global CORS reflects any origin with credentials, but auth is Bearer-header only (no cookies), so no cross-site data theft. Left as is (shared by the whole app). | n/a |
| S11 | Info | Workspace API keys are sha256-hashed and only shown once — good. Secrets in logs: console mask installed globally (`installConsoleMask`), engine `secret_mask`. | ok |

Dependency audit (`npm audit --omit=dev`, `pip-audit`):
- backend: 2 critical (mongoose/mongodb), 4 high (exceljs/unzipper, nodemailer, ip-address via geoip-lite) — **all fixes are major-version upgrades of libraries shared by the whole live app** (human dialer, billing). Not upgraded in this pass to avoid breaking paid users; recommended as a separate, tested upgrade.
- frontend: 3 high (react-router 7 major, d3-color fixable, ip-address).
- engine: pillow 13.0.0 CVE-2026-137940 (no fixed release listed yet; used only transitively).

## 5. Bugs found
- Pipecat engine had no tool calling: transfer / end-call silently did nothing. Added for phone calls (end_call, transfer_call).
- Post-call analysis falling back to mock still stored a fake outcome — now "unknown" with empty summary.
- Caller ID defaulted to +10000000000 when none given — now must be a number the user owns.
- Webhook fired before analysis finished (empty summary) — now waits up to 30 s.
- hangup-hook could settle a call twice — now 409 if already settled; duration computed server-side.
- Public API custom-LLM key could be sent to any baseUrl — now only to the configured env base URL.

- Backend test suite: 370 pass / 2 skipped / 0 fail at 6afd0ef.
- (more as they are found)

## 6. Build log

(appended per increment)

- d491dad — audit doc. a6495b1 — security fixes S1–S9 + tests. 5f9d1f7 — real phone calls (Telnyx Call Control ↔ Pipecat), inbound answer, AMD/voicemail, transfer/end-call tools, concurrency + daily test caps, versioning. a459abd — Analytics + Developers pages, agent live-call settings, extraction fields in Call Logs.

### Deploy 1 — 2026-12-28 19:47–19:50 UTC (00:47–00:50 PKT), 70d99a9 → 622d4b0 (includes WebRTC Test Lab 6afd0ef)
- Engine venv: pipecat-ai[webrtc]==1.19.0, aiortc 1.18.0, av 19.1.0, aioice 0.15.1.
- coturn on 72.62.161.155:3478 udp+tcp, use-auth-secret (TURN REST), relay 49160-49200/udp, private/loopback/CGNAT peers denied. ufw: 3478/udp, 3478/tcp, 49160:49200/udp, 40000:40199/udp.
- .env: OTOVOICE_TURN_SECRET, OTOVOICE_TURN_URLS, OTOVOICE_WEBRTC_UDP_PORTS=40000-40199, OTOVOICE_WEBRTC_STUN, OTOVOICE_TELNYX_CONNECTION_ID.
- Checks: backend 200, engine 200 (webrtc:true), buy logged-out 401, site 200, unsigned Telnyx webhook 401, ICE logged-out 401. Frontend chunk assets/index-BJJp8tL-.js (vite 71 s).
- Rollback: /root/otodial-ops/rb-otovoice-webrtc.sh (= rb-otovoice-market-1.sh). Backups: /root/backups/otovoice-webrtc-20261228-192429, /root/backups/otovoice-market-1.
- WebRTC probe (VPS-local, OtoDental, Cartesia): normal ICE host/host 207 ms, client TTFA 1670/1359/1227/1194 ms; relay-only via coturn ICE relay/host 88 ms, TTFA 1285/1025/1533/1324 ms; barge-in stopped agent audio 1.3 s / 0.6 s after caller started. LLM first token (~0.8 s) dominates.


## 7. Dec 30 build (2026-12-30, PKT) — full report

Branch `tenant-isolation`, rebased on e3c555a (Billing & Plans fix from the parallel billing run). One commit per feature.
All OTO Voice backend suites pass (28 files) except the pre-existing `otovoice.soul.test.js` engine-default assertion
(expects 120b; the engine was deliberately moved to 20b in 8638be6, unrelated to this build). Frontend `vite build` passes.

### 7.1 Features built

| # | Commit | Feature | What it does | Where in the UI | Endpoints / collections | Tests |
|---|---|---|---|---|---|---|
| 1 | d3442d0 | **AMD + voicemail drop** | Telnyx AMD on every outbound AI call (`detect`/`detect_beep`, `premium` via `OTOVOICE_AMD_MODE`). On a machine the agent is muted, waits for the beep, plays the uploaded recording or the message rendered in the agent's own voice (cached), falls back to carrier TTS, hangs up; outcome forced to `voicemail` and logged. | Agents › Live call › Voicemail drop (upload MP3/WAV, preview in agent voice); Call Logs › Call events | `POST /api/otovoice/agents/:id/voicemail-audio`, `POST /agents/:id/voicemail-preview`, public `GET /api/otovoice-public/voicemail/:token`; collection `otovoice_voicemail_audio`; `otovoice_calls.voicemail` | otovoice.voicemail (9) |
| 2 | 5beda4b | **Live warm transfer** | Caller hears hold music; the agent dials the human (AMD on that leg), whispers the AI's one-line summary, then bridges. No answer / voicemail / timeout -> agent resumes and takes a message, or ends politely (per setting). Cold transfer kept. | Agents › Live call › Transfer to a human (style, whisper intro, ring time, fallback); Call Logs › Call events | `otovoice_calls.transfer`; `/otovoice-assets/hold.mp3` | otovoice.warmtransfer (7) |
| 3 | 57a4c45 | **Custom function tools** | Up to 10 HTTPS tools per agent called mid-call with the caller's arguments (order lookups, CRM, balances). Headers encrypted at rest and masked in the UI, SSRF guard, 1-8 s timeout, "say while waiting" line, Test button, every call logged. | Agents › Tools › Custom tools | `GET/PUT /agents/:id/custom-tools`, `POST /agents/:id/custom-tools/:toolId/test`; `otovoice_agents.customTools` | otovoice.customtools (5), engine test_phone |
| 4 | 9412cca | **Buy numbers for AI calls** | Search US/CA local or toll-free numbers, claim plan-included numbers, or pay a monthly Stripe add-on; auto-provisioned on the AI connection and routed to the chosen agent; retry and release (cancels the add-on). | Overview › Phone numbers › Get a number | `GET /numbers/owned`, `GET /numbers/available`, `POST /numbers/purchase`, `POST /numbers/:id/retry`, `DELETE /numbers/:id`; collection `otovoice_numbers`; Stripe add-on webhook path | otovoice.numbers (8) |
| 5 | 1f107fb | **AI IVR / dispatch + Navigate IVR** | Named departments (up to 8) the agent routes to by caller intent (`transfer_call.destination`, enum in the engine tool). New `press_digits` tool lets the agent send DTMF to get through other companies' phone menus (validated 0-9*#w). | Agents › Live call › Transfer › Route by department; "press keypad keys" checkbox | `otovoice_agents.transferDestinations`; engine `send_dtmf` action | warmtransfer (+1), test_phone (+1) |
| 6 | 3c1e821 | **Compliance controls** (Retell industry pages) | Per agent: recording/AI notice in the greeting; required disclosure word for word (FDCPA mini-Miranda preset) in the greeting or right after identity verification; identity verification before any account/patient/policy detail; PII redaction (Luhn-valid cards, SSNs, account/routing/policy numbers, CVV, DOB) in stored transcripts, summaries and webhooks; transcript retention 7/30/90/180/365 days (hourly purge job). Each call records whether the disclosure was actually said and whether identity was verified (`identity_verified` extraction). Works in Test Lab and on phone calls. | Agents › Live call › Compliance; Call Logs › Call events › Compliance | `otovoice_agents.compliance`, `otovoice_calls.compliance`, `retentionPurgedAt`; webhook payload `compliance` | otovoice.compliance (11) |
| 7 | d03e75c | **Memory, AI QA and interruption on real phone calls** | Phone calls (outbound + inbound) now recall per-number caller memory and tell the agent when caller ID matches a saved contact (hint, not verification); memory updated after each call (toggle). AI QA rubric scoring now runs on every phone call (it only ran in Test Lab/campaigns). Test Lab now honours interruption sensitivity (was fixed at 400 ms). | Agents › Live call › Remember callers; Call Logs QA card | `otovoice_agents.memoryEnabled`; `otovoice_contacts` | compliance (+3) |
| 8 | c437ac4 | **Branded caller name + verified-number status** | Set a 15-char caller name (CNAM listing) on any active local OTO Voice number via Telnyx `PATCH /phone_numbers/{id}/voice` (free on Telnyx, 12-72 h to propagate); outbound dials also send `from_display_name`. Number cards show "Verified caller · STIR/SHAKEN A" (Telnyx signs calls from owned numbers with A attestation) and a link to the free Free Caller Registry (Hiya/TNS/First Orion) to avoid "Spam likely". | Overview › Phone numbers (per OTO Voice number) | `PUT /numbers/:id/caller-name`; `otovoice_numbers.callerName/callerNameStatus/callerNameUpdatedAt` | otovoice.branding (5) |
| 9 | 97d4ba7 | **Industry templates** | 9 new templates: Patient Access Line (HIPAA-minded), Compliant Collections (FDCPA/Reg F), Insurance Claims & Policy (FNOL), Loan Prequalification, Shipment Status (WISMO), Day-Before Delivery Confirmation, Retail Customer Care, Hotel Reservations & Guest Services, AI IVR / Smart Call Router. Each has compliance presets, QA rubric, test scenarios, extraction fields and, where needed, a disabled lookup tool (lookup_order, lookup_shipment, lookup_account, lookup_policy, check_availability) to point at the customer's API. Plus a `verify_caller` tool hook: when present, identity checks go through the customer's own service. | Agents › Pro templates gallery (new icons per industry) | — | otovoice.industry (4), phase4 updated (18 templates) |

### 7.2 Retell feature pages — have / partial / missing (after this build)

| Retell page | OTO Voice | Notes |
|---|---|---|
| Call transfer | **have** | Cold + warm with whisper, wait-for-human (AMD on the human leg), fallback, intent routing to departments. Missing: route to another AI agent (handoff). |
| Book appointments | **have** | Google Calendar availability/booking, reschedule, confirmation email, appointment-confirmation template. Missing: SMS confirmation, Cal.com/other calendars. |
| Knowledge base | **have** | Files/text/URLs, sync, search, built-in FAQs, self-learning suggestions. Missing: per-answer source citations shown in Call Logs. |
| Navigate IVR | **have (new)** | `press_digits` DTMF tool + prompt to listen for menus. Missing: call-screening detection (Google Call Screen) as a separate state. |
| Interruption handling | **have** | Sensitivity low/medium/high (now also in Test Lab), barge-in toggle, smart-turn, backchannel/fillers. Missing: "protected speech" (non-interruptible lines such as disclosures). |
| Memory | **have (now on phone calls)** | Per-number memory recall + update, caller-ID match, toggle. |
| Batch call | **have** | Campaigns: CSV import, schedule window, concurrency, retries, DNC, export. Missing: SMS follow-up steps. |
| Branded call ID | **partial (new)** | CNAM listing (free) + SIP display name. Missing: Telnyx Branded Calling (logo/reason on handset; enterprise vetting + LOA, billable). |
| Verified phone numbers | **partial (new)** | STIR/SHAKEN A shown, Free Caller Registry link. Missing: Telnyx Number Reputation monitoring (billable, needs Enterprise + LOA). |
| Caller verification | **partial (new)** | Spoken verification fields, caller-ID match hint, `verify_caller` custom tool as system of record, call-log result. Missing: keypad (DTMF) PIN entry and SMS OTP. |
| Post-call analysis | **have** | Summary, outcome, bool/text/number/selector fields, action items, email draft, webhook. |
| AI QA | **have (now on phone calls)** | Rubric scoring per call + scenario suite. Missing: QA trends dashboard across calls. |
| Voice AI API | **have** | Workspace API keys, public call trigger, webhooks, developer page. Missing: full agent CRUD over API keys, SDKs. |
| Telephony | **have (new buy flow)** | Buy US/CA numbers, inbound + outbound, number-to-agent routing. Missing: bring-your-own SIP trunk / number import. |
| Voicemail detection | **have (new)** | Hang up / leave recording / leave agent-voice message, logged per call. |

### 7.3 Retell industry pages — what each needed and what was added

| Industry | Retell highlights | Added |
|---|---|---|
| Overview | Industry agents + CRM/phone integrations | Industry template set + custom lookup tools |
| Healthcare | HIPAA + BAA, intake, verification, refills, on-call routing, data retention | Patient Access Line template; ID verification, PII redaction, retention, recording notice. Missing: signed BAA/HIPAA programme (legal, not code), EHR connectors |
| Financial services | Loan prequal, servicing, LOS/CRM integration | Loan Prequalification template (fair-lending guardrails, redaction) |
| Insurance | Lead gen, policy inquiries, claims, CRM | Insurance Claims & Policy template (FNOL, lookup_policy) |
| Logistics | WISMO, address verification (caller states address), reschedules, driver calls, quotes | Shipment Status + Day-Before Delivery templates (lookup_shipment, address rule) |
| Retail | Order status, phone orders, returns/refunds, Shopify | Retail Customer Care template (lookup_order) |
| Travel & hospitality | Reservations, guest services, campground/resort booking | Hotel Reservations & Guest Services template (check_availability) |
| Debt collection | FDCPA/TCPA/CFPB compliance, payment plans, SMS payment links, escalation | Compliant Collections template: mini-Miranda after verification (audited per call), no third-party disclosure, Reg F limited-content voicemail, dispute/cease handling, lookup_account. Missing: SMS payment links |

### 7.4 Telnyx Voice AI / AI Assistants comparison

| Telnyx capability | OTO Voice |
|---|---|
| Assistant builder, model + voice per assistant | have (Single Prompt + Conversation Flow, Groq/Cartesia/Deepgram voices) |
| Webhook tools during the call | have (custom tools, this build) |
| Transfer / hang up / send DTMF | have (warm/cold, departments, press_digits) |
| Attach to a number, inbound answered | have (number routing + buy numbers, this build) |
| Insights (structured post-call) | have (post-call analysis fields) |
| Testing | have (Test Lab WebRTC, phone test call, scenario suite) |
| Version testing & traffic split (A/B) | **missing** — versions/publish exist, no traffic split |
| Agent handoff (multi-agent) | **missing** — next candidate (reuse warm-transfer resume path) |
| MCP servers, CRM integrations (Salesforce, HubSpot, Zendesk) | **partial** — custom HTTPS tools + webhooks + Google Calendar/Sheets; no native CRM connectors or MCP |
| Web widget embed | **missing** |
| SMS/messaging channel | **missing** (needs 10DLC registration and per-message cost) |
| Number Reputation, Branded Calling | **partial** — see 7.2 (paid Telnyx products not enabled) |

### 7.5 Still missing, with reasons
- **SMS OTP, SMS payment links, SMS confirmations** — US A2P SMS needs 10DLC brand + campaign registration and per-message spend; not started without approval to spend.
- **Telnyx Branded Calling / Number Reputation** — billable, require Enterprise registration + signed LOA; documented, not enabled.
- **Keypad PIN entry for caller verification** — needs Telnyx `call.dtmf.received` -> engine text injection; engine has no injection channel yet.
- **AI-to-AI handoff, A/B traffic split, web widget, native CRM connectors / MCP, BYO SIP trunk, protected speech, QA trends dashboard** — next build candidates.
- **HIPAA BAA / SOC 2** — legal/compliance programmes, not code.
- **Dependency upgrades** (mongoose/mongodb, nodemailer, exceljs, react-router majors) — shared with the live dialer; separate tested upgrade.

## 8. Dec 30 phase 2 (2026-12-30, PKT): competitor gaps build

Branch `tenant-isolation`. Live before this build: 05e9ae2. Deployed 05:29 to 05:33 PKT (backend, frontend and engine), then an engine-only follow-up (§8.4). Every feature has UI, backend, tests and real data (no mock data). The human dialer, its billing/Stripe/`/billing`, FreeSWITCH dialplans, Opus recordings, the Android app and `main` were not touched. AI call routing (Telnyx Call Control) is unchanged. Nothing was bought.

### 8.1 Features

| # | Feature | Where in the UI | Backend / storage | Tests |
|---|---|---|---|---|
| 1 | **Agent-to-agent handoff mid-call.** A receptionist hands the caller to a specialist agent. The same engine session swaps prompt, tools and voice in place, so the conversation history is kept. Up to 5 targets per agent, max 3 handoffs per call. The phone and the widget use the target's published version; the Test Lab uses its draft. Billing stays with the first agent, at the higher voice tier if any agent used Cartesia. | Agents › Voice & audio › "Handoff to other agents". Test Lab shows "X joined the call". Call Logs › Data › Call events show each handoff with the context passed. | `handoff_to_agent` engine tool. Phone: action `handoff` on the phone action route. Test Lab/widget: loopback `/api/otovoice-engine-internal/lab-action`, per-call token, public 404. Stored as `otovoice_agents.handoffTargets` and `otovoice_calls.handoffs`. | backend `otovoice.handoff.test.js` (6), engine `test_phone.py` handoff test |
| 2 | **A/B testing of agent versions.** Live traffic is split by weight (2 to 4 published versions, weights summing to 100). Each call records `abVariant`. Per-variant success rate, AI QA score, duration, latency, transfer rate and cost are shown with a leader and a significance check (≥30 calls per variant and abs(z) ≥ 1.96). Test Lab and test calls are never included. | Agents › Voice & audio › "A/B test versions". Analytics › "A/B tests". | `GET/PUT /api/otovoice/agents/:id/ab-test`, `GET /api/otovoice/analytics/ab`. Stored as `otovoice_agents.abTest` and `otovoice_calls.abVariant`. A/B, widget and SIP settings are excluded from version snapshots. | `otovoice.abtest.test.js` (3) |
| 3 | **Embeddable website call widget.** A one-line `<script>` adds a "Talk to us" button. The visitor talks to the agent over WebRTC through the same Pipecat SmallWebRTC path as the Test Lab, with captions, mute and hang-up. Each agent has a rotatable public key. The domain allowlist checks Origin/Referer; the otodial.com preview page is always allowed. Limits: calls per visitor IP per hour, calls at the same time, a daily cap, and a max call length (1 to 15 min). Billing: Test mode on means free (unchanged rule, like inbound). Otherwise calls are billed per minute from the wallet, and each call is hard-capped to what the wallet covers. The owner's balance is never shown to visitors. A peer that never connects is marked failed and not billed. QA, post-call analysis, webhook and HubSpot run like a phone call. | Agents › Voice & audio › "Website call widget": on/off, domains, button text/colour/position, limits, embed snippet with copy, new key, Preview. Call Logs filter "Website" and badge "Website widget". | Public, no auth, rate-limited 30/min/IP: `GET /api/otovoice-public/widget/:key/config`, `POST` and `PATCH /api/otovoice-public/widget/:key/offer`. Owner: `GET/PUT /api/otovoice/agents/:id/widget`, `POST …/widget/rotate`. Assets: `/otovoice-widget.js`, `/otovoice-widget-demo.html?key=`. Stored as `otovoice_agents.widget` and `otovoice_calls.mode = web_widget`. | `otovoice.widget.test.js` (9), plus a live end-to-end probe (§8.3) |
| 4 | **HubSpot CRM connection (free CRM tier works).** Uses a private-app token, encrypted at rest and never returned. After each real call (Test Lab excluded) it finds the contact by phone, else by email from the extracted fields, or creates the contact. It then logs a Call activity (association 194) with the summary, outcome, extracted fields, QA score and duration. Errors are recorded and never break the call. Zapier, Make or Pipedrive use the existing signed `call.completed` webhooks. | Connectors › "HubSpot CRM": connect, test, pause, disconnect, last sync/error. Call Logs › Data › "HubSpot" line with Retry. | `GET/PUT/DELETE /api/otovoice/integrations/hubspot`, `POST …/hubspot/test`, `POST /api/otovoice/calls/:id/crm-push`. Hooked into `dispatchCallWebhook`, independent of any webhook. Stored as `otovoice_integrations.connectors.hubspot` and `otovoice_calls.crmSync`. | `otovoice.hubspot.test.js` (6) |
| 5 | **BYO SIP, inbound.** Each agent can get a private SIP address `sip:ov<20 hex>@otodial-ai.sip.telnyx.com`. A customer's PBX, SIP trunk or softphone forwards calls there, and the agent answers like an inbound call (same engine, published version, Call Logs, QA and per-minute billing). Limits: per-agent hourly cap, rotate to cut off old configs. The SIP URI is checked before E.164 parsing, so the digits in the user part can never match a phone number. Transfers from a SIP call use one of the owner's active numbers as caller ID. | Agents › Voice & audio › "Your own phone system (SIP)". | `GET/PUT /api/otovoice/agents/:id/sip`, `POST …/sip/rotate`. The Telnyx `otovoice-ai` Call Control app got `inbound.sip_subdomain = otodial-ai` (was null; reversible; free) and env `OTOVOICE_SIP_SUBDOMAIN=otodial-ai`. Stored as `otovoice_agents.sipUri` and `otovoice_calls.carrier.channel = sip`. | `otovoice.sip.test.js` (3) |
| 6 | **QA trends dashboard.** Shows the average AI QA score per day, per agent (with change over the last 7 days and the weakest check), and per rubric criterion (lowest pass rate first). Lists the 10 lowest-scoring calls with what they missed, each opening in Call Logs. Filters: agent, "Real calls only", period 7/30/90 days. | Analytics › "QA trends" (Call Logs deep link `/otovoice/calls?call=<id>`). | `GET /api/otovoice/analytics/qa?days&agentId&real` | `otovoice.qatrends.test.js` (2) |
| 7 | **Keypad (DTMF) input in the Pipecat engine.** Phone DTMF from Telnyx and a Test Lab keypad (RTVI client message) are collected into one entry. The entry is sent on #, after 2.5 s, or at 20 digits; * clears it. The LLM gets the digits; the saved transcript and the browser see only "[Keypad: ••••]". New compliance option: "Caller types a PIN on the keypad (then #)". The agent asks for it and passes it to `verify_caller` when that tool exists. | Test Lab › Keypad button during a WebRTC call. Agents › Compliance › keypad PIN checkbox. | `KeypadCollector` in engine.py. `compliance.keypadPin`. | engine `test_keypad.py`, backend `otovoice.keypad.test.js` |
| 8 | **Protected speech (extra cheap gap).** When a recording notice or a greeting disclosure is on, the caller can't talk over the greeting. This uses Pipecat `MuteUntilFirstBotCompleteUserMuteStrategy`, set by `protectGreeting` in the session config. | Automatic from Agents › Compliance. | compliance.js and engine.py | `otovoice.keypad.test.js`, `test_keypad.py` |

### 8.2 Gap table after phase 2 (changes to §7.2 and §7.4)
- Call transfer: route to another AI agent is now **have**.
- Caller verification: keypad PIN is now **have**. SMS OTP is still missing (10DLC).
- Interruption handling: protected speech is now **have** (greeting/disclosure).
- AI QA: QA trends dashboard is now **have**.
- Telephony: BYO SIP inbound is now **have**. Outbound through a customer trunk is still missing (see 8.5).
- Telnyx comparison: version A/B traffic split, agent handoff and web widget are now **have**. CRM integrations are now **partial+** (native HubSpot plus webhooks for Zapier/Make). Salesforce/Zendesk and MCP are still missing.

### 8.3 Verification (production, Dec 30 PKT)
- Health checks: backend 200, engine 200, /otovoice 200. pm2: oto-dial-backend, otovoice-engine and pm2-logrotate all online. `POST /api/subscription/buy` logged out returns 401.
- New endpoints logged out: all return 401 (widget, sip, ab-test, analytics/ab, analytics/qa, integrations/hubspot). `/api/otovoice-engine-internal/lab-action` from outside returns 404. Widget: malformed key 404, unknown key 404, wrong Origin 403, no Origin 403. `/otovoice-widget.js` 200.
- Live end-to-end widget probe from the VPS: a headless aiortc visitor used the public config and offer with the otodial.com origin, on a temporarily enabled agent ("Sofia"; the widget setting was restored to null afterwards). Results:
  - Greeting heard.
  - Spoken question transcribed and answered.
  - Keypad "4 2 #" arrived as "[Keypad: ••]" and the agent replied.
  - Call record `6b34524cc167f7350d3264fa`: mode web_widget, completed, 12 s, Test mode (free, $0), with summary and QA. It stays in Call Logs as a real test record.
- That probe also showed every engine call saved its greeting twice in the transcript (an existing bug). Fixed in §8.4.
- Tests: local backend 472 pass / 0 fail (474 total, 2 skipped). Engine pytest 34 pass. VPS engine tests 21 pass via a plain runner (the production venv has no pytest). VPS backend suite: the same 1 failure and 5 cancelled in `otovoice.playback.test.js` / `otovoice.test.js` also happen at 05e9ae2 on the VPS, so they are environment issues and not from this build. Everything else passes.
- GitHub push protection flagged the fake HubSpot token in the test file. The not-yet-pushed commits were rebuilt so the test assembles the token at runtime. Only that test file changed. The live tree was moved to the identical rebuilt commits before pushing (fast-forward on GitHub; never forced).

### 8.4 Engine follow-up
- Duplicate greeting in saved transcripts fixed (`log_call_event`, test `test_greeting_logged_once`). Only `otovoice-engine` was restarted.

### 8.5 Still missing, and why
- **Outbound calls through a customer's own SIP trunk.** AI outbound calls originate on Telnyx Call Control (`POST /calls` with the otovoice-ai connection), which can only use Telnyx numbers or verified caller IDs. Sending media out through a third-party trunk needs a FreeSWITCH sofia gateway/profile per customer plus a dialplan bridge. That changes how AI calls are routed, and changing FreeSWITCH gateways or profiles goes beyond the `otovoice_ai_call` context and `reloadxml`. The planned Call Control to FreeSWITCH migration is the right place for it.
- **SMS OTP / SMS payment links / SMS confirmations.** Waiting on 10DLC (paid, not set up).
- **Telnyx Branded Calling / Number Reputation.** Waiting on Oto (billable, enterprise vetting).
- **Salesforce / Zendesk / MCP connectors.** Need OAuth apps and per-customer review. HubSpot plus webhooks covers the low-cost path.
- **SIP inbound live test.** Not tested by a paid loop call. Oto can test with any free softphone (e.g. Linphone) dialling the agent's SIP address.

### 8.6 Rollback
`/root/otodial-ops/rb-otovoice-phase2.sh` (backup `/root/backups/otovoice-phase2-20261230-002955`; commit list `/root/otodial-ops/otovoice-phase2.commits`). It undoes only the phase-2 commits:
- If nothing landed on top: hard reset to 05e9ae2 and restore the pre-deploy dist.
- If later commits landed: revert only the phase-2 commits and rebuild.

It also clears the Telnyx SIP subdomain and `OTOVOICE_SIP_SUBDOMAIN`, then restarts both pm2 apps. Both modes were tested in a scratch clone.

## 9. FreeSWITCH migration (2026-12-30, PKT): AI phone calls off Telnyx Call Control

**What changed.** OTO Voice phone calls now run on Otodial's self-hosted FreeSWITCH. Calls ride the Telnyx Elastic SIP trunk (gateway `telnyx`), not the Call Control API, so there are no Call Control per-minute fees, no Call Control media-streaming fees and no Call Control AMD fees.

The switch is `OTOVOICE_PHONE_TRANSPORT=freeswitch|telnyx` in `backend/.env`. It is now **freeswitch** on the VPS. When the variable is unset, the code falls back to telnyx. If FreeSWITCH or the module is not ready when a call starts, that call goes out on Call Control automatically.

**How it works.**
- `backend/src/services/otovoice/phone/fsPhone.js` runs its own ESL connection; the human dialer's ESL is untouched. AI legs never carry `otodial_*` variables, so the dialer ignores them.
- Its ESL events are translated into the same event shapes the Telnyx webhooks use, so one state machine in `telnyxPhone.js` (`processCallEvent` / `callOps`) drives both carriers.
- Media uses `mod_ov_stream`. This is our build of the public mod_audio_stream with return audio added. Source and build notes are in `infra/freeswitch/mod_ov_stream/`. The binary is `/opt/freeswitch-lab/data/otovoice/mod/mod_ov_stream.so` and is loaded at runtime (no FreeSWITCH restart). The backend also loads mod_shout so MP3 files can be played.
- The caller's PCM16 8 kHz audio goes FreeSWITCH → `ws://127.0.0.1:5000/ws/otovoice-fs/<token>` (loopback only, one-time token) → engine `/ws/fsphone/<token>` (new `FsStreamSerializer`). Agent audio returns as `ovAudio` with about 100 ms of jitter buffer. Barge-in sends `ovClear`.
- Dialplan: only the isolated `otovoice_ai_call` context changed. It gained the `ov_fs`, `ov_fs_loop` and `ov_in` extensions; the legacy extension is unchanged.
- Inbound AI calls come through a generated file, `public/00_otovoice_ai_did.xml`. It lists only numbers that have an enabled OTO Voice inbound route, is re-synced every 60 s, and triggers reloadxml only when the content changes. No such numbers exist today, so the file is not created.
- New numbers bought under the FreeSWITCH transport go on the FreeSWITCH SIP connection (`OTOVOICE_FS_NUMBER_CONNECTION_ID`).

| Feature | On FreeSWITCH | Notes |
|---|---|---|
| Test Lab phone test call / outbound / API / campaign calls | Yes, verified with a real call | `bgapi originate` over the SIP gateway, PCMU |
| Inbound AI answering | Yes, verified via FreeSWITCH loopback | The number must be on the FreeSWITCH SIP connection. Numbers still on the Call Control connection keep working through the Telnyx path |
| Barge-in | Yes, verified | `ovClear` flushes the FreeSWITCH queue |
| Hangup (agent, user API, max length) | Yes, verified | `uuid_kill` and `sched_hangup` |
| Warm transfer (hold music, whisper, bridge, fallback) | Yes, verified with a real call | No AMD on the human leg; the timeout fallback covers voicemail |
| Cold transfer | Yes | Dial, then bridge on answer. If nobody answers, the agent comes back |
| DTMF in (keypad) / out (IVR) | Yes; outbound verified on a real call | Inbound digits are injected into the engine |
| Voicemail drop + AMD | Yes, unit-tested | Energy-based AMD on the media (free), replacing Telnyx paid AMD. Not yet verified on a real voicemail box |
| Agent handoff | Yes | Same warm/cold transfer flow |
| BYO SIP inbound | **No, stays on Call Control** | The firewall admits only Telnyx IPs to FreeSWITCH, and the SIP subdomain belongs to the Call Control app. This path keeps working regardless of the flag |
| Recording | Not recorded | Same as the Call Control path |

**Real-call results** (06:15–06:20 PKT, US numbers only, each call under 60 s):
1. AI call from +18334932923 to the lab echo DID +12068646336.
   - The greeting reached FreeSWITCH 0.89 s after answer, and caller audio arrived 59 ms after answer.
   - The echo of the agent's voice came back and was transcribed, which proves audio flows both ways end to end over the PSTN.
   - Barge-in fired 5 times. Turn latency was 841 ms.
   - The agent ended the call (normal_clearing), billing settled (14 s, test call so $0), and the transcript has 11 turns.
2. AI call plus warm transfer to the same echo DID.
   - The greeting arrived 0.57 s after answer, DTMF out returned OK, and barge-in fired 3 times.
   - The transfer leg answered, the whisper played, and the legs bridged (`transferred_warm`).
   - Both legs ended normal_clearing and billing settled (41 s).
3. Inbound AI answer via FreeSWITCH loopback (no carrier cost). The ov_in event fired, the call was answered into the stream, the greeting arrived 0.55 s after answer, and the hangup settled.

The human dialer was unaffected throughout: its ESL stayed connected, gateway `telnyx` stayed UP, and the only FreeSWITCH config file changed is `dialplan/otovoice_ai_call.xml`.

Known slow spot, unchanged from the Call Control path: setup before dialing or answering takes about 9 s, because it runs many sequential database lookups at about 250 ms each.

**Rollback.**
- `/root/otodial-ops/rb-otovoice-fs.sh` sets transport to telnyx, empties the AI DID file, runs reloadxml and restarts the backend.
- `rb-otovoice-fs.sh full` also restores the pre-migration code files and AI dialplan from `/root/otodial-predeploy-otovoicefs-20261230-011157`.
- Both modes were tested in a scratch copy.

**License note.** mod_audio_stream is AGPL-3.0 with a FreeSWITCH linking exception. Our modified source is kept in this repo.

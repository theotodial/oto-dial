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

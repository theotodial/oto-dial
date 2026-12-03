# M8.1-B — Inbound Call Control Number Migration Runbook

**Status:** Code implements server-controlled inbound delivery.  
**M8.1 remains CRITICAL/OPEN** until provider-side number routing is migrated and sandbox E2E proves Tenant A’s call cannot reach Tenant B.

Do **not** run production Telnyx rebinds, credential rotations, or live Call Control from this document without an explicit ops change window.

## Goal

1. PSTN numbers receive inbound on a **Call Control / TeXML application** (not the shared Credential Connection).
2. OTODIAL webhook answers and **transfers only** to `sip:{owner gencred}@sip.telnyx.com`.
3. Shared Credential Connection is **outbound / WebRTC registration parent only** — not an inbound fan-out path for tenant DIDs.

## Prerequisites (code already deployed)

- `TELNYX_API_KEY` set
- `TELNYX_CONNECTION_ID` = Credential Connection used for per-user telephony credentials (M8.1-A)
- `TELNYX_INBOUND_CONNECTION_ID` = Call Control application id used for number inbound routing
- `TELNYX_PUBLIC_KEY` for C3 webhook signatures
- Voice webhook URL points at `/api/webhooks/telnyx/voice` (raw body + signature)
- `TELNYX_INBOUND_CALL_CONTROL_DELIVERY` is **fail-closed** (M8.1-D11): missing, empty, unknown, `yes`/`1`/`enabled`, and explicit opt-out values all **disable** delivery. Only the canonical opt-in `true` (case-insensitive, trimmed) enables inbound answer+transfer. No production activation during D11. Disabled → hangup / `inboundDeliveryStatus=skipped` (no shared SIP fallback)
- `TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND` must **not** be enabled for migration safety

## Stage 0 — Inventory (read-only)

### 0A. Application readiness (no Telnyx HTTP)

From `backend/` with Mongo available:

```bash
node --input-type=module -e "import('./src/services/m81InboundMediaIsolationReadiness.js').then(async m=>{console.log(JSON.stringify(await m.buildM81ReadinessReport(),null,2));process.exit(0);})"
```

Covers **local config**, **source delivery-path contract**, and **DB inventory** only.  
`canCloseM81` is always `false`.

Admin **SIP / Identity Check** shows application connection **configuration** only; per-DID Telnyx assignment remains **unverified** without provider inventory (M8.1-C1).

### 0B0. Canary gate freshness and exclusivity (M8.1-D1 / D2)

Provider inventory used for canary authorization must be **fresh, complete, and account-scoped**.

| Rule | Behavior |
|---|---|
| Timestamp required | Missing / invalid / future-skewed `fetchedAt` → fail closed |
| Max age | Default **2h**; override `M81_PROVIDER_INVENTORY_MAX_AGE_MS` only in **60s..24h** |
| Completeness | Truncated pagination (`complete:false`) → fail closed (not empty inventory) |
| Account scope | `M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE` required; mismatch → fail closed |
| Evidence kinds | Provider evidence ≠ Mongo/application evidence — both required for auth |
| Exclusivity | Single DID + single owner; multiple call-control candidates require `--phone-number-id` |
| Ephemeral PASS | `authorization.permanent=false`; fingerprint must revalidate before any canary |
| Prior C2 snapshot | `2026-11-28T21:13:21.575Z` is **not** current — do not reuse |
| **D2 distributed reservation** | Mongo atomic claim + owner token + `fencingGeneration` (Stripe-invoice claim family). In-memory D1 claim is **not** authoritative across instances. |
| Lease | Default **5m** (`M81_CANARY_RESERVATION_LEASE_MS` in 30s..30m); max lifetime default **2h** |
| Clock skew | **Not** a post-expiry renew grace (D3). Rejects future caller `now` only; expiry is strict |
| Time authority (D4) | Real Mongo lease/reclaim/renew/assert use **`$$NOW`** (server time). Caller `now` is not an authorization clock |
| JIT | Final ownership fence after evidence checks; validation-only (`reusableAuthorization:false`); **no canary executor** |
| Ambiguous writes | Timeouts → `indeterminate`; CLI must not blind-retry; use `--reconcile` (read-only) |
| Idempotency (D5) | Client `operationId` + slot `lastSuccessfulOperationId`; renew/acquire replay must not double-mutate |
| Operation journal (D6) | Separate `M81CanaryReservationOperation` collection; superseded ops never return newer tokens; historical ≠ current |
| Audit | Successful acquire requires durable audit write or compensating invalidate; not transactional with reservation |

CLI: `node scripts/m81CanaryReservation.mjs --status|acquire|renew|release|assert|reconcile [--operation-id …]`

**D6–D8 operation journal (non-transactional):** Slot `lastSuccessfulOperationId` alone cannot classify superseded ops. Durable history lives in `M81CanaryReservationOperation` (unique `operationId`, immutable `requestFingerprint` / action / generation). Replay of a superseded op returns `committed_superseded` without tokens or lease mutation. **D7/D8 token handling:** journal stores `ownerTokenHash` only; slot retains plaintext `ownerToken` for fencing + ack-loss recovery (`select: false` / status projections exclude it). Recovery requires slot pointer + generation + hash + unexpired lease — **audit rows are historical only and never restore tokens or reconstruct current ownership**. Terminal statuses never resurrect. Journal claiming `committed_current` while the slot disagrees → `operation_id_conflict`. Retention operator-managed (no TTL). Assessments: `committed_current`, `committed_superseded`, `committed_audit_missing`, `confirmed_not_committed`, `operation_id_conflict`, `outcome_indeterminate`. Consistency model: best-effort journal + audit after slot write; no transactional atomicity. Disposable regression: `node scripts/m81d9RunDisposableMongoTests.mjs` (D2–D9).

**D9 control-surface isolation:** Public exports are narrow mutation/read APIs only (`acquire`/`renew`/`release`/`invalidate`/`assert`/`reconcile`/`JIT`). Internal journal helpers (`writeAudit`, `recordCommittedOperation`, …) require `M81_RESERVATION_TEST_SUPPORT=1`. Actor/reason are CLI-supplied strings (not session auth), validated and bound into request fingerprints. `--status`/`--reconcile` remain read-only; JIT is validation-only (`canaryExecutionAllowed` always false; `isCanaryExecutionEnabled()` hard-false). No HTTP reservation mutation routes. No canary executor.

**D10 evidence integrity pipeline (read-only):** Manifest version `m81-d10-v1` (`m81EvidenceManifest.js`). Evidence statuses: `verified` | `unverified` | `missing` | `stale` | `incomplete` | `invalid` | `contradictory` | `not_applicable`. Freshness reuses D1 `assessProviderInventoryEvidence` (missing/invalid/future/stale/incomplete/scope fail closed). Scope: expected `M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE` + loopback Mongo via `M81_EVIDENCE_MODE=read`. Contradictions (provider↔app classification/owner/resource id, credential↔owner/connection, completeness claims) fail readiness without arbitrary source priority. Dependency graph: `environment_identity → local_config → {delivery_path, provider_inventory, application_ownership → per_user_credential} → inbound_call_control → media_isolation_tenant_ab → canary_execution_gate` (plus `reservation_control_surface`). Downstream nodes cannot pass when upstream fails. Tenant A/B sandbox/media items remain `missing`/`unverified` until approved sandbox proof — mocks, unit tests, readiness PASS, reservation, and JIT **never** satisfy media isolation. Fingerprints: D1 `buildCanaryEvidenceFingerprint` unchanged (reservation/JIT compatible); manifest entries use separate stable SHA-256 payloads without secrets.

Safe CLI:
```bash
M81_EVIDENCE_MODE=read node scripts/m81EvidenceManifest.mjs --evidence
M81_EVIDENCE_MODE=read node scripts/m81EvidenceManifest.mjs --evidence --provider-snapshot ./provider-snapshot.json
```
Prohibited from evidence CLI: Telnyx mutations, reservation acquire/renew/release/invalidate, credential provisioning, canary execution, FreeSWITCH, live calls/SMS, Atlas/production Mongo. Exit: `2` env/mode gate; `1` required evidence failing; `4` indeterminate; `3` leak prevented. `canaryExecutionAllowed` always false. Operator must review blockers/remediation; D10 never closes M8.1.

**D11 inbound delivery flag (fail-closed):** Canonical opt-in is exactly `true` (trim + case-insensitive) via `parseInboundCallControlDeliveryFlag` / `isInboundCallControlDeliveryEnabled`. Missing, empty, whitespace, `false`/`off`/`0`/`no`/`disabled`, `yes`/`1`/`enabled`, and arbitrary garbage all **disable** delivery. Gates: webhook `handleInboundCall` before delivery, and `deliverInboundCallToOwner` before claim/answer/transfer (re-checked after ownership and before provider actions). Disabled → no answer/transfer, no shared SIP fallback, status `skipped` / reason `delivery_disabled`. Diagnostics: `describeInboundCallControlDeliveryGate` (configured/valid/enabled/source only). **Do not activate in production during D11.** Future authorized activation requires explicit `TELNYX_INBOUND_CALL_CONTROL_DELIVERY=true` plus D10 evidence review — not performed by this task.

**D12 application inventory evidence (fixture-first, read-only):** Schema `m81-d12-app-inv-v1` (`m81ApplicationInventoryEvidence.js`). Captures normalized PhoneNumber / User / UserTelephonyCredential evidence from an **offline fixture** only. Live Mongo collection is refused on the supported path. Detects ownership conflicts, missing/malformed/mismatched provider resource IDs, missing/orphaned/duplicate credentials, connection mismatch, non-ready status, shared/malformed SIP (`gencred` contract + `TELNYX_SIP_USERNAME` forbid-list). Fingerprint is deterministic and separate from D1 canary `evidenceFingerprint` (no algorithm fork). Integrates into D10 via `applicationInventorySnapshot` → `application_ownership` / `per_user_credential` (provider inventory remains separately scoped). Media isolation / sandbox evidence remain unproven. Redaction: no SIP passwords, API keys, URIs, tokens, or raw documents.

Safe commands:
```bash
M81_EVIDENCE_MODE=read node scripts/m81ApplicationInventoryEvidence.mjs --evidence --application-fixture ./app-inventory.fixture.json
M81_EVIDENCE_MODE=read node scripts/m81EvidenceManifest.mjs --evidence --application-fixture ./app-inventory.fixture.json [--provider-snapshot ./provider.json]
```
Prohibited: production/Atlas Mongo, Telnyx, Redis, credential provisioning, DID rebind, reservation mutations, canary execution, FreeSWITCH, live calls/SMS. Remaining gaps: authorized sandbox Tenant A/B media proof; live disposable Mongo reader not implemented (fixture-only).

**D13 evidence authenticity / provenance (offline):** Integrity fingerprints (D1/D10/D12) prove **internal consistency**, not origin authenticity. D13 adds a separate trust dimension via signed envelopes (`m81-d13-envelope-v1`) and independently supplied trust anchors (`m81-d13-trust-v1`). Ed25519 signatures bind envelope schema, evidence type, source classification, environment, scope, capture id/timestamp, expiry/max age, collector identity/version, evidence fingerprint, record counts, completeness, algorithm, and key id. **Evidence cannot embed or authorize its own trust keys.** Unknown/revoked/expired keys and scope mismatches fail closed. Classifications distinguish: structurally valid, integrity-verified, signature-verified, trusted-source, untrusted/unknown signer, expired/stale, replayed (within supplied set only), missing provenance, verification indeterminate. Stateless verifiers explicitly report `replay_detection_unavailable_stateless` — no persistent replay registry in D13. **Signature authenticity ≠ factual accuracy ≠ operational verification ≠ media isolation.** Trusted test evidence cannot satisfy sandbox/media requirements. Unsigned fixtures remain integrity-only / authenticity-unverified. D10 entries gain a `provenance` dimension; missing/untrusted provenance demotes external snapshot nodes away from authenticity-implied `verified`. `canCloseM81` / `canaryExecutionAllowed` remain false. No production trust anchors or private keys in repo; test keys are ephemeral.

Safe commands:
```bash
M81_EVIDENCE_MODE=read node scripts/m81EvidenceProvenance.mjs --evidence --envelope ./evidence.envelope.json --trust-anchors ./trust-anchors.json
M81_EVIDENCE_MODE=read node scripts/m81EvidenceManifest.mjs --evidence --application-fixture ./app.json
```
Prohibited: signing via production CLI, self-authorized fixture keys, Atlas/prod Mongo, Telnyx, Redis, credential provisioning, reservation mutations, canary execution, FreeSWITCH, live calls/SMS, treating signed fixtures as live provider or sandbox proof.

**D14 trust bootstrap / trust-anchor governance:** Independently supplying a trust-anchor file (D13) does **not** prove the anchors are authentic — an attacker who replaces evidence + anchors together can forge a self-consistent trust environment. D14 adds `m81-d14-trust-policy-v1`: a deployment-controlled trust policy that pins the authorized anchor set via `authorizedAnchorSetDigest` (canonical keyId/fingerprint/algorithm/status/scopes/trustClass). Without a matching pin → `unauthenticated_trust_policy` (never `trusted_source`). Digest mismatch → `trust_root_mismatch`. Anchor set add/remove/replace/scope expansion → fail closed. Evidence and anchor files must not embed policy. Test-only keys are rejected under `verificationContext=production_verification`. Signing remains test-only via in-process WeakMap capability from `generateEphemeralTestKeyPair` + `M81_PROVENANCE_ALLOW_TEST_SIGNING=1` (CLI refuses both). No production trust anchors or private keys. Signature authenticity ≠ trust-policy authenticity ≠ factual accuracy ≠ operational verification. Stateless replay limitation unchanged. `operationallyVerified` / `canCloseM81` / `canaryExecutionAllowed` remain false.

**D14.1 trust-pin source correction:** `--expected-policy-digest` is **not** authoritative and never establishes trust (an attacker controlling argv could otherwise substitute evidence+anchors+policy+digest together). For the offline production CLI, the **only** authoritative pin is `M81_TRUST_POLICY_DIGEST` from protected deployment process configuration. `M81_TRUST_VERIFICATION_CONTEXT` (env only; default `production_verification`) selects context; `--verification-context` argv is rejected. Rotation: operators update the independently pinned digest in deployment config when authorizing a new policy; never accept a policy digest from the evidence bundle or CLI argv.

**D15 programmatic trust capability isolation:** D14.1 closed the CLI argv pin path but left a programmatic gap: plain `trustedVerifierConfig` / `configuredPolicyDigest` objects were caller-asserted and could establish `trusted_source` for any in-process importer of `verifyEvidenceProvenance`. D15 requires an **unforgeable in-process capability** (`trustCapability`) sealed via private WeakMap state in `m81EvidenceTrustCapability.js`. Only `mintDeploymentTrustCapability(env)` (reads `M81_TRUST_POLICY_DIGEST`) and `mintTestHarnessTrustCapability` (requires `M81_PROVENANCE_ALLOW_TEST_SIGNING=1`) may mint. JSON clones, plain matching digests, evidence/anchors/policy embeddings, HTTP/job-shaped fields, and CLI argv cannot manufacture authority. Without a valid capability the verifier fails closed (never `trusted_source`). HTTP routes must not import mint APIs (audit-enforced in D15 tests). Offline CLI remains supported: it mints via deployment env only. **Residual:** Node module imports are not a cryptographic boundary — code that can import the mint module and control `M81_TRUST_POLICY_DIGEST` (or the test signing gate) can still mint. Deployment configuration remains the trust root. Do not claim otherwise.

**D16 reservation mutation atomicity:** D2–D9 slot fencing remained single-document atomic, but slot → journal → audit were historically best-effort and non-transactional (acquire alone compensated on audit failure; renew/release/invalidate could report success with missing audit). D16 requires **MongoDB multi-document transactions** for logically inseparable slot + journal + mandatory audit commits on real Mongo. Unsupported topologies (standalone) **fail closed** — there is no silent non-transactional fallback. Injected fake stores (unit tests) keep in-process acquire compensation. Unknown commit results and acknowledgement loss classify as indeterminate / idempotent replay against authoritative slot + journal (never invent success). Journal remains hash-only for tokens; audit never restores ownership. Disposable TX proof uses a local single-node replica set (`scripts/m81d16RunDisposableReplicaSetTests.mjs`). `canaryExecutionAllowed` / `canCloseM81` / `operationallyVerified` remain false.

**D17 transaction failover & recovery:** D16 proved atomicity on a single-node RS but not multi-node primary failover. D17 hardens driver retry semantics: `TransientTransactionError` may re-run the TX callback (stable `operationId`/fingerprint; no token/gen rotation on ack loss); `UnknownTransactionCommitResult` **never** re-runs mutation work — returns indeterminate for durable reconcile/idempotent replay (`assessUncertainCommitFromDurableEvidence`). Transaction options: majority readConcern + majority+j writeConcern + primary readPreference (`M81_RESERVATION_TRANSACTION_OPTIONS`). Supported topologies: replica set / mongos; standalone fail closed. Disposable multi-node proof: `scripts/m81d17RunDisposableMultiNodeReplicaSetTests.mjs` (3 local members `rsD17` on 27040–27042 + `replSetStepDown`). Coverage includes stepdown before/after commit, mid-TX abort without duplicate audit, post-commit ack-loss replay, concurrent reclaim during election, stale fencing, and mandatory audit integrity. Reconciliation remains read-only and does not extend leases; audit history cannot restore tokens. Do not claim multi-node coverage from a single-node RS. `canaryExecutionAllowed` / `canCloseM81` / `operationallyVerified` remain false.

**D18 reservation mutation authorization:** D9 required `--admin-id` / `actorAdminId` strings but those were never authentication. D18 seals mutation authority in a WeakMap capability. Actor identity is derived only from channel mints (not bare strings). Bare `actorAdminId` / body/query/header actor fields cannot authorize. No HTTP reservation mutation router is mounted by default. App-level controls do not protect a compromised process or database principal.

**D18.1 mutation authority mint isolation:** Channel mint APIs are split out of the general reservation service surface: `.httpMint.js` (requires `requireAdmin` WeakMap principal — fabricated `req` rejected), `.cliMint.js` (CLI script only; trusted-local gate), `.testMint.js` (refuses `NODE_ENV=production` / Atlas-like URIs; `M81_RESERVATION_TEST_SUPPORT=1` alone is insufficient). `m81CanaryReservationService` re-exports resolve/authorize/constants only — **not** mint functions. Capabilities may be action-scoped (`allowedActions`). **Limitation:** Node module imports are not a cryptographic boundary; a process that directly imports a channel mint file and satisfies that channel's gates can still mint. D18.1 does not claim OS-level in-process isolation.

**D18.2 internal issuer isolation:** D18.1 left `enableInternalReservationAuthorityIssuer()` as a callable export. D18.2 removes public issuer bootstrap: `.internalMint.js` is refuse-only (`enable*` / `mintInternal*` always fail). Legitimate JIT invalidate authority is minted only by a **module-private** helper inside `m81CanaryReservationService` at the evidence-fingerprint invalidation point — fixed actor `m81-jit-revalidate`, `allowedActions: ["invalidate"]` only, reason must be `jit_evidence_fingerprint_changed`. Reconcile/read-only paths do not mint. **Residual:** importing `seal.js` directly can still seal capabilities (Node module boundary). No OS-level isolation claim.

**D19 / D19.1 reservation audit tamper resistance:** Atomic TX does not stop privileged DB rewrite of historical audits. Audit is **append-only at the application/model layer** (update/delete hooks blocked outside disposable test runtime; Mongoose hooks are not a security boundary against raw Mongo). Inserts are sealed with HMAC-SHA256 + per-slot `integritySequence` chain when integrity keys are configured (env-only — not stored in Mongo). Timing-safe digest compare; empty chain never `trusted`; first sequence must be 1. Partial unique index on numeric `integritySequence`. Chain tip stored in separate collection `m81_canary_reservation_audit_chain_tips` (detects tail truncation without contending on the reservation slot). Concurrent appends: unique index + retry; fake stores serialize seal+create. Read-only `verifyReservationAuditIntegrity` / reconcile never repair history. Unconfigured key → never `trusted`. Disposable proof: `scripts/m81d191RunDisposableReplicaSetTests.mjs` (raw-driver tamper + backup/restore). Classification: **database_local_tamper_evidence** — privileged DB+key+tip writers can forge a verifying chain; external anchoring not implemented. No TTL/pruning.

**D20 integrity key lifecycle / versioning:** Single-key env was insufficient for rotation. D20 adds a versioned keyring: `M81_RESERVATION_AUDIT_INTEGRITY_KEYRING` (JSON `{id,key,testOnly?}[]`) + `M81_RESERVATION_AUDIT_INTEGRITY_ACTIVE_KEY_ID` for new seals; legacy `M81_RESERVATION_AUDIT_INTEGRITY_KEY` maps to id `env:M81_RESERVATION_AUDIT_INTEGRITY_KEY` and keeps D19 canonicalization (key id omitted from HMAC). Versioned key ids are bound into the digest. Verification always uses the **record’s** `integrityKeyId` (never silently reinterprets history with the active key). Missing/unknown/duplicate/malformed keys and test keys under `NODE_ENV=production` fail closed. Rotation protocol: deploy full keyring everywhere → flip active id → retain old keys until `assessIntegrityKeyRetirement` reports no refs → then remove. No historical re-HMAC. CLI prints redacted keyring diagnostics only.

**D21 independent audit checkpoints:** D19/D20 remain database-local. A privileged DB attacker with the HMAC keyring can rewrite audits+tip; restoring an older consistent backup also evades detection without an external reference. D21 adds `m81-reservation-audit-checkpoint-v1`: deterministic offline checkpoints binding slot, highest sequence, digests, tip, environment/DB scope, and signing-key id. Checkpoints are Ed25519-signed with keys **independent of D20 HMAC** and **never stored as trust roots in Mongo**. Workflow: verify local chain → export unsigned candidate (`scripts/m81CanaryReservationAuditCheckpoint.mjs --export-candidate`) → operator signs offline → retain signed checkpoint + public trust-anchor pins outside Mongo → `--verify` / `--compare` against local disposable DB. Compare detects truncation/rollback, digest contradiction, and reports unanchored suffix when local history extends past the checkpoint. **Limitation:** rollback detection requires a *newer* independently retained checkpoint; an attacker who also replaces the operator’s checkpoint store with an older authentic checkpoint is outside D21’s detection. Not automatic external anchoring. Disposable proof: `scripts/m81d21RunDisposableReplicaSetTests.mjs`.

**D22 checkpoint trust-anchor governance:** A valid Ed25519 signature proves correspondence to a supplied public key — not that the key is authorized. D22 pins checkpoint trust via `M81_AUDIT_CHECKPOINT_TRUST_POLICY_DIGEST` (deployment env only; same family as D14 `M81_TRUST_POLICY_DIGEST`). `--trust-policy` + `--trust-anchors` must authenticate to that pin by exact policy digest and public-key fingerprints. CLI `--expected-policy-digest` / `--public-key` overrides are refused. Policy binds schema, algorithm (ed25519), key ids, fingerprints, environments/slots/databases, validity, revocation, and trust class. Key lifecycle: introduce → active → verify-only/historical → revoked/expired/retired. Crypto-valid signatures under historical keys are `signature_valid_historical_policy` (not newest-trusted); revoked/expired get explicit non-trust classifications. Trust-policy rollback is detectable when a newer digest was independently retained. **Filesystem assumptions (deployment):** protect the env pin, policy file, and anchor file against substitution; reject symlinks/oversized/malformed anchors in the loader; operators must not treat a successfully parsed JSON file as authenticated without the pin. **Residual:** if DB + every independent copy of the trust policy/checkpoint archive roll back together, local verification cannot discover the lost newer state. Bootstrap the first pin through an independent deployment trust channel. Not automatic external anchoring.

**D23 end-to-end recovery/rollback verification:** Integration assurance gate over D19–D22 using a disposable local replica set (`scripts/m81d23RunDisposableReplicaSetTests.mjs`, `rsD23` / port 27039) plus real CLI subprocesses. Covers raw-driver audit tampering, coordinated key+tip rewrite residual (checkpoint-required), offline checkpoint retain/compare, backup restore vs newer retained checkpoint, D20 keyring rotation on real Mongo, D22 pin/CLI refusals, and export side-effect isolation. Not canary authorization; not operational readiness.

Safe commands:
```bash
M81_EVIDENCE_MODE=read M81_TRUST_POLICY_DIGEST=<sha256> \
  node scripts/m81EvidenceProvenance.mjs --evidence \
  --envelope ./evidence.envelope.json \
  --trust-policy ./trust-policy.json \
  --trust-anchors ./trust-anchors.json
```

Mongo-only owner preflight (`m81CanaryOwnerPreflight.mjs`) is application evidence only — **not** canary authorization.

### 0B. Provider DID inventory (read-only GET or portal)

**Authoritative evidence** is Telnyx `phone_numbers.connection_id` (not env vars, not app `PhoneNumber` fields alone).

#### Option 1 — CLI (preferred; uses `loadEnv.js`)

```bash
cd backend
node scripts/m81ProviderInventoryReport.mjs
node scripts/m81ProviderInventoryReport.mjs --allow-provider-read
node scripts/m81ProviderInventoryReport.mjs --provider-snapshot ./provider-snapshot.json
```

- **DB precedence:** `loadEnv.js` loads `backend/.env` with `override: true` (wins over stale process `MONGODB_URI`, e.g. local `127.0.0.1:27017`).
- **One-shot URI:** `M81_FORCE_MONGODB_URI=... node scripts/m81ProviderInventoryReport.mjs`
- Report includes **redacted** DB host/database name — never the full URI or credentials.
- Unavailable Mongo → hard failure (`mongodb_unavailable`), **not** an empty number list.
- Uses **GET** `/v2/phone_numbers` only when `--allow-provider-read` (or inject a prior snapshot — no silent rebind).
- Missing API key / failed fetch → `providerInventoryStatus: "unavailable"` (not an empty inventory).
- Does **not** create `UserTelephonyCredential` rows and never PATCHes `connection_id`.

#### Option 1b — Programmatic (same rules)

```bash
node --input-type=module -e "import('./loadEnv.js'); import mongoose from 'mongoose'; import { buildM81ProviderInventoryReport } from './src/services/m81ProviderDidInventory.js'; await mongoose.connect(process.env.MONGODB_URI); console.log(JSON.stringify(await buildM81ProviderInventoryReport({allowProviderRead:false}),null,2)); await mongoose.disconnect();"
```

#### Option 2 — Mission Control portal

1. Telnyx Mission Control → **Numbers**.
2. For each inbound DID, record `connection` / `connection_id`.
3. Classify:
   - equals `TELNYX_CONNECTION_ID` → `credential_connection` (**unsafe inbound** until rebound)
   - equals `TELNYX_INBOUND_CONNECTION_ID` → `call_control` (migration candidate / canary-ready if app checks pass)
   - empty → `unassigned`
   - other / cannot determine → `unknown` / investigate

### 0C. Pre-migration checklist

1. Fix any application readiness `fail` blockers (distinct connection ids, public key, credential gaps).
2. Complete provider inventory (0B) and reconcile with app owners + `UserTelephonyCredential.status=ready`.
3. Confirm canary owner has ready `gencred…` SIP username.
4. Confirm no production bulk credential create beyond lazy `/api/webrtc/token`.
5. Retain inventory evidence (timestamp, source: API GET or portal export).
6. Resolve **resource-id mismatches** and **app-only** DIDs before migrating those numbers (M8.1-C3). Mismatches block canary/migration for that DID; never silent-overwrite `telnyxPhoneNumberId`.

### 0D0. Durable purchase recovery (M8.1-C5 / M8.1-C6 / M8.1-C6.1)

Admin/user number purchases persist a `TelnyxNumberPurchaseOperation` and enter `provider_submitting` **before** Telnyx `numberOrders.create`.

- `telnyxOrderId` is stored in its **own** field immediately after provider acceptance.
- `telnyxPhoneNumberResourceId` stores only a C4-verified `phone_numbers.id`.
- Uncertain provider submission (`ETIMEDOUT`, missing order id) → `requires_operator_review` — **do not** submit a second order.
- Lease expiry while `provider_submitting` must **not** reclaim into another `create`.
- Retry with the same `clientOperationId` resumes the same operation (client IDs are **channel+owner scoped**, not global).
- Without `clientOperationId`, in-flight owner+E.164 coalesces. While the PhoneNumber remains **active**, a completed op returns already-completed (delayed retry). After **explicit release** (or absent row without orphan `phoneNumberDocId`), the next `:gN` is opened via **atomic unique-key upsert** (`openOrCreateNextNoClientGeneration`) — concurrent callers coalesce; unresolved gens are never skipped.
- App inactivity is **not** provider proof; submit claim re-checks active ownership and fail-closes if the number is active.
- Client-scoped keys never auto-mint a generation: a new logical purchase needs a **new** `clientOperationId`.
- Reusing the same `clientOperationId` with a different E.164 (same owner+channel) is a **parameter conflict**.
- Resource-id index migration (non-prod first): see **0D0b** below. The Mongoose model does **not** auto-register `telnyxPhoneNumberResourceId_unique_active_isolation` — the migration CLI is the sole create/drop authority.

### 0D0b. Resource-id unique index migration (M8.1-C6.3 / C6.4 verified)

**Target index** `telnyxPhoneNumberResourceId_unique_active_isolation`:

```
partialFilterExpression: {
  telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
  status: { $in: [
    "submitting", "provider_submitting", "provider_order_accepted",
    "awaiting_phone_number_resource", "phone_number_resource_verified",
    "failed_retryable", "requires_operator_review"
  ] }
}
```

**Do not use `$ne`** — MongoDB partial indexes reject `$ne`/`$not` (CannotCreateIndex). Empty string is excluded (`$gt: ""`). Null/missing are excluded. Whitespace-only values are **migration blockers** (manual null remediation; no auto-rewrite).

**Safe sequence**

1. Backup Mongo; verify DB identity (`describeMongoUriIdentity` / `M81_EXPECTED_DB_NAME`).
2. Deploy application code that **omits** schema registration of the new unique index (C6.3+) so autoIndex cannot race.
3. Keep serving with the **old** sparse unique index until migration completes.
4. Non-prod dry-run: `node scripts/m81PurchaseResourceIdIndexMigrate.mjs`
5. Resolve `active_duplicate_resource_ids` blockers manually; review `invalidResourceIds` warnings.
6. Non-prod: `--apply-create --confirm` → verify new index definition from MongoDB.
7. Non-prod: `--apply-create --apply-drop-old --confirm` only after verification.
8. Repeat dry-run → create → verify → drop-old on production only with `M81_ALLOW_NONLOCAL_INDEX_MIGRATE=1` and matching expected DB name.
9. Post-check: new index present with exact partial filter; old index absent; unrelated indexes untouched.

**Rollback:** if create/verify fails, old index is left intact — continue on old index; fix blockers; re-run. Do not drop the old index until the new one is verified.

**Do not** deploy purchase code that *depends* on the new partial semantics for empty-string exclusion until the new index exists in that environment.

**Transition windows (C6.4):**

| Window | Constraints | Purchase behavior |
|---|---|---|
| Pre-migration (old sparse unique only) | Same non-null resource id cannot appear twice (including across completed gens) | Legitimate `:gN` repurchase with same provider id may hit old unique — fail closed / operator |
| Both indexes present | Old sparse + new partial both enforce | Strictest of both — still fail closed on historical+active same id |
| Post drop-old | New partial only | Completed+active same id allowed; empty excluded; whitespace still indexed by `$gt:""` |

Whitespace-only IDs are **migration blockers** until manually set to null after confirming they are not genuine provider ids.

Isolated verification helper (local mongod only):

```bash
cd backend
node scripts/m81c64RunIsolatedMongoTests.mjs
```

Operator CLI (list is read-only; recover retrieves only — never creates orders):

```bash
cd backend
node scripts/m81NumberPurchaseRecover.mjs --list
node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm
# After Mission Control reconciliation of requires_operator_review:
node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm --allow-operator-review
```

**Limitation:** Telnyx `numberOrders.create` is not treated as idempotent. Exactly-once requires local durable tracking + operator reconciliation when the create outcome is uncertain.

### 0D1. Future write integrity (M8.1-C4)

`PhoneNumber.telnyxPhoneNumberId` must store Telnyx **`phone_numbers.id` only**.

- Purchase / admin assign / admin buy reject order.id and E.164 fallbacks.
- If a verified phone-number resource id is not yet available after order settlement, the API returns `telnyx_phone_number_id_pending` (recoverable) and does **not** mark the number active with an ambiguous id.
- Existing C3 mismatches and app-only rows are **not** auto-repaired by C4.

### 0D. App-only / mismatch reconciliation (M8.1-C3)

- **App-only** (`app_only_missing_from_provider`): classification stays `unknown` unless application evidence proves a bad resource id (e.g. E.164 stored as `telnyxPhoneNumberId`). Do **not** infer Telnyx-unassigned.
- Operator evidence for unresolved app-only: Mission Control search by E.164 under this API key; other accounts/subaccounts; release history; compare live `phone_numbers.id` to Mongo.
- **Resource-id mismatch**: E.164 present on both sides but Mongo `telnyxPhoneNumberId` ≠ provider id. Treat as stale/incorrect app field or historical order-id storage artifact. **Blocks canary and migration** for that DID until manually reconciled.

### 0E. Canary owner credential provisioning plan (do **not** execute in production from this doc)

Per-user credentials already exist via `ensureUserTelephonyCredential` / `mintLoginTokenForUser` (lazy on `GET /api/webrtc/token`). **Do not add a second provisioner.**

Controlled canary-owner workflow (future ops window):

1. Confirm active `PhoneNumber` ownership for the Call Control canary DID (app id + owner unambiguous).
2. Confirm provider assignment is `call_control` via inventory GET/snapshot (not env alone).
3. Confirm no resource-id mismatch for that DID.
4. Authenticate as the **owner** (or use an approved admin-assisted path that still calls `ensureUserTelephonyCredential(ownerUserId)` only).
5. Invoke existing provision path once (owner `GET /api/webrtc/token` with valid subscription) — idempotent; uses `TELNYX_CONNECTION_ID` as parent Credential Connection.
6. Verify `UserTelephonyCredential.status=ready`, `telnyxCredentialId` present, `sipUsername` matches `gencred…`.
7. Mint token via existing service; confirm response has **no** `sipPassword` / API key fields.
8. On failure: status `failed` + `lastError`; lock cleared; orphan provider credential deleted on race win (existing service). Retry after lock TTL (`TELNYX_TELEPHONY_PROVISION_LOCK_MS`, default 30s).
9. Retain audit evidence (timestamps, redacted user/DID, credential id suffix) — do not log JWTs or SIP passwords.
10. Re-run inventory/canary preflight; proceed to Stage 1 only if `canary.status=eligible`.

**Inventory/readiness commands must never bulk-provision users.**

## Stage 1 — Sandbox / single-DID canary

**Preflight:** `evaluateCanaryEligibility` / report `canary.status` must be `eligible` **or** ops must first rebind a ready DID to Call Control, then re-run inventory.

1. Select **one** controlled canary DID with known provider assignment.
2. If still on Credential Connection: **ops-only** rebind that single DID to `TELNYX_INBOUND_CONNECTION_ID` (not performed by the app utility).
3. Re-fetch provider inventory; confirm classification `call_control`.
4. Register Tenant A SPA with JWT; register Tenant B SPA with JWT (independent accounts).
5. Place PSTN call to canary DID owned by A.
6. **Pass criteria:**
   - Webhook verifies (C3), ownership resolves to A
   - Call Control answer + transfer to A’s `gencred` only
   - A’s browser rings; B does **not** receive media/INVITE for A’s DID
   - Decline / timeout / caller abandon clean up without incorrect billing
7. Offline/unavailable owner → fail closed (hangup; no shared fan-out)
8. Induce transfer failure; confirm lease/retry does not open shared SIP path
9. Verify provider assignment again after the test
10. Document results (timestamps, call ids, redacted DIDs) before any production batch

## Stage 2 — Staged production rebind

1. Rebind numbers in batches to `TELNYX_INBOUND_CONNECTION_ID` (ops only).
2. After each batch, re-run read-only provider inventory; expect `credential_connection` count → 0 for migrated set.
3. Sample inbound calls and admin delivery diagnostics (`inboundDeliveryStatus=transferred` / `bridged`).
4. Monitor: answer/transfer failures, `credential_not_ready`, webhook 5xx, orphaned legs.

## Stage 3 — Contain shared inbound

1. Confirm inventory: **zero** tenant DIDs remain on shared Credential Connection for inbound.
2. Optionally rotate legacy shared SIP password (invalidates old softphone registrations). **Explicit ops only — not part of app deploy.**
3. Keep Credential Connection for telephony credential parent / outbound as required.
4. Retain post-migration inventory evidence.

## Rollback

| Situation | Safe action | Unsafe action |
|---|---|---|
| Transfer bugs / bad canary | Unset or set `TELNYX_INBOUND_CALL_CONTROL_DELIVERY=false` (**fail-closed hangup / outage**; missing also disables) | Rebind numbers back to shared Credential Connection |
| Need temporary inbound | Fix delivery; keep canary on Call Control only | Shared SIP fan-out “to restore UX” |

**Disabling Call Control delivery is a fail-closed outage response.** It is **not** permission to restore shared Credential Connection inbound routing.

**Rebinding numbers to the shared Credential Connection reintroduces CRITICAL cross-tenant media exposure.** Emergency-only with product acceptance.

## Verification checklist (close M8.1 only when all true)

- [ ] All production tenant DIDs on Call Control inbound app (provider inventory evidence)
- [ ] Zero tenant DIDs on shared Credential Connection inbound
- [ ] Sandbox E2E: A’s call never reaches B under JWT registration + adversarial client with B’s JWT
- [ ] Offline / failed transfer behaviors verified
- [ ] Legacy shared SIP password rotated or proven unused for inbound
- [ ] Monitoring shows stable answer/transfer success rates
- [ ] Evidence retained (inventory timestamps + canary notes)

Until then: **M8.1 remains OPEN / CRITICAL.**

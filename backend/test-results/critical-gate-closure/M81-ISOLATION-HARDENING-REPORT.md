# M8.1 Isolation Boundary Hardening Report

**Date:** 2026-12-02  
**Scope:** Independent verification + repository hardening of HMAC TCP mutation isolation  
**Safety flags unchanged:**

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

**No production/Atlas access. No canary. No live mutation. No deployment.**

---

## 1. Actual process topology

```
┌─────────────────────────────┐         HMAC-TCP (loopback)        ┌──────────────────────────────┐
│ Ordinary app process        │ ─────────────────────────────────► │ Isolation worker process     │
│ M81_MUTATION_ISOLATION_MODE │   signed frame {body, signature}   │ M81_MUTATION_ISOLATION_WORKER=1│
│ = required                  │ ◄───────────────────────────────── │ MODE=worker                  │
│ Must NOT have               │         JSON result                │ Owns M81_MUTATION_MONGO_URI  │
│ M81_MUTATION_MONGO_URI      │                                    │ (preferred) / Mongo write    │
│ Public APIs → IPC only      │                                    │ Executes acquire/renew/…     │
└─────────────────────────────┘                                    └──────────────────────────────┘
```

Default remains `MODE=off` (legacy same-process) until authorized cutover. `off` is **not** a security-safe rollback.

---

## 2. Credential ownership matrix

| Process | May load | Must not load | Write to M8.1 collections |
|---------|----------|---------------|---------------------------|
| Ordinary app (`required`) | App `MONGODB_URI` (ideally read-only for M8.1) | `M81_MUTATION_MONGO_URI` (enforced in code) | Service entrypoints + model write guard **refuse**; raw driver still possible if URI has write grants |
| Worker | `M81_MUTATION_MONGO_URI` preferred, else `MONGODB_URI` | — | Intended privileged writer |
| Shared unrestricted `MONGODB_URI` on both | Residual **CRITICAL** | Ops must separate Mongo roles | **Blocks canCloseM81** |

`assertAppProcessCredentialBoundary` fails closed if the app holds `M81_MUTATION_MONGO_URI` under `required`.

---

## 3. Ordinary application privileges (required mode)

**Refused by repository controls:**

- `acquire/renew/release/invalidateCanaryReservation` → IPC only; worker down/timeout/secret missing → fail closed; **no same-process fallback**
- Mongoose model write guard → `m81_isolation_required_model_write_refused`

**Still possible if app Mongo user retains write grants (ops gap):**

- `mongoose.connection.db.collection(...).updateOne/bulkWrite/...`
- Native aggregate `$merge`/`$out`, DDL, etc.

Therefore: **TCP isolation ≠ credential isolation.** M8.1 remains **CRITICAL / OPEN**.

---

## 4. Worker privileges

- Binds loopback by default; non-loopback requires `M81_ISOLATION_ALLOW_NON_LOOPBACK=1`
- Frame size capped (`64 KiB`)
- Durable replay store (JSONL) survives worker restart
- Atlas/cloud URI refused unless `M81_MUTATION_ALLOW_ATLAS=1` **and** endpoint fingerprint matches (future authorized deploy; not used in this mission)

---

## 5. Mutation-path inventory

| Entry | Routed in `required`? |
|-------|------------------------|
| `acquireCanaryReservation` | Yes (`routePublicM81Mutation`) |
| `renewCanaryReservation` | Yes |
| `releaseCanaryReservation` | Yes |
| `invalidateCanaryReservation` | Yes |
| Model hooks on reservation schemas | Refuse when required + non-worker |
| Raw `db.collection` | **Not blocked by JS** (credential residual) |

No `reclaim` public export found.

---

## 6. HMAC protocol review (post-hardening)

| Property | Status |
|----------|--------|
| Secret ≥32 chars, reject trivial repeats | Yes |
| Constant-time compare | Yes |
| Deep canonical JSON | Yes (`stableStringify`) |
| Timestamp skew window | Yes (60s) |
| Nonce + replay (memory + durable file) | Yes |
| Frame size limit | Yes |
| Operation allowlist | Yes |
| Actor identity | HMAC ≠ authorization; worker requires attestation + **JWT actor proof** for HTTP admin; strips client `allowedActions`/`adminRoles` expansions |
| Internal service over IPC | Forbidden |
| Reserved actors over IPC | Forbidden |
| Loopback bind default | Yes |

**Important distinction:** Channel HMAC authenticates app↔worker. Actor authorization is separately verified (`actorAttestation.js`).

---

## 7. Atlas compatibility findings

Hard refuse of `mongodb+srv` / `*.mongodb.net` was a **dev safety guard**, not a topology impossibility.

**Redesign:** Atlas allowed only with explicit dual gate:

1. `M81_MUTATION_ALLOW_ATLAS=1`
2. `M81_MUTATION_EXPLICIT_ENDPOINT_FINGERPRINT` = sha256(host/path without credentials)

Local/disposable tests never set these. This mission contacted **no** Atlas/production endpoint.

---

## 8. Bypass attempts and results

| Attempt | Result |
|---------|--------|
| Required mode + no worker | `isolation_worker_unavailable` / timeout — fail closed |
| Required mode + short/missing secret | Fail closed |
| App holds `M81_MUTATION_MONGO_URI` | Fail closed |
| Bad HMAC / tampered payload | `signature_mismatch` |
| Skewed timestamp | `timestamp_skew` |
| Replay after durable reload | `replay_detected` |
| HTTP attestation without JWT | `actor_proof_jwt_required` |
| JWT subject mismatch | `actor_proof_subject_mismatch` |
| Client privilege expansion | Stripped / ignored |
| Model write in app under required | Refused |
| Oversized frame | `frame_too_large` |
| Raw Mongo with shared write URI | **Still possible** — OPEN residual |

---

## 9. Changed files

- `src/services/m81MutationIsolation/credentials.js` (new)
- `src/services/m81MutationIsolation/actorAttestation.js` (new)
- `src/services/m81MutationIsolation/crypto.js` (stable canonicalize + secret entropy)
- `src/services/m81MutationIsolation/replayGuard.js` (durable store)
- `src/services/m81MutationIsolation/serverHandler.js` (attestation + frame limit)
- `src/services/m81MutationIsolation/routePublicMutation.js` (credential boundary, no fallback)
- `src/services/m81MutationIsolation/processGate.js` (production guard, residuals)
- `src/services/m81MutationIsolation/client.js` (`actorProofJwt`)
- `src/services/m81MutationIsolation/index.js`
- `src/services/m81CanaryReservationModelWriteGuard.js`
- `scripts/m81MutationIsolationWorker.mjs`
- `test/m81MutationIsolation.hardening.adversarial.test.js`
- `.env.example`

---

## 10. Exact tests and exit codes

| Pack | Pass | Fail | Exit | Log |
|------|-----:|-----:|------|-----|
| Hardening + prior boundary | **28** | **0** | **0** | `m81-hardening-tests.log` |

Initial failure: boundary residual string drift → fixed; rerun EXIT=0.

---

## 11. Remaining architectural / operator blockers

1. Provision **distinct Mongo roles**: app read-only (or no) on M8.1 collections; worker least-privilege write.
2. Deploy worker with `M81_MUTATION_MONGO_URI` only on worker host.
3. Set app `M81_MUTATION_ISOLATION_MODE=required` + HMAC secret; optionally `M81_ISOLATION_ENFORCE_PRODUCTION_GUARD=1`.
4. Wire HTTP control plane to pass `actorProofJwt` (admin JWT) on isolated mutations.
5. Independent ops review + staging soak.
6. Canary still forbidden.

---

## 12. Safe recovery procedure (NOT “set mode=off”)

1. **Stop accepting privileged mutations** — keep `MODE=required` (fail closed if worker down).
2. Restore worker process / credentials / loopback listener / replay store.
3. Verify health RPC + non-destructive checks.
4. Resume traffic.
5. **Emergency only:** `M81_ISOLATION_ALLOW_LEGACY_OFF=1` with `M81_ISOLATION_ENFORCE_PRODUCTION_GUARD=1` present — must be ticketed, time-bounded, and treated as reopening CRITICAL same-process risk. Never silent fallback.

Describing rollback as “set mode=off” is **rejected** as a security-safe recovery.

---

## 13. Explicit M8.1 closure decision

**M8.1 is NOT closed.**

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

**Status: CRITICAL / OPEN**

Rationale: repository now enforces process routing, attestation proof, credential-env separation for the dedicated mutation URI, and fail-closed behavior — but **shared write-capable `MONGODB_URI` in the app process** (and raw driver access) remains until ops completes role separation and authorized activation. Local tests do not constitute production proof.

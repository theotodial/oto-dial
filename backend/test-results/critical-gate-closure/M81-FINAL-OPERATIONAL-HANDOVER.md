# M8.1 Final Operational Handover

**Date:** 2026-12-02  
**Mission:** Final repository validation & operational handover  
**Audience:** Engineer / DB operator who has not followed prior remediation chats  

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

**M8.1 remains CRITICAL / OPEN until authorized operational verification.**

---

## Executive verdict

Repository-level M8.1 isolation + Mongo privilege boundary controls are **implemented, wired, and locally verified**. Two concrete defects found during this final validation were **fixed and regression-tested** (HTTP actor proof wiring; durable replay fail-closed; plus IPC deployment-binding mint on worker reseal; production MODE=off no longer silent).

**Recommendation: STOP M8.1 code remediation.** Move to authorized infrastructure work (credential provisioning, required-mode cutover evidence, independent operator sign-off). Do not open another D-series coding cycle unless a new reproducible repository defect appears.

---

## 7.1 Final architecture

```
┌──────────────────────────────┐     HMAC-TCP (loopback)      ┌────────────────────────────────┐
│ Ordinary app process         │ ───────────────────────────► │ Isolation worker process       │
│ MODE=required                │   signed {body,signature}    │ WORKER=1 / MODE=worker         │
│ MONGODB_URI = app identity   │ ◄─────────────────────────── │ M81_MUTATION_MONGO_URI=worker  │
│ NO M81_MUTATION_MONGO_URI    │         JSON result          │ Privilege gate before listen   │
│ Privilege gate on connect +  │                              │ Per-request gate + HMAC/replay │
│ reconnect + mutation route   │                              │ JWT actor proof + local deploy │
│ Model write guard refuses    │                              │ binding mint → Mongo mutate    │
│ in-process writes            │                              │ journal + audit (TX)           │
└──────────────────────────────┘                              └────────────────────────────────┘
         │                                                                  │
         │ read-only on protected M8.1 colls                                │ least-privilege write
         ▼                                                                  ▼
                    MongoDB (auth) — distinct users/roles
```

**Credential boundary:** app user cannot mutate protected collections; worker user is collection-scoped only. HMAC proves channel integrity; JWT proves actor; Mongo roles prove data authz.

**Default MODE remains `off` in non-production** for local legacy boot. **Production forbids MODE=off by default** (`assertProductionIsolationDeploymentGuard` wired into `config/db.js` and worker startup). Emergency only: `M81_ISOLATION_ALLOW_LEGACY_OFF=1` or temporary `M81_ISOLATION_ENFORCE_PRODUCTION_GUARD=0` (documented, not security-safe).

**HTTP mutation router** remains intentionally unmounted (`M81_HTTP_MUTATION_ROUTER_MOUNTED=false`). Library path `executeAuthorizedHttpReservationMutation` now forwards `actorProofJwt` for when an authorized deploy mounts the router.

---

## 7.2 Exact MongoDB permission matrix

### Protected collections (canonical)

| Collection | Purpose |
|------------|---------|
| `m81canaryreservations` | Lease / fencing / ownership |
| `m81canaryreservationoperations` | Operation journal / idempotency |
| `m81canaryreservationaudits` | Append-only audit |
| `m81_canary_reservation_audit_chain_tips` | Audit chain tip (native) |

Aliases such as `m81_canary_reservation` are also treated as protected by the privilege verifier.

### Application identity (`otodial_m81_app_reader`)

Per protected collection: `find`, `listIndexes`, `collStats`, `dbHash`, `changeStream`.

**Prohibited** on protected (including via db/cluster wildcards): `insert`, `update`, `remove`, `createIndex`, `dropIndex`, `createCollection`, `dropCollection`, `collMod`, `bypassDocumentValidation`, and unknown mutation-class actions.

May hold unrelated collection writes via separate privileges.

### Worker identity (`otodial_m81_mutation_worker`)

Per protected collection: `find`, `insert`, `update`, `remove`, `createIndex`, `createCollection`, `dropIndex`, `listIndexes`.

**Prohibited:** `dropDatabase`, user/role admin, cluster admin, database-wide `readWrite`.

Builders: `src/services/m81MutationIsolation/roleDefinitions.js`.

---

## 7.3 Credential provisioning procedure

1. Generate passwords/secrets **out of band** (secret manager). Never commit them; never log URIs with credentials.
2. On the target MongoDB (authorized environment only), create roles/users using `buildM81RoleProvisioningCommands({ dbName, appPassword, workerPassword, appUnrelatedWriteCollections })` as a template — adapt to Atlas custom roles if needed.
3. Store:
   - App secret → `MONGODB_URI` (app user only)
   - Worker secret → `M81_MUTATION_MONGO_URI` (worker user only)
   - Shared HMAC → `M81_MUTATION_ISOLATION_HMAC_SECRET` (≥32 chars, non-trivial) in both processes
4. Confirm app process env does **not** contain `M81_MUTATION_MONGO_URI`.
5. Verify with authenticated `connectionStatus: 1, showPrivileges: true` (or start processes and rely on fail-closed verifier).

Do **not** provision from this repository against production/Atlas without separate authorization.

Ops guide: `docs/M81-MONGODB-PRIVILEGE-BOUNDARY-OPS.md`.

---

## 7.4 Required-mode activation procedure (ordered)

1. **Prepare Mongo roles/users** (section 7.3). Indexes for M8.1 collections may be built by worker on first use (`createIndex`/`createCollection` granted) or pre-built by an ops admin identity (preferred for prod).
2. **Prepare worker env:** `M81_MUTATION_ISOLATION_WORKER=1`, `M81_MUTATION_ISOLATION_MODE=worker` (or defaulted by script), `M81_MUTATION_MONGO_URI`, `M81_MUTATION_ISOLATION_HMAC_SECRET`, `JWT_SECRET` (same as app for actor proof), optional `M81_ISOLATION_REPLAY_STORE_PATH`.
3. **Start worker** (`node scripts/m81MutationIsolationWorker.mjs`). It exits non-zero if Mongo connect, privilege verification, durable replay store, or production guard fails.
4. **Confirm worker** listens on loopback (default `127.0.0.1:27181`) and IPC `health` succeeds.
5. **Prepare app env:** `MONGODB_URI` (app user), **no** `M81_MUTATION_MONGO_URI`, HMAC secret, worker host/port, `M81_MUTATION_ISOLATION_MODE=required`, `NODE_ENV=production` when applicable.
6. **Start/restart app.** `connectDB` runs production isolation guard + privilege verification before treating Mongo as ready.
7. **Confirm readiness:** `/api/health/status` shows `m81PrivilegeBoundary.ok=true` (reason codes only; no privilege dumps). Production readiness treats failed privilege boundary as critical.
8. **Confirm fail-closed:** stop worker → mutation calls fail with worker unavailable/timeout; **no** same-process mutation. Restart worker → resume.
9. **Never** open a `MODE=off` window to “unbreak” traffic.

---

## 7.5 Verification evidence checklist

Retain (redacted) evidence packets — **never** store passwords, full credential URIs, or raw privilege documents with secrets:

- [ ] App user identity + role name(s)
- [ ] Worker user identity + role name(s)
- [ ] `connectionStatus.showPrivileges` summary: app has `find` only on protected; worker has required actions; no db-wide write for either beyond design
- [ ] App process env attestation: `MODE=required`, mutation URI absent
- [ ] Worker process env attestation: worker flag + dedicated URI present
- [ ] Worker listen/health success log (no secrets)
- [ ] App readiness: `m81PrivilegeBoundary.ok`
- [ ] Reconnect test note (disconnect/reconnect → gate re-verified)
- [ ] Local disposable suite results (commands below)
- [ ] Independent operator sign-off name/date

---

## 7.6 Recovery procedure (worker failure)

1. Keep `M81_MUTATION_ISOLATION_MODE=required`.
2. Privileged mutations fail closed; do **not** set `MODE=off`.
3. Restore worker process / network / Mongo worker credential.
4. Confirm privilege gate + IPC health.
5. Clients with indeterminate outcomes must **reconcile with the same operationId** (existing journal/idempotency contract). Do not mint a new operationId for uncertain retries.

`MODE=off` is **not** a safe rollback.

---

## 7.7 Outstanding blockers

### A. Repository defects

| Item | Status |
|------|--------|
| HTTP path missing `actorProofJwt` under required IPC | **Fixed** this mission |
| Durable replay store fail-open to memory | **Fixed** this mission |
| Worker reseal dropped `deploymentBinding` | **Fixed** this mission (worker mints local binding) |
| Generic `admin` JWT widened to reservation role | **Fixed** this mission |
| Production MODE=off silent default | **Fixed** this mission (prod enforces by default; wired at connect/worker) |
| HTTP mutation router unmounted | **Intentional** — mount only under authorized activation; not a coding defect |
| Health IPC empty-nonce replay collision | **Fixed** post-review (health skips replay claim) |

### B. Operational tasks (authorized infrastructure)

1. Provision distinct least-privilege Mongo identities in the target environment.
2. Load secrets into app/worker secret stores.
3. Activate required mode using section 7.4 without a legacy window.
4. Retain section 7.5 evidence + independent sign-off.
5. Optionally mount HTTP router behind `authenticateUser` + `requireAdmin` when product requires it.

### C. Risks not fully eliminable by repository code

- Compromised host/OS with a write-capable credential.
- TOCTOU between privilege verify and a later op (reconnect revalidation reduces window).
- Mongo topologies that strip `showPrivileges` → gate stays fail-closed (cannot invent weaker check).
- Operator intentionally setting emergency legacy-off flags.

---

## 7.8 Closure decision

| Layer | Status |
|-------|--------|
| Repository implementation + local disposable verification | **Complete** for planned M8.1 coding work |
| Production / Atlas privilege separation | **Not done** (requires authorized ops) |
| Canary execution | **Forbidden** (`canaryExecutionAllowed=false`) |
| `canCloseM81` | **false** until operational verification |

**Stop coding M8.1.** Proceed to the next project phase / authorized operational verification when infrastructure access exists.

---

## Implementation inventory (Phase 1)

| Component | Path | Runtime-wired? |
|-----------|------|----------------|
| Isolation package | `src/services/m81MutationIsolation/*` | Yes |
| Public mutation routing | `m81CanaryReservationService` → `routePublicMutation` | Yes |
| Worker | `scripts/m81MutationIsolationWorker.mjs` | Yes |
| App connect + privilege | `config/db.js` | Yes |
| Health projection | `index.js` `/api/health/status` | Yes |
| Production readiness | `productionReadinessService.js` | Yes |
| Role builders | `roleDefinitions.js` | Template (not auto-applied to Atlas) |
| Model write guard | `m81CanaryReservationModelWriteGuard.js` | Yes |
| HTTP control library | `m81CanaryReservationHttpControl.js` | Library only (router unmounted) |

### MongoDB connection inventory

| Connection | Process | Credential | Protected access | Privilege gate | Result |
|------------|---------|------------|------------------|----------------|--------|
| `mongoose.connection` via `connectDB` | App | `MONGODB_URI` | Yes (models + native tip reads) | Yes (required mode) | Primary gated path |
| `MONGODB_URI_DIRECT` fallback | App | Alternate URI → same default connection | Yes if used | Verified after successful connect | Sequential fallback, not concurrent second pool |
| Worker `mongoose.connect(M81_MUTATION_MONGO_URI)` | Worker | Worker URI | Yes (mutations) | Yes before listen + per request | Primary worker path |
| `mongoose.createConnection` in `src/` | — | — | — | — | **None found** |
| Disposable test `MongoClient`s | Test/scripts only | Ephemeral | Test-only | N/A | Not production runtime |
| Ops CLIs (`m81CanaryReservation.mjs`, etc.) | Operator scripts | Operator-supplied `MONGODB_URI` | Possible | Not app runtime | Keep out of prod app; use least-privilege ops users |

When the app identity is correctly provisioned, native handles on the same mongoose connection **cannot** mutate protected collections (Mongo authz). That is the hard boundary.

---

## Defects fixed in this mission

1. **HTTP → IPC missing actor proof** — `resolveHttpActorProofJwt` + pass-through in `executeAuthorizedHttpReservationMutation`.
2. **Durable replay fail-open** — configure/append failures fail closed; worker exits if store unavailable.
3. **Worker reseal omitted deployment binding** — worker mints local `deploymentBinding` before seal; scopes `allowedActions` to the IPC action.
4. **JWT role widening** — require `m81_canary_reservation` in proof; no inject from generic admin.
5. **Silent production MODE=off** — production enforces isolation mode by default; wired into `connectDB` + worker.

---

## Tests executed (exact)

> Targeted suites only — **not** a claim of full-backend green.

| Command | Tests | Pass | Fail | Exit |
|---------|-------|------|------|------|
| `node --test test/m81PrivilegeBoundary.unit.test.js` | 22 | 22 | 0 | **0** |
| `node scripts/m81PrivilegeBoundary.runDisposableAuthTests.mjs` | 22 + 17 | 39 | 0 | **0** |
| `node --test test/m81MutationIsolation.hardening.adversarial.test.js` | 25 | 25 | 0 | **0** |
| `node --test test/m81MutationIsolation.boundary.test.js` | 8 | 8 | 0 | **0** |
| Combined isolation suites | 33 | 33 | 0 | **0** |
| `node --test test/m81CanaryReservation.m81d2.test.js … m81d37 … d79` | 61 | 61 | 0 | **0** |

Disposable auth RS adversarial cases 1–16 + negative metadata: **PASS** (prior run this session, exit 0).

Replica-set concurrency/integration suites that require long disposable RS runners were **not** fully re-executed in this mission; prior M8.1 D-series evidence remains on disk under `test-results/`. Do not treat them as re-proven in this handover run.

---

## Changed files (this mission)

- `src/services/m81CanaryReservationHttpControl.js`
- `src/services/m81MutationIsolation/replayGuard.js`
- `src/services/m81MutationIsolation/serverHandler.js`
- `src/services/m81MutationIsolation/actorAttestation.js`
- `src/services/m81MutationIsolation/processGate.js`
- `src/services/m81MutationIsolation/index.js`
- `scripts/m81MutationIsolationWorker.mjs`
- `config/db.js`
- `test/m81MutationIsolation.hardening.adversarial.test.js`
- `test-results/critical-gate-closure/M81-FINAL-OPERATIONAL-HANDOVER.md` (this document)

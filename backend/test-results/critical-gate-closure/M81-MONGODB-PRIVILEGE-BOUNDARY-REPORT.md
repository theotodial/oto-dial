# M8.1 MongoDB Privilege Boundary Report

**Date:** 2026-12-02  
**Scope:** Repository-level effective MongoDB privilege verification + disposable auth RS adversarial proof  
**No production/Atlas access. No role creation on production. No canary. No deploy.**

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

**M8.1 status: CRITICAL / OPEN**

---

## 1. Actual protected collection inventory

Resolved from live Mongoose `Model.collection.name` and the tip constant in `m81CanaryReservationAuditIntegrity.js`:

| Collection | Source | Worker ops (actual) | App ops (actual) |
|------------|--------|---------------------|------------------|
| `m81canaryreservations` | `M81CanaryReservation` | `findOneAndUpdate`, `updateOne`, create/bootstrap, `createCollection`/`syncIndexes` | `findOne` (ownership, reconcile, JIT reads) |
| `m81canaryreservationoperations` | `M81CanaryReservationOperation` | `create`/`updateOne`/`updateMany` journal, indexes | `findOne` (reconcile) |
| `m81canaryreservationaudits` | `M81CanaryReservationAudit` | append `create`, integrity `find`/`countDocuments`, indexes | `find`/`findOne`/`countDocuments` |
| `m81_canary_reservation_audit_chain_tips` | native tip module | `insertOne`/`updateOne`/`findOne`/`createIndex` | `findOne` (integrity) |

**Indirect write surfaces:** multi-doc transactions, `bulkWrite`/`updateMany`/`deleteMany`, aggregate `$merge`/`$out`, `syncIndexes` DDL, native tip writes.

Aliases from historical docs/tests (`m81_canary_reservation`, etc.) are also treated as protected for privilege evaluation.

Inventory module: `src/services/m81MutationIsolation/protectedResources.js`.

---

## 2. Effective privilege evaluation design

- Probe: authenticated `connectionStatus: 1, showPrivileges: true` on the live connection (includes inherited role expansions).
- **Not** used as proof: env var names, URI string compares, role-name assumptions, Mongoose hooks.
- Resource scope classifier handles: collection-specific, database-wide (`collection: ""` / `*`), cluster / `anyResource`.
- Application profile: reject any mutation/admin/unknown action that touches protected resources **including via broader scopes**; require `find` on canonical collections.
- Worker profile: require collection-scoped `find|insert|update|remove|createIndex|createCollection` on each protected collection; reject db-wide/cluster mutation grants and user/cluster admin actions.
- Fail closed on: no authenticated user, missing/empty/malformed privilege metadata, stripped `showPrivileges`, command failure.

Core: `privilegeVerifier.js`, `privilegeActions.js`, lifecycle `privilegeGate.js`.

**Topology limitation:** if a deployment strips `authenticatedUserPrivileges` from `connectionStatus`, the gate stays closed — no weaker substitute is invented.

---

## 3. Exact application and worker permission matrices

### Application (`otodial_m81_app_reader`)

Per protected collection: `find`, `listIndexes`, `collStats`, `dbHash`, `changeStream`.

Must **not** have on protected (or via db/cluster wildcard): `insert`, `update`, `remove`, `createIndex`, `dropIndex`, `createCollection`, `dropCollection`, `collMod`, `bypassDocumentValidation`, etc.

May retain unrelated collection writes (e.g. `users`) via separate privileges.

### Worker (`otodial_m81_mutation_worker`)

Per protected collection: `find`, `insert`, `update`, `remove`, `createIndex`, `createCollection`, plus allowed `dropIndex`, `listIndexes`.

Must **not** have: `dropDatabase`, user/role admin, `clusterAdmin`/`dbAdminAnyDatabase`, database-wide `readWrite`.

Builders: `roleDefinitions.js` → `buildM81RoleProvisioningCommands`.

---

## 4. Role definitions / deployment instructions

- Code: `src/services/m81MutationIsolation/roleDefinitions.js`
- Ops guide: `docs/M81-MONGODB-PRIVILEGE-BOUNDARY-OPS.md`

Provisioning order: app role → worker role → app user → worker user → verify `connectionStatus` → start worker → set app `MODE=required` (never open a `MODE=off` window).

---

## 5. Files changed

| Path | Change |
|------|--------|
| `src/services/m81MutationIsolation/protectedResources.js` | inventory |
| `src/services/m81MutationIsolation/privilegeActions.js` | action classification |
| `src/services/m81MutationIsolation/privilegeVerifier.js` | effective privilege eval |
| `src/services/m81MutationIsolation/privilegeGate.js` | startup/reconnect gate |
| `src/services/m81MutationIsolation/roleDefinitions.js` | role/user command builders |
| `src/services/m81MutationIsolation/constants.js` | canonical protected names |
| `src/services/m81MutationIsolation/processGate.js` | privilege gate in readiness |
| `src/services/m81MutationIsolation/routePublicMutation.js` | refuse when gate not ready; no fallback |
| `src/services/m81MutationIsolation/credentials.js` | residual wording |
| `src/services/m81MutationIsolation/index.js` | exports |
| `scripts/m81MutationIsolationWorker.mjs` | connect + privilege verify before listen; per-request gate |
| `config/db.js` | verify on connect; reconnect hooks |
| `index.js` | `/api/health/status` privilege projection |
| `src/services/productionReadinessService.js` | required-mode privilege critical |
| `docs/M81-MONGODB-PRIVILEGE-BOUNDARY-OPS.md` | ops/recovery |
| `scripts/m81PrivilegeBoundary.runDisposableAuthTests.mjs` | disposable auth RS runner |
| `test/m81PrivilegeBoundary.unit.test.js` | pure eval tests |
| `test/m81PrivilegeBoundary.adversarial.authrs.test.js` | real Mongo adversarial |
| `test/m81MutationIsolation.*.test.js` | gate helpers for IPC suites |

---

## 6. Disposable replica-set configuration

- Binary: local `.tmp-mongod` MongoDB 7.0.14
- Two-phase boot: replSet init without auth → create root → restart `--auth --keyFile`
- Single-node RS `m81privrs` on loopback ephemeral port
- DB `otodial_m81_priv` with app/worker/bad-worker/broad-app users
- Ephemeral dbpath under OS temp; destroyed after run

---

## 7. Exact test commands, counts, exit codes

```bash
node --test --test-concurrency=1 --test-timeout=60000 test/m81PrivilegeBoundary.unit.test.js
# EXIT 0 — tests 22, pass 22, fail 0

node scripts/m81PrivilegeBoundary.runDisposableAuthTests.mjs
# EXIT 0
# unit: 22 pass / 0 fail
# adversarial: 17 pass / 0 fail (tests 1–16 + negative malformed metadata)
# Final JSON: {"ok":true,"unitExit":0,"adversarialExit":0,"canCloseM81":false,...}

node --test test/m81MutationIsolation.hardening.adversarial.test.js test/m81MutationIsolation.boundary.test.js
# regression (isolation suites updated for privilege gate)
```

---

## 8. Negative and adversarial results

| # | Case | Result |
|---|------|--------|
| 1 | App protected reads | PASS |
| 2 | App insert denied | PASS |
| 3 | App update/delete denied | PASS |
| 4 | Native driver bypass denied | PASS |
| 5 | bulkWrite denied | PASS |
| 6 | `$merge`/`$out` denied | PASS |
| 7 | DDL/index admin denied | PASS |
| 8 | Broad `readWrite` detected | PASS |
| 9 | Inherited/expanded privileges OK for correct app | PASS |
| 10 | Worker legitimate mutations | PASS |
| 11 | Worker admin ops denied | PASS |
| 12 | Missing metadata fail-closed | PASS |
| 13 | Reconnect revalidation | PASS |
| 14 | Bad worker startup refused | PASS |
| 15 | Broad app readiness refused | PASS |
| 16 | No app-side fallback | PASS |
| − | Stripped showPrivileges fail-closed | PASS |

Unit suite additionally covers malformed resources/actions, wildcard rejection, worker missing actions, and gate lifecycle.

---

## 9. Remaining limitations

- Production/Atlas identities are **not** provisioned or verified in this mission.
- Default `M81_MUTATION_ISOLATION_MODE=off` still exists for legacy boot; `off` is **not** a safe rollback.
- Privilege verification is only as strong as MongoDB’s `connectionStatus.showPrivileges` exposure.
- TOCTOU residual: credentials could be changed server-side between verify and a later operation; reconnect revalidation + fail-closed gate reduce but do not eliminate that class of race.
- OS/process compromise with a write-capable credential still bypasses JS controls (hence credential separation remains mandatory).
- Secondary Mongo clients created outside the verified mongoose connection are not automatically inventoried; worker/app are expected to use the gated primary URI.

---

## 10. Does the repository prevent ordinary app credentials from mutating protected M8.1 resources when correctly provisioned?

**Yes, at the repository + MongoDB-authz layer when identities match the least-privilege roles:**

- Effective privilege verifier rejects app identities with protected mutation rights (including wildcards).
- Required-mode startup/readiness/worker listen fail closed if verification fails.
- Disposable auth RS proved native driver / bulk / `$merge` / `$out` / DDL denials for the app role.

This is **not** production closure.

---

## 11. Operational evidence still required before M8.1 can close

1. Distinct least-privilege identities actually provisioned in the authorized target environment.
2. Independent effective-privilege verification with those identities (authorized operators).
3. Isolation worker + app cutover to `MODE=required` without a legacy window, with recorded evidence.
4. Canary execution remains separately gated (`canaryExecutionAllowed = false` until authorized).
5. Signed operational verification packet → only then reconsider `operationallyVerified` / `canCloseM81`.

Until then:

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

---

## Independent security review (section 7)

| Concern | Assessment |
|---------|------------|
| Inherited / wildcard escalation | Evaluated via expanded privileges + scope classifier; covered by tests 8–9 |
| Stale verification after reconnect | Gate marked stale on disconnect; reverify on reconnect |
| TOCTOU | Residual documented; fail-closed + reconnect hooks |
| Unverified secondary connections | Residual; primary connection gated |
| Native handles outside verified conn | Same residual; Mongo roles are the hard boundary when provisioned |
| Worker startup races | Worker verifies before `listen`; requests check gate |
| Health false positives | Required mode reports degraded when gate not ok; no privilege dumps |
| Privilege leakage in logs | Only reason codes / action name samples (capped) |
| TX/fencing compatibility | No weakening of HMAC, attestation, replay, fencing, or TX fail-closed |

**Blocker to closure:** authorized environment credential separation + independent operational verification (not a repository gap in the verifier itself).

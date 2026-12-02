# M8.1 Final End-to-End Acceptance

**Date:** 2026-12-02  
**Mission:** Final end-to-end proof & repository preservation  

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

**HTTP mutation router remains unmounted.** No production/Atlas/canary/live Stripe-Telnyx actions were performed.

---

## 1. Branch, HEAD, preservation commit, working-tree status

| Field | Value |
|-------|-------|
| Baseline branch (pre-preservation) | `main` |
| Baseline HEAD | `e3556cff593afc2f182519d8291355f0b4770aba` (2026-07-03) |
| Preservation branch | `preserve/m81-final-e2e-acceptance` |
| Preservation commit | `bd94bcc83acec04200ecdfec9a7948c29897f52e` |
| Working tree at proof time | Dirty — large unrelated modified/untracked set; M8.1 stack was largely untracked vs HEAD |

### Working-tree vs reconciliation

Current working-tree M8.1 isolation / privilege / reservation implementation matches `M81-FINAL-REPORT-RECONCILIATION.md`: disputed source defects are fixed in tree; focused isolation suites 34/34. This acceptance adds **executed** required-mode disposable auth-RS proof and preserves that tree on a dedicated branch without mixing unrelated dirty files.

### §1b Preservation commit record

| Field | Value |
|-------|-------|
| Commit hash | `bd94bcc83acec04200ecdfec9a7948c29897f52e` |
| Included file count | 149 |
| Exact file list | `git show --name-only --pretty=format: bd94bcc83acec04200ecdfec9a7948c29897f52e` |

Mixed tracked files (`db.js`, `index.js`, `productionReadinessService.js`, `package.json`, `loadEnv.js`) were committed with **M8.1-only surgical hunks** derived from HEAD. Unrelated working-tree edits in those files were restored after the commit and remain uncommitted local dirt.

---

## 2. Disposable identities (no secrets)

| Role | Username | Auth DB | Notes |
|------|----------|---------|-------|
| Root (harness only) | `m81_e2e_root` | `admin` | Disposable; used only to provision roles/users |
| Application | `otodial_m81_app` | `otodial_m81_e2e` | Restricted reader on protected collections |
| Worker | `otodial_m81_worker` | `otodial_m81_e2e` | Mutation privileges on protected collections only |

Passwords/HMAC/JWT materials exist only in the disposable harness process environment and are **not** recorded here.

Database name: `otodial_m81_e2e`  
Replica set name: `m81e2ers`

---

## 3. Replica-set topology and test setup

- **Topology:** single-node local `mongod` replica set (`m81e2ers`), `127.0.0.1`, ephemeral `--dbpath` under OS temp, keyFile + `--auth` after root user creation.
- **Binary:** `backend/.tmp-mongod/mongodb-win32-x86_64-windows-7.0.14/bin/mongod.exe` (local disposable).
- **Harness:** `backend/scripts/m81FinalE2E.requiredMode.disposable.mjs`
  1. Start mongod without auth → `replSetInitiate` → create root → restart with `--auth --keyFile`
  2. Provision M8.1 roles/users via `buildM81RoleProvisioningCommands`
  3. Seed/clear protected collections
  4. Spawn real `m81MutationIsolationWorker.mjs` (`MODE=worker`, worker URI, durable replay file)
  5. Run `node --test test/m81FinalE2E.requiredMode.authrs.test.js` as app (`MODE=required`, app URI)

---

## 4. End-to-end mutation sequence and persisted evidence

Proven by test **`6-9. authorized acquire via IPC; persisted mutation; JWT path`** (pass):

1. App process connects with restricted identity; `runM81PrivilegeVerification(profile=application)` succeeds.
2. Worker process connects with distinct privileged identity; privilege gate verified before listen.
3. App calls `acquireCanaryReservation` under `MODE=required` with sealed HTTP authority + actor JWT (`m81_canary_reservation` role).
4. Mutation routes over HMAC IPC (no in-process fallback); worker validates JWT (signature/expiry/subject/role), mints worker-local `deploymentBinding`, enforces HMAC + action scope + durable replay.
5. Worker runs authorized acquire transactionally against Mongo.
6. App identity **reads** persisted state:
   - `m81canaryreservations` slot `status=reserved`, `fencingGeneration >= 1`
   - `m81canaryreservationoperations` journal row for the operationId

Worker log (successful path after bootstrap fix) showed pre-TX slot ensure + subsequent mutation path completing without write-guard refusal.

---

## 5. Negative / adversarial results (same suite)

| Test | Result |
|------|--------|
| 3. App cannot directly mutate protected collections | PASS |
| 4. Required-mode refuses in-process mutation | PASS |
| 5. Privilege gate required before IPC routing | PASS |
| 10a. Generic admin JWT rejected (`actor_proof_missing_reservation_admin_role`) | PASS |
| 10b. Replayed IPC frame rejected | PASS |
| 10c. Worker unavailable does not enable local mutation | PASS |
| 10d. Durable replay store failure fails closed | PASS |
| 11. Worker health reachable after mutation path | PASS |

---

## 6. Exact commands, counts, exit codes

### Final E2E (authoritative)

```text
cd backend
node scripts/m81FinalE2E.requiredMode.disposable.mjs
```

| Metric | Value |
|--------|-------|
| Exit code | `0` |
| Tests | 11 |
| Pass | 11 |
| Fail | 0 |
| Harness verdict JSON | `REPOSITORY ACCEPTANCE PASSED` |
| Flags in verdict | `canCloseM81=false`, `canaryExecutionAllowed=false`, `operationallyVerified=false` |

### Focused isolation suites (post-fix regression)

```text
node --test --test-concurrency=1 ^
  test/m81MutationIsolation.hardening.adversarial.test.js ^
  test/m81MutationIsolation.boundary.test.js
```

| Metric | Value |
|--------|-------|
| Exit code | `0` |
| Tests | 34 |
| Pass | 34 |
| Fail | 0 |

### Write-guard regression (bootstrap timestamps defect)

```text
node --test --test-concurrency=1 test/m81CanaryReservation.m81d37.directMutationBoundary.test.js
```

| Metric | Value |
|--------|-------|
| Exit code | `0` |
| Tests | 19 |
| Pass | 19 |
| Fail | 0 |

---

## 7. Code changes made in this acceptance pass

### Defect fixed (E2E-demonstrated)

| Item | Detail |
|------|--------|
| **Symptom** | Authorized IPC acquire returned `reservation_store_error` / `m81_reservation_model_write_refused:service_model_write_scope_inactive` |
| **Root cause** | Pre-TX `ensureCanaryReservationSlot` relies on safe-bootstrap authorization (`$setOnInsert` only). Mongoose `timestamps: true` injects `$set.updatedAt` (and `createdAt` into `$setOnInsert`), so the update was no longer recognized as safe bootstrap and was refused outside branded write-scope. |
| **Fix** | `isSafeReservationBootstrapUpdate` accepts incidental `$set.updatedAt` / `$set.createdAt` only alongside an otherwise safe `$setOnInsert` available-slot shape. Non-timestamp `$set` fields still refuse. |
| **Observability** | `throwIfM81ReservationModelWriteRefused` now includes gate `detail` in the Error message. |
| **Regression tests** | `D37 guard: mongoose timestamps $set.updatedAt still safe bootstrap`; `D37 guard: bootstrap $set with non-timestamp field refused` |

No security controls were weakened. Wipe-flag bypass was **not** used for the E2E proof.

---

## 8. Remaining unproven / out-of-scope requirements

These are **not** repository acceptance failures; they require separate authorized operational work:

- Production/Atlas credential provisioning and effective privilege verification on real clusters
- Required-mode cutover in a production-like deployment
- Mounting the HTTP mutation router (intentionally disabled)
- Canary execution / live Stripe or Telnyx
- Operator sign-off that sets `operationallyVerified` / closes M8.1

Restart/reconnect privilege re-verification is covered by unit/isolation harnesses and worker startup gates; full multi-day production reconnect soak is operational.

---

## 9. Repository verification vs production operational verification

| Kind | Status |
|------|--------|
| **Repository verification** | Proven on disposable local auth replica set with real app identity, real worker identity, real IPC, real Mongo transactions, and persisted reads — see §4–§6 |
| **Production operational verification** | **Not done.** Flags remain false. No Atlas/prod access. Do not treat this document as production go-live authority |

---

## 10. Final verdict

**`REPOSITORY ACCEPTANCE PASSED`**

Stop M8.1 code remediation. Do not open another D-series coding mission for this boundary unless a new reproducible repository defect appears. Hand over only the separate authorized operational requirements for eventual production activation (see `M81-FINAL-OPERATIONAL-HANDOVER.md` and `docs/M81-MONGODB-PRIVILEGE-BOUNDARY-OPS.md`).

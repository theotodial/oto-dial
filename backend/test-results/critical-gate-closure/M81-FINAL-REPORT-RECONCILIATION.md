# M8.1 Final Report Reconciliation (Read-Only)

**Date:** 2026-12-02  
**Mode:** READ-ONLY — no source modifications, no deploy, no Atlas/prod, no canary  

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

---

## 1. Git identity and source revision

| Field | Value |
|-------|-------|
| Branch | `main` (tracks `origin/main`) |
| HEAD commit | `e3556cff593afc2f182519d8291355f0b4770aba` |
| HEAD date / subject | 2026-07-03 — *Use keyword-rich anchor text for Free US Virtual Number internal links.* |
| Working tree | **Dirty** — large set of modified + untracked files |

### Critical revision note

The disputed M8.1 isolation / privilege / HTTP-control implementation **is not present in HEAD as committed history**. In the current working tree it appears as:

| Path | Git status |
|------|------------|
| `backend/src/services/m81MutationIsolation/` | **Untracked (`??`)** |
| `backend/scripts/m81MutationIsolationWorker.mjs` | **Untracked (`??`)** |
| `backend/src/services/m81CanaryReservationHttpControl.js` | **Untracked (`??`)** |
| `backend/test/m81MutationIsolation.*.test.js` | **Untracked (`??`)** |
| `backend/config/db.js` | **Modified (`M`)** vs HEAD |

**This reconciliation evaluates the current working-tree source** (what local `node`/dev runtime loads), not the July HEAD blob set.

That revision mismatch is the most likely root of “report A says fixed / report B says still open”: the source-only review described an earlier tree (or pre-fix state); the final handover describes the present working tree.

### Latest modification timestamps (working tree)

| File | LastWriteTime (local) |
|------|------------------------|
| `m81CanaryReservationHttpControl.js` | 2026-12-02 12:34:11 |
| `client.js` | 2026-12-02 11:12:31 |
| `actorAttestation.js` | 2026-12-02 12:38:31 |
| `serverHandler.js` | 2026-12-02 12:44:02 |
| `processGate.js` | 2026-12-02 12:38:34 |
| `replayGuard.js` | 2026-12-02 12:34:13 |
| `constants.js` | 2026-12-02 12:09:09 |
| `config/db.js` | 2026-12-02 12:38:41 |
| `m81MutationIsolationWorker.mjs` | 2026-12-02 12:38:40 |
| `m81MutationIsolation.hardening.adversarial.test.js` | 2026-12-02 12:43:17 |
| `m81MutationIsolation.boundary.test.js` | 2026-12-02 12:14:19 |

---

## 2. Disputed findings — source and runtime analysis

### A. HTTP actor proof

**Source (working tree)**

- `resolveHttpActorProofJwt` exists (`m81CanaryReservationHttpControl.js` ~L44–72): prefers `Authorization: Bearer`, else mints short-lived JWT from sealed principal with `m81_canary_reservation` roles.
- `executeAuthorizedHttpReservationMutation` (~L181–201) puts `actorProofJwt: proof.actorProofJwt` into `common`, then spreads into `acquire/renew/release/invalidateCanaryReservation`.
- IPC client (`client.js` L42) includes `actorProofJwt: rest.actorProofJwt || null` in the signed payload.
- Worker (`serverHandler.js` L84) passes `payload.actorProofJwt` into `verifyAndNormalizeIsolationAttestation`.

**Runtime callers**

- Grep of `backend/src` + `index.js`: **no Express route mounts** `executeAuthorizedHttpReservationMutation`.
- Only library definition + `m81d18` authorization tests import it.
- Public service entrypoints (`acquireCanaryReservation` etc.) always route through `routePublicM81Mutation` → IPC when `MODE=required`.

**Verdict nuance**

- Library → service → IPC → worker JWT validation path: **wired in source**.
- Live HTTP admin mutation surface: **not mounted** (see G).
- Tests prove helper + attestation acceptance with minted/Bearer proof; they do **not** prove a live mounted HTTP route (there is none).

**Status:** FIXED AND VERIFIED (library/IPC path). Router activation separately INTENTIONALLY DISABLED.

---

### B. Deployment binding

**Source**

- Client attestation object (`client.js` L27–35) does **not** send `deploymentBinding`.
- Worker (`serverHandler.js` L93–109) calls `mintReservationDeploymentBinding()` on the worker process, then seals with `deploymentBinding: deploy.binding` and `allowedActions: [action]`.
- Comment explicitly rejects trusting client-supplied binding.
- Downstream `authorizeReservationMutation` still requires a sealed binding (existing authority module).

**Forgeability**

- Client cannot omit binding to skip authz: worker mint failure → `deployment_binding_mint_failed` / related fail-closed.
- Client cannot replace binding in the sealed authority: binding is minted server-side after attestation, before seal.

**Test evidence**

- No dedicated end-to-end Mongo mutation under required IPC in the isolation suite proves live `authorizeReservationMutation` success with binding (would need disposable Mongo + worker). Source path is clear; isolation unit tests cover attestation/HMAC/replay/guards around it.

**Status:** FIXED AND VERIFIED (source + call-path). Full live TX under isolation = stronger evidence still operational/integration residual, not a source contradiction.

---

### C. JWT actor role enforcement

**Source (`actorAttestation.js` L83–87)**

```text
adminRoles = rolesFromJwt(decoded);
// Require the specific reservation admin role — do not widen generic "admin"
if (!adminRoles.includes(M81_CANARY_RESERVATION_ADMIN_ROLE)) {
  return { ok: false, reason: "actor_proof_missing_reservation_admin_role" };
}
```

No injection of `m81_canary_reservation` from generic `admin` / `role === "admin"`.

Subject binding: `decoded.userId || decoded.sub` must equal `attestation.actorAdminId` or `actor_proof_subject_mismatch`. Expiry via `jwt.verify`.

**Test:** hardening suite — `rejects generic admin JWT without reservation role (no widening)`.

**Status:** FIXED AND VERIFIED.

---

### D. Production MODE=off guard

**Logic (`processGate.js` L46–77)**

- `NODE_ENV=production` → enforce **by default** unless `M81_ISOLATION_ENFORCE_PRODUCTION_GUARD` is `0`/`false`.
- Absent `M81_MUTATION_ISOLATION_MODE` → `resolveIsolationMode` returns `"off"` (`constants.js` L52).
- Production + mode off/absent → `production_isolation_mode_off_forbidden` unless `M81_ISOLATION_ALLOW_LEGACY_OFF=1`.

**Runtime invocation (not export-only)**

- `config/db.js` after successful `mongoose.connect`: calls guard; throws `M81_PRODUCTION_ISOLATION_GUARD` if not ok.
- `scripts/m81MutationIsolationWorker.mjs` at process start: calls guard; `process.exit(2)` if not ok.

**Test:** `production forbids MODE=off by default (no silent legacy)`; opt-out and required-mode cases.

**Status:** FIXED AND VERIFIED.

---

### E. Durable replay

**Source (`replayGuard.js`)**

- Configure I/O failure → `ok: false`, `durablePath` cleared, status reason `isolation_replay_durable_store_unavailable`.
- Append failure → status fail; `claimIsolationReplayKey` rolls back memory claim and returns fail.
- Claims refuse while `durableStatus.ok === false`.

**Worker**

- Always configures a durable path (env or temp JSONL).
- Exits 2 if `configureIsolationReplayDurableStore` returns not ok, or status configured && not ok.

**Tests**

- Replay survives reload of durable file (hardening).
- Durable store unavailability fails closed (hardening).

**Status:** FIXED AND VERIFIED.

---

### F. Health replay

**Source (`serverHandler.js` L45–66)**

- Health **without** nonce: return success **before** replay claim (no `health::` collision).
- Health **with** nonce: claim replay key, then return health (duplicate nonce → `replay_detected`).

**Tests**

- Hardening: `repeated health checks do not trip replay_detected` (null nonce).
- Boundary: signed health **with** nonce accepts once, replay denied.

**Status:** FIXED AND VERIFIED.

---

### G. HTTP router activation

**Source**

- `M81_HTTP_MUTATION_ROUTER_MOUNTED = false` with comment that mutation HTTP router remains intentionally unmounted.
- Path ACL hint exists in `adminAccess.js` for `/api/admin/m81-canary-reservation`, but no mounted router calls the executor.

**Distinction**

- This is a **deliberate product activation deferral**, not a regression of the actor-proof fix.
- Broken would mean: mounted route that mutates without proof. That pattern was **not** found.

**Status:** INTENTIONALLY DISABLED.

---

## 3. Why the source-only review disagreed

The independent source-only review concluded blockers including unwired `actorProofJwt`, missing worker `deploymentBinding`, silent production `MODE=off`, and durable replay fail-open.

Against **this working tree** (files dated 12:34–12:44 on 2026-12-02), those specific lines are already corrected. The review therefore does **not** describe the current working-tree revision. Likely causes:

1. Review captured pre-fix source, or  
2. Review assumed committed HEAD (July) / an incomplete tree without the untracked isolation package.

**Current working-tree source matches the final handover’s “fixed” claims**, with the intentional unmounted HTTP router called out separately.

---

## 4. Tests executed (this reconciliation)

```bash
node --test --test-concurrency=1 --test-timeout=90000 \
  test/m81MutationIsolation.hardening.adversarial.test.js \
  test/m81MutationIsolation.boundary.test.js
```

| Metric | Value |
|--------|-------|
| tests | 34 |
| pass | 34 |
| fail | 0 |
| exit code | **0** |

Relevant cases covered in these suites: actor proof / generic-admin rejection, durable replay fail-closed + restart replay, production MODE=off forbidden, health empty-nonce + nonce’d replay (boundary), privilege-gate refusal without verification, no same-process fallback.

**Limitation (honest):** these are isolation/helper/adversarial unit tests. They do not alone prove a full production HTTP→Mongo transaction under `MODE=required` with live least-privilege Mongo identities.

---

## 5. Final evidence matrix

| Disputed finding | Source location | Runtime path verified | Test evidence | Final status |
|------------------|-----------------|----------------------|---------------|--------------|
| HTTP actor proof forwarding | `m81CanaryReservationHttpControl.js` L44–72, L181–201; `client.js` L42; `serverHandler.js` L84 | Library → service opts → IPC payload → worker attestation. **No mounted Express caller** | Hardening HTTP actor proof + JWT attestation tests | **FIXED AND VERIFIED** (library/IPC); router separate |
| Worker deployment-binding reseal | `serverHandler.js` L93–109 (`mintReservationDeploymentBinding`) | Worker-local mint → seal → executor; client binding not trusted | Path verified in source; no live TX proof in isolation suite | **FIXED AND VERIFIED** |
| JWT reservation-role enforcement | `actorAttestation.js` L83–87 | `jwt.verify` + explicit role membership; no generic-admin widen | Hardening “rejects generic admin JWT…” | **FIXED AND VERIFIED** |
| Production MODE=off startup guard | `processGate.js` L46–77; invoked from `config/db.js` post-connect + worker startup | Absent mode → `off` → refuse in production | Hardening production guard tests | **FIXED AND VERIFIED** |
| Durable replay fail-closed | `replayGuard.js`; worker L73–88 exit on failure | Configure/append failure blocks claims; worker won’t listen | Hardening durable unavailable + restart replay | **FIXED AND VERIFIED** |
| Empty-nonce health replay collision | `serverHandler.js` L45–66 | Health w/o nonce skips claim; w/ nonce uses replay | Hardening repeated health; boundary nonce replay | **FIXED AND VERIFIED** |
| HTTP mutation router | `M81_HTTP_MUTATION_ROUTER_MOUNTED=false`; no route mounts | No production HTTP mutation surface | Documented intentional | **INTENTIONALLY DISABLED** |

---

## 6. Does the previous final handover remain accurate?

**Yes, for working-tree source**, with these precise caveats:

1. Handover fixes are present in the **uncommitted working tree**, not in HEAD `e3556cff…`.
2. HTTP router remains intentionally unmounted — handover already states this.
3. Closing M8.1 still requires authorized ops identity provisioning; flags stay false.

Operators / reviewers must evaluate **working tree (or a future commit that includes these files)**, not July HEAD alone.

---

## 7. Can M8.1 repository remediation definitively stop?

**Yes — stop further M8.1 coding gates**, contingent on:

1. Treating the current working-tree isolation package as the implementation under review, and  
2. **Committing / preserving** that tree in an authorized change process when ready (out of scope for this read-only mission), and  
3. Proceeding to **authorized operational verification** (distinct Mongo identities, required-mode cutover evidence).

No disputed “still open” coding defect remains in the working tree for A–F. G is intentional disablement.

Do **not** invent additional security gates from this reconciliation.

---

## 8. Remaining operational tasks

1. Persist the working-tree M8.1 isolation package through the project’s normal commit/PR process (so HEAD matches reviewed source).  
2. Provision distinct least-privilege app/worker Mongo identities in an authorized environment.  
3. Activate `MODE=required` per `M81-FINAL-OPERATIONAL-HANDOVER.md` §7.4 without a legacy window.  
4. Retain evidence checklist §7.5; independent operator sign-off.  
5. Mount HTTP router only when product activation is explicitly authorized.  
6. Keep flags:

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

---

## Recommendation

**Stop M8.1 code remediation.** The conflicting “still open” review does not match the current working-tree source. Proceed to authorized operational verification when infrastructure access is available; ensure the reviewed working tree is retained under version control so future reviews do not re-diff against stale HEAD.

# M8.1 MongoDB Privilege Boundary — Operational Guide

**Status:** Repository controls exist. M8.1 remains **CRITICAL / OPEN**.

```js
canCloseM81 = false;
canaryExecutionAllowed = false;
operationallyVerified = false;
```

Do **not** treat `M81_MUTATION_ISOLATION_MODE=off` as a safe rollback.

This document does not include secrets or production credentials.

---

## 1. Provisioning order (distinct identities)

1. Create the application role `otodial_m81_app_reader` (find/listIndexes/collStats only on protected M8.1 collections; optional separate privileges for unrelated business collections).
2. Create the worker role `otodial_m81_mutation_worker` (collection-scoped find/insert/update/remove/createIndex/createCollection/dropIndex/listIndexes on protected collections only).
3. Create the **app user** with only the app reader role (+ unrelated write roles if needed).
4. Create the **worker user** with only the worker role.
5. Confirm neither user is `root` / `dbOwner` / `readWrite` on the whole database.
6. Verify effective privileges with the authenticated identity:
   - `db.adminCommand({ connectionStatus: 1, showPrivileges: true })`
   - Or start the process and rely on repository verifier (fail-closed).

Protected collections (canonical):

- `m81canaryreservations`
- `m81canaryreservationoperations`
- `m81canaryreservationaudits`
- `m81_canary_reservation_audit_chain_tips`

Role command builders: `src/services/m81MutationIsolation/roleDefinitions.js`.

---

## 2. Which process receives which credential

| Process | Credential env | Must not have |
|---------|----------------|---------------|
| Ordinary app | `MONGODB_URI` = app user | `M81_MUTATION_MONGO_URI` |
| Isolation worker | `M81_MUTATION_MONGO_URI` = worker user | App unrestricted credential |

---

## 3. Verify before activating required mode

1. Start disposable/local verification (never production from this guide alone).
2. Connect as app user → repository `verifyM81MongoPrivileges(..., "application")` must return `ok: true`.
3. Connect as worker user → `verifyM81MongoPrivileges(..., "worker")` must return `ok: true`.
4. Confirm app native `insert`/`update`/`delete`/`bulkWrite`/`$merge`/`$out`/`createIndex` on protected collections are denied by MongoDB.
5. Only then set isolation secrets and worker listen config.

---

## 4. Activate required mode without a same-process mutation window

1. Deploy/start the **worker** first with `M81_MUTATION_ISOLATION_WORKER=1`, worker Mongo URI, HMAC secret. Worker refuses to listen if privilege verification fails.
2. Confirm worker health/IPC responds.
3. Configure app with app Mongo URI only (no mutation URI), HMAC secret, worker host/port.
4. Set `M81_MUTATION_ISOLATION_MODE=required` and start/restart the app.
5. App `connectDB` verifies privileges before treating Mongo as ready; `/api/health/status` reports `m81PrivilegeBoundary.ok`.
6. Never briefly set `MODE=off` to “get traffic flowing.”

---

## 5. Worker unavailability

- Keep `MODE=required`.
- Privileged mutations fail closed (IPC error / timeout).
- **No** same-process fallback.
- Restore worker; do not switch to legacy mode.

---

## 6. Recovery without unsafe legacy mode

1. Keep isolation required.
2. Stop accepting admin canary mutation traffic if needed.
3. Restore worker process and Mongo worker credential validity.
4. Re-run privilege verification (automatic on reconnect).
5. Resume only when privilege gate + worker IPC are healthy.

---

## 7. Rotate worker credentials safely

1. Create new worker user/role grants (or rotate password) in Mongo.
2. Update worker secret store with new `M81_MUTATION_MONGO_URI`.
3. Restart worker; confirm privilege verification passes and IPC health works.
4. Leave app credentials unchanged (app must never receive worker URI).
5. Retire old worker user after overlap window.
6. Re-verify app still lacks protected mutation privileges.

---

## 8. Local disposable validation

```bash
node scripts/m81PrivilegeBoundary.runDisposableAuthTests.mjs
```

Uses ephemeral dbpath + auth replica set only.

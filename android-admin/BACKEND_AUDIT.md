# Backend audit (found while mapping every admin endpoint)

No backend code was changed. The live site and paying users were not touched. Each issue below has a suggested fix. Where possible, the app avoids the problem from the client side.

| # | Severity | Where | Issue | App behaviour / suggested fix |
|---|---|---|---|---|
| 1 | **High (security)** | `routes/admin/adminAuth.js` | The primary admin password is hardcoded in source, and login compares passwords in plaintext. | Move it to an env var and compare with bcrypt. Rotate the current password. |
| 2 | **High (security)** | `actions/user/reset-password`, `actions/user/generate-password`, `PATCH users/:id/password` | Admin password resets are saved in plaintext because there is no pre-save hash. `generate-password` uses `Math.random`. | Hash with bcrypt before saving. Use `crypto.randomBytes`. The app only exposes *generate* and shows the result once. |
| 3 | Medium | `PATCH users/:id/status`, `PATCH users/:id/features` | The Redis `userProfile` cache (TTL 300 s) is not invalidated, so a suspended or banned user keeps access for up to 5 minutes. | Add `deleteCachedKey(cacheKeys.userProfile(id))` after the update. |
| 4 | Medium | `GET /api/admin/subscriptions/activation-failures` | The defaults `reconcile=true&autoRepair=true` make a GET run Stripe reconcile and auto-repair. The web dashboard triggers this on every load. | The app always sends `reconcile=false` and only reconciles when you tap "Reconcile". Suggest making the GET side-effect free. |
| 5 | Medium | support, KYC, calls, SMS and numbers search | Search text goes into Mongo `$regex` unescaped, so input like `(` causes a 500 and malformed patterns are possible. | The app escapes the search text first. Suggest escaping on the server, as `adminUsers` already does. |
| 6 | Low | legacy `GET /api/admin/analytics` | Runs a Stripe sync on every call, which is slow. | The app uses `/analytics/enhanced` and `/time-series/enhanced` with `telnyxSync=0`. Live Telnyx billing is opt-in. |
| 7 | Low | `POST users/:id/adjust-usage` | Always returns 400, but the web UI still calls it. | The app leaves it out. Remove it from the web UI or implement it. |
| 8 | Low | calls, SMS and numbers lists | `limit` has no upper cap. | The app requests 50 at a time. Suggest `Math.min(limit, 200)`. |
| 9 | Info | `DELETE users/:id` | The comment says "TODO admin check", but the route is protected by the `/api/admin` mount middleware (`authenticateUser` + `requireAdmin`). | Update the comment. |

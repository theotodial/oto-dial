/**
 * RT-041 — Push subscription ownership helpers.
 * Browser push endpoints must bind to exactly one user.
 */
import PushSubscription from "../models/PushSubscription.js";

/**
 * Claim an endpoint for the authenticated user (reassigns if previously owned).
 * @returns {Promise<object>} saved subscription lean/doc
 */
export async function claimPushSubscriptionForUser({
  userId,
  endpoint,
  keys,
  userAgent = "",
}) {
  const ep = String(endpoint || "").trim();
  const auth = keys?.auth;
  const p256dh = keys?.p256dh || keys?.p256Dh;
  if (!userId || !ep || !auth || !p256dh) {
    const err = new Error("invalid_push_subscription");
    err.code = "invalid_push_subscription";
    throw err;
  }

  // Drop any other user's rows for this endpoint (prevents multi-user delivery).
  await PushSubscription.deleteMany({
    endpoint: ep,
    user: { $ne: userId },
  });

  return PushSubscription.findOneAndUpdate(
    { endpoint: ep },
    {
      user: userId,
      endpoint: ep,
      keys: { auth, p256dh },
      userAgent: String(userAgent || ""),
    },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );
}

export async function revokePushSubscriptionForUser({ userId, endpoint }) {
  const ep = String(endpoint || "").trim();
  if (!userId || !ep) {
    const err = new Error("invalid_push_unsubscribe");
    err.code = "invalid_push_unsubscribe";
    throw err;
  }
  const result = await PushSubscription.deleteOne({ user: userId, endpoint: ep });
  return { deleted: result.deletedCount > 0 };
}

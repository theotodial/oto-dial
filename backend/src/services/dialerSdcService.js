/**
 * Short-Duration Call (SDC) protection for OTO DIAL.
 * Rolling 7 days of connected outbound calls; a call is "short" when it lasted <= 6 seconds.
 * Users above 15% short calls with at least 50 connected calls are flagged: admin notification,
 * one user notice per flag, and admins can pause/unpause outbound calling (users.dialerGuard).
 */
import mongoose from "mongoose";
import Call from "../models/Call.js";
import User from "../models/User.js";

export const SDC_RULES = Object.freeze({
  windowDays: 7,
  shortSeconds: 6,
  ratioThreshold: 0.15,
  minConnected: 50,
});

export function evaluateSdc({ connected, short }) {
  const ratio = connected > 0 ? short / connected : 0;
  const flagged = connected >= SDC_RULES.minConnected && ratio > SDC_RULES.ratioThreshold;
  return { connected, short, ratio: Math.round(ratio * 10000) / 10000, flagged };
}

const SECS_EXPR = {
  $ifNull: ["$billedSeconds", { $ifNull: ["$finalDurationSeconds", { $ifNull: ["$durationSeconds", { $ifNull: ["$answeredDuration", 0] }] }] }],
};

export async function computeSdcStats({ userId = null, now = new Date() } = {}) {
  const since = new Date(now.getTime() - SDC_RULES.windowDays * 86400000);
  const match = { direction: "outbound", callAnsweredAt: { $ne: null, $gte: since } };
  if (userId) match.user = new mongoose.Types.ObjectId(String(userId));
  const rows = await Call.collection
    .aggregate([
      { $match: match },
      { $project: { user: 1, secs: SECS_EXPR } },
      { $group: { _id: "$user", connected: { $sum: 1 }, short: { $sum: { $cond: [{ $lte: ["$secs", SDC_RULES.shortSeconds] }, 1, 0] } } } },
    ])
    .toArray();
  return rows.map((r) => ({ userId: String(r._id), ...evaluateSdc({ connected: r.connected, short: r.short }) }));
}

/** Periodic job: update every active dialer's SDC stats; flag + notify once when crossing the threshold. */
export async function runSdcSweep({ now = new Date(), notify = true } = {}) {
  const stats = await computeSdcStats({ now });
  let flagged = 0;
  for (const s of stats) {
    const uid = new mongoose.Types.ObjectId(s.userId);
    const user = await User.collection.findOne({ _id: uid }, { projection: { dialerGuard: 1, email: 1 } });
    if (!user) continue;
    const prev = user.dialerGuard?.sdc || {};
    const status = s.flagged ? "flagged" : "ok";
    const set = {
      "dialerGuard.sdc.ratio": s.ratio,
      "dialerGuard.sdc.connected": s.connected,
      "dialerGuard.sdc.short": s.short,
      "dialerGuard.sdc.checkedAt": now,
      "dialerGuard.sdc.status": status,
    };
    const newlyFlagged = s.flagged && prev.status !== "flagged";
    if (newlyFlagged) {
      set["dialerGuard.sdc.flaggedAt"] = now;
      flagged += 1;
      // Auto-block outbound calling until an admin reviews (admin unpause clears dialerGuard.pausedAt).
      if (!user.dialerGuard?.pausedAt) {
        set["dialerGuard.pausedAt"] = now;
        set["dialerGuard.pausedReason"] = "sdc_auto";
      }
    }
    await User.collection.updateOne({ _id: uid }, { $set: set });
    if (newlyFlagged) {
      try {
        await setDialerPause(uid, { paused: true, reason: "Auto-paused: short-duration call abuse (SDC)" });
      } catch (pauseErr) {
        console.warn("[SDC] auto-pause failed", pauseErr?.message || pauseErr);
      }
    }
    if (newlyFlagged && notify) {
      try {
        const { createAdminNotification } = await import("./adminNotificationService.js");
        await createAdminNotification({
          type: "system",
          title: "Short-duration call alert",
          message: `${user.email || s.userId}: ${Math.round(s.ratio * 1000) / 10}% of ${s.connected} connected outbound calls were 6s or less in the last 7 days. Review in Admin → Dialer guardrails.`,
          data: { userId: s.userId, ...s, kind: "dialer_sdc" },
          sourceModel: "User",
          sourceId: s.userId,
          dedupeKey: `dialer-sdc:${s.userId}:${now.toISOString().slice(0, 10)}`,
        });
      } catch (err) {
        console.warn("[SDC] admin notification failed", err?.message || err);
      }
      try {
        const { sendFairUseNotice } = await import("./dialerNotifyService.js");
        await sendFairUseNotice(uid, { kind: "sdc_flag", ratio: s.ratio });
      } catch {
        /* notice optional */
      }
      console.warn("[SDC] user flagged", { userId: s.userId, ratio: s.ratio, connected: s.connected });
    }
  }
  return { scanned: stats.length, flagged };
}

export async function listGuardrailUsers() {
  const users = await User.collection
    .find(
      { $or: [{ "dialerGuard.sdc.status": "flagged" }, { "dialerGuard.pausedAt": { $ne: null, $exists: true } }, { "dialerGuard.sdc.connected": { $gte: 1 } }] },
      { projection: { email: 1, name: 1, firstName: 1, lastName: 1, dialerGuard: 1 } }
    )
    .limit(500)
    .toArray();
  return users
    .map((u) => ({
      userId: String(u._id),
      email: u.email,
      name: u.name || [u.firstName, u.lastName].filter(Boolean).join(" ") || null,
      sdc: u.dialerGuard?.sdc || null,
      paused: Boolean(u.dialerGuard?.pausedAt),
      pausedAt: u.dialerGuard?.pausedAt || null,
      pausedReason: u.dialerGuard?.pausedReason || null,
      reviewedAt: u.dialerGuard?.reviewedAt || null,
    }))
    .sort((a, b) => Number(b.sdc?.status === "flagged") - Number(a.sdc?.status === "flagged") || (b.sdc?.ratio || 0) - (a.sdc?.ratio || 0));
}

export async function setDialerPause(userId, { paused, reason = "", adminId = null }) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const update = paused
    ? { $set: { "dialerGuard.pausedAt": new Date(), "dialerGuard.pausedReason": String(reason || "SDC review").slice(0, 300), "dialerGuard.pausedBy": adminId ? String(adminId) : null } }
    : { $set: { "dialerGuard.pausedAt": null, "dialerGuard.reviewedAt": new Date(), "dialerGuard.reviewedBy": adminId ? String(adminId) : null } };
  const r = await User.collection.updateOne({ _id: uid }, update);
  const { invalidateFairUseCache } = await import("./dialerFairUseService.js");
  invalidateFairUseCache(uid);
  try {
    const { syncTelnyxMessagingProfile } = await import("./dialerSmsCapabilityService.js");
    await syncTelnyxMessagingProfile(uid);
  } catch (err) {
    console.warn("[DIALER SMS] pause sync failed", err?.message || err);
  }
  return { ok: r.matchedCount > 0 };
}

export async function markSdcReviewed(userId, { adminId = null } = {}) {
  const uid = new mongoose.Types.ObjectId(String(userId));
  const r = await User.collection.updateOne({ _id: uid }, { $set: { "dialerGuard.reviewedAt": new Date(), "dialerGuard.reviewedBy": adminId ? String(adminId) : null } });
  return { ok: r.matchedCount > 0 };
}

export default { SDC_RULES, evaluateSdc, computeSdcStats, runSdcSweep, listGuardrailUsers, setDialerPause, markSdcReviewed };

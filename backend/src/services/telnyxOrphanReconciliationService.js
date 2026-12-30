/**
 * Read-only Telnyx vs Mongo number reconciliation for OTO DIAL.
 * Never releases live numbers. Reports orphans for admin review.
 */
import PhoneNumber from "../models/PhoneNumber.js";
import User from "../models/User.js";
import Subscription from "../models/Subscription.js";
import Call from "../models/Call.js";
import SMS from "../models/SMS.js";
import TelnyxReconciliationReport from "../models/TelnyxReconciliationReport.js";
import { fetchTelnyxInventory } from "./telnyxNumberSyncService.js";
import { createAdminNotification } from "./adminNotificationService.js";
import { RESERVED_TOLL_FREE_E164 } from "./dialerSmsCapabilityService.js";

const UNPAID = new Set([
  "incomplete",
  "past_due",
  "cancelled",
  "pending_activation",
  "suspended",
]);

async function lastActivity(userId, phoneNumber) {
  if (!userId || !phoneNumber) return null;
  const [call, sms] = await Promise.all([
    Call.findOne({
      user: userId,
      $or: [{ fromNumber: phoneNumber }, { toNumber: phoneNumber }, { phoneNumber }],
    })
      .sort({ createdAt: -1 })
      .select("createdAt")
      .lean(),
    SMS.findOne({
      user: userId,
      $or: [{ from: phoneNumber }, { to: phoneNumber }],
    })
      .sort({ createdAt: -1 })
      .select("createdAt")
      .lean(),
  ]);
  const times = [call?.createdAt, sms?.createdAt].filter(Boolean).map((d) => new Date(d).getTime());
  if (!times.length) return null;
  return new Date(Math.max(...times)).toISOString();
}

export async function runTelnyxOrphanReconciliation({ source = "manual", persist = true } = {}) {
  const inventory = await fetchTelnyxInventory();
  const mongoNumbers = await PhoneNumber.find({}).lean();
  const mongoByPhone = new Map(mongoNumbers.map((n) => [n.phoneNumber, n]));

  const orphans = [];
  const duplicates = [];

  const activeByUser = new Map();
  for (const num of mongoNumbers) {
    if (num.status !== "active" || !num.userId) continue;
    const key = String(num.userId);
    if (!activeByUser.has(key)) activeByUser.set(key, []);
    activeByUser.get(key).push(num.phoneNumber);
  }
  for (const [userId, numbers] of activeByUser.entries()) {
    if (numbers.length > 1) {
      duplicates.push({ userId, numbers, reason: "tenant_has_multiple_active_numbers" });
    }
  }

  for (const [phoneNumber, telnyxRow] of inventory.entries()) {
    const mongo = mongoByPhone.get(phoneNumber) || null;
    const user = mongo?.userId ? await User.findById(mongo.userId).select("_id email").lean() : null;
    const sub = user
      ? await Subscription.findOne({ userId: user._id }).sort({ createdAt: -1 }).select("status planName planKey").lean()
      : null;
    const reserved = phoneNumber === RESERVED_TOLL_FREE_E164 || mongo?.reservedInternal === true;
    const reasons = [];

    if (!mongo) reasons.push("missing_in_mongodb");
    else if (mongo.status !== "active" && mongo.status !== "orphan_quarantine") {
      reasons.push(`mongodb_status_${mongo.status || "unknown"}`);
    }
    if (mongo && !mongo.userId) reasons.push("mongodb_unassigned");
    if (mongo?.userId && !user) reasons.push("owner_user_missing");
    if (user && (!sub || UNPAID.has(String(sub.status || "")))) {
      reasons.push(`subscription_${sub?.status || "missing"}`);
    }
    if (user && sub?.status === "active") {
      const owned = activeByUser.get(String(user._id)) || [];
      if (owned.length > 1 && owned.includes(phoneNumber) && !reserved) {
        reasons.push("duplicate_plus_one_assignment");
      }
    }

    if (reasons.length && !reserved) {
      orphans.push({
        phoneNumber,
        telnyxStatus: telnyxRow.status || null,
        telnyxId: telnyxRow.id || null,
        mongoStatus: mongo?.status || "missing",
        mongoUserId: mongo?.userId ? String(mongo.userId) : null,
        email: user?.email || null,
        subscriptionStatus: sub?.status || null,
        planName: sub?.planName || sub?.planKey || null,
        lastActivity: await lastActivity(mongo?.userId, phoneNumber),
        reasons,
      });
    }
  }

  const report = {
    generatedAt: new Date(),
    source,
    telnyxCount: inventory.size,
    mongoActiveCount: mongoNumbers.filter((n) => n.status === "active").length,
    orphanCount: orphans.length,
    orphans,
    duplicates,
    summary: `${orphans.length} orphan/review numbers out of ${inventory.size} Telnyx numbers`,
  };

  if (persist) {
    await TelnyxReconciliationReport.create(report);
    await createAdminNotification({
      type: "system",
      title: "Daily Telnyx number reconciliation",
      message: report.summary,
      dedupeKey: `telnyx_recon:${new Date().toISOString().slice(0, 10)}`,
      data: {
        orphanCount: orphans.length,
        telnyxCount: inventory.size,
        orphans: orphans.slice(0, 50),
      },
    }).catch(() => {});
  }

  return report;
}

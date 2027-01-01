import crypto from "node:crypto";
import express from "express";
import { verifyTelnyxSignature } from "../middleware/verifyTelnyxWebhook.js";
import mongoose from "mongoose";
import OtoVoiceFollowUp, { FOLLOWUP_STATUS_LIST } from "../models/otovoice/OtoVoiceFollowUp.js";
import OtoVoiceMessageLog from "../models/otovoice/OtoVoiceMessageLog.js";
import OtoVoiceCall from "../models/otovoice/OtoVoiceCall.js";
import OtoVoiceWallet from "../models/otovoice/OtoVoiceWallet.js";
import OtoVoiceContact from "../models/otovoice/OtoVoiceContact.js";
import { concurrencySnapshot, recentsEligible } from "../services/otovoice/billing/concurrency.js";
import { sendOtoVoiceEmail, sendOtoVoiceSms } from "../services/otovoice/followups/messaging.js";

const router = express.Router();
const h = (fn) => (req, res, next) => Promise.resolve(fn(req, res, next)).catch(next);
const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const isId = (v) => mongoose.isValidObjectId(String(v || ""));

function rangeStart(range) {
  const now = Date.now();
  if (range === "today") {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d;
  }
  if (range === "30d") return new Date(now - 30 * 86400000);
  return new Date(now - 7 * 86400000);
}

router.get("/concurrency", h(async (req, res) => {
  res.json(await concurrencySnapshot(req.userId));
}));

router.get("/recents/eligibility", h(async (req, res) => {
  const wallet = await OtoVoiceWallet.findOne({ userId: req.userId }).lean();
  const eligible = recentsEligible(wallet || {});
  res.json({
    eligible,
    plan: wallet?.plan || "none",
    totalDepositedUsd: Number(wallet?.totalDepositedUsd || 0),
    reason: eligible ? "" : "Unlock full Recents & Dialer Access by upgrading to Pro/Elite or depositing $100+ total into your OTO Voice balance.",
  });
}));

router.get("/recents", h(async (req, res) => {
  const wallet = await OtoVoiceWallet.findOne({ userId: req.userId }).lean();
  if (!recentsEligible(wallet || {})) {
    return res.status(403).json({
      error: "recents_locked",
      eligible: false,
      message: "Unlock full Recents & Dialer Access by upgrading to Pro/Elite or depositing $100+ total into your OTO Voice balance.",
    });
  }
  const q = { userId: req.userId, mode: { $in: ["phone_outbound", "phone_inbound", "web_widget", "webrtc_test"] } };
  const filter = String(req.query.filter || "all");
  if (filter === "missed") q.status = { $in: ["no_answer", "busy", "failed"] };
  if (filter === "inbound") q.direction = "inbound";
  if (filter === "outbound") q.direction = "outbound";
  const search = clip(req.query.q, 80);
  if (search) {
    q.$or = [
      { callerPhone: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
      { toNumber: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
      { agentName: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
      { summary: new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i") },
    ];
  }
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 50));
  const calls = await OtoVoiceCall.find(q).sort({ startedAt: -1 }).limit(limit).lean();
  res.json({ eligible: true, calls });
}));

router.get("/followups", h(async (req, res) => {
  const userId = req.userId;
  const range = String(req.query.range || "7d");
  const since = rangeStart(range);
  const status = clip(req.query.status, 40);
  const search = clip(req.query.q, 80);
  const page = Math.max(1, Number(req.query.page) || 1);
  const limit = Math.min(100, Math.max(1, Number(req.query.limit) || 25));
  const match = { userId };
  if (status && FOLLOWUP_STATUS_LIST.includes(status)) match.status = status;
  if (search) {
    const rx = new RegExp(search.replace(/[.*+?^${}()|[\]\\]/g, "\\$&"), "i");
    match.$or = [{ name: rx }, { phone: rx }, { email: rx }, { agentName: rx }];
  }
  const [items, total, kpis] = await Promise.all([
    OtoVoiceFollowUp.find(match).sort({ updatedAt: -1 }).skip((page - 1) * limit).limit(limit).lean(),
    OtoVoiceFollowUp.countDocuments(match),
    buildKpis(userId, since),
  ]);
  const now = Date.now();
  res.json({
    items: items.map((f) => ({ ...f, overdue: Boolean(f.callbackAt && new Date(f.callbackAt).getTime() < now && f.status !== "closed" && f.status !== "booked") })),
    total,
    page,
    limit,
    kpis,
  });
}));

async function buildKpis(userId, since) {
  const uid = mongoose.isValidObjectId(String(userId)) ? new mongoose.Types.ObjectId(String(userId)) : userId;
  const [pending, overdue, sms, emails, replies, booked, missed] = await Promise.all([
    OtoVoiceFollowUp.countDocuments({ userId: uid, status: { $in: ["needs_follow_up", "callback_scheduled"] }, updatedAt: { $gte: since } }),
    OtoVoiceFollowUp.countDocuments({ userId: uid, callbackAt: { $lt: new Date() }, status: { $nin: ["closed", "booked"] } }),
    OtoVoiceMessageLog.aggregate([
      { $match: { userId: uid, channel: "sms", createdAt: { $gte: since } } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]),
    OtoVoiceMessageLog.aggregate([
      { $match: { userId: uid, channel: "email", createdAt: { $gte: since } } },
      { $group: { _id: "$status", n: { $sum: 1 } } },
    ]),
    OtoVoiceMessageLog.countDocuments({ userId: uid, direction: "inbound", createdAt: { $gte: since } }),
    OtoVoiceFollowUp.countDocuments({ userId: uid, status: "booked", updatedAt: { $gte: since } }),
    OtoVoiceCall.countDocuments({
      userId: uid,
      startedAt: { $gte: since },
      $or: [{ outcome: { $in: ["callback", "no_answer"] } }, { "transfer.status": { $in: ["no_answer", "busy", "failed", "missed"] } }],
    }),
  ]);
  // "Sent" counts only messages that actually left (skipped = channel not configured, failed = provider error).
  const notSent = new Set(["skipped", "failed"]);
  const smsSent = sms.filter((r) => !notSent.has(r._id)).reduce((a, r) => a + r.n, 0);
  const smsDelivered = sms.filter((r) => ["delivered", "sent"].includes(r._id)).reduce((a, r) => a + r.n, 0);
  const emailSent = emails.filter((r) => !notSent.has(r._id)).reduce((a, r) => a + r.n, 0);
  const emailDelivered = emails.filter((r) => ["delivered", "sent", "opened"].includes(r._id)).reduce((a, r) => a + r.n, 0);
  const emailOpened = emails.filter((r) => r._id === "opened").reduce((a, r) => a + r.n, 0);
  return {
    followUpsNeeded: pending,
    overdue,
    smsSent,
    smsDelivered,
    emailsSent: emailSent,
    emailsDelivered: emailDelivered,
    emailsOpened: emailOpened,
    replies,
    appointmentsBooked: booked,
    missedCallbacks: missed,
  };
}

router.get("/followups/:id", h(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: "invalid_id" });
  const item = await OtoVoiceFollowUp.findOne({ _id: req.params.id, userId: req.userId }).lean();
  if (!item) return res.status(404).json({ error: "not_found" });
  const [calls, messages] = await Promise.all([
    OtoVoiceCall.find({ userId: req.userId, $or: [{ callerPhone: item.phone }, { fromNumber: item.phone }, { toNumber: item.phone }] }).sort({ startedAt: -1 }).limit(40).lean(),
    OtoVoiceMessageLog.find({ userId: req.userId, followUpId: item._id }).sort({ createdAt: -1 }).limit(80).lean(),
  ]);
  res.json({ item, calls, messages });
}));

const updateFollowup = h(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: "invalid_id" });
  const body = req.body || {};
  const set = {};
  if (body.status !== undefined) {
    if (!FOLLOWUP_STATUS_LIST.includes(body.status)) return res.status(400).json({ error: "invalid_status" });
    set.status = body.status;
  }
  if (body.memo !== undefined) set.memo = clip(body.memo, 4000);
  if (body.callbackAt !== undefined) set.callbackAt = body.callbackAt ? new Date(body.callbackAt) : null;
  if (body.name !== undefined) set.name = clip(body.name, 80);
  if (body.email !== undefined) set.email = clip(body.email, 120);
  if (set.callbackAt) set.status = set.status || "callback_scheduled";
  const item = await OtoVoiceFollowUp.findOneAndUpdate({ _id: req.params.id, userId: req.userId }, { $set: set }, { new: true }).lean();
  if (!item) return res.status(404).json({ error: "not_found" });
  if (item.phone && (body.memo !== undefined || body.name !== undefined || body.email !== undefined)) {
    await OtoVoiceContact.updateOne(
      { userId: req.userId, phone: item.phone },
      { $set: { ...(body.memo !== undefined ? { summary: clip(body.memo, 1500) } : {}), ...(body.name !== undefined ? { name: set.name } : {}), ...(body.email !== undefined ? { email: set.email } : {}) } }
    ).catch(() => {});
  }
  res.json({ item });
});
router.patch("/followups/:id", updateFollowup);
router.put("/followups/:id", updateFollowup);

router.post("/followups/:id/sms", h(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: "invalid_id" });
  const item = await OtoVoiceFollowUp.findOne({ _id: req.params.id, userId: req.userId });
  if (!item) return res.status(404).json({ error: "not_found" });
  const text = clip(req.body?.text, 1600) || ("Hi " + (item.name || "there") + ", following up on your recent call.");
  const sent = await sendOtoVoiceSms({ to: item.phone, text });
  const log = await OtoVoiceMessageLog.create({
    userId: req.userId, followUpId: item._id, channel: "sms", to: item.phone, body: text,
    status: sent.skipped ? "skipped" : sent.ok ? "sent" : "failed", providerId: sent.providerId || "", error: sent.error || sent.reason || "",
  });
  if (sent.ok && !sent.skipped) {
    item.smsSentCount += 1;
    item.lastSmsAt = new Date();
    if (item.status !== "booked") item.status = "sms_sent";
    await item.save();
  }
  res.json({ ok: Boolean(sent.ok), skipped: Boolean(sent.skipped), reason: sent.reason || sent.error || "", log });
}));

router.post("/followups/:id/email", h(async (req, res) => {
  if (!isId(req.params.id)) return res.status(400).json({ error: "invalid_id" });
  const item = await OtoVoiceFollowUp.findOne({ _id: req.params.id, userId: req.userId });
  if (!item) return res.status(404).json({ error: "not_found" });
  const to = clip(req.body?.to || item.email, 120);
  const subject = clip(req.body?.subject, 180) || "Following up on your call";
  const text = clip(req.body?.text, 8000) || ("Hi " + (item.name || "there") + ",\n\nFollowing up on your recent call.\n");
  const sent = await sendOtoVoiceEmail({ to, subject, text, replyTo: clip(req.body?.replyTo, 120) });
  const log = await OtoVoiceMessageLog.create({
    userId: req.userId, followUpId: item._id, channel: "email", to, subject, body: text,
    status: sent.skipped ? "skipped" : sent.ok ? "sent" : "failed", providerId: sent.providerId || "", error: sent.error || sent.reason || "",
  });
  if (sent.ok && !sent.skipped) {
    item.emailSentCount += 1;
    item.lastEmailAt = new Date();
    if (item.status !== "booked") item.status = "email_sent";
    await item.save();
  }
  res.json({ ok: Boolean(sent.ok), skipped: Boolean(sent.skipped), reason: sent.reason || sent.error || "", log });
}));

/** Telnyx Email webhook auth: a valid Ed25519 signature (TELNYX_PUBLIC_KEY) or the shared ?token= (OTOVOICE_EMAIL_WEBHOOK_TOKEN). */
export function telnyxEmailWebhookAuthorized(req, env = process.env) {
  const token = String(env.OTOVOICE_EMAIL_WEBHOOK_TOKEN || "").trim();
  const given = String(req.query?.token || "");
  if (token && given.length === token.length && crypto.timingSafeEqual(Buffer.from(given), Buffer.from(token))) return true;
  const header = (n) => (typeof req.get === "function" ? req.get(n) : req.headers?.[n]);
  return verifyTelnyxSignature({ rawBody: req.rawBody, signature: header("telnyx-signature-ed25519"), timestamp: header("telnyx-timestamp"), env }).ok === true;
}

export async function handleTelnyxEmailWebhook(req, res, env = process.env) {
  if (Buffer.isBuffer(req.body) || typeof req.body === "string") {
    req.rawBody = Buffer.isBuffer(req.body) ? req.body : Buffer.from(req.body, "utf8");
    try { req.body = JSON.parse(req.rawBody.toString("utf8") || "{}"); } catch { req.body = {}; }
  }
  if (!telnyxEmailWebhookAuthorized(req, env)) {
    console.warn("[OtoVoice Email webhook] rejected: signature/token not verified");
    return res.status(401).json({ error: "unauthorized" });
  }
  try {
    const ev = req.body?.data || req.body || {};
    const type = String(ev.event_type || ev.type || req.body?.event_type || "");
    const payload = ev.payload || ev;
    const providerId = String(payload.id || payload.email_id || payload.message_id || "");
    const to = String(payload.to?.[0]?.email || payload.to || payload.recipient || "");
    const from = String(payload.from?.email || payload.from || "");
    const statusMap = {
      "email.delivered": "delivered",
      "email.bounced": "bounced",
      "email.opened": "opened",
      "email.clicked": "clicked",
      "email.received": "received",
    };
    const status = statusMap[type] || type || "event";
    if (providerId) {
      await OtoVoiceMessageLog.updateOne(
        { providerId },
        { $set: { status }, $push: { events: { type, at: new Date(), payload: { to, from } } } }
      );
    }
    if (type === "email.received") {
      const log = providerId ? await OtoVoiceMessageLog.findOne({ providerId }).lean() : null;
      const userId = log?.userId;
      if (userId) {
        await OtoVoiceMessageLog.create({
          userId, followUpId: log.followUpId, channel: "email", direction: "inbound",
          to, from, subject: clip(payload.subject, 180), body: clip(payload.text || payload.html, 4000),
          status: "received", providerId,
        });
        if (log.followUpId) {
          await OtoVoiceFollowUp.updateOne({ _id: log.followUpId }, { $set: { status: "replied", lastReplyAt: new Date() } });
        }
      }
    }
    res.status(200).json({ ok: true });
  } catch (err) {
    console.warn("[OtoVoice Email webhook] " + err.message);
    if (!res.headersSent) res.status(200).json({ ok: true });
  }
}

export default router;

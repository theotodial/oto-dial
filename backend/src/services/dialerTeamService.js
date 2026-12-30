/**
 * OTO DIAL team seats (Super plan): the account owner invites extra users who log in with their own
 * email/password but share the owner's numbers, prepaid wallet and fair-use caps.
 *
 *  - Seats: Basic 1 user, Super 2 users + 1 per purchased "Extra User + Concurrent Line" ($12/mo).
 *  - Members are User docs with accountOwnerId + teamRole "member". authenticateUser maps their
 *    dialer requests onto the owner account (req.userId = owner, req.actorUserId = member).
 *  - Extra seats are a Stripe subscription item (price STRIPE_PRICE_DIALER_EXTRA_SEAT_12) on the
 *    owner's dialer subscription; changed only after explicit confirmation, prorated and invoiced now.
 *  - Never touches OTO Voice.
 */
import crypto from "crypto";
import bcrypt from "bcryptjs";
import mongoose from "mongoose";
import User from "../models/User.js";
import Subscription from "../models/Subscription.js";
import { cacheKeys, deleteCachedKey } from "./cache.service.js";
import {
  DIALER_EXTRA_SEAT,
  DIALER_PLAN_SPECS,
  clampSeats,
  computeEffectiveLimits,
  getExtraSeatPriceId,
  resolveDialerPlanKey,
} from "../config/dialerPlans.js";
import { invalidateFairUseCache } from "./dialerFairUseService.js";

const INVITE_TTL_MS = 7 * 86400000;
const SITE = () => String(process.env.FRONTEND_URL || "https://otodial.com").replace(/\/$/, "");
const ACTIVE_MEMBER_STATES = ["invited", "active"];

export class TeamError extends Error {
  constructor(message, { status = 400, code = "TEAM_ERROR", extra = {} } = {}) {
    super(message);
    this.status = status;
    this.code = code;
    this.extra = extra;
  }
}

const oid = (v) => (v instanceof mongoose.Types.ObjectId ? v : new mongoose.Types.ObjectId(String(v)));
const hashToken = (t) => crypto.createHash("sha256").update(String(t)).digest("hex");
const normEmail = (e) => String(e || "").trim().toLowerCase();
const escRe = (s) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

async function invalidateUser(userId) {
  await deleteCachedKey(cacheKeys.userProfile(userId)).catch(() => {});
  memberCtxCache.delete(String(userId));
}

/** The owner's active subscription + plan key + effective limits (null plan for non fair-use plans). */
export async function getOwnerPlan(ownerId) {
  const sub = await Subscription.collection
    .find({ userId: oid(ownerId), status: "active" })
    .sort({ createdAt: -1 })
    .limit(1)
    .next();
  const planKey = sub ? resolveDialerPlanKey(sub) : null;
  const seats = planKey === "super" ? clampSeats(sub?.extraUserSeats || 0) : 0;
  const limits = planKey ? computeEffectiveLimits(planKey, seats) : null;
  return { sub, planKey, seats, limits };
}

async function listMembers(ownerId, states = ACTIVE_MEMBER_STATES) {
  return User.collection
    .find(
      { accountOwnerId: oid(ownerId), teamRole: "member", teamStatus: { $in: states } },
      { projection: { _id: 1, email: 1, name: 1, firstName: 1, lastName: 1, teamStatus: 1, teamJoinedAt: 1, teamInvite: 1, createdAt: 1 } }
    )
    .sort({ createdAt: 1 })
    .toArray();
}

function memberView(m) {
  return {
    id: String(m._id),
    email: m.email,
    name: m.name || [m.firstName, m.lastName].filter(Boolean).join(" ") || "",
    status: m.teamStatus,
    joinedAt: m.teamJoinedAt || null,
    invitedAt: m.teamInvite?.invitedAt || m.createdAt || null,
    inviteExpiresAt: m.teamStatus === "invited" ? m.teamInvite?.expiresAt || null : null,
  };
}

/** Seats needed by the current team = owner + invited/active members, beyond the plan's base users. */
export function requiredExtraSeats(planKey, memberCount) {
  const spec = DIALER_PLAN_SPECS[planKey];
  if (!spec) return 0;
  return Math.max(0, 1 + memberCount - spec.baseUsers);
}

export async function getTeamSummary(ownerId) {
  const { sub, planKey, seats, limits } = await getOwnerPlan(ownerId);
  const members = await listMembers(ownerId);
  const maxUsers = limits?.maxUsers || 1;
  const seatsUsed = 1 + members.length;
  return {
    planKey,
    planName: limits?.planName || null,
    maxUsers,
    seatsUsed,
    extraUserSeats: seats,
    minExtraSeats: planKey === "super" ? requiredExtraSeats(planKey, members.length) : 0,
    canInvite: planKey === "super" && seatsUsed < maxUsers,
    canBuySeats: planKey === "super" && Boolean(getExtraSeatPriceId()) && Boolean(sub?.stripeSubscriptionId),
    seatPriceConfigured: Boolean(getExtraSeatPriceId()),
    stripeManaged: Boolean(sub?.stripeSubscriptionId),
    seatPriceUsd: DIALER_EXTRA_SEAT.priceUsd,
    seatBenefits: {
      users: DIALER_EXTRA_SEAT.usersPerSeat,
      concurrentCalls: DIALER_EXTRA_SEAT.concurrentPerSeat,
      minutes: DIALER_EXTRA_SEAT.minutesPerSeat,
      dailyCalls: DIALER_EXTRA_SEAT.dailyCallsPerSeat,
    },
    limits: limits
      ? {
          maxUsers: limits.maxUsers,
          maxConcurrentCalls: limits.maxConcurrentCalls,
          monthlyFairUseMinutes: limits.monthlyFairUseMinutes,
          dailyOutboundCallCap: limits.dailyOutboundCallCap,
        }
      : null,
    members: members.map(memberView),
  };
}

function inviteEmailHtml({ ownerName, inviteUrl }) {
  const esc = (s) => String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
  <h2 style="margin:0 0 12px;font-size:20px">You're invited to an OTO DIAL team</h2>
  <p style="font-size:15px;line-height:1.6;color:#334155">${esc(ownerName || "Your teammate")} invited you to call and text from their OTO DIAL account. Set your password to get started. This link expires in 7 days.</p>
  <p style="margin:24px 0"><a href="${inviteUrl}" style="background:#4f46e5;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">Accept invite</a></p>
  <p style="font-size:12px;color:#94a3b8;margin-top:24px">OTO DIAL · otodial.com</p></div>`;
}

async function issueInvite(member, owner, { sendEmail }) {
  const token = crypto.randomBytes(32).toString("hex");
  const now = new Date();
  await User.collection.updateOne(
    { _id: member._id },
    { $set: { teamInvite: { tokenHash: hashToken(token), expiresAt: new Date(now.getTime() + INVITE_TTL_MS), invitedAt: now, invitedBy: owner._id } } }
  );
  const inviteUrl = `${SITE()}/team/accept?token=${token}`;
  let emailSent = false;
  if (sendEmail && String(process.env.DIALER_NOTIFY_EMAILS || "true").toLowerCase() !== "false") {
    try {
      const { sendEmailSafe } = await import("./email.service.js");
      const r = await sendEmailSafe(
        {
          to: member.email,
          subject: "You're invited to an OTO DIAL team",
          html: inviteEmailHtml({ ownerName: owner.name || owner.firstName || owner.email, inviteUrl }),
          emailType: "dialer_team_invite",
        },
        "dialer_team_invite"
      );
      emailSent = Boolean(r && r.ok !== false && !r.error);
    } catch {
      emailSent = false;
    }
  }
  return { inviteUrl, emailSent };
}

export async function inviteMember({ ownerId, email, name = "", sendEmail = true }) {
  const owner = await User.collection.findOne({ _id: oid(ownerId) }, { projection: { _id: 1, email: 1, name: 1, firstName: 1, accountOwnerId: 1, teamRole: 1 } });
  if (!owner) throw new TeamError("Account not found", { status: 404 });
  if (owner.teamRole === "member") throw new TeamError("Only the account owner can invite users.", { status: 403, code: "OWNER_ONLY" });
  const { planKey, limits } = await getOwnerPlan(owner._id);
  if (planKey !== "super") {
    throw new TeamError("1 user max — upgrade to Super to add team seats", { status: 403, code: "UPGRADE_REQUIRED", extra: { upgradeUrl: "/billing" } });
  }
  const addr = normEmail(email);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(addr)) throw new TeamError("Enter a valid email address.");
  if (addr === normEmail(owner.email)) throw new TeamError("That's your own email.");
  const existing = await User.collection.findOne({ email: { $regex: `^${escRe(addr)}$`, $options: "i" } }, { projection: { _id: 1, accountOwnerId: 1, teamRole: 1, teamStatus: 1 } });
  if (existing && !(existing.teamRole === "member" && String(existing.accountOwnerId) === String(owner._id) && existing.teamStatus === "removed")) {
    throw new TeamError("That email already has an OTO DIAL account. Invite a different email.", { status: 409, code: "EMAIL_IN_USE" });
  }
  const members = await listMembers(owner._id);
  if (1 + members.length >= limits.maxUsers) {
    throw new TeamError(`All ${limits.maxUsers} seats are in use. Add an extra seat ($12/mo) first.`, { status: 409, code: "SEAT_LIMIT", extra: { maxUsers: limits.maxUsers, seatsUsed: 1 + members.length } });
  }
  let member;
  if (existing) {
    const reSet = { teamStatus: "invited", status: "active" };
    if (String(name || "").trim()) reSet.name = String(name).trim();
    await User.collection.updateOne({ _id: existing._id }, { $set: reSet, $unset: { teamJoinedAt: "", teamRemovedAt: "" } });
    member = await User.collection.findOne({ _id: existing._id });
  } else {
    const unusable = await bcrypt.hash(crypto.randomBytes(24).toString("hex"), 10);
    const doc = await User.create({
      email: addr,
      password: unusable,
      name: String(name || "").trim(),
      isEmailVerified: false,
      accountOwnerId: owner._id,
      teamRole: "member",
      teamStatus: "invited",
    });
    member = doc.toObject();
  }
  await invalidateUser(member._id);
  const { inviteUrl, emailSent } = await issueInvite(member, owner, { sendEmail });
  return { member: memberView({ ...member, teamStatus: "invited" }), inviteUrl, emailSent };
}

export async function resendInvite({ ownerId, memberId, sendEmail = true }) {
  const owner = await User.collection.findOne({ _id: oid(ownerId) }, { projection: { _id: 1, email: 1, name: 1, firstName: 1 } });
  const member = await User.collection.findOne({ _id: oid(memberId), accountOwnerId: oid(ownerId), teamRole: "member", teamStatus: "invited" });
  if (!owner || !member) throw new TeamError("Invite not found", { status: 404 });
  const { inviteUrl, emailSent } = await issueInvite(member, owner, { sendEmail });
  return { member: memberView(member), inviteUrl, emailSent };
}

export async function removeMember({ ownerId, memberId }) {
  const r = await User.collection.findOneAndUpdate(
    { _id: oid(memberId), accountOwnerId: oid(ownerId), teamRole: "member", teamStatus: { $in: ACTIVE_MEMBER_STATES } },
    { $set: { teamStatus: "removed", teamRemovedAt: new Date(), sessions: [] }, $unset: { teamInvite: "" } },
    { returnDocument: "after" }
  );
  const doc = r && r.value !== undefined ? r.value : r;
  if (!doc) throw new TeamError("Team member not found", { status: 404 });
  await invalidateUser(memberId);
  return memberView(doc);
}

export async function previewInvite(token) {
  const m = await User.collection.findOne(
    { "teamInvite.tokenHash": hashToken(token), teamRole: "member", teamStatus: "invited" },
    { projection: { email: 1, name: 1, accountOwnerId: 1, teamInvite: 1 } }
  );
  if (!m || !m.teamInvite?.expiresAt || new Date(m.teamInvite.expiresAt) < new Date()) return null;
  const owner = await User.collection.findOne({ _id: m.accountOwnerId }, { projection: { name: 1, firstName: 1, email: 1 } });
  return { email: m.email, name: m.name || "", ownerName: owner?.name || owner?.firstName || "Your teammate" };
}

export async function acceptInvite({ token, password, name = "" }) {
  if (!token) throw new TeamError("Invite link is invalid.", { status: 400, code: "INVITE_INVALID" });
  if (String(password || "").length < 8) throw new TeamError("Password must be at least 8 characters.");
  const hashed = await bcrypt.hash(String(password), 12);
  const now = new Date();
  const set = { password: hashed, teamStatus: "active", teamJoinedAt: now, isEmailVerified: true, status: "active" };
  if (String(name || "").trim()) set.name = String(name).trim();
  const r = await User.collection.findOneAndUpdate(
    { "teamInvite.tokenHash": hashToken(token), teamRole: "member", teamStatus: "invited", "teamInvite.expiresAt": { $gt: now } },
    { $set: set, $unset: { teamInvite: "" } },
    { returnDocument: "after", projection: { _id: 1, email: 1, accountOwnerId: 1 } }
  );
  const doc = r && r.value !== undefined ? r.value : r;
  if (!doc) throw new TeamError("This invite link is invalid or has expired. Ask the account owner to resend it.", { status: 410, code: "INVITE_EXPIRED" });
  await invalidateUser(doc._id);
  return { userId: String(doc._id), email: doc.email };
}

// ---------- request-time membership resolution (used by authenticateUser) ----------
const memberCtxCache = new Map();
const MEMBER_CTX_TTL_MS = 10000;

/**
 * For a member user: { ownerId, ok, code, error }. ok=false when the invite isn't accepted, the member
 * was removed, the owner is gone, or the owner's plan no longer has a seat for this member.
 */
export async function resolveMemberAccess(user) {
  const key = String(user._id);
  const hit = memberCtxCache.get(key);
  if (hit && hit.exp > Date.now()) return hit.value;
  let value;
  if (user.teamStatus !== "active") {
    value = { ok: false, code: "TEAM_ACCESS_REMOVED", error: "Your access to this team account was removed. Ask the account owner to invite you again." };
  } else {
    const owner = await User.collection.findOne({ _id: oid(user.accountOwnerId) }, { projection: { _id: 1, status: 1 } });
    if (!owner || owner.status !== "active") {
      value = { ok: false, code: "TEAM_OWNER_INACTIVE", error: "The team account is not active." };
    } else {
      const { limits } = await getOwnerPlan(owner._id);
      const allowed = Math.max(0, (limits?.maxUsers || 1) - 1);
      const active = await User.collection
        .find({ accountOwnerId: owner._id, teamRole: "member", teamStatus: "active" }, { projection: { _id: 1 } })
        .sort({ teamJoinedAt: 1, _id: 1 })
        .toArray();
      const idx = active.findIndex((m) => String(m._id) === key);
      value =
        idx >= 0 && idx < allowed
          ? { ok: true, ownerId: String(owner._id) }
          : { ok: false, code: "TEAM_SEAT_INACTIVE", error: "Your team seat isn't active on the owner's plan. Ask the account owner to upgrade or add a seat." };
    }
  }
  memberCtxCache.set(key, { exp: Date.now() + MEMBER_CTX_TTL_MS, value });
  return value;
}

export function clearMemberAccessCache() {
  memberCtxCache.clear();
}

// ---------- Stripe seat billing ----------
function seatItemOf(stripeSub, priceId) {
  return (stripeSub?.items?.data || []).find((it) => (it.price?.id || it.price) === priceId) || null;
}

export async function setSeatsInMongo(subscriptionId, seats, { source = "app", stripeItemId = undefined } = {}) {
  const set = { extraUserSeats: clampSeats(seats), "fairUse.seatsSyncedAt": new Date(), "fairUse.seatsSource": source };
  if (stripeItemId !== undefined) set["fairUse.seatStripeItemId"] = stripeItemId;
  const r = await Subscription.collection.findOneAndUpdate({ _id: oid(subscriptionId) }, { $set: set }, { returnDocument: "after", projection: { userId: 1, extraUserSeats: 1 } });
  const doc = r && r.value !== undefined ? r.value : r;
  if (doc?.userId) {
    invalidateFairUseCache(doc.userId);
    await deleteCachedKey(cacheKeys.subscription(doc.userId)).catch(() => {});
  }
  memberCtxCache.clear();
  return doc;
}

/**
 * Change the number of purchased extra seats. Requires confirm === true (the UI shows the price and
 * proration first). Updates the $12 item quantity on the owner's dialer Stripe subscription with
 * proration invoiced immediately; Mongo is updated only after Stripe accepts (and payment succeeds).
 */
export async function changeExtraSeats({ ownerId, seats, confirm, stripe }) {
  if (confirm !== true) throw new TeamError("Please confirm the seat change.", { status: 400, code: "CONFIRM_REQUIRED" });
  const target = Math.floor(Number(seats));
  if (!Number.isFinite(target) || target < 0) throw new TeamError("Invalid seat count.");
  if (target > DIALER_EXTRA_SEAT.maxSeats) throw new TeamError(`At most ${DIALER_EXTRA_SEAT.maxSeats} extra seats.`);
  const { sub, planKey, seats: current } = await getOwnerPlan(ownerId);
  if (planKey !== "super") throw new TeamError("1 user max — upgrade to Super to add team seats", { status: 403, code: "UPGRADE_REQUIRED", extra: { upgradeUrl: "/billing" } });
  const priceId = getExtraSeatPriceId();
  if (!priceId) throw new TeamError("Extra seats are not available right now.", { status: 503, code: "SEAT_PRICE_MISSING" });
  if (!sub.stripeSubscriptionId) throw new TeamError("Your plan is billed manually. Contact support to add seats.", { status: 409, code: "MANUAL_SUBSCRIPTION" });
  const members = await listMembers(ownerId);
  const minSeats = requiredExtraSeats(planKey, members.length);
  if (target < minSeats) {
    throw new TeamError(`You have ${1 + members.length} users on this account. Remove a team member before removing a seat.`, { status: 409, code: "SEATS_IN_USE", extra: { minExtraSeats: minSeats } });
  }
  if (target === current) return { seats: current, changed: false };
  if (!stripe) throw new TeamError("Billing is not configured.", { status: 503, code: "STRIPE_MISSING" });

  const stripeSub = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
  if (!stripeSub || !["active", "trialing"].includes(stripeSub.status)) {
    throw new TeamError("Your plan subscription isn't active in billing. Update your payment method first.", { status: 409, code: "STRIPE_SUB_INACTIVE" });
  }
  const item = seatItemOf(stripeSub, priceId);
  const common = { proration_behavior: "always_invoice", payment_behavior: "error_if_incomplete" };
  let itemId = item?.id || null;
  try {
    if (target === 0) {
      if (item) await stripe.subscriptionItems.del(item.id, { proration_behavior: "always_invoice" });
      itemId = null;
    } else if (item) {
      await stripe.subscriptionItems.update(item.id, { quantity: target, ...common });
    } else {
      const created = await stripe.subscriptionItems.create({
        subscription: stripeSub.id,
        price: priceId,
        quantity: target,
        metadata: { app: "otodial_dialer", kind: "dialer_extra_seat" },
        ...common,
      });
      itemId = created.id;
    }
  } catch (err) {
    const msg = err?.raw?.message || err?.message || "Payment failed";
    throw new TeamError(`Seat change was not applied: ${msg}`, { status: 402, code: "SEAT_PAYMENT_FAILED" });
  }
  await setSeatsInMongo(sub._id, target, { source: "app", stripeItemId: itemId });
  return { seats: target, changed: true, previous: current };
}

/** Mirror the Stripe seat quantity onto Mongo (reconciliation / webhook). Never lowers below 0. */
export async function syncSeatsFromStripeSub(sub, stripeSub, { source = "reconcile" } = {}) {
  const priceId = getExtraSeatPriceId();
  if (!priceId || !sub?._id || !stripeSub) return { changed: false };
  const item = seatItemOf(stripeSub, priceId);
  const qty = item ? Math.max(0, Number(item.quantity || 0)) : 0;
  if (clampSeats(qty) === clampSeats(sub.extraUserSeats || 0)) return { changed: false, seats: qty };
  await setSeatsInMongo(sub._id, qty, { source, stripeItemId: item?.id || null });
  return { changed: true, seats: qty, previous: sub.extraUserSeats || 0 };
}

export async function reconcileSeatQuantities({ stripe }) {
  const priceId = getExtraSeatPriceId();
  if (!stripe || !priceId) return { checked: 0, changed: 0 };
  const subs = await Subscription.collection
    .find({ status: "active", stripeSubscriptionId: { $nin: [null, ""] } }, { projection: { _id: 1, userId: 1, stripeSubscriptionId: 1, extraUserSeats: 1, planType: 1, planKey: 1, planName: 1, stripePriceId: 1 } })
    .toArray();
  let checked = 0;
  let changed = 0;
  for (const sub of subs) {
    if (resolveDialerPlanKey(sub) !== "super" && !(sub.extraUserSeats > 0)) continue;
    try {
      const s = await stripe.subscriptions.retrieve(sub.stripeSubscriptionId);
      checked += 1;
      const r = await syncSeatsFromStripeSub(sub, s, { source: "reconcile" });
      if (r.changed) changed += 1;
    } catch (err) {
      console.warn("[TEAM] seat reconcile failed", String(sub._id), err?.message || err);
    }
  }
  return { checked, changed };
}

export default {
  getTeamSummary,
  inviteMember,
  resendInvite,
  removeMember,
  previewInvite,
  acceptInvite,
  resolveMemberAccess,
  changeExtraSeats,
  syncSeatsFromStripeSub,
  reconcileSeatQuantities,
  requiredExtraSeats,
};

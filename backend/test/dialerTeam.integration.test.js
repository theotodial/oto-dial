/**
 * OTO DIAL team seats ($12 Extra User + Concurrent Line), member access mapping and $3.99 extra
 * numbers, against an in-memory MongoDB. Skipped when mongodb-memory-server is not installed
 * (set MMS_MODULE to its path to run). Stripe is a local fake; no network, no emails.
 */
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";

process.env.DIALER_NOTIFY_EMAILS = "false";
process.env.DIALER_FAIR_USE_WORKER = "false";
process.env.STRIPE_PRICE_DIALER_EXTRA_SEAT_12 = "price_test_seat_12";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-team";
delete process.env.REDIS_URL;

let MMS = null;
try {
  MMS = await import(process.env.MMS_MODULE || "mongodb-memory-server");
} catch {
  MMS = null;
}
const skip = !MMS && "mongodb-memory-server not installed";

let server;
let S;
let M;
let auth;
const { ObjectId } = mongoose.Types;
const BASIC_PRICE = "price_1SlbCBCxZc7GK7QKVTtMnI97";
const SUPER_PRICE = "price_1SxHV2CxZc7GK7QKydR5iwQH";
const SEAT_PRICE = "price_test_seat_12";

before(async () => {
  if (skip) return;
  server = await MMS.MongoMemoryServer.create();
  await mongoose.connect(server.getUri("team"));
  S = {
    fu: await import("../src/services/dialerFairUseService.js"),
    wallet: await import("../src/services/dialerWalletService.js"),
    team: await import("../src/services/dialerTeamService.js"),
    nums: await import("../src/services/dialerNumberBillingService.js"),
    plans: await import("../src/config/dialerPlans.js"),
  };
  M = {
    User: (await import("../src/models/User.js")).default,
    Subscription: (await import("../src/models/Subscription.js")).default,
    PhoneNumber: (await import("../src/models/PhoneNumber.js")).default,
  };
  auth = (await import("../src/middleware/authenticateUser.js")).default;
  await S.wallet.ensureDialerWalletIndexes();
});

after(async () => {
  if (skip) return;
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  if (skip) return;
  const db = mongoose.connection.db;
  for (const c of ["users", "subscriptions", "phonenumbers", "dialer_wallets", "dialer_wallet_ledger"]) {
    await db.collection(c).deleteMany({});
  }
  S.team.clearMemberAccessCache();
  S.fu.invalidateFairUseCache();
});

async function makeOwner({ plan = "super", seats = 0, stripe = true, walletUsd = 0 } = {}) {
  const userId = new ObjectId();
  await M.User.collection.insertOne({ _id: userId, email: `owner${userId}@example.test`, name: "Owner", status: "active" });
  const subId = new ObjectId();
  const now = new Date();
  await M.Subscription.collection.insertOne({
    _id: subId,
    userId,
    planName: plan === "basic" ? "Basic Plan" : "Super Plan",
    planKey: plan === "basic" ? "Basic Plan" : "Super Plan",
    planType: plan,
    stripePriceId: plan === "basic" ? BASIC_PRICE : SUPER_PRICE,
    stripeSubscriptionId: stripe ? `sub_${userId}` : null,
    status: "active",
    periodStart: new Date(now.getTime() - 5 * 86400000),
    periodEnd: new Date(now.getTime() + 25 * 86400000),
    extraUserSeats: seats,
    createdAt: now,
  });
  if (walletUsd > 0) {
    await S.wallet.creditWallet({ userId, amountMills: Math.round(walletUsd * 1000), type: "topup", idempotencyKey: `seed:${userId}` });
  }
  return { userId, subId };
}

function fakeStripe({ items = [], status = "active", failUpdate = false } = {}) {
  const calls = [];
  const state = { items: items.map((i) => ({ ...i })) };
  return {
    calls,
    state,
    subscriptions: {
      retrieve: async (id) => ({ id, status, items: { data: state.items.map((i) => ({ ...i, price: { id: i.price } })) } }),
    },
    subscriptionItems: {
      create: async (p) => {
        calls.push(["create", p]);
        if (failUpdate) throw Object.assign(new Error("card_declined"), { raw: { message: "Your card was declined." } });
        const it = { id: `si_${state.items.length + 1}`, price: p.price, quantity: p.quantity };
        state.items.push(it);
        return it;
      },
      update: async (id, p) => {
        calls.push(["update", id, p]);
        if (failUpdate) throw Object.assign(new Error("card_declined"), { raw: { message: "Your card was declined." } });
        const it = state.items.find((i) => i.id === id);
        it.quantity = p.quantity;
        return it;
      },
      del: async (id, p) => {
        calls.push(["del", id, p]);
        state.items = state.items.filter((i) => i.id !== id);
        return { id, deleted: true };
      },
    },
  };
}

const tokenOf = (url) => new URL(url).searchParams.get("token");

async function runAuth(userId, url, method = "GET") {
  const token = jwt.sign({ userId: String(userId) }, process.env.JWT_SECRET);
  const req = { headers: { authorization: `Bearer ${token}` }, originalUrl: url, url, method };
  let statusCode = 200;
  let body = null;
  let nexted = false;
  const res = { status(c) { statusCode = c; return this; }, json(b) { body = b; return this; } };
  await auth(req, res, () => { nexted = true; });
  return { req, statusCode, body, nexted };
}

test("seat formulas: Super 0 seats = 2/2/2500/300, 1 seat = 3/3/3500/450; Basic locked at 1/1", { skip }, async () => {
  const s0 = S.plans.computeEffectiveLimits("super", 0);
  assert.deepEqual([s0.maxUsers, s0.maxConcurrentCalls, s0.monthlyFairUseMinutes, s0.dailyOutboundCallCap], [2, 2, 2500, 300]);
  const s1 = S.plans.computeEffectiveLimits("super", 1);
  assert.deepEqual([s1.maxUsers, s1.maxConcurrentCalls, s1.monthlyFairUseMinutes, s1.dailyOutboundCallCap], [3, 3, 3500, 450]);
  const b = S.plans.computeEffectiveLimits("basic", 3);
  assert.deepEqual([b.maxUsers, b.maxConcurrentCalls, b.monthlyFairUseMinutes, b.dailyOutboundCallCap], [1, 1, 1500, 150]);
});

test("invites: Basic blocked; Super invites 1, seat limit enforced; accept -> member mapped onto owner; remove revokes", { skip }, async () => {
  const basic = await makeOwner({ plan: "basic" });
  await assert.rejects(S.team.inviteMember({ ownerId: basic.userId, email: "x@example.test", sendEmail: false }), (e) => e.code === "UPGRADE_REQUIRED" && /upgrade to Super/.test(e.message));

  const o = await makeOwner({ plan: "super" });
  const inv = await S.team.inviteMember({ ownerId: o.userId, email: "Mate@Example.test", name: "Mate", sendEmail: false });
  assert.equal(inv.emailSent, false);
  assert.match(inv.inviteUrl, /\/team\/accept\?token=[0-9a-f]{64}$/);
  await assert.rejects(S.team.inviteMember({ ownerId: o.userId, email: "third@example.test", sendEmail: false }), (e) => e.code === "SEAT_LIMIT");
  await assert.rejects(S.team.inviteMember({ ownerId: o.userId, email: `owner${o.userId}@example.test`, sendEmail: false }));

  let sum = await S.team.getTeamSummary(o.userId);
  assert.equal(sum.seatsUsed, 2);
  assert.equal(sum.maxUsers, 2);
  assert.equal(sum.members[0].status, "invited");

  const memberId = sum.members[0].id;
  // not accepted yet -> shared dialer paths refused
  let a = await runAuth(memberId, "/api/calls/initiate", "POST");
  assert.equal(a.statusCode, 403);
  assert.equal(a.body.code, "TEAM_ACCESS_REMOVED");

  assert.ok(await S.team.previewInvite(tokenOf(inv.inviteUrl)));
  await assert.rejects(S.team.acceptInvite({ token: tokenOf(inv.inviteUrl), password: "short" }));
  const acc = await S.team.acceptInvite({ token: tokenOf(inv.inviteUrl), password: "correct-horse-1", name: "Mate One" });
  assert.equal(acc.email, "mate@example.test");
  await assert.rejects(S.team.acceptInvite({ token: tokenOf(inv.inviteUrl), password: "correct-horse-1" }), (e) => e.code === "INVITE_EXPIRED");
  S.team.clearMemberAccessCache();

  a = await runAuth(memberId, "/api/calls/initiate", "POST");
  assert.equal(a.nexted, true);
  assert.equal(String(a.req.userId), String(o.userId));
  assert.equal(String(a.req.actorUserId), String(memberId));
  assert.equal(a.req.teamMember, true);

  a = await runAuth(memberId, "/api/users/me");
  assert.equal(a.nexted, true);
  assert.equal(String(a.req.userId), String(memberId), "profile routes stay on the member");
  a = await runAuth(memberId, "/api/otovoice/agents");
  assert.equal(String(a.req.userId), String(memberId), "OTO Voice never mapped");
  a = await runAuth(memberId, "/api/numbers/purchase", "POST");
  assert.equal(a.statusCode, 403);
  assert.equal(a.body.code, "OWNER_ONLY");
  a = await runAuth(memberId, "/api/subscription/buy", "POST");
  assert.equal(a.body.code, "OWNER_ONLY");
  a = await runAuth(memberId, "/api/dialer-plan/usage");
  assert.equal(String(a.req.userId), String(o.userId));

  // owner downgraded to Basic -> member seat inactive
  await M.Subscription.collection.updateOne({ _id: o.subId }, { $set: { stripePriceId: BASIC_PRICE, planType: "basic", planName: "Basic Plan", planKey: "Basic Plan" } });
  S.team.clearMemberAccessCache();
  a = await runAuth(memberId, "/api/calls/initiate", "POST");
  assert.equal(a.body.code, "TEAM_SEAT_INACTIVE");
  await M.Subscription.collection.updateOne({ _id: o.subId }, { $set: { stripePriceId: SUPER_PRICE, planType: "super", planName: "Super Plan", planKey: "Super Plan" } });

  await S.team.removeMember({ ownerId: o.userId, memberId });
  a = await runAuth(memberId, "/api/calls/initiate", "POST");
  assert.equal(a.body.code, "TEAM_ACCESS_REMOVED");
  sum = await S.team.getTeamSummary(o.userId);
  assert.equal(sum.seatsUsed, 1);
  // a removed member can be re-invited
  const again = await S.team.inviteMember({ ownerId: o.userId, email: "mate@example.test", sendEmail: false });
  assert.equal(again.member.status, "invited");
});

test("seats: explicit confirm, Stripe item qty with proration, limits 3/3/3500/450, removal blocked below members", { skip }, async () => {
  const o = await makeOwner({ plan: "super" });
  const stripe = fakeStripe();
  await assert.rejects(S.team.changeExtraSeats({ ownerId: o.userId, seats: 1, stripe }), (e) => e.code === "CONFIRM_REQUIRED");
  assert.equal(stripe.calls.length, 0);

  const r = await S.team.changeExtraSeats({ ownerId: o.userId, seats: 1, confirm: true, stripe });
  assert.equal(r.seats, 1);
  assert.equal(stripe.calls[0][0], "create");
  assert.equal(stripe.calls[0][1].price, SEAT_PRICE);
  assert.equal(stripe.calls[0][1].quantity, 1);
  assert.equal(stripe.calls[0][1].proration_behavior, "always_invoice");
  assert.equal(stripe.calls[0][1].payment_behavior, "error_if_incomplete");
  const ctx = await S.fu.getFairUseContext(o.userId, { fresh: true });
  assert.deepEqual([ctx.limits.maxUsers, ctx.limits.maxConcurrentCalls, ctx.limits.monthlyFairUseMinutes, ctx.limits.dailyOutboundCallCap], [3, 3, 3500, 450]);

  await S.team.inviteMember({ ownerId: o.userId, email: "a@example.test", sendEmail: false });
  await S.team.inviteMember({ ownerId: o.userId, email: "b@example.test", sendEmail: false });
  await assert.rejects(S.team.inviteMember({ ownerId: o.userId, email: "c@example.test", sendEmail: false }), (e) => e.code === "SEAT_LIMIT");
  await assert.rejects(S.team.changeExtraSeats({ ownerId: o.userId, seats: 0, confirm: true, stripe }), (e) => e.code === "SEATS_IN_USE");

  const r2 = await S.team.changeExtraSeats({ ownerId: o.userId, seats: 2, confirm: true, stripe });
  assert.equal(r2.seats, 2);
  assert.equal(stripe.calls.at(-1)[0], "update");
  assert.equal(stripe.calls.at(-1)[2].quantity, 2);

  // payment failure leaves Mongo unchanged
  const failing = fakeStripe({ items: stripe.state.items, failUpdate: true });
  await assert.rejects(S.team.changeExtraSeats({ ownerId: o.userId, seats: 3, confirm: true, stripe: failing }), (e) => e.code === "SEAT_PAYMENT_FAILED");
  assert.equal((await M.Subscription.collection.findOne({ _id: o.subId })).extraUserSeats, 2);

  // Basic and manual subscriptions can't buy seats
  const basic = await makeOwner({ plan: "basic" });
  await assert.rejects(S.team.changeExtraSeats({ ownerId: basic.userId, seats: 1, confirm: true, stripe }), (e) => e.code === "UPGRADE_REQUIRED");
  const manual = await makeOwner({ plan: "super", stripe: false });
  await assert.rejects(S.team.changeExtraSeats({ ownerId: manual.userId, seats: 1, confirm: true, stripe }), (e) => e.code === "MANUAL_SUBSCRIPTION");
});

test("seat reconciliation mirrors the Stripe item quantity (missed webhook / portal change)", { skip }, async () => {
  const o = await makeOwner({ plan: "super", seats: 0 });
  const stripe = fakeStripe({ items: [{ id: "si_x", price: SEAT_PRICE, quantity: 2 }, { id: "si_plan", price: SUPER_PRICE, quantity: 1 }] });
  let r = await S.team.reconcileSeatQuantities({ stripe });
  assert.equal(r.changed, 1);
  assert.equal((await M.Subscription.collection.findOne({ _id: o.subId })).extraUserSeats, 2);
  r = await S.team.reconcileSeatQuantities({ stripe });
  assert.equal(r.changed, 0, "idempotent");
  stripe.state.items = stripe.state.items.filter((i) => i.price !== SEAT_PRICE);
  await S.team.reconcileSeatQuantities({ stripe });
  assert.equal((await M.Subscription.collection.findOne({ _id: o.subId })).extraUserSeats, 0);
});

test("extra numbers: 1 included, $3.99 from wallet up front, refund on failure, 30-day renewal, past due flag", { skip }, async () => {
  const o = await makeOwner({ plan: "basic", walletUsd: 0 });
  let a = await S.nums.getNumberAllowance(o.userId);
  assert.equal(a.fairUse, true);
  assert.equal(a.isExtra, false, "first number is included");
  await M.PhoneNumber.collection.insertOne({ userId: o.userId, phoneNumber: "+15550000001", status: "active" });
  a = await S.nums.getNumberAllowance(o.userId);
  assert.equal(a.isExtra, true);
  assert.equal(a.priceUsd, 3.99);

  assert.equal((await S.nums.chargeExtraNumberPurchase({ userId: o.userId, phoneNumber: "+15550000002" })).ok, false, "$0 wallet blocks");
  await S.wallet.creditWallet({ userId: o.userId, amountMills: 10000, type: "topup", idempotencyKey: "t1" });
  const c = await S.nums.chargeExtraNumberPurchase({ userId: o.userId, phoneNumber: "+15550000002" });
  assert.equal(c.ok, true);
  assert.equal(await S.wallet.getWalletBalanceMills(o.userId), 6010);
  await S.nums.refundExtraNumberPurchase({ userId: o.userId, chargeKey: c.chargeKey, phoneNumber: "+15550000002" });
  await S.nums.refundExtraNumberPurchase({ userId: o.userId, chargeKey: c.chargeKey, phoneNumber: "+15550000002" });
  assert.equal(await S.wallet.getWalletBalanceMills(o.userId), 10000, "refund once");

  const c2 = await S.nums.chargeExtraNumberPurchase({ userId: o.userId, phoneNumber: "+15550000002" });
  await M.PhoneNumber.collection.insertOne({ userId: o.userId, phoneNumber: "+15550000002", status: "active" });
  const t0 = new Date();
  await S.nums.recordExtraNumber({ subscriptionId: o.subId, phoneNumber: "+15550000002", chargeKey: c2.chargeKey, now: t0 });
  assert.equal(await S.wallet.getWalletBalanceMills(o.userId), 6010);

  const later = new Date(t0.getTime() + 31 * 86400000);
  let run = await S.nums.runExtraNumberBilling({ now: later, notify: false });
  assert.equal(run.charged, 1);
  assert.equal(await S.wallet.getWalletBalanceMills(o.userId), 2020);
  run = await S.nums.runExtraNumberBilling({ now: later, notify: false });
  assert.equal(run.charged, 0, "idempotent within the period");

  const later2 = new Date(t0.getTime() + 61 * 86400000);
  run = await S.nums.runExtraNumberBilling({ now: later2, notify: false });
  assert.equal(run.pastDue, 1);
  assert.equal(await S.wallet.getWalletBalanceMills(o.userId), 2020, "never negative");
  assert.equal(await S.nums.hasPastDueExtraNumber(o.subId), true);

  await S.wallet.creditWallet({ userId: o.userId, amountMills: 5000, type: "topup", idempotencyKey: "t2" });
  run = await S.nums.runExtraNumberBilling({ now: later2, notify: false });
  assert.equal(run.charged, 1);
  assert.equal(await S.nums.hasPastDueExtraNumber(o.subId), false);

  // releasing the extra number ends billing
  await M.PhoneNumber.collection.updateOne({ phoneNumber: "+15550000002" }, { $set: { status: "released" } });
  run = await S.nums.runExtraNumberBilling({ now: new Date(t0.getTime() + 95 * 86400000), notify: false });
  assert.equal(run.ended, 1);
  assert.equal(run.charged, 0);
});

test("OTO Voice untouched by team + numbers flows", { skip }, async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  assert.equal(names.some((n) => /otovoice/i.test(n)), false);
});

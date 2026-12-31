/**
 * OTO DIAL fair-use integration tests against an in-memory MongoDB (mongodb-memory-server).
 * Skipped when mongodb-memory-server is not installed (set MMS_MODULE to its path to run).
 */
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

process.env.DIALER_NOTIFY_EMAILS = "false";
process.env.DIALER_FAIR_USE_WORKER = "false";
process.env.DIALER_SMS_SKIP_TELNYX = "true";

let MMS = null;
try {
  MMS = await import(process.env.MMS_MODULE || "mongodb-memory-server");
} catch {
  MMS = null;
}
const skip = !MMS && "mongodb-memory-server not installed";
const HERE = path.dirname(fileURLToPath(import.meta.url));

let server;
let S; // services
let M; // models
const { ObjectId } = mongoose.Types;
const BASIC_PRICE = "price_1SlbCBCxZc7GK7QKVTtMnI97";
const SUPER_PRICE = "price_1SxHV2CxZc7GK7QKydR5iwQH";

before(async () => {
  if (skip) return;
  server = await MMS.MongoMemoryServer.create();
  await mongoose.connect(server.getUri("fairuse"));
  S = {
    fu: await import("../src/services/dialerFairUseService.js"),
    wallet: await import("../src/services/dialerWalletService.js"),
    sdc: await import("../src/services/dialerSdcService.js"),
  };
  M = {
    User: (await import("../src/models/User.js")).default,
    Subscription: (await import("../src/models/Subscription.js")).default,
    Call: (await import("../src/models/Call.js")).default,
    StripeInvoice: (await import("../src/models/StripeInvoice.js")).default,
  };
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
  for (const c of ["users", "subscriptions", "calls", "dialer_wallets", "dialer_sms_holds", "stripeinvoices"]) {
    await db.collection(c).deleteMany({});
  }
  await db.collection("dialer_wallet_ledger").deleteMany({});
});

async function makeAccount({ plan = "basic", seats = 0, stripe = true, walletUsd = 0, fairUse = {} } = {}) {
  const userId = new ObjectId();
  await M.User.collection.insertOne({ _id: userId, email: `t${userId}@example.test`, name: "Test", status: "active" });
  const now = new Date();
  const subId = new ObjectId();
  await M.Subscription.collection.insertOne({
    _id: subId,
    userId,
    planName: plan === "basic" ? "Basic Plan" : "Super Plan",
    planKey: plan === "basic" ? "Basic Plan" : "Super Plan",
    planType: plan,
    stripePriceId: plan === "basic" ? BASIC_PRICE : SUPER_PRICE,
    stripeSubscriptionId: stripe ? `sub_${userId}` : null,
    stripeCustomerId: stripe ? `cus_${userId}` : null,
    status: "active",
    periodStart: new Date(now.getTime() - 5 * 86400000),
    periodEnd: new Date(now.getTime() + 25 * 86400000),
    extraUserSeats: seats,
    createdAt: now,
  });
  const ctx = await S.fu.getFairUseContext(userId, { fresh: true });
  if (Object.keys(fairUse).length) {
    const set = {};
    for (const [k, v] of Object.entries(fairUse)) set[`fairUse.${k}`] = v;
    await M.Subscription.collection.updateOne({ _id: subId }, { $set: set });
  }
  if (walletUsd > 0) {
    await S.wallet.creditWallet({ userId, amountMills: Math.round(walletUsd * 1000), type: "topup", idempotencyKey: `seed:${userId}` });
  }
  S.fu.invalidateFairUseCache(userId);
  return { userId, subId, ctx };
}

async function activeCall(userId, direction = "outbound") {
  await M.Call.collection.insertOne({ user: userId, direction, status: "in-progress", createdAt: new Date(), updatedAt: new Date() });
}

async function finishedCall(userId, seconds, extra = {}) {
  const now = new Date();
  const r = await M.Call.collection.insertOne({
    user: userId,
    direction: "outbound",
    status: "completed",
    callAnsweredAt: new Date(now.getTime() - seconds * 1000),
    callEndedAt: now,
    billedSeconds: seconds,
    createdAt: new Date(now.getTime() - seconds * 1000 - 5000),
    updatedAt: now,
    ...extra,
  });
  return r.insertedId;
}

const balance = (userId) => S.wallet.getWalletBalanceMills(userId);
const freshSub = (subId) => M.Subscription.collection.findOne({ _id: subId });

test("wallet: idempotent credit, strict debit, partial never negative, concurrent debits atomic", { skip }, async () => {
  const uid = new ObjectId();
  await S.wallet.creditWallet({ userId: uid, amountMills: 1000, idempotencyKey: "k1" });
  const dup = await S.wallet.creditWallet({ userId: uid, amountMills: 1000, idempotencyKey: "k1" });
  assert.equal(dup.duplicate, true);
  assert.equal(await balance(uid), 1000);
  const results = await Promise.all(
    Array.from({ length: 10 }, (_, i) => S.wallet.debitWallet({ userId: uid, amountMills: 300, type: "sms", idempotencyKey: `d${i}` }))
  );
  assert.equal(results.filter((r) => r.ok).length, 3);
  assert.equal(await balance(uid), 100);
  const partial = await S.wallet.debitWallet({ userId: uid, amountMills: 250, type: "voice_overage", idempotencyKey: "p1", allowPartial: true });
  assert.equal(partial.appliedMills, 100);
  assert.equal(partial.shortfallMills, 150);
  assert.equal(await balance(uid), 0);
  const strict = await S.wallet.debitWallet({ userId: uid, amountMills: 20, type: "sms", idempotencyKey: "s-empty" });
  assert.equal(strict.ok, false);
  assert.equal(strict.code, "INSUFFICIENT_WALLET");
  assert.equal(await balance(uid), 0);
});

test("Basic: 1 concurrent call, 1 CPS, 150 calls/day", { skip }, async () => {
  const { userId, subId } = await makeAccount({ plan: "basic" });
  const first = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(first.ok, true);
  const cps = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(cps.code, "CPS_LIMIT");
  await activeCall(userId);
  await M.User.collection.updateOne({ _id: userId }, { $set: { "dialerGuard.lastOutboundCallAt": new Date(0) } });
  const conc = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(conc.code, "CONCURRENCY_LIMIT");
  assert.equal(conc.httpStatus, 429);
  assert.match(conc.error, /Concurrent call limit reached/);
  await M.Call.collection.deleteMany({ user: userId });
  await M.Subscription.collection.updateOne({ _id: subId }, { $set: { "fairUse.dailyOutboundCalls": 150, "fairUse.dailyKey": S.fu.utcDayKey() } });
  S.fu.invalidateFairUseCache(userId);
  // Enough connected calls so the cold-call connect-rate block does not fire before the daily cap.
  await M.Call.collection.insertMany(Array.from({ length: 80 }, () => ({ user: userId, direction: "outbound", status: "completed", callAnsweredAt: new Date(), createdAt: new Date(), updatedAt: new Date() })));
  const daily = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(daily.code, "DAILY_CALL_CAP");
  assert.match(daily.error, /temporarily paused on this account/);
  assert.doesNotMatch(daily.error, /150|limit/);
  assert.equal(daily.limit, undefined);
});

test("concurrency race: post-create slot check keeps only the oldest N active calls; daily reservation released", { skip }, async () => {
  const b = await makeAccount({ plan: "basic" });
  const mk = async () =>
    (await M.Call.collection.insertOne({ user: b.userId, direction: "outbound", status: "initiated", createdAt: new Date(), updatedAt: new Date() })).insertedId;
  // Two Basic dials raced past the pre-create count: exactly one keeps its slot.
  const c1 = await mk();
  const c2 = await mk();
  assert.equal((await S.fu.confirmConcurrencySlot({ accountUserId: b.userId, callId: c1, limit: 1 })).ok, true);
  const lost = await S.fu.confirmConcurrencySlot({ accountUserId: b.userId, callId: c2, limit: 1 });
  assert.equal(lost.ok, false);
  assert.equal(lost.limit, 1);
  // Super (2 lines): second line fits, a third racing call does not.
  const s = await makeAccount({ plan: "super" });
  const mks = async () =>
    (await M.Call.collection.insertOne({ user: s.userId, direction: "outbound", status: "in-progress", createdAt: new Date(), updatedAt: new Date() })).insertedId;
  const s1 = await mks();
  const s2 = await mks();
  const s3 = await mks();
  assert.equal((await S.fu.confirmConcurrencySlot({ accountUserId: s.userId, callId: s1, limit: 2 })).ok, true);
  assert.equal((await S.fu.confirmConcurrencySlot({ accountUserId: s.userId, callId: s2, limit: 2 })).ok, true);
  assert.equal((await S.fu.confirmConcurrencySlot({ accountUserId: s.userId, callId: s3, limit: 2 })).ok, false);
  // Ended calls free their slot.
  await M.Call.collection.updateOne({ _id: s1 }, { $set: { status: "completed" } });
  assert.equal((await S.fu.confirmConcurrencySlot({ accountUserId: s.userId, callId: s3, limit: 2 })).ok, true);
  // Refused call gives its daily reservation back (never below 0).
  await M.Subscription.collection.updateOne({ _id: s.subId }, { $set: { "fairUse.dailyOutboundCalls": 3, "fairUse.dailyKey": S.fu.utcDayKey() } });
  await S.fu.releaseDailyOutboundCall(s.subId);
  assert.equal((await M.Subscription.collection.findOne({ _id: s.subId })).fairUse.dailyOutboundCalls, 2);
  await M.Subscription.collection.updateOne({ _id: s.subId }, { $set: { "fairUse.dailyOutboundCalls": 0 } });
  await S.fu.releaseDailyOutboundCall(s.subId);
  assert.equal((await M.Subscription.collection.findOne({ _id: s.subId })).fairUse.dailyOutboundCalls, 0);
});

test("Super: 2 concurrent calls (0 seats) and 3 with 1 extra seat; 300 vs 450 calls/day", { skip }, async () => {
  const a = await makeAccount({ plan: "super" });
  await activeCall(a.userId);
  assert.equal((await S.fu.checkOutboundCallAllowed({ accountUserId: a.userId, actorUserId: a.userId })).ok, true);
  await activeCall(a.userId);
  await M.User.collection.updateOne({ _id: a.userId }, { $set: { "dialerGuard.lastOutboundCallAt": new Date(0) } });
  const blocked = await S.fu.checkOutboundCallAllowed({ accountUserId: a.userId, actorUserId: a.userId });
  assert.equal(blocked.code, "CONCURRENCY_LIMIT");
  assert.match(blocked.error, /Concurrent call limit reached/);

  const b = await makeAccount({ plan: "super", seats: 1 });
  assert.equal(b.ctx.limits.maxConcurrentCalls, 3);
  assert.equal(b.ctx.limits.monthlyFairUseMinutes, 3500);
  assert.equal(b.ctx.limits.dailyOutboundCallCap, 450);
  assert.equal(b.ctx.limits.maxUsers, 3);
  await activeCall(b.userId);
  await activeCall(b.userId, "inbound");
  assert.equal((await S.fu.checkOutboundCallAllowed({ accountUserId: b.userId, actorUserId: b.userId })).ok, true);
  await M.Subscription.collection.updateOne({ _id: b.subId }, { $set: { "fairUse.dailyOutboundCalls": 449, "fairUse.dailyKey": S.fu.utcDayKey() } });
  await M.Call.collection.deleteMany({ user: b.userId });
  await M.User.collection.updateOne({ _id: b.userId }, { $set: { "dialerGuard.lastOutboundCallAt": new Date(0) } });
  S.fu.invalidateFairUseCache(b.userId);
  await M.Call.collection.insertMany(Array.from({ length: 300 }, () => ({ user: b.userId, direction: "outbound", status: "completed", callAnsweredAt: new Date(), createdAt: new Date(), updatedAt: new Date() })));
  assert.equal((await S.fu.checkOutboundCallAllowed({ accountUserId: b.userId, actorUserId: b.userId })).ok, true);
  await M.User.collection.updateOne({ _id: b.userId }, { $set: { "dialerGuard.lastOutboundCallAt": new Date(0) } });
  assert.equal((await S.fu.checkOutboundCallAllowed({ accountUserId: b.userId, actorUserId: b.userId })).code, "DAILY_CALL_CAP");
});

test("metering: under cap no wallet; overage $0.015/min; idempotent; $0 wallet blocks new calls", { skip }, async () => {
  const { userId, subId } = await makeAccount({ plan: "basic", walletUsd: 0.03, fairUse: { monthlyMinutesUsed: 1497 } });
  const c1 = await finishedCall(userId, 60);
  const r1 = await S.fu.meterCompletedCall(c1);
  assert.equal(r1.minutes, 1);
  assert.equal(r1.overageMinutes, 0);
  assert.equal(await balance(userId), 30);
  const c2 = await finishedCall(userId, 125); // 3 min: 2 under cap (1498,1499->1500?) -> 1500 cap reached at +2, 1 over
  const r2 = await S.fu.meterCompletedCall(c2);
  assert.equal(r2.minutes, 3);
  assert.equal(r2.overageMinutes, 1);
  assert.equal(await balance(userId), 15);
  const again = await S.fu.meterCompletedCall(c2);
  assert.equal(again.duplicate, true);
  assert.equal((await freshSub(subId)).fairUse.monthlyMinutesUsed, 1501);
  const c3 = await finishedCall(userId, 180); // 3 min over, only 15 mills left
  const r3 = await S.fu.meterCompletedCall(c3);
  assert.equal(r3.charge.appliedMills, 15);
  assert.equal(r3.charge.shortfallMills, 30);
  assert.equal(await balance(userId), 0, "wallet never negative");
  await M.User.collection.updateOne({ _id: userId }, { $set: { "dialerGuard.lastOutboundCallAt": new Date(0) } });
  const gate = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(gate.code, "FAIR_USE_WALLET_EMPTY");
  assert.equal(gate.httpStatus, 402);
  assert.equal(gate.topUpUrl, "/billing#wallet");
  await S.wallet.creditWallet({ userId, amountMills: 10000, idempotencyKey: "topup-x" });
  S.fu.invalidateFairUseCache(userId);
  assert.equal((await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId })).ok, true);
});

test("hard block: unanswered and ringing caps stop cold-call drain", { skip }, async () => {
  const { userId } = await makeAccount({ plan: "basic" });
  const now = new Date();
  for (let i = 0; i < 50; i += 1) {
    await M.Call.collection.insertOne({
      user: userId,
      direction: "outbound",
      status: "no-answer",
      ringingDuration: 20,
      callRingingAt: now,
      callEndedAt: now,
      createdAt: now,
      updatedAt: now,
    });
  }
  const unanswered = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(unanswered.code, "DAILY_UNANSWERED_CAP");

  const ring = await makeAccount({ plan: "basic" });
  await M.Call.collection.insertOne({
    user: ring.userId,
    direction: "outbound",
    status: "no-answer",
    ringingDuration: 1200,
    createdAt: now,
    updatedAt: now,
  });
  const ringing = await S.fu.checkOutboundCallAllowed({ accountUserId: ring.userId, actorUserId: ring.userId });
  assert.equal(ringing.code, "DAILY_RINGING_CAP");

  const cold = await makeAccount({ plan: "basic", fairUse: { dailyKey: S.fu.utcDayKey(), dailyOutboundCalls: 40 } });
  const blocked = await S.fu.checkOutboundCallAllowed({ accountUserId: cold.userId, actorUserId: cold.userId });
  assert.equal(blocked.code, "COLD_CALL_BLOCK");
});

test("SMS: Super uses 250 included first then wallet; Basic has no SMS; GSM vs Unicode; $0 blocks", { skip }, async () => {
  const { calculateSmsParts } = await import("../src/services/smsBillingService.js");
  const sup = await makeAccount({ plan: "super", fairUse: { includedSmsSegmentsRemaining: 2 } });
  const gsm = calculateSmsParts("a".repeat(150)); // 1
  const uni = calculateSmsParts("Hello 😀 " + "x".repeat(66)); // 2 (UCS-2)
  assert.equal(gsm, 1);
  assert.equal(uni, 2);
  const h1 = await S.fu.holdSmsSegments({ userId: sup.userId, key: "s1", parts: gsm });
  assert.equal(h1.hold.fromIncluded, 1);
  await assert.rejects(S.fu.holdSmsSegments({ userId: sup.userId, key: "s2", parts: uni }), (e) => e.code === "SMS_BALANCE_EXHAUSTED");
  assert.equal((await freshSub(sup.subId)).fairUse.includedSmsSegmentsRemaining, 1, "failed hold returns included segments");
  await S.wallet.creditWallet({ userId: sup.userId, amountMills: 1000, idempotencyKey: "sup-topup" });
  S.fu.invalidateFairUseCache(sup.userId);
  const h2 = await S.fu.holdSmsSegments({ userId: sup.userId, key: "s3", parts: uni });
  assert.equal(h2.hold.fromIncluded, 1);
  assert.equal(h2.hold.walletMills, 20);
  assert.equal(await balance(sup.userId), 980);
  await S.fu.settleSmsHold("s3", { finalParts: 3 });
  assert.equal(await balance(sup.userId), 960, "true-up to Telnyx parts");
  await S.fu.releaseSmsHold("s1");
  assert.equal((await freshSub(sup.subId)).fairUse.includedSmsSegmentsRemaining, 1);

  const inboundAcc = await makeAccount({ plan: "super", fairUse: { includedSmsSegmentsRemaining: 1 } });
  const inbound = await S.fu.chargeInboundSmsSegments({ userId: inboundAcc.userId, telnyxId: "in-1", parts: 1 });
  assert.equal(inbound.allowed, true);
  assert.equal((await freshSub(inboundAcc.subId)).fairUse.includedSmsSegmentsRemaining, 0, "inbound uses the same 250 quota");
  const inboundBlocked = await S.fu.chargeInboundSmsSegments({ userId: inboundAcc.userId, telnyxId: "in-2", parts: 1 });
  assert.equal(inboundBlocked.allowed, false);

  const bas = await makeAccount({ plan: "basic" });
  // Basic has no SMS: blocked even with wallet funds.
  await assert.rejects(S.fu.holdSmsSegments({ userId: bas.userId, key: "b1", parts: 1 }), (e) => e.code === "SMS_NOT_IN_PLAN");
  await S.wallet.creditWallet({ userId: bas.userId, amountMills: 100, idempotencyKey: "bas-topup" });
  S.fu.invalidateFairUseCache(bas.userId);
  await assert.rejects(S.fu.holdSmsSegments({ userId: bas.userId, key: "b2", parts: uni }), (e) => e.code === "SMS_NOT_IN_PLAN");
  assert.equal(await balance(bas.userId), 100, "blocked Basic send does not touch the wallet");
  const basicInbound = await S.fu.chargeInboundSmsSegments({ userId: bas.userId, telnyxId: "in-basic", parts: 1 });
  assert.equal(basicInbound.allowed, false);
});

test("cycle reset: paid renewal resets once; failed payment and old invoices never reset; reconciliation covers missed webhook", { skip }, async () => {
  const { userId, subId } = await makeAccount({ plan: "super", fairUse: { monthlyMinutesUsed: 2400, includedSmsSegmentsRemaining: 10 } });
  const sub = await freshSub(subId);
  const issued = new Date(Date.now() + 1000);
  const r1 = await S.fu.resetFairUseCycleForPaidInvoice(subId, { invoiceId: "in_1", issuedAt: issued });
  assert.equal(r1.reset, true);
  let s = await freshSub(subId);
  assert.equal(s.fairUse.monthlyMinutesUsed, 0);
  assert.equal(s.fairUse.includedSmsSegmentsRemaining, 250);
  await M.Subscription.collection.updateOne({ _id: subId }, { $set: { "fairUse.monthlyMinutesUsed": 50 } });
  const r2 = await S.fu.resetFairUseCycleForPaidInvoice(subId, { invoiceId: "in_1", issuedAt: issued });
  assert.equal(r2.reset, false, "same invoice resets once");
  const old = await S.fu.resetFairUseCycleForPaidInvoice(subId, { invoiceId: "in_old", issuedAt: new Date(Date.now() - 86400000) });
  assert.equal(old.reset, false, "invoices from before the current cycle never reset");
  assert.equal((await freshSub(subId)).fairUse.monthlyMinutesUsed, 50);

  // reconciliation: a failed (open) invoice must not reset; a paid cycle invoice must.
  await M.StripeInvoice.collection.insertMany([
    { invoiceId: "in_failed", userId, subscriptionId: sub.stripeSubscriptionId, customerId: sub.stripeCustomerId, status: "open", billingReason: "subscription_cycle", linePriceIds: [SUPER_PRICE], issuedAt: new Date(Date.now() + 5000) },
    { invoiceId: "in_seat", userId, subscriptionId: sub.stripeSubscriptionId, customerId: sub.stripeCustomerId, status: "paid", billingReason: "subscription_update", linePriceIds: [SUPER_PRICE], issuedAt: new Date(Date.now() + 6000) },
  ]);
  let rec = await S.fu.reconcileFairUseCycles();
  assert.equal(rec.resets, 0);
  assert.equal((await freshSub(subId)).fairUse.monthlyMinutesUsed, 50);
  await M.StripeInvoice.collection.insertOne({ invoiceId: "in_2", userId, subscriptionId: sub.stripeSubscriptionId, customerId: sub.stripeCustomerId, status: "paid", billingReason: "subscription_cycle", linePriceIds: [SUPER_PRICE], issuedAt: new Date(Date.now() + 7000) });
  rec = await S.fu.reconcileFairUseCycles();
  assert.equal(rec.resets, 1);
  assert.equal((await freshSub(subId)).fairUse.monthlyMinutesUsed, 0);
  rec = await S.fu.reconcileFairUseCycles();
  assert.equal(rec.resets, 0, "reconciliation is idempotent");
});

test("mid-cycle init counts current-cycle usage so nobody is surprised", { skip }, async () => {
  const userId = new ObjectId();
  await M.User.collection.insertOne({ _id: userId, email: "init@example.test" });
  await finishedCall(userId, 61, { createdAt: new Date(Date.now() - 2 * 86400000) });
  await finishedCall(userId, 30);
  await M.Subscription.collection.insertOne({ userId, planName: "Basic Plan", stripePriceId: BASIC_PRICE, stripeSubscriptionId: "sub_init", status: "active", periodStart: new Date(Date.now() - 3 * 86400000), createdAt: new Date() });
  const ctx = await S.fu.getFairUseContext(userId, { fresh: true });
  assert.equal(ctx.fairUse.monthlyMinutesUsed, 3);
  assert.ok(ctx.fairUse.initializedAt);
});

test("SDC: flags >15% short calls over >=50 connected and admin can pause", { skip }, async () => {
  const { userId } = await makeAccount({ plan: "basic" });
  const docs = [];
  for (let i = 0; i < 60; i += 1) {
    const secs = i < 12 ? 4 : 90;
    docs.push({ user: userId, direction: "outbound", status: "completed", callAnsweredAt: new Date(Date.now() - 3600000), callEndedAt: new Date(), billedSeconds: secs, createdAt: new Date(Date.now() - 3600000), updatedAt: new Date() });
  }
  await M.Call.collection.insertMany(docs);
  await S.sdc.runSdcSweep({ notify: false });
  const u = await M.User.collection.findOne({ _id: userId });
  assert.equal(u.dialerGuard.sdc.status, "flagged");
  await S.sdc.setDialerPause(userId, { paused: true, reason: "test" });
  S.fu.invalidateFairUseCache(userId);
  const gate = await S.fu.checkOutboundCallAllowed({ accountUserId: userId, actorUserId: userId });
  assert.equal(gate.code, "DIALER_PAUSED");
});

test("non Basic/Super subscriptions stay on the credit engine", { skip }, async () => {
  const userId = new ObjectId();
  await M.Subscription.collection.insertOne({ userId, planName: "Unlimited Call", stripePriceId: "price_x", status: "active", createdAt: new Date() });
  assert.equal(await S.fu.isFairUseAccount(userId), false);
  process.env.DIALER_FAIR_USE_ENABLED = "false";
  const { userId: u2 } = await makeAccount({ plan: "basic" }).catch(() => ({}));
  S.fu.invalidateFairUseCache(u2);
  assert.equal(await S.fu.isFairUseAccount(u2), false, "kill switch");
  delete process.env.DIALER_FAIR_USE_ENABLED;
});

test("OTO Voice untouched: no otovoice collections or OtoVoice wallets written", { skip }, async () => {
  const names = (await mongoose.connection.db.listCollections().toArray()).map((c) => c.name);
  assert.equal(names.filter((n) => /otovoice|oto_voice/i.test(n)).length, 0);
});

test("plan cleanup migration: dry run changes nothing, apply keeps Basic/Super + re-points refs, idempotent", { skip }, async () => {
  const db = mongoose.connection.db;
  const ids = {
    basic: new ObjectId("698475c86808debd81feed9b"),
    super: new ObjectId("698475c96808debd81feed9e"),
    dupBasic: new ObjectId(),
    unlimited: new ObjectId(),
    sms: new ObjectId(),
  };
  await db.collection("plans").deleteMany({});
  await db.collection("plans").insertMany([
    { _id: ids.basic, name: "Basic Plan", price: 19.99, stripePriceId: BASIC_PRICE, limits: { creditsTotal: 1500 } },
    { _id: ids.super, name: "Super Plan", price: 29.99, stripePriceId: SUPER_PRICE, limits: { creditsTotal: 2500 } },
    { _id: ids.dupBasic, name: "basic" },
    { _id: ids.unlimited, name: "Unlimited Call", price: 39.99 },
    { _id: ids.sms, name: "1000 SMS", price: 70, stripePriceId: "price_sms" },
  ]);
  const u1 = new ObjectId();
  await db.collection("users").insertOne({ _id: u1, currentPlanId: ids.unlimited });
  const subA = new ObjectId();
  const subB = new ObjectId();
  await db.collection("subscriptions").insertMany([
    { _id: subA, userId: u1, planId: ids.sms, planName: "1000 SMS", stripePriceId: "price_sms", status: "cancelled" },
    { _id: subB, userId: u1, planId: ids.dupBasic, planName: "basic", status: "cancelled" },
  ]);
  const script = path.join(HERE, "../scripts/dialerPlansCleanup.mjs");
  const env = { ...process.env, MONGODB_URI: server.getUri("fairuse") };
  const dry = spawnSync(process.execPath, [script], { env, encoding: "utf8" });
  assert.equal(dry.status, 0, dry.stderr);
  assert.match(dry.stdout, /DRY RUN/);
  assert.equal(await db.collection("plans").countDocuments(), 5);
  const bdir = path.join(process.env.TMPDIR || "/tmp", `dialer-plans-test-${Date.now()}`);
  const apply = spawnSync(process.execPath, [script, "--apply", "--backup-dir", bdir], { env, encoding: "utf8" });
  assert.equal(apply.status, 0, apply.stdout + apply.stderr);
  const plans = await db.collection("plans").find({}).toArray();
  assert.deepEqual(plans.map((p) => String(p._id)).sort(), [String(ids.basic), String(ids.super)].sort());
  assert.equal(plans.find((p) => String(p._id) === String(ids.basic)).fairUse.monthlyFairUseMinutes, 1500);
  assert.equal(plans.find((p) => String(p._id) === String(ids.basic)).stripePriceId, BASIC_PRICE);
  const a = await db.collection("subscriptions").findOne({ _id: subA });
  assert.equal(String(a.planId), String(ids.super));
  assert.equal(String(a.legacyPlanId), String(ids.sms));
  assert.equal(a.stripePriceId, "price_sms", "Stripe price snapshot untouched");
  const b = await db.collection("subscriptions").findOne({ _id: subB });
  assert.equal(String(b.planId), String(ids.basic));
  const u = await db.collection("users").findOne({ _id: u1 });
  assert.equal(String(u.currentPlanId), String(ids.super));
  assert.equal(String(u.legacyCurrentPlanId), String(ids.unlimited));
  const again = spawnSync(process.execPath, [script, "--apply", "--backup-dir", bdir + "-2"], { env, encoding: "utf8" });
  assert.equal(again.status, 0, again.stderr);
  assert.match(again.stdout, /plan docs deleted: 0/);
  // restore script brings everything back
  const restore = spawnSync(process.execPath, [path.join(bdir, "restore.mjs"), "--yes"], { env, encoding: "utf8", cwd: path.join(HERE, "..") });
  assert.equal(restore.status, 0, restore.stdout + restore.stderr);
  assert.equal(await db.collection("plans").countDocuments(), 5);
  assert.equal(String((await db.collection("users").findOne({ _id: u1 })).currentPlanId), String(ids.unlimited));
  assert.equal(String((await db.collection("subscriptions").findOne({ _id: subA })).planId), String(ids.sms));
});


test("inbound SMS: Basic dropped, Super counts inbound against 250 then wallet, $0 beyond quota not delivered", { skip }, async () => {
  const inbound = await import("../src/services/dialerInboundSmsService.js");
  const remaining = async (subId) => (await freshSub(subId)).fairUse.includedSmsSegmentsRemaining;

  const bas = await makeAccount({ plan: "basic", walletUsd: 5 });
  const rb = await inbound.authorizeInboundSms({ userId: bas.userId, telnyxId: "in-b1", text: "hello", carrierParts: 1 });
  assert.equal(rb.deliver, false);
  assert.equal(rb.reason, "basic_no_sms");
  assert.equal(await balance(bas.userId), 5000, "Basic inbound never charges");

  const sup = await makeAccount({ plan: "super" });
  assert.equal(await remaining(sup.subId), 250);
  const r1 = await inbound.authorizeInboundSms({ userId: sup.userId, telnyxId: "in-s1", text: "hello", carrierParts: 2 });
  assert.equal(r1.deliver, true);
  assert.equal(await remaining(sup.subId), 248, "inbound uses included quota");
  const dup = await inbound.authorizeInboundSms({ userId: sup.userId, telnyxId: "in-s1", text: "hello", carrierParts: 2 });
  assert.equal(dup.duplicate, true);
  assert.equal(await remaining(sup.subId), 248, "duplicate webhook not charged twice");

  // Outbound and inbound share the same quota.
  await S.fu.holdSmsSegments({ userId: sup.userId, key: "mix-out", parts: 3 });
  assert.equal(await remaining(sup.subId), 245);

  await M.Subscription.collection.updateOne({ _id: sup.subId }, { $set: { "fairUse.includedSmsSegmentsRemaining": 1 } });
  const r2 = await inbound.authorizeInboundSms({ userId: sup.userId, telnyxId: "in-s2", text: "x", carrierParts: 3 });
  assert.equal(r2.deliver, false, "beyond quota with $0 wallet is not delivered");
  assert.equal(await remaining(sup.subId), 1, "included segment returned when rejected");

  await S.wallet.creditWallet({ userId: sup.userId, amountMills: 40, idempotencyKey: "sup-in-topup" });
  const r3 = await inbound.authorizeInboundSms({ userId: sup.userId, telnyxId: "in-s3", text: "x", carrierParts: 3 });
  assert.equal(r3.deliver, true);
  assert.equal(await remaining(sup.subId), 0);
  assert.equal(await balance(sup.userId), 0, "2 segments from wallet at $0.02");

  // Concurrent inbound beyond quota cannot overspend the wallet.
  await S.wallet.creditWallet({ userId: sup.userId, amountMills: 20, idempotencyKey: "sup-in-topup2" });
  const rs = await Promise.all([1, 2, 3, 4].map((i) => inbound.authorizeInboundSms({ userId: sup.userId, telnyxId: "in-c" + i, text: "x", carrierParts: 1 })));
  assert.equal(rs.filter((r) => r.deliver).length, 1);
  assert.equal(await balance(sup.userId), 0);
});

test("messaging profile sync: Basic and cancelled detached, Super attached", { skip }, async () => {
  const svc = await import("../src/services/dialerMessagingProfileService.js");
  const PhoneNumber = (await import("../src/models/PhoneNumber.js")).default;
  const bas = await makeAccount({ plan: "basic" });
  const sup = await makeAccount({ plan: "super" });
  const gone = await makeAccount({ plan: "super" });
  await M.Subscription.collection.updateOne({ _id: gone.subId }, { $set: { status: "cancelled" } });
  await PhoneNumber.collection.insertMany([
    { phoneNumber: "+12025550101", userId: bas.userId, status: "active" },
    { phoneNumber: "+12025550102", userId: sup.userId, status: "active" },
    { phoneNumber: "+12025550103", userId: gone.userId, status: "active" },
  ]);
  assert.equal(await svc.desiredMessagingEnabled(bas.userId), false);
  assert.equal(await svc.desiredMessagingEnabled(sup.userId), true);
  assert.equal(await svc.desiredMessagingEnabled(gone.userId), false);
  const state = { "+12025550101": "prof-main", "+12025550102": null, "+12025550103": "prof-main" };
  const calls = [];
  const realFetch = globalThis.fetch;
  process.env.TELNYX_API_KEY = process.env.TELNYX_API_KEY || "test";
  process.env.TELNYX_MESSAGING_PROFILE_ID = "prof-main";
  globalThis.fetch = async (url, opts = {}) => {
    const u = String(url);
    if (u.includes("/phone_numbers?page")) {
      return new Response(JSON.stringify({ data: Object.keys(state).map((n) => ({ id: "id" + n.slice(-1), phone_number: n, messaging_profile_id: state[n] })) }), { status: 200 });
    }
    const m = u.match(/phone_numbers\/id(\d)\/messaging/);
    const num = Object.keys(state).find((n) => n.endsWith(m[1]));
    const body = JSON.parse(opts.body);
    state[num] = body.messaging_profile_id;
    calls.push([num, body.messaging_profile_id]);
    return new Response(JSON.stringify({ data: {} }), { status: 200 });
  };
  try {
    const out = await svc.syncMessagingProfiles();
    assert.equal(out.errors.length, 0, JSON.stringify(out.errors));
    assert.equal(state["+12025550101"], null);
    assert.equal(state["+12025550102"], "prof-main");
    assert.equal(state["+12025550103"], null);
    const again = await svc.syncMessagingProfiles();
    assert.equal(again.changes.length, 0, "idempotent");
  } finally {
    globalThis.fetch = realFetch;
  }
});

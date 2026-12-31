
import test from "node:test";
import assert from "node:assert/strict";

let MMS = null;
try {
  MMS = await import(process.env.MMS_MODULE || "mongodb-memory-server");
} catch {
  MMS = null;
}
const skip = MMS ? false : "mongodb-memory-server not installed";

test("bleed caps: simultaneous dials cannot overshoot unanswered/ringing reservations; settlement releases answered slots", { skip }, async () => {
  const { MongoMemoryServer } = MMS;
  const mongod = await MongoMemoryServer.create();
  process.env.MONGODB_URI = mongod.getUri();
  process.env.MONGO_URI = mongod.getUri();
  const mongoose = (await import("mongoose")).default;
  await mongoose.connect(mongod.getUri());
  const fu = await import("../src/services/dialerFairUseService.js");
  const Subscription = (await import("../src/models/Subscription.js")).default;
  const User = (await import("../src/models/User.js")).default;
  const Call = (await import("../src/models/Call.js")).default;
  try {
    const userId = new mongoose.Types.ObjectId();
    await User.collection.insertOne({ _id: userId, email: "bleed@example.invalid", status: "active" });
    const subId = new mongoose.Types.ObjectId();
    await Subscription.collection.insertOne({
      _id: subId,
      userId,
      planType: "basic",
      planKey: "Basic Plan",
      planName: "Basic Plan",
      stripePriceId: "price_1SlbCBCxZc7GK7QKVTtMnI97",
      periodStart: new Date(Date.now() - 5 * 86400000),
      periodEnd: new Date(Date.now() + 25 * 86400000),
      status: "active",
      createdAt: new Date(),
      fairUse: { initializedAt: new Date(Date.now() - 86400000) },
    });
    const ctx = await fu.getFairUseContext(userId, { fresh: true });
    assert.ok(ctx, "fair-use context");
    const cap = Math.min(ctx.limits.dailyUnansweredCallCap, Math.floor(ctx.limits.dailyRingingSecondsCap / fu.RING_RESERVE_SECONDS));
    const results = await Promise.all(Array.from({ length: cap + 15 }, () => fu.reserveBleedCaps(ctx)));
    const ok = results.filter((r) => r.ok).length;
    assert.equal(ok, cap);
    const sub = await Subscription.collection.findOne({ _id: subId });
    assert.equal(sub.fairUse.bleedUnanswered, cap);
    assert.equal(sub.fairUse.bleedRingingSeconds, cap * fu.RING_RESERVE_SECONDS);

    // An answered call gives back its unanswered slot and replaces the 60 s ringing reservation with actual ringing.
    const callId = new mongoose.Types.ObjectId();
    await Call.collection.insertOne({
      _id: callId,
      user: userId,
      direction: "outbound",
      status: "completed",
      callAnsweredAt: new Date(),
      ringingDuration: 8,
      bleedReserved: true,
      bleedReserveDay: fu.utcDayKey(),
      bleedSubscriptionId: subId,
      createdAt: new Date(),
    });
    await fu.settleBleedReservation(await Call.collection.findOne({ _id: callId }));
    await fu.settleBleedReservation(await Call.collection.findOne({ _id: callId }));
    const after = await Subscription.collection.findOne({ _id: subId });
    assert.equal(after.fairUse.bleedUnanswered, cap - 1);
    assert.equal(after.fairUse.bleedRingingSeconds, cap * fu.RING_RESERVE_SECONDS - fu.RING_RESERVE_SECONDS + 8);
    assert.equal((await fu.reserveBleedCaps(ctx)).ok, false); // 52 s ringing budget left < 60 s reservation
  } finally {
    await mongoose.disconnect();
    await mongod.stop();
  }
});

/**
 * M6 opt-in Mongo concurrency tests for per-user activeSlot unique index.
 *
 * Run:
 *   M6_ACTIVE_SLOT_INTEGRATION_TEST=1 MONGODB_URI=mongodb://127.0.0.1:27017/otodial-m6-test npm test -- --test-name-pattern="M6 activeSlot Mongo"
 *
 * Skips by default so CI without Mongo stays green.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import Call from "../src/models/Call.js";
import {
  ACTIVE_CALL_MAX_AGE_MS,
  createProtectedActiveCall,
  ensureCallActiveSlotIndexes,
  releaseExpiredActiveSlotsForUser,
} from "../src/utils/callLifecycle.js";
import { applyCallTransition } from "../src/services/callTransitionService.js";
import { CALL_STATES } from "../src/utils/callStateMachine.js";

const URI = process.env.MONGODB_URI || process.env.MONGO_URI || "";
const ENABLED = process.env.M6_ACTIVE_SLOT_INTEGRATION_TEST === "1" && Boolean(URI);

async function ensureConnected(t) {
  try {
    if (mongoose.connection.readyState !== 1) {
      await mongoose.connect(URI, {
        serverSelectionTimeoutMS: 5_000,
        connectTimeoutMS: 5_000,
      });
    }
    await ensureCallActiveSlotIndexes();
    return true;
  } catch (err) {
    if (t?.skip) {
      t.skip(`Mongo unavailable: ${err?.message || err}`);
    }
    return false;
  }
}

async function wipeUser(userId) {
  await Call.deleteMany({ user: userId });
}

if (!ENABLED) {
  test(
    "M6 activeSlot Mongo concurrency (skipped — set M6_ACTIVE_SLOT_INTEGRATION_TEST=1 and MONGODB_URI)",
    { skip: true },
    () => {}
  );
} else {
  test("M6 activeSlot Mongo: concurrent creates — exactly one winner", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);

    const [a, b] = await Promise.all([
      createProtectedActiveCall({
        user: userId,
        phoneNumber: "+15550001111",
        toNumber: "+15550001111",
        direction: "outbound",
        status: "initiated",
        source: "webrtc",
        clientRequestId: `a-${Date.now()}`,
      }),
      createProtectedActiveCall({
        user: userId,
        phoneNumber: "+15550002222",
        toNumber: "+15550002222",
        direction: "outbound",
        status: "initiated",
        source: "webrtc",
        clientRequestId: `b-${Date.now()}`,
      }),
    ]);

    const winners = [a, b].filter((r) => r.ok && !r.replay);
    const conflicts = [a, b].filter((r) => !r.ok && r.reason === "active_call_conflict");
    assert.equal(winners.length, 1, "exactly one create wins");
    assert.equal(conflicts.length, 1, "loser is active_call_conflict");

    const slots = await Call.countDocuments({ user: userId, activeSlot: true });
    assert.equal(slots, 1);

    const topology = await mongoose.connection.db.admin().command({ buildInfo: 1 });
    console.log("[M6 integration] Mongo version", topology.version);

    await wipeUser(userId);
  });

  test("M6 activeSlot Mongo: different users independent", async (t) => {
    if (!(await ensureConnected(t))) return;
    const u1 = new mongoose.Types.ObjectId();
    const u2 = new mongoose.Types.ObjectId();
    await wipeUser(u1);
    await wipeUser(u2);

    const a = await createProtectedActiveCall({
      user: u1,
      phoneNumber: "+15550003333",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
    });
    const b = await createProtectedActiveCall({
      user: u2,
      phoneNumber: "+15550004444",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
    });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    await wipeUser(u1);
    await wipeUser(u2);
  });

  test("M6 activeSlot Mongo: terminal releases slot; retry idempotent", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);
    const reqId = `idem-${Date.now()}`;

    const first = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550005555",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: reqId,
    });
    assert.equal(first.ok, true);

    const replay = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550005555",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: reqId,
    });
    assert.equal(replay.ok, true);
    assert.equal(replay.replay, true);
    assert.equal(String(replay.call._id), String(first.call._id));

    const term = await applyCallTransition({
      callId: first.call._id,
      eventAt: new Date(),
      source: "test_m6",
      eventType: "hangup",
      targetStatus: CALL_STATES.COMPLETED,
      set: { callEndedAt: new Date(), hangupCause: "test" },
    });
    assert.equal(term.ok, true);
    const after = await Call.findById(first.call._id).lean();
    assert.equal(after.activeSlot, false);

    const second = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550006666",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: `next-${Date.now()}`,
    });
    assert.equal(second.ok, true);
    await wipeUser(userId);
  });

  test("M6 activeSlot Mongo: aged slot release without terminalizing", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);
    const old = await Call.create({
      user: userId,
      phoneNumber: "+15550007777",
      direction: "outbound",
      status: "in-progress",
      source: "webrtc",
      activeSlot: true,
    });
    const aged = new Date(Date.now() - ACTIVE_CALL_MAX_AGE_MS - 60_000);
    await Call.collection.updateOne(
      { _id: old._id },
      { $set: { updatedAt: aged, createdAt: aged } }
    );

    await releaseExpiredActiveSlotsForUser(userId);
    const refreshed = await Call.findById(old._id).lean();
    assert.equal(refreshed.activeSlot, false);
    assert.equal(refreshed.status, "in-progress");

    const neu = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550008888",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
    });
    assert.equal(neu.ok, true);
    await wipeUser(userId);
  });

  test("M6 activeSlot Mongo: inbound active blocks outbound slot", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);
    const inbound = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550009999",
      direction: "inbound",
      status: "ringing",
      source: "voice_api",
    });
    assert.equal(inbound.ok, true);
    const outbound = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550010000",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
    });
    assert.equal(outbound.ok, false);
    assert.equal(outbound.reason, "active_call_conflict");
    await wipeUser(userId);
  });

  test("M6 idempotency Mongo: multiple Calls without clientRequestId allowed by index", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);
    // Index-level check: two non-slot rows without request ID must not collide.
    await Call.create({
      user: userId,
      phoneNumber: "+15550111111",
      direction: "outbound",
      status: "completed",
      source: "webrtc",
      activeSlot: false,
    });
    await Call.create({
      user: userId,
      phoneNumber: "+15550112222",
      direction: "outbound",
      status: "completed",
      source: "webrtc",
      activeSlot: false,
    });
    const n = await Call.countDocuments({ user: userId, clientRequestId: null });
    assert.ok(n >= 2);
    await wipeUser(userId);
  });

  test("M6 idempotency Mongo: same request ID conflicting destination rejected", async (t) => {
    if (!(await ensureConnected(t))) return;
    const userId = new mongoose.Types.ObjectId();
    await wipeUser(userId);
    const reqId = `conflict-${Date.now()}`;
    const first = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550221111",
      toNumber: "+15550221111",
      fromNumber: "+15550220000",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: reqId,
    });
    assert.equal(first.ok, true);
    const conflict = await createProtectedActiveCall({
      user: userId,
      phoneNumber: "+15550223333",
      toNumber: "+15550223333",
      fromNumber: "+15550220000",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: reqId,
    });
    assert.equal(conflict.ok, false);
    assert.equal(conflict.reason, "client_request_conflict");
    await wipeUser(userId);
  });

  test("M6 idempotency Mongo: different users may share request ID string", async (t) => {
    if (!(await ensureConnected(t))) return;
    const u1 = new mongoose.Types.ObjectId();
    const u2 = new mongoose.Types.ObjectId();
    await wipeUser(u1);
    await wipeUser(u2);
    const shared = `shared-${Date.now()}`;
    const a = await createProtectedActiveCall({
      user: u1,
      phoneNumber: "+15550331111",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: shared,
    });
    const b = await createProtectedActiveCall({
      user: u2,
      phoneNumber: "+15550332222",
      direction: "outbound",
      status: "initiated",
      source: "webrtc",
      clientRequestId: shared,
    });
    assert.equal(a.ok, true);
    assert.equal(b.ok, true);
    await wipeUser(u1);
    await wipeUser(u2);
  });
}

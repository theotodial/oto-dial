/**
 * pt62u regression: an SMS/call web-push for User A must never reach a browser
 * that is now signed in as User B (same browser endpoint, account switch).
 */
import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import PushSubscription from "../src/models/PushSubscription.js";
import User from "../src/models/User.js";
import pushRoutes from "../src/routes/pushRoutes.js";
import { selectDeliverableSubscriptions } from "../src/services/pushService.js";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-pt62u";

const A = new mongoose.Types.ObjectId().toString(); // e.g. the number owner
const B = new mongoose.Types.ObjectId().toString(); // e.g. umairbobby1@… on the same browser
const EP = "https://fcm.googleapis.com/fcm/send/shared-browser-endpoint";

// ---- tiny in-memory PushSubscription store ----
let rows = [];
let clock = 1_700_000_000_000;
const matches = (r, q) =>
  Object.entries(q).every(([k, v]) => {
    const val = String(r[k]);
    if (v && typeof v === "object" && "$ne" in v) return val !== String(v.$ne);
    if (v && typeof v === "object" && "$in" in v) return v.$in.map(String).includes(val);
    return val === String(v);
  });
const chain = (data) => ({ select: () => chain(data), lean: async () => data.map((r) => ({ ...r })) });
PushSubscription.find = (q) => chain(rows.filter((r) => matches(r, q)));
PushSubscription.deleteMany = async (q) => {
  const before = rows.length;
  rows = rows.filter((r) => !matches(r, q));
  return { deletedCount: before - rows.length };
};
PushSubscription.findOneAndUpdate = async (q, doc) => {
  const now = new Date(++clock);
  const ex = rows.find((r) => matches(r, q));
  if (ex) Object.assign(ex, doc, { updatedAt: now });
  else rows.push({ ...doc, user: String(doc.user), createdAt: now, updatedAt: now });
  return ex;
};
User.findById = (id) => {
  const q = { select: () => q, maxTimeMS: () => q, lean: async () => ({ _id: id, status: "active", email: "x@y.z" }) };
  return q;
};

const app = express();
app.use(express.json());
app.use("/api/push", pushRoutes);
const server = http.createServer(app);
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;
test.after(() => server.close());

const tok = (uid) => jwt.sign({ userId: uid }, process.env.JWT_SECRET);
const post = async (path, uid, body) => {
  const r = await fetch(`${base}/api/push${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", authorization: `Bearer ${tok(uid)}` },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
};
const sub = { endpoint: EP, keys: { auth: "a", p256dh: "p" } };

test("subscribe re-points a shared browser endpoint to the account signing in", async () => {
  rows = [];
  assert.equal((await post("/subscribe", A, sub)).status, 200);
  assert.deepEqual((await selectDeliverableSubscriptions(A)).map((s) => s.endpoint), [EP]);

  // Same browser, now signed in as B.
  assert.equal((await post("/subscribe", B, sub)).status, 200);
  assert.equal(rows.filter((r) => r.endpoint === EP).length, 1);
  assert.equal(rows[0].user, B);
  assert.deepEqual(await selectDeliverableSubscriptions(A), [], "A's SMS push must not reach B's browser");
  assert.deepEqual((await selectDeliverableSubscriptions(B)).map((s) => s.endpoint), [EP]);
});

test("legacy duplicate rows: only the most recent account on that browser gets pushes", async () => {
  rows = [
    { user: A, endpoint: EP, keys: {}, createdAt: new Date(1000), updatedAt: new Date(1000) },
    { user: B, endpoint: EP, keys: {}, createdAt: new Date(2000), updatedAt: new Date(2000) },
    { user: A, endpoint: EP + "-phone", keys: {}, createdAt: new Date(1500), updatedAt: new Date(1500) },
  ];
  const forA = (await selectDeliverableSubscriptions(A)).map((s) => s.endpoint);
  assert.deepEqual(forA, [EP + "-phone"], "A keeps its own device but not the browser B took over");
  assert.deepEqual((await selectDeliverableSubscriptions(B)).map((s) => s.endpoint), [EP]);
});

test("logout unsubscribe removes only the caller's own binding", async () => {
  rows = [
    { user: A, endpoint: EP + "-a", keys: {}, createdAt: new Date(1), updatedAt: new Date(1) },
    { user: B, endpoint: EP, keys: {}, createdAt: new Date(2), updatedAt: new Date(2) },
  ];
  const r = await post("/unsubscribe", A, { endpoint: EP });
  assert.equal(r.status, 200);
  assert.equal(r.json.removed, 0, "A cannot remove B's binding");
  assert.equal((await post("/unsubscribe", B, { endpoint: EP })).json.removed, 1);
  assert.deepEqual(await selectDeliverableSubscriptions(B), []);
});

test("unsubscribe requires auth", async () => {
  const r = await fetch(`${base}/api/push/unsubscribe`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ endpoint: EP }),
  });
  assert.equal(r.status, 401);
});

test("realtime SMS events are emitted only into the owner's private room", async () => {
  const { registerUserSmsNamespace, emitSmsCreated, emitSmsUpdated } = await import("../src/events/smsEvents.js");
  const emitted = [];
  const nsp = {
    use() {},
    on() {},
    to(room) {
      return { emit: (event, payload) => emitted.push({ room, event, payload }) };
    },
    emit() {
      throw new Error("namespace-wide broadcast is forbidden");
    },
  };
  registerUserSmsNamespace({ of: () => nsp });
  emitSmsCreated(A, new mongoose.Types.ObjectId(), "inbound");
  if (typeof emitSmsUpdated === "function") emitSmsUpdated(A, new mongoose.Types.ObjectId(), "delivered");
  assert.ok(emitted.length >= 1);
  for (const e of emitted) {
    assert.equal(e.room, `user:${A}`);
    assert.notEqual(e.room, `user:${B}`);
  }
});

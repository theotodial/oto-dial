import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import express from "express";
import { createTranscriptService } from "../src/services/transcriptService.js";
import { createTranscriptRouter } from "../src/routes/transcriptRoutes.js";

const A = "507f1f77bcf86cd799439011";
const B = "507f1f77bcf86cd799439022";
const CALL_A = "607f1f77bcf86cd799439011";
const CALL_B = "607f1f77bcf86cd799439022";

function setup({ delay = 20, fail = false } = {}) {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "otx-"));
  const rec = path.join(root, "rec");
  fs.mkdirSync(rec);
  const stats = { active: 0, maxActive: 0, calls: 0 };
  const execFileImpl = (cmd, args, opts, cb) => {
    stats.calls++;
    stats.active++;
    stats.maxActive = Math.max(stats.maxActive, stats.active);
    setTimeout(() => {
      stats.active--;
      if (fail) return cb(new Error("boom"));
      cb(null, JSON.stringify({ text: "hello world", segments: [{ start: 0, end: 1.5, text: "hello world" }], language: "en", durationSec: 1.5 }), "");
    }, delay);
  };
  const svc = createTranscriptService({ transcriptDir: path.join(root, "tx"), recordingDirHost: rec, recordingDirFs: "/var/lib/freeswitch/recordings/otodial", execFileImpl });
  const addRec = (id) => fs.writeFileSync(path.join(rec, id + ".wav"), "RIFF");
  return { root, svc, stats, addRec };
}

test("path helpers reject traversal and invalid ids", () => {
  const { svc } = setup();
  for (const bad of ["../x", "a/b", "..", "%2e%2e", "", "a b", "x".repeat(129)]) {
    assert.throws(() => svc.transcriptPath(A, bad), { code: "INVALID_ID" });
    assert.throws(() => svc.transcriptPath(bad, CALL_A), { code: "INVALID_ID" });
    assert.throws(() => svc.recordingHostPath(bad), { code: "INVALID_ID" });
  }
  assert.throws(() => svc.startRecordingCommand("abc;rm -rf", CALL_A), { code: "INVALID_ID" });
  assert.equal(svc.startRecordingCommand("ab-12", CALL_A), "uuid_record ab-12 start /var/lib/freeswitch/recordings/otodial/" + CALL_A + ".wav");
});

test("transcripts are stored on disk per tenant with atomic write", async () => {
  const { svc } = setup();
  assert.deepEqual(await svc.readTranscript(A, CALL_A), { status: "not_found", recordingAvailable: false });
  await svc.writeTranscript(A, CALL_A, { text: "hi", segments: [{ start: 0, end: 1, text: "hi" }] });
  const p = svc.transcriptPath(A, CALL_A);
  assert.ok(p.includes(path.join(A, CALL_A + ".json")));
  const r = await svc.readTranscript(A, CALL_A);
  assert.equal(r.status, "ready");
  assert.equal(r.transcript.text, "hi");
  assert.equal((await svc.readTranscript(B, CALL_A)).status, "not_found");
  assert.deepEqual(fs.readdirSync(path.dirname(p)).filter((f) => f.endsWith(".tmp")), []);
});

test("queue: concurrency 1, dedupe, not_found, failure marker", async () => {
  const { svc, stats, addRec } = setup();
  assert.deepEqual(await svc.enqueueTranscription({ ownerId: A, callId: CALL_A }), { status: "not_found" });
  addRec(CALL_A);
  addRec(CALL_B);
  assert.equal((await svc.enqueueTranscription({ ownerId: A, callId: CALL_A })).status, "processing");
  assert.equal((await svc.enqueueTranscription({ ownerId: A, callId: CALL_A })).status, "processing");
  assert.equal((await svc.enqueueTranscription({ ownerId: B, callId: CALL_B })).status, "processing");
  assert.equal((await svc.readTranscript(A, CALL_A)).status, "processing");
  await svc.whenIdle();
  assert.equal(stats.calls, 2);
  assert.equal(stats.maxActive, 1);
  assert.equal((await svc.readTranscript(A, CALL_A)).transcript.text, "hello world");
  assert.equal((await svc.enqueueTranscription({ ownerId: A, callId: CALL_A })).status, "ready");

  const f = setup({ fail: true });
  f.addRec(CALL_A);
  await f.svc.enqueueTranscription({ ownerId: A, callId: CALL_A });
  await f.svc.whenIdle();
  const r = await f.svc.readTranscript(A, CALL_A);
  assert.equal(r.status, "failed");
  assert.equal(r.recordingAvailable, true);
});

test("endpoints: auth, validation, tenant isolation, on-demand transcription", async () => {
  const { svc, addRec } = setup();
  const calls = [{ _id: CALL_A, user: A }, { _id: CALL_B, user: B }];
  const CallModel = {
    findOne(q) {
      const row = calls.find((c) => c._id === String(q._id) && c.user === String(q.user)) || null;
      return { select: () => ({ lean: async () => row }) };
    },
  };
  const app = express();
  app.use((req, res, next) => {
    if (req.headers["x-user"]) req.user = { _id: req.headers["x-user"] };
    next();
  });
  app.use("/api/calls", createTranscriptRouter({ CallModel, service: svc }));
  const server = app.listen(0);
  const base = "http://127.0.0.1:" + server.address().port + "/api/calls/";
  const req = async (method, id, user) => {
    const r = await fetch(base + id + "/transcript", { method, headers: user ? { "x-user": user } : {} });
    return { status: r.status, body: await r.json().catch(() => ({})) };
  };
  try {
    assert.equal((await req("GET", CALL_A)).status, 401);
    assert.equal((await req("GET", "bad.id", A)).status, 400);
    assert.notEqual((await req("GET", "%2e%2e", A)).status, 200);
    assert.equal((await req("GET", CALL_B, A)).status, 404);
    assert.equal((await req("POST", CALL_B, A)).status, 404);
    let r = await req("GET", CALL_A, A);
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "not_found");
    r = await req("POST", CALL_A, A);
    assert.equal(r.status, 404);
    assert.equal(r.body.status, "not_found");
    addRec(CALL_A);
    r = await req("POST", CALL_A, A);
    assert.equal(r.status, 202);
    assert.equal(r.body.status, "processing");
    await svc.whenIdle();
    r = await req("GET", CALL_A, A);
    assert.equal(r.body.status, "ready");
    assert.equal(r.body.transcript.segments[0].text, "hello world");
    assert.equal((await req("GET", CALL_A, B)).status, 404);
    r = await req("POST", CALL_A, A);
    assert.equal(r.status, 200);
    assert.equal(r.body.status, "ready");
  } finally {
    server.close();
  }
});

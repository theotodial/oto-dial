import { test, describe, before, after, beforeEach, afterEach } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import crypto from "node:crypto";
import express from "express";
import { createRecordingService, setFsApi } from "../src/services/recordingService.js";
import { createRecordingRouter } from "../src/routes/recordingRoutes.js";

const USER_A = "507f1f77bcf86cd799439011";
const USER_B = "507f1f77bcf86cd799439022";
const CALL_A1 = "607f1f77bcf86cd799439011";
const CALL_A2 = "607f1f77bcf86cd799439012";
const CALL_B1 = "607f1f77bcf86cd799439021";

function makeCallDoc(overrides = {}) {
  const now = new Date();
  return {
    _id: overrides._id || CALL_A1,
    user: overrides.user || USER_A,
    fsCallUuid: overrides.fsCallUuid || null,
    callAnsweredAt: overrides.callAnsweredAt || new Date(now.getTime() - 60000),
    callEndedAt: overrides.callEndedAt || null,
    status: overrides.status || "completed",
    direction: overrides.direction || "outbound",
    fromNumber: overrides.fromNumber || "+15551234567",
    toNumber: overrides.toNumber || "+15557654321",
    phoneNumber: overrides.phoneNumber || "+15557654321",
    userRecording: overrides.userRecording || { requested: false, segments: [], status: "none" },
    save: async function () { return this; },
    populate: async function (field) {
      if (field === "user") {
        this.user = { _id: this.user, recordingPrefs: this.userPrefs || {} };
      }
      return this;
    },
    ...overrides,
  };
}

function createFakeModels() {
  const calls = new Map();
  const users = new Map();

  function createQuery(result) {
    const query = {
      _result: result,
      select: function() { return this; },
      lean: function() { return this; },
      then: function(resolve, reject) {
        return Promise.resolve(this._result).then(resolve, reject);
      },
    };
    return query;
  }

  const CallModel = {
    findById: (id) => createQuery(calls.get(String(id)) || null),
    findOne: (query) => {
      const id = String(query._id);
      const user = String(query.user);
      const call = calls.get(id);
      if (call && call.user === user) return createQuery(call);
      return createQuery(null);
    },
    find: (query) => {
      const user = String(query.user);
      const results = Array.from(calls.values())
        .filter((c) => c.user === user)
        .filter((c) => {
          if (query["userRecording.status"]) {
            const statuses = query["userRecording.status"].$in || [query["userRecording.status"]];
            return statuses.includes(c.userRecording?.status);
          }
          return true;
        })
        .filter((c) => {
          if (query.createdAt?.$gte) {
            return new Date(c.createdAt || c.callAnsweredAt || 0) >= query.createdAt.$gte;
          }
          return true;
        });
      return createQuery(results);
    },
    updateOne: async (filter, update) => {
      const id = String(filter._id);
      const call = calls.get(id);
      if (call) {
        for (const [k, v] of Object.entries(update.$set || {})) {
          const parts = k.split(".");
          let o = call;
          for (let i = 0; i < parts.length - 1; i++) o = o[parts[i]] ??= {};
          o[parts[parts.length - 1]] = v;
        }
      }
      return { modifiedCount: call ? 1 : 0 };
    },
    _reset: () => { calls.clear(); },
    _add: (call) => { calls.set(String(call._id), call); },
  };

  const UserModel = {
    findById: (id) => createQuery(users.get(String(id)) || null),
    updateOne: async (filter, update) => {
      const id = String(filter._id);
      const user = users.get(id) || { _id: id, recordingPrefs: {} };
      Object.assign(user.recordingPrefs, update.$set ? Object.fromEntries(
        Object.entries(update.$set).map(([k, v]) => [k.replace("recordingPrefs.", ""), v])
      ) : {});
      users.set(id, user);
      return { modifiedCount: 1 };
    },
    _reset: () => { users.clear(); },
    _add: (user) => { users.set(String(user._id), user); },
  };

  return { CallModel, UserModel };
}

function createFakeEncoder() {
  const calls = [];
  return {
    encode: async (args) => {
      calls.push(args);
      const outPath = args[args.length - 1];
      await fsp.writeFile(outPath, "OGG_OPUS_DATA");
    },
    _calls: calls,
    _reset: () => { calls.length = 0; },
  };
}

function createFakeFsApi() {
  const calls = [];
  return {
    api: async (cmd) => { calls.push(cmd); },
    _calls: calls,
    _reset: () => { calls.length = 0; },
  };
}

function setupTestEnv() {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "otrec-"));
  const userRecordingDir = path.join(root, "user-recordings");
  fs.mkdirSync(userRecordingDir, { recursive: true });

  const { CallModel, UserModel } = createFakeModels();
  const encoder = createFakeEncoder();
  const fsApi = createFakeFsApi();

  const service = createRecordingService({
    userRecordingDir,
    retentionHours: 12,
    ffmpegBin: "ffmpeg",
    opusBitrate: "24k",
    execFileImpl: encoder.encode,
    useNice: false,
    CallModel,
    UserModel,
  });

  // Inject fsApi for beep
  setFsApi(fsApi.api);

  const router = createRecordingRouter({ CallModel, UserModel, service });

  const app = express();
  app.use(express.json());
  app.use((req, res, next) => {
    if (req.headers["x-user"]) req.user = { _id: req.headers["x-user"] };
    next();
  });
  app.use("/api/recordings", router);

  const server = app.listen(0);
  const port = server.address().port;
  const base = `http://127.0.0.1:${port}/api/recordings`;

  const request = async (method, path, user, body) => {
    const headers = { "Content-Type": "application/json" };
    if (user) headers["x-user"] = user;
    const res = await fetch(`${base}${path}`, {
      method,
      headers,
      body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    return { status: res.status, body: data, headers: res.headers };
  };

  return {
    root,
    userRecordingDir,
    CallModel,
    UserModel,
    encoder,
    fsApi,
    service,
    server,
    base,
    request,
    cleanup: async () => {
      server.close();
      await fsp.rm(root, { recursive: true, force: true });
    },
  };
}

describe("recording preferences", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("GET defaults when user has no prefs", async () => {
    const r = await env.request("GET", "/preferences", USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, preferences: { autoRecord: false, disclosure: "beep" } });
  });

  test("GET returns stored prefs", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { autoRecord: true, disclosure: "none" } });
    const r = await env.request("GET", "/preferences", USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, preferences: { autoRecord: true, disclosure: "none" } });
  });

  test("PUT updates autoRecord only", async () => {
    const r = await env.request("PUT", "/preferences", USER_A, { autoRecord: true });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, preferences: { autoRecord: true, disclosure: "beep" } });
  });

  test("PUT updates disclosure only", async () => {
    const r = await env.request("PUT", "/preferences", USER_A, { disclosure: "none" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, preferences: { autoRecord: false, disclosure: "none" } });
  });

  test("PUT rejects invalid disclosure", async () => {
    const r = await env.request("PUT", "/preferences", USER_A, { disclosure: "invalid" });
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, preferences: { autoRecord: false, disclosure: "beep" } });
  });

  test("requires auth", async () => {
    const r = await env.request("GET", "/preferences", null);
    assert.equal(r.status, 401);
  });
});

describe("recording start/stop segments", () => {
  let env;
  beforeEach(async () => {
    env = setupTestEnv();
    process.env.CALL_RECORDING_ENABLED = "true";
  });
  afterEach(async () => {
    delete process.env.CALL_RECORDING_ENABLED;
    await env.cleanup();
  });

  test("start creates segment and returns active:true", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
    env.CallModel._add(call);
    const r = await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, active: true });
    const saved = await env.CallModel.findById(CALL_A1);
    assert.equal(saved.userRecording.requested, true);
    assert.equal(saved.userRecording.segments.length, 1);
    assert.ok(saved.userRecording.segments[0].start);
    assert.equal(saved.userRecording.segments[0].end, null);
    assert.equal(saved.userRecording.status, "processing");
  });

  test("start is idempotent (no duplicate segment)", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [{ start: new Date(), end: null }], status: "processing" } });
    env.CallModel._add(call);
    const r = await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
    assert.equal(r.status, 200);
    const saved = await env.CallModel.findById(CALL_A1);
    assert.equal(saved.userRecording.segments.length, 1);
  });

  test("stop closes open segment", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [{ start: new Date(Date.now() - 10000), end: null }], status: "processing" } });
    env.CallModel._add(call);
    const r = await env.request("POST", `/calls/${CALL_A1}/stop`, USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, active: false });
    const saved = await env.CallModel.findById(CALL_A1);
    assert.equal(saved.userRecording.segments[0].end !== null, true);
  });

  test("stop is no-op if not requested", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
    env.CallModel._add(call);
    const r = await env.request("POST", `/calls/${CALL_A1}/stop`, USER_A);
    assert.equal(r.status, 200);
    const saved = await env.CallModel.findById(CALL_A1);
    assert.equal(saved.userRecording.requested, false);
  });

  test("state returns active and startedAt", async () => {
    const now = new Date();
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [{ start: now, end: null }], status: "processing" } });
    env.CallModel._add(call);
    const r = await env.request("GET", `/calls/${CALL_A1}/state`, USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.active, true);
    assert.equal(r.body.startedAt, now.toISOString());
  });

  test("state returns inactive when no open segment", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [{ start: new Date(), end: new Date() }], status: "processing" } });
    env.CallModel._add(call);
    const r = await env.request("GET", `/calls/${CALL_A1}/state`, USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.body.active, false);
  });
});

describe("beep on disclosure=beep", () => {
  let env;
  beforeEach(async () => {
    env = setupTestEnv();
    process.env.CALL_RECORDING_ENABLED = "true";
  });
  afterEach(async () => {
    delete process.env.CALL_RECORDING_ENABLED;
    await env.cleanup();
  });

  test("beep sent when disclosure=beep", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { disclosure: "beep" } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, fsCallUuid: "fs-uuid-123" });
    env.CallModel._add(call);
    await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
    assert.ok(env.fsApi._calls.some((c) => c.includes("tone_stream://%(400,0,1000)") && c.includes("both")));
  });

  test("no beep when disclosure=none", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { disclosure: "none" } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, fsCallUuid: "fs-uuid-123" });
    env.CallModel._add(call);
    await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
    assert.equal(env.fsApi._calls.filter((c) => c.includes("tone_stream")).length, 0);
  });

  test("no beep when no fsCallUuid", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { disclosure: "beep" } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, fsCallUuid: null });
    env.CallModel._add(call);
    await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
    assert.equal(env.fsApi._calls.filter((c) => c.includes("tone_stream")).length, 0);
  });
});

describe("start validation", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("409 when call already ended", async () => {
    process.env.CALL_RECORDING_ENABLED = "true";
    try {
      const call = makeCallDoc({ _id: CALL_A1, user: USER_A, callEndedAt: new Date() });
      env.CallModel._add(call);
      const r = await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
      assert.equal(r.status, 409);
      assert.equal(r.body.success, false);
      assert.equal(r.body.message, "Call already ended");
    } finally {
      delete process.env.CALL_RECORDING_ENABLED;
    }
  });

  test("503 when CALL_RECORDING_ENABLED!==true", async () => {
    const orig = process.env.CALL_RECORDING_ENABLED;
    process.env.CALL_RECORDING_ENABLED = "false";
    try {
      const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
      env.CallModel._add(call);
      const r = await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
      assert.equal(r.status, 503);
      assert.equal(r.body.success, false);
      assert.equal(r.body.message, "Recording disabled on server");
    } finally {
      process.env.CALL_RECORDING_ENABLED = orig;
    }
  });

  test("start works when CALL_RECORDING_ENABLED=true", async () => {
    const orig = process.env.CALL_RECORDING_ENABLED;
    process.env.CALL_RECORDING_ENABLED = "true";
    try {
      const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
      env.CallModel._add(call);
      const r = await env.request("POST", `/calls/${CALL_A1}/start`, USER_A);
      assert.equal(r.status, 200);
      assert.equal(r.body.success, true);
    } finally {
      process.env.CALL_RECORDING_ENABLED = orig;
    }
  });
});

describe("encodeForCall", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("skipped when not requested", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: false, segments: [], status: "none" } });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");
    const result = await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "not_requested");
  });

  test("skipped when no segments", async () => {
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [], status: "processing" } });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");
    const result = await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });
    assert.equal(result.skipped, true);
    assert.equal(result.reason, "not_requested");
  });

  test("builds correct aselect offsets for partial segments", async () => {
    const answeredAt = new Date(Date.now() - 60000);
    const endedAt = new Date();
    const call = makeCallDoc({
      _id: CALL_A1,
      user: USER_A,
      callAnsweredAt: answeredAt,
      callEndedAt: endedAt,
      userRecording: {
        requested: true,
        segments: [
          { start: new Date(answeredAt.getTime() + 5000), end: new Date(answeredAt.getTime() + 15000) },
          { start: new Date(answeredAt.getTime() + 20000), end: null },
        ],
        status: "processing",
      },
    });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");

    await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });

    const ffmpegArgs = env.encoder._calls[0];
    const afIdx = ffmpegArgs.indexOf("-af");
    assert.ok(afIdx >= 0, "should have -af filter for partial segments");
    const filter = ffmpegArgs[afIdx + 1];
    assert.ok(filter.includes("aselect="));
    assert.ok(filter.includes("between(t,5,"));
    assert.ok(filter.includes("between(t,20,"));
    assert.ok(filter.includes("asetpts=N/SR/TB"));
  });

  test("no aselect filter when covers whole call", async () => {
    const answeredAt = new Date(Date.now() - 60000);
    const endedAt = new Date();
    const call = makeCallDoc({
      _id: CALL_A1,
      user: USER_A,
      callAnsweredAt: answeredAt,
      callEndedAt: endedAt,
      userRecording: {
        requested: true,
        segments: [{ start: answeredAt, end: endedAt }],
        status: "processing",
      },
    });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");

    await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });

    const ffmpegArgs = env.encoder._calls[0];
    const afIdx = ffmpegArgs.indexOf("-af");
    assert.equal(afIdx, -1, "should not have -af filter when covers whole call");
  });

  test("writes sidecar and marks ready", async () => {
    const call = makeCallDoc({
      _id: CALL_A1,
      user: USER_A,
      callAnsweredAt: new Date(Date.now() - 60000),
      callEndedAt: new Date(),
      userRecording: { requested: true, segments: [{ start: new Date(Date.now() - 50000), end: new Date() }], status: "processing" },
    });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");

    const result = await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });

    assert.equal(result.success, true);
    assert.ok(result.path.endsWith(".opus"));
    assert.ok(result.size > 0);
    assert.ok(result.durationSec > 0);

    const sidecarPath = path.join(env.userRecordingDir, USER_A, CALL_A1 + ".json");
    const sidecar = JSON.parse(await fsp.readFile(sidecarPath, "utf8"));
    assert.equal(sidecar.callId, CALL_A1);
    assert.equal(sidecar.ownerId, USER_A);
    assert.ok(sidecar.durationSec > 0);
    assert.ok(sidecar.sizeBytes > 0);
    assert.ok(sidecar.readyAt);
    assert.ok(sidecar.expiresAt);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.status, "ready");
    assert.equal(savedCall.userRecording.sizeBytes, sidecar.sizeBytes);
    assert.equal(savedCall.userRecording.durationSec, sidecar.durationSec);
  });

  test("handles open segment by closing at endedAt", async () => {
    const answeredAt = new Date(Date.now() - 60000);
    const endedAt = new Date();
    const call = makeCallDoc({
      _id: CALL_A1,
      user: USER_A,
      callAnsweredAt: answeredAt,
      callEndedAt: endedAt,
      userRecording: {
        requested: true,
        segments: [{ start: new Date(answeredAt.getTime() + 10000), end: null }],
        status: "processing",
      },
    });
    env.CallModel._add(call);
    const wavPath = path.join(env.root, "test.wav");
    await fsp.writeFile(wavPath, "RIFF");

    await env.service.encodeForCall({ ownerId: USER_A, callId: CALL_A1, wavPath }, { CallModel: env.CallModel, encoder: env.encoder.encode });

    const ffmpegArgs = env.encoder._calls[0];
    const afIdx = ffmpegArgs.indexOf("-af");
    assert.ok(afIdx >= 0);
    const filter = ffmpegArgs[afIdx + 1];
    assert.ok(filter.includes("between(t,10,"));
  });
});

describe("list recordings", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("returns contract shape with retentionHours", async () => {
    const r = await env.request("GET", "/", USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.body.success, true);
    assert.equal(r.body.retentionHours, 12);
    assert.ok(Array.isArray(r.body.recordings));
  });

  test("includes ready recordings from filesystem", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 12345,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");

    const r = await env.request("GET", "/", USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.body.recordings.length, 1);
    const rec = r.body.recordings[0];
    assert.equal(rec.callId, CALL_A1);
    assert.equal(rec.number, "+15557654321");
    assert.equal(rec.direction, "outbound");
    assert.equal(rec.durationSec, 30);
    assert.equal(rec.sizeBytes, 12345);
    assert.equal(rec.status, "ready");
    assert.ok(rec.expiresAt);
  });

  test("includes processing calls from MongoDB", async () => {
    const call = makeCallDoc({
      _id: CALL_A1,
      user: USER_A,
      callAnsweredAt: new Date(),
      userRecording: { requested: true, segments: [{ start: new Date(), end: null }], status: "processing" },
    });
    env.CallModel._add(call);

    const r = await env.request("GET", "/", USER_A);
    assert.equal(r.status, 200);
    const processing = r.body.recordings.find((rec) => rec.status === "processing");
    assert.ok(processing);
    assert.equal(processing.callId, CALL_A1);
    assert.equal(processing.durationSec, 0);
    assert.equal(processing.sizeBytes, 0);
    assert.equal(processing.expiresAt, null);
  });

  test("excludes expired recordings", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
      durationSec: 30,
      sizeBytes: 12345,
      readyAt: new Date(Date.now() - 24 * 3600 * 1000).toISOString(),
      expiresAt: new Date(Date.now() - 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");

    const r = await env.request("GET", "/", USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.body.recordings.length, 0);
  });

  test("tenant isolation: user B does not see user A's recordings", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 12345,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");

    const r = await env.request("GET", "/", USER_B);
    assert.equal(r.status, 200);
    assert.equal(r.body.recordings.length, 0);
  });

  test("sorts by createdAt descending", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const now = new Date();
    for (let i = 0; i < 3; i++) {
      const id = `call${i}`;
      const sidecar = {
        callId: id,
        ownerId: USER_A,
        number: "+15557654321",
        direction: "outbound",
        createdAt: new Date(now.getTime() - i * 1000).toISOString(),
        durationSec: 30,
        sizeBytes: 12345,
        readyAt: new Date().toISOString(),
        expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
      };
      await fsp.writeFile(path.join(userDir, id + ".json"), JSON.stringify(sidecar));
      await fsp.writeFile(path.join(userDir, id + ".opus"), "OPUS_DATA");
    }

    const r = await env.request("GET", "/", USER_A);
    assert.equal(r.status, 200);
    const calls = r.body.recordings.map((rec) => rec.callId);
    assert.deepEqual(calls, ["call0", "call1", "call2"]);
  });
});

describe("audio streaming", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); env.CallModel._add({ _id: CALL_A1, user: USER_A, status: "completed" }); });
  afterEach(async () => { await env.cleanup(); });

  test("full 200 response with correct headers", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const opusData = "OGG_OPUS_DATA";
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), opusData);
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: opusData.length,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const r = await env.request("GET", `/${CALL_A1}/audio`, USER_A);
    assert.equal(r.status, 200);
    assert.equal(r.headers.get("content-type"), "audio/ogg");
    assert.equal(r.headers.get("accept-ranges"), "bytes");
    assert.equal(r.headers.get("cache-control"), "private, no-store");
    assert.equal(r.headers.get("x-content-type-options"), "nosniff");
    assert.ok(r.headers.get("content-disposition").includes("otodial-"));
    assert.ok(r.headers.get("content-disposition").includes(".opus"));
    assert.equal(Number(r.headers.get("content-length")), opusData.length);
  });

  test("Range 206 with Content-Range", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const opusData = "0123456789ABCDEF";
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), opusData);
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: opusData.length,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const res = await fetch(`${env.base}/${CALL_A1}/audio`, {
      headers: { "x-user": USER_A, "range": "bytes=5-10" },
    });
    assert.equal(res.status, 206);
    assert.equal(res.headers.get("content-range"), "bytes 5-10/16");
    assert.equal(res.headers.get("content-length"), "6");
    const body = await res.arrayBuffer();
    assert.equal(Buffer.from(body).toString(), "56789A");
  });

  test("416 for invalid range", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const opusData = "0123456789";
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), opusData);
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: opusData.length,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const res = await fetch(`${env.base}/${CALL_A1}/audio`, {
      headers: { "x-user": USER_A, "range": "bytes=100-200" },
    });
    assert.equal(res.status, 416);
    assert.equal(res.headers.get("content-range"), "bytes */10");
  });

  test("404 when recording not found", async () => {
    const r = await env.request("GET", `/${CALL_A1}/audio`, USER_A);
    assert.equal(r.status, 404);
    assert.equal(r.body.success, false);
  });

  test("tenant isolation: user B gets 404 on user A's audio", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 10,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const r = await env.request("GET", `/${CALL_A1}/audio`, USER_B);
    assert.equal(r.status, 404);
  });
});

describe("invalid id and path traversal", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("400 for invalid callId format", async () => {
    const r = await env.request("GET", "/calls/invalid.id/state", USER_A);
    assert.equal(r.status, 400);
    assert.equal(r.body.success, false);
    assert.equal(r.body.message, "Invalid call id");
  });

  test("400 for path traversal attempt", async () => {
    const r = await env.request("GET", "/calls/..%2F../state", USER_A);
    assert.notEqual(r.status, 200);
  });

  test("400 for empty id", async () => {
    const r = await env.request("GET", "/calls//state", USER_A);
    assert.ok([400, 404].includes(r.status));
  });

  test("400 for id too long", async () => {
    const longId = "x".repeat(129);
    const r = await env.request("GET", `/calls/${longId}/state`, USER_A);
    assert.equal(r.status, 400);
  });

  test("400 for id with spaces", async () => {
    const r = await env.request("GET", "/calls/a b/state", USER_A);
    assert.equal(r.status, 400);
  });
});

describe("ack and delete", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("ack deletes file and sidecar", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 10,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { status: "ready" } });
    env.CallModel._add(call);

    const r = await env.request("POST", `/${CALL_A1}/ack`, USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, deleted: true });

    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".opus")).then(() => false, () => true), true);
    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".json")).then(() => false, () => true), true);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.status, "delivered");
    assert.ok(savedCall.userRecording.deliveredAt);
  });

  test("delete discards without saving", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 10,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));

    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { status: "ready" } });
    env.CallModel._add(call);

    const r = await env.request("DELETE", `/${CALL_A1}`, USER_A);
    assert.equal(r.status, 200);
    assert.deepEqual(r.body, { success: true, deleted: true });

    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".opus")).then(() => false, () => true), true);
    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".json")).then(() => false, () => true), true);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.status, "discarded");
    assert.ok(savedCall.userRecording.deliveredAt);
  });

  test("tenant isolation: user B gets 404 on user A's ack", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const sidecar = { callId: CALL_A1, ownerId: USER_A, number: "+15557654321", direction: "outbound", createdAt: new Date().toISOString(), durationSec: 30, sizeBytes: 10, readyAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString() };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
    env.CallModel._add(call);

    const r = await env.request("POST", `/${CALL_A1}/ack`, USER_B);
    assert.equal(r.status, 404);
  });

  test("tenant isolation: user B gets 404 on user A's delete", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const sidecar = { callId: CALL_A1, ownerId: USER_A, number: "+15557654321", direction: "outbound", createdAt: new Date().toISOString(), durationSec: 30, sizeBytes: 10, readyAt: new Date().toISOString(), expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString() };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
    env.CallModel._add(call);

    const r = await env.request("DELETE", `/${CALL_A1}`, USER_B);
    assert.equal(r.status, 404);
  });
});

describe("cleanupExpired", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("deletes expired .opus and .json files", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const oldTime = Date.now() - 24 * 3600 * 1000;
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date(oldTime).toISOString(),
      durationSec: 30,
      sizeBytes: 10,
      readyAt: new Date(oldTime).toISOString(),
      expiresAt: new Date(oldTime + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");

    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { status: "ready" } });
    env.CallModel._add(call);

    const result = await env.service.cleanupExpired(env.CallModel);
    assert.equal(result.deletedFiles, 1);
    assert.equal(result.deletedSidecars, 1);
    assert.equal(result.markedExpired, 1);

    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".opus")).then(() => false, () => true), true);
    assert.equal(await fsp.access(path.join(userDir, CALL_A1 + ".json")).then(() => false, () => true), true);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.status, "expired");
  });

  test("deletes stale .tmp files older than 1 hour", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const tmpPath = path.join(userDir, "stale.tmp");
    await fsp.writeFile(tmpPath, "temp");
    const stat = await fsp.stat(tmpPath);
    const oldTime = Date.now() - 2 * 3600 * 1000;
    await fsp.utimes(tmpPath, new Date(oldTime), new Date(oldTime));

    const result = await env.service.cleanupExpired(env.CallModel);
    assert.equal(result.deletedFiles, 1);

    assert.equal(await fsp.access(tmpPath).then(() => false, () => true), true);
  });

  test("keeps fresh .tmp files", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const tmpPath = path.join(userDir, "fresh.tmp");
    await fsp.writeFile(tmpPath, "temp");

    const result = await env.service.cleanupExpired(env.CallModel);
    assert.equal(result.deletedFiles, 0);

    assert.ok(await fsp.access(tmpPath).then(() => true, () => false));
  });

  test("keeps non-expired recordings", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const sidecar = {
      callId: CALL_A1,
      ownerId: USER_A,
      number: "+15557654321",
      direction: "outbound",
      createdAt: new Date().toISOString(),
      durationSec: 30,
      sizeBytes: 10,
      readyAt: new Date().toISOString(),
      expiresAt: new Date(Date.now() + 12 * 3600 * 1000).toISOString(),
    };
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".json"), JSON.stringify(sidecar));
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");

    const result = await env.service.cleanupExpired(env.CallModel);
    assert.equal(result.deletedFiles, 0);
    assert.equal(result.deletedSidecars, 0);
    assert.equal(result.markedExpired, 0);

    assert.ok(await fsp.access(path.join(userDir, CALL_A1 + ".opus")).then(() => true, () => false));
  });

  test("handles missing sidecar by using mtime fallback", async () => {
    const userDir = path.join(env.userRecordingDir, USER_A);
    await fsp.mkdir(userDir, { recursive: true });
    const oldTime = Date.now() - 24 * 3600 * 1000;
    await fsp.writeFile(path.join(userDir, CALL_A1 + ".opus"), "OPUS_DATA");
    const stat = await fsp.stat(path.join(userDir, CALL_A1 + ".opus"));
    await fsp.utimes(path.join(userDir, CALL_A1 + ".opus"), new Date(oldTime), new Date(oldTime));

    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { status: "ready" } });
    env.CallModel._add(call);

    const result = await env.service.cleanupExpired(env.CallModel);
    assert.equal(result.deletedFiles, 1);
    assert.equal(result.deletedSidecars, 1);
    assert.equal(result.markedExpired, 1);
  });
});

describe("onCallAnswered auto-record", () => {
  let env;
  beforeEach(async () => { env = setupTestEnv(); });
  afterEach(async () => { await env.cleanup(); });

  test("starts recording when autoRecord=true and not already recording", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { autoRecord: true, disclosure: "beep" } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: false, segments: [], status: "none" } });
    env.CallModel._add(call);

    await env.service.onCallAnswered({ callId: CALL_A1, userId: USER_A, fsUuid: "fs-uuid-123", at: new Date() }, env.CallModel, env.UserModel);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.requested, true);
    assert.equal(savedCall.userRecording.status, "processing");
    assert.equal(savedCall.fsCallUuid, "fs-uuid-123");
    assert.equal(savedCall.userRecording.segments.length, 1);
  });

  test("does not start when autoRecord=false", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { autoRecord: false } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A });
    env.CallModel._add(call);

    await env.service.onCallAnswered({ callId: CALL_A1, userId: USER_A, fsUuid: "fs-uuid-123", at: new Date() }, env.CallModel, env.UserModel);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.requested, false);
  });

  test("does not start when already recording", async () => {
    env.UserModel._add({ _id: USER_A, recordingPrefs: { autoRecord: true } });
    const call = makeCallDoc({ _id: CALL_A1, user: USER_A, userRecording: { requested: true, segments: [{ start: new Date(), end: null }], status: "processing" } });
    env.CallModel._add(call);

    await env.service.onCallAnswered({ callId: CALL_A1, userId: USER_A, fsUuid: "fs-uuid-123", at: new Date() }, env.CallModel, env.UserModel);

    const savedCall = await env.CallModel.findById(CALL_A1);
    assert.equal(savedCall.userRecording.segments.length, 1);
  });
});

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";

// Post-call transcripts live ONLY on the VPS filesystem (never MongoDB).
const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const UUID_RE = /^[A-Za-z0-9-]{1,64}$/;
const MAX_QUEUE = 200;

function invalidId() {
  const e = new Error("Invalid id");
  e.code = "INVALID_ID";
  return e;
}
export function safeSegment(s) {
  const v = String(s ?? "");
  if (!ID_RE.test(v)) throw invalidId();
  return v;
}
export function within(base, p) {
  const b = path.resolve(base);
  const r = path.resolve(p);
  if (!r.startsWith(b + path.sep)) throw invalidId();
  return r;
}
const exists = (p) => fsp.access(p).then(() => true, () => false);

export function createTranscriptService(opts = {}) {
  const transcriptDir = opts.transcriptDir || process.env.TRANSCRIPT_DIR || "/var/lib/otodial/transcripts";
  const recordingDirHost = opts.recordingDirHost || process.env.RECORDING_DIR_HOST || "/var/lib/otodial/recordings";
  const recordingDirFs = opts.recordingDirFs || process.env.RECORDING_DIR_FS || recordingDirHost;
  const transcribeBin = opts.transcribeBin || process.env.TRANSCRIBE_BIN || "/usr/local/bin/otodial-transcribe";
  const execFileImpl = opts.execFileImpl || nodeExecFile;
  const useNice = opts.useNice ?? !opts.execFileImpl;
  const timeoutMs = opts.timeoutMs || 15 * 60 * 1000;

  const queue = [];
  const pending = new Set();
  let running = null;
  let idleWaiters = [];
  const keyOf = (o, c) => o + ":" + c;

  let beforeRecordingDeleteHook = null;
  function setBeforeRecordingDelete(fn) {
    beforeRecordingDeleteHook = typeof fn === "function" ? fn : null;
  }

  const transcriptPath = (o, c) => within(transcriptDir, path.join(transcriptDir, safeSegment(o), safeSegment(c) + ".json"));
  const errorPath = (o, c) => within(transcriptDir, path.join(transcriptDir, safeSegment(o), safeSegment(c) + ".error.json"));
  const recordingHostPath = (c) => within(recordingDirHost, path.join(recordingDirHost, safeSegment(c) + ".wav"));
  const recordingFsPath = (c) => path.posix.join(recordingDirFs, safeSegment(c) + ".wav");

  async function atomicWrite(p, obj) {
    await fsp.mkdir(path.dirname(p), { recursive: true, mode: 0o750 });
    const tmp = p + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(obj), { mode: 0o640 });
    await fsp.rename(tmp, p);
  }

  async function readTranscript(ownerId, callId) {
    const tp = transcriptPath(ownerId, callId);
    const ep = errorPath(ownerId, callId);
    try {
      return { status: "ready", transcript: JSON.parse(await fsp.readFile(tp, "utf8")) };
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }
    if (pending.has(keyOf(ownerId, callId))) return { status: "processing" };
    try {
      const err = JSON.parse(await fsp.readFile(ep, "utf8"));
      return { status: "failed", error: String(err.error || "Transcription failed"), recordingAvailable: await exists(recordingHostPath(callId)) };
    } catch (e) {
      if (e.code !== "ENOENT" && !(e instanceof SyntaxError)) throw e;
    }
    return { status: "not_found", recordingAvailable: await exists(recordingHostPath(callId)) };
  }

  async function writeTranscript(ownerId, callId, data) {
    const tp = transcriptPath(ownerId, callId);
    const doc = {
      callId: String(callId),
      ownerId: String(ownerId),
      createdAt: new Date().toISOString(),
      engine: data.engine || "faster-whisper",
      language: data.language || null,
      durationSec: Number(data.durationSec) || 0,
      text: String(data.text || ""),
      segments: Array.isArray(data.segments)
        ? data.segments.map((s) => ({ start: Number(s.start) || 0, end: Number(s.end) || 0, text: String(s.text || "") }))
        : [],
    };
    await atomicWrite(tp, doc);
    await fsp.rm(errorPath(ownerId, callId), { force: true });
    return doc;
  }

  function runTranscriber(audio) {
    let cmd = transcribeBin;
    let args = [audio];
    if (useNice) {
      const ion = fs.existsSync("/usr/bin/ionice") ? ["/usr/bin/ionice", "-c3"] : [];
      cmd = "nice";
      args = ["-n", "19", ...ion, transcribeBin, audio];
    }
    return new Promise((resolve, reject) => {
      execFileImpl(cmd, args, { timeout: timeoutMs, maxBuffer: 32 * 1024 * 1024 }, (err, stdout) => {
        if (err) return reject(err);
        try {
          const out = JSON.parse(String(stdout).trim().split("\n").pop());
          if (out.error) return reject(new Error(out.error));
          resolve(out);
        } catch {
          reject(new Error("Transcriber returned invalid JSON"));
        }
      });
    });
  }

  async function runJob({ ownerId, callId }) {
    const audio = recordingHostPath(callId);
    try {
      const out = await runTranscriber(audio);
      await writeTranscript(ownerId, callId, out);
      if (beforeRecordingDeleteHook) {
        try {
          await beforeRecordingDeleteHook({ ownerId, callId, wavPath: audio });
        } catch (e) {
          console.warn("[transcript] beforeRecordingDeleteHook failed", { error: e?.message });
        }
      }
      if (process.env.DELETE_RECORDING_AFTER_TRANSCRIPT === "true") await fsp.rm(audio, { force: true });
    } catch (e) {
      if (beforeRecordingDeleteHook) {
        try {
          await beforeRecordingDeleteHook({ ownerId, callId, wavPath: audio });
        } catch (hookErr) {
          console.warn("[transcript] beforeRecordingDeleteHook failed (catch path)", { error: hookErr?.message });
        }
      }
      await atomicWrite(errorPath(ownerId, callId), { error: String(e?.message || e).slice(0, 300), at: new Date().toISOString() }).catch(() => {});
    }
  }

  function pump() {
    if (running) return;
    const job = queue.shift();
    if (!job) {
      const w = idleWaiters;
      idleWaiters = [];
      w.forEach((fn) => fn());
      return;
    }
    running = job;
    runJob(job)
      .catch(() => {})
      .finally(() => {
        pending.delete(keyOf(job.ownerId, job.callId));
        running = null;
        setImmediate(pump);
      });
  }

  async function enqueueTranscription({ ownerId, callId }) {
    const o = safeSegment(ownerId);
    const c = safeSegment(callId);
    const k = keyOf(o, c);
    if (await exists(transcriptPath(o, c))) return { status: "ready" };
    if (pending.has(k)) return { status: "processing" };
    if (!(await exists(recordingHostPath(c)))) return { status: "not_found" };
    if (queue.length >= MAX_QUEUE) return { status: "busy" };
    await fsp.rm(errorPath(o, c), { force: true });
    pending.add(k);
    queue.push({ ownerId: o, callId: c });
    setImmediate(pump);
    return { status: "processing" };
  }

  function whenIdle() {
    if (!running && queue.length === 0) return Promise.resolve();
    return new Promise((r) => idleWaiters.push(r));
  }

  function startRecordingCommand(fsUuid, callId) {
    const u = String(fsUuid ?? "");
    if (!UUID_RE.test(u)) throw invalidId();
    return "uuid_record " + u + " start " + recordingFsPath(callId);
  }

  // --- New functions ---

  async function waitForStableFile(filePath, { maxWaitMs = 15000, pollMs = 500 } = {}) {
    const start = Date.now();
    let lastSize = -1;
    let stableCount = 0;
    while (Date.now() - start < maxWaitMs) {
      try {
        const stat = await fsp.stat(filePath);
        if (stat.size > 44) {
          if (stat.size === lastSize) {
            stableCount++;
            if (stableCount >= 2) return true;
          } else {
            stableCount = 0;
            lastSize = stat.size;
          }
        }
      } catch (e) {
        if (e.code !== "ENOENT") throw e;
      }
      await new Promise((r) => setTimeout(r, pollMs));
    }
    return false;
  }

  async function enqueueTranscriptionAfterWait({ ownerId, callId, maxWaitMs = 20000 }) {
    const audioPath = recordingHostPath(callId);
    const ok = await waitForStableFile(audioPath, { maxWaitMs });
    if (!ok) return { status: "not_found" };
    let attempts = 0;
    while (attempts < 3) {
      const res = await enqueueTranscription({ ownerId, callId });
      if (res.status !== "busy") return res;
      attempts++;
      if (attempts < 3) await new Promise((r) => setTimeout(r, 3000));
    }
    return { status: "busy" };
  }

  async function listTranscripts(ownerId, { CallModel, recordingDir = process.env.USER_RECORDING_DIR || "/var/lib/otodial/user-recordings", q = "", from = "", to = "" } = {}) {
    const o = safeSegment(ownerId);
    const dir = path.join(transcriptDir, o);
    let files = [];
    try {
      files = await fsp.readdir(dir);
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
      return [];
    }
    const jsonFiles = files.filter((f) => f.endsWith(".json") && !f.endsWith(".error.json"));
    const callIds = jsonFiles.map((f) => f.slice(0, -5));
    const validIds = callIds.filter((id) => ID_RE.test(id));
    let callsMap = new Map();
    if (CallModel && validIds.length) {
      const calls = await CallModel.find({ _id: { $in: validIds }, user: ownerId })
        .select("_id direction fromNumber toNumber phoneNumber contactName duration callAnsweredAt createdAt userRecording")
        .lean();
      for (const c of calls) callsMap.set(String(c._id), c);
    }
    const results = [];
    for (const callId of validIds) {
      const tp = transcriptPath(o, callId);
      let doc;
      try {
        doc = JSON.parse(await fsp.readFile(tp, "utf8"));
      } catch (e) {
        continue;
      }
      const call = callsMap.get(callId);
      const number = call
        ? call.direction === "inbound"
          ? call.fromNumber || call.phoneNumber
          : call.toNumber || call.phoneNumber
        : null;
      const direction = call?.direction || null;
      const contactName = call?.contactName || null;
      const recordingFile = path.join(recordingDir, o, safeSegment(callId) + ".opus");
      const hasRecording = (await exists(recordingFile)) || call?.userRecording?.status === "ready";
      const item = {
        callId,
        ownerId: o,
        createdAt: doc.createdAt,
        language: doc.language,
        durationSec: doc.durationSec,
        text: doc.text,
        excerpt: doc.text.slice(0, 180),
        segmentsCount: doc.segments?.length || 0,
        segments: doc.segments,
        number,
        direction,
        contactName,
        hasRecording,
      };
      results.push(item);
    }
    // Filter by q, from, to
    let filtered = results;
    if (q) {
      const qq = q.toLowerCase();
      filtered = filtered.filter(
        (r) =>
          (r.text && r.text.toLowerCase().includes(qq)) ||
          (r.number && r.number.toLowerCase().includes(qq)) ||
          (r.contactName && r.contactName.toLowerCase().includes(qq)) ||
          r.callId.toLowerCase().includes(qq)
      );
    }
    if (from) {
      const fromDate = new Date(from);
      if (!isNaN(fromDate)) filtered = filtered.filter((r) => new Date(r.createdAt) >= fromDate);
    }
    if (to) {
      const toDate = new Date(to);
      if (!isNaN(toDate)) filtered = filtered.filter((r) => new Date(r.createdAt) <= toDate);
    }
    filtered.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return filtered;
  }

  async function deleteTranscript(ownerId, callId) {
    const o = safeSegment(ownerId);
    const c = safeSegment(callId);
    await fsp.rm(transcriptPath(o, c), { force: true });
    await fsp.rm(errorPath(o, c), { force: true });
    return { success: true, deleted: true };
  }

  return {
    readTranscript,
    writeTranscript,
    enqueueTranscription,
    transcriptPath,
    recordingHostPath,
    recordingFsPath,
    startRecordingCommand,
    isRecordingEnabled: () => process.env.CALL_RECORDING_ENABLED === "true",
    whenIdle,
    _queueState: () => ({ queued: queue.length, running: running ? 1 : 0, maxConcurrent: 1 }),
    setBeforeRecordingDelete,
    // new exports
    waitForStableFile,
    enqueueTranscriptionAfterWait,
    listTranscripts,
    deleteTranscript,
  };
}

const defaultService = createTranscriptService();
export const {
  readTranscript,
  writeTranscript,
  enqueueTranscription,
  transcriptPath,
  recordingHostPath,
  recordingFsPath,
  startRecordingCommand,
  isRecordingEnabled,
  whenIdle,
  waitForStableFile,
  enqueueTranscriptionAfterWait,
  listTranscripts,
  deleteTranscript,
} = defaultService;
export default defaultService;

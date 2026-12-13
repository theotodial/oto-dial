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
} = defaultService;
export default defaultService;

import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { safeSegment, within } from "./transcriptService.js";
import CallModelDefault from "../models/Call.js";
import UserModelDefault from "../models/User.js";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

function invalidId() {
  const e = new Error("Invalid id");
  e.code = "INVALID_ID";
  return e;
}

const exists = (p) => fsp.access(p).then(() => true, () => false);

let fsApiImpl = null;
export function setFsApi(fn) {
  fsApiImpl = fn;
}

export function createRecordingService(opts = {}) {
  const userRecordingDir = opts.userRecordingDir || process.env.USER_RECORDING_DIR || "/var/lib/otodial/user-recordings";
  const retentionHours = Number(opts.retentionHours || process.env.RECORDING_RETENTION_HOURS || 12);
  const ffmpegBin = opts.ffmpegBin || process.env.FFMPEG_BIN || "ffmpeg";
  const opusBitrate = opts.opusBitrate || process.env.RECORDING_OPUS_BITRATE || "24k";
  const execFileImpl = opts.execFileImpl || nodeExecFile;
  const useNice = opts.useNice ?? (process.platform !== "win32");
  const InjectedCallModel = opts.CallModel || CallModelDefault;
  const InjectedUserModel = opts.UserModel || UserModelDefault;

  let cleanupTimer = null;
  let cleanupRunning = false;

  function userDir(ownerId) {
    return within(userRecordingDir, path.join(userRecordingDir, safeSegment(ownerId)));
  }

  function opusPath(ownerId, callId) {
    return within(userDir(ownerId), path.join(userDir(ownerId), safeSegment(callId) + ".opus"));
  }

  function sidecarPath(ownerId, callId) {
    return within(userDir(ownerId), path.join(userDir(ownerId), safeSegment(callId) + ".json"));
  }

  async function atomicWrite(p, obj) {
    await fsp.mkdir(path.dirname(p), { recursive: true, mode: 0o750 });
    const tmp = p + "." + process.pid + "." + crypto.randomBytes(6).toString("hex") + ".tmp";
    await fsp.writeFile(tmp, JSON.stringify(obj), { mode: 0o640 });
    await fsp.rename(tmp, p);
  }

  async function readSidecar(ownerId, callId) {
    try {
      return JSON.parse(await fsp.readFile(sidecarPath(ownerId, callId), "utf8"));
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async function writeSidecar(ownerId, callId, data) {
    await atomicWrite(sidecarPath(ownerId, callId), data);
  }

  async function getPreferences(UserModel, userId) {
    const user = await UserModel.findById(userId).select("recordingPrefs").lean();
    const prefs = user?.recordingPrefs || {};
    return {
      autoRecord: Boolean(prefs.autoRecord),
      disclosure: prefs.disclosure === "none" ? "none" : "beep",
    };
  }

  async function setPreferences(UserModel, userId, body) {
    const update = {};
    if (typeof body.autoRecord === "boolean") update["recordingPrefs.autoRecord"] = body.autoRecord;
    if (body.disclosure === "beep" || body.disclosure === "none") update["recordingPrefs.disclosure"] = body.disclosure;
    await UserModel.updateOne({ _id: userId }, { $set: update });
    return getPreferences(UserModel, userId);
  }

  function beepIfNeeded(callDoc, prefs) {
    if (prefs?.disclosure === "beep" && callDoc?.fsCallUuid && fsApiImpl) {
      fsApiImpl(`uuid_broadcast ${callDoc.fsCallUuid} tone_stream://%(400,0,1000) both`).catch(() => {});
    }
  }

  async function start(callDoc) {
    if (!callDoc.userRecording) callDoc.userRecording = { requested: false, segments: [], status: "none" };
    const segs = callDoc.userRecording.segments || (callDoc.userRecording.segments = []);
    if (segs.some((sg) => !sg.end)) return; // already recording
    callDoc.userRecording.requested = true;
    segs.push({ start: new Date(), end: null });
    callDoc.userRecording.status = "processing";
    await callDoc.save();
    let prefs = { disclosure: "beep" };
    try {
      if (callDoc.user) prefs = await getPreferences(InjectedUserModel, callDoc.user?._id || callDoc.user);
    } catch {
      /* default to beep (safer for consent) */
    }
    beepIfNeeded(callDoc, prefs);
  }

  async function stop(callDoc) {
    if (!callDoc.userRecording?.requested) return;
    const now = new Date();
    const segs = callDoc.userRecording.segments;
    for (let i = segs.length - 1; i >= 0; i--) {
      if (!segs[i].end) {
        segs[i].end = now;
        break;
      }
    }
    await callDoc.save();
  }

  async function onCallAnswered({ callId, userId, fsUuid, at }, CallModel = InjectedCallModel, UserModel = InjectedUserModel) {
    try {
      const Call = CallModel;
      const User = UserModel;
      const call = await Call.findById(callId).select("userRecording fsCallUuid").lean();
      if (!call) return;
      const user = await User.findById(userId).select("recordingPrefs").lean();
      const prefs = user?.recordingPrefs || { autoRecord: false, disclosure: "beep" };
      if (!prefs.autoRecord) return;
      if (call.userRecording?.requested) return;
      const callDoc = await Call.findById(callId);
      if (!callDoc) return;
      if (!callDoc.fsCallUuid && fsUuid) callDoc.fsCallUuid = fsUuid;
      await start(callDoc);
    } catch (e) {
      console.warn("[recording] onCallAnswered failed", { error: e?.message });
    }
  }

  async function encodeForCall({ ownerId, callId, wavPath }, { CallModel, encoder } = {}) {
    const Call = CallModel || InjectedCallModel || (await import("../models/Call.js")).default;
    const call = await Call.findById(callId).select("userRecording callAnsweredAt callEndedAt").lean();
    if (!call) return { skipped: true, reason: "call_not_found" };
    if (!call.userRecording?.requested || !call.userRecording?.segments?.length) {
      return { skipped: true, reason: "not_requested" };
    }

    const segments = call.userRecording.segments.map((s) => ({
      start: s.start ? new Date(s.start).getTime() : null,
      end: s.end ? new Date(s.end).getTime() : null,
    }));
    const answeredAt = call.callAnsweredAt ? new Date(call.callAnsweredAt).getTime() : Date.now();
    const endedAt = call.callEndedAt ? new Date(call.callEndedAt).getTime() : Date.now();

    let hasOpen = false;
    for (const s of segments) {
      if (s.end === null) {
        s.end = endedAt;
        hasOpen = true;
      }
    }

    const offsets = segments
      .filter((s) => s.start !== null && s.end !== null && s.end > s.start)
      .map((s) => ({
        start: Math.max(0, (s.start - answeredAt) / 1000),
        end: Math.max(0, (s.end - answeredAt) / 1000),
      }))
      .filter((s) => s.end > s.start);

    if (offsets.length === 0) {
      await Call.updateOne({ _id: callId }, { $set: { "userRecording.status": "failed" } });
      return { skipped: true, reason: "no_valid_segments" };
    }

    const coversWhole = offsets.length === 1 && offsets[0].start <= 0.5 && offsets[0].end >= (endedAt - answeredAt) / 1000 - 0.5;

    const outPath = opusPath(ownerId, callId);
    const tmpOut = outPath + ".tmp";

    let filterArgs = [];
    if (!coversWhole) {
      const aselect = offsets.map((o) => `between(t,${o.start},${o.end})`).join("+");
      filterArgs = ["-af", `aselect='${aselect}',asetpts=N/SR/TB`];
    }

    const ffmpegArgs = [
      "-hide_banner",
      "-loglevel",
      "error",
      "-y",
      "-i",
      wavPath,
      ...filterArgs,
      "-ac",
      "1",
      "-c:a",
      "libopus",
      "-b:a",
      opusBitrate,
      "-application",
      "voip",
      "-vbr",
      "on",
      tmpOut,
    ];

    const runEncoder = encoder || ((args) => {
      const cmd = useNice ? "nice" : ffmpegBin;
      const cmdArgs = useNice ? ["-n", "10", ffmpegBin, ...args] : args;
      return new Promise((resolve, reject) => {
        execFileImpl(cmd, cmdArgs, { timeout: 5 * 60 * 1000 }, (err) => {
          if (err) reject(err);
          else resolve();
        });
      });
    });

    try {
      await fsp.mkdir(path.dirname(tmpOut), { recursive: true, mode: 0o750 });
      await runEncoder(ffmpegArgs);
      const stat = await fsp.stat(tmpOut);
      await fsp.rename(tmpOut, outPath);
      const durationSec = offsets.reduce((sum, o) => sum + (o.end - o.start), 0);
      const readyAt = new Date();
      const expiresAt = new Date(readyAt.getTime() + retentionHours * 3600 * 1000);
      await writeSidecar(ownerId, callId, {
        callId,
        ownerId,
        number: null,
        direction: null,
        createdAt: call.callAnsweredAt || readyAt,
        durationSec,
        sizeBytes: stat.size,
        readyAt: readyAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
      await Call.updateOne(
        { _id: callId },
        {
          $set: {
            "userRecording.status": "ready",
            "userRecording.sizeBytes": stat.size,
            "userRecording.durationSec": durationSec,
            "userRecording.readyAt": readyAt,
            "userRecording.expiresAt": expiresAt,
          },
        }
      );
      return { success: true, path: outPath, size: stat.size, durationSec };
    } catch (e) {
      await fsp.rm(tmpOut, { force: true }).catch(() => {});
      await Call.updateOne({ _id: callId }, { $set: { "userRecording.status": "failed" } }).catch(() => {});
      console.error("[recording] encodeForCall failed", { callId, error: e?.message });
      throw e;
    }
  }

  async function list(ownerId, { CallModel } = {}) {
    const Call = CallModel || InjectedCallModel || (await import("../models/Call.js")).default;
    const dir = userDir(ownerId);
    const results = [];

    try {
      const entries = await fsp.readdir(dir);
      for (const file of entries) {
        if (!file.endsWith(".json")) continue;
        const callId = file.slice(0, -5);
        if (!ID_RE.test(callId)) continue;
        const meta = await readSidecar(ownerId, callId);
        if (!meta) continue;
        if (meta.expiresAt && new Date(meta.expiresAt) < new Date()) {
          await remove(ownerId, callId, "expired", Call);
          continue;
        }
        results.push({
          callId,
          number: meta.number,
          direction: meta.direction,
          createdAt: meta.createdAt,
          durationSec: meta.durationSec,
          sizeBytes: meta.sizeBytes,
          status: "ready",
          expiresAt: meta.expiresAt || null,
        });
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }

    const twelveHoursAgo = new Date(Date.now() - 12 * 3600 * 1000);
    const processingCalls = await Call.find({
      user: ownerId,
      "userRecording.status": "processing",
      createdAt: { $gte: twelveHoursAgo },
    })
      .select("_id userRecording callAnsweredAt direction fromNumber toNumber phoneNumber")
      .lean();

    for (const c of processingCalls) {
      const meta = await readSidecar(ownerId, String(c._id));
      if (meta && meta.expiresAt && new Date(meta.expiresAt) < new Date()) continue;
      results.push({
        callId: String(c._id),
        number: c.direction === "outbound" ? c.toNumber : c.fromNumber || c.phoneNumber,
        direction: c.direction,
        createdAt: c.callAnsweredAt || c.createdAt,
        durationSec: 0,
        sizeBytes: 0,
        status: "processing",
        expiresAt: null,
      });
    }

    results.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return { retentionHours, recordings: results };
  }

  async function resolveAudio(ownerId, callId) {
    const p = opusPath(ownerId, callId);
    try {
      const stat = await fsp.stat(p);
      const meta = await readSidecar(ownerId, callId);
      return { path: p, size: stat.size, meta };
    } catch (e) {
      if (e.code === "ENOENT") return null;
      throw e;
    }
  }

  async function remove(ownerId, callId, reason, CallModel = InjectedCallModel) {
    const op = opusPath(ownerId, callId);
    const sp = sidecarPath(ownerId, callId);
    await fsp.rm(op, { force: true });
    await fsp.rm(sp, { force: true });
    const Call = CallModel || (await import("../models/Call.js")).default;
    const status = reason === "delivered" ? "delivered" : "discarded";
    await Call.updateOne(
      { _id: callId, user: ownerId },
      { $set: { "userRecording.status": status, "userRecording.deliveredAt": new Date() } }
    ).catch(() => {});
    return { deleted: true };
  }

  async function cleanupExpired(CallModel = InjectedCallModel) {
    let deletedFiles = 0;
    let deletedSidecars = 0;
    let markedExpired = 0;

    try {
      const owners = await fsp.readdir(userRecordingDir);
      for (const ownerId of owners) {
        if (!ID_RE.test(ownerId)) continue;
        const dir = path.join(userRecordingDir, ownerId);
        let entries;
        try {
          entries = await fsp.readdir(dir);
        } catch {
          continue;
        }
        for (const file of entries) {
          if (file.endsWith(".tmp")) {
            const tmpPath = path.join(dir, file);
            try {
              const stat = await fsp.stat(tmpPath);
              if (Date.now() - stat.mtimeMs > 3600 * 1000) {
                await fsp.rm(tmpPath, { force: true });
                deletedFiles++;
              }
            } catch {}
            continue;
          }
          if (!file.endsWith(".opus")) continue;
          const callId = file.slice(0, -5);
          if (!ID_RE.test(callId)) continue;
          const opPath = path.join(dir, file);
          const scPath = path.join(dir, callId + ".json");
          let expiresAt = null;
          try {
            const meta = JSON.parse(await fsp.readFile(scPath, "utf8"));
            expiresAt = meta.expiresAt ? new Date(meta.expiresAt).getTime() : null;
          } catch {
            try {
              const stat = await fsp.stat(opPath);
              expiresAt = stat.mtimeMs + retentionHours * 3600 * 1000;
            } catch {}
          }
          if (expiresAt && expiresAt < Date.now()) {
            await fsp.rm(opPath, { force: true });
            await fsp.rm(scPath, { force: true }).catch(() => {});
            deletedFiles++;
            deletedSidecars++;
            const Call = CallModel;
            await Call.updateOne(
              { _id: callId, user: ownerId, "userRecording.status": { $in: ["ready", "processing"] } },
              { $set: { "userRecording.status": "expired" } }
            ).catch(() => {});
            markedExpired++;
          }
        }
      }
    } catch (e) {
      console.error("[recording] cleanupExpired error", { error: e?.message });
    }
    console.log("[recording] cleanup", { deletedFiles, deletedSidecars, markedExpired });
    return { deletedFiles, deletedSidecars, markedExpired };
  }

  function startCleanupTimer() {
    if (cleanupTimer) return;
    const run = async () => {
      if (cleanupRunning) return;
      cleanupRunning = true;
      try {
        await cleanupExpired();
      } finally {
        cleanupRunning = false;
      }
    };
    setTimeout(run, 30000).unref?.();
    cleanupTimer = setInterval(run, 15 * 60 * 1000);
    cleanupTimer.unref?.();
  }

  return {
    getPreferences,
    setPreferences,
    start,
    stop,
    onCallAnswered,
    encodeForCall,
    list,
    resolveAudio,
    remove,
    cleanupExpired,
    startCleanupTimer,
    _internals: { userDir, opusPath, sidecarPath },
  };
}

const defaultService = createRecordingService();
export const {
  getPreferences,
  setPreferences,
  start,
  stop,
  onCallAnswered,
  encodeForCall,
  list,
  resolveAudio,
  remove,
  cleanupExpired,
  startCleanupTimer,
} = defaultService;
export default defaultService;

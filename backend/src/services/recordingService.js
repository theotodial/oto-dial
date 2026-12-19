import fs from "node:fs";
import fsp from "node:fs/promises";
import path from "node:path";
import crypto from "node:crypto";
import { execFile as nodeExecFile } from "node:child_process";
import { safeSegment, within } from "./transcriptService.js";
import Call from "../models/Call.js";
import User from "../models/User.js";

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
  const DefaultCallModel = opts.CallModel || Call;
  const DefaultUserModel = opts.UserModel || User;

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

  async function getPreferences(UserModel = DefaultUserModel, userId) {
    const UModel = UserModel || DefaultUserModel;
    const user = await UModel.findById(userId).select("recordingPrefs").lean();
    const prefs = user?.recordingPrefs || {};
    return {
      autoRecord: Boolean(prefs.autoRecord),
      disclosure: prefs.disclosure === "none" ? "none" : "beep",
    };
  }

  async function setPreferences(UserModel = DefaultUserModel, userId, body) {
    const UModel = UserModel || DefaultUserModel;
    const update = {};
    if (typeof body.autoRecord === "boolean") update["recordingPrefs.autoRecord"] = body.autoRecord;
    if (body.disclosure === "beep" || body.disclosure === "none") update["recordingPrefs.disclosure"] = body.disclosure;
    await UModel.updateOne({ _id: userId }, { $set: update });
    return getPreferences(UModel, userId);
  }

  function beepIfNeeded(callDoc, prefs) {
    if (prefs?.disclosure === "beep" && callDoc?.fsCallUuid && fsApiImpl) {
      try {
        fsApiImpl(`uuid_broadcast ${callDoc.fsCallUuid} tone_stream://%(400,0,1000) both`).catch(() => {});
      } catch (e) {
        console.warn("[recording] beepIfNeeded failed", { error: e?.message });
      }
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
      if (callDoc.user) prefs = await getPreferences(DefaultUserModel, callDoc.user?._id || callDoc.user);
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

  async function onCallAnswered({ callId, userId, fsUuid, at }, CallModel = DefaultCallModel, UserModel = DefaultUserModel) {
    try {
      const call = await CallModel.findById(callId).select("userRecording fsCallUuid").lean();
      if (!call) return;
      const user = await UserModel.findById(userId).select("recordingPrefs").lean();
      const prefs = user?.recordingPrefs || { autoRecord: false, disclosure: "beep" };
      if (!prefs.autoRecord) return;
      if (call.userRecording?.requested) return;
      const callDoc = await CallModel.findById(callId);
      if (!callDoc) return;
      if (!callDoc.fsCallUuid && fsUuid) callDoc.fsCallUuid = fsUuid;
      await start(callDoc);
    } catch (e) {
      console.warn("[recording] onCallAnswered failed", { error: e?.message });
    }
  }

  async function encodeForCall({ ownerId, callId, wavPath }, { CallModel, encoder } = {}) {
    const Model = CallModel || DefaultCallModel;
    const call = await Model.findById(callId).select("userRecording callAnsweredAt callEndedAt direction fromNumber toNumber phoneNumber contactName").lean();
    if (!call) return { skipped: true, reason: "call_not_found" };
    if (!call.callAnsweredAt) {
      await Model.updateOne({ _id: callId }, { $set: { "userRecording.status": "failed" } });
      return { skipped: true, reason: "not_answered" };
    }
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
      await Model.updateOne({ _id: callId }, { $set: { "userRecording.status": "failed" } });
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
      "-f",
      "ogg",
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
      const number = (call.direction === "inbound" ? (call.fromNumber || call.phoneNumber) : (call.toNumber || call.phoneNumber)) || null;
      await writeSidecar(ownerId, callId, {
        callId,
        ownerId,
        number,
        direction: call.direction || null,
        contactName: call.contactName || null,
        createdAt: call.callAnsweredAt || readyAt,
        durationSec,
        sizeBytes: stat.size,
        readyAt: readyAt.toISOString(),
        expiresAt: expiresAt.toISOString(),
      });
      await Model.updateOne(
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
      await Model.updateOne({ _id: callId }, { $set: { "userRecording.status": "failed" } }).catch(() => {});
      console.error("[recording] encodeForCall failed", { callId, error: e?.message });
      throw e;
    }
  }

  async function list(ownerId, { CallModel } = {}) {
    const Model = CallModel || DefaultCallModel;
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
        const transcriptDir = process.env.TRANSCRIPT_DIR || "/var/lib/otodial/transcripts";
        const transcriptPath = path.join(transcriptDir, safeSegment(ownerId), safeSegment(callId) + ".json");
        const hasTranscript = await exists(transcriptPath);
        results.push({
          callId,
          number: meta.number,
          direction: meta.direction,
          contactName: meta.contactName,
          createdAt: meta.createdAt,
          durationSec: meta.durationSec,
          sizeBytes: meta.sizeBytes,
          status: "ready",
          expiresAt: meta.expiresAt || null,
          hasTranscript,
        });
      }
    } catch (e) {
      if (e.code !== "ENOENT") throw e;
    }

    const twelveHoursAgo = new Date(Date.now() - 12 * 3600 * 1000);
    const processingCalls = await Model.find({
      user: ownerId,
      "userRecording.status": "processing",
      createdAt: { $gte: twelveHoursAgo },
    })
      .select("_id userRecording callAnsweredAt direction fromNumber toNumber phoneNumber contactName")
      .lean();

    for (const c of processingCalls) {
      const meta = await readSidecar(ownerId, String(c._id));
      if (meta && meta.expiresAt && new Date(meta.expiresAt) < new Date()) continue;
      const transcriptDir = process.env.TRANSCRIPT_DIR || "/var/lib/otodial/transcripts";
      const transcriptPath = path.join(transcriptDir, safeSegment(ownerId), safeSegment(String(c._id)) + ".json");
      const hasTranscript = await exists(transcriptPath);
      results.push({
        callId: String(c._id),
        number: c.direction === "outbound" ? c.toNumber : c.fromNumber || c.phoneNumber,
        direction: c.direction,
        contactName: c.contactName,
        createdAt: c.callAnsweredAt || c.createdAt,
        durationSec: 0,
        sizeBytes: 0,
        status: "processing",
        expiresAt: null,
        hasTranscript,
      });
    }

    results.sort((a, b) => new Date(b.createdAt) - new Date(a.createdAt));
    return { retentionHours, recordings: results };
  }

  async function hasRecording(ownerId, callId) {
    const p = opusPath(ownerId, callId);
    return exists(p);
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

  async function remove(ownerId, callId, reason, callModelArg) {
    const op = opusPath(ownerId, callId);
    const sp = sidecarPath(ownerId, callId);
    await fsp.rm(op, { force: true });
    await fsp.rm(sp, { force: true });
    const Model = (callModelArg && callModelArg.CallModel) ? callModelArg.CallModel : (callModelArg || DefaultCallModel);
    const status = reason === "delivered" ? "delivered" : "discarded";
    await Model.updateOne(
      { _id: callId, user: ownerId },
      { $set: { "userRecording.status": status, "userRecording.deliveredAt": new Date() } }
    ).catch(() => {});
    return { deleted: true };
  }

  async function cleanupExpired(callModelArg) {
    const CleanupCallModel = (callModelArg && callModelArg.CallModel) ? callModelArg.CallModel : (callModelArg || DefaultCallModel);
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
            const CallRef = CleanupCallModel;
            await CleanupCallModel.updateOne(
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
    hasRecording,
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
  hasRecording,
  resolveAudio,
  remove,
  cleanupExpired,
  startCleanupTimer,
} = defaultService;
export default defaultService;

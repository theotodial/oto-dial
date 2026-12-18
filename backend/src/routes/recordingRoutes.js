import fs from "node:fs";
import express from "express";
import recordingService from "../services/recordingService.js";
import Call from "../models/Call.js";
import User from "../models/User.js";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OBJECT_ID_RE = /^[a-f0-9]{24}$/i;

function validateId(id, res) {
  if (!ID_RE.test(String(id || ""))) {
    res.status(400).json({ success: false, message: "Invalid call id" });
    return false;
  }
  return true;
}

export function createRecordingRouter({ CallModel = Call, UserModel = User, service = recordingService } = {}) {
  const router = express.Router();

  async function loadOwnedCall(req, res, callId, { allowActiveFallback = false } = {}) {
    const uid = req.user?._id || req.user?.id;
    if (!uid) {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return null;
    }
    let call = null;
    if (OBJECT_ID_RE.test(callId)) {
      call = await CallModel.findOne({ _id: callId, user: uid }).select("_id user fsCallUuid callAnsweredAt callEndedAt status direction fromNumber toNumber phoneNumber userRecording").lean();
    }
    if (!call) {
      call = await CallModel.findOne({
        user: uid,
        $or: [
          { fsCallUuid: callId },
          { fsBLegUuid: callId },
          { webrtcRtcCallId: callId },
          { webrtcLocalCallId: callId },
          { telnyxCallControlId: callId },
          { telnyxCallSessionId: callId },
        ],
      }).select("_id user fsCallUuid callAnsweredAt callEndedAt status direction fromNumber toNumber phoneNumber userRecording").lean();
    }
    if (!call && allowActiveFallback) {
      const fourHoursAgo = new Date(Date.now() - 4 * 3600 * 1000);
      call = await CallModel.findOne({
        user: uid,
        callEndedAt: null,
        status: { $in: ["answered", "in-progress", "ringing", "dialing", "early-media"] },
        createdAt: { $gte: fourHoursAgo },
      })
        .sort({ createdAt: -1 })
        .select("_id user fsCallUuid callAnsweredAt callEndedAt status direction fromNumber toNumber phoneNumber userRecording")
        .lean();
    }
    if (!call) {
      res.status(404).json({ success: false, message: "Call not found" });
      return null;
    }
    return call;
  }

  router.get("/preferences", async (req, res) => {
    try {
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const prefs = await service.getPreferences(UserModel, uid);
      res.json({ success: true, preferences: prefs });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to get preferences" });
    }
  });

  router.put("/preferences", async (req, res) => {
    try {
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const prefs = await service.setPreferences(UserModel, uid, req.body || {});
      res.json({ success: true, preferences: prefs });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to set preferences" });
    }
  });

  router.post("/calls/:callId/start", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      if (process.env.CALL_RECORDING_ENABLED !== "true") {
        return res.status(503).json({ success: false, message: "Recording disabled on server" });
      }
      const call = await loadOwnedCall(req, res, callId, { allowActiveFallback: true });
      if (!call) return;
      if (call.callEndedAt) {
        return res.status(409).json({ success: false, message: "Call already ended" });
      }
      const callDoc = await CallModel.findById(call._id);
      if (!callDoc) return res.status(404).json({ success: false, message: "Call not found" });
      await service.start(callDoc);
      res.json({ success: true, active: true });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to start recording" });
    }
  });

  router.post("/calls/:callId/stop", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      const call = await loadOwnedCall(req, res, callId, { allowActiveFallback: true });
      if (!call) return;
      const callDoc = await CallModel.findById(call._id);
      if (!callDoc) return res.status(404).json({ success: false, message: "Call not found" });
      await service.stop(callDoc);
      res.json({ success: true, active: false });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to stop recording" });
    }
  });

  router.get("/calls/:callId/state", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      const call = await loadOwnedCall(req, res, callId, { allowActiveFallback: true });
      if (!call) return;
      const ur = call.userRecording || { requested: false, segments: [] };
      const active = ur.requested && ur.segments.some((s) => !s.end);
      const startedAt = ur.segments.length ? ur.segments[0].start : null;
      res.json({ success: true, active, startedAt: startedAt ? new Date(startedAt).toISOString() : null, callId: String(call._id) });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to get recording state" });
    }
  });

  router.get("/", async (req, res) => {
    try {
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const data = await service.list(uid, { CallModel });
      res.json({ success: true, ...data });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to list recordings" });
    }
  });

  function sendAudioRange(res, filePath, fileSize, rangeHeader) {
    const range = rangeHeader && rangeHeader.match(/bytes=(\d*)-(\d*)/);
    if (!range) {
      res.setHeader("Content-Length", fileSize);
      res.setHeader("Content-Type", "audio/ogg");
      return fs.createReadStream(filePath);
    }
    let start;
    let end;
    if (!range[1] && range[2]) {
      start = Math.max(0, fileSize - parseInt(range[2], 10));
      end = fileSize - 1;
    } else {
      start = range[1] ? parseInt(range[1], 10) : 0;
      end = Math.min(range[2] ? parseInt(range[2], 10) : fileSize - 1, fileSize - 1);
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || start >= fileSize || start > end) {
      res.setHeader("Content-Range", `bytes */${fileSize}`);
      res.status(416).end();
      return null;
    }
    const chunkSize = end - start + 1;
    res.status(206);
    res.setHeader("Content-Range", `bytes ${start}-${end}/${fileSize}`);
    res.setHeader("Content-Length", chunkSize);
    res.setHeader("Content-Type", "audio/ogg");
    return fs.createReadStream(filePath, { start, end });
  }

  router.get("/:callId/audio", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const call = await CallModel.findOne({ _id: callId, user: uid }).select("_id").lean();
      if (!call) return res.status(404).json({ success: false, message: "Call not found" });
      const resolved = await service.resolveAudio(uid, callId);
      if (!resolved) return res.status(404).json({ success: false, message: "Recording not found" });
      const { path: filePath, size, meta } = resolved;
      const created = meta?.createdAt ? new Date(meta.createdAt) : new Date();
      const dateStr = created.toISOString().slice(0, 19).replace(/[-:]/g, "").replace("T", "-");
      const digits = (meta?.number || "").replace(/\D/g, "").slice(-10);
      const filename = `otodial-${digits || callId.slice(-10)}-${dateStr}.opus`;
      res.setHeader("Accept-Ranges", "bytes");
      res.setHeader("Cache-Control", "private, no-store");
      res.setHeader("X-Content-Type-Options", "nosniff");
      res.setHeader("Content-Disposition", `attachment; filename="${filename}"`);
      const stream = sendAudioRange(res, filePath, size, req.headers.range);
      if (!stream) return;
      stream.on("error", () => res.status(500).end());
      stream.pipe(res);
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to stream audio" });
    }
  });

  router.post("/:callId/ack", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const call = await CallModel.findOne({ _id: callId, user: uid }).select("_id").lean();
      if (!call) return res.status(404).json({ success: false, message: "Call not found" });
      await service.remove(uid, callId, "delivered", { CallModel });
      res.json({ success: true, deleted: true });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to acknowledge recording" });
    }
  });

  router.delete("/:callId", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!validateId(callId, res)) return;
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const call = await CallModel.findOne({ _id: callId, user: uid }).select("_id").lean();
      if (!call) return res.status(404).json({ success: false, message: "Call not found" });
      await service.remove(uid, callId, "discarded", { CallModel });
      res.json({ success: true, deleted: true });
    } catch (e) {
      console.error("[recordings]", e?.message || e);
      res.status(500).json({ success: false, message: "Failed to delete recording" });
    }
  });

  return router;
}

export default createRecordingRouter();

import express from "express";
import Call from "../models/Call.js";
import defaultService from "../services/transcriptService.js";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;

// Mounted at /api/calls behind authenticateUser. Transcripts are read from VPS disk only.
export function createTranscriptRouter({ CallModel = Call, service = defaultService } = {}) {
  const router = express.Router();

  async function loadOwnedCall(req, res) {
    const callId = String(req.params.callId || "");
    if (!ID_RE.test(callId)) {
      res.status(400).json({ success: false, message: "Invalid call id" });
      return null;
    }
    const uid = req.user?._id || req.user?.id;
    if (!uid) {
      res.status(401).json({ success: false, message: "Unauthorized" });
      return null;
    }
    let call = null;
    try {
      call = await CallModel.findOne({ _id: callId, user: uid }).select("_id user").lean();
    } catch (e) {
      if (e?.name !== "CastError") throw e;
    }
    if (!call) {
      res.status(404).json({ success: false, status: "not_found", message: "Call not found" });
      return null;
    }
    return { callId: String(call._id), ownerId: String(call.user) };
  }

  router.get("/:callId/transcript", async (req, res) => {
    try {
      const c = await loadOwnedCall(req, res);
      if (!c) return;
      const r = await service.readTranscript(c.ownerId, c.callId);
      res.json({ success: true, callId: c.callId, ...r });
    } catch {
      res.status(500).json({ success: false, message: "Transcript lookup failed" });
    }
  });

  router.post("/:callId/transcript", async (req, res) => {
    try {
      const c = await loadOwnedCall(req, res);
      if (!c) return;
      const cur = await service.readTranscript(c.ownerId, c.callId);
      if (cur.status === "ready") return res.json({ success: true, callId: c.callId, ...cur });
      if (cur.status === "processing") return res.status(202).json({ success: true, callId: c.callId, status: "processing" });
      const r = await service.enqueueTranscription(c);
      if (r.status === "ready") return res.json({ success: true, callId: c.callId, ...(await service.readTranscript(c.ownerId, c.callId)) });
      if (r.status === "processing") return res.status(202).json({ success: true, callId: c.callId, status: "processing" });
      if (r.status === "busy") return res.status(503).json({ success: false, status: "busy", message: "Transcription queue is full, try again later" });
      return res.status(404).json({ success: false, callId: c.callId, status: "not_found", message: "No recording available for this call" });
    } catch {
      res.status(500).json({ success: false, message: "Transcription request failed" });
    }
  });

  return router;
}

export default createTranscriptRouter();

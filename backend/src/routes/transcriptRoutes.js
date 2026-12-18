import express from "express";
import Call from "../models/Call.js";
import defaultService from "../services/transcriptService.js";

const ID_RE = /^[A-Za-z0-9_-]{1,128}$/;
const OBJECT_ID_RE = /^[a-fA-F0-9]{24}$/;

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
      if (OBJECT_ID_RE.test(callId)) {
        call = await CallModel.findOne({ _id: callId, user: uid }).select("_id user").lean();
      } else {
        call = await CallModel.findOne({
          $or: [
            { fsCallUuid: callId },
            { fsBLegUuid: callId },
            { webrtcRtcCallId: callId },
            { telnyxCallControlId: callId },
          ],
          user: uid,
        }).select("_id user").lean();
      }
    } catch (e) {
      if (e?.name !== "CastError") throw e;
    }
    if (!call) {
      res.status(404).json({ success: false, status: "not_found", message: "Call not found" });
      return null;
    }
    return { callId: String(call._id), ownerId: String(call.user) };
  }

  // GET /transcripts - list all transcripts for the authenticated user
  router.get("/transcripts", async (req, res) => {
    try {
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const { q = "", from = "", to = "" } = req.query;
      const transcripts = await service.listTranscripts(uid, { CallModel, q, from, to });
      res.json({ success: true, transcripts });
    } catch (e) {
      console.error("[transcripts] list error:", e);
      res.status(500).json({ success: false, message: "Failed to list transcripts" });
    }
  });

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

  router.delete("/:callId/transcript", async (req, res) => {
    try {
      const c = await loadOwnedCall(req, res);
      if (!c) return;
      await service.deleteTranscript(c.ownerId, c.callId);
      res.json({ success: true, deleted: true });
    } catch {
      res.status(500).json({ success: false, message: "Failed to delete transcript" });
    }
  });

  return router;
}

// Standalone router for /api/transcripts (or similar) with full CRUD
export function createStandaloneTranscriptRouter({ CallModel = Call, service = defaultService } = {}) {
  const router = express.Router();

  // GET / -> list transcripts
  router.get("/", async (req, res) => {
    try {
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      const { q = "", from = "", to = "" } = req.query;
      const transcripts = await service.listTranscripts(uid, { CallModel, q, from, to });
      res.json({ success: true, transcripts });
    } catch (e) {
      console.error("[standalone transcripts] list error:", e);
      res.status(500).json({ success: false, message: "Failed to list transcripts" });
    }
  });

  // GET /:callId -> read transcript with Call enrichment
  router.get("/:callId", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!ID_RE.test(callId)) return res.status(400).json({ success: false, message: "Invalid call id" });
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      // Verify ownership via CallModel (support multiple ID types)
      let call = null;
      try {
        if (OBJECT_ID_RE.test(callId)) {
          call = await CallModel.findOne({ _id: callId, user: uid }).lean();
        } else {
          call = await CallModel.findOne({
            $or: [
              { fsCallUuid: callId },
              { fsBLegUuid: callId },
              { webrtcRtcCallId: callId },
              { telnyxCallControlId: callId },
            ],
            user: uid,
          }).lean();
        }
      } catch (e) {
        if (e?.name !== "CastError") throw e;
      }
      if (!call) return res.status(404).json({ success: false, status: "not_found", message: "Call not found" });
      const ownerId = String(call.user);
      const r = await service.readTranscript(ownerId, callId);
      // Enrich with call info
      const number = call.direction === "inbound" ? call.fromNumber || call.phoneNumber : call.toNumber || call.phoneNumber;
      const direction = call.direction || null;
      const contactName = call.contactName || null;
      const recordingDir = process.env.USER_RECORDING_DIR || "/var/lib/otodial/user-recordings";
      const recordingFile = path.join(recordingDir, service.safeSegment(ownerId), service.safeSegment(callId) + ".opus");
      const hasRecording = (await service.exists(recordingFile)) || call.userRecording?.status === "ready";
      if (r.status === "ready") {
        r.transcript = { ...r.transcript, number, direction, contactName, hasRecording };
      } else {
        r.number = number;
        r.direction = direction;
        r.contactName = contactName;
        r.hasRecording = hasRecording;
      }
      res.json({ success: true, callId, ...r });
    } catch (e) {
      console.error("[standalone transcripts] get error:", e);
      res.status(500).json({ success: false, message: "Transcript lookup failed" });
    }
  });

  // POST /:callId -> trigger/poll transcription
  router.post("/:callId", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!ID_RE.test(callId)) return res.status(400).json({ success: false, message: "Invalid call id" });
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      // Verify ownership
      let call = null;
      try {
        if (OBJECT_ID_RE.test(callId)) {
          call = await CallModel.findOne({ _id: callId, user: uid }).lean();
        } else {
          call = await CallModel.findOne({
            $or: [
              { fsCallUuid: callId },
              { fsBLegUuid: callId },
              { webrtcRtcCallId: callId },
              { telnyxCallControlId: callId },
            ],
            user: uid,
          }).lean();
        }
      } catch (e) {
        if (e?.name !== "CastError") throw e;
      }
      if (!call) return res.status(404).json({ success: false, status: "not_found", message: "Call not found" });
      const ownerId = String(call.user);
      const cur = await service.readTranscript(ownerId, callId);
      if (cur.status === "ready") return res.json({ success: true, callId, ...cur });
      if (cur.status === "processing") return res.status(202).json({ success: true, callId, status: "processing" });
      const r = await service.enqueueTranscription({ ownerId, callId });
      if (r.status === "ready") return res.json({ success: true, callId, ...(await service.readTranscript(ownerId, callId)) });
      if (r.status === "processing") return res.status(202).json({ success: true, callId, status: "processing" });
      if (r.status === "busy") return res.status(503).json({ success: false, status: "busy", message: "Transcription queue is full, try again later" });
      return res.status(404).json({ success: false, callId, status: "not_found", message: "No recording available for this call" });
    } catch (e) {
      console.error("[standalone transcripts] post error:", e);
      res.status(500).json({ success: false, message: "Transcription request failed" });
    }
  });

  // DELETE /:callId -> delete transcript
  router.delete("/:callId", async (req, res) => {
    try {
      const callId = String(req.params.callId || "");
      if (!ID_RE.test(callId)) return res.status(400).json({ success: false, message: "Invalid call id" });
      const uid = req.user?._id || req.user?.id;
      if (!uid) return res.status(401).json({ success: false, message: "Unauthorized" });
      // Verify ownership
      let call = null;
      try {
        if (OBJECT_ID_RE.test(callId)) {
          call = await CallModel.findOne({ _id: callId, user: uid }).lean();
        } else {
          call = await CallModel.findOne({
            $or: [
              { fsCallUuid: callId },
              { fsBLegUuid: callId },
              { webrtcRtcCallId: callId },
              { telnyxCallControlId: callId },
            ],
            user: uid,
          }).lean();
        }
      } catch (e) {
        if (e?.name !== "CastError") throw e;
      }
      if (!call) return res.status(404).json({ success: false, status: "not_found", message: "Call not found" });
      const ownerId = String(call.user);
      await service.deleteTranscript(ownerId, callId);
      res.json({ success: true, deleted: true });
    } catch (e) {
      console.error("[standalone transcripts] delete error:", e);
      res.status(500).json({ success: false, message: "Failed to delete transcript" });
    }
  });

  return router;
}

export default createTranscriptRouter();

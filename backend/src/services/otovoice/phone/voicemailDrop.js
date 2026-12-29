import crypto from "node:crypto";
import OtoVoiceVoicemailAudio from "../../../models/otovoice/OtoVoiceVoicemailAudio.js";
import { synthesizeStream } from "../providers/tts/index.js";

/**
 * Voicemail drop: after answering-machine detection says "machine" and the beep is heard, play the agent's
 * voicemail (an uploaded recording, or the text message rendered in the agent's own voice), then hang up.
 * Carrier TTS is only the last-resort fallback when audio cannot be rendered.
 */

export const VOICEMAIL_PUBLIC_PREFIX = "/api/otovoice-public/voicemail/";
export const MAX_VOICEMAIL_AUDIO_BYTES = 3 * 1024 * 1024;

export function publicBase(env = process.env) {
  return String(env.OTOVOICE_PUBLIC_BASE_URL || "https://otodial.com").trim().replace(/\/+$/, "");
}

export function voicemailAudioUrl(token, env = process.env) {
  return publicBase(env) + VOICEMAIL_PUBLIC_PREFIX + token;
}

/** What the agent should do on a machine: "hangup" | "leave_tts" | "leave_audio" (a leave option with nothing to say falls back to hangup). */
export function voicemailAction(agent) {
  const a = String(agent?.voicemailAction || "hangup");
  if (a === "leave_audio" && /^https:\/\//.test(String(agent?.voicemailAudioUrl || ""))) return "leave_audio";
  if (a === "leave_audio" && String(agent?.voicemailMessage || "").trim()) return "leave_tts";
  if (a === "leave_tts" && String(agent?.voicemailMessage || "").trim()) return "leave_tts";
  return "hangup";
}

/** Telnyx dial parameters for answering-machine detection (beep detection only when a message will be left). */
export function amdDialParams(agent, env = process.env) {
  if (!agent?.amdEnabled) return {};
  const premium = String(env.OTOVOICE_AMD_MODE || "").trim().toLowerCase() === "premium";
  if (premium) return { answering_machine_detection: "premium" };
  return { answering_machine_detection: voicemailAction(agent) === "hangup" ? "detect" : "detect_beep" };
}

export function isMachineResult(result) {
  return ["machine", "fax_detected"].includes(String(result || "").toLowerCase());
}

function sniffAudio(buf) {
  if (!buf || buf.length < 12) return "";
  if (buf.subarray(0, 4).toString("ascii") === "RIFF" && buf.subarray(8, 12).toString("ascii") === "WAVE") return "audio/wav";
  if (buf.subarray(0, 3).toString("ascii") === "ID3" || (buf[0] === 0xff && (buf[1] & 0xe0) === 0xe0)) return "audio/mpeg";
  return "";
}

/** Store an uploaded MP3/WAV (<= 3 MB). Returns { url, token } or { error }. */
export async function saveUploadedVoicemail({ userId, agentId, audioBase64, Model = OtoVoiceVoicemailAudio, env = process.env }) {
  let buf;
  try {
    buf = Buffer.from(String(audioBase64 || "").replace(/^data:[^,]*,/, ""), "base64");
  } catch {
    return { error: "invalid_audio" };
  }
  if (!buf.length) return { error: "invalid_audio" };
  if (buf.length > MAX_VOICEMAIL_AUDIO_BYTES) return { error: "audio_too_large" };
  const mimeType = sniffAudio(buf);
  if (!mimeType) return { error: "unsupported_audio", message: "Upload an MP3 or WAV file." };
  const token = crypto.randomBytes(32).toString("hex");
  await Model.create({ userId, agentId, kind: "upload", token, mimeType, bytes: buf.length, data: buf });
  return { url: voicemailAudioUrl(token, env), token, mimeType, bytes: buf.length };
}

/**
 * Audio URL to drop for this agent, or "" when only carrier TTS is possible.
 * Text messages are rendered once per (user, voice, emotion, text) and cached.
 */
export async function prepareVoicemailAudio({ agent, userId, Model = OtoVoiceVoicemailAudio, synth = synthesizeStream, env = process.env } = {}) {
  const action = voicemailAction(agent);
  if (action === "leave_audio") return String(agent.voicemailAudioUrl);
  if (action !== "leave_tts") return "";
  const text = String(agent.voicemailMessage || "").trim().slice(0, 600);
  const voice = String(agent.voice || "");
  const emotion = String(agent.voiceEmotion || "auto");
  const cacheKey = crypto.createHash("sha256").update([String(userId), voice, emotion, text].join("|")).digest("hex");
  const hit = await Model.findOne({ userId, cacheKey }).select("token").lean();
  if (hit?.token) return voicemailAudioUrl(hit.token, env);
  const out = await synth(text, voice, { rawText: true, humanize: false, allowCartesia: true, emotion: emotion === "auto" ? undefined : emotion });
  if (!out || out.mock || !out.audioBase64) return "";
  const data = Buffer.from(out.audioBase64, "base64");
  const mimeType = sniffAudio(data) || String(out.mimeType || "");
  if (!["audio/mpeg", "audio/wav"].includes(mimeType)) return "";
  const token = crypto.randomBytes(32).toString("hex");
  await Model.create({ userId, agentId: agent._id, kind: "tts", cacheKey, token, mimeType, bytes: data.length, data, text, voice });
  return voicemailAudioUrl(token, env);
}

/** GET /api/otovoice-public/voicemail/:token — public by design (the carrier fetches it), token is unguessable. */
export async function serveVoicemailAudio(req, res, { Model = OtoVoiceVoicemailAudio } = {}) {
  const token = String(req.params?.token || "");
  if (!/^[a-f0-9]{64}$/.test(token)) return res.status(404).end();
  const doc = await Model.findOne({ token }).select("mimeType data").lean();
  if (!doc?.data) return res.status(404).end();
  res.set("Content-Type", doc.mimeType || "audio/mpeg");
  res.set("Cache-Control", "private, max-age=3600");
  res.set("X-Content-Type-Options", "nosniff");
  const d = doc.data;
  return res.end(Buffer.isBuffer(d) ? d : Buffer.from(d.buffer ?? d));
}

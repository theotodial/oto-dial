import crypto from "node:crypto";
import fs from "node:fs/promises";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { WebSocket, WebSocketServer } from "ws";
import { EslClient } from "../../freeswitch/eslClient.js";
import { fsSettings } from "../../freeswitch/fsSettings.js";
import { OtoVoiceIntegration } from "../../../models/otovoice/index.js";
import OtoVoiceVoicemailAudio from "../../../models/otovoice/OtoVoiceVoicemailAudio.js";
import PhoneNumber from "../../../models/PhoneNumber.js";
import { synthesizeStream } from "../providers/tts/index.js";
import { VOICEMAIL_PUBLIC_PREFIX, publicBase } from "./voicemailDrop.js";

/**
 * OTO Voice AI phone calls on self-hosted FreeSWITCH (Telnyx Elastic SIP trunk, no Call Control fees).
 *
 * Media:  FreeSWITCH runs the AI leg in the isolated "otovoice_ai_call" context. mod_ov_stream (our build of
 *         mod_audio_stream with return audio) streams the caller's audio (PCM16 8 kHz, binary frames) to
 *         ws://127.0.0.1:<PORT>/ws/otovoice-fs/<token> and plays back {"type":"ovAudio"} PCM16 sent on the same
 *         socket ({"type":"ovClear"} drops queued audio = barge-in). Node pipes that socket to the Pipecat engine
 *         (/ws/fsphone/<token>), injects keypad digits, and runs answering-machine detection on the caller audio.
 * Control: a dedicated ESL connection (not the human dialer's) originates, answers, plays hold music / whisper /
 *         voicemail files, bridges transfers, sends DTMF and hangs up. Its events are translated into the same
 *         event shapes the Telnyx path uses, so one state machine (telnyxPhone.js) drives both carriers.
 * Isolation: AI legs never carry otodial_* variables, so the human dialer's ESL handler ignores them; inbound
 *         AI routing is a generated public-dialplan file listing ONLY numbers with an enabled OTO Voice inbound route.
 */

export const FS_STREAM_PREFIX = "/ws/otovoice-fs/";
const OV_EVENTS = ["CHANNEL_ANSWER", "CHANNEL_HANGUP_COMPLETE", "PLAYBACK_STOP", "DTMF", "BACKGROUND_JOB", "CUSTOM", "otovoice::inbound"];

const clean = (v) => String(v ?? "").trim().replace(/^["']|["']$/g, "");

export function phoneTransport(env = process.env) {
  return clean(env.OTOVOICE_PHONE_TRANSPORT).toLowerCase() === "freeswitch" ? "freeswitch" : "telnyx";
}

export function fsPhoneConfig(env = process.env) {
  const gw = clean(env.OTOVOICE_FS_GATEWAY) || "telnyx";
  return {
    gateway: /^[A-Za-z0-9_.-]{1,64}$/.test(gw) ? gw : "telnyx",
    port: Number(env.PORT || 5000),
    hostMediaDir: clean(env.OTOVOICE_FS_MEDIA_DIR) || "/opt/freeswitch-lab/data/otovoice",
    fsMediaDir: clean(env.OTOVOICE_FS_MEDIA_FS_DIR) || "/var/lib/freeswitch/otovoice",
    didFile: clean(env.OTOVOICE_FS_DID_FILE) || "/opt/freeswitch-lab/conf/dialplan/public/00_otovoice_ai_did.xml",
    moduleName: "mod_ov_stream",
    syncMs: Math.max(15000, Number(env.OTOVOICE_FS_DID_SYNC_MS || 60000)),
  };
}

// Wiring from telnyxPhone.js (no static import back, to avoid a cycle)
const hooks = { onEvent: null, onInbound: null, sessionByToken: null };
export function setFsHooks(h) {
  Object.assign(hooks, h);
}

const legs = new Map(); // fs uuid -> { token, role: "caller" | "transfer" }
const jobs = new Map(); // bgapi Job-UUID -> fs uuid
const hungUp = new Set();
let esl = null;
let moduleReady = false;
let syncTimer = null;
let lastDidXml = null;

export function fsStatus() {
  return { eslConnected: Boolean(esl?.connected), moduleReady, transport: phoneTransport() };
}

export function fsReady() {
  return Boolean(esl?.connected && moduleReady);
}

function api(cmd, timeoutMs) {
  if (!esl?.connected) return Promise.reject(new Error("freeswitch_unavailable"));
  return esl.api(cmd, timeoutMs);
}

export function isUuid(v) {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(String(v || ""));
}

/** FreeSWITCH hangup cause -> the lowercase names the shared settle logic understands. */
export function mapHangupCause(cause) {
  const c = String(cause || "").toUpperCase();
  if (c === "NO_USER_RESPONSE" || c === "RECOVERY_ON_TIMER_EXPIRE") return "timeout";
  return c.toLowerCase();
}

/** Start the OTO Voice ESL connection (separate from the dialer's). Safe to call repeatedly. */
export function startFsPhone({ env = process.env } = {}) {
  if (esl) return esl;
  const s = fsSettings(env);
  if (!s.eslPassword) return null;
  esl = new EslClient({ host: s.eslHost, port: s.eslPort, password: s.eslPassword, events: OV_EVENTS, log: console });
  esl.on("connected", () => {
    onConnected(env).catch((e) => console.warn("[OtoVoice FS] setup failed: " + e.message));
  });
  esl.on("disconnected", () => {
    moduleReady = false;
  });
  esl.on("event", (ev) => {
    Promise.resolve(handleEslEvent(ev)).catch((e) => console.warn("[OtoVoice FS] event error: " + e.message));
  });
  esl.start();
  if (!syncTimer) {
    syncTimer = setInterval(() => {
      if (esl?.connected) syncInboundDids({ env }).catch((e) => console.warn("[OtoVoice FS] DID sync failed: " + e.message));
    }, fsPhoneConfig(env).syncMs);
    syncTimer.unref?.();
  }
  return esl;
}

async function onConnected(env) {
  const cfg = fsPhoneConfig(env);
  const exists = String(await api("module_exists " + cfg.moduleName).catch(() => "")).trim();
  if (exists !== "true") {
    // The module lives on FreeSWITCH's persistent data volume; loading it is additive (no restart).
    const out = await api("load " + cfg.fsMediaDir + "/mod/" + cfg.moduleName + ".so", 15000).catch((e) => "-ERR " + e.message);
    console.log("[OtoVoice FS] load " + cfg.moduleName + ": " + String(out).split("\n")[0]);
  }
  moduleReady = String(await api("module_exists " + cfg.moduleName).catch(() => "")).trim() === "true";
  // MP3 playback (hold music, TTS, voicemail drops) needs mod_shout; it ships with this image but is not autoloaded.
  if (String(await api("module_exists mod_shout").catch(() => "")).trim() !== "true") {
    const out = await api("load mod_shout", 15000).catch((e) => "-ERR " + e.message);
    console.log("[OtoVoice FS] load mod_shout: " + String(out).split("\n")[0]);
  }
  await ensureHoldFile(env).catch(() => {});
  await syncInboundDids({ env }).catch((e) => console.warn("[OtoVoice FS] DID sync failed: " + e.message));
  console.log("[OtoVoice FS] ESL connected, module=" + moduleReady + ", transport=" + phoneTransport(env));
}

// Inbound routing: generated public-dialplan file with ONLY numbers that have an enabled OTO Voice inbound route
export function buildDidXml(numbers = []) {
  const digits = [...new Set(numbers.map((n) => String(n || "").replace(/\D/g, "")).map((d) => (d.length === 11 && d.startsWith("1") ? d.slice(1) : d)).filter((d) => /^[2-9]\d{2}[2-9]\d{6}$/.test(d)))].sort();
  const head = "<!-- Generated by the OTO Voice backend (fsPhone.js). Lists ONLY numbers routed to an OTO Voice AI agent\n     (inbound/both, enabled) while OTOVOICE_PHONE_TRANSPORT=freeswitch. Every other DID falls through to the\n     human dialer (01_otodial_did.xml) unchanged. Do not edit by hand. -->\n";
  if (!digits.length) return head + "<include>\n</include>\n";
  return head + "<include>\n  <extension name=\"otovoice_ai_did\">\n    <condition field=\"${sofia_profile_name}\" expression=\"^external$\"/>\n" +
    "    <condition field=\"destination_number\" expression=\"^\\+?1?(" + digits.join("|") + ")$\">\n" +
    "      <action application=\"set\" data=\"ov_did=+1$1\"/>\n" +
    "      <action application=\"transfer\" data=\"ov_in XML otovoice_ai_call\"/>\n" +
    "    </condition>\n  </extension>\n</include>\n";
}

export async function aiInboundNumbers({ Integration = OtoVoiceIntegration, Phone = PhoneNumber } = {}) {
  const rows = await Integration.find({ "numberRoutes.0": { $exists: true } }).select("userId numberRoutes").lean();
  const wanted = [];
  for (const r of rows) {
    for (const route of r.numberRoutes || []) {
      if (route && route.enabled !== false && route.agentId && ["inbound", "both"].includes(route.direction || "both") && route.phoneNumber) {
        wanted.push({ userId: String(r.userId), phoneNumber: String(route.phoneNumber) });
      }
    }
  }
  if (!wanted.length) return [];
  const owned = await Phone.find({ phoneNumber: { $in: wanted.map((w) => w.phoneNumber) }, status: "active", isActive: { $ne: false } }).select("phoneNumber userId").lean();
  const ok = new Set(owned.map((o) => o.phoneNumber + "|" + String(o.userId)));
  return wanted.filter((w) => ok.has(w.phoneNumber + "|" + w.userId)).map((w) => w.phoneNumber);
}

export async function syncInboundDids({ env = process.env, deps = {} } = {}) {
  const cfg = fsPhoneConfig(env);
  const nums = phoneTransport(env) === "freeswitch" ? await (deps.aiInboundNumbers || aiInboundNumbers)() : [];
  const xml = buildDidXml(nums);
  if (xml === lastDidXml) return { changed: false, count: nums.length };
  const current = await fs.readFile(cfg.didFile, "utf8").catch(() => null);
  if (current === null && !nums.length) {
    lastDidXml = xml;
    return { changed: false, count: 0 };
  }
  if (current !== xml) {
    await fs.writeFile(cfg.didFile + ".tmp", xml, { mode: 0o644 });
    await fs.rename(cfg.didFile + ".tmp", cfg.didFile);
    await (deps.api || api)("reloadxml", 20000);
    console.log("[OtoVoice FS] inbound AI DIDs updated count=" + nums.length);
  }
  lastDidXml = xml;
  return { changed: current !== xml, count: nums.length };
}

// Media files FreeSWITCH plays (hold music, rendered speech, voicemail drops)
async function ensureDir(d) {
  await fs.mkdir(d, { recursive: true, mode: 0o755 });
}

async function ensureHoldFile(env = process.env) {
  const cfg = fsPhoneConfig(env);
  await ensureDir(cfg.hostMediaDir);
  const dest = path.join(cfg.hostMediaDir, "hold.mp3");
  try {
    await fs.access(dest);
    return path.join(cfg.fsMediaDir, "hold.mp3");
  } catch {}
  const here = path.dirname(fileURLToPath(import.meta.url));
  for (const c of [path.resolve(here, "../../../../../frontend/public/otovoice-assets/hold.mp3"), path.resolve(here, "../../../../../frontend/dist/otovoice-assets/hold.mp3")]) {
    try {
      await fs.copyFile(c, dest);
      await fs.chmod(dest, 0o644);
      return path.join(cfg.fsMediaDir, "hold.mp3");
    } catch {}
  }
  return "";
}

function extFor(mime) {
  return /wav/i.test(String(mime || "")) ? "wav" : "mp3";
}

async function pruneDir(dir, maxAgeMs) {
  const names = await fs.readdir(dir).catch(() => []);
  const now = Date.now();
  for (const n of names) {
    const p = path.join(dir, n);
    const st = await fs.stat(p).catch(() => null);
    if (st && now - st.mtimeMs > maxAgeMs) await fs.unlink(p).catch(() => {});
  }
}

/** Render text in the agent's voice to a file FreeSWITCH can play. Returns the FS-side path or "". */
export async function renderSpeechFile(text, agent, { env = process.env, synth = synthesizeStream } = {}) {
  const cfg = fsPhoneConfig(env);
  const dir = path.join(cfg.hostMediaDir, "tts");
  await ensureDir(dir);
  pruneDir(dir, 60 * 60 * 1000).catch(() => {});
  const emotion = String(agent?.voiceEmotion || "auto");
  const out = await (synth || synthesizeStream)(String(text || "").slice(0, 900), String(agent?.voice || ""), { rawText: true, humanize: false, allowCartesia: true, emotion: emotion === "auto" ? undefined : emotion }).catch(() => null);
  if (!out || out.mock || !out.audioBase64) return "";
  const name = crypto.randomBytes(12).toString("hex") + "." + extFor(out.mimeType);
  await fs.writeFile(path.join(dir, name), Buffer.from(out.audioBase64, "base64"), { mode: 0o644 });
  return path.join(cfg.fsMediaDir, "tts", name);
}

/** Voicemail URL (our own token URL, or an https upload) -> local file for FreeSWITCH. */
export async function voicemailFile(url, { env = process.env, Model = OtoVoiceVoicemailAudio, fetchImpl = fetch } = {}) {
  const cfg = fsPhoneConfig(env);
  const dir = path.join(cfg.hostMediaDir, "vm");
  await ensureDir(dir);
  const ours = publicBase(env) + VOICEMAIL_PUBLIC_PREFIX;
  let data = null;
  let mime = "";
  let key = "";
  if (String(url).startsWith(ours)) {
    key = String(url).slice(ours.length);
    if (!/^[a-f0-9]{64}$/.test(key)) return "";
    for (const ext of ["mp3", "wav"]) {
      try {
        await fs.access(path.join(dir, key + "." + ext));
        return path.join(cfg.fsMediaDir, "vm", key + "." + ext);
      } catch {}
    }
    const doc = await Model.findOne({ token: key }).select("mimeType data").lean();
    if (!doc?.data) return "";
    data = Buffer.isBuffer(doc.data) ? doc.data : Buffer.from(doc.data.buffer ?? doc.data);
    mime = doc.mimeType;
  } else if (/^https:\/\//.test(String(url))) {
    key = crypto.createHash("sha256").update(String(url)).digest("hex");
    const res = await (fetchImpl || fetch)(String(url), { signal: AbortSignal.timeout(8000) }).catch(() => null);
    if (!res?.ok) return "";
    const buf = Buffer.from(await res.arrayBuffer());
    if (!buf.length || buf.length > 3 * 1024 * 1024) return "";
    data = buf;
    mime = res.headers.get("content-type") || "";
  } else {
    return "";
  }
  const name = key + "." + extFor(mime);
  await fs.writeFile(path.join(dir, name), data, { mode: 0o644 });
  return path.join(cfg.fsMediaDir, "vm", name);
}

// Carrier operations for one call (the FreeSWITCH side of telnyxPhone.js's ops interface)
const OK = { ok: true };
const FAIL = { ok: false };

function streamUrl(token, env = process.env) {
  return "ws://127.0.0.1:" + fsPhoneConfig(env).port + FS_STREAM_PREFIX + token;
}

async function apiOk(cmd, timeoutMs) {
  const out = await api(cmd, timeoutMs).catch((e) => "-ERR " + e.message);
  return { ok: /^\+OK/.test(String(out).trim()), out: String(out) };
}

function e164Safe(n) {
  return /^\+[1-9]\d{7,14}$/.test(String(n || ""));
}

/** Originate an AI call (or a transfer leg) over the Telnyx SIP trunk. */
async function originate({ uuid, to, from, timeoutSecs, vars = {}, target, env = process.env }) {
  if (!esl?.connected) return { ok: false, error: "freeswitch_unavailable" };
  if (!isUuid(uuid) || !e164Safe(to) || !e164Safe(from)) return { ok: false, error: "invalid_dial_params" };
  const cfg = fsPhoneConfig(env);
  const v = {
    origination_uuid: uuid,
    origination_caller_id_number: from,
    origination_caller_id_name: from,
    ignore_early_media: "true",
    originate_timeout: String(Math.min(60, Math.max(10, Number(timeoutSecs) || 40))),
    absolute_codec_string: "PCMU",
    ...vars,
  };
  for (const [k, val] of Object.entries(v)) {
    if (!/^[a-z_]{1,40}$/.test(k) || !/^[A-Za-z0-9+_.:/-]{0,200}$/.test(String(val))) return { ok: false, error: "invalid_dial_params" };
  }
  const varStr = Object.entries(v).map(([k, val]) => k + "=" + val).join(",");
  legs.set(uuid, { token: vars.ov_token || "", role: vars.ov_role || "caller" });
  const cmd = "bgapi originate {" + varStr + "}sofia/gateway/" + cfg.gateway + "/" + to + " " + target;
  const r = await esl.command(cmd, 10000).catch((e) => ({ headers: { "Reply-Text": "-ERR " + e.message } }));
  const reply = String(r?.headers?.["Reply-Text"] || "");
  if (!/^\+OK/.test(reply)) {
    legs.delete(uuid);
    return { ok: false, error: reply.replace(/^-ERR\s*/, "").slice(0, 120) || "originate_failed" };
  }
  const job = String(r.headers["Job-UUID"] || "");
  if (job) jobs.set(job, uuid);
  return { ok: true, uuid };
}

/** Outbound AI call: dial; on answer the ov_fs extension starts mod_ov_stream on this call's token. */
export async function fsDial(s, { to, from, maxSeconds }, { env = process.env } = {}) {
  const uuid = crypto.randomUUID();
  const out = await originate({
    uuid, to, from, timeoutSecs: 40, env,
    vars: { ov_role: "caller", ov_call_id: s.callId, ov_token: s.token, ov_stream_url: streamUrl(s.token, env), ov_max_secs: String(Math.max(60, Math.min(3600, Number(maxSeconds) || 900))) },
    target: "ov_fs XML otovoice_ai_call",
  });
  return out.ok ? { ok: true, uuid } : out;
}

export async function fsReject(uuid, cause = "CALL_REJECTED") {
  if (!isUuid(uuid)) return FAIL;
  const c = /^[A-Z_]{3,40}$/.test(cause) ? cause : "CALL_REJECTED";
  legs.delete(uuid);
  return apiOk("uuid_kill " + uuid + " " + c);
}

/** Inbound: the parked ov_in channel -> ov_fs (answer + stream on this session's token). */
export async function fsAnswerToStream(s, { maxSeconds = 900, env = process.env } = {}) {
  const uuid = s.callControlId;
  if (!isUuid(uuid)) return FAIL;
  legs.set(uuid, { token: s.token, role: "caller" });
  const set = await apiOk("uuid_setvar_multi " + uuid + " ov_role=caller;ov_call_id=" + s.callId + ";ov_token=" + s.token + ";ov_stream_url=" + streamUrl(s.token, env) + ";ov_max_secs=" + Math.max(60, Math.min(3600, Number(maxSeconds) || 900)));
  if (!set.ok) return set;
  return apiOk("uuid_transfer " + uuid + " ov_fs XML otovoice_ai_call");
}

function closeEngine(s) {
  s.engineMuted = true;
  try { s.fsUpstream?.close(); } catch {}
  s.fsUpstream = null;
}

function sendToFs(s, obj) {
  try {
    if (s.fsSocket?.readyState === WebSocket.OPEN) s.fsSocket.send(JSON.stringify(obj));
  } catch {}
}

export function fsOps(s, deps = {}) {
  const env = deps.env || process.env;
  const uuid = () => (isUuid(s.callControlId) ? s.callControlId : "");
  const play = async (id, file) => {
    if (!isUuid(id) || !file || !/^[A-Za-z0-9_./!:-]+$/.test(file)) return FAIL;
    return apiOk("uuid_broadcast " + id + " playback::" + file + " aleg");
  };
  return {
    hangup: async () => (uuid() ? apiOk("uuid_kill " + uuid() + " NORMAL_CLEARING") : FAIL),
    /** Stop the agent completely (engine session ends; the call stays up). */
    stopStream: async () => {
      sendToFs(s, { type: "ovClear" });
      s.engineMuted = true;
      return uuid() ? apiOk("uuid_ov_stream " + uuid() + " stop") : FAIL;
    },
    /** Machine answered: silence and end the agent but keep listening to the greeting for its end. */
    muteForVoicemail: async () => {
      sendToFs(s, { type: "ovClear" });
      closeEngine(s);
      return OK;
    },
    playUrl: async (url, loop = false) => {
      if (loop || /hold\.mp3$/.test(String(url || ""))) {
        const hold = await ensureHoldFile(env).catch(() => "");
        if (!hold) return FAIL;
        // ~30 loops of the hold track; stopped with uuid_break when the human answers or the transfer gives up.
        return play(uuid(), "file_string://" + Array(30).fill(hold).join("!"));
      }
      const file = await voicemailFile(url, { env, fetchImpl: deps.fetchImpl }).catch(() => "");
      return file ? play(uuid(), file) : FAIL;
    },
    stopPlayback: async () => (uuid() ? apiOk("uuid_break " + uuid()) : FAIL),
    speak: async (text) => {
      const file = await renderSpeechFile(text, s.agent, { env, synth: deps.synth }).catch(() => "");
      return file ? play(uuid(), file) : FAIL;
    },
    sendDtmf: async (digits) => {
      if (!uuid() || !/^[0-9*#wW]{1,32}$/.test(String(digits))) return FAIL;
      return apiOk("uuid_send_dtmf " + uuid() + " " + digits + "@250");
    },
    startStream: async (token) => {
      if (!uuid() || !/^[a-f0-9]{64}$/.test(String(token))) return FAIL;
      legs.set(uuid(), { token, role: "caller" });
      s.engineMuted = false;
      return apiOk("uuid_ov_stream " + uuid() + " start " + streamUrl(token, env) + " mono 8000");
    },
    dialLeg: async ({ to, from, timeoutSecs }) => {
      const legId = crypto.randomUUID();
      const out = await originate({ uuid: legId, to, from, timeoutSecs, env, vars: { ov_role: "transfer", ov_call_id: s.callId, hangup_after_bridge: "true" }, target: "&park()" });
      return out.ok ? { ok: true, legId } : { ok: false, error: out.error };
    },
    hangupLeg: async (legId) => (isUuid(legId) ? apiOk("uuid_kill " + legId + " NORMAL_CLEARING") : FAIL),
    speakOnLeg: async (legId, text) => {
      const file = await renderSpeechFile(text, s.agent, { env, synth: deps.synth }).catch(() => "");
      return file ? play(legId, file) : FAIL;
    },
    bridge: async (legId) => {
      if (!uuid() || !isUuid(legId)) return FAIL;
      await apiOk("uuid_ov_stream " + uuid() + " stop").catch(() => {});
      await apiOk("uuid_setvar " + uuid() + " hangup_after_bridge true");
      return apiOk("uuid_bridge " + uuid() + " " + legId);
    },
  };
}

// ESL events -> the shared event shapes (call.answered, call.hangup, call.playback.ended, ...)
function hv(ev, name) {
  return ev["variable_" + name] ?? ev[name];
}

export function translateEslEvent(ev) {
  const name = ev["Event-Name"];
  const uuid = String(ev["Unique-ID"] || "");
  const at = Number(ev["Event-Date-Timestamp"]) ? new Date(Number(ev["Event-Date-Timestamp"]) / 1000).toISOString() : new Date().toISOString();
  const base = (type, payload = {}) => ({ event_type: type, occurred_at: at, payload: { call_control_id: uuid, ...payload } });
  if (name === "CHANNEL_ANSWER") return base("call.answered");
  if (name === "CHANNEL_HANGUP_COMPLETE") return base("call.hangup", { hangup_cause: mapHangupCause(ev["Hangup-Cause"] || hv(ev, "hangup_cause")) });
  if (name === "PLAYBACK_STOP") {
    const file = String(ev["Playback-File-Path"] || hv(ev, "playback_file_path") || "");
    if (/hold\.mp3/.test(file)) return null;
    if (/\/otovoice\/tts\//.test(file)) return base("call.speak.ended");
    if (/\/otovoice\/vm\//.test(file)) return base("call.playback.ended");
    return null;
  }
  return null;
}

async function handleEslEvent(ev) {
  const name = ev["Event-Name"];
  if (name === "CUSTOM" && ev["Event-Subclass"] === "otovoice::inbound") {
    const uuid = String(ev["Unique-ID"] || "");
    // Only the process running the FreeSWITCH transport answers AI inbound calls (the DID file is empty otherwise).
    if (!isUuid(uuid) || !hooks.onInbound || phoneTransport() !== "freeswitch") return;
    const to = String(hv(ev, "ov_did") || "");
    const from = String(ev["Caller-Caller-ID-Number"] || hv(ev, "caller_id_number") || "");
    await hooks.onInbound({ carrier: "freeswitch", call_control_id: uuid, to, from, direction: "incoming" });
    return;
  }
  if (name === "BACKGROUND_JOB") {
    const job = String(ev["Job-UUID"] || "");
    const uuid = jobs.get(job);
    if (!uuid) return;
    jobs.delete(job);
    const body = String(ev._body || "").trim();
    if (/^-ERR/.test(body) && !hungUp.has(uuid)) {
      // Originate failed without a hangup event (gateway down, invalid number...): report it as a hangup.
      setTimeout(() => {
        if (hungUp.has(uuid) || !legs.has(uuid)) return;
        emitHangup(uuid, mapHangupCause(body.replace(/^-ERR\s*/, "").split(/\s/)[0] || "originate_failed"));
      }, 1500).unref?.();
    }
    return;
  }
  const uuid = String(ev["Unique-ID"] || "");
  const leg = legs.get(uuid);
  if (!leg) return;
  if (name === "DTMF") {
    const digit = String(ev["DTMF-Digit"] || "");
    const s = leg.token && hooks.sessionByToken ? hooks.sessionByToken(leg.token) : null;
    if (s && /^[0-9*#]$/.test(digit) && s.fsUpstream?.readyState === WebSocket.OPEN && !s.engineMuted) {
      s.fsUpstream.send(JSON.stringify({ event: "dtmf", digit }));
    }
    return;
  }
  if (name === "CHANNEL_HANGUP_COMPLETE") {
    if (hungUp.has(uuid)) return;
    hungUp.add(uuid);
    setTimeout(() => hungUp.delete(uuid), 10 * 60 * 1000).unref?.();
    legs.delete(uuid);
  }
  const out = translateEslEvent(ev);
  if (out && hooks.onEvent) await hooks.onEvent(out);
}

function emitHangup(uuid, cause) {
  hungUp.add(uuid);
  legs.delete(uuid);
  hooks.onEvent?.({ event_type: "call.hangup", occurred_at: new Date().toISOString(), payload: { call_control_id: uuid, hangup_cause: cause } });
}

// Answering-machine detection on the caller's audio (PCM16 8 kHz, 20 ms frames)
export function createAmd({ onResult, onGreetingEnd, machineSpeechMs = 2400, humanSilenceMs = 700, noSpeechHumanMs = 4000, maxMs = 6000, greetingEndSilenceMs = 1500 } = {}) {
  let t = 0;
  let started = false;
  let speechMs = 0;
  let silenceMs = 0;
  let noise = 150;
  let decided = "";
  let greetingDone = false;
  let rest = Buffer.alloc(0);
  const FRAME = 320;
  const decide = (r) => {
    decided = r;
    silenceMs = 0;
    onResult?.(r);
  };
  const frame = (buf) => {
    let sum = 0;
    const n = buf.length >> 1;
    for (let i = 0; i < n; i += 1) {
      const v = buf.readInt16LE(i * 2);
      sum += v * v;
    }
    const rms = Math.sqrt(sum / Math.max(1, n));
    const speech = rms > Math.max(450, noise * 3);
    if (!speech) noise = noise * 0.95 + rms * 0.05;
    t += 20;
    if (!decided) {
      if (speech) {
        started = true;
        speechMs += 20;
        silenceMs = 0;
      } else if (started) {
        silenceMs += 20;
      }
      if (started && speechMs >= machineSpeechMs) return decide("machine");
      if (started && silenceMs >= humanSilenceMs) return decide("human");
      if (!started && t >= noSpeechHumanMs) return decide("human");
      if (t >= maxMs) return decide(speechMs >= 1500 ? "machine" : "human");
      return;
    }
    if (decided === "machine" && !greetingDone) {
      if (speech) silenceMs = 0;
      else silenceMs += 20;
      if (silenceMs >= greetingEndSilenceMs) {
        greetingDone = true;
        onGreetingEnd?.("ended");
      }
    }
  };
  return {
    feed(chunk) {
      rest = rest.length ? Buffer.concat([rest, chunk]) : chunk;
      while (rest.length >= FRAME) {
        frame(rest.subarray(0, FRAME));
        rest = rest.subarray(FRAME);
      }
    },
    get result() {
      return decided;
    },
  };
}

// WebSocket bridge: FreeSWITCH (loopback only) <-> engine /ws/fsphone/<token>
function isLoopback(req) {
  const a = String(req?.socket?.remoteAddress || "");
  return (a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1") && !req.headers["x-forwarded-for"] && !req.headers["x-real-ip"];
}

export function attachFsStreamProxy(httpServer, { engineWsBase, engineBase } = {}) {
  const wss = new WebSocketServer({ noServer: true, maxPayload: 1 << 20 });
  httpServer.on("upgrade", (req, socket, head) => {
    let p = "";
    try {
      p = new URL(req.url, "http://localhost").pathname;
    } catch {
      return;
    }
    if (!p.startsWith(FS_STREAM_PREFIX)) return;
    const token = p.slice(FS_STREAM_PREFIX.length);
    const s = isLoopback(req) && /^[a-f0-9]{64}$/.test(token) && hooks.sessionByToken ? hooks.sessionByToken(token) : null;
    if (!s || s.carrier !== "freeswitch" || s.fsStreamToken === token) {
      socket.write("HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n");
      socket.destroy();
      return;
    }
    s.fsStreamToken = token;
    wss.handleUpgrade(req, socket, head, (client) => {
      const wsBase = engineWsBase || String(engineBase || process.env.OTOVOICE_ENGINE_URL || "http://127.0.0.1:8765").replace(/^http/, "ws");
      const upstream = new WebSocket(wsBase + "/ws/fsphone/" + token, { maxPayload: 1 << 20 });
      s.fsSocket = client;
      s.fsUpstream = upstream;
      s.engineMuted = false;
      const pending = [];
      if (s.amdEnabled && !s.inbound && !s.amd) {
        s.amd = createAmd({
          onResult: (r) => hooks.onEvent?.({ event_type: "call.machine.detection.ended", occurred_at: new Date().toISOString(), payload: { call_control_id: s.callControlId, result: r } }),
          onGreetingEnd: (r) => hooks.onEvent?.({ event_type: "call.machine.greeting.ended", occurred_at: new Date().toISOString(), payload: { call_control_id: s.callControlId, result: r } }),
        });
      }
      upstream.on("open", () => {
        for (const m of pending.splice(0)) upstream.send(m, { binary: true });
      });
      client.on("message", (data, isBinary) => {
        if (isBinary && s.amd) {
          try { s.amd.feed(Buffer.from(data)); } catch {}
        }
        if (s.engineMuted || !isBinary) return;
        if (upstream.readyState === WebSocket.OPEN) upstream.send(data, { binary: true });
        else if (upstream.readyState === WebSocket.CONNECTING && pending.length < 200) pending.push(data);
      });
      upstream.on("message", (data, isBinary) => {
        if (s.engineMuted || isBinary) return;
        if (client.readyState === WebSocket.OPEN) client.send(String(data));
      });
      const closeUp = () => {
        try { upstream.close(); } catch {}
      };
      client.on("close", closeUp);
      client.on("error", closeUp);
      const onUpClose = () => {
        if (s.fsUpstream === upstream) s.fsUpstream = null;
        // Keep the FreeSWITCH socket open while voicemail detection still listens to the greeting.
        if (!(s.engineMuted && s.amd && s.voicemail?.detected && !s.voicemail?.left)) {
          try { client.close(); } catch {}
        }
      };
      upstream.on("close", onUpClose);
      upstream.on("error", onUpClose);
      console.log("[OtoVoice FS] media stream open callId=" + s.callId);
    });
  });
  return wss;
}

export const __test = { legs, jobs, hungUp, setEsl: (e) => { esl = e; }, setModuleReady: (v) => { moduleReady = v; }, handleEslEvent, resetDidCache: () => { lastDidXml = null; } };

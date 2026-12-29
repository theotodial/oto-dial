import test from "node:test";
import assert from "node:assert/strict";
import { amdDialParams, voicemailAction, isMachineResult, saveUploadedVoicemail, prepareVoicemailAudio, serveVoicemailAudio } from "../src/services/otovoice/phone/voicemailDrop.js";
import { onMachineDetection, leaveVoicemail, handlePhoneEvent, __test } from "../src/services/otovoice/phone/telnyxPhone.js";
import { buildCallWebhookPayload } from "../src/services/otovoice/webhooks/dispatcher.js";

const q = (v) => ({ lean: async () => v, select() { return this; } });

function carrier() {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: init.body ? JSON.parse(init.body) : null }); return { ok: true, status: 200, json: async () => ({ data: {} }) }; };
  return { sent, fetchImpl };
}
function callModel() {
  const updates = [];
  return { updates, OtoVoiceCall: { findByIdAndUpdate: async (_id, u) => { updates.push(u); return null; } } };
}
const session = (agent) => ({ token: "t".repeat(64), callId: "c1", userId: "u1", callControlId: "v3:cc", agent, hungUp: false });

test("AMD dial params: off without detection, beep detection only when a message will be left", () => {
  assert.deepEqual(amdDialParams({ amdEnabled: false }), {});
  assert.deepEqual(amdDialParams({ amdEnabled: true, voicemailAction: "hangup" }), { answering_machine_detection: "detect" });
  assert.deepEqual(amdDialParams({ amdEnabled: true, voicemailAction: "leave_tts", voicemailMessage: "Hi" }), { answering_machine_detection: "detect_beep" });
  assert.deepEqual(amdDialParams({ amdEnabled: true, voicemailAction: "leave_tts", voicemailMessage: " " }), { answering_machine_detection: "detect" });
  assert.deepEqual(amdDialParams({ amdEnabled: true }, { OTOVOICE_AMD_MODE: "premium" }), { answering_machine_detection: "premium" });
  assert.equal(voicemailAction({ voicemailAction: "leave_audio", voicemailAudioUrl: "http://insecure/x.mp3" }), "hangup");
  assert.equal(voicemailAction({ voicemailAction: "leave_audio", voicemailAudioUrl: "https://cdn.example.com/x.mp3" }), "leave_audio");
  assert.equal(isMachineResult("machine"), true);
  assert.equal(isMachineResult("human_residence"), false);
});

test("machine + hangup action: agent muted, outcome voicemail, call hung up", async () => {
  const c = carrier(); const m = callModel();
  const s = session({ voicemailAction: "hangup" });
  await onMachineDetection(s, "machine", { config: { apiKey: "k" }, fetchImpl: c.fetchImpl, ...m });
  assert.match(c.sent[0].url, /actions\/streaming_stop$/);
  assert.match(c.sent[1].url, /actions\/hangup$/);
  assert.equal(s.forcedOutcome, "voicemail");
  assert.equal(s.endReasonOverride, "voicemail_hangup");
  assert.ok(m.updates.some((u) => u.outcome === "voicemail" && u.voicemail?.detected));
});

test("human pickup leaves the call alone", async () => {
  const c = carrier(); const m = callModel();
  const s = session({ voicemailAction: "leave_tts", voicemailMessage: "Hi" });
  await onMachineDetection(s, "human", { config: { apiKey: "k" }, fetchImpl: c.fetchImpl, ...m });
  assert.equal(c.sent.length, 0);
  assert.equal(s.voicemail, undefined);
});

test("machine + message: waits for the beep, plays agent-voice audio, hangs up when playback ends", async () => {
  const c = carrier(); const m = callModel();
  const s = session({ voicemailAction: "leave_tts", voicemailMessage: "Please call us back." });
  const deps = { config: { apiKey: "k" }, fetchImpl: c.fetchImpl, ...m, prepareVoicemail: async () => "https://otodial.com/api/otovoice-public/voicemail/" + "a".repeat(64), voicemailTimeoutMs: 60000 };
  await onMachineDetection(s, "machine", deps);
  assert.equal(c.sent.length, 1); // stream stopped, no hangup yet
  await leaveVoicemail(s, "beep_detected", deps);
  const play = c.sent.find((x) => /playback_start$/.test(x.url));
  assert.ok(play);
  assert.match(play.body.audio_url, /\/api\/otovoice-public\/voicemail\/a{64}$/);
  assert.equal(s.voicemail.via, "agent_voice");
  // second beep event is ignored
  await leaveVoicemail(s, "beep_detected", deps);
  assert.equal(c.sent.filter((x) => /playback_start$/.test(x.url)).length, 1);
  clearTimeout(s.voicemail.timer);
});

test("audio render failure falls back to carrier TTS", async () => {
  const c = carrier(); const m = callModel();
  const s = session({ voicemailAction: "leave_tts", voicemailMessage: "Call us." });
  const deps = { config: { apiKey: "k" }, fetchImpl: c.fetchImpl, ...m, prepareVoicemail: async () => "", voicemailTimeoutMs: 60000 };
  await onMachineDetection(s, "machine", deps);
  await leaveVoicemail(s, "beep_detected", deps);
  const speak = c.sent.find((x) => /actions\/speak$/.test(x.url));
  assert.equal(speak.body.payload, "Call us.");
  assert.equal(s.voicemail.via, "carrier_tts");
});

test("playback.ended event marks voicemail left and hangs up", async () => {
  __test.sessions.clear(); __test.byCallControl.clear();
  const c = carrier(); const m = callModel();
  const s = { ...session({ voicemailAction: "leave_tts", voicemailMessage: "x" }), voicemail: { detected: true, action: "leave_tts", leaving: true, left: false, via: "agent_voice" } };
  __test.sessions.set(s.token, s); __test.byCallControl.set("v3:cc", s.token);
  const res = { status() { return this; }, json() { return this; } };
  await handlePhoneEvent({ body: { data: { event_type: "call.playback.ended", payload: { call_control_id: "v3:cc" } } }, headers: {} }, res, { verify: () => ({ ok: true }), config: { apiKey: "k" }, fetchImpl: c.fetchImpl, ...m });
  assert.equal(s.voicemail.left, true);
  assert.equal(s.endReasonOverride, "voicemail_left");
  assert.match(c.sent.at(-1).url, /actions\/hangup$/);
  __test.sessions.clear(); __test.byCallControl.clear();
});

test("uploaded voicemail must be a real MP3/WAV under 3 MB and is served by token", async () => {
  const docs = [];
  const Model = { create: async (d) => { docs.push(d); return d; }, findOne: (f) => q(docs.find((d) => d.token === f.token) || null) };
  assert.equal((await saveUploadedVoicemail({ userId: "u", agentId: "a", audioBase64: Buffer.from("hello world!!").toString("base64"), Model })).error, "unsupported_audio");
  const big = Buffer.alloc(3 * 1024 * 1024 + 10); big.write("ID3");
  assert.equal((await saveUploadedVoicemail({ userId: "u", audioBase64: big.toString("base64"), Model })).error, "audio_too_large");
  const mp3 = Buffer.concat([Buffer.from("ID3"), Buffer.alloc(64)]);
  const ok = await saveUploadedVoicemail({ userId: "u", agentId: "a", audioBase64: "data:audio/mpeg;base64," + mp3.toString("base64"), Model, env: { OTOVOICE_PUBLIC_BASE_URL: "https://otodial.com" } });
  assert.match(ok.url, /^https:\/\/otodial\.com\/api\/otovoice-public\/voicemail\/[a-f0-9]{64}$/);
  const out = { code: 200, headers: {}, body: null, status(c) { this.code = c; return this; }, set(k, v) { this.headers[k] = v; }, end(b) { this.body = b; return this; } };
  await serveVoicemailAudio({ params: { token: ok.token } }, out, { Model });
  assert.equal(out.headers["Content-Type"], "audio/mpeg");
  assert.equal(out.body.length, mp3.length);
  const miss = { ...out, code: 200 };
  await serveVoicemailAudio({ params: { token: "../etc" } }, miss, { Model });
  assert.equal(miss.code, 404);
});

test("agent-voice voicemail is rendered once and cached", async () => {
  const docs = [];
  let renders = 0;
  const Model = { create: async (d) => { docs.push(d); return d; }, findOne: (f) => q(docs.find((d) => d.cacheKey === f.cacheKey) || null) };
  const synth = async () => { renders += 1; return { audioBase64: Buffer.concat([Buffer.from("ID3"), Buffer.alloc(32)]).toString("base64"), mimeType: "audio/mpeg" }; };
  const agent = { _id: "a", voicemailAction: "leave_tts", voicemailMessage: "Hello there", voice: "aura-2-thalia-en" };
  const u1 = await prepareVoicemailAudio({ agent, userId: "u", Model, synth });
  const u2 = await prepareVoicemailAudio({ agent, userId: "u", Model, synth });
  assert.equal(u1, u2);
  assert.equal(renders, 1);
  assert.equal(await prepareVoicemailAudio({ agent, userId: "u", Model, synth: async () => ({ mock: true }) }).then(() => "x"), "x");
});

test("webhook payload carries voicemail and transfer facts", () => {
  const p = buildCallWebhookPayload({ call: { _id: "c", outcome: "voicemail", voicemail: { detected: true, left: true, via: "agent_voice", action: "leave_tts" }, transfer: { mode: "warm", to: "+14155550123", status: "bridged" } } });
  assert.deepEqual(p.voicemail, { detected: true, left: true, via: "agent_voice", action: "leave_tts" });
  assert.equal(p.transfer.status, "bridged");
});

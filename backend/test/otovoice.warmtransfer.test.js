import test from "node:test";
import assert from "node:assert/strict";
import { handlePhoneAction, handlePhoneEvent, handlePhoneReport, whisperText, holdAudioUrl, resolveTransferTarget, __test } from "../src/services/otovoice/phone/telnyxPhone.js";

const CFG = { enabled: true, apiKey: "k", connectionId: "c1", publicBase: "https://otodial.com", maxSeconds: 600 };
function rig({ agent = {}, dialOk = true } = {}) {
  __test.sessions.clear(); __test.byCallControl.clear(); __test.transferLegs.clear();
  const sent = [];
  const updates = [];
  const fetchImpl = async (url, init) => {
    const body = init.body ? JSON.parse(init.body) : null;
    sent.push({ url, body });
    if (url.endsWith("/v2/calls")) return { ok: dialOk, status: dialOk ? 200 : 422, json: async () => (dialOk ? { data: { call_control_id: "v3:human" } } : { errors: [{ detail: "bad" }] }) };
    return { ok: true, status: 200, json: async () => ({ data: {} }) };
  };
  const s = {
    token: "t".repeat(64), reportToken: "r".repeat(64), callId: "c1", userId: "u1", callControlId: "v3:caller", ourNumber: "+18334932923",
    callerNumber: "+14155550000", inbound: true, hungUp: false, reported: false,
    agent: { name: "Tessa", transferNumber: "+14155550123", transferMode: "warm", ...agent },
    sessionCfg: { systemPrompt: "base", greeting: "hi", phoneTools: { endCall: true, transfer: true } },
  };
  __test.sessions.set(s.token, s); __test.byCallControl.set(s.callControlId, s.token);
  const deps = {
    noDelay: true, config: CFG, fetchImpl, transferTimeoutMs: 60000,
    OtoVoiceCall: { findByIdAndUpdate: async (_id, u) => { updates.push(u); return null; } },
    verify: () => ({ ok: true }),
    forwardPrepare: async (body) => { rig.lastPrepare = body; return { status: 200, data: { ok: true } }; },
  };
  return { s, sent, updates, deps };
}
const res = () => ({ code: 200, body: null, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } });
const action = (deps, extra = {}) => handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "transfer_call", reason: "billing question", summary: "Maria, existing patient, wants to move her cleaning to Friday.", ...extra } }, res(), deps);
const event = (deps, type, ccid, payload = {}) => handlePhoneEvent({ body: { data: { event_type: type, payload: { call_control_id: ccid, ...payload } } }, headers: {} }, res(), deps);

test("warm transfer: hold caller, dial human with AMD, whisper summary, then bridge", async () => {
  const { s, sent, updates, deps } = rig();
  await action(deps);
  assert.match(sent[0].url, /v3%3Acaller\/actions\/streaming_stop$/);
  assert.match(sent[1].url, /v3%3Acaller\/actions\/playback_start$/);
  assert.equal(sent[1].body.loop, "infinity");
  assert.equal(sent[1].body.audio_url, "https://otodial.com/otovoice-assets/hold.mp3");
  const dial = sent.find((x) => x.url.endsWith("/v2/calls"));
  assert.equal(dial.body.to, "+14155550123");
  assert.equal(dial.body.from, "+18334932923");
  assert.equal(dial.body.answering_machine_detection, "detect");
  assert.equal(s.transfer.status, "dialing");
  await event(deps, "call.answered", "v3:human");
  const speak = sent.find((x) => /v3%3Ahuman\/actions\/speak$/.test(x.url));
  assert.match(speak.body.payload, /Tessa/);
  assert.match(speak.body.payload, /Maria, existing patient/);
  assert.equal(s.transfer.status, "briefing");
  await event(deps, "call.speak.ended", "v3:human");
  assert.ok(sent.some((x) => /v3%3Acaller\/actions\/playback_stop$/.test(x.url)));
  const bridge = sent.find((x) => /v3%3Acaller\/actions\/bridge$/.test(x.url));
  assert.equal(bridge.body.call_control_id, "v3:human");
  assert.equal(s.transfer.status, "bridged");
  assert.equal(s.forcedOutcome, "transferred");
  assert.ok(updates.some((u) => u.outcome === "transferred" && u.transfer?.status === "bridged"));
  // a second transfer request is refused while one exists
  const again = res();
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "transfer_call" } }, again, deps);
  assert.equal(again.body.ok, false);
});

test("human doesn't answer: agent resumes on a fresh engine session to take a message", async () => {
  const { s, sent, deps } = rig();
  await action(deps);
  const oldToken = s.token;
  await event(deps, "call.hangup", "v3:human", { hangup_cause: "timeout" });
  assert.equal(s.transfer.status, "no_answer");
  assert.equal(s.transfer.fallback, "agent_took_message");
  assert.notEqual(s.token, oldToken);
  assert.equal(rig.lastPrepare.config.phoneTools.transfer, false);
  assert.match(rig.lastPrepare.config.systemPrompt, /nobody answered/);
  const start = sent.find((x) => /v3%3Acaller\/actions\/streaming_start$/.test(x.url));
  assert.match(start.body.stream_url, new RegExp("/api/otovoice-phone/stream/" + s.token + "$"));
  assert.equal(__test.byCallControl.get("v3:caller"), s.token);
  // late report from the first engine session is still accepted and kept
  const r = res();
  await handlePhoneReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), transcript: [{ role: "user", text: "can I talk to someone" }] } }, r);
  assert.equal(r.body.ok, true);
  assert.equal(s.priorReports[0].transcript[0].text, "can I talk to someone");
});

test("human's voicemail picks up: hang up that leg and fall back; end_call fallback apologises", async () => {
  const { s, sent, deps } = rig({ agent: { transferFallback: "end_call" } });
  await action(deps);
  await event(deps, "call.answered", "v3:human");
  await event(deps, "call.machine.detection.ended", "v3:human", { result: "machine" });
  assert.ok(sent.some((x) => /v3%3Ahuman\/actions\/hangup$/.test(x.url)));
  assert.equal(s.transfer.fallback, "ended_politely");
  assert.equal(s.hangupAfterSpeak, true);
  assert.ok(sent.some((x) => /v3%3Acaller\/actions\/speak$/.test(x.url) && /nobody is available/.test(x.body.payload)));
  assert.ok(!sent.some((x) => /bridge$/.test(x.url)));
});

test("dial failure falls back immediately; caller hanging up drops the ringing human leg", async () => {
  const a = rig({ dialOk: false });
  await action(a.deps);
  assert.equal(a.s.transfer.status, "failed");
  const b = rig();
  await action(b.deps);
  await event(b.deps, "call.hangup", "v3:caller", { hangup_cause: "normal_clearing" });
  assert.ok(b.sent.some((x) => /v3%3Ahuman\/actions\/hangup$/.test(x.url)));
  assert.equal(b.s.transfer.status, "caller_hung_up");
  __test.sessions.clear(); __test.byCallControl.clear(); __test.transferLegs.clear();
});

test("cold transfer still uses the carrier transfer and records it", async () => {
  const { s, sent, updates, deps } = rig({ agent: { transferMode: "cold" } });
  await action(deps);
  assert.match(sent[0].url, /actions\/transfer$/);
  assert.equal(s.transfer.mode, "cold");
  assert.ok(updates.some((u) => u.transfer?.status === "transferred"));
  __test.sessions.clear(); __test.byCallControl.clear();
});

test("whisper text and hold music URL", () => {
  assert.match(whisperText({ agent: { name: "Tessa", transferWhisper: "Website line." }, transfer: { summary: "Wants a quote." } }), /^Website line\. Wants a quote\. Connecting you now\.$/);
  assert.equal(holdAudioUrl({ OTOVOICE_HOLD_AUDIO_URL: "https://cdn.x/hold.mp3" }), "https://cdn.x/hold.mp3");
});

test("AI IVR routing: the agent's destination picks the department number; keypad presses go to the carrier", async () => {
  const agent = { transferNumber: "+14155550123", transferDestinations: [{ name: "Billing", number: "+14155550144" }, { name: "Dispatch", number: "+14155550155" }, { name: "Bad", number: "+92300" }] };
  assert.deepEqual(resolveTransferTarget(agent, "billing"), { number: "+14155550144", name: "Billing" });
  assert.deepEqual(resolveTransferTarget(agent, "dispatch team"), { number: "+14155550155", name: "Dispatch" });
  assert.deepEqual(resolveTransferTarget(agent, ""), { number: "+14155550123", name: "" });
  assert.deepEqual(resolveTransferTarget({ transferDestinations: agent.transferDestinations }, "x"), { number: "+14155550144", name: "Billing" });
  const { s, sent, deps } = rig({ agent: { transferMode: "cold", transferDestinations: agent.transferDestinations, tools: { dtmf: true } } });
  await action(deps, { destination: "Dispatch" });
  assert.equal(sent[0].body.to, "+14155550155");
  assert.match(s.transfer.reason, /^\[Dispatch\]/);
  const r = res();
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "send_dtmf", digits: "1w2#" } }, r, deps);
  assert.equal(r.body.ok, true);
  assert.equal(sent.at(-1).body.digits, "1w2#");
  const bad = res();
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "send_dtmf", digits: "1; rm" } }, bad, deps);
  assert.equal(bad.body.ok, false);
  __test.sessions.clear(); __test.byCallControl.clear();
});

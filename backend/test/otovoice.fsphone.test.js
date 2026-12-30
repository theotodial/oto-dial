import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import * as fsPhone from "../src/services/otovoice/phone/fsPhone.js";
import { callOps, handlePhoneAction, handlePhoneReport, __test as tp } from "../src/services/otovoice/phone/telnyxPhone.js";

const U1 = "11111111-2222-4333-8444-555555555555";
function mockEsl() {
  const cmds = [];
  const esl = {
    connected: true,
    api: async (c) => { cmds.push(c); return /^module_exists/.test(c) ? "true" : "+OK"; },
    command: async (c) => { cmds.push(c); return { headers: { "Reply-Text": "+OK Job-UUID: j1", "Job-UUID": "j" + cmds.length } }; },
  };
  fsPhone.__test.setEsl(esl);
  fsPhone.__test.setModuleReady(true);
  return { esl, cmds };
}

test("transport flag defaults to telnyx; only 'freeswitch' switches", () => {
  assert.equal(fsPhone.phoneTransport({}), "telnyx");
  assert.equal(fsPhone.phoneTransport({ OTOVOICE_PHONE_TRANSPORT: "telnyx" }), "telnyx");
  assert.equal(fsPhone.phoneTransport({ OTOVOICE_PHONE_TRANSPORT: " FreeSWITCH " }), "freeswitch");
  assert.equal(fsPhone.fsPhoneConfig({ OTOVOICE_FS_GATEWAY: "bad gw;x" }).gateway, "telnyx");
});

test("inbound AI DID dialplan lists only the given numbers, external profile only", () => {
  const xml = fsPhone.buildDidXml(["+14155550100", "+18005550199", "junk"]);
  assert.match(xml, /\^external\$/);
  assert.match(xml, /4155550100\|8005550199/);
  assert.match(xml, /ov_in XML otovoice_ai_call/);
  assert.doesNotMatch(xml, /data="otodial_|name="otodial_/);
  assert.doesNotMatch(fsPhone.buildDidXml([]), /extension/);
});

test("DID sync writes only on change, reloadxml only then; telnyx mode writes nothing when no file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "ovdid-"));
  const env = { OTOVOICE_PHONE_TRANSPORT: "freeswitch", OTOVOICE_FS_DID_FILE: path.join(dir, "00_otovoice_ai_did.xml") };
  const calls = [];
  const deps = { api: async (c) => { calls.push(c); return "+OK"; }, aiInboundNumbers: async () => ["+14155550100"] };
  fsPhone.__test.resetDidCache();
  assert.equal((await fsPhone.syncInboundDids({ env, deps })).changed, true);
  assert.equal((await fsPhone.syncInboundDids({ env, deps })).changed, false);
  assert.deepEqual(calls, ["reloadxml"]);
  fsPhone.__test.resetDidCache();
  const env2 = { OTOVOICE_FS_DID_FILE: path.join(dir, "none.xml") };
  assert.equal((await fsPhone.syncInboundDids({ env: env2, deps })).changed, false);
  await assert.rejects(fs.access(env2.OTOVOICE_FS_DID_FILE));
  fsPhone.__test.resetDidCache();
});

test("ESL events translate to the shared call event shapes", () => {
  const ans = fsPhone.translateEslEvent({ "Event-Name": "CHANNEL_ANSWER", "Unique-ID": U1 });
  assert.equal(ans.event_type, "call.answered");
  assert.equal(ans.payload.call_control_id, U1);
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "CHANNEL_HANGUP_COMPLETE", "Unique-ID": U1, "Hangup-Cause": "USER_BUSY" }).payload.hangup_cause, "user_busy");
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "CHANNEL_HANGUP_COMPLETE", "Unique-ID": U1, "Hangup-Cause": "NO_USER_RESPONSE" }).payload.hangup_cause, "timeout");
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "PLAYBACK_STOP", "Unique-ID": U1, "Playback-File-Path": "/var/lib/freeswitch/otovoice/tts/a.mp3" }).event_type, "call.speak.ended");
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "PLAYBACK_STOP", "Unique-ID": U1, "Playback-File-Path": "/var/lib/freeswitch/otovoice/vm/a.mp3" }).event_type, "call.playback.ended");
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "PLAYBACK_STOP", "Unique-ID": U1, "Playback-File-Path": "file_string:///var/lib/freeswitch/otovoice/hold.mp3!x" }), null);
  assert.equal(fsPhone.translateEslEvent({ "Event-Name": "PLAYBACK_STOP", "Unique-ID": U1, "Playback-File-Path": "silence_stream://-1" }), null);
});

test("fsDial originates on the SIP gateway into the AI context with whitelisted vars; bad numbers refused", async () => {
  const { cmds } = mockEsl();
  const s = { callId: "abc123", token: "a".repeat(64) };
  const r = await fsPhone.fsDial(s, { to: "+14155550100", from: "+18334932923", maxSeconds: 60 });
  assert.equal(r.ok, true);
  assert.ok(fsPhone.isUuid(r.uuid));
  const c = cmds.at(-1);
  assert.match(c, /^bgapi originate \{origination_uuid=/);
  assert.match(c, /ov_stream_url=ws:\/\/127\.0\.0\.1:\d+\/ws\/otovoice-fs\/a{64}/);
  assert.match(c, /absolute_codec_string=PCMU/);
  assert.match(c, /\}sofia\/gateway\/telnyx\/\+14155550100 ov_fs XML otovoice_ai_call$/);
  assert.doesNotMatch(c, /otodial_/);
  const bad = await fsPhone.fsDial(s, { to: "+1415555'; hupall", from: "+18334932923" });
  assert.equal(bad.ok, false);
});

test("FreeSWITCH ops: hangup, dtmf, stream stop/start, break, bridge map to ESL api commands", async () => {
  const { cmds } = mockEsl();
  const s = { callControlId: U1, callId: "c", carrier: "freeswitch" };
  const ops = callOps(s, {});
  await ops.hangup();
  await ops.sendDtmf("12#");
  assert.equal((await ops.sendDtmf("1; hupall")).ok, false);
  await ops.stopStream();
  assert.equal(s.engineMuted, true);
  await ops.startStream("b".repeat(64));
  assert.equal(s.engineMuted, false);
  await ops.stopPlayback();
  await ops.bridge("99999999-2222-4333-8444-555555555555");
  assert.deepEqual(cmds, [
    "uuid_kill " + U1 + " NORMAL_CLEARING",
    "uuid_send_dtmf " + U1 + " 12#@250",
    "uuid_ov_stream " + U1 + " stop",
    "uuid_ov_stream " + U1 + " start ws://127.0.0.1:" + (process.env.PORT || 5000) + "/ws/otovoice-fs/" + "b".repeat(64) + " mono 8000",
    "uuid_break " + U1,
    "uuid_ov_stream " + U1 + " stop",
    "uuid_setvar " + U1 + " hangup_after_bridge true",
    "uuid_bridge " + U1 + " 99999999-2222-4333-8444-555555555555",
  ]);
});

test("telnyx sessions keep the Call Control ops", async () => {
  const sent = [];
  const fetchImpl = async (url, init) => { sent.push({ url, body: init.body && JSON.parse(init.body) }); return { ok: true, status: 200, json: async () => ({ data: {} }) }; };
  const ops = callOps({ callControlId: "v3:x" }, { config: { apiKey: "k" }, fetchImpl });
  await ops.sendDtmf("5");
  assert.match(sent[0].url, /v3%3Ax\/actions\/send_dtmf$/);
  assert.deepEqual(sent[0].body, { digits: "5", duration_millis: 250 });
});

test("engine report during a voicemail drop or transfer does not hang the call up", async () => {
  const { cmds } = mockEsl();
  tp.sessions.clear(); tp.byCallControl.clear();
  const s = { token: "c".repeat(64), reportToken: "d".repeat(64), callId: "c9", userId: "u", callControlId: U1, carrier: "freeswitch", hungUp: false, reported: false, voicemail: { detected: true } };
  tp.sessions.set(s.token, s);
  const res = { status() { return this; }, json() { return this; }, end() { return this; } };
  await handlePhoneReport({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c9", token: "d".repeat(64), report: { transcript: [] } } }, res, { OtoVoiceCall: { findByIdAndUpdate: async () => null } }).catch(() => {});
  assert.equal(cmds.filter((c) => c.startsWith("uuid_kill")).length, 0);
  assert.equal(s.reported, true);
  assert.equal(s.hungUp, false);
  tp.sessions.clear();
});

test("answering-machine detection: long speech = machine, short hello then silence = human", () => {
  const tone = (ms, amp) => { const b = Buffer.alloc(16 * ms); for (let i = 0; i < 8 * ms; i += 1) b.writeInt16LE(Math.round(amp * Math.sin(i / 3)), i * 2); return b; };
  let r1 = "", ended = "";
  const a = fsPhone.createAmd({ onResult: (r) => { r1 = r; }, onGreetingEnd: (r) => { ended = r; } });
  a.feed(tone(300, 0)); a.feed(tone(2600, 6000));
  assert.equal(r1, "machine");
  a.feed(tone(1600, 0));
  assert.equal(ended, "ended");
  let r2 = "";
  const b = fsPhone.createAmd({ onResult: (r) => { r2 = r; } });
  b.feed(tone(200, 0)); b.feed(tone(500, 6000)); b.feed(tone(800, 0));
  assert.equal(r2, "human");
  let r3 = "";
  const c = fsPhone.createAmd({ onResult: (r) => { r3 = r; } });
  c.feed(tone(4100, 0));
  assert.equal(r3, "human");
});

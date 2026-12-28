import { test } from "node:test";
import assert from "node:assert/strict";
import {
  createVadDetector,
  detectVoicemailGreeting,
  splitIntoSentences,
  resamplePcm16,
  pcm16ToWav,
  getCachedFillerAudio,
  FILLER_PHRASE,
} from "../src/services/otovoice/audio/vad.js";
import { handleBargeIn, originateTestCall, settleAndAnalyzeCall } from "../src/services/otovoice/audio/fsBridge.js";
import {
  checkCalendarAvailability,
  bookCalendarSlot,
  rescheduleCalendarSlot,
  buildGoogleAuthUrl,
  getGoogleRedirectUri,
} from "../src/services/otovoice/connectors/googleCalendar.js";
import { sendConfirmationEmail } from "../src/services/otovoice/connectors/emailSender.js";
import { buildCallDateContext } from "../src/services/otovoice/tools/registry.js";

function makePcmFrame(amplitude, samples = 320) {
  const buf = Buffer.alloc(samples * 2);
  for (let i = 0; i < samples; i++) {
    const v = Math.round(amplitude * Math.sin((2 * Math.PI * 440 * i) / 8000));
    buf.writeInt16LE(v, i * 2);
  }
  return buf;
}

test("VAD detects speech start, endpoints after endpointingMs, and pcm16ToWav writes RIFF/WAVE", () => {
  const starts = [];
  const ends = [];
  const vad = createVadDetector({
    sampleRate: 8000,
    speechThreshold: 0.02,
    endpointingMs: 500,
    minSpeechMs: 80,
    onSpeechStart: (e) => starts.push(e),
    onSpeechEnd: (e) => ends.push(e),
  });
  let t = 1000;
  // 4 frames x 40ms = 160ms of loud speech
  for (let i = 0; i < 4; i++) { vad.processFrame(makePcmFrame(12000, 320), t); t += 40; }
  assert.strictEqual(starts.length, 1);
  assert.strictEqual(typeof vad.isSpeaking === "function" ? vad.isSpeaking() : vad.isSpeaking, true);
  // 15 frames x 40ms = 600ms of silence -> triggers 500ms endpointing
  for (let i = 0; i < 15; i++) { vad.processFrame(makePcmFrame(0, 320), t); t += 40; }
  assert.strictEqual(ends.length, 1);
  assert.ok(Buffer.isBuffer(ends[0].pcmBuffer) && ends[0].pcmBuffer.length > 0);
  const wav = pcm16ToWav(ends[0].pcmBuffer, 8000, 1);
  assert.strictEqual(wav.subarray(0, 4).toString("ascii"), "RIFF");
  assert.strictEqual(wav.subarray(8, 12).toString("ascii"), "WAVE");
  vad.stop();
});

test("AMD detects initial dead-air and voicemail greetings", () => {
  const deadAir = [];
  const vad = createVadDetector({
    sampleRate: 8000,
    amdInitialWindowMs: 200,
    onInitialDeadAir: (e) => deadAir.push(e),
  });
  let t = 1000;
  for (let i = 0; i < 10; i++) { vad.processFrame(makePcmFrame(0, 320), t); t += 40; }
  assert.strictEqual(deadAir.length, 1);
  vad.stop();

  assert.strictEqual(detectVoicemailGreeting("Please leave a message after the beep.").isVoicemail, true);
  assert.strictEqual(detectVoicemailGreeting("Hi, this is Alex speaking, how can I help?").isVoicemail, false);
});

test("Barge-in aborts active stream, sends CLEAR_AUDIO over WS, and issues uuid_break to FreeSWITCH", async () => {
  const ac = new AbortController();
  const sent = [];
  const eslCmds = [];
  const session = { activeAbortController: ac, aiSpeaking: true, fsUuid: "11111111-2222-3333-4444-555555555555" };
  const fakeWs = { readyState: 1, send: (msg) => sent.push(JSON.parse(msg)) };
  handleBargeIn(session, { ws: fakeWs, eslApi: async (cmd) => { eslCmds.push(cmd); return "+OK"; } });
  assert.strictEqual(ac.signal.aborted, true);
  assert.strictEqual(session.aiSpeaking, false);
  assert.strictEqual(sent[0].event, "CLEAR_AUDIO");
  assert.strictEqual(eslCmds[0], "uuid_break 11111111-2222-3333-4444-555555555555 all");
});

test("Sentence splitting, PCM resampling (16k->8k), and filler phrase caching", async () => {
  const sentences = splitIntoSentences("Hello there! Let me check your calendar. Does 2 PM work?");
  assert.strictEqual(sentences.length, 3);
  const pcm16k = makePcmFrame(8000, 1600);
  const pcm8k = resamplePcm16(pcm16k, 16000, 8000);
  assert.strictEqual(pcm8k.length, pcm16k.length / 2);

  let synthCalls = 0;
  const fakeSynth = async (text, voice) => { synthCalls++; return { text, voice, audioBase64: "AAAA" }; };
  const a = await getCachedFillerAudio("en-US-AriaNeural", fakeSynth);
  const b = await getCachedFillerAudio("en-US-AriaNeural", fakeSynth);
  assert.strictEqual(synthCalls, 1);
  assert.strictEqual(a.text, FILLER_PHRASE);
  assert.strictEqual(b.audioBase64, "AAAA");
});

test("Pre-call $0.50 wallet gate and 60/60 hangup billing deduction", async () => {
  const eslCmds = [];
  const fakeModels = {
    OtoVoiceWallet: {
      findOne: () => { const doc = { balanceUsd: 0.49, ratePerMinuteUsd: 0.08, totalMinutesUsed: 0, totalSpentUsd: 0, save: async () => doc, lean: async () => ({ balanceUsd: 0.49, ratePerMinuteUsd: 0.08 }) }; return doc; },
      findOneAndUpdate: async () => ({}),
    },
    OtoVoiceAgent: {
      findOne: () => ({ lean: async () => ({ _id: "a1", name: "Sarah" }) }),
    },
    OtoVoiceCall: {
      create: async (doc) => ({ _id: "c1", ...doc }),
      findByIdAndUpdate: async () => ({}),
      updateOne: async () => ({}),
    },
    OtoVoiceUsageLog: {
      create: async (doc) => doc,
    },
  };
  const blocked = await originateTestCall({
    userId: "u1", agentId: "a1", toNumber: "+15551234567", skipWalletGate: false,
    eslApi: async (cmd) => { eslCmds.push(cmd); return "+OK"; }, models: fakeModels,
  });
  assert.strictEqual(blocked.ok, false);
  assert.strictEqual(blocked.blocked, true);
  assert.strictEqual(eslCmds.length, 0);

  const allowed = await originateTestCall({
    userId: "u1", agentId: "a1", toNumber: "+15551234567", callerId: "+18334932923", skipWalletGate: true,
    eslApi: async (cmd) => { eslCmds.push(cmd); return "+OK uuid"; }, models: fakeModels,
  });
  assert.strictEqual(allowed.ok, true);
  assert.ok(eslCmds[0].includes("otovoice_ai_call"));

  const settled = await settleAndAnalyzeCall({
    callId: "c1", userId: "u1", agentId: "a1", mode: "phone_outbound",
    rawDurationSeconds: 65, transcript: [], models: fakeModels,
  });
  assert.strictEqual(settled.billedMinutes, 2);
});

test("Google Calendar live adapter (mocked Google HTTP) + call date/day/timezone context + email fallback", async () => {
  const ctx = buildCallDateContext("America/New_York", new Date("2026-12-21T15:00:00Z"));
  assert.strictEqual(ctx.timezone, "America/New_York");
  assert.ok(ctx.day_of_week.toLowerCase().includes("monday"));
  assert.ok(ctx.systemContextLine.includes("America/New_York"));
  assert.ok(getGoogleRedirectUri().includes("/api/otovoice/connectors/google-calendar/callback"));
  assert.ok(typeof buildGoogleAuthUrl("st").ok === "boolean");

  const tokens = { access_token: "ya29.mock", expiry_date: Date.now() + 3600_000 };
  const mockFetch = async (url, init) => {
    if (String(url).includes("/freeBusy")) {
      return {
        ok: true, status: 200,
        json: async () => ({ calendars: { primary: { busy: [{ start: "2026-12-21T10:00:00Z", end: "2026-12-21T11:00:00Z" }] } } }),
      };
    }
    if (init?.method === "POST") {
      return { ok: true, status: 200, json: async () => ({ id: "evt_123", htmlLink: "https://cal/evt_123", summary: "Call with Alex", start: { dateTime: "2026-12-21T14:00:00Z" }, end: { dateTime: "2026-12-21T14:30:00Z" } }) };
    }
    return { ok: true, status: 200, json: async () => ({ id: "evt_123", htmlLink: "https://cal/evt_123", start: { dateTime: "2026-12-21T16:00:00Z" }, end: { dateTime: "2026-12-21T16:30:00Z" } }) };
  };

  const avail = await checkCalendarAvailability({ tokens, date: "2026-12-21", timezone: "UTC", fetchImpl: mockFetch });
  assert.strictEqual(avail.ok, true);
  assert.strictEqual(avail.mode, "live");
  assert.ok(Array.isArray(avail.availableSlots) && avail.availableSlots.length > 0);
  assert.ok(!avail.availableSlots.some((s) => String(s).includes("10:00")));

  const booked = await bookCalendarSlot({ tokens, name: "Alex", email: "alex@example.com", datetime: "2026-12-21T14:00:00Z", timezone: "UTC", fetchImpl: mockFetch });
  assert.strictEqual(booked.eventId, "evt_123");

  const resched = await rescheduleCalendarSlot({ tokens, eventId: "evt_123", newDatetime: "2026-12-21T16:00:00Z", timezone: "UTC", fetchImpl: mockFetch });
  assert.strictEqual(resched.eventId, "evt_123");

  const mail = await sendConfirmationEmail({ to: "alex@example.com", subject: "Confirmed", body: "See you!" });
  assert.strictEqual(mail.ok, true);
  assert.strictEqual(mail.mode, "mock");
});

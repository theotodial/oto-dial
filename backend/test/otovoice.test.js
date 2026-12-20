import { test } from "node:test";
import assert from "node:assert/strict";
import {
  roundUpToFullMinute,
  canStartCall,
  enforceMaxDuration,
} from "../src/services/otovoice/utils/billingGuard.js";
import { encryptSecret, decryptSecret, maskSecret } from "../src/services/otovoice/utils/crypto.js";
import { OTOVOICE_TOOLS, executeTool } from "../src/services/otovoice/tools/registry.js";
import { renderPromptTemplate, generateReply, analyzePostCall } from "../src/services/otovoice/providers/llm/index.js";
import { transcribeStream } from "../src/services/otovoice/providers/stt/index.js";
import { synthesizeStream, VOICE_CATALOG } from "../src/services/otovoice/providers/tts/index.js";
import { FREESWITCH_MOD_AUDIO_STREAM_CONTRACT, createFreeSwitchStreamAdapter } from "../src/services/otovoice/audio/pipeline.js";

test("billingGuard.roundUpToFullMinute (60/60 rounding)", () => {
  const cases = [
    [0, 0], [-5, 0], [null, 0], [NaN, 0],
    [1, 1], [59, 1], [60, 1],
    [61, 2], [120, 2], [121, 3],
  ];
  for (const [input, expected] of cases) {
    assert.strictEqual(roundUpToFullMinute(input), expected, `roundUp(${input})`);
  }
});

test("billingGuard.canStartCall sandbox always allowed", () => {
  assert.strictEqual(canStartCall(0, { mode: "webrtc_test" }).allowed, true);
  assert.strictEqual(canStartCall(0, { mode: "text_test" }).allowed, true);
});

test("billingGuard.canStartCall SIP hard $0.50 balance guard", () => {
  assert.strictEqual(canStartCall(0.49, { mode: "phone_outbound" }).allowed, false);
  assert.strictEqual(canStartCall(0.50, { mode: "phone_outbound" }).allowed, true);
  assert.strictEqual(canStartCall(10.00, { mode: "phone_inbound" }).allowed, true);
});

test("billingGuard.enforceMaxDuration fires callback and supports stop()", async () => {
  let fired = null;
  await new Promise((resolve) => {
    const guard = enforceMaxDuration("call-1", 0.0005, (info) => {
      fired = info;
      resolve();
    });
    guard.start();
  });
  assert.strictEqual(fired.callId, "call-1");
  assert.strictEqual(fired.reason, "max_duration_reached");
});

test("crypto AES-256-GCM roundTrip, empty, tamper, maskSecret", () => {
  const secret = "sk-test-1234567890abcdef";
  const enc = encryptSecret(secret);
  assert.ok(enc.startsWith("v1:"));
  assert.notStrictEqual(enc, secret);
  assert.strictEqual(decryptSecret(enc), secret);
  assert.strictEqual(encryptSecret(""), "");
  assert.strictEqual(decryptSecret(""), "");
  const tampered = enc.slice(0, -1) + (enc.endsWith("A") ? "B" : "A");
  assert.strictEqual(decryptSecret(tampered), "");
  assert.ok(maskSecret(secret).includes("cdef"));
  assert.strictEqual(maskSecret(""), "");
});

test("tools.registry exposes 3 schemas and executes mock sandbox tools", async () => {
  assert.strictEqual(OTOVOICE_TOOLS.length, 3);
  const names = OTOVOICE_TOOLS.map((t) => t.function?.name || t.name);
  assert.ok(names.includes("check_calendar_availability"));
  assert.ok(names.includes("book_calendar_slot"));
  assert.ok(names.includes("send_email_confirmation"));

  const cal = await executeTool("check_calendar_availability", { date: "2026-12-21", timezone: "UTC" }, { testMode: true });
  assert.strictEqual(cal.ok, true);
  assert.strictEqual(cal.mode, "mock");

  const book = await executeTool("book_calendar_slot", { name: "Alex", email: "alex@example.com", datetime: "2026-12-21T15:00:00Z", timezone: "UTC" }, { testMode: true });
  assert.strictEqual(book.ok, true);

  const email = await executeTool("send_email_confirmation", { to: "alex@example.com", subject: "Confirmed", body: "See you then" }, { testMode: true });
  assert.strictEqual(email.ok, true);
});

test("providers.llm renderPromptTemplate + graceful fallback without GROQ_API_KEY", async () => {
  const rendered = renderPromptTemplate("Hi {{first_name}} from {{company}} at {{date_time}} ({{timezone}})", {
    first_name: "Alex", company: "Otodial", date_time: "2026-12-20", timezone: "America/New_York",
  });
  assert.strictEqual(rendered, "Hi Alex from Otodial at 2026-12-20 (America/New_York)");

  const savedGroq = process.env.GROQ_API_KEY;
  delete process.env.GROQ_API_KEY;
  try {
    const res = await generateReply([{ role: "user", content: "Can we book an appointment tomorrow?" }], OTOVOICE_TOOLS, { provider: "groq_gpt_oss_20b" });
    assert.strictEqual(typeof res.text, "string");
    assert.strictEqual(res.mock, true);
    assert.ok(res.warning);
  } finally {
    if (savedGroq) process.env.GROQ_API_KEY = savedGroq;
  }

  const post = await analyzePostCall([{ role: "user", text: "Hi, let's book for Tuesday." }], { provider: "nvidia_nemotron_3_ultra", apiKey: "" });
  assert.strictEqual(typeof post.summary, "string");
});

test("providers.stt & tts graceful fallback + VOICE_CATALOG + Phase 2 FS adapter contract", async () => {
  const stt = await transcribeStream(Buffer.alloc(0), { provider: "groq_whisper_turbo", apiKey: "" });
  assert.strictEqual(stt.mock, true);

  assert.ok(Array.isArray(VOICE_CATALOG) && VOICE_CATALOG.length >= 4);
  const tts = await synthesizeStream("Hello from OTO Voice", "en-US-AriaNeural", { provider: "edge_tts" });
  assert.strictEqual(typeof tts.ttsMs, "number");

  assert.ok(FREESWITCH_MOD_AUDIO_STREAM_CONTRACT);
  const fsAdapter = createFreeSwitchStreamAdapter({ callId: "test-fs", agentId: "a1", userId: "u1" });
  assert.strictEqual(typeof fsAdapter.onStart, "function");
  assert.strictEqual(typeof fsAdapter.onMediaChunk, "function");
  assert.strictEqual(typeof fsAdapter.onBargeIn, "function");
  assert.strictEqual(typeof fsAdapter.onStop, "function");
});

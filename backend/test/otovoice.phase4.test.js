import { describe, it } from "node:test";
import assert from "node:assert/strict";
import os from "node:os";
import path from "node:path";

import {
  PRO_AGENT_TEMPLATES,
  getProTemplateById,
  buildAgentFromTemplate,
} from "../src/services/otovoice/templates/proTemplates.js";

import {
  signWebhookPayload,
  verifyWebhookSignature,
  buildCallWebhookPayload,
  deliverWebhookWithRetries,
} from "../src/services/otovoice/webhooks/dispatcher.js";

import { hashApiKey } from "../src/services/otovoice/utils/apiKeys.js";

import {
  getCachedFillerClip,
  RECOVERY_PHRASE,
} from "../src/services/otovoice/speech/fillerCache.js";

import {
  extractCompletedSentences,
  GROQ_KEEPALIVE_AGENT,
  NVIDIA_KEEPALIVE_AGENT,
} from "../src/services/otovoice/providers/llm/streaming.js";

import {
  parseCsvText,
  prepareCampaignLeads,
} from "../src/services/otovoice/campaigns/csvImport.js";

import {
  detectOptOutPhrase,
  isWithinCallingWindow,
  computeNextRetryAt,
  recoverStaleLeases,
} from "../src/services/otovoice/campaigns/runner.js";

describe("OTO Voice Phase 4 — Pro Templates Gallery", () => {
  it("provides all 6 complete US templates and clones cleanly into an agent payload", () => {
    assert.equal(PRO_AGENT_TEMPLATES.length, 18);
    const ids = PRO_AGENT_TEMPLATES.map((t) => t.id);
    assert.equal(ids[0], "otodental-dental-clinic");
    assert.equal(ids[1], "pro-receptionist-lead-qualifier");
    for (const expected of [
      "pro-receptionist-lead-qualifier",
      "professional-outbound-qualifier",
      "inbound-receptionist-scheduler",
      "speed-to-lead-qualifier",
      "b2b-cold-caller-setter",
      "appointment-confirmation-rescue",
      "real-estate-followup",
      "payment-reminder-courtesy",
    ]) {
      assert.ok(ids.includes(expected), "Missing template " + expected);
      const tpl = getProTemplateById(expected);
      assert.ok(tpl.systemPrompt.length > 40);
      assert.ok(tpl.flowSteps.length >= 4);
      assert.ok(tpl.guardrails.alwaysDo.length >= 2);
      assert.ok(tpl.guardrails.neverDo.length >= 2);
      assert.ok(tpl.qaRubric.length >= 3);
      assert.ok(tpl.voicemailMessage.length > 10);
      const agentDoc = buildAgentFromTemplate(tpl, "507f1f77bcf86cd799439011");
      assert.equal(agentDoc.userId, "507f1f77bcf86cd799439011");
      assert.equal(agentDoc.mode, "conversation_flow");
      assert.equal(agentDoc.id, undefined);
    }
  });
});

describe("OTO Voice Phase 4 — Signed CRM Webhooks & API Keys", () => {
  it("signs and verifies HMAC-SHA256 webhook payloads and builds all 16 fields", () => {
    const payload = buildCallWebhookPayload({
      call: {
        _id: "c1",
        campaignId: "camp1",
        agentId: "a1",
        direction: "outbound",
        toNumber: "+14155551234",
        fromNumber: "+18334932923",
        rawDurationSeconds: 95,
        outcome: "booked",
        qaResult: { sentiment: "Positive", goalAchieved: true, checklist: [{ criterion: "Greeted", passed: true }] },
        summary: "Booked demo.",
        outcomeJson: { email: "a@b.com" },
        audioUrl: "https://otodial.com/rec/1.opus",
        transcript: [{ role: "agent", text: "Hi!" }],
        calendarEventId: "evt_123",
      },
    });
    for (const k of [
      "callId", "campaignId", "agentId", "direction", "to", "from", "durationSeconds",
      "outcome", "sentiment", "goalMet", "summary", "qaRubricResults",
      "extractedFields", "recordingUrl", "transcript", "calendarEventId",
    ]) {
      assert.ok(Object.prototype.hasOwnProperty.call(payload, k), "Missing webhook key " + k);
    }

    const body = JSON.stringify(payload);
    const ts = "1700000000";
    const sig = signWebhookPayload(body, "super-secret", ts);
    assert.ok(sig.startsWith("sha256="));
    assert.equal(verifyWebhookSignature(body, "super-secret", ts, sig), true);
    assert.equal(verifyWebhookSignature(body, "wrong-secret", ts, sig), false);
    assert.equal(hashApiKey("ovk_test").length, 64);
  });

  it("retries failed webhook deliveries with exponential backoff and succeeds on retry", async () => {
    let calls = 0;
    const fakeFetch = async () => {
      calls++;
      if (calls < 3) return { ok: false, status: 503, text: async () => "busy" };
      return { ok: true, status: 200, text: async () => "ok" };
    };
    const res = await deliverWebhookWithRetries({
      userId: "u1",
      url: "https://example.com/hook",
      secret: "sec123",
      payload: { callId: "c1" },
      maxRetries: 3,
      baseDelayMs: 5,
      fetchImpl: fakeFetch,
      DeliveryModel: null,
    });
    assert.equal(calls, 3);
    assert.equal(res.status, "delivered");
    assert.equal(res.attempts, 3);
  });
});

describe("OTO Voice Phase 4 — Latency Tuning (Streaming & Disk Filler Cache)", () => {
  it("extracts completed sentences at punctuation boundaries and exposes keep-alive agents", () => {
    const r = extractCompletedSentences("Sure, let me check that for you! One moment while I pull up");
    assert.equal(r.sentences.length, 1);
    assert.equal(r.sentences[0], "Sure, let me check that for you!");
    assert.equal(r.remainder, "One moment while I pull up");
    assert.equal(GROQ_KEEPALIVE_AGENT.keepAlive, true);
    assert.equal(NVIDIA_KEEPALIVE_AGENT.keepAlive, true);
    assert.ok(RECOVERY_PHRASE.length > 10);
  });

  it("caches filler audio clips on disk so second lookup hits cache without calling TTS", async () => {
    process.env.OTOVOICE_FILLER_CACHE_DIR = path.join(os.tmpdir(), "ov-p4-test-cache-" + Date.now());
    let ttsCalls = 0;
    const fakeTts = async () => {
      ttsCalls++;
      return { audioBase64: Buffer.from("mp3-bytes").toString("base64"), mimeType: "audio/mpeg", ttsMs: 25 };
    };
    const first = await getCachedFillerClip("Just a second...", "en-US-AriaNeural", fakeTts);
    const second = await getCachedFillerClip("Just a second...", "en-US-AriaNeural", fakeTts);
    assert.equal(ttsCalls, 1);
    assert.equal(first.cached, false);
    assert.equal(second.cached, true);
    assert.equal(second.audioBase64, first.audioBase64);
  });
});

describe("OTO Voice Phase 4 — Outbound Campaign Runner, CSV Import, Calling Windows & DNC", () => {
  it("parses CSV, normalizes E.164, deduplicates, detects timezone, and keeps custom vars", () => {
    const raw = [
      "phone,first_name,company,roof_type",
      "(415) 555-0101,Alex,Acme,Tile",
      "+14155550101,Alex Dup,Acme,Tile",
      "(212) 555-0102,Sam,Beta,Shingle",
      "bad,Invalid,NoCo,None",
    ].join("\n");
    const parsed = parseCsvText(raw);
    assert.equal(parsed.headers.length, 4);
    const prep = prepareCampaignLeads({ rawCsv: raw });
    assert.equal(prep.leads.length, 2);
    assert.equal(prep.duplicatesRemoved, 1);
    assert.equal(prep.skippedInvalid, 1);
    assert.equal(prep.leads[0].phone, "+14155550101");
    assert.equal(prep.leads[0].timezone, "America/Los_Angeles");
    assert.equal(prep.leads[0].customVars.roof_type, "Tile");
    assert.equal(prep.leads[1].timezone, "America/New_York");
  });

  it("enforces local calling windows, opt-out DNC detection, retries, and crash-safe lease recovery", async () => {
    // Monday 2026-12-21 15:00 UTC = 10:00 America/New_York (inside 08:30-19:30 Mon-Fri)
    const monMorningNy = new Date("2026-12-21T15:00:00Z");
    assert.equal(isWithinCallingWindow({ startTime: "08:30", endTime: "19:30", daysOfWeek: [1, 2, 3, 4, 5] }, "America/New_York", monMorningNy), true);
    // Monday 2026-12-21 04:00 UTC = Sunday 23:00 America/New_York (outside)
    const sunNightNy = new Date("2026-12-21T04:00:00Z");
    assert.equal(isWithinCallingWindow({ startTime: "08:30", endTime: "19:30", daysOfWeek: [1, 2, 3, 4, 5] }, "America/New_York", sunNightNy), false);

    assert.equal(detectOptOutPhrase("Please remove me from your list"), true);
    assert.equal(detectOptOutPhrase("Stop calling this number"), true);
    assert.equal(detectOptOutPhrase("Yes, let us book Tuesday"), false);

    const next = computeNextRetryAt({ delayMinutes: 60 }, monMorningNy);
    assert.equal(next.getTime() - monMorningNy.getTime(), 3600_000);

    let updateCalled = false;
    const fakeLeadModel = {
      updateMany: async () => { updateCalled = true; return { modifiedCount: 2 }; },
    };
    const recovered = await recoverStaleLeases({ LeadModel: fakeLeadModel, now: monMorningNy });
    assert.equal(updateCalled, true);
    assert.equal(recovered, 2);
  });
});

it('triggerOutboundCallHandler rejects unauthenticated requests with 401', async () => {
  const { triggerOutboundCallHandler } = await import('../src/routes/otovoiceWebhooksAndTemplatesRoutes.js');
  let statusCode = null;
  let body = null;
  const req = { headers: {}, body: {} };
  const res = {
    status(c) { statusCode = c; return this; },
    json(b) { body = b; return this; },
  };
  await triggerOutboundCallHandler(req, res);
  assert.equal(statusCode, 401);
  assert.equal(body?.error, 'Unauthorized');
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { PRO_AGENT_TEMPLATES, getProTemplateById, buildAgentFromTemplate } from "../src/services/otovoice/templates/proTemplates.js";
import { OTODENTAL_PROFILE_FIELDS } from "../src/services/otovoice/templates/otoDental.js";
import { buildSystemPromptForTurn, formatFaqContext } from "../src/services/otovoice/flow/engine.js";
import { buildEngineSessionConfig, formatCalendarSlots, resolveCallTimezone, prepareEngineLiveData } from "../src/services/otovoice/engine/engineProxy.js";
import {
  normalizeLearning, parseJsonLoose, isDuplicateQuestion, buildOutcomeRow, SHEET_COLUMNS,
  extractCallLearning, saveLearningSuggestions, runPostCallLearning,
} from "../src/services/otovoice/learning/selfLearning.js";
import { styleHumanSounds, humanizeForSpeech } from "../src/services/otovoice/speech/shaping.js";
import { DEEPGRAM_AURA_VOICES } from "../src/services/otovoice/providers/tts/deepgram.js";
import { sanitizeFaqs, sanitizeProfileFields } from "../src/routes/otovoiceRoutes.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");
const META = /sandbox|simulat|test lab/i;
const dental = () => ({ _id: "507f1f77bcf86cd799439012", ...buildAgentFromTemplate(getProTemplateById("otodental-dental-clinic"), "507f1f77bcf86cd799439011") });

describe("OtoDental flagship template", () => {
  it("is first in the Pro Templates gallery with Helena voice, self-learning and editable clinic fields", () => {
    const t = PRO_AGENT_TEMPLATES[0];
    assert.equal(t.id, "otodental-dental-clinic");
    assert.equal(t.name, "OtoDental");
    assert.equal(t.voice, "aura-2-helena-en");
    assert.equal(t.selfLearning.enabled, true);
    const keys = OTODENTAL_PROFILE_FIELDS.map((f) => f.key);
    for (const k of ["clinic_name", "agent_name", "clinic_address", "parking_info", "business_hours", "emergency_phone", "ongoing_promotions", "accepted_insurance"]) {
      assert.ok(keys.includes(k), "missing field " + k);
      assert.ok(k in t.variableDefaults, "missing default " + k);
    }
    assert.match(t.variableDefaults.ongoing_promotions, /\$99 New Patient Exam, X-Rays & Cleaning/);
    assert.match(t.firstMessage, /Hi, thanks for calling \{\{clinic_name\}\}! This is \{\{agent_name\}\}/);
  });

  it("ships a dental knowledge base covering every required topic", () => {
    const topics = new Set(getProTemplateById("otodental-dental-clinic").faqs.map((f) => f.topic));
    for (const t of ["Cleanings, exams & X-rays", "Toothaches & emergencies", "Whitening, veneers & Invisalign", "Root canals, crowns & fillings", "Gentle & sedation dentistry", "Insurance & payment plans"]) {
      assert.ok(topics.has(t), "missing topic " + t);
    }
  });

  it("clones into an agent that keeps template id, profile fields and FAQs", () => {
    const a = dental();
    assert.equal(a.templateId, "otodental-dental-clinic");
    assert.equal(a.voiceLabel, undefined);
    assert.ok(a.faqs.length >= 10);
    assert.ok(a.profileFields.length >= 8);
    assert.equal(a.humanStyle, "expressive");
  });

  it("renders the clinic profile, promotions and FAQ answers into the live prompt", () => {
    const { systemPrompt } = buildSystemPromptForTurn({ agent: dental() });
    assert.match(systemPrompt, /You are Helena, the front desk coordinator at BrightSmile Dental/);
    assert.match(systemPrompt, /\$500 Off Invisalign this month/);
    assert.match(systemPrompt, /Clinic knowledge base/);
    assert.match(systemPrompt, /same-day emergency slots/);
    assert.doesNotMatch(systemPrompt, /\{\{\w+\}\}/);
    assert.doesNotMatch(systemPrompt.replace(/Never mention testing, a test lab, sandbox, simulation/g, ""), META);
  });

  it("formatFaqContext skips empty entries and respects the size cap", () => {
    assert.equal(formatFaqContext([]), "");
    const out = formatFaqContext([{ question: "Q1 {{x}}?", answer: "A1" }, { question: "", answer: "nope" }], { x: "hi" });
    assert.equal(out, "Q: Q1 hi?\nA: A1");
    const big = Array.from({ length: 100 }, (_, i) => ({ question: "Question " + i, answer: "x".repeat(200) }));
    assert.ok(formatFaqContext(big).length <= 3500);
  });
});

describe("Streaming engine session for OtoDental", () => {
  it("uses Helena, expressive style, 400 ms barge-in, mood pacing and a lean prompt", () => {
    const cfg = buildEngineSessionConfig({ agent: dental(), timezone: "America/Chicago", live: { liveDataNote: "Live calendar: not connected." } });
    assert.equal(cfg.voiceId, "aura-2-helena-en");
    assert.equal(cfg.humanStyle, "expressive");
    assert.equal(cfg.bargeInMs, 400);
    assert.equal(cfg.moodPacing, true);
    assert.equal(cfg.companyName, "BrightSmile Dental");
    assert.equal(cfg.greeting, "Hi, thanks for calling BrightSmile Dental! This is Helena—how can I help you today?");
    assert.match(cfg.systemPrompt, /Live calendar: not connected/);
    assert.ok(cfg.systemPrompt.length < 8000, "lean prompt for Groq TPM limits");
  });

  it("flow agents get the flow as a guide with no hidden [NEXT_STEP] tag in the engine", () => {
    const agent = { name: "Ava", systemPrompt: "You are Ava.", flowSteps: [{ name: "Greet", instruction: "Say hi" }, { name: "Book", instruction: "Offer a slot" }] };
    const cfg = buildEngineSessionConfig({ agent });
    assert.doesNotMatch(cfg.systemPrompt, /NEXT_STEP|voice AI agent/);
    assert.match(cfg.systemPrompt, /1\. Greet: Say hi/);
  });

  it("infers the clinic timezone and formats daytime calendar slots without asking", () => {
    const a = dental();
    a.variableDefaults.clinic_timezone = "America/Denver";
    assert.equal(resolveCallTimezone(a, "Asia/Karachi"), "America/Denver");
    a.variableDefaults.clinic_timezone = "Not/AZone";
    assert.equal(resolveCallTimezone(a, "Asia/Karachi"), "Asia/Karachi");
    const now = Date.parse("2027-01-04T12:00:00Z");
    const slots = ["2027-01-04T15:00:00Z", "2027-01-05T03:00:00Z", "2027-01-05T16:30:00Z"].map((start) => ({ start }));
    const text = formatCalendarSlots(slots, "America/Chicago", { now });
    assert.equal(text.split("\n").length, 2, "night slot dropped");
    assert.match(text, /Monday, January 4 at 9:00 AM/);
  });

  it("live data degrades to a no-invented-slots note when nothing is connected", async () => {
    const live = await prepareEngineLiveData({ agent: dental(), userId: "u", timezone: "America/Chicago", deps: { findIntegration: async () => null } });
    assert.equal(live.calendarContext, "");
    assert.match(live.liveDataNote, /not connected\. Never invent open appointment times/);
  });

  it("engine has the human emotion layer, mood guard, styler, rate-limit fallback and 400 ms VAD", () => {
    const py = read("otovoice-engine/engine.py");
    assert.match(py, /HUMAN SPEECH & EMOTION LAYER/);
    assert.match(py, /class MoodGuard/);
    assert.match(py, /class HumanStyler/);
    assert.match(py, /class FallbackGroqLLM/);
    assert.match(py, /VADParams\(start_secs=barge_in_s/);
    assert.match(py, /TTSUpdateSettingsFrame/);
    const hs = read("otovoice-engine/human_style.py");
    assert.match(hs, /def normalize/);
    assert.match(hs, /MOOD_HINTS/);
  });
});

describe("Self-learning loop", () => {
  it("parses loose JSON and normalizes suggestions, objections and the call record", () => {
    const raw = "<think>x</think>```json\n{\"unanswered_questions\":[\"Do you see kids?\"],\"common_objections\":[\"price concern\"],\"suggested_kb_updates\":[{\"question\":\"Do you see kids?\",\"answer\":\"Yes, we see children from age three for gentle checkups.\"},{\"question\":\"x\",\"answer\":\"too short\"}],\"call_record\":{\"patient_name\":\"Sam\",\"email\":\"sam at gmail dot com\",\"visit_type\":\"emergency\"}}\n```";
    const l = normalizeLearning(parseJsonLoose(raw));
    assert.deepEqual(l.unanswered_questions, ["Do you see kids?"]);
    assert.equal(l.suggested_kb_updates.length, 1);
    assert.equal(l.call_record.patient_name, "Sam");
    assert.equal(l.call_record.email, "sam@gmail.com");
    assert.equal(parseJsonLoose("nothing here"), null);
  });

  it("dedupes against existing FAQs", () => {
    assert.equal(isDuplicateQuestion("Do you take my insurance?", ["Do you take my insurance?"]), true);
    assert.equal(isDuplicateQuestion("Do you see kids for checkups?", ["Do you take my insurance?"]), false);
  });

  it("builds the sheet row in the required column order", () => {
    assert.deepEqual(SHEET_COLUMNS, ["timestamp", "patient_name", "phone", "email", "visit_type", "insurance", "promotion_mentioned", "booked_slot", "summary"]);
    const row = buildOutcomeRow({ patient_name: "Sam", booked_slot: "Tue 10am" }, { ts: new Date("2027-01-01T00:00:00Z"), phone: "+15125550142", summary: "Booked" });
    assert.deepEqual(row, ["2027-01-01T00:00:00.000Z", "Sam", "+15125550142", "", "", "", "", "Tue 10am", "Booked"]);
  });

  it("skips gracefully with no NVIDIA key", async () => {
    const saved = process.env.NVIDIA_NIM_API_KEY;
    delete process.env.NVIDIA_NIM_API_KEY;
    try {
      const out = await extractCallLearning({ transcript: [{ role: "user", text: "hi" }], agent: dental() });
      assert.equal(out.skipped, "missing_key");
    } finally {
      if (saved !== undefined) process.env.NVIDIA_NIM_API_KEY = saved;
    }
  });

  it("stores only new kb_update suggestions as pending (never live) and appends the OtoDental sheet row", async () => {
    const inserted = [];
    const SuggestionModel = {
      find: () => ({ select: () => ({ lean: async () => [] }) }),
      insertMany: async (docs) => { inserted.push(...docs); return docs; },
    };
    const agent = dental();
    agent.sheets = { spreadsheetId: "sheet123", range: "Calls", appendEnabled: true };
    let appended = null;
    const out = await runPostCallLearning({
      userId: "507f1f77bcf86cd799439011", agent, callId: null, transcript: [], callerPhone: "+15125550142",
      deps: {
        SuggestionModel,
        extract: async () => ({ learning: normalizeLearning({ suggested_kb_updates: [{ question: "Do you see kids?", answer: "Yes, we see kids from age three." }, { question: "Do you take my insurance?", answer: "We take the listed plans and verify benefits." }], common_objections: ["price concern"], call_record: { patient_name: "Sam" } }) }),
        appendRow: async (args) => { appended = args; return { ok: true }; },
      },
    });
    assert.equal(out.suggestions, 2, "1 new kb update + 1 objection (insurance FAQ already exists)");
    assert.deepEqual(inserted.map((d) => d.kind).sort(), ["kb_update", "objection"]);
    assert.ok(inserted.every((d) => !d.status || d.status === "pending"));
    assert.equal(appended.spreadsheetId, "sheet123");
    assert.equal(appended.values[1], "Sam");
    assert.equal(appended.values[2], "+15125550142");
  });

  it("does nothing for agents without self-learning or a sheet", async () => {
    const out = await runPostCallLearning({ agent: { _id: "x", selfLearning: { enabled: false } }, deps: { extract: async () => { throw new Error("should not run"); } } });
    assert.equal(out.skipped, "disabled");
  });
});

describe("Human sounds and Agents Builder wiring", () => {
  it("collapses stretched spellings and stage directions that Aura-2 misreads", () => {
    assert.equal(styleHumanSounds("Hmmmm yuppp! *laughs* that can workkkk, okayyyy? hehe"), "Hmm yup! Haha, that can work, okay? haha");
    assert.equal(styleHumanSounds("email aaab@gmail.com"), "email aaab@gmail.com");
    assert.doesNotMatch(humanizeForSpeech("Sooo, anddddd we're open"), /ooo|dddd/);
  });

  it("offers the expressive Aura-2 voices in Agents Builder", () => {
    const ids = DEEPGRAM_AURA_VOICES.map((v) => v.id);
    for (const id of ["aura-2-helena-en", "aura-2-andromeda-en", "aura-2-aurora-en", "aura-2-aries-en"]) assert.ok(ids.includes(id), id);
  });

  it("sanitizes FAQ and profile field input", () => {
    const faqs = sanitizeFaqs([{ question: "Q?", answer: "A", source: "evil" }, { question: "", answer: "" }, null]);
    assert.equal(faqs.length, 1);
    assert.equal(faqs[0].source, "manual");
    const fields = sanitizeProfileFields([{ key: "clinic_name", label: "Clinic" }, { key: "bad key!", label: "x" }]);
    assert.deepEqual(fields.map((f) => f.key), ["clinic_name"]);
  });

  it("frontend shows clinic profile, knowledge editor, self-learning card and a gapless player", () => {
    const page = read("frontend/src/otovoice/pages/AgentsPage.jsx");
    assert.match(page, /SelfLearningCard/);
    assert.match(page, /profileFields/);
    assert.match(page, /ClinicKnowledgeEditor/);
    const card = read("frontend/src/otovoice/components/SelfLearningCard.jsx");
    assert.match(card, /Approve &amp; Add to Knowledge Base|Approve & Add to Knowledge Base/);
    assert.match(card, /Dismiss/);
    const client = read("frontend/src/otovoice/engineClient.js");
    assert.match(client, /AudioWorklet|audioWorklet/);
    assert.match(client, /CUSHION_MS/);
    assert.match(client, /FADE_MS/);
  });
});

describe("Groq daily-limit fallback", () => {
  it("parses Groq retry-after text and defaults to the 120b fallback", async () => {
    const m = await import("../src/services/otovoice/providers/llm/streaming.js");
    assert.equal(m.parseRetryAfterMs("Please try again in 14m24.5s."), 864500);
    assert.equal(m.parseRetryAfterMs("no hint"), 60000);
    assert.ok(m.parseRetryAfterMs("try again in 9h") <= 3600000);
    assert.deepEqual(m.llmFallbackModels(), process.env.OTOVOICE_LLM_FALLBACKS ? m.llmFallbackModels() : ["openai/gpt-oss-120b", "qwen/qwen3.8-27b"]);
  });
});

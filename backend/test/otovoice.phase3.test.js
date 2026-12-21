import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  tokenize,
  buildHashEmbedding,
  cosineSimilarity,
  chunkText,
  isSafePublicUrl,
  formatFaqsToText,
  retrieveKnowledgeChunks,
  formatKnowledgeContext,
} from "../src/services/otovoice/knowledge/index.js";

import {
  renderAgentTemplate,
  buildSystemPromptForTurn,
  filterToolsForAgent,
  evaluateFlowTransition,
} from "../src/services/otovoice/flow/engine.js";

import {
  normalizePhone,
  detectTimezoneFromPhone,
  formatCallerMemory,
} from "../src/services/otovoice/memory/contacts.js";

import {
  buildSpeechShapingInstruction,
  stripMarkdownForSpeech,
  pickFillerPhrase,
} from "../src/services/otovoice/speech/shaping.js";

import {
  OTOVOICE_TOOLS,
  executeTool,
} from "../src/services/otovoice/tools/registry.js";

import {
  executeTransferCall,
  executeSendDtmf,
  executeVoicemailAction,
} from "../src/services/otovoice/tools/telephony.js";

import {
  evaluatePostCallQA,
  runScenarioSuite,
} from "../src/services/otovoice/qa/evaluator.js";

describe("OTO Voice Phase 3 — Knowledge Base (RAG)", () => {
  it("chunks text, builds normalized hash embeddings, and ranks relevant chunks via BM25 + cosine", async () => {
    const chunks = chunkText("Pricing is forty nine dollars per month. ".repeat(20), { chunkSize: 200, overlap: 30 });
    assert.ok(chunks.length >= 2);

    const v1 = buildHashEmbedding("dental clinic hours Monday to Friday");
    const v2 = buildHashEmbedding("clinic hours on Monday and Friday");
    const v3 = buildHashEmbedding("quantum physics black hole radiation");
    assert.equal(v1.length, 64);
    assert.ok(cosineSimilarity(v1, v2) > cosineSimilarity(v1, v3));

    const docs = [
      {
        kbId: "kb1",
        sourceTitle: "Pricing FAQ",
        sourceType: "faq",
        text: "Our Enterprise plan costs 199 dollars per month and includes unlimited seats.",
      },
      {
        kbId: "kb1",
        sourceTitle: "Refund Policy",
        sourceType: "txt",
        text: "Refunds are processed within 5 business days for annual subscriptions.",
      },
      {
        kbId: "kb1",
        sourceTitle: "Office Hours",
        sourceType: "url",
        text: "Our support team is available Monday through Friday from 9 AM to 6 PM Eastern.",
      },
    ].map((d) => {
      const toks = tokenize(d.text);
      const tf = {};
      for (const t of toks) tf[t] = (tf[t] || 0) + 1;
      return { ...d, tokens: toks, tokenCount: toks.length, tf, vector: buildHashEmbedding(d.text) };
    });

    const fakeChunkModel = {
      find: () => ({
        limit: () => ({ lean: async () => docs }),
        lean: () => ({ limit: async () => docs }),
      }),
    };

    const hits = await retrieveKnowledgeChunks({
      userId: "u1",
      kbIds: ["kb1"],
      query: "What is your refund policy for subscriptions?",
      topK: 2,
      ChunkModel: fakeChunkModel,
    });
    assert.ok(hits.length >= 1);
    assert.equal(hits[0].sourceTitle, "Refund Policy");

    const ctx = formatKnowledgeContext(hits);
    assert.match(ctx, /Refund Policy/);
    assert.match(ctx, /5 business days/);
  });

  it("validates public URLs and blocks SSRF targets", () => {
    assert.equal(isSafePublicUrl("https://otodial.com/pricing"), true);
    assert.equal(isSafePublicUrl("http://127.0.0.1:8080/admin"), false);
    assert.equal(isSafePublicUrl("http://localhost/secret"), false);
    assert.equal(isSafePublicUrl("http://169.254.169.254/latest/meta-data"), false);
    assert.equal(isSafePublicUrl("http://10.0.0.1/internal"), false);
    assert.equal(isSafePublicUrl("file:///etc/passwd"), false);
  });

  it("formats FAQ pairs cleanly", () => {
    const out = formatFaqsToText([{ question: "Do you offer trials?", answer: "Yes, 14 days free." }]);
    assert.ok(out.includes("Q: Do you offer trials?"));
    assert.ok(out.includes("A: Yes, 14 days free."));
  });
});

describe("OTO Voice Phase 3 — Dual Agent Builder & Flow Engine", () => {
  it("renders all dynamic variables including caller_memory and last_call_summary", () => {
    const rendered = renderAgentTemplate(
      "Hi {{first_name}} from {{company}} ({{timezone}}). Last call: {{last_call_summary}}. Memory: {{caller_memory}}",
      {
        first_name: "Ali",
        company: "Acme",
        timezone: "America/Chicago",
        last_call_summary: "Asked for demo",
        caller_memory: "Prefers mornings",
      }
    );
    assert.ok(rendered.includes("Hi Ali from Acme (America/Chicago)"));
    assert.match(rendered, /Asked for demo/);
    assert.match(rendered, /Prefers mornings/);
  });

  it("runs conversation flow mode with step prompt, tool filtering, and transitions", () => {
    const agent = {
      mode: "conversation_flow",
      systemPrompt: "You are Sarah from Otodial.",
      guardrails: { neverDo: ["Never quote fake discounts"], alwaysDo: ["Always confirm email"] },
      tools: { calendar: true, email: true, transfer: true, dtmf: true },
      flowSteps: [
        {
          id: "greet",
          name: "Greeting",
          instruction: "Greet the caller warmly and ask how to help.",
          transitionCondition: "caller confirms interest",
          allowedTools: ["check_calendar_availability"],
          fallbackPrompt: "Ask them to clarify what they need.",
        },
        {
          id: "book",
          name: "Book Calendar",
          instruction: "Book a calendar slot.",
          transitionCondition: "slot booked",
          allowedTools: ["book_calendar_slot", "send_email_confirmation"],
          fallbackPrompt: "Offer another time.",
        },
      ],
    };

    const built = buildSystemPromptForTurn({
      agent,
      stepIndex: 0,
      variables: { first_name: "Sam" },
      knowledgeContext: "KNOWLEDGE BASE CONTEXT:\nPlans start at $49.",
      callerMemoryText: "Returning VIP caller.",
      timezone: "America/Los_Angeles",
    });

    assert.match(built.systemPrompt, /Greeting/);
    assert.match(built.systemPrompt, /Never quote fake discounts/);
    assert.match(built.systemPrompt, /Always confirm email/);
    assert.match(built.systemPrompt, /Returning VIP caller/);
    assert.ok(built.systemPrompt.includes("Plans start at $49"));

    const step0Tools = filterToolsForAgent(agent, OTOVOICE_TOOLS, 0);
    assert.deepEqual(step0Tools.map((t) => t.function.name), ["check_calendar_availability"]);

    const step1Tools = filterToolsForAgent(agent, OTOVOICE_TOOLS, 1);
    assert.deepEqual(step1Tools.map((t) => t.function.name), ["book_calendar_slot", "send_email_confirmation"]);

    const trans = evaluateFlowTransition({
      agent,
      currentStepIndex: 0,
      userText: "Yes I am interested",
      assistantReply: "Great, let us find a time! [NEXT_STEP]",
      toolCalls: [],
    });
    assert.equal(trans.transitioned, true);
    assert.equal(trans.nextStepIndex, 1);
    assert.equal(trans.cleanReply, "Great, let us find a time!");
  });
});

describe("OTO Voice Phase 3 — Memory, Timezone, Speech Shaping & Telephony Tools", () => {
  it("normalizes phones and detects timezones from area code or country code", () => {
    assert.equal(normalizePhone("(415) 555-1234"), "+14155551234");
    assert.equal(detectTimezoneFromPhone("+14155551234"), "America/Los_Angeles");
    assert.equal(detectTimezoneFromPhone("+12125551234"), "America/New_York");
    assert.equal(detectTimezoneFromPhone("+13125551234"), "America/Chicago");
    assert.equal(detectTimezoneFromPhone("+905321234567"), "Europe/Istanbul");
    assert.equal(detectTimezoneFromPhone("+923001234567"), "Asia/Karachi");
    assert.equal(detectTimezoneFromPhone("+14155551234", { timezone: "Europe/London" }), "Europe/London");

    const memText = formatCallerMemory({
      lastOutcome: "callback",
      summary: "Interested in 5 seats.",
      keyFacts: ["Uses HubSpot"],
      objections: ["Needs CFO sign-off"],
      nextBestAction: "Follow up Tuesday",
    });
    assert.match(memText, /HubSpot/);
    assert.match(memText, /CFO sign-off/);
  });

  it("shapes speech and strips markdown cleanly", () => {
    const inst = buildSpeechShapingInstruction({ maxSentences: 2 });
    assert.match(inst, /markdown/i);
    const clean = stripMarkdownForSpeech("**Hello!** Here is the deal:\n- Save 20%\n- Only $49 today!");
    assert.ok(!clean.includes("**"));
    assert.ok(!clean.includes("- "));
    assert.match(clean, /20 percent/);
    assert.match(clean, /49 dollars/);

    const filler = pickFillerPhrase({ speechShaping: { fillerPhrases: ["One moment please..."] } });
    assert.equal(filler, "One moment please...");
  });

  it("executes transfer_call (cold & warm), send_dtmf, and voicemail actions in mock and live ESL modes", async () => {
    const coldMock = await executeTool("transfer_call", { destination: "+15551234567", mode: "cold" }, { testMode: true });
    assert.equal(coldMock.ok, true);
    assert.equal(coldMock.mode, "mock");

    const eslCmds = [];
    const fakeEsl = async (cmd) => {
      eslCmds.push(cmd);
      if (cmd.startsWith("originate ")) return "+OK rep-uuid-999";
      return "+OK";
    };

    const warmLive = await executeTransferCall({
      destination: "+15551234567",
      mode: "warm",
      context_summary: "Caller wants billing help.",
      fsUuid: "caller-uuid-111",
      eslApi: fakeEsl,
      synthesizeFn: async () => ({ audioBase64: Buffer.from("fake-mp3").toString("base64") }),
      testMode: false,
    });
    assert.equal(warmLive.ok, true);
    assert.equal(warmLive.mode, "live");
    assert.ok(eslCmds.some((c) => c.startsWith("uuid_broadcast caller-uuid-111 tone_stream://")));
    assert.ok(eslCmds.some((c) => c.startsWith("uuid_bridge caller-uuid-111 rep-uuid-999")));

    const badDtmf = await executeSendDtmf({ digits: "abc!", testMode: true });
    assert.equal(badDtmf.ok, false);

    const okDtmf = await executeTool("send_dtmf", { digits: "2#" }, { testMode: false, fsUuid: "u-1", eslApi: fakeEsl });
    assert.equal(okDtmf.ok, true);
    assert.ok(eslCmds.includes("uuid_send_dtmf u-1 2#"));

    const vmHangup = await executeVoicemailAction({ action: "hangup", fsUuid: "u-2", eslApi: fakeEsl, testMode: false });
    assert.equal(vmHangup.ok, true);
    assert.ok(eslCmds.some((c) => c.startsWith("uuid_kill u-2")));
  });
});

describe("OTO Voice Phase 3 — Post-Call QA Rubric & Scenario Test Suite", () => {
  it("evaluates post-call QA rubric in fallback mode without crashing", async () => {
    const qa = await evaluatePostCallQA({
      transcript: [
        { role: "assistant", text: "Hello! Welcome to Otodial. How can I help you today?" },
        { role: "user", text: "I would like to book a demo for tomorrow at 10 AM." },
        { role: "assistant", text: "Sure, I have booked your demo for tomorrow at 10 AM!" },
      ],
      agent: {
        qaRubric: [
          { id: "q1", criterion: "Did the agent greet politely?" },
          { id: "q2", criterion: "Did the agent avoid mentioning competitor X?" },
        ],
      },
      analysis: { outcome: "booked", summary: "Demo booked." },
      apiKey: "",
    });

    assert.ok(["Positive", "Neutral", "Negative"].includes(qa.sentiment));
    assert.equal(qa.goalAchieved, true);
    assert.equal(qa.checklist.length, 2);
  });

  it("runs a multi-scenario suite with KB retrieval and tool execution using zero telephony", async () => {
    const agent = {
      name: "Test Agent",
      mode: "single_prompt",
      systemPrompt: "You are a helpful agent.",
      knowledgeBaseIds: ["kb1"],
      tools: { calendar: true, email: true },
    };

    const res = await runScenarioSuite({
      agent,
      userId: "u1",
      scenarios: [
        {
          id: "s1",
          name: "Book slot",
          userPrompt: "Can you book a slot tomorrow?",
          expectedTools: ["book_calendar_slot"],
          forbiddenPhrases: ["free forever"],
        },
        {
          id: "s2",
          name: "Forbidden phrase check",
          userPrompt: "Tell me a secret",
          forbiddenPhrases: ["banned_word"],
        },
      ],
      retrieveKbFn: async () => [{ sourceTitle: "FAQ", text: "Booking hours are 9 to 5.", score: 0.9 }],
      generateReplyFn: async (msgs) => {
        const last = msgs[msgs.length - 1]?.content || "";
        if (last.includes("book")) {
          return {
            text: "Sure, I booked your appointment for tomorrow.",
            toolCalls: [{ function: { name: "book_calendar_slot", arguments: JSON.stringify({ startDateTime: "2026-12-22T10:00:00Z", endDateTime: "2026-12-22T10:30:00Z" }) } }],
          };
        }
        return { text: "I cannot share banned_word with you.", toolCalls: [] };
      },
      executeToolFn: executeTool,
    });

    assert.equal(res.summary.total, 2);
    assert.equal(res.summary.passed, 1);
    assert.equal(res.summary.failed, 1);
    assert.equal(res.results[0].passed, true);
    assert.equal(res.results[0].kbHits.length, 1);
    assert.equal(res.results[1].passed, false);
  });
});

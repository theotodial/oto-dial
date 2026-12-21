import { generateReply } from "../providers/llm/index.js";
import {
  buildSystemPromptForTurn,
  filterToolsForAgent,
  evaluateFlowTransition,
} from "../flow/engine.js";
import { stripMarkdownForSpeech } from "../speech/shaping.js";
import { OTOVOICE_TOOLS, executeTool } from "../tools/registry.js";
import {
  retrieveKnowledgeChunks,
  formatKnowledgeContext,
} from "../knowledge/index.js";

const DEFAULT_RUBRIC = [
  "Agent greeted politely",
  "Agent stayed concise and helpful",
  "Agent addressed the caller's request",
];

function normalizeRubric(qaRubric) {
  if (!Array.isArray(qaRubric) || qaRubric.length === 0) return DEFAULT_RUBRIC;
  return qaRubric
    .map((item) => (typeof item === "string" ? item : String(item?.criterion || "")).trim())
    .filter(Boolean);
}

function heuristicEvaluate(transcript, rubric, analysis = {}) {
  const agentText = transcript
    .filter((t) => t.role === "agent" || t.role === "assistant")
    .map((t) => t.text || t.content || "")
    .join(" ");
  const userText = transcript
    .filter((t) => t.role === "user")
    .map((t) => t.text || t.content || "")
    .join(" ");

  const checklist = rubric.map((criterion) => {
    const lower = criterion.toLowerCase();
    let passed = false;
    let reason = "No clear evidence in transcript.";

    if (lower.includes("greet")) {
      passed = /hello|hi\b|good (morning|afternoon|evening)|welcome/i.test(agentText);
      reason = passed ? "Agent greeting detected." : "No greeting detected in agent reply.";
    } else if (lower.includes("concise")) {
      passed = agentText.length > 0 && agentText.length < 1200;
      reason = passed ? "Reply length appears concise." : "Reply may be overly long.";
    } else if (lower.includes("avoid")) {
      const m = lower.match(/avoid\s+(?:mentioning\s+)?(.+?)\??$/);
      const target = m ? m[1].trim() : "";
      passed = target ? !agentText.toLowerCase().includes(target) : agentText.length > 0;
      reason = passed ? "Did not violate avoidance criterion." : `Mentioned restricted topic: ${target}`;
    } else {
      passed = agentText.length > 0;
      reason = passed ? "Agent responded to the caller." : "Agent did not respond.";
    }

    return { criterion, passed, reason };
  });

  const score = Math.round(
    (checklist.filter((c) => c.passed).length / Math.max(checklist.length, 1)) * 100
  );
  const outcome = String(analysis?.outcome || "").toLowerCase();
  const goalAchieved = outcome === "booked" || score >= 70;
  let sentiment = "Neutral";
  if (/angry|terrible|refund|cancel|horrible|hate/i.test(userText)) sentiment = "Negative";
  else if (/thank|great|awesome|perfect|book|yes|sure/i.test(userText) || outcome === "booked") sentiment = "Positive";

  return { sentiment, goalAchieved, score, checklist, evaluatedAt: new Date() };
}

export async function evaluatePostCallQA({
  transcript = [],
  agent = null,
  analysis = {},
  apiKey = process.env.NVIDIA_NIM_API_KEY,
  model = process.env.OTOVOICE_NVIDIA_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b",
  fetchImpl = fetch,
} = {}) {
  const rubric = normalizeRubric(agent?.qaRubric);
  if (!apiKey || !Array.isArray(transcript) || transcript.length === 0) {
    return heuristicEvaluate(transcript || [], rubric, analysis);
  }

  try {
    const transcriptText = transcript
      .map((t) => `${t.role || "speaker"}: ${t.text || t.content || ""}`)
      .join("\n");
    const prompt = `Evaluate this phone call transcript against the QA rubric. Return ONLY valid JSON with keys:
- sentiment: "Positive" | "Neutral" | "Negative"
- goalAchieved: boolean
- score: integer 0-100
- checklist: array of { criterion: string, passed: boolean, reason: string }

Rubric criteria:
${rubric.map((c, i) => `${i + 1}. ${c}`).join("\n")}

Transcript:
${transcriptText}`;

    const res = await fetchImpl("https://integrate.api.nvidia.com/v1/chat/completions", {
      method: "POST",
      headers: { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({
        model,
        messages: [{ role: "user", content: prompt }],
        temperature: 0.1,
        stream: false,
      }),
    });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    const raw = data?.choices?.[0]?.message?.content || "{}";
    const cleaned = raw.replace(/```json|```/g, "").trim();
    const parsed = JSON.parse(cleaned);
    const sentiment = ["Positive", "Neutral", "Negative"].includes(parsed.sentiment) ? parsed.sentiment : "Neutral";
    const checklist = Array.isArray(parsed.checklist) && parsed.checklist.length > 0
      ? parsed.checklist.map((item) => ({
          criterion: String(item.criterion || ""),
          passed: Boolean(item.passed),
          reason: String(item.reason || ""),
        }))
      : heuristicEvaluate(transcript, rubric, analysis).checklist;
    const score = Number.isFinite(Number(parsed.score))
      ? Math.max(0, Math.min(100, Math.round(Number(parsed.score))))
      : Math.round((checklist.filter((c) => c.passed).length / Math.max(checklist.length, 1)) * 100);

    return {
      sentiment,
      goalAchieved: Boolean(parsed.goalAchieved),
      score,
      checklist,
      evaluatedAt: new Date(),
    };
  } catch {
    return heuristicEvaluate(transcript, rubric, analysis);
  }
}

export async function runScenarioSuite({
  agent,
  scenarios = [],
  userId,
  variables = {},
  callerMemoryText = "",
  lastCallSummary = "",
  timezone = "America/New_York",
  generateReplyFn = generateReply,
  retrieveKbFn = retrieveKnowledgeChunks,
  executeToolFn = executeTool,
} = {}) {
  const results = [];

  for (const scenario of scenarios) {
    const start = Date.now();
    const transcript = [];
    const executedTools = [];
    let kbHits = [];
    let passed = true;
    const reasons = [];

    try {
      let kbContext = "";
      if (agent?.knowledgeBaseIds?.length > 0 && retrieveKbFn) {
        kbHits = (await retrieveKbFn({
          userId,
          kbIds: agent.knowledgeBaseIds,
          query: scenario.userPrompt || "",
          topK: 3,
        })) || [];
        kbContext = formatKnowledgeContext(kbHits);
      }

      const built = buildSystemPromptForTurn({
        agent,
        stepIndex: 0,
        variables,
        callerMemoryText,
        lastCallSummary,
        timezone,
        knowledgeContext: kbContext,
      });

      const allowedTools = filterToolsForAgent(agent, OTOVOICE_TOOLS, 0);
      const userMsg = String(scenario.userPrompt || "");
      transcript.push({ role: "user", text: userMsg });

      const llmRes = await generateReplyFn(
        [
          { role: "system", content: built.systemPrompt },
          { role: "user", content: userMsg },
        ],
        allowedTools,
        { provider: "groq_gpt_oss_20b" }
      );

      const rawToolCalls = llmRes?.toolCalls || [];
      for (const tc of rawToolCalls) {
        const tcName = tc.function?.name || tc.name;
        let tcArgs = {};
        try {
          tcArgs = typeof tc.function?.arguments === "string"
            ? JSON.parse(tc.function.arguments || "{}")
            : (tc.function?.arguments || {});
        } catch {}
        const result = await executeToolFn(tcName, tcArgs, { testMode: true });
        executedTools.push({ name: tcName, args: tcArgs, mode: result?.mode || "mock", ok: result?.ok !== false });
      }

      const trans = evaluateFlowTransition({
        agent,
        currentStepIndex: 0,
        userText: userMsg,
        assistantReply: llmRes?.text || "",
        toolCalls: rawToolCalls,
      });

      const agentText = agent?.speechShaping?.enabled !== false
        ? stripMarkdownForSpeech(trans.cleanReply)
        : trans.cleanReply;

      transcript.push({ role: "agent", text: agentText });

      if (!agentText.trim()) {
        passed = false;
        reasons.push("Empty agent reply");
      }

      const lowerReply = agentText.toLowerCase();
      for (const phrase of scenario.forbiddenPhrases || []) {
        const cleanPhrase = String(phrase || "").trim();
        if (cleanPhrase && lowerReply.includes(cleanPhrase.toLowerCase())) {
          passed = false;
          reasons.push(`Forbidden phrase found: "${cleanPhrase}"`);
        }
      }

      const expectedTools = (scenario.expectedTools || []).map((t) => String(t || "").trim()).filter(Boolean);
      if (expectedTools.length > 0) {
        const calledNames = executedTools.map((t) => t.name);
        const missing = expectedTools.filter((t) => !calledNames.includes(t));
        if (missing.length > 0) {
          passed = false;
          reasons.push(`Missing expected tools: ${missing.join(", ")}`);
        }
      }

      results.push({
        id: scenario.id || scenario.name,
        name: scenario.name || "Scenario",
        passed,
        reason: passed ? "All checks passed" : reasons.join("; "),
        transcript,
        toolCalls: executedTools,
        kbHits: kbHits.map((h) => ({ sourceTitle: h.sourceTitle, score: h.score })),
        latencyMs: Date.now() - start,
      });
    } catch (err) {
      results.push({
        id: scenario.id || scenario.name,
        name: scenario.name || "Scenario",
        passed: false,
        reason: err.message || "Scenario error",
        transcript,
        toolCalls: executedTools,
        kbHits: [],
        latencyMs: Date.now() - start,
      });
    }
  }

  const passedCount = results.filter((r) => r.passed).length;
  return {
    results,
    summary: {
      total: results.length,
      passed: passedCount,
      failed: results.length - passedCount,
    },
  };
}

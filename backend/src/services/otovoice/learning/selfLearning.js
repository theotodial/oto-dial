import OtoVoiceKbSuggestion from "../../../models/otovoice/OtoVoiceKbSuggestion.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import { renderAgentTemplate } from "../flow/engine.js";
import { resolveSheetConfig, appendSheetRow } from "../connectors/googleSheets.js";
import { normalizeSpokenEmails } from "../speech/emailNormalizer.js";

/**
 * Self-learning loop: after a call, Nemotron (NVIDIA NIM) extracts knowledge gaps and a call record.
 * Suggestions are stored as pending in otovoice_kb_suggestions; the owner approves them into the
 * agent's knowledge base from Agents Builder. Nothing is auto-saved into the live prompt.
 * Missing NVIDIA_NIM_API_KEY -> skipped, never throws.
 */

export const OTODENTAL_TEMPLATE_ID = "otodental-dental-clinic";
export const SHEET_COLUMNS = ["timestamp", "patient_name", "phone", "email", "visit_type", "insurance", "promotion_mentioned", "booked_slot", "summary"];
const NIM_URL = "https://integrate.api.nvidia.com/v1/chat/completions";

export function learningModel() {
  // Same NIM model family as the post-call summary; Nemotron 3 Ultra is used when NIM serves it for the account.
  return process.env.OTOVOICE_LEARNING_MODEL || process.env.OTOVOICE_NVIDIA_MODEL || "nvidia/nemotron-3.5-super-vl-120b-a12b";
}

export function transcriptToText(transcript) {
  return (Array.isArray(transcript) ? transcript : [])
    .map((t) => `${t.role === "assistant" ? "Agent" : t.role === "user" ? "Caller" : t.role || "speaker"}: ${String(t.text || t.content || "").trim()}`)
    .filter((l) => !/:\s*$/.test(l))
    .join("\n");
}

export function buildLearningPrompt({ transcriptText, knowledgeText = "" }) {
  return [
    "You review a phone call between a business's front-desk agent and a caller. Return ONLY one JSON object, no prose, with keys:",
    '- "unanswered_questions": array of short strings, each a question the caller asked that the agent did not clearly answer, hedged on, deferred ("I\'ll have the team confirm"), OR answered with facts that are not in the knowledge below (a guess). Skip anything the agent answered from the knowledge.',
    '- "common_objections": array of short labels for caller concerns or objections (e.g. "price concern", "dental anxiety", "insurance not listed"). Empty if none.',
    '- "suggested_kb_updates": array of {"question": "...", "answer": "..."} drafts the owner could approve: one per unanswered question, written as the business would answer in 1-2 short sentences. If the right fact is unknown, write the answer as a fill-in template using [brackets] for the facts the owner must supply (e.g. "Yes, we offer pediatric dentistry for kids from age [X]."). Never invent prices or policies.',
    '- "call_record": {"patient_name": "", "phone": "", "email": "", "visit_type": "emergency|routine|cosmetic|other|", "insurance": "", "promotion_mentioned": "", "booked_slot": "", "summary": "one sentence"} using only what was said; empty strings when unknown.',
    knowledgeText ? "Knowledge the agent already had (do not suggest these again):\n" + knowledgeText : "",
    "Transcript:\n" + transcriptText,
  ].filter(Boolean).join("\n\n");
}

export function parseJsonLoose(content) {
  const text = String(content || "").replace(/<think>[\s\S]*?<\/think>/gi, "").replace(/```(?:json)?/gi, "").trim();
  try { return JSON.parse(text); } catch {}
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) {
    try { return JSON.parse(text.slice(start, end + 1)); } catch {}
  }
  return null;
}

const str = (v, n = 400) => String(v ?? "").replace(/\s+/g, " ").trim().slice(0, n);
const strList = (v, n = 8) => (Array.isArray(v) ? v : []).map((x) => str(typeof x === "string" ? x : x?.question || x?.label || "", 240)).filter(Boolean).slice(0, n);

export function normalizeLearning(parsed) {
  const p = parsed && typeof parsed === "object" ? parsed : {};
  const updates = (Array.isArray(p.suggested_kb_updates) ? p.suggested_kb_updates : [])
    .map((u) => ({ question: str(u?.question || u?.q, 300), answer: str(u?.answer || u?.a, 700) }))
    .filter((u) => u.question && u.answer && u.answer.split(/\s+/).length >= 4)
    .slice(0, 6);
  const rec = p.call_record && typeof p.call_record === "object" ? p.call_record : {};
  const call_record = {};
  for (const k of SHEET_COLUMNS.filter((c) => c !== "timestamp")) call_record[k] = str(rec[k], k === "summary" ? 400 : 160);
  if (call_record.email) call_record.email = normalizeSpokenEmails(call_record.email).replace(/\s+/g, "");
  return {
    unanswered_questions: strList(p.unanswered_questions),
    common_objections: strList(p.common_objections),
    suggested_kb_updates: updates,
    call_record,
  };
}

export function normQuestion(q) {
  return String(q || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/)
    .filter((w) => w.length > 2 && !["the", "you", "your", "can", "does", "and", "for", "are", "what", "how", "have", "with", "about", "any", "there", "this"].includes(w));
}

export function isDuplicateQuestion(q, existing = []) {
  const a = new Set(normQuestion(q));
  if (!a.size) return true;
  return existing.some((e) => {
    const b = new Set(normQuestion(e));
    if (!b.size) return false;
    let inter = 0;
    for (const w of a) if (b.has(w)) inter++;
    return inter / Math.min(a.size, b.size) >= 0.75;
  });
}

export async function extractCallLearning({ transcript, agent, apiKey, model, fetchImpl = globalThis.fetch, timeoutMs = 90000 } = {}) {
  const key = apiKey ?? process.env.NVIDIA_NIM_API_KEY;
  if (!key) return { skipped: "missing_key" };
  const transcriptText = transcriptToText(transcript);
  if (!/Caller:/.test(transcriptText)) return { skipped: "no_caller_speech" };
  const vars = agent?.variableDefaults || {};
  const knowledgeText = (agent?.faqs || []).map((f) => "- Q: " + renderAgentTemplate(f.question || "", vars) + " A: " + renderAgentTemplate(f.answer || "", vars)).join("\n").slice(0, 5000);
  const call = (m) => fetchImpl(NIM_URL, {
    method: "POST",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify({
      model: m,
      messages: [
        { role: "system", content: "You are a precise call analyst. Output strict JSON only." },
        { role: "user", content: buildLearningPrompt({ transcriptText, knowledgeText }) },
      ],
      temperature: 0.2,
      max_tokens: 1800,
      stream: false,
      chat_template_kwargs: { enable_thinking: false },
    }),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const primary = model || learningModel();
  let res = await call(primary);
  if (res.status === 404 && primary !== "nvidia/nemotron-3.5-super-vl-120b-a12b") res = await call("nvidia/nemotron-3.5-super-vl-120b-a12b");
  if (!res.ok) return { skipped: "nim_http_" + res.status };
  const data = await res.json();
  const parsed = parseJsonLoose(data?.choices?.[0]?.message?.content);
  if (!parsed) return { skipped: "unparseable" };
  return { learning: normalizeLearning(parsed) };
}

export async function saveLearningSuggestions({ userId, agent, callId = null, learning, SuggestionModel = OtoVoiceKbSuggestion }) {
  if (!learning || !agent?._id) return [];
  const pending = await SuggestionModel.find({ userId, agentId: agent._id, status: { $in: ["pending", "approved"] } }).select("question kind").lean();
  const known = [...(agent.faqs || []).map((f) => f.question), ...pending.map((p) => p.question)];
  const docs = [];
  for (const u of learning.suggested_kb_updates) {
    if (isDuplicateQuestion(u.question, known)) continue;
    known.push(u.question);
    docs.push({ userId, agentId: agent._id, callId, kind: "kb_update", question: u.question, answer: u.answer });
  }
  const pendingObjections = pending.filter((p) => p.kind === "objection").map((p) => p.question.toLowerCase());
  for (const o of learning.common_objections) {
    if (pendingObjections.includes(o.toLowerCase())) continue;
    pendingObjections.push(o.toLowerCase());
    docs.push({ userId, agentId: agent._id, callId, kind: "objection", question: o, answer: "" });
  }
  if (!docs.length) return [];
  return SuggestionModel.insertMany(docs);
}

export function buildOutcomeRow(callRecord = {}, { ts = new Date(), phone = "", summary = "" } = {}) {
  const r = { ...callRecord, timestamp: ts.toISOString(), phone: callRecord.phone || phone || "", summary: callRecord.summary || summary || "" };
  return SHEET_COLUMNS.map((c) => String(r[c] ?? ""));
}

export function selfLearningEnabled(agent) {
  return Boolean(agent?.selfLearning?.enabled);
}

export function isOtoDental(agent) {
  return agent?.templateId === OTODENTAL_TEMPLATE_ID;
}

/** One Nemotron call per finished call: suggestions + (OtoDental) the call-outcome sheet row. Never throws. */
export async function runPostCallLearning({ userId, agent, callId = null, transcript = [], analysis = {}, integration = null, callerPhone = "", deps = {} } = {}) {
  const out = { suggestions: 0, sheet: null, skipped: null };
  try {
    const wantsSheet = isOtoDental(agent);
    const sheetCfg = wantsSheet ? resolveSheetConfig(agent, integration) : null;
    const canAppend = Boolean(sheetCfg?.appendEnabled && sheetCfg?.spreadsheetId);
    if (!selfLearningEnabled(agent) && !canAppend) return { ...out, skipped: "disabled" };
    const extracted = await (deps.extract || extractCallLearning)({ transcript, agent });
    if (extracted.skipped) out.skipped = extracted.skipped;
    const learning = extracted.learning;
    if (learning && selfLearningEnabled(agent)) {
      const saved = await saveLearningSuggestions({ userId, agent, callId, learning, SuggestionModel: deps.SuggestionModel || OtoVoiceKbSuggestion });
      out.suggestions = saved.length;
      if (callId) {
        await (deps.CallModel || OtoVoiceCall).updateOne({ _id: callId }, { $set: { selfLearning: { unansweredQuestions: learning.unanswered_questions, commonObjections: learning.common_objections, suggestedKbUpdates: learning.suggested_kb_updates.length, at: new Date() } } }).catch(() => {});
      }
    }
    if (canAppend) {
      const values = buildOutcomeRow(learning?.call_record || {}, { phone: callerPhone, summary: analysis?.summary || "" });
      out.sheet = await (deps.appendRow || appendSheetRow)({ spreadsheetId: sheetCfg.spreadsheetId, range: sheetCfg.range || "Sheet1", integration, values }).catch((e) => ({ ok: false, error: e.message }));
    }
  } catch (err) {
    out.skipped = "error:" + String(err?.message || err).slice(0, 80);
  }
  if (out.suggestions || out.sheet || (out.skipped && out.skipped !== "disabled")) {
    console.log("[OtoVoice Learning] agent=" + (agent?._id || "") + " suggestions=" + out.suggestions + " sheet=" + (out.sheet ? (out.sheet.ok ? "ok" : out.sheet.reason || "fail") : "none") + (out.skipped ? " skipped=" + out.skipped : ""));
  }
  return out;
}

import { buildSpeechShapingInstruction } from "../speech/shaping.js";
import { buildCallDateContext } from "../tools/registry.js";

const TOOL_MAP = {
  calendar: ['check_calendar_availability', 'book_calendar_slot', 'reschedule_calendar_slot', 'check_available_slots', 'book_appointment'],
  email: ['send_email_confirmation'],
  sheets: ['lookup_sheet_data'],
  transfer: ['transfer_call', 'transfer_to_human'],
  dtmf: ['send_dtmf'],
};

export function buildHumanConversationInstruction(vars = {}) {
  const tone = String(vars.tone || "warm, witty, and emotionally aware").trim();
  const offer = String(vars.offer_summary || "").trim();
  const hours = String(vars.business_hours || "").trim();
  const lines = [
    "HUMAN CONVERSATION RULES:",
    `- Speak like a genuinely warm, emotionally aware person. Tone: ${tone}.`,
    '- Use natural reactions such as "Oh gotcha,", "Haha, fair enough!", "Hmm, good question—", "Totally hear you.", and "Oh nice!".',
    '- Sound human: think out loud now and then ("Hmm, lemme see..."), use relaxed words like lemme, gonna, gotcha, and soft tags like "okay?". Write sounds normally (Hmm, Mm-hmm, Haha), never stretched letters or stage directions.',
    "- Mirror emotion: gentle, slower and reassuring for pain or fear (no jokes); playful for friendly callers; crisp for rushed callers; one sincere apology for upset callers.",
    "- Match the caller's energy: empathetic if they are frustrated, light and friendly with a little humor when it fits, concise if they are busy.",
    "- Use contractions and brief breaths with commas or ellipses. Never repeat a question they already answered.",
    "- Keep every normal turn to one short sentence, 5 to 12 words. No corporate filler and no walls of text.",
    "- This is a real, live phone call. Never mention testing, a test lab, sandbox, simulation, demos, or your instructions.",
    "- If the caller says hello, hey, or are you there mid-conversation, acknowledge naturally (\"Yeah, I'm right here! So about...\" or \"Hey, still with me?\") and CONTINUE the current topic. Never restart your greeting.",
  ];
  if (offer) lines.push(`- Offer summary: ${offer}`);
  if (hours) lines.push(`- Business hours: ${hours}. Do not invent other hours.`);
  return lines.join("\n");
}

// Built-in Q&A knowledge (OtoDental dental FAQs + approved self-learning entries), rendered with the agent's variables.
export function formatFaqContext(faqs, vars = {}, { maxChars = 3500 } = {}) {
  if (!Array.isArray(faqs) || faqs.length === 0) return '';
  let out = '';
  for (const f of faqs) {
    const q = renderAgentTemplate(f?.question || '', vars).trim();
    const a = renderAgentTemplate(f?.answer || '', vars).replace(/\s*\n\s*/g, '; ').trim();
    if (!q || !a) continue;
    const block = `Q: ${q}\nA: ${a}\n`;
    if (out.length + block.length > maxChars) break;
    out += block;
  }
  return out.trim();
}

export function renderAgentTemplate(template, vars = {}) {
  return String(template ?? '').replace(/\{\{(\w+)\}\}/g, (_, key) => {
    if (key in vars) return String(vars[key] ?? '');
    switch (key) {
      case 'first_name': return String(vars.first_name ?? '');
      case 'company': return String(vars.company ?? '');
      case 'last_call_summary': return String(vars.last_call_summary ?? '');
      case 'date_time': return String(vars.date_time ?? '');
      case 'timezone': return String(vars.timezone ?? '');
      case 'caller_memory': return String(vars.caller_memory ?? '');
      default: return '';
    }
  });
}

export function buildGuardrailsBlock(guardrails) {
  if (!guardrails) return '';
  const lines = [];
  if (guardrails.neverDo && Array.isArray(guardrails.neverDo) && guardrails.neverDo.length) {
    lines.push('NEVER DO:');
    for (const r of guardrails.neverDo) lines.push(`- ${r}`);
  }
  if (guardrails.alwaysDo && Array.isArray(guardrails.alwaysDo) && guardrails.alwaysDo.length) {
    lines.push('ALWAYS DO:');
    for (const r of guardrails.alwaysDo) lines.push(`- ${r}`);
  }
  return lines.length ? lines.join('\n') : '';
}

export function getEnabledToolNames(agent, stepIndex = null) {
  const flowSteps = agent?.flowSteps;
  const isFlow = agent?.mode === 'conversation_flow' && Array.isArray(flowSteps) && flowSteps.length > 0;
  if (isFlow) {
    const idx = stepIndex == null ? 0 : stepIndex;
    const step = flowSteps[idx];
    if (step && Array.isArray(step.allowedTools) && step.allowedTools.length > 0) {
      return [...step.allowedTools];
    }
  }
  const names = [];
  const tools = agent?.tools || {};
  for (const [key, mapped] of Object.entries(TOOL_MAP)) {
    if (tools[key]) names.push(...mapped);
  }
  return names;
}

export function filterToolsForAgent(agent, allTools, stepIndex = null) {
  const enabled = new Set(getEnabledToolNames(agent, stepIndex));
  return (allTools || []).filter((t) => {
    const name = t && t.function ? t.function.name : (t.name || t);
    return enabled.has(name);
  });
}

export function buildSystemPromptForTurn({
  agent,
  stepIndex = 0,
  variables = {},
  knowledgeContext = "",
  callerMemoryText = "",
  lastCallSummary = "",
  timezone = "America/New_York",
  calendarContext = "",
  sheetContext = "",
  flowAsGuide = false,
  liveDataNote = "",
  compact = false,
} = {}) {
  const dateCtx = buildCallDateContext(timezone);
  const defaults = agent?.variableDefaults && typeof agent.variableDefaults === 'object' ? agent.variableDefaults : {};
  const renderedVars = {
    ...defaults,
    ...variables,
    company: variables.company || defaults.company_name || defaults.company || '',
    company_name: variables.company_name || defaults.company_name || variables.clinic_name || defaults.clinic_name || variables.company || defaults.company || '',
    agent_name: variables.agent_name || defaults.agent_name || agent?.name || '',
    offer_summary: variables.offer_summary || defaults.offer_summary || '',
    business_hours: variables.business_hours || defaults.business_hours || '',
    tone: variables.tone || defaults.tone || 'warm, witty, and emotionally aware',
    date_time: dateCtx.date_time,
    timezone: dateCtx.timezone,
    caller_memory: callerMemoryText,
    last_call_summary: lastCallSummary,
  };

  let currentStep = null;
  let totalSteps = 0;
  const flowSteps = agent?.flowSteps;
  const isFlow = !flowAsGuide && Array.isArray(flowSteps) && flowSteps.length > 0;
  if (isFlow) {
    totalSteps = flowSteps.length;
    const idx = Math.max(0, Math.min(stepIndex, totalSteps - 1));
    currentStep = flowSteps[idx];
    stepIndex = idx;
  }

  let prompt = '';
  const renderedSystem = renderAgentTemplate(agent?.systemPrompt || '', renderedVars).trim();
  if (renderedSystem) prompt += renderedSystem + '\n';

  if (isFlow) {
    const step = currentStep || {};
    const nextStep = flowSteps[stepIndex + 1];
    prompt += `\nYou are a voice AI agent on a phone call. Follow the conversation flow step by step.\n`;
    if (agent.persona) prompt += `Persona: ${agent.persona}\n`;
    prompt += `Current step: Step ${stepIndex + 1} of ${totalSteps}.\n`;
    prompt += `Step name: ${step.name || 'Unnamed'}\n`;
    prompt += `Instruction: ${renderAgentTemplate(step.instruction || '', renderedVars)}\n`;
    if (step.transitionCondition) prompt += `Transition condition: ${step.transitionCondition}\n`;
    if (step.fallbackPrompt) prompt += `Fallback: ${renderAgentTemplate(step.fallbackPrompt || '', renderedVars)}\n`;
    if (nextStep) prompt += `Next step: ${nextStep.name || 'Unnamed'}\n`;
    prompt += 'Ask one question at a time. When the transition condition is met, include the exact tag [NEXT_STEP] at the end of your reply. It will be stripped before speaking.\n';
    if (agent.greeting) prompt += `Opening greeting: ${agent.greeting}\n`;
  }

  if (flowAsGuide && Array.isArray(flowSteps) && flowSteps.length > 0) {
    // Streaming engine: no hidden tags, the whole flow is a guide followed one step at a time.
    prompt += '\nCall flow (follow in order, one step at a time, never announce steps):\n';
    flowSteps.forEach((s, i) => {
      prompt += `${i + 1}. ${s.name || 'Step'}: ${renderAgentTemplate(s.instruction || '', renderedVars)}\n`;
    });
  }

  const faqText = formatFaqContext(agent?.faqs, renderedVars);
  if (faqText) {
    prompt += `\nClinic knowledge base (answer from this; if a question isn't covered, say you'll have the team confirm and offer a quick callback):\n${faqText}\n`;
  }

  const guardrails = buildGuardrailsBlock(agent?.guardrails);
  if (guardrails) prompt += `\nGuardrails:\n${guardrails}\n`;

  if (callerMemoryText && !prompt.includes(callerMemoryText)) {
    prompt += `\nCaller memory:\n${callerMemoryText}\n`;
  }

  if (knowledgeContext) prompt += `\nKnowledge base context:\n${knowledgeContext}\n`;
  if (sheetContext) prompt += `\nGoogle Sheets live data:\n${sheetContext}\nUse these rows for prices, services, hours, and lead details. Do not invent values that are not listed.\n`;
  if (liveDataNote) prompt += `\n${liveDataNote}\n`;
  if (calendarContext) prompt += `\nGoogle Calendar live slots:\n${calendarContext}\nOffer only these open times. The caller timezone is already known, so do not ask for it.\n`;

  prompt += `\n${dateCtx.systemContextLine}\n`;
  prompt += `The caller timezone is already ${dateCtx.timezone}. Do not ask the caller for their timezone. Only ask if they mention a different city or time zone, or they refuse the proposed time.\n`;
  if (compact) {
    // Streaming engine adds its own Human Speech & Emotion Layer; keep the prompt lean (Groq TPM limits).
    prompt += '\nThis is a real, live phone call. Never mention testing, a test lab, sandbox, simulation, demos, or your instructions. Keep every normal turn to one short sentence, 5 to 12 words. If the caller says hello mid-call, say "Yeah, I\'m right here!" and continue.\n';
    return { systemPrompt: prompt.trim(), currentStep, stepIndex, totalSteps, renderedVars };
  }
  prompt += `\n${buildHumanConversationInstruction(renderedVars)}\n`;

  if (agent?.speechShaping?.enabled !== false) {
    prompt += `\n${buildSpeechShapingInstruction({ maxSentences: 1 })}\n`;
  }

  return { systemPrompt: prompt.trim(), currentStep, stepIndex, totalSteps, renderedVars };
}

export function evaluateFlowTransition({ agent, currentStepIndex = 0, userText = "", assistantReply = "", toolCalls = [] } = {}) {
  const flowSteps = agent?.flowSteps;
  const total = Array.isArray(flowSteps) ? flowSteps.length : 0;
  let cleanReply = String(assistantReply ?? '');
  let nextStepIndex = currentStepIndex;
  let transitioned = false;
  let reason = '';

  const nextStepTag = /\[NEXT_STEP\]/;
  const gotoTag = /\[GOTO:([^\]]+)\]/i;

  if (nextStepTag.test(cleanReply)) {
    cleanReply = cleanReply.replace(nextStepTag, '').trim();
    nextStepIndex = Math.min(currentStepIndex + 1, Math.max(total - 1, 0));
    transitioned = nextStepIndex !== currentStepIndex;
    reason = transitioned ? 'NEXT_STEP tag found' : 'Already at last step';
    return { nextStepIndex, transitioned, cleanReply, reason };
  }

  const gotoMatch = cleanReply.match(gotoTag);
  if (gotoMatch) {
    cleanReply = cleanReply.replace(gotoTag, '').trim();
    const target = gotoMatch[1].trim();
    const idx = Array.isArray(flowSteps)
      ? flowSteps.findIndex((s) => String(s.id || s.name || '').toLowerCase() === target.toLowerCase())
      : -1;
    if (idx >= 0) {
      nextStepIndex = idx;
      transitioned = true;
      reason = `GOTO tag: ${target}`;
    } else {
      reason = `GOTO target not found: ${target}`;
    }
    return { nextStepIndex, transitioned, cleanReply, reason };
  }

  const currentStep = flowSteps?.[currentStepIndex];
  const condition = currentStep?.transitionCondition || '';
  if (condition) {
    const textBlob = (userText + ' ' + toolCalls.map((tc) => tc.function?.name || tc.name || String(tc)).join(' ')).toLowerCase();
    const keywords = condition.toLowerCase().split(/\s+/).filter((w) => w.length > 2);
    const matched = keywords.some((k) => textBlob.includes(k));
    if (matched) {
      nextStepIndex = Math.min(currentStepIndex + 1, Math.max(total - 1, 0));
      transitioned = nextStepIndex !== currentStepIndex;
      reason = transitioned ? `Transition condition matched: ${condition}` : 'Already at last step';
    } else {
      reason = 'No transition condition matched';
    }
  } else {
    reason = 'No transition condition defined';
  }

  return { nextStepIndex, transitioned, cleanReply, reason };
}

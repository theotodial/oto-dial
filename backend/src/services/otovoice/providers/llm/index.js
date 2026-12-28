import { groqFetchWithRotation } from '../groqKeys.js';
const NOW = () => Date.now();

function _sandboxReply(messages, tools = []) {
  const last = messages[messages.length - 1];
  const userText = (last && last.role === 'user' ? String(last.content ?? '') : '').toLowerCase();
  const wantsCalendar = /calendar|schedule|appointment|availability|book|booking|slot/.test(userText);
  const wantsEmail = /email|send.*email|confirmation|receipt/.test(userText);

  const toolCalls = [];
  if (wantsCalendar && tools.includes('check_calendar_availability')) {
    toolCalls.push({
      id: `call_sandbox_${NOW()}`,
      type: 'function',
      function: { name: 'check_calendar_availability', arguments: JSON.stringify({ date_time: 'tomorrow', timezone: 'UTC' }) }
    });
  }
  if (wantsCalendar && /book|slot/.test(userText) && tools.includes('book_calendar_slot')) {
    toolCalls.push({
      id: `call_sandbox_${NOW() + 1}`,
      type: 'function',
      function: { name: 'book_calendar_slot', arguments: JSON.stringify({ date_time: 'tomorrow 10:00', timezone: 'UTC' }) }
    });
  }
  if (wantsEmail && tools.includes('send_email_confirmation')) {
    toolCalls.push({
      id: `call_sandbox_${NOW() + 2}`,
      type: 'function',
      function: { name: 'send_email_confirmation', arguments: JSON.stringify({ to: 'customer@example.com', subject: 'Booking Confirmation', body: 'Your appointment is confirmed.' }) }
    });
  }

  // Stays in character: never mention sandbox/mock/keys to the caller (warning field carries the reason).
  let text;
  if (wantsCalendar) text = "Sure, let me check what times we've got open.";
  else if (wantsEmail) text = "Got it, I'll make sure that confirmation goes out.";
  else text = "Sorry, you cut out for a sec, could you say that again?";

  return { text, toolCalls };
}

async function _httpJson(url, headers, body) {
  const doFetch = (h) => fetch(url, { method: 'POST', headers: h, body: JSON.stringify(body) });
  const isGroq = String(url).includes('api.groq.com');
  const explicitKey = String(headers.Authorization || '').replace(/^Bearer\s+/, '');
  const res = isGroq
    ? await groqFetchWithRotation((key) => doFetch({ ...headers, Authorization: 'Bearer ' + key }), { explicitKey, model: body.model })
    : await doFetch(headers);
  if (!res.ok) throw new Error(`HTTP ${res.status}: ${(await res.text().catch(() => '')).slice(0, 200)}`);
  return res.json();
}

export async function generateReply(messages, tools = [], opts = {}) {
  const start = NOW();
  const provider = opts.provider || 'groq_gpt_oss_20b';
  let model = opts.model;
  let apiKey = opts.apiKey;
  let url;
  let mock = false;
  let warning = '';

  try {
    if (provider === 'groq_gpt_oss_20b') {
      model = model || 'openai/gpt-oss-20b';
      apiKey = apiKey || process.env.GROQ_API_KEY;
      url = 'https://api.groq.com/openai/v1/chat/completions';
    } else if (provider === 'nvidia_nemotron_3_ultra') {
      model = model || process.env.OTOVOICE_NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
      apiKey = apiKey || process.env.NVIDIA_NIM_API_KEY;
      url = 'https://integrate.api.nvidia.com/v1/chat/completions';
    } else if (provider === 'custom_openai_compatible') {
      model = model || 'custom';
      // The server's own custom key only ever goes to the server's own configured base URL.
      const envBase = String(process.env.OTOVOICE_CUSTOM_OPENAI_BASE_URL || '').trim();
      url = opts.baseUrl || envBase;
      if (!apiKey && envBase && url === envBase) apiKey = process.env.OTOVOICE_CUSTOM_OPENAI_API_KEY;
    } else {
      throw new Error(`Unknown LLM provider: ${provider}`);
    }

    if (!apiKey) {
      mock = true;
      warning = `Missing API key for provider ${provider}. Using sandbox reply.`;
      const sandbox = _sandboxReply(messages, tools);
      return { ...sandbox, provider, model, mock, warning, ttftMs: NOW() - start, totalMs: NOW() - start };
    }

    const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    const body = { model, messages, temperature: opts.temperature ?? 0.6, stream: false, max_tokens: opts.maxTokens ?? 120 };
    if (provider === 'groq_gpt_oss_20b') {
      body.reasoning_effort = opts.reasoningEffort || 'low';
      body.include_reasoning = false;
    }
    if (tools && tools.length) {
      body.tools = tools;
      body.tool_choice = 'auto';
    }

    const data = await _httpJson(url, headers, body);
    const choice = data.choices?.[0]?.message || {};
    const text = choice.content || '';
    const toolCalls = (choice.tool_calls || []).map((tc) => ({
      id: tc.id,
      type: tc.type || 'function',
      function: { name: tc.function?.name, arguments: tc.function?.arguments ?? '{}' }
    }));

    return { text, toolCalls, provider, model, mock: false, warning, ttftMs: NOW() - start, totalMs: NOW() - start };
  } catch (err) {
    mock = true;
    warning = warning || `LLM request failed: ${err.message}. Using sandbox reply.`;
    const sandbox = _sandboxReply(messages, tools);
    return { ...sandbox, provider, model: model || 'sandbox', mock, warning, ttftMs: NOW() - start, totalMs: NOW() - start };
  }
}

function transcriptText0(transcript) {
  if (Array.isArray(transcript)) return transcript.map((t) => (t && typeof t === 'object' ? (t.role || "speaker") + ": " + (t.text || t.content || "") : String(t ?? ""))).join("\n");
  return typeof transcript === 'string' ? transcript : '';
}

function _coerceActionItems(value) {
  if (!Array.isArray(value)) return [];
  return value
    .map((item) => (item && typeof item === 'object' ? String(item.text ?? item.item ?? JSON.stringify(item)) : String(item ?? '')).trim())
    .filter((item) => item.length > 0);
}

function _normalizeEmailDraft(value) {
  if (value === null || value === undefined) {
    return { to: '', subject: '', body: '' };
  }
  if (typeof value === 'string') {
    return { to: '', subject: '', body: value };
  }
  if (typeof value === 'object') {
    return {
      to: String(value.to ?? ''),
      subject: String(value.subject ?? ''),
      body: String(value.body ?? ''),
    };
  }
  return { to: '', subject: '', body: String(value ?? '') };
}

// Custom post-call extraction fields (Retell-style): boolean | text | number | selector.
export function sanitizeAnalysisFields(list) {
  return (Array.isArray(list) ? list : [])
    .filter((f) => f && /^[a-z][a-z0-9_]{0,39}$/.test(String(f.key || '')))
    .slice(0, 15)
    .map((f) => ({
      key: String(f.key),
      label: String(f.label || f.key).slice(0, 60),
      type: ['boolean', 'text', 'number', 'selector'].includes(f.type) ? f.type : 'text',
      description: String(f.description || '').slice(0, 240),
      options: (Array.isArray(f.options) ? f.options : []).map((o) => String(o).trim().slice(0, 40)).filter(Boolean).slice(0, 12),
    }))
    .filter((f) => f.type !== 'selector' || f.options.length >= 2);
}

export function coerceExtracted(raw, fields) {
  if (!fields?.length) return undefined;
  const src = raw && typeof raw === 'object' ? raw : {};
  const out = {};
  for (const f of fields) {
    const v = src[f.key];
    if (v === null || v === undefined || v === '') { out[f.key] = null; continue; }
    if (f.type === 'boolean') out[f.key] = v === true || /^(true|yes)$/i.test(String(v)) ? true : v === false || /^(false|no)$/i.test(String(v)) ? false : null;
    else if (f.type === 'number') { const n = Number(String(v).replace(/[^0-9.-]/g, '')); out[f.key] = Number.isFinite(n) ? n : null; }
    else if (f.type === 'selector') out[f.key] = f.options.find((o) => o.toLowerCase() === String(v).toLowerCase()) || null;
    else out[f.key] = String(v).slice(0, 500);
  }
  return out;
}

export async function analyzePostCall(transcript, opts = {}) {
  const start = NOW();
  const provider = opts.provider || 'nvidia_nemotron_3_ultra';
  let model = opts.model;
  let apiKey = opts.apiKey;
  let url;
  let mock = false;
  let warning = '';

  const fallback = () => {
    const summary = transcriptText0(transcript).slice(0, 400) || 'No transcript available.';
    return {
      summary,
      outcome: 'failed',
      outcomeJson: {},
      actionItems: [],
      emailDraft: { to: '', subject: 'Follow-up', body: `Thank you for your call. Summary: ${summary}` },
      mock: true,
      warning: warning || 'Post-call analysis ran in sandbox mode.',
      provider,
      model: model || 'sandbox',
      totalMs: NOW() - start
    };
  };

  try {
    if (provider === 'nvidia_nemotron_3_ultra') {
      model = model || process.env.OTOVOICE_NVIDIA_MODEL || 'nvidia/nemotron-3.5-super-vl-120b-a12b';
      apiKey = apiKey || process.env.NVIDIA_NIM_API_KEY;
      url = 'https://integrate.api.nvidia.com/v1/chat/completions';
    } else if (provider === 'groq_gpt_oss_120b') {
      model = model || 'openai/gpt-oss-120b';
      apiKey = apiKey || process.env.GROQ_API_KEY;
      url = 'https://api.groq.com/openai/v1/chat/completions';
    } else {
      throw new Error(`Unknown analysis provider: ${provider}`);
    }

    if (!apiKey) return fallback();

    const transcriptText = Array.isArray(transcript) ? transcript.map((t) => `${t.role || "speaker"}: ${t.text || t.content || ""}`).join("\n") : String(transcript || "");
    const fields = sanitizeAnalysisFields(opts.fields);
    const fieldSpec = fields.length
      ? ` Also return "extracted": an object with exactly these keys (use null when the call never covered it, never guess): ${fields.map((f) => `${f.key} (${f.type}${f.type === 'selector' ? ': one of ' + f.options.join(' | ') : ''}) = ${f.description || f.label}`).join('; ')}.`
      : '';
    const systemPrompt = `You are a post-call analysis engine. Return ONLY valid JSON with keys: summary, outcome (one of booked, callback, not_interested, voicemail, failed), actionItems (array of short strings), outcomeJson, emailDraft {to, subject, body}.${fieldSpec} Analyze this transcript: ${transcriptText}`;
    const headers = { Authorization: `Bearer ${apiKey}`, 'Content-Type': 'application/json' };
    const body = { model, messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: transcriptText }], temperature: 0.2, stream: false };

    const data = await _httpJson(url, headers, body);
    const content = data.choices?.[0]?.message?.content || '{}';
    let parsed;
    try {
      parsed = JSON.parse(content);
    } catch {
      parsed = JSON.parse(content.replace(/```json|```/g, '').trim()) || {};
    }

    return {
      summary: typeof parsed.summary === 'string' ? parsed.summary : (parsed.summary ? JSON.stringify(parsed.summary) : ''),
      outcome: parsed.outcome || 'unknown',
      outcomeJson: parsed.outcomeJson || {},
      actionItems: _coerceActionItems(parsed.actionItems),
      emailDraft: _normalizeEmailDraft(parsed.emailDraft),
      extracted: coerceExtracted(parsed.extracted, fields),
      mock: false,
      warning,
      provider,
      model,
      totalMs: NOW() - start
    };
  } catch (err) {
    warning = warning || `Post-call analysis failed: ${err.message}.`;
    return fallback();
  }
}

export function renderPromptTemplate(template, vars = {}) {
  return String(template)
    .replace(/\{\{first_name\}\}/g, vars.first_name ?? '')
    .replace(/\{\{company\}\}/g, vars.company ?? '')
    .replace(/\{\{date_time\}\}/g, vars.date_time ?? '')
    .replace(/\{\{timezone\}\}/g, vars.timezone ?? '');
}

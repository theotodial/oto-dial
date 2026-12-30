/**
 * Per-agent compliance controls for regulated industries (healthcare, collections, insurance, finance):
 *  - required disclosure (e.g. FDCPA "mini-Miranda"), at the greeting or right after identity verification
 *  - call-recording / AI notice in the greeting
 *  - identity verification before any account details
 *  - PII redaction (card numbers, SSNs, account numbers, dates of birth) in stored transcripts, summaries, webhooks
 *  - transcript retention window (purged after N days)
 */

const clip = (v, n) => String(v ?? "").trim().slice(0, n);

export const DEFAULT_COMPLIANCE = Object.freeze({
  redactPii: false,
  retentionDays: 0,
  disclosure: "",
  disclosureTiming: "greeting",
  recordingNotice: false,
  verifyIdentity: false,
  verificationFields: [],
  keypadPin: false,
});

export function normalizeCompliance(input) {
  const c = input && typeof input === "object" ? input : {};
  const days = Number(c.retentionDays);
  return {
    redactPii: Boolean(c.redactPii),
    retentionDays: [0, 7, 30, 90, 180, 365].includes(days) ? days : 0,
    disclosure: clip(c.disclosure, 500),
    disclosureTiming: c.disclosureTiming === "after_verification" ? "after_verification" : "greeting",
    recordingNotice: Boolean(c.recordingNotice),
    verifyIdentity: Boolean(c.verifyIdentity),
    verificationFields: (Array.isArray(c.verificationFields) ? c.verificationFields : String(c.verificationFields || "").split(","))
      .map((f) => clip(f, 60)).filter(Boolean).slice(0, 4),
    keypadPin: Boolean(c.verifyIdentity) && Boolean(c.keypadPin),
  };
}

export const RECORDING_NOTICE = "This call may be recorded for quality, and you're speaking with an AI assistant.";

/** Mutates an engine session config (greeting + system prompt). Used by Test Lab and phone calls alike. */
export function applyComplianceToSession(cfg, agent) {
  const c = normalizeCompliance(agent?.compliance);
  const lines = [];
  let greeting = String(cfg.greeting || "");
  if (c.recordingNotice) greeting = RECORDING_NOTICE + " " + greeting;
  if (c.verifyIdentity) {
    const what = c.verificationFields.length ? c.verificationFields.join(", ") : "full name and date of birth";
    const verifyTool = (Array.isArray(agent?.customTools) ? agent.customTools : []).find((t) => t && t.enabled !== false && /^verify_(caller|identity|customer)$/.test(String(t.name || "")));
    if (verifyTool) lines.push(`After collecting the verification answers, call ${verifyTool.name} with them and continue ONLY if it confirms the caller is verified; if it fails twice, offer a transfer or a message.`);
    if (c.keypadPin) lines.push("For the PIN (or account number), ask the caller to type it on their phone keypad and press the pound key. Keypad entries reach you as '(The caller typed on the phone keypad: ...)'. Use those digits for verification" + (verifyTool ? " and pass them to " + verifyTool.name : "") + ". Never say the digits back.");
    lines.push(`Identity verification is required. Before you share or discuss ANY account, balance, appointment, medical, policy or personal details, verify the caller by asking for: ${what}. Ask one item at a time. If they can't verify, don't share details; offer to take a message or transfer them. Never read the verification answers back in full.`);
  }
  if (c.disclosure) {
    if (c.disclosureTiming === "greeting" || !c.verifyIdentity) {
      greeting = greeting + " " + c.disclosure;
      lines.push(`You already said this required disclosure in your greeting: "${c.disclosure}". If the caller asks, repeat it word for word.`);
    } else {
      lines.push(`Required disclosure: right after the caller's identity is verified, and before discussing the account, say exactly: "${c.disclosure}"`);
    }
  }
  if (c.redactPii) lines.push("Never ask for a full card number, CVV, full Social Security number or bank account number on this call. If the caller starts reading one, stop them politely and offer a secure way to pay or verify.");
  cfg.greeting = greeting.trim();
  // Protected speech: a recording notice or a greeting disclosure must be heard in full, so the caller can't
  // talk over the first turn (the engine mutes caller input until the agent finishes its greeting).
  if (c.recordingNotice || (c.disclosure && (c.disclosureTiming === "greeting" || !c.verifyIdentity))) cfg.protectGreeting = true;
  if (lines.length) cfg.systemPrompt = String(cfg.systemPrompt || "") + "\n\nCOMPLIANCE (must follow):\n- " + lines.join("\n- ");
  return cfg;
}

function luhn(digits) {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i -= 1) {
    let n = digits.charCodeAt(i) - 48;
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

/** Mask card numbers (Luhn), SSNs, keyword-tagged account/routing numbers, CVVs and dates of birth. */
export function redactPii(text) {
  let s = String(text ?? "");
  s = s.replace(/\b(?:\d[ -]?){12,18}\d\b/g, (m) => {
    const d = m.replace(/\D/g, "");
    return d.length >= 13 && d.length <= 19 && luhn(d) ? "[card ****" + d.slice(-4) + "]" : m;
  });
  s = s.replace(/\b\d{3}-\d{2}-\d{4}\b/g, "[SSN redacted]");
  s = s.replace(/\b(ssn|social security(?: number)?|social)(\D{0,20})(\d{3}[ -]?\d{2}[ -]?\d{4}|\d{4})\b/gi, (_m, k, gap) => k + gap + "[SSN redacted]");
  s = s.replace(/\b(account|acct|routing|member id|policy)( number| no\.?| #)?(\D{0,12})(\d[\d -]{5,20}\d)\b/gi, (_m, k, n, gap, num) => k + (n || "") + gap + "[number ****" + num.replace(/\D/g, "").slice(-4) + "]");
  s = s.replace(/\b(cvv|cvc|security code)(\D{0,12})(\d{3,4})\b/gi, (_m, k, gap) => k + gap + "[redacted]");
  s = s.replace(/\b(born|birth(?:day|date)?|date of birth|dob|d\.o\.b\.?)(\D{0,16})((?:\d{1,2}[/.-]\d{1,2}[/.-]\d{2,4})|(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\.? \d{1,2}(?:st|nd|rd|th)?,? \d{4}))/gi, (_m, k, gap) => k + gap + "[DOB redacted]");
  return s;
}

export function redactTranscript(list) {
  return (Array.isArray(list) ? list : []).map((t) => (t && typeof t === "object" ? { ...t, text: redactPii(t.text) } : t));
}

const words = (s) => String(s || "").toLowerCase().replace(/[^a-z0-9 ]+/g, " ").split(/\s+/).filter((w) => w.length > 2);

/** True when the agent actually said (>= 80% of the words of) the required disclosure. */
export function disclosureGiven(transcript, disclosure) {
  const want = words(disclosure);
  if (!want.length) return null;
  const said = new Set(words((transcript || []).filter((t) => t?.role === "assistant").map((t) => t.text).join(" ")));
  const hit = want.filter((w) => said.has(w)).length;
  return hit / want.length >= 0.8;
}

export function complianceReport(agent, transcript) {
  const c = normalizeCompliance(agent?.compliance);
  if (!c.disclosure && !c.redactPii && !c.verifyIdentity && !c.recordingNotice) return null;
  return {
    disclosureRequired: Boolean(c.disclosure),
    disclosureGiven: c.disclosure ? disclosureGiven(transcript, c.disclosure) : null,
    recordingNotice: c.recordingNotice,
    identityVerificationRequired: c.verifyIdentity,
    piiRedacted: c.redactPii,
    retentionDays: c.retentionDays,
  };
}

/** Extra post-call extraction field when identity verification is on. */
export function complianceAnalysisFields(agent) {
  const c = normalizeCompliance(agent?.compliance);
  return c.verifyIdentity ? [{ key: "identity_verified", label: "Identity verified", type: "boolean", description: "Did the caller successfully verify their identity before account details were discussed?", options: [] }] : [];
}

/** Purge transcripts/summaries older than each agent's retention window. Returns purged count. */
export async function purgeExpiredTranscripts({ AgentModel, CallModel, now = Date.now() } = {}) {
  const agents = await AgentModel.find({ "compliance.retentionDays": { $gt: 0 } }).select("_id userId compliance.retentionDays").lean();
  let purged = 0;
  for (const a of agents) {
    const days = Number(a.compliance?.retentionDays) || 0;
    if (!days) continue;
    const r = await CallModel.updateMany(
      { agentId: a._id, userId: a.userId, startedAt: { $lt: new Date(now - days * 86400000) }, retentionPurgedAt: { $exists: false } },
      { $set: { transcript: [], summary: "", toolCalls: [], extracted: null, outcomeJson: null, emailDraft: null, actionItems: [], retentionPurgedAt: new Date(now) } }
    );
    purged += Number(r?.modifiedCount || 0);
  }
  return purged;
}

let retentionTimer = null;
export function startRetentionJob({ AgentModel, CallModel, intervalMs = 60 * 60 * 1000 } = {}) {
  if (retentionTimer) return retentionTimer;
  const tick = () => purgeExpiredTranscripts({ AgentModel, CallModel }).then((n) => { if (n) console.log("[OtoVoice Compliance] purged transcripts=" + n); }).catch((err) => console.warn("[OtoVoice Compliance] retention job failed: " + err.message));
  retentionTimer = setInterval(tick, intervalMs);
  retentionTimer.unref?.();
  setTimeout(tick, 60 * 1000).unref?.();
  return retentionTimer;
}

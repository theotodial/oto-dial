/**
 * Agent-to-agent handoff mid-call (e.g. receptionist -> billing specialist), keeping the conversation.
 *
 * The caller never hears a transfer: the engine swaps the live agent in place on the same call
 * (system prompt, voice, tools) and the new agent continues from the full message history.
 * Works on real phone calls (published version of the target) and in the Test Lab (target's draft).
 * Only agents the owner listed as handoff targets, on the same account, can be reached; max 3 per call.
 */

export const MAX_HANDOFF_TARGETS = 5;
export const MAX_HANDOFFS_PER_CALL = 3;

const clip = (v, n) => String(v ?? "").trim().slice(0, n);
const isId = (v) => /^[a-f0-9]{24}$/i.test(String(v || ""));

/** Shape-only validation of the editor input (ownership is checked by the route). */
export function normalizeHandoffTargets(list, { selfId = "" } = {}) {
  const out = [];
  for (const t of Array.isArray(list) ? list.slice(0, 20) : []) {
    const agentId = String(t?.agentId || "").trim();
    if (!isId(agentId) || agentId === String(selfId || "")) continue;
    if (out.some((x) => x.agentId === agentId)) continue;
    out.push({ agentId, name: clip(t?.name, 40), description: clip(t?.description, 200) });
    if (out.length >= MAX_HANDOFF_TARGETS) break;
  }
  return out;
}

/** Keep only targets that exist on this account; fill missing labels with the agent's name. */
export async function ownedHandoffTargets(targets, { userId, AgentModel }) {
  const list = Array.isArray(targets) ? targets : [];
  if (!list.length) return [];
  const found = await AgentModel.find({ _id: { $in: list.map((t) => t.agentId) }, userId }).select("_id name").lean();
  const names = new Map(found.map((a) => [String(a._id), a.name]));
  return list.filter((t) => names.has(t.agentId)).map((t) => ({ ...t, name: t.name || clip(names.get(t.agentId), 40) || "Specialist" }));
}

/** Valid targets on an agent (label, description). */
export function handoffTargets(agent) {
  return (Array.isArray(agent?.handoffTargets) ? agent.handoffTargets : []).filter((t) => t && isId(t.agentId) && String(t.agentId) !== String(agent?._id || "") && clip(t.name, 40)).slice(0, MAX_HANDOFF_TARGETS);
}

/** What the engine needs to expose the handoff_to_agent tool (names only; ids never reach the model). */
export function handoffToolSpec(agent) {
  return handoffTargets(agent).map((t) => ({ name: clip(t.name, 40), description: clip(t.description, 200) }));
}

export function handoffPromptLine(agent) {
  const list = handoffTargets(agent);
  if (!list.length) return "";
  return "\n\nOther AI specialists on this team can take over this call: " + list.map((t) => t.name + (t.description ? " (" + t.description + ")" : "")).join("; ") +
    ". When the caller needs one of them, tell the caller in one short line that you're bringing them in, then call handoff_to_agent with that name and a one-sentence summary of what the caller needs. Never mention tools or AI handoffs.";
}

/** Resolve the name the model passed to one of this agent's targets (exact, then loose match). */
export function resolveHandoffTarget(agent, name) {
  const list = handoffTargets(agent);
  const want = clip(name, 60).toLowerCase();
  if (!want) return list.length === 1 ? list[0] : null;
  return list.find((t) => t.name.toLowerCase() === want) || list.find((t) => t.name.toLowerCase().includes(want) || want.includes(t.name.toLowerCase())) || null;
}

/** System-prompt addendum for the agent taking over. */
export function takeoverNote({ fromAgent, target, summary = "", label = "" }) {
  const from = clip(fromAgent?.name, 60) || "a colleague";
  const me = clip(target?.name, 60) || label || "the specialist";
  return "\n\nHANDOFF: You are " + me + (label && label !== me ? " (" + label + ")" : "") + ". You have just taken over this live call from " + from + "." +
    (summary ? " What the caller needs: " + clip(summary, 400) + "." : "") +
    " The conversation so far is in the message history. Start with one short line introducing yourself by first name and role, then continue helping from where it left off. Do not greet again at length, do not re-ask anything the caller already answered, and stay on the same call.";
}

/** The engine-facing part of a session config that changes on handoff. */
export function handoffEngineConfig(cfg) {
  const pick = ["systemPrompt", "companyName", "ttsProvider", "cartesiaVoiceId", "voiceEmotion", "voiceId", "fallbackVoice", "humanStyle", "phoneTools"];
  return Object.fromEntries(pick.filter((k) => cfg[k] !== undefined).map((k) => [k, cfg[k]]));
}

export function publicHandoff(h) {
  return { fromAgentId: String(h.fromAgentId || ""), fromName: clip(h.fromName, 80), toAgentId: String(h.toAgentId || ""), toName: clip(h.toName, 80), label: clip(h.label, 40), summary: clip(h.summary, 400), at: h.at || new Date() };
}

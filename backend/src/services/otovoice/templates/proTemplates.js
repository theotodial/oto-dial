import { TEMPLATES_PART_1 } from "./part1.js";
import { TEMPLATES_PART_2 } from "./part2.js";
import { PROFESSIONAL_OUTBOUND_TEMPLATE } from "./professionalOutbound.js";
import { PRO_RECEPTIONIST_TEMPLATE } from "./proReceptionist.js";

export const PRO_AGENT_TEMPLATES = [PRO_RECEPTIONIST_TEMPLATE, PROFESSIONAL_OUTBOUND_TEMPLATE, ...TEMPLATES_PART_1, ...TEMPLATES_PART_2];

export function getProTemplateById(id) {
  return PRO_AGENT_TEMPLATES.find((t) => t.id === String(id || "").trim()) || null;
}

export function buildAgentFromTemplate(template, userId, overrides = {}) {
  if (!template) throw new Error("Template not found");
  const clone = structuredClone(template);
  const { id: _tid, category: _cat, badge: _badge, summary: _sum, ...agentFields } = clone;
  return {
    ...agentFields,
    ...overrides,
    userId,
    active: true,
    postCall: {
      autoAnalyze: true,
      sendFollowUpEmail: false,
      webhookUrl: "",
      ...(agentFields.postCall || {}),
      ...(overrides.postCall || {}),
    },
  };
}

export default PRO_AGENT_TEMPLATES;

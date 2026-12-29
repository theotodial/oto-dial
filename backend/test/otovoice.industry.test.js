import test from "node:test";
import assert from "node:assert/strict";
import { INDUSTRY_TEMPLATES } from "../src/services/otovoice/templates/industryTemplates.js";
import { buildAgentFromTemplate } from "../src/services/otovoice/templates/proTemplates.js";
import { normalizeCompliance } from "../src/services/otovoice/compliance/compliance.js";
import { engineToolSchemas } from "../src/services/otovoice/tools/customTools.js";
import OtoVoiceAgent from "../src/models/otovoice/OtoVoiceAgent.js";

test("one template per Retell industry page, plus the AI IVR router", () => {
  const cats = new Set(INDUSTRY_TEMPLATES.map((t) => t.category));
  for (const c of ["Healthcare", "Financial Services", "Insurance", "Logistics", "Retail & Consumer Goods", "Travel & Hospitality", "Debt Collection"]) assert.ok(cats.has(c), c);
  assert.equal(new Set(INDUSTRY_TEMPLATES.map((t) => t.id)).size, INDUSTRY_TEMPLATES.length);
});

test("every industry template clones into a valid agent", () => {
  for (const t of INDUSTRY_TEMPLATES) {
    const doc = new OtoVoiceAgent(buildAgentFromTemplate(t, "64b000000000000000000001"));
    const err = doc.validateSync();
    assert.equal(err, undefined, t.id + ": " + (err && err.message));
    assert.ok(t.systemPrompt.length > 200 && t.firstMessage && t.qaRubric.length, t.id);
    if (t.compliance) assert.deepEqual(normalizeCompliance(t.compliance), { ...normalizeCompliance({}), ...normalizeCompliance(t.compliance) });
  }
});

test("collections template gives the mini-Miranda after verification and never exposes the debt in voicemail", () => {
  const t = INDUSTRY_TEMPLATES.find((x) => x.id === "collections-fdcpa");
  assert.match(t.compliance.disclosure, /attempt to collect a debt/);
  assert.equal(t.compliance.disclosureTiming, "after_verification");
  assert.doesNotMatch(t.voicemailMessage, /debt|balance|owe|collect/i);
});

test("lookup tools ship disabled so nothing calls the placeholder URL until the customer points it at their API", () => {
  const withTools = INDUSTRY_TEMPLATES.filter((t) => t.customTools.length);
  assert.ok(withTools.length >= 5);
  for (const t of withTools) assert.deepEqual(engineToolSchemas(t.customTools), []);
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

import {
  canArmSilenceTimer,
  idleTimeoutMs,
  MAX_IDLE_CHECKINS,
  createSilenceSimulator,
} from "../src/services/otovoice/audio/silenceGuard.js";
import { isShortAck, needsKnowledge, needsCalendar, filterToolsForTurn } from "../src/services/otovoice/speech/turnIntent.js";
import { parseCsvText, rowsToObjects, formatSheetContext, sheetCsvUrl } from "../src/services/otovoice/connectors/googleSheets.js";
import { buildSystemPromptForTurn } from "../src/services/otovoice/flow/engine.js";
import { getProTemplateById } from "../src/services/otovoice/templates/proTemplates.js";
import { COMMON_FILLERS, isStaticSpeakClip } from "../src/services/otovoice/speech/fillerCache.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");

describe("OTO Voice emergency conversation fixes", () => {
  it("arms the idle timer only after true listening silence and waits at least 12 seconds", () => {
    assert.equal(idleTimeoutMs(8), 12000);
    assert.equal(idleTimeoutMs(12), 12000);
    assert.equal(MAX_IDLE_CHECKINS, 1);

    const base = { agent: { name: "Ava" }, finalized: false };
    assert.equal(canArmSilenceTimer({ ...base, speaking: true }), false);
    assert.equal(canArmSilenceTimer({ ...base, callerSpeaking: true }), false);
    assert.equal(canArmSilenceTimer({ ...base, inFlight: true }), false);
    assert.equal(canArmSilenceTimer({ ...base, awaitingPlayback: true }), false);
    assert.equal(canArmSilenceTimer({ ...base }), true);

    const sim = createSilenceSimulator();
    sim.state.awaitingPlayback = true;
    assert.equal(sim.armAndTick({ elapsedMs: 20000 }).fired, false);
    sim.state.awaitingPlayback = false;
    sim.state.callerSpeaking = true;
    assert.equal(sim.armAndTick({ elapsedMs: 20000 }).fired, false);
    sim.state.callerSpeaking = false;
    assert.equal(sim.armAndTick({ elapsedMs: 11000 }).fired, false);
    assert.equal(sim.armAndTick({ elapsedMs: 12000 }).fired, true);
  });

  it("skips RAG and tools on short acknowledgements and only enables calendar tools for booking turns", () => {
    assert.equal(isShortAck("yes"), true);
    assert.equal(needsKnowledge("yes"), false);
    assert.equal(needsKnowledge("How much does the starter plan cost?"), true);
    assert.equal(needsCalendar("Can we book Tuesday afternoon?"), true);
    const tools = [
      { function: { name: "check_calendar_availability" } },
      { function: { name: "send_email_confirmation" } },
    ];
    assert.equal(filterToolsForTurn(tools, "yes").length, 0);
    assert.equal(filterToolsForTurn(tools, "Can we book tomorrow?").some((t) => t.function.name.includes("calendar")), true);
  });

  it("parses sheet CSV rows and builds a Sheets export URL", () => {
    const rows = parseCsvText('service,price\n"Intro call","$49"\n');
    const records = rowsToObjects(rows);
    assert.equal(records[0].service, "Intro call");
    assert.match(formatSheetContext(records), /price: \$49/);
    assert.match(sheetCsvUrl({ spreadsheetId: "abc123" }), /abc123/);
  });

  it("injects human conversation rules, sheet data, and calendar slots into the live prompt", () => {
    const built = buildSystemPromptForTurn({
      agent: {
        name: "Ava",
        systemPrompt: "You work for {{company_name}}.",
        variableDefaults: {
          company_name: "OTO Dial",
          agent_name: "Ava",
          offer_summary: "AI reception",
          business_hours: "9 to 5",
          tone: "warm",
        },
      },
      calendarContext: "2026-12-24T15:00:00.000Z",
      sheetContext: "1. service: Intro call; price: $49",
    });
    assert.match(built.systemPrompt, /Oh gotcha/);
    assert.match(built.systemPrompt, /Google Sheets live data/);
    assert.match(built.systemPrompt, /Google Calendar live slots/);
    assert.match(built.systemPrompt, /Do not ask the caller for their timezone/);
  });

  it("ships the flagship receptionist template and caches idle clips", () => {
    const tpl = getProTemplateById("pro-receptionist-lead-qualifier");
    assert.equal(tpl.name, "Pro Receptionist & Lead Qualifier");
    assert.equal(tpl.speechShaping.silenceRepromptSeconds, 12);
    assert.equal(tpl.speechShaping.maxSilenceReprompts, 1);
    assert.ok(COMMON_FILLERS.includes("Got it."));
    assert.ok(COMMON_FILLERS.includes("Hmm..."));
    assert.ok(COMMON_FILLERS.includes("One second..."));
    assert.ok(COMMON_FILLERS.includes("Are you still there?"));
    assert.equal(isStaticSpeakClip("Hi, thanks for calling OTO Dial.", { allowGreeting: true }), true);
  });

  it("shows Sheets, Calendar, and business profile fields in the agent and connector editors", () => {
    const agents = fs.readFileSync(path.join(root, "frontend/src/otovoice/pages/AgentsPage.jsx"), "utf8");
    const connectors = fs.readFileSync(path.join(root, "frontend/src/otovoice/pages/ConnectorsPage.jsx"), "utf8");
    const lab = fs.readFileSync(path.join(root, "frontend/src/otovoice/pages/TestLabPage.jsx"), "utf8");
    assert.match(agents, /offer_summary/);
    assert.match(agents, /business_hours/);
    assert.match(agents, /Google Sheet ID/);
    assert.match(agents, /CSV URL fallback/);
    assert.match(connectors, /Google Sheets/);
    assert.match(connectors, /Sheet ID/);
    assert.match(connectors, /Google Calendar/);
    assert.match(lab, /ragOrToolMs/);
    assert.match(lab, /PLAYBACK_DONE/);
    assert.match(lab, /SPEECH_START/);
  });
});

import {
  OtoVoiceCampaign,
  OtoVoiceCampaignLead,
  OtoVoiceContact,
  OtoVoiceAgent,
  OtoVoiceCall,
} from "../../../models/otovoice/index.js";
import {
  normalizePhone,
  detectTimezoneFromPhone,
  getCallerMemory,
} from "../memory/contacts.js";
import { dispatchCallWebhook } from "../webhooks/dispatcher.js";
import { evaluatePostCallQA } from "../qa/evaluator.js";
import { generateReply } from "../providers/llm/index.js";
import { buildSystemPromptForTurn } from "../flow/engine.js";
import { originateTestCall } from "../audio/fsBridge.js";

export const OPT_OUT_REGEX = /\b(remove me|stop calling|do not call|don't call|take me off|opt out|unsubscribe|put me on.*dnc)\b/i;

export function detectOptOutPhrase(text) {
  return OPT_OUT_REGEX.test(String(text ?? ""));
}

export async function markContactDnc({
  userId,
  workspaceId = "",
  phone,
  reason = "Caller requested opt-out",
  ContactModel = OtoVoiceContact,
  LeadModel = OtoVoiceCampaignLead,
} = {}) {
  const normalized = normalizePhone(phone);
  await ContactModel.updateOne(
    { userId, phone: normalized },
    {
      $set: {
        workspaceId,
        dnc: true,
        dncAt: new Date(),
        dncReason: reason,
        updatedAt: new Date(),
      },
      $setOnInsert: { createdAt: new Date() },
    },
    { upsert: true }
  );
  await LeadModel.updateMany(
    { userId, phone: normalized, status: "queued" },
    { $set: { status: "dnc", outcome: "dnc", updatedAt: new Date() } }
  );
  return { phone: normalized, dnc: true };
}

function pad(n) {
  return String(n).padStart(2, "0");
}

export function isWithinCallingWindow(callingWindow = {}, timezone = "America/New_York", now = new Date()) {
  const daysOfWeek = callingWindow.daysOfWeek ?? [1, 2, 3, 4, 5];
  const startTime = callingWindow.startTime ?? "08:30";
  const endTime = callingWindow.endTime ?? "19:30";

  const timeParts = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(now);

  let localHour = 0;
  let localMinute = 0;
  for (const part of timeParts) {
    if (part.type === "hour") localHour = Number(part.value);
    if (part.type === "minute") localMinute = Number(part.value);
  }

  const weekdayName = new Intl.DateTimeFormat("en-US", {
    timeZone: timezone,
    weekday: "long",
  }).format(now);
  const dayMap = {
    sunday: 0, monday: 1, tuesday: 2, wednesday: 3,
    thursday: 4, friday: 5, saturday: 6,
  };
  const localDay = dayMap[weekdayName.toLowerCase()] ?? 0;
  const localHHMM = `${pad(localHour)}:${pad(localMinute)}`;

  if (!daysOfWeek.includes(localDay)) return false;
  return localHHMM >= startTime && localHHMM <= endTime;
}

export function computeNextRetryAt(retryConfig = {}, now = new Date()) {
  if (retryConfig.nextDay === true) {
    return new Date(now.getTime() + 24 * 60 * 60 * 1000);
  }
  const delayMinutes = retryConfig.delayMinutes ?? 240;
  return new Date(now.getTime() + delayMinutes * 60_000);
}

export async function recoverStaleLeases({
  LeadModel = OtoVoiceCampaignLead,
  now = new Date(),
} = {}) {
  const result = await LeadModel.updateMany(
    { status: "calling", leaseExpiresAt: { $lte: now } },
    { $set: { status: "queued", leaseExpiresAt: null, workerId: "" } }
  );
  return result.modifiedCount ?? 0;
}

export async function claimNextLead({
  campaign,
  workerId = "otovoice-worker",
  now = new Date(),
  LeadModel = OtoVoiceCampaignLead,
  ContactModel = OtoVoiceContact,
  ignoreWindow = false,
} = {}) {
  const maxConcurrency = Math.min(2, Math.max(1, campaign.maxConcurrency || 1));
  const callingCount = await LeadModel.countDocuments({
    campaignId: campaign._id,
    status: "calling",
  });
  if (callingCount >= maxConcurrency) return null;

  const candidates = await LeadModel.find({
    campaignId: campaign._id,
    status: "queued",
    nextAttemptAt: { $lte: now },
  })
    .sort({ nextAttemptAt: 1, createdAt: 1 })
    .limit(20)
    .lean();

  for (const cand of candidates) {
    const contact = await ContactModel.findOne({
      userId: campaign.userId,
      phone: cand.phone,
      dnc: true,
    }).lean();
    if (contact) {
      await LeadModel.updateOne(
        { _id: cand._id },
        { $set: { status: "dnc", outcome: "dnc", updatedAt: now } }
      );
      continue;
    }

    if (!ignoreWindow) {
      const tz = cand.timezone || detectTimezoneFromPhone(cand.phone);
      if (!isWithinCallingWindow(campaign.callingWindow, tz, now)) continue;
    }

    const claimed = await LeadModel.findOneAndUpdate(
      { _id: cand._id, status: "queued" },
      {
        $set: {
          status: "calling",
          workerId,
          leaseExpiresAt: new Date(now.getTime() + 180_000),
          lastDialedAt: now,
        },
        $inc: { attempts: 1 },
      },
      { new: true }
    );
    if (claimed) return claimed;
  }
  return null;
}

async function runSimulationTurn({ campaign, lead, agent }) {
  const memory = await getCallerMemory({ userId: campaign.userId, phone: lead.phone });
  const systemPrompt = buildSystemPromptForTurn({ agent, lead, memory });
  const reply = await generateReply({
    systemPrompt,
    messages: [{ role: "user", content: "Hello" }],
  });
  const transcript = [
    { role: "agent", content: reply, timestamp: new Date().toISOString() },
  ];
  const qaResult = await evaluatePostCallQA({ transcript, agent });
  return { transcript, qaResult };
}

export async function executeCampaignLead({
  campaign,
  lead,
  agent,
  simulate = true,
  models = {},
  originateFn = originateTestCall,
} = {}) {
  const CallModel = models.CallModel || OtoVoiceCall;
  const LeadModel = models.LeadModel || OtoVoiceCampaignLead;
  const isSimulated = simulate || campaign.simulateMode === true;

  if (isSimulated) {
    const { transcript, qaResult } = await runSimulationTurn({ campaign, lead, agent });
    const call = await CallModel.create({
      mode: "webrtc_test",
      direction: "outbound",
      userId: campaign.userId,
      campaignId: campaign._id,
      campaignLeadId: lead._id,
      agentId: agent._id,
      toNumber: lead.phone,
      callerPhone: lead.phone,
      status: "completed",
      outcome: "completed",
      transcript,
      qaResult,
      startedAt: new Date(),
      endedAt: new Date(),
    });

    await LeadModel.updateOne(
      { _id: lead._id },
      {
        $set: {
          status: "completed",
          outcome: "completed",
          lastCallId: call._id,
          leaseExpiresAt: null,
          updatedAt: new Date(),
        },
      }
    );

    dispatchCallWebhook({
      event: "call.completed",
      campaignId: String(campaign._id),
      leadId: String(lead._id),
      callId: String(call._id),
      status: "completed",
    }).catch(() => {});

    return { ok: true, mode: "simulated", callId: String(call._id), status: "completed" };
  }

  try {
    await originateFn({
      userId: campaign.userId,
      agentId: agent._id,
      toNumber: lead.phone,
      timezone: lead.timezone || "America/New_York",
      skipWalletGate: true,
    });
    await LeadModel.updateOne(
      { _id: lead._id },
      { $set: { status: "calling", updatedAt: new Date() } }
    );
    return { ok: true, mode: "live", status: "calling" };
  } catch (err) {
    const maxAttempts = campaign.retryConfig?.maxAttempts ?? 2;
    const attempts = lead.attempts ?? 0;
    if (attempts < maxAttempts) {
      await LeadModel.updateOne(
        { _id: lead._id },
        {
          $set: {
            status: "queued",
            nextAttemptAt: computeNextRetryAt(campaign.retryConfig, new Date()),
            leaseExpiresAt: null,
            workerId: "",
            updatedAt: new Date(),
          },
        }
      );
      return { ok: false, mode: "live", status: "queued", retry: true };
    }
    await LeadModel.updateOne(
      { _id: lead._id },
      { $set: { status: "failed", outcome: "failed", updatedAt: new Date() } }
    );
    return { ok: false, mode: "live", status: "failed" };
  }
}

export async function getCampaignStats(campaignId, LeadModel = OtoVoiceCampaignLead) {
  const rows = await LeadModel.aggregate([
    { $match: { campaignId } },
    { $group: { _id: "$status", count: { $sum: 1 } } },
  ]);
  const map = {};
  let total = 0;
  for (const row of rows) {
    map[row._id] = row.count;
    total += row.count;
  }
  return {
    queued: map.queued ?? 0,
    calling: map.calling ?? 0,
    completed: map.completed ?? 0,
    booked: map.booked ?? 0,
    voicemail: map.voicemail ?? 0,
    no_answer: map.no_answer ?? 0,
    busy: map.busy ?? 0,
    failed: map.failed ?? 0,
    dnc: map.dnc ?? 0,
    total,
  };
}

let schedulerInterval = null;
let schedulerRunning = false;

export async function tickCampaignScheduler() {
  if (schedulerRunning) return;
  schedulerRunning = true;
  try {
    await recoverStaleLeases();
    const campaigns = await OtoVoiceCampaign.find({ status: "running" }).lean();
    for (const campaign of campaigns) {
      let processed = 0;
      const cap = campaign.maxConcurrency || 1;
      while (processed < cap) {
        const lead = await claimNextLead({ campaign });
        if (!lead) break;
        processed += 1;
        const agent = await OtoVoiceAgent.findOne({
          _id: campaign.agentId,
          userId: campaign.userId,
        });
        if (!agent) {
          await OtoVoiceCampaignLead.updateOne(
            { _id: lead._id },
            { $set: { status: "failed", outcome: "failed", updatedAt: new Date() } }
          );
          continue;
        }
        await executeCampaignLead({
          campaign,
          lead,
          agent,
          simulate: campaign.simulateMode !== false,
        });
      }
      const remaining = await OtoVoiceCampaignLead.countDocuments({
        campaignId: campaign._id,
        status: { $in: ["queued", "calling"] },
      });
      if (remaining === 0) {
        await OtoVoiceCampaign.updateOne(
          { _id: campaign._id },
          { $set: { status: "completed", updatedAt: new Date() } }
        );
      }
    }
  } finally {
    schedulerRunning = false;
  }
}

export function startCampaignScheduler(intervalMs = 5000) {
  if (schedulerInterval) return schedulerInterval;
  schedulerInterval = setInterval(() => {
    tickCampaignScheduler().catch(() => {});
  }, intervalMs);
  if (schedulerInterval.unref) schedulerInterval.unref();
  return schedulerInterval;
}

export function stopCampaignScheduler() {
  if (schedulerInterval) {
    clearInterval(schedulerInterval);
    schedulerInterval = null;
  }
}

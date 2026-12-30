import crypto from "node:crypto";
import { OtoVoiceWebhookDelivery, OtoVoiceIntegration } from "../../../models/otovoice/index.js";
import { decryptSecret } from "../utils/crypto.js";
import { assertPublicUrl, checkUrlShape } from "../utils/safeUrl.js";
import { pushCallToHubspot } from "../connectors/hubspot.js";

export function signWebhookPayload(payloadString, secret, timestamp) {
  const hex = crypto
    .createHmac("sha256", String(secret ?? ""))
    .update(`${timestamp}.${payloadString}`)
    .digest("hex");
  return `sha256=${hex}`;
}

export function verifyWebhookSignature(payloadString, secret, timestamp, signatureHeader) {
  const expected = signWebhookPayload(payloadString, secret, timestamp);
  const expectedHex = expected.startsWith("sha256=") ? expected.slice(7) : expected;
  const provided = String(signatureHeader ?? "");
  const providedHex = provided.startsWith("sha256=") ? provided.slice(7) : provided;

  const a = Buffer.from(expectedHex, "utf8");
  const b = Buffer.from(providedHex, "utf8");
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

export function buildCallWebhookPayload({ call, agent = null } = {}) {
  const qaResult = call?.qaResult ?? {};
  return {
    callId: String(call?._id ?? ""),
    campaignId: String(call?.campaignId ?? ""),
    agentId: String(call?.agentId ?? ""),
    direction: call?.direction || (call?.mode === "phone_inbound" ? "inbound" : "outbound"),
    to: call?.toNumber || call?.callerPhone || "",
    from: call?.fromNumber || "",
    durationSeconds: Number(call?.rawDurationSeconds ?? 0),
    outcome: call?.outcome || "neutral",
    sentiment: qaResult?.sentiment || "Neutral",
    goalMet: Boolean(qaResult?.goalAchieved),
    summary: call?.summary || "",
    qaRubricResults: Array.isArray(qaResult?.checklist) ? qaResult.checklist : [],
    extractedFields: call?.extracted ?? call?.outcomeJson ?? {},
    recordingUrl: call?.audioUrl || "",
    transcript: Array.isArray(call?.transcript) ? call.transcript : [],
    calendarEventId: call?.calendarEventId || "",
    endReason: call?.endReason || "",
    voicemail: call?.voicemail?.detected ? { detected: true, left: Boolean(call.voicemail.left), via: call.voicemail.via || "", action: call.voicemail.action || "" } : null,
    compliance: call?.compliance || null,
    transfer: call?.transfer ? { mode: call.transfer.mode || "cold", to: call.transfer.to || "", status: call.transfer.status || "", fallback: call.transfer.fallback || "" } : null,
  };
}

export async function resolveWebhookTarget({ userId, agent = null, IntegrationModel = OtoVoiceIntegration } = {}) {
  const agentUrl = agent?.postCall?.webhookUrl;
  if (agentUrl) {
    return { url: agentUrl, secret: agent?.postCall?.webhookSecret ?? "" };
  }

  let integration;
  try {
    integration = await IntegrationModel.findOne({ userId }).lean();
  } catch {
    integration = null;
  }

  const webhook = integration?.connectors?.webhook;
  const url = webhook?.url;
  if (!url) return null;

  let secret = "";
  try {
    secret = webhook?.encryptedSecret ? decryptSecret(webhook.encryptedSecret) : "";
  } catch {
    secret = "";
  }
  return { url, secret };
}

export async function deliverWebhookWithRetries({
  userId,
  workspaceId = "",
  callId = null,
  agentId = null,
  event = "call.completed",
  url,
  secret = "",
  payload,
  maxRetries = 3,
  baseDelayMs = 400,
  fetchImpl = fetch,
  DeliveryModel = OtoVoiceWebhookDelivery,
} = {}) {
  let delivery = null;
  if (DeliveryModel) {
    try {
      delivery = await DeliveryModel.create({
        userId,
        workspaceId,
        callId,
        agentId,
        event,
        url,
        status: "pending",
        attempts: 0,
        lastHttpStatus: null,
        lastError: null,
        deliveredAt: null,
      });
    } catch {}
  }

  let payloadString = "{}";
  try {
    payloadString = JSON.stringify(payload);
  } catch {
    payloadString = JSON.stringify({ error: "invalid_payload" });
  }

  const timestamp = String(Date.now());
  const signature = signWebhookPayload(payloadString, secret, timestamp);
  const headers = {
    "Content-Type": "application/json",
    "X-OtoVoice-Event": event,
    "X-OtoVoice-Timestamp": timestamp,
    "X-OtoVoice-Signature": signature,
  };

  let status = "failed";
  let attempts = 0;
  let lastHttpStatus = null;
  let lastError = null;
  let deliveredAt = null;

  const maxRetriesNum = Number.isFinite(Number(maxRetries)) ? Number(maxRetries) : 3;
  const maxTries = maxRetriesNum + 1;
  const baseDelay = Number.isFinite(Number(baseDelayMs)) ? Number(baseDelayMs) : 400;

  // SSRF guard: never deliver to loopback/private/metadata targets (checked after DNS for real fetches).
  let unsafeTarget = false;
  try {
    if (fetchImpl === globalThis.fetch) await assertPublicUrl(url);
    else if (!checkUrlShape(url)) unsafeTarget = true;
  } catch {
    unsafeTarget = true;
  }

  for (let attempt = 1; attempt <= maxTries; attempt += 1) {
    attempts = attempt;
    if (unsafeTarget) {
      lastError = "unsafe_url";
      break;
    }
    try {
      const res = await fetchImpl(url, {
        method: "POST",
        redirect: "manual",
        headers,
        body: payloadString,
        signal: AbortSignal.timeout(8000),
      });
      lastHttpStatus = res.status;
      if (res.ok) {
        status = "delivered";
        deliveredAt = new Date();
        break;
      }
      lastError = `HTTP ${res.status}`;
    } catch (err) {
      lastHttpStatus = null;
      lastError = err?.message ?? String(err);
    }

    if (attempt < maxTries) {
      const delayMs = baseDelay * 2 ** (attempt - 1);
      await new Promise((resolve) => setTimeout(resolve, delayMs > 0 ? delayMs : 0));
    }
  }

  const updates = { status, attempts, lastHttpStatus, lastError, deliveredAt, updatedAt: new Date() };
  if (DeliveryModel && delivery) {
    try {
      if (typeof delivery.save === "function") {
        Object.assign(delivery, updates);
        await delivery.save();
      } else if (typeof DeliveryModel.findByIdAndUpdate === "function" && delivery._id) {
        await DeliveryModel.findByIdAndUpdate(delivery._id, updates);
      }
    } catch {}
  }

  return delivery ?? { userId, workspaceId, callId, agentId, event, url, ...updates };
}

export async function dispatchCallWebhook({
  userId,
  call,
  agent = null,
  fetchImpl = fetch,
  DeliveryModel = OtoVoiceWebhookDelivery,
  IntegrationModel = OtoVoiceIntegration,
  crmPush = pushCallToHubspot,
} = {}) {
  // CRM push runs on its own (no webhook needed); it never throws and never delays the webhook.
  if (crmPush) Promise.resolve().then(() => crmPush({ userId, call, agent, IntegrationModel })).catch(() => {});
  const target = await resolveWebhookTarget({ userId, agent, IntegrationModel });
  if (!target) return null;

  const payload = buildCallWebhookPayload({ call, agent });
  return deliverWebhookWithRetries({
    userId,
    workspaceId: call?.workspaceId ?? "",
    callId: call?._id ?? null,
    agentId: call?.agentId ?? agent?._id ?? null,
    event: "call.completed",
    url: target.url,
    secret: target.secret ?? "",
    payload,
    fetchImpl,
    DeliveryModel,
  });
}

export async function sendTestWebhook({
  userId,
  url,
  secret = "",
  fetchImpl = fetch,
  DeliveryModel = OtoVoiceWebhookDelivery,
  IntegrationModel = OtoVoiceIntegration,
} = {}) {
  let targetUrl = url;
  let targetSecret = secret;

  if (!targetUrl) {
    const target = await resolveWebhookTarget({ userId, IntegrationModel });
    if (!target) return null;
    targetUrl = target.url;
    targetSecret = target.secret ?? "";
  }

  const payload = {
    event: "webhook.test",
    timestamp: new Date().toISOString(),
    call: {
      callId: "test_call_000000000000000000000000",
      campaignId: "test_campaign",
      agentId: null,
      direction: "outbound",
      to: "+15550000000",
      from: "+15550000001",
      durationSeconds: 0,
      outcome: "neutral",
      sentiment: "Neutral",
      goalMet: false,
      summary: "Test webhook delivery",
      qaRubricResults: [],
      extractedFields: {},
      recordingUrl: "",
      transcript: [],
      calendarEventId: "",
    },
  };

  return deliverWebhookWithRetries({
    userId,
    workspaceId: "",
    callId: null,
    agentId: null,
    event: "webhook.test",
    url: targetUrl,
    secret: targetSecret,
    payload,
    maxRetries: 1,
    baseDelayMs: 400,
    fetchImpl,
    DeliveryModel,
  });
}

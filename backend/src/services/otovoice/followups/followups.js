import OtoVoiceFollowUp from "../../../models/otovoice/OtoVoiceFollowUp.js";
import OtoVoiceMessageLog from "../../../models/otovoice/OtoVoiceMessageLog.js";
import OtoVoiceCall from "../../../models/otovoice/OtoVoiceCall.js";
import OtoVoiceAgent from "../../../models/otovoice/OtoVoiceAgent.js";
import OtoVoiceContact from "../../../models/otovoice/OtoVoiceContact.js";
import { bookingLinkFor } from "./calendarBooking.js";
import { renderTemplate, sendOtoVoiceEmail, sendOtoVoiceSms } from "./messaging.js";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);

export function followUpStatusForCall(call) {
  if (call?.bookingStatus === "booked") return "booked";
  const transfer = call?.transfer || {};
  if (["no_answer", "busy", "failed", "missed"].includes(String(transfer.status || ""))) return "needs_follow_up";
  const outcome = String(call?.outcome || "");
  if (["callback", "failed", "no_answer", "voicemail"].includes(outcome)) return "needs_follow_up";
  if (outcome === "booked") return "booked";
  return "";
}

export async function upsertFollowUpFromCall(call, { agent } = {}) {
  if (!call?.userId) return null;
  const phone = clip(call.callerPhone || call.fromNumber || call.toNumber, 24);
  if (!phone) return null;
  const status = followUpStatusForCall(call) || (call.bookingStatus === "booked" ? "booked" : "");
  const missedTransfer = ["no_answer", "busy", "failed", "missed"].includes(String(call.transfer?.status || ""));
  if (!status && !missedTransfer && call.bookingStatus !== "booked") {
    // Still keep a light trail so the drawer timeline can find the contact later.
  }
  const contact = await OtoVoiceContact.findOne({ userId: call.userId, phone }).lean().catch(() => null);
  const set = {
    contactId: contact?._id || call.contactId || null,
    email: clip(contact?.email || call.emailDraft?.to || "", 120),
    name: clip(contact?.name || "", 80),
    agentId: call.agentId || agent?._id || null,
    agentName: clip(call.agentName || agent?.name || "", 80),
    lastCallId: call._id,
    lastCallOutcome: clip(call.outcome || "", 40),
    lastCallAt: call.endedAt || call.startedAt || new Date(),
    missedTransfer: Boolean(missedTransfer),
    ...(call.bookingStatus === "booked" ? { bookingStatus: "booked", bookingEventId: clip(call.calendarEventId || call.bookingEventId, 80), bookingStart: call.bookingStart || null, status: "booked" } : {}),
    ...(status && call.bookingStatus !== "booked" ? { status } : {}),
  };
  const doc = await OtoVoiceFollowUp.findOneAndUpdate(
    { userId: call.userId, phone },
    { $set: set, $setOnInsert: { userId: call.userId, phone, status: status || "needs_follow_up" } },
    { new: true, upsert: true }
  );
  return doc;
}

export async function runPostCallFollowups({ callId, userId, agentId } = {}) {
  try {
    const call = await OtoVoiceCall.findOne({ _id: callId, userId }).lean();
    if (!call) return { skipped: "no_call" };
    const agent = agentId ? await OtoVoiceAgent.findOne({ _id: agentId, userId }).lean() : (call.agentId ? await OtoVoiceAgent.findById(call.agentId).lean() : null);
    const follow = await upsertFollowUpFromCall(call, { agent });
    const vars = {
      caller_name: follow?.name || "there",
      business_name: clip(agent?.variableDefaults?.company_name || agent?.name || "our team", 80),
      booking_link: bookingLinkFor(agent),
      summary: clip(call.summary || "", 500),
    };
    const phone = follow?.phone || call.callerPhone;
    const emailTo = follow?.email || call.emailDraft?.to || "";
    const smsOn = Boolean(agent?.postCallSmsEnabled || agent?.postCall?.postCallSmsEnabled);
    const emailOn = Boolean(agent?.postCallEmailEnabled || agent?.postCall?.sendFollowUpEmail || agent?.postCall?.postCallEmailEnabled);

    if (smsOn && phone) {
      const template = agent.postCallSmsTemplate || agent.postCall?.smsTemplate ||
        "Hi {{caller_name}}, thanks for calling {{business_name}}. {{summary}} Book here: {{booking_link}}";
      const text = renderTemplate(template, vars);
      const sent = await sendOtoVoiceSms({ to: phone, text });
      await OtoVoiceMessageLog.create({
        userId, followUpId: follow?._id, callId: call._id, channel: "sms", to: phone,
        body: text, status: sent.skipped ? "skipped" : sent.ok ? "sent" : "failed",
        providerId: sent.providerId || "", error: sent.error || sent.reason || "",
      });
      if (sent.ok && !sent.skipped && follow) {
        await OtoVoiceFollowUp.updateOne({ _id: follow._id }, { $inc: { smsSentCount: 1 }, $set: { lastSmsAt: new Date(), status: follow.status === "booked" ? "booked" : "sms_sent" } });
        await OtoVoiceCall.updateOne({ _id: call._id }, { $set: { postCallSms: { sent: true, at: new Date() } } });
      }
    }

    if (emailOn && emailTo) {
      const replyTo = clip(agent.replyToEmail || agent.postCall?.replyToEmail || "", 120);
      const subject = "Call recap from " + vars.business_name;
      const body = "Hi " + vars.caller_name + ",\n\n" + (vars.summary || "Thanks for your call.") +
        "\n\nCallback: we will follow up if needed.\nBooking: " + vars.booking_link + "\n";
      const sent = await sendOtoVoiceEmail({ to: emailTo, subject, text: body, replyTo });
      await OtoVoiceMessageLog.create({
        userId, followUpId: follow?._id, callId: call._id, channel: "email", to: emailTo,
        subject, body, status: sent.skipped ? "skipped" : sent.ok ? "sent" : "failed",
        providerId: sent.providerId || "", error: sent.error || sent.reason || "",
      });
      if (sent.ok && !sent.skipped && follow) {
        await OtoVoiceFollowUp.updateOne({ _id: follow._id }, { $inc: { emailSentCount: 1 }, $set: { lastEmailAt: new Date(), status: follow.status === "booked" ? "booked" : "email_sent" } });
        await OtoVoiceCall.updateOne({ _id: call._id }, { $set: { postCallEmail: { sent: true, at: new Date() } } });
      }
    }
    return { ok: true, followUpId: follow?._id };
  } catch (err) {
    console.warn("[OtoVoice Follow-ups] post-call error: " + err.message);
    return { ok: false, error: err.message };
  }
}

export async function markBookingOnCall(callId, result) {
  if (!callId || !result?.ok) return;
  await OtoVoiceCall.findByIdAndUpdate(callId, {
    bookingStatus: "booked",
    calendarEventId: clip(result.eventId, 80),
    bookingStart: result.start ? new Date(result.start) : new Date(),
    outcome: "booked",
  }).catch(() => {});
}

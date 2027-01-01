/**
 * Live calendar booking for OTO Voice: Cal.com API or a signed customer webhook.
 * Google Calendar remains available through the existing connector tools.
 */
import crypto from "node:crypto";
import { decryptSecret } from "../utils/crypto.js";
import { safeFetch } from "../utils/safeUrl.js";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);

export function calendarProviderOf(agent) {
  const p = String(agent?.calendarProvider || "").toLowerCase();
  if (p === "calcom" || p === "webhook") return p;
  return "none";
}

export function bookingLinkFor(agent, env = process.env) {
  const custom = clip(agent?.bookingLink, 300);
  if (custom) return custom;
  if (calendarProviderOf(agent) === "calcom" && agent?.calEventTypeId) {
    return "https://cal.com";
  }
  return clip(env.OTOVOICE_PUBLIC_BASE_URL || env.FRONTEND_URL || "https://otodial.com", 200) + "/otovoice";
}

function calKey(agent) {
  const enc = agent?.calApiKeyEnc || "";
  if (enc) return decryptSecret(enc);
  return clip(agent?.calApiKey, 200);
}

export async function checkAvailableSlots({ agent, date, timezone = "America/New_York", fetchImpl = fetch } = {}) {
  const provider = calendarProviderOf(agent);
  const day = clip(date, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day)) return { ok: false, error: "invalid_date", slots: [] };

  if (provider === "calcom") {
    const key = calKey(agent);
    const eventTypeId = clip(agent?.calEventTypeId, 40);
    if (!key || !eventTypeId) {
      console.warn("[OtoVoice Calendar] Cal.com API key or event type is not set");
      return { ok: false, error: "calcom_not_configured", slots: [], fallback: true };
    }
    const start = day + "T00:00:00.000Z";
    const end = day + "T23:59:59.000Z";
    const url = "https://api.cal.com/v1/slots?apiKey=" + encodeURIComponent(key) +
      "&eventTypeId=" + encodeURIComponent(eventTypeId) +
      "&startTime=" + encodeURIComponent(start) +
      "&endTime=" + encodeURIComponent(end) +
      "&timeZone=" + encodeURIComponent(timezone);
    try {
      const res = await fetchImpl(url, { signal: AbortSignal.timeout(10000) });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: "calcom_slots_failed", slots: [] };
      const raw = data?.slots || data?.data?.slots || {};
      const slots = [];
      const walk = (v) => {
        if (!v) return;
        if (Array.isArray(v)) v.forEach(walk);
        else if (typeof v === "object") {
          if (v.time) slots.push(String(v.time));
          else Object.values(v).forEach(walk);
        } else if (typeof v === "string") slots.push(v);
      };
      walk(raw);
      return { ok: true, provider: "calcom", date: day, slots: slots.slice(0, 24) };
    } catch (err) {
      console.warn("[OtoVoice Calendar] Cal.com slots error: " + err.message);
      return { ok: false, error: err.message, slots: [] };
    }
  }

  if (provider === "webhook") {
    return {
      ok: true,
      provider: "webhook",
      date: day,
      slots: [],
      fallback: true,
      message: "This business uses a booking webhook. Ask the caller for a preferred time, then call book_appointment.",
    };
  }

  return { ok: false, error: "calendar_not_configured", slots: [], fallback: true };
}

export async function bookAppointment({
  agent,
  callerName = "",
  callerPhone = "",
  callerEmail = "",
  startTime = "",
  notes = "",
  fetchImpl = fetch,
} = {}) {
  const provider = calendarProviderOf(agent);
  const start = clip(startTime, 40);
  if (!start) return { ok: false, error: "start_time_required" };

  if (provider === "calcom") {
    const key = calKey(agent);
    const eventTypeId = Number(agent?.calEventTypeId);
    if (!key || !Number.isFinite(eventTypeId)) {
      console.warn("[OtoVoice Calendar] Cal.com booking skipped: credentials missing");
      return { ok: false, error: "calcom_not_configured" };
    }
    try {
      const res = await fetchImpl("https://api.cal.com/v1/bookings?apiKey=" + encodeURIComponent(key), {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          eventTypeId,
          start,
          responses: {
            name: clip(callerName, 80) || "Caller",
            email: clip(callerEmail, 120) || "noreply@otodial.com",
            phone: clip(callerPhone, 20),
            notes: clip(notes, 500),
          },
          timeZone: "UTC",
          language: "en",
          metadata: { source: "otovoice" },
        }),
        signal: AbortSignal.timeout(12000),
      });
      const data = await res.json().catch(() => null);
      if (!res.ok) return { ok: false, error: data?.message || "calcom_book_failed" };
      const booking = data?.booking || data?.data || data;
      return {
        ok: true,
        provider: "calcom",
        eventId: String(booking?.uid || booking?.id || ""),
        start: booking?.startTime || start,
        message: "Booked " + (booking?.startTime || start),
      };
    } catch (err) {
      console.warn("[OtoVoice Calendar] Cal.com book error: " + err.message);
      return { ok: false, error: err.message };
    }
  }

  if (provider === "webhook") {
    const url = clip(agent?.bookingWebhookUrl, 500);
    if (!url) {
      console.warn("[OtoVoice Calendar] booking webhook URL is not set");
      return { ok: false, error: "webhook_not_configured" };
    }
    const payload = {
      event: "otovoice.book_appointment",
      caller_name: clip(callerName, 80),
      caller_phone: clip(callerPhone, 20),
      caller_email: clip(callerEmail, 120),
      start_time: start,
      notes: clip(notes, 500),
      agent_id: String(agent?._id || ""),
    };
    const secret = agent?.bookingWebhookSecretEnc ? decryptSecret(agent.bookingWebhookSecretEnc) : "";
    const body = JSON.stringify(payload);
    const headers = { "Content-Type": "application/json" };
    if (secret) headers["X-OtoVoice-Signature"] = crypto.createHmac("sha256", secret).update(body).digest("hex");
    try {
      const res = await safeFetch(url, { method: "POST", headers, body, signal: AbortSignal.timeout(12000) }, { fetchImpl, allowHttp: false });
      if (!res.ok) return { ok: false, error: "webhook_http_" + res.status };
      return { ok: true, provider: "webhook", eventId: "webhook:" + Date.now(), start, message: "Booking request sent for " + start };
    } catch (err) {
      console.warn("[OtoVoice Calendar] booking webhook error: " + err.message);
      return { ok: false, error: err.message };
    }
  }

  return { ok: false, error: "calendar_not_configured" };
}

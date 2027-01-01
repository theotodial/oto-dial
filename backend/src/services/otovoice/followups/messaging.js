/**
 * OTO Voice post-call / manual SMS and email. Uses Telnyx when keys are set;
 * otherwise logs a no-op. Never touches OTO DIAL SMS billing or collections.
 */
import { sendConfirmationEmail } from "../connectors/emailSender.js";

const clip = (v, n) => String(v ?? "").trim().slice(0, n);

export function messagingConfig(env = process.env) {
  return {
    apiKey: clip(env.TELNYX_API_KEY, 200),
    smsFrom: clip(env.OTOVOICE_SMS_FROM_NUMBER, 20),
    fromEmail: clip(env.OTOVOICE_FROM_EMAIL, 120) || "bookings@otodial.com",
    smtpHost: clip(env.OTOVOICE_SMTP_HOST, 200),
  };
}

export function renderTemplate(template, vars = {}) {
  return String(template || "").replace(/\{\{\s*([a-z0-9_]+)\s*\}\}/gi, (_, key) => {
    const v = vars[key];
    return v == null ? "" : String(v);
  });
}

export function isMobileE164(phone) {
  const s = String(phone || "").replace(/[^\d+]/g, "");
  return /^\+[1-9]\d{7,14}$/.test(s);
}

export async function sendOtoVoiceSms({ to, text, from = "", env = process.env, fetchImpl = fetch } = {}) {
  const cfg = messagingConfig(env);
  const dest = String(to || "").replace(/[^\d+]/g, "");
  const body = clip(text, 1600);
  if (!isMobileE164(dest) || !body) return { ok: false, skipped: true, error: "invalid_sms" };
  if (!cfg.apiKey || !(from || cfg.smsFrom)) {
    console.warn("[OtoVoice SMS] skipped: TELNYX_API_KEY or OTOVOICE_SMS_FROM_NUMBER not set");
    return { ok: true, skipped: true, reason: "sms_not_configured" };
  }
  try {
    const res = await fetchImpl("https://api.telnyx.com/v2/messages", {
      method: "POST",
      headers: { Authorization: "Bearer " + cfg.apiKey, "Content-Type": "application/json" },
      body: JSON.stringify({ from: from || cfg.smsFrom, to: dest, text: body }),
      signal: AbortSignal.timeout(15000),
    });
    const data = await res.json().catch(() => null);
    if (!res.ok) {
      const err = data?.errors?.[0]?.detail || data?.errors?.[0]?.title || "sms_failed";
      console.warn("[OtoVoice SMS] send failed: " + err);
      return { ok: false, error: String(err).slice(0, 200) };
    }
    return { ok: true, providerId: String(data?.data?.id || ""), status: "sent" };
  } catch (err) {
    console.warn("[OtoVoice SMS] send error: " + err.message);
    return { ok: false, error: err.message };
  }
}

export async function sendOtoVoiceEmail({
  to,
  subject,
  text,
  replyTo = "",
  env = process.env,
  fetchImpl = fetch,
} = {}) {
  const cfg = messagingConfig(env);
  const dest = clip(to, 180);
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(dest)) return { ok: false, skipped: true, error: "invalid_email" };
  const subj = clip(subject, 180) || "Your call recap";
  const body = clip(text, 8000);

  if (cfg.apiKey) {
    try {
      const payload = {
        from: { email: cfg.fromEmail, name: "OTO Voice" },
        to: [{ email: dest }],
        subject: subj,
        text_body: body,
        html_body: "<pre style=\"font-family:inherit;white-space:pre-wrap\">" + body.replace(/[<>&]/g, (c) => ({ "<": "&lt;", ">": "&gt;", "&": "&amp;" }[c])) + "</pre>",
      };
      if (replyTo && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(replyTo)) payload.reply_to = { email: replyTo };
      const res = await fetchImpl("https://api.telnyx.com/v2/email_messages", {
        method: "POST",
        headers: { Authorization: "Bearer " + cfg.apiKey, "Content-Type": "application/json" },
        body: JSON.stringify(payload),
        signal: AbortSignal.timeout(15000),
      });
      const data = await res.json().catch(() => null);
      if (res.ok) return { ok: true, providerId: String(data?.data?.id || data?.id || ""), status: "sent", via: "telnyx" };
      console.warn("[OtoVoice Email] Telnyx email API failed, trying SMTP fallback");
    } catch (err) {
      console.warn("[OtoVoice Email] Telnyx email error: " + err.message);
    }
  } else {
    console.warn("[OtoVoice Email] TELNYX_API_KEY not set; trying SMTP fallback");
  }

  const smtp = await sendConfirmationEmail({ to: dest, subject: subj, body }).catch((err) => ({ ok: false, error: err.message }));
  if (smtp?.sent) return { ok: true, providerId: smtp.messageId || "", status: "sent", via: "smtp" };
  if (smtp?.mode === "mock") {
    console.warn("[OtoVoice Email] skipped: Telnyx Email API and SMTP are not configured");
    return { ok: true, skipped: true, reason: "email_not_configured" };
  }
  return { ok: false, error: smtp?.error || smtp?.warning || "email_failed" };
}

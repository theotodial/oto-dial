/**
 * User notices for OTO DIAL fair-use guardrails, over existing channels only (Resend email via
 * email.service + web push). Each notice is sent at most once per trigger (callers dedupe).
 * DIALER_NOTIFY_EMAILS=false turns emails off (push still sent).
 */
import User from "../models/User.js";

const SITE = () => String(process.env.FRONTEND_URL || "https://otodial.com").replace(/\/$/, "");

function esc(s) {
  return String(s ?? "").replace(/[&<>"]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[c]));
}

function layout(title, bodyHtml, cta) {
  return `<div style="font-family:Inter,Arial,sans-serif;max-width:560px;margin:0 auto;padding:24px;color:#0f172a">
  <h2 style="margin:0 0 12px;font-size:20px">${esc(title)}</h2>
  <div style="font-size:15px;line-height:1.6;color:#334155">${bodyHtml}</div>
  ${cta ? `<p style="margin:24px 0"><a href="${cta.href}" style="background:#4f46e5;color:#fff;padding:12px 20px;border-radius:10px;text-decoration:none;font-weight:600">${esc(cta.label)}</a></p>` : ""}
  <p style="font-size:12px;color:#94a3b8;margin-top:24px">OTO DIAL · otodial.com</p></div>`;
}

export function buildNotice(kind, { used = 0, cap = 0, planName = "", ratio = null, phoneNumber = "" } = {}) {
  const fmt = (n) => Number(n || 0).toLocaleString("en-US");
  switch (kind) {
    case "voice_80":
      return {
        subject: "OTO DIAL: 80% of your fair-use minutes used",
        title: "You've used 80% of your monthly minutes",
        text: `You've used ${fmt(used)} of ${fmt(cap)} fair-use minutes on your ${planName} plan this cycle. After ${fmt(cap)}, calls continue at $0.015/min from your prepaid wallet.`,
        cta: { label: "Check wallet", href: `${SITE()}/billing#wallet` },
      };
    case "voice_100":
      return {
        subject: "OTO DIAL: fair-use minutes used up",
        title: "You've reached your fair-use minutes",
        text: `You've used all ${fmt(cap)} fair-use minutes on your ${planName} plan this cycle. Calls now continue at $0.015/min from your prepaid wallet until your plan renews. If the wallet is empty, new outbound calls are paused until you top up.`,
        cta: { label: "Top up wallet", href: `${SITE()}/billing#wallet` },
      };
    case "wallet_empty":
      return {
        subject: "OTO DIAL: your prepaid wallet is empty",
        title: "Your prepaid wallet is empty",
        text: "Your prepaid wallet has run out. Texts and extras billed from the wallet are paused until you top up.",
        cta: { label: "Top up wallet", href: `${SITE()}/billing#wallet` },
      };
    case "sdc_flag":
      return {
        subject: "OTO DIAL: action needed on short calls",
        title: "Too many very short calls",
        text: `Over the last 7 days, ${ratio != null ? Math.round(ratio * 1000) / 10 : "over 15"}% of your connected outbound calls lasted 6 seconds or less. Carriers penalize this pattern, so please review your dialing list and call flow. Our team may review your account and pause outbound calling if it continues.`,
        cta: { label: "Open dashboard", href: `${SITE()}/dashboard` },
      };
    case "extra_number_past_due":
      return {
        subject: "OTO DIAL: extra number renewal failed",
        title: "We couldn't renew your extra number",
        text: `Your extra number ${phoneNumber || ""} costs $3.99/mo from your prepaid wallet, and the wallet doesn't have enough funds. Top up to keep the number in good standing; buying more numbers is paused until then.`,
        cta: { label: "Top up wallet", href: `${SITE()}/billing#wallet` },
      };
    default:
      return null;
  }
}

export async function sendFairUseNotice(userId, opts = {}) {
  // Usage-threshold notices would reveal the internal monthly cap, so they are not sent to users.
  if (opts.kind === "voice_80" || opts.kind === "voice_100") return { ok: true, skipped: true };
  const notice = buildNotice(opts.kind, opts);
  if (!notice) return { ok: false };
  try {
    const { sendPushToUser } = await import("./pushService.js");
    await sendPushToUser(userId, { title: notice.title, body: notice.text, data: { url: notice.cta?.href || "/dashboard" } });
  } catch {
    /* push optional */
  }
  if (String(process.env.DIALER_NOTIFY_EMAILS || "true").toLowerCase() === "false") return { ok: true, email: false };
  try {
    const user = await User.findById(userId).select("email name firstName").lean();
    if (!user?.email) return { ok: true, email: false };
    const { sendEmailSafe } = await import("./email.service.js");
    await sendEmailSafe(
      {
        to: user.email,
        subject: notice.subject,
        html: layout(notice.title, `<p>Hi ${esc(user.firstName || user.name || "there")},</p><p>${esc(notice.text)}</p>`, notice.cta),
        emailType: `dialer_${opts.kind}`,
        templateUsed: "dialerFairUseNotice",
      },
      `dialer_${opts.kind}`
    );
    return { ok: true, email: true };
  } catch (err) {
    console.warn("[FAIR USE] notice email failed", err?.message || err);
    return { ok: false };
  }
}

export default { sendFairUseNotice, buildNotice };

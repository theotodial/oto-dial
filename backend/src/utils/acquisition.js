const clip = (v, n) => (typeof v === "string" || typeof v === "number" ? String(v) : "").trim().slice(0, n);

export function sanitizeAcquisition(raw = {}) {
  if (!raw || typeof raw !== "object") raw = {};
  const intent = clip(raw.productIntent, 20).toLowerCase() === "otovoice" ? "otovoice" : "otodial";
  let referrer = clip(raw.referrer, 120).toLowerCase();
  if (referrer.includes("://")) {
    try {
      referrer = new URL(referrer).hostname.replace(/^www\./, "");
    } catch {
      /* keep clipped value */
    }
  }
  referrer = referrer.replace(/^www\./, "");
  if (!referrer) referrer = "direct";
  const landing = clip(raw.landingPath, 240) || "/";
  const capturedRaw = clip(raw.capturedAt, 40);
  const capturedAt = capturedRaw ? new Date(capturedRaw) : new Date();
  return {
    utm_source: clip(raw.utm_source, 80),
    utm_medium: clip(raw.utm_medium, 80),
    utm_campaign: clip(raw.utm_campaign, 120),
    utm_term: clip(raw.utm_term, 120),
    referrer,
    landingPath: landing.startsWith("/") ? landing : `/${landing}`,
    productIntent: intent,
    capturedAt: Number.isNaN(capturedAt.getTime()) ? new Date() : capturedAt,
  };
}

export function classifyReferrer(referrer, utmSource = "") {
  const host = String(utmSource || referrer || "direct").toLowerCase();
  if (!host || host === "direct") return { channel: "Direct", source: "direct" };
  if (/(^|\.)google\./.test(host) || host === "google") return { channel: "Organic Search", source: "google" };
  if (/(^|\.)bing\./.test(host) || host === "bing") return { channel: "Organic Search", source: "bing" };
  if (host.includes("chatgpt.com") || host.includes("openai.com") || host.includes("chat.openai")) return { channel: "AI Assistants", source: host };
  if (host.includes("perplexity.ai")) return { channel: "AI Assistants", source: "perplexity.ai" };
  if (host.includes("claude.ai") || host.includes("anthropic.com")) return { channel: "AI Assistants", source: host };
  if (host.includes("x.com") || host.includes("twitter.com")) return { channel: "Social", source: "x.com" };
  if (host.includes("reddit.com")) return { channel: "Social", source: "reddit.com" };
  if (host.includes("youtube.com") || host.includes("youtu.be")) return { channel: "Social", source: "youtube.com" };
  return { channel: "Referral", source: host };
}

export function maskEmail(email) {
  const s = String(email || "");
  const [user, domain] = s.split("@");
  if (!domain) return "hidden";
  const keep = user.slice(0, 1) || "*";
  return `${keep}***@${domain}`;
}

import crypto from "node:crypto";

/**
 * BYO SIP (inbound): each agent can get its own unguessable SIP address on the OTO Voice AI Call Control app,
 * e.g. sip:ov3f9a...@otodial-ai.sip.telnyx.com. A customer's PBX / SIP trunk / softphone forwards calls to it
 * and the agent answers exactly like an inbound phone call (same engine, same billing, same logs).
 * Outbound through a customer's own trunk is not offered (see docs/otovoice-market-readiness.md section 8).
 */
export const SIP_USER_RE = /^ov[a-f0-9]{20}$/;
export const newSipUser = () => "ov" + crypto.randomBytes(10).toString("hex");

export function sipSubdomain(env = process.env) {
  const s = String(env.OTOVOICE_SIP_SUBDOMAIN || "").trim().toLowerCase();
  return /^[a-z0-9][a-z0-9-]{2,40}$/.test(s) ? s : "";
}

export function sipAddress(user, env = process.env) {
  const sub = sipSubdomain(env);
  return sub && SIP_USER_RE.test(String(user || "")) ? "sip:" + user + "@" + sub + ".sip.telnyx.com" : "";
}

/** The SIP user part of a Telnyx "to" value when it is a SIP URI on our subdomain; "" for phone numbers. */
export function sipUserFromTo(raw, env = process.env) {
  const s = String(raw || "").trim().toLowerCase().replace(/^sips?:/, "");
  if (!s.includes("@")) return "";
  const [user, hostPart] = s.split("@");
  const host = String(hostPart || "").split(/[;:>]/)[0];
  const sub = sipSubdomain(env);
  if (sub && host && host !== sub + ".sip.telnyx.com") return "";
  return SIP_USER_RE.test(user) ? user : "";
}

/** Caller id from a SIP "from" value: E.164 when the user part is a number, otherwise the SIP user (clipped). */
export function sipCaller(raw, toE164) {
  const s = String(raw || "").trim().replace(/^sips?:/i, "");
  const user = s.split("@")[0];
  return toE164(user) || user.replace(/[^\w.+-]/g, "").slice(0, 40) || "sip";
}

export function normalizeSip(input = {}, existing = null) {
  const user = existing?.user && SIP_USER_RE.test(existing.user) ? existing.user : newSipUser();
  const n = Math.round(Number(input.callsPerHour));
  return {
    sipUri: {
      enabled: Boolean(input.enabled),
      user,
      callsPerHour: Number.isFinite(n) ? Math.max(1, Math.min(200, n)) : existing?.callsPerHour || 30,
    },
  };
}

const hits = new Map(); // agentId -> [ts]
export function allowSipCall(agentId, max = 30, now = Date.now()) {
  const list = (hits.get(agentId) || []).filter((t) => now - t < 3600_000);
  if (list.length >= max) {
    hits.set(agentId, list);
    return false;
  }
  list.push(now);
  hits.set(agentId, list);
  return true;
}
export const __test = { hits };

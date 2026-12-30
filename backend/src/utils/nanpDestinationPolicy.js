/**
 * OTO DIAL outbound destination policy: US/Canada NANP only.
 * Premium 900/976 and high-cost Caribbean +1 NPAs are hard-blocked so Telnyx
 * never bills those routes unless an admin later enables a pre-funded exception.
 */

const US_CA_BLOCKED_NPA = new Set([
  "900",
  "976",
  // Caribbean / non-US+CA NANP
  "242", "246", "264", "268", "284", "340", "345", "441", "473",
  "649", "658", "664", "670", "671", "684", "721", "758", "767",
  "784", "787", "809", "829", "849", "868", "869", "876", "939",
]);

const CA_NPA = new Set([
  "204", "226", "236", "249", "250", "263", "289", "306", "343", "354",
  "365", "367", "368", "382", "403", "416", "418", "428", "431", "437",
  "438", "450", "468", "474", "506", "514", "519", "548", "579", "581",
  "584", "587", "600", "604", "613", "639", "647", "672", "683", "705",
  "709", "742", "753", "778", "780", "782", "807", "819", "825", "867",
  "873", "879", "902", "905",
]);

export function nanpDigits(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  if (d.length === 11 && d.startsWith("1")) return d;
  if (d.length === 10) return `1${d}`;
  return d;
}

export function npaOf(raw) {
  const d = nanpDigits(raw);
  return d.length === 11 && d.startsWith("1") ? d.slice(1, 4) : "";
}

export function evaluateNanpDestination(raw, env = process.env) {
  const digits = nanpDigits(raw);
  if (!(digits.length === 11 && digits.startsWith("1"))) {
    return {
      ok: false,
      code: "DESTINATION_NOT_NANP",
      error: "Outbound calls and SMS are limited to US and Canada (+1) numbers.",
    };
  }
  const npa = digits.slice(1, 4);
  if (US_CA_BLOCKED_NPA.has(npa)) {
    const premium = npa === "900" || npa === "976";
    return {
      ok: false,
      code: premium ? "PREMIUM_RATE_BLOCKED" : "CARIBBEAN_NANP_BLOCKED",
      error: premium
        ? "Premium-rate numbers (900/976) are blocked."
        : "This +1 destination is outside US/Canada and is blocked.",
      npa,
    };
  }
  const allowIntl = String(env.DIALER_ALLOW_PREMIUM_INTERNATIONAL || "").toLowerCase() === "true";
  if (allowIntl) return { ok: true, npa, country: CA_NPA.has(npa) ? "CA" : "US" };
  return { ok: true, npa, country: CA_NPA.has(npa) ? "CA" : "US" };
}

export default { evaluateNanpDestination, nanpDigits, npaOf };

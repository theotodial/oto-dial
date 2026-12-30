
/**
 * Destination guard for OTO DIAL outbound calls (anti-bleed).
 * Allows only US and Canadian geographic numbers. Blocks:
 *  - other +1 countries/territories that share the NANP (Caribbean, Bermuda, US territories billed higher),
 *  - premium-rate 900, and non-geographic / special service area codes (500, 521-529, 533, 544, 566, 577, 588, 600, 622, 700, 710).
 */
const NON_US_CA_NANP = new Set([
  "242", "246", "264", "268", "284", "340", "345", "441", "473", "649", "658", "664", "670", "671", "684",
  "721", "758", "767", "784", "787", "809", "829", "849", "868", "869", "876", "939",
]);
const PREMIUM_OR_SPECIAL = new Set(["900", "500", "521", "522", "523", "524", "525", "526", "527", "528", "529", "533", "544", "566", "577", "588", "600", "622", "700", "710"]);

export const DESTINATION_BLOCKED_ERROR = "This destination is not supported. Only US and Canada numbers can be called.";

export function checkDialerDestination(destination) {
  const digits = String(destination ?? "").replace(/\D/g, "");
  const n = digits.length === 10 ? "1" + digits : digits;
  if (n.length !== 11 || !n.startsWith("1")) return { allowed: false, error: DESTINATION_BLOCKED_ERROR, reason: "not_nanp" };
  const npa = n.slice(1, 4);
  const nxx = n.slice(4, 7);
  if (NON_US_CA_NANP.has(npa)) return { allowed: false, error: DESTINATION_BLOCKED_ERROR, reason: "non_us_ca_nanp" };
  if (PREMIUM_OR_SPECIAL.has(npa)) return { allowed: false, error: DESTINATION_BLOCKED_ERROR, reason: "premium_or_special" };
  if (nxx === "976") return { allowed: false, error: DESTINATION_BLOCKED_ERROR, reason: "premium_976" };
  return { allowed: true };
}

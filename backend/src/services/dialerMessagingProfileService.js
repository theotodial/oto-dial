
/**
 * Keeps each OTO DIAL number's Telnyx messaging profile in line with its owner's plan.
 *
 * Telnyx only accepts (and bills) inbound messages for numbers attached to a messaging profile.
 *  - Super with an active subscription: number attached to TELNYX_MESSAGING_PROFILE_ID.
 *  - Basic (no SMS), cancelled/expired plan, or no plan: number detached (messaging_profile_id = null),
 *    so inbound SMS/MMS is refused by Telnyx and not billed.
 * Only numbers recorded in our PhoneNumber collection with status "active" are touched.
 * Runs periodically from the fair-use worker, so plan changes (Basic->Super, Super->Basic, cancel)
 * are applied within one interval. Idempotent.
 */
import PhoneNumber from "../models/PhoneNumber.js";
import Subscription from "../models/Subscription.js";
import { resolveDialerPlanKey } from "../config/dialerPlans.js";

const TELNYX = "https://api.telnyx.com/v2";

async function telnyx(method, path, body) {
  const key = String(process.env.TELNYX_API_KEY || "").trim();
  if (!key) throw new Error("TELNYX_API_KEY missing");
  const res = await fetch(TELNYX + path, {
    method,
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json", Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
  });
  const json = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error("Telnyx " + method + " " + path + " -> " + res.status + " " + JSON.stringify(json?.errors || "").slice(0, 200));
  return json;
}

export async function desiredMessagingEnabled(userId) {
  if (!userId) return false;
  try {
    const { resolveDialerSmsAccess } = await import("./dialerSmsCapabilityService.js");
    const access = await resolveDialerSmsAccess(userId);
    if (access.fairUse) return Boolean(access.allowed);
  } catch {
    /* fall through to plan check */
  }
  const sub = await Subscription.findOne({ userId, status: "active" }).sort({ createdAt: -1 }).lean();
  if (!sub) return false;
  const planKey = resolveDialerPlanKey(sub);
  if (planKey === "basic") return false;
  return true; // Super, or a non-dialer plan (unchanged behaviour)
}

export async function syncMessagingProfiles({ dryRun = false } = {}) {
  const profileId = String(process.env.TELNYX_MESSAGING_PROFILE_ID || "").trim();
  const out = { checked: 0, attached: 0, detached: 0, errors: [], changes: [] };
  const list = await telnyx("GET", "/phone_numbers?page[size]=250");
  const byNumber = new Map((list.data || []).map((n) => [String(n.phone_number), n]));
  const owned = await PhoneNumber.find({ status: "active" }).select("phoneNumber userId").lean();
  for (const row of owned) {
    const tn = byNumber.get(String(row.phoneNumber));
    if (!tn) continue;
    out.checked += 1;
    const enable = await desiredMessagingEnabled(row.userId);
    const current = tn.messaging_profile_id || null;
    try {
      if (enable && profileId && current !== profileId) {
        if (!dryRun) await telnyx("PATCH", "/phone_numbers/" + tn.id + "/messaging", { messaging_profile_id: profileId });
        out.attached += 1;
        out.changes.push({ number: row.phoneNumber, action: "attach" });
      } else if (!enable && current) {
        if (!dryRun) await telnyx("PATCH", "/phone_numbers/" + tn.id + "/messaging", { messaging_profile_id: null });
        out.detached += 1;
        out.changes.push({ number: row.phoneNumber, action: "detach" });
      }
    } catch (err) {
      out.errors.push({ number: row.phoneNumber, error: err?.message || String(err) });
    }
  }
  if (out.changes.length || out.errors.length) console.log("[MESSAGING PROFILE SYNC]", JSON.stringify(out));
  return out;
}

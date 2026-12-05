/**
 * Telnyx number inventory <-> Mongo PhoneNumber reconciliation.
 *
 * Telnyx sends no webhook when a number is deleted from the portal/API, so Mongo kept
 * showing deleted numbers as "active" (numbers pages, admin views, cost reports, DID routing).
 * This service is the single place that:
 *   - reads the authoritative Telnyx inventory (fails closed on any API problem),
 *   - marks DB numbers that no longer exist on Telnyx as released (never deletes docs,
 *     never charges/refunds anything),
 *   - releases a number on Telnyx + locally for the app's own admin release flow.
 */
import PhoneNumber from "../models/PhoneNumber.js";
import User from "../models/User.js";
import { emitUserStateResyncRequired } from "../events/smsEvents.js";

const TELNYX_API = "https://api.telnyx.com/v2";
const PAGE_SIZE = 250;
const MAX_PAGES = 40;

function authHeaders() {
  const key = process.env.TELNYX_API_KEY;
  if (!key) throw new Error("telnyx_api_key_missing");
  return { Authorization: `Bearer ${key}`, Accept: "application/json" };
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

/** fetch with auth, timeout, and polite retry on 429/5xx (Telnyx rate-limits bursts). */
async function telnyxFetch(path, init = {}) {
  let attempt = 0;
  for (;;) {
    attempt += 1;
    const res = await fetch(`${TELNYX_API}${path}`, {
      ...init,
      headers: { ...authHeaders(), ...(init.headers || {}) },
      signal: AbortSignal.timeout(20_000),
    });
    if ((res.status === 429 || res.status >= 500) && attempt < 5) {
      const retryAfter = Number(res.headers.get("retry-after"));
      await sleep(Number.isFinite(retryAfter) && retryAfter > 0 ? Math.min(retryAfter, 20) * 1000 : 1500 * attempt);
      continue;
    }
    return res;
  }
}

/** Full inventory as Map<e164, {id,status}>. Throws on any non-2xx / malformed response. */
export async function fetchTelnyxInventory() {
  const byPhone = new Map();
  let page = 1;
  let totalPages = 1;
  while (page <= totalPages) {
    if (page > MAX_PAGES) throw new Error("telnyx_inventory_too_many_pages");
    const res = await telnyxFetch(
      `/phone_numbers?page%5Bnumber%5D=${page}&page%5Bsize%5D=${PAGE_SIZE}`
    );
    if (!res.ok) throw new Error(`telnyx_inventory_http_${res.status}`);
    const json = await res.json();
    if (!Array.isArray(json?.data)) throw new Error("telnyx_inventory_malformed");
    totalPages = Number(json?.meta?.total_pages || 1);
    for (const n of json.data) {
      if (n?.phone_number) byPhone.set(String(n.phone_number), { id: n.id, status: n.status });
    }
    page += 1;
  }
  return byPhone;
}

/** Targeted lookup used to double-confirm absence before releasing locally. */
export async function lookupTelnyxNumber(e164) {
  const res = await telnyxFetch(
    `/phone_numbers?filter%5Bphone_number%5D=${encodeURIComponent(e164)}&page%5Bsize%5D=5`
  );
  if (!res.ok) throw new Error(`telnyx_lookup_http_${res.status}`);
  const json = await res.json();
  if (!Array.isArray(json?.data)) throw new Error("telnyx_lookup_malformed");
  return json.data.find((n) => n.phone_number === e164) || null;
}

async function refreshFreeSwitchRouting(log) {
  try {
    const { syncDidOwners } = await import("./freeswitch/fsTelephonyService.js");
    await syncDidOwners();
  } catch (err) {
    log?.("warning", "number_sync_fs_did_sync_failed", { error: err?.message || String(err) });
  }
}

/**
 * Mark one PhoneNumber doc released (no hard delete). Idempotent.
 * Clears legacy per-user reference and tells connected clients to refetch.
 */
export async function markNumberReleasedLocally(doc, reason, { syncRouting = true, log } = {}) {
  const now = new Date();
  await PhoneNumber.updateOne(
    { _id: doc._id },
    { $set: { status: "released", isActive: false, releasedAt: now, releasedReason: reason } }
  );
  if (doc.userId) {
    await User.updateOne(
      { _id: doc.userId, telnyxNumber: doc.phoneNumber },
      { $set: { telnyxNumber: null } }
    ).catch(() => {});
    try {
      emitUserStateResyncRequired(String(doc.userId), { reason: "phone_number_released" });
    } catch {
      /* socket layer optional */
    }
  }
  if (syncRouting) await refreshFreeSwitchRouting(log);
}

/**
 * Reconcile Mongo against Telnyx.
 * Safeguards: Telnyx API error / empty inventory => no changes; per-number re-confirmation;
 * mass-change cap (skipped unless force) -> logged and left for manual/admin review.
 */
export async function reconcileNumbersWithTelnyx({
  dryRun = false,
  force = false,
  maxChanges = Number(process.env.NUMBER_SYNC_MAX_CHANGES || 10),
  maxFraction = Number(process.env.NUMBER_SYNC_MAX_FRACTION || 0.5),
  log = () => {},
} = {}) {
  let inventory;
  try {
    inventory = await fetchTelnyxInventory();
  } catch (err) {
    log("warning", "number_sync_skipped_telnyx_error", { error: err?.message || String(err) });
    return { skipped: true, reason: "telnyx_error", error: err?.message || String(err) };
  }

  const active = await PhoneNumber.find({ $or: [{ status: "active" }, { isActive: true }] })
    .select("_id userId phoneNumber status isActive")
    .lean();

  if (inventory.size === 0 && active.length > 0) {
    log("warning", "number_sync_skipped_empty_inventory", { dbActive: active.length });
    return { skipped: true, reason: "empty_inventory", dbActive: active.length };
  }

  const missing = active.filter((n) => !inventory.has(n.phoneNumber));
  const result = {
    skipped: false,
    dryRun,
    telnyxCount: inventory.size,
    dbActive: active.length,
    missing: missing.length,
    released: [],
    stillOnTelnyx: [],
  };
  if (!missing.length) return result;

  const cap = Math.min(maxChanges, Math.max(1, Math.floor(active.length * maxFraction)));
  if (!force && missing.length > cap) {
    log("critical", "number_sync_mass_change_blocked", {
      missing: missing.length,
      cap,
      dbActive: active.length,
      numbers: missing.map((m) => m.phoneNumber),
    });
    result.skipped = true;
    result.reason = "mass_change_cap";
    result.cap = cap;
    return result;
  }

  for (const doc of missing) {
    await sleep(Number(process.env.NUMBER_SYNC_CONFIRM_DELAY_MS || 700));
    let confirmed;
    try {
      confirmed = await lookupTelnyxNumber(doc.phoneNumber);
    } catch (err) {
      log("warning", "number_sync_confirm_failed", { phoneNumber: doc.phoneNumber, error: err?.message });
      continue;
    }
    if (confirmed) {
      result.stillOnTelnyx.push(doc.phoneNumber);
      continue;
    }
    if (!dryRun) {
      await markNumberReleasedLocally(doc, "missing_from_telnyx", { syncRouting: false, log });
    }
    result.released.push({ phoneNumber: doc.phoneNumber, userId: doc.userId ? String(doc.userId) : null });
  }

  if (!dryRun && result.released.length) {
    await refreshFreeSwitchRouting(log);
    log("warning", "number_sync_released_missing_numbers", {
      count: result.released.length,
      numbers: result.released.map((r) => r.phoneNumber),
    });
  }
  return result;
}

/**
 * App-level release: delete the number on Telnyx (billing stops there), then mark released locally.
 * If Telnyx no longer has it, that's fine (already gone). Throws on any other Telnyx failure so the
 * DB is never marked released while the number is still being billed.
 */
export async function releaseNumberEverywhere(doc, reason = "released_by_app", { log } = {}) {
  const remote = await lookupTelnyxNumber(doc.phoneNumber);
  let telnyxDeleted = false;
  if (remote?.id) {
    const res = await telnyxFetch(`/phone_numbers/${encodeURIComponent(remote.id)}`, { method: "DELETE" });
    if (!res.ok && res.status !== 404) {
      throw new Error(`telnyx_delete_http_${res.status}`);
    }
    telnyxDeleted = true;
  }
  await markNumberReleasedLocally(doc, reason, { log });
  return { telnyxDeleted };
}

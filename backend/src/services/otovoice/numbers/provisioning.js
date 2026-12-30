import OtoVoiceNumber from "../../../models/otovoice/OtoVoiceNumber.js";
import OtoVoiceIntegration from "../../../models/otovoice/OtoVoiceIntegration.js";
import PhoneNumber from "../../../models/PhoneNumber.js";

/**
 * OTO Voice number search / purchase / release on Telnyx (REST, no dialer code touched).
 * New numbers are ordered straight onto the OTO Voice AI connection so inbound calls reach the agent.
 */

export const NUMBER_TYPES = Object.freeze(["local", "toll_free"]);
export const COUNTRIES = Object.freeze(["US", "CA"]);

export function numbersConfig(env = process.env) {
  return {
    apiKey: String(env.TELNYX_API_KEY || "").trim(),
    // FreeSWITCH transport: new AI numbers go on the Elastic SIP trunk connection that points at FreeSWITCH.
    connectionId: String((String(env.OTOVOICE_PHONE_TRANSPORT || "").trim().toLowerCase() === "freeswitch" && env.OTOVOICE_FS_NUMBER_CONNECTION_ID) || env.OTOVOICE_NUMBER_CONNECTION_ID || env.OTOVOICE_TELNYX_CONNECTION_ID || "").trim(),
    maxMonthlyUsd: Number(env.OTOVOICE_MAX_NUMBER_MONTHLY_COST || 2),
    maxUpfrontUsd: Number(env.OTOVOICE_MAX_NUMBER_UPFRONT_COST || 2),
  };
}

export function numbersEnabled(env = process.env) {
  const c = numbersConfig(env);
  return Boolean(c.apiKey && c.connectionId);
}

async function telnyx(method, path, { body, query, apiKey, fetchImpl = fetch } = {}) {
  const url = new URL("https://api.telnyx.com/v2" + path);
  for (const [k, v] of Object.entries(query || {})) {
    if (Array.isArray(v)) v.forEach((x) => url.searchParams.append(k, x));
    else if (v !== undefined && v !== null && v !== "") url.searchParams.set(k, String(v));
  }
  const res = await fetchImpl(url.toString(), {
    method,
    headers: { Authorization: "Bearer " + apiKey, "Content-Type": "application/json", Accept: "application/json" },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let data = null;
  try { data = await res.json(); } catch { data = null; }
  return { ok: res.ok, status: res.status, data };
}

const errText = (data) => {
  const e = Array.isArray(data?.errors) ? data.errors[0] : null;
  return e ? String(e.detail || e.title || e.code || "carrier_error").slice(0, 200) : "carrier_error";
};

function region(row) {
  const r = Object.fromEntries((row?.region_information || []).map((x) => [x.region_type, x.region_name]));
  const place = r.location || r.rate_center ? String(r.location || r.rate_center).toLowerCase().replace(/\b\w/g, (c) => c.toUpperCase()) : "";
  return [place, r.state ? String(r.state).toUpperCase() : ""].filter(Boolean).join(", ");
}

export function toNanpE164(raw) {
  const d = String(raw || "").replace(/\D/g, "");
  const e = d.length === 10 ? "+1" + d : d.length === 11 && d.startsWith("1") ? "+" + d : "";
  return /^\+1[2-9]\d{2}[2-9]\d{6}$/.test(e) ? e : "";
}

/** Search purchasable numbers; only voice-capable numbers inside the cost cap are returned. */
export async function searchNumbers({ country = "US", type = "local", areaCode = "", contains = "", limit = 20 } = {}, { env = process.env, fetchImpl } = {}) {
  const cfg = numbersConfig(env);
  if (!cfg.apiKey) return { ok: false, status: 503, error: "carrier_not_configured" };
  const cc = COUNTRIES.includes(String(country).toUpperCase()) ? String(country).toUpperCase() : "US";
  const t = NUMBER_TYPES.includes(type) ? type : "local";
  const ac = String(areaCode || "").replace(/\D/g, "").slice(0, 3);
  const digits = String(contains || "").replace(/\D/g, "").slice(0, 7);
  const r = await telnyx("GET", "/available_phone_numbers", {
    apiKey: cfg.apiKey,
    fetchImpl,
    query: {
      "filter[country_code]": cc,
      "filter[phone_number_type]": t,
      "filter[features][]": ["voice"],
      "filter[limit]": Math.min(40, Math.max(1, Number(limit) || 20)),
      ...(ac.length === 3 && t === "local" ? { "filter[national_destination_code]": ac } : {}),
      ...(digits.length >= 3 ? { "filter[phone_number][contains]": digits } : {}),
    },
  });
  if (!r.ok) return { ok: false, status: 502, error: "search_failed", detail: errText(r.data) };
  const numbers = (r.data?.data || [])
    .filter((row) => toNanpE164(row.phone_number) && (row.features || []).some((f) => f?.name === "voice"))
    .filter((row) => Number(row.cost_information?.monthly_cost ?? 99) <= cfg.maxMonthlyUsd && Number(row.cost_information?.upfront_cost ?? 99) <= cfg.maxUpfrontUsd)
    .map((row) => ({ phoneNumber: row.phone_number, type: row.phone_number_type || t, country: cc, region: region(row), sms: (row.features || []).some((f) => f?.name === "sms") }));
  return { ok: true, numbers };
}

/** Exact-number availability check right before ordering (also enforces the cost cap). */
export async function confirmAvailable(phoneNumber, { country = "US", type = "local" } = {}, deps = {}) {
  const e = toNanpE164(phoneNumber);
  if (!e) return null;
  const found = await searchNumbers({ country, type, contains: e.slice(-7), limit: 40 }, deps);
  return found.ok ? found.numbers.find((n) => n.phoneNumber === e) || null : null;
}

/** Order on Telnyx, create the PhoneNumber row, optionally route to an agent. Idempotent per OtoVoiceNumber. */
export async function provisionNumber(numberId, deps = {}) {
  const N = deps.OtoVoiceNumber || OtoVoiceNumber;
  const P = deps.PhoneNumber || PhoneNumber;
  const I = deps.OtoVoiceIntegration || OtoVoiceIntegration;
  const cfg = numbersConfig(deps.env);
  const doc = await N.findById(numberId).lean();
  if (!doc) return { ok: false, error: "not_found" };
  if (doc.status === "active") return { ok: true, already: true, number: doc };
  if (!cfg.apiKey || !cfg.connectionId) {
    await N.updateOne({ _id: doc._id }, { $set: { status: "failed", error: "Number ordering is not configured on the server." } });
    return { ok: false, error: "carrier_not_configured" };
  }
  const taken = await P.findOne({ phoneNumber: doc.phoneNumber, status: "active" }).lean();
  if (taken && String(taken.userId) !== String(doc.userId)) {
    await N.updateOne({ _id: doc._id }, { $set: { status: "failed", error: "That number was just taken. Pick another one." } });
    return { ok: false, error: "number_taken" };
  }
  await N.updateOne({ _id: doc._id }, { $set: { status: "provisioning", error: "" } });

  let lock = deps.lock || null;
  if (!lock && deps.acquireLock === true) {
    try {
      const { acquireOtoVoiceNumberLock, loadWalletForCap } = await import("./provisioningLock.js");
      const wallet = deps.wallet || (await loadWalletForCap(doc.userId).catch(() => null));
      const acquired = await (deps.acquireOtoVoiceNumberLock || acquireOtoVoiceNumberLock)({
        tenantId: doc.userId,
        idempotencyKey: deps.idempotencyKey,
        phoneNumber: doc.phoneNumber,
        wallet,
      });
      lock = acquired.lock;
    } catch (err) {
      if (err?.status === 409) {
        await N.updateOne({ _id: doc._id }, { $set: { status: "failed", error: err.message } });
        return { ok: false, error: err.code || "purchase_in_flight", status: 409 };
      }
      // Tests without Mongo still provision; production acquire failures other than duplicate are rethrown.
      if (process.env.NODE_ENV !== "test" && deps.requireLock) throw err;
    }
  }

  const order = await telnyx("POST", "/number_orders", {
    apiKey: cfg.apiKey,
    fetchImpl: deps.fetchImpl,
    body: { phone_numbers: [{ phone_number: doc.phoneNumber }], connection_id: cfg.connectionId, customer_reference: "otovoice:" + String(doc.userId) },
  }).catch((err) => ({ ok: false, data: { errors: [{ detail: err.message }] } }));
  if (!order.ok) {
    const reason = errText(order.data);
    await N.updateOne({ _id: doc._id }, { $set: { status: "failed", error: "The carrier could not reserve this number (" + reason + "). Pick another one." } });
    if (lock?._id) {
      const { releaseOtoVoiceNumberLock } = await import("./provisioningLock.js");
      await releaseOtoVoiceNumberLock(lock._id, "rolled_back", reason).catch(() => {});
    }
    console.warn("[OtoVoice Numbers] order failed number=" + doc.phoneNumber + " reason=" + reason);
    return { ok: false, error: "order_failed", detail: reason };
  }
  const orderId = String(order.data?.data?.id || "");
  // The phone-number id appears shortly after the order; fall back to the order id (as the dialer does).
  let numberRecordId = "";
  for (let i = 0; i < (deps.lookupAttempts ?? 3) && !numberRecordId; i += 1) {
    if (i) await new Promise((r) => setTimeout(r, deps.lookupDelayMs ?? 1500));
    const look = await telnyx("GET", "/phone_numbers", { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl, query: { "filter[phone_number]": doc.phoneNumber } }).catch(() => ({ ok: false }));
    numberRecordId = String(look?.data?.data?.[0]?.id || "");
  }
  const country = doc.countryCode === "CA" ? { country: "Canada", countryCode: "CA", countryName: "Canada" } : { country: "United States", countryCode: "US", countryName: "United States" };
  try {
    if (deps.persistFail) throw new Error("simulated_db_error");
    await P.findOneAndUpdate(
      { phoneNumber: doc.phoneNumber },
      { $set: { userId: doc.userId, status: "active", isActive: true, telnyxPhoneNumberId: numberRecordId || orderId, releasedAt: null, releasedReason: null, ...country, monthlyCost: doc.monthlyCostUsd || 0 } },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    );
    await N.updateOne({ _id: doc._id }, { $set: { status: "active", telnyxOrderId: orderId, telnyxPhoneNumberId: numberRecordId, connectionId: cfg.connectionId, activatedAt: new Date(), error: "" } });
    if (doc.agentId) {
      await I.findOneAndUpdate({ userId: doc.userId }, { $pull: { numberRoutes: { phoneNumber: doc.phoneNumber } } }, { upsert: true });
      await I.findOneAndUpdate({ userId: doc.userId }, { $push: { numberRoutes: { phoneNumber: doc.phoneNumber, agentId: doc.agentId, direction: "both", enabled: true, updatedAt: new Date() } } }, { upsert: true });
    }
    if (lock?._id) {
      const { completeOtoVoiceNumberLock } = await import("./provisioningLock.js");
      await completeOtoVoiceNumberLock(lock._id, numberRecordId).catch(() => {});
    }
  } catch (persistErr) {
    const { rollbackFailedOtoVoiceNumberPurchase } = await import("./provisioningLock.js");
    const rolled = await (deps.rollbackFailedOtoVoiceNumberPurchase || rollbackFailedOtoVoiceNumberPurchase)({
      lock,
      phoneNumber: doc.phoneNumber,
      telnyxPhoneNumberId: numberRecordId,
      reason: persistErr.message || "local_persist_failed",
      tenantId: doc.userId,
      env: deps.env,
      fetchImpl: deps.fetchImpl || fetch,
    }).catch(() => ({ released: false, quarantined: true }));
    await N.updateOne({ _id: doc._id }, { $set: { status: rolled.quarantined ? "orphan_quarantine" : "failed", error: "Purchase rolled back after a save error.", telnyxOrderId: orderId, telnyxPhoneNumberId: numberRecordId } }).catch(() => {});
    return { ok: false, error: "persist_failed", rolledBack: Boolean(rolled.released), quarantined: Boolean(rolled.quarantined) };
  }
  console.log("[OtoVoice Numbers] provisioned number=" + doc.phoneNumber + " source=" + doc.source);
  return { ok: true, orderId, telnyxPhoneNumberId: numberRecordId };
}

/** Release on Telnyx + mark released everywhere. Caller cancels any Stripe add-on first. */
export async function releaseNumber(numberId, deps = {}) {
  const N = deps.OtoVoiceNumber || OtoVoiceNumber;
  const P = deps.PhoneNumber || PhoneNumber;
  const I = deps.OtoVoiceIntegration || OtoVoiceIntegration;
  const cfg = numbersConfig(deps.env);
  const doc = await N.findById(numberId).lean();
  if (!doc || doc.status === "released") return { ok: true, already: true };
  if (["active", "past_due"].includes(doc.status) || doc.telnyxOrderId) {
    let id = doc.telnyxPhoneNumberId;
    if (!id) {
      const look = await telnyx("GET", "/phone_numbers", { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl, query: { "filter[phone_number]": doc.phoneNumber } }).catch(() => ({ ok: false }));
      id = String(look?.data?.data?.[0]?.id || "");
    }
    if (id) {
      const del = await telnyx("DELETE", "/phone_numbers/" + encodeURIComponent(id), { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl }).catch(() => ({ ok: false, status: 0 }));
      if (!del.ok && del.status !== 404) return { ok: false, error: "release_failed", detail: errText(del.data) };
    }
    await P.updateOne({ phoneNumber: doc.phoneNumber, userId: doc.userId }, { $set: { status: "released", isActive: false, releasedAt: new Date(), releasedReason: "otovoice_release" } });
    await I.updateOne({ userId: doc.userId }, { $pull: { numberRoutes: { phoneNumber: doc.phoneNumber } } });
  }
  await N.updateOne({ _id: doc._id }, { $set: { status: "released", releasedAt: new Date() } });
  console.log("[OtoVoice Numbers] released number=" + doc.phoneNumber);
  return { ok: true };
}

export async function planNumbersInUse(userId, N = OtoVoiceNumber) {
  return N.countDocuments({ userId, source: "plan", status: { $in: ["provisioning", "active"] } });
}

export function cleanCallerName(raw) {
  const v = String(raw ?? "").replace(/\s+/g, " ").trim().toUpperCase();
  return /^[A-Z0-9 ]{1,15}$/.test(v) ? v : "";
}

/** Register (or clear) the outbound caller name (CNAM listing) on an OTO Voice number. Free on Telnyx. */
export async function setCallerName(numberId, rawName, deps = {}) {
  const N = deps.OtoVoiceNumber || OtoVoiceNumber;
  const cfg = numbersConfig(deps.env);
  const doc = await N.findById(numberId).lean();
  if (!doc || doc.status !== "active") return { ok: false, error: "not_active" };
  if (doc.numberType === "toll_free") return { ok: false, error: "toll_free_no_cnam", message: "Toll-free numbers can't show a caller name. Use a local number." };
  const clear = String(rawName ?? "").trim() === "";
  const name = clear ? "" : cleanCallerName(rawName);
  if (!clear && !name) return { ok: false, error: "invalid_name", message: "Use up to 15 letters, numbers and spaces." };
  if (!cfg.apiKey) return { ok: false, error: "carrier_not_configured" };
  let id = doc.telnyxPhoneNumberId;
  if (!id) {
    const look = await telnyx("GET", "/phone_numbers", { apiKey: cfg.apiKey, fetchImpl: deps.fetchImpl, query: { "filter[phone_number]": doc.phoneNumber } }).catch(() => ({ ok: false }));
    id = String(look?.data?.data?.[0]?.id || "");
  }
  if (!id) return { ok: false, error: "number_not_found" };
  const r = await telnyx("PATCH", "/phone_numbers/" + encodeURIComponent(id) + "/voice", {
    apiKey: cfg.apiKey,
    fetchImpl: deps.fetchImpl,
    body: { cnam_listing: clear ? { cnam_listing_enabled: false } : { cnam_listing_enabled: true, cnam_listing_details: name } },
  }).catch((err) => ({ ok: false, data: { errors: [{ detail: err.message }] } }));
  if (!r.ok) {
    const reason = errText(r.data);
    await N.updateOne({ _id: doc._id }, { $set: { callerNameStatus: "failed", callerNameUpdatedAt: new Date() } });
    return { ok: false, error: "carrier_rejected", message: "The carrier did not accept that name (" + reason + ")." };
  }
  await N.updateOne({ _id: doc._id }, { $set: { callerName: name, callerNameStatus: clear ? "" : "pending", callerNameUpdatedAt: new Date(), ...(id !== doc.telnyxPhoneNumberId ? { telnyxPhoneNumberId: id } : {}) } });
  return { ok: true, callerName: name };
}

/**
 * Trust profile shown next to each number. STIR/SHAKEN: calls from numbers we own on Telnyx are signed
 * with A attestation automatically. Spam-label registration is free via the Free Caller Registry.
 */
export function numberTrust(doc) {
  const owned = doc && ["active", "past_due"].includes(doc.status);
  return {
    stirShaken: owned ? "A" : "",
    callerName: doc?.callerName || "",
    callerNameStatus: doc?.callerName ? (doc.callerNameStatus === "failed" ? "failed" : doc.callerNameUpdatedAt && Date.now() - new Date(doc.callerNameUpdatedAt).getTime() > 72 * 3600 * 1000 ? "live" : "pending") : "",
    cnamSupported: doc?.numberType !== "toll_free",
  };
}

/**
 * Two-phase OTO Voice number purchase: atomic Mongo lock before Telnyx, compensating
 * rollback if Mongo/billing fails after Telnyx succeeds.
 */
import OtoVoiceNumberProvisioningLock from "../../../models/otovoice/OtoVoiceNumberProvisioningLock.js";
import OtoVoiceNumber from "../../../models/otovoice/OtoVoiceNumber.js";
import OtoVoiceWallet from "../../../models/otovoice/OtoVoiceWallet.js";
import PhoneNumber from "../../../models/PhoneNumber.js";
import { createAdminNotification } from "../../adminNotificationService.js";
import { numbersConfig } from "./provisioning.js";

export const OTOVOICE_DEFAULT_NUMBER_CAP = 1;
const OCCUPIED = ["pending_payment", "provisioning", "active", "past_due", "pending_order"];

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function otoVoiceNumberCap(wallet) {
  const override = Number(wallet?.numberLimitOverride || 0);
  if (Number.isFinite(override) && override > 0) return Math.floor(override);
  return OTOVOICE_DEFAULT_NUMBER_CAP;
}

export function normalizeOtoVoiceIdempotencyKey(raw, tenantId, phoneNumber) {
  const given = String(raw || "").trim();
  if (given) return given.slice(0, 200);
  return `ovbuy:${String(tenantId)}:${String(phoneNumber || "").replace(/\D/g, "")}`;
}

export async function countOccupiedOtoVoiceNumbers(tenantId, N = OtoVoiceNumber) {
  return N.countDocuments({ userId: tenantId, status: { $in: OCCUPIED } });
}

export async function acquireOtoVoiceNumberLock({
  tenantId,
  idempotencyKey,
  phoneNumber,
  wallet = null,
  Lock = OtoVoiceNumberProvisioningLock,
  NumberModel = OtoVoiceNumber,
} = {}) {
  if (!tenantId) throw httpError(403, "NO_TENANT", "No tenant");
  const key = normalizeOtoVoiceIdempotencyKey(idempotencyKey, tenantId, phoneNumber);
  const cap = otoVoiceNumberCap(wallet);

  const existingSameKey = await Lock.findOne({ tenantId, idempotencyKey: key });
  if (existingSameKey?.status === "pending_order") {
    throw httpError(409, "PURCHASE_IN_FLIGHT", "A number purchase is already in progress.");
  }
  if (existingSameKey?.status === "completed" && existingSameKey.phoneNumber === phoneNumber) {
    return { lock: existingSameKey, alreadyCompleted: true, idempotencyKey: key };
  }

  const occupied = await countOccupiedOtoVoiceNumbers(tenantId, NumberModel);
  if (occupied >= cap) {
    throw httpError(409, "OTOVOICE_NUMBER_LIMIT", "OTO Voice allows 1 active number unless an admin raises the limit.");
  }

  try {
    if (existingSameKey && ["rolled_back", "orphan_quarantine", "completed"].includes(existingSameKey.status)) {
      existingSameKey.status = "pending_order";
      existingSameKey.phoneNumber = phoneNumber;
      existingSameKey.error = null;
      existingSameKey.telnyxPhoneNumberId = null;
      await existingSameKey.save();
      return { lock: existingSameKey, alreadyCompleted: false, idempotencyKey: key };
    }
    const lock = await Lock.create({
      tenantId,
      idempotencyKey: key,
      phoneNumber,
      status: "pending_order",
    });
    return { lock, alreadyCompleted: false, idempotencyKey: key };
  } catch (err) {
    if (err?.code === 11000) throw httpError(409, "PURCHASE_IN_FLIGHT", "A number purchase is already in progress.");
    throw err;
  }
}

export async function completeOtoVoiceNumberLock(lockId, telnyxPhoneNumberId = null, Lock = OtoVoiceNumberProvisioningLock) {
  if (!lockId) return null;
  return Lock.findByIdAndUpdate(
    lockId,
    { $set: { status: "completed", telnyxPhoneNumberId: telnyxPhoneNumberId || null, error: null } },
    { new: true }
  );
}

export async function releaseOtoVoiceNumberLock(lockId, status = "rolled_back", error = null, Lock = OtoVoiceNumberProvisioningLock) {
  if (!lockId) return null;
  return Lock.findByIdAndUpdate(lockId, { $set: { status, error } }, { new: true });
}

async function deleteTelnyxNumber(phoneNumber, telnyxPhoneNumberId, env = process.env, fetchImpl = fetch) {
  const cfg = numbersConfig(env);
  if (!cfg.apiKey) throw new Error("telnyx_api_key_missing");
  let id = telnyxPhoneNumberId;
  if (!id) {
    const url = new URL("https://api.telnyx.com/v2/phone_numbers");
    url.searchParams.set("filter[phone_number]", phoneNumber);
    const look = await fetchImpl(url.toString(), {
      headers: { Authorization: "Bearer " + cfg.apiKey, Accept: "application/json" },
      signal: AbortSignal.timeout(20000),
    });
    const data = await look.json().catch(() => null);
    id = String(data?.data?.[0]?.id || "");
  }
  if (!id) return { released: true, missing: true };
  const res = await fetchImpl("https://api.telnyx.com/v2/phone_numbers/" + encodeURIComponent(id), {
    method: "DELETE",
    headers: { Authorization: "Bearer " + cfg.apiKey, Accept: "application/json" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok && res.status !== 404) throw new Error("telnyx_delete_http_" + res.status);
  return { released: true };
}

export async function rollbackFailedOtoVoiceNumberPurchase({
  lock,
  phoneNumber,
  telnyxPhoneNumberId = null,
  reason = "local_persist_failed",
  tenantId = null,
  env = process.env,
  fetchImpl = fetch,
  Lock = OtoVoiceNumberProvisioningLock,
} = {}) {
  let released = false;
  let quarantined = false;
  try {
    await deleteTelnyxNumber(phoneNumber, telnyxPhoneNumberId, env, fetchImpl);
    released = true;
  } catch (err) {
    quarantined = true;
    await PhoneNumber.findOneAndUpdate(
      { phoneNumber },
      {
        $set: {
          userId: tenantId || lock?.tenantId || null,
          telnyxPhoneNumberId: telnyxPhoneNumberId || phoneNumber,
          phoneNumber,
          status: "orphan_quarantine",
          isActive: false,
          releasedReason: reason,
        },
      },
      { upsert: true, new: true, setDefaultsOnInsert: true }
    ).catch(() => {});
    await OtoVoiceNumber.updateOne(
      { phoneNumber, userId: tenantId || lock?.tenantId },
      { $set: { status: "orphan_quarantine", error: reason } }
    ).catch(() => {});
    await createAdminNotification({
      type: "system",
      title: "OTO Voice orphan Telnyx number quarantined",
      message: `${phoneNumber} could not be released after a failed OTO Voice purchase (${reason}).`,
      dedupeKey: `otovoice_orphan_quarantine:${phoneNumber}`,
      data: { phoneNumber, telnyxPhoneNumberId, reason, tenantId: tenantId ? String(tenantId) : null, error: err?.message || String(err) },
    }).catch(() => {});
  }

  if (lock?._id) {
    await Lock.findByIdAndUpdate(lock._id, {
      $set: {
        status: quarantined ? "orphan_quarantine" : "rolled_back",
        telnyxPhoneNumberId: telnyxPhoneNumberId || null,
        error: reason,
      },
    }).catch(() => {});
  }

  return { released, quarantined };
}

export async function loadWalletForCap(userId, W = OtoVoiceWallet) {
  return W.findOne({ userId }).lean();
}

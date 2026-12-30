/**
 * Two-phase OTO DIAL number purchase: atomic Mongo lock before Telnyx, compensating
 * rollback if Mongo/SMS/billing fails after Telnyx succeeds.
 */
import NumberProvisioningLock from "../models/NumberProvisioningLock.js";
import PhoneNumber from "../models/PhoneNumber.js";
import { lookupTelnyxNumber } from "./telnyxNumberSyncService.js";
import { createAdminNotification } from "./adminNotificationService.js";

const TELNYX_API = "https://api.telnyx.com/v2";

function httpError(status, code, message) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  return err;
}

export function normalizeIdempotencyKey(raw, tenantId, phoneNumber) {
  const given = String(raw || "").trim();
  if (given) return given.slice(0, 200);
  return `buy:${String(tenantId)}:${String(phoneNumber || "").replace(/\D/g, "")}`;
}

export async function countOccupiedNumbers(tenantId) {
  return PhoneNumber.countDocuments({
    userId: tenantId,
    status: { $in: ["active", "pending_order"] },
  });
}

/**
 * Acquire the per-tenant pending_order lock. Throws 409 if a buy is already in flight,
 * or 402 if the tenant is already at numbersTotal.
 */
export async function acquireNumberProvisioningLock({
  tenantId,
  idempotencyKey,
  phoneNumber,
  numbersTotal = 1,
  allowExtra = false,
} = {}) {
  if (!tenantId) throw httpError(403, "NO_TENANT", "No tenant");
  const key = normalizeIdempotencyKey(idempotencyKey, tenantId, phoneNumber);

  const existingSameKey = await NumberProvisioningLock.findOne({
    tenantId,
    idempotencyKey: key,
  });
  if (existingSameKey?.status === "pending_order") {
    throw httpError(409, "PURCHASE_IN_FLIGHT", "A number purchase is already in progress.");
  }
  if (existingSameKey?.status === "completed" && existingSameKey.phoneNumber === phoneNumber) {
    return { lock: existingSameKey, alreadyCompleted: true, idempotencyKey: key };
  }

  const occupied = await countOccupiedNumbers(tenantId);
  const cap = Math.max(1, Number(numbersTotal) || 1);
  if (!allowExtra && occupied >= cap) {
    throw httpError(402, "NUMBER_LIMIT", "Number limit reached");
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
    const lock = await NumberProvisioningLock.create({
      tenantId,
      idempotencyKey: key,
      phoneNumber,
      status: "pending_order",
    });
    return { lock, alreadyCompleted: false, idempotencyKey: key };
  } catch (err) {
    if (err?.code === 11000) {
      throw httpError(409, "PURCHASE_IN_FLIGHT", "A number purchase is already in progress.");
    }
    throw err;
  }
}

export async function completeNumberProvisioningLock(lockId, telnyxPhoneNumberId = null) {
  if (!lockId) return null;
  return NumberProvisioningLock.findByIdAndUpdate(
    lockId,
    { $set: { status: "completed", telnyxPhoneNumberId: telnyxPhoneNumberId || null, error: null } },
    { new: true }
  );
}

async function deleteTelnyxNumber(phoneNumber, telnyxPhoneNumberId) {
  const key = process.env.TELNYX_API_KEY;
  if (!key) throw new Error("telnyx_api_key_missing");
  let id = telnyxPhoneNumberId;
  if (!id) {
    const remote = await lookupTelnyxNumber(phoneNumber);
    id = remote?.id || null;
  }
  if (!id) return { released: true, missing: true };
  const res = await fetch(`${TELNYX_API}/phone_numbers/${encodeURIComponent(id)}`, {
    method: "DELETE",
    headers: { Authorization: `Bearer ${key}`, Accept: "application/json" },
    signal: AbortSignal.timeout(20_000),
  });
  if (!res.ok && res.status !== 404) {
    throw new Error(`telnyx_delete_http_${res.status}`);
  }
  return { released: true };
}

/**
 * Compensating rollback after Telnyx succeeded but local persistence failed.
 * Never auto-releases numbers that already existed before this purchase.
 */
export async function rollbackFailedNumberPurchase({
  lock,
  phoneNumber,
  telnyxPhoneNumberId = null,
  reason = "local_persist_failed",
  tenantId = null,
} = {}) {
  let released = false;
  let quarantined = false;
  try {
    await deleteTelnyxNumber(phoneNumber, telnyxPhoneNumberId);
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
    await createAdminNotification({
      type: "system",
      title: "Orphan Telnyx number quarantined",
      message: `${phoneNumber} could not be released after a failed purchase (${reason}).`,
      dedupeKey: `orphan_quarantine:${phoneNumber}`,
      data: {
        phoneNumber,
        telnyxPhoneNumberId,
        reason,
        tenantId: tenantId ? String(tenantId) : null,
        error: err?.message || String(err),
      },
    }).catch(() => {});
  }

  if (lock?._id) {
    await NumberProvisioningLock.findByIdAndUpdate(lock._id, {
      $set: {
        status: quarantined ? "orphan_quarantine" : "rolled_back",
        telnyxPhoneNumberId: telnyxPhoneNumberId || null,
        error: reason,
      },
    }).catch(() => {});
  }

  return { released, quarantined };
}

export async function releaseNumberProvisioningLock(lockId, status = "rolled_back", error = null) {
  if (!lockId) return null;
  return NumberProvisioningLock.findByIdAndUpdate(
    lockId,
    { $set: { status, error } },
    { new: true }
  );
}

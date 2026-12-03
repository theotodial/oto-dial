/**
 * M8.1-C4: Provenance-gated Telnyx phone-number resource IDs.
 *
 * `PhoneNumber.telnyxPhoneNumberId` must store phone_numbers.id only —
 * never number-order.id, activation/request ids, or E.164 fallbacks.
 *
 * Identifier type is established by response provenance, not string shape.
 */

export class TelnyxPhoneNumberResourceIdError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ recoverable?: boolean }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = "TelnyxPhoneNumberResourceIdError";
    this.code = code;
    this.recoverable = opts.recoverable !== false;
  }
}

function asNonEmptyString(value) {
  if (value == null) return null;
  const s = String(value).trim();
  return s || null;
}

function normalizeE164Comparable(raw) {
  const s = asNonEmptyString(raw);
  if (!s) return null;
  const digits = s.replace(/\D/g, "");
  return digits || null;
}

/**
 * Reject values that are known non-phone-number identifiers for this context.
 * Equality to E.164 / order id is contextual proof — not format inference.
 *
 * @param {unknown} value
 * @param {{
 *   phoneNumberE164?: string|null,
 *   orderId?: string|null,
 *   disallowedIds?: Array<string|null|undefined>,
 * }} [ctx]
 */
export function assertTelnyxPhoneNumberResourceId(value, ctx = {}) {
  const id = asNonEmptyString(value);
  if (!id) {
    throw new TelnyxPhoneNumberResourceIdError(
      "missing_phone_number_resource_id",
      "Verified Telnyx phone_numbers.id is required",
      { recoverable: true }
    );
  }

  const orderId = asNonEmptyString(ctx.orderId);
  if (orderId && id === orderId) {
    throw new TelnyxPhoneNumberResourceIdError(
      "order_id_not_phone_number_id",
      "Telnyx number-order id cannot be stored as phone_numbers.id",
      { recoverable: true }
    );
  }

  const e164Digits = normalizeE164Comparable(ctx.phoneNumberE164);
  const idDigits = normalizeE164Comparable(id);
  if (e164Digits && idDigits && e164Digits === idDigits && id.replace(/\D/g, "") === e164Digits) {
    // Value is the phone number itself (common legacy fallback) — not a resource id.
    throw new TelnyxPhoneNumberResourceIdError(
      "e164_not_phone_number_id",
      "E.164 telephone number cannot be stored as phone_numbers.id",
      { recoverable: true }
    );
  }

  for (const banned of ctx.disallowedIds || []) {
    const b = asNonEmptyString(banned);
    if (b && b === id) {
      throw new TelnyxPhoneNumberResourceIdError(
        "disallowed_identifier",
        "Identifier is not an authoritative phone_numbers.id",
        { recoverable: true }
      );
    }
  }

  return id;
}

/**
 * Extract phone_numbers.id from a phoneNumbers.retrieve / .update `data` object.
 * Provenance: phone_numbers resource payload only.
 *
 * @param {object|null|undefined} data
 * @param {{ phoneNumberE164?: string|null, orderId?: string|null }} [ctx]
 * @returns {{ ok: true, id: string, source: string } | { ok: false, reason: string, id: null }}
 */
export function extractPhoneNumberResourceIdFromPhoneNumbersResource(data, ctx = {}) {
  if (!data || typeof data !== "object") {
    return { ok: false, reason: "missing_phone_numbers_resource", id: null };
  }
  const raw = data.id;
  try {
    const id = assertTelnyxPhoneNumberResourceId(raw, ctx);
    return {
      ok: true,
      id,
      source: "phone_numbers.resource.id",
    };
  } catch (err) {
    return {
      ok: false,
      reason: err?.code || "invalid_phone_numbers_resource_id",
      id: null,
    };
  }
}

/**
 * Walk a number-order payload for nested phone-number resource ids only.
 * Never returns order.id.
 *
 * Preferred nested fields (Telnyx order line items):
 *   phone_number_id, then line-item id (documented as phone number id on order rows).
 * Explicitly ignored: order.id, phone_number (E.164), status-only rows without id.
 *
 * @param {object|null|undefined} orderData
 * @param {{ phoneNumberE164?: string|null }} [ctx]
 */
export function extractPhoneNumberResourceIdFromNumberOrder(orderData, ctx = {}) {
  const root =
    orderData?.data && typeof orderData.data === "object" && !Array.isArray(orderData.data)
      ? orderData.data
      : orderData;
  if (!root || typeof root !== "object") {
    return { ok: false, reason: "missing_order_payload", id: null, orderId: null };
  }

  const orderId = asNonEmptyString(root.id);
  const rows = Array.isArray(root.phone_numbers) ? root.phone_numbers : [];

  const tryField = (row, field, source) => {
    if (!row || typeof row !== "object") return null;
    const raw = row[field];
    if (raw == null) return null;
    try {
      const id = assertTelnyxPhoneNumberResourceId(raw, {
        phoneNumberE164: ctx.phoneNumberE164,
        orderId,
      });
      return { ok: true, id, source, orderId };
    } catch {
      return null;
    }
  };

  for (const row of rows) {
    // phone_number_id is the least ambiguous nested field.
    const byPhoneNumberId = tryField(
      row,
      "phone_number_id",
      "number_order.phone_numbers[].phone_number_id"
    );
    if (byPhoneNumberId) return byPhoneNumberId;

    // Line-item `id` on number orders is the phone number resource id when present.
    // Still reject if it equals order.id or E.164.
    const byLineId = tryField(row, "id", "number_order.phone_numbers[].id");
    if (byLineId) return byLineId;
  }

  return {
    ok: false,
    reason: rows.length
      ? "order_missing_phone_number_resource_id"
      : "order_missing_phone_numbers_array",
    id: null,
    orderId,
  };
}

/**
 * Resolve a verified phone_numbers.id from order and/or phone_numbers resource.
 * Does not call Telnyx — callers supply already-fetched payloads.
 *
 * @param {{
 *   orderData?: object|null,
 *   phoneNumbersResource?: object|null,
 *   phoneNumberE164?: string|null,
 * }} args
 */
export function resolveVerifiedTelnyxPhoneNumberResourceId({
  orderData = null,
  phoneNumbersResource = null,
  phoneNumberE164 = null,
} = {}) {
  const fromOrder = extractPhoneNumberResourceIdFromNumberOrder(orderData, {
    phoneNumberE164,
  });
  if (fromOrder.ok) {
    return {
      ok: true,
      id: fromOrder.id,
      source: fromOrder.source,
      orderId: fromOrder.orderId || null,
    };
  }

  const fromResource = extractPhoneNumberResourceIdFromPhoneNumbersResource(
    phoneNumbersResource,
    {
      phoneNumberE164,
      orderId: fromOrder.orderId || null,
    }
  );
  if (fromResource.ok) {
    return {
      ok: true,
      id: fromResource.id,
      source: fromResource.source,
      orderId: fromOrder.orderId || null,
    };
  }

  return {
    ok: false,
    reason:
      fromResource.reason ||
      fromOrder.reason ||
      "verified_phone_number_resource_id_unavailable",
    id: null,
    orderId: fromOrder.orderId || null,
  };
}

/**
 * Safe optional upgrade of a stored id from a phone_numbers resource response.
 * Returns null when the response does not prove a phone_numbers.id.
 */
export function maybePhoneNumberResourceIdFromUpdateOrRetrieve(data, ctx = {}) {
  const extracted = extractPhoneNumberResourceIdFromPhoneNumbersResource(data, ctx);
  return extracted.ok ? extracted.id : null;
}

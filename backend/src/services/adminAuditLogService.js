import AdminAuditLog from "../models/AdminAuditLog.js";

const UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export const ADMIN_AUDIT_ACTION = Object.freeze({
  SUBSCRIPTION_ASSIGN: "subscription_assign",
  SUBSCRIPTION_CHANGE_PLAN: "subscription_change_plan",
  SUBSCRIPTION_LOAD_ENTITLEMENTS: "subscription_load_entitlements",
});

export function normalizeAdminOperationId(raw) {
  const id = String(raw ?? "").trim();
  if (!id || id.length > 64 || !UUID_RE.test(id)) {
    return { ok: false, error: "operation_id_invalid" };
  }
  return { ok: true, operationId: id };
}

export function normalizeAdminReason(raw) {
  const reason = String(raw ?? "").trim();
  if (!reason) return { ok: false, error: "reason_required" };
  if (reason.length > 500) return { ok: false, error: "reason_too_long" };
  return { ok: true, reason };
}

/**
 * @returns {{ ok: true, operationId: string, reason: string } | { ok: false, error: string }}
 */
export function parseAdminOperationIdentity(body = {}) {
  const op = normalizeAdminOperationId(body.operationId ?? body.adminOperationId);
  if (!op.ok) return op;
  const reason = normalizeAdminReason(body.reason ?? body.justification);
  if (!reason.ok) return reason;
  return { ok: true, operationId: op.operationId, reason: reason.reason };
}

export function adminCreditGrantIdempotencyKey(operationId) {
  return `admin:subscription:${String(operationId)}:credit-grant`.slice(0, 200);
}

export async function findAdminAuditByOperationId(operationId, opts = {}) {
  return AdminAuditLog.findOne({ operationId: String(operationId) }, null, opts).lean();
}

/**
 * Reject reuse of an operationId for a different deliberate action fingerprint.
 */
export function assertAuditMatchesRequest(existing, expected) {
  if (!existing) return { ok: true };
  if (String(existing.status) === "failed") {
    return { ok: false, error: "operation_id_failed_terminal", status: 409 };
  }
  if (String(existing.adminId) !== String(expected.adminId)) {
    return { ok: false, error: "operation_id_actor_conflict", status: 409 };
  }
  if (String(existing.targetUserId) !== String(expected.targetUserId)) {
    return { ok: false, error: "operation_id_target_conflict", status: 409 };
  }
  if (String(existing.actionType) !== String(expected.actionType)) {
    return { ok: false, error: "operation_id_action_conflict", status: 409 };
  }
  if (String(existing.reason) !== String(expected.reason)) {
    return { ok: false, error: "operation_id_reason_conflict", status: 409 };
  }
  if (
    expected.planId != null &&
    existing.planId != null &&
    String(existing.planId) !== String(expected.planId)
  ) {
    return { ok: false, error: "operation_id_plan_conflict", status: 409 };
  }
  return { ok: true, duplicate: true, audit: existing };
}

export async function createAdminAuditLog(doc, session = null) {
  const rows = await AdminAuditLog.create([doc], session ? { session } : undefined);
  return rows[0];
}

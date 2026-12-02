/** Shared shape validators for reservation mutation authority (no minting). */

export const M81_CANARY_REASON_MAX_LEN = 300;
export const M81_CANARY_ACTOR_MAX_LEN = 120;

export function validateMutationReason(reason) {
  const why = String(reason ?? "").trim();
  if (!why) return { ok: false, reason: "reason_required" };
  if (why.length > M81_CANARY_REASON_MAX_LEN) {
    return { ok: false, reason: "reason_too_long" };
  }
  return { ok: true, reason: why };
}

export function validateActorIdShape(actorAdminId) {
  const adminId = String(actorAdminId || "").trim();
  if (!adminId) return { ok: false, reason: "actor_admin_required" };
  if (adminId.length > M81_CANARY_ACTOR_MAX_LEN) {
    return { ok: false, reason: "actor_admin_invalid" };
  }
  return { ok: true, adminId };
}

export function validateMutationActorReason(actorAdminId, reason) {
  const actor = validateActorIdShape(actorAdminId);
  if (!actor.ok) return actor;
  const why = validateMutationReason(reason);
  if (!why.ok) return why;
  return { ok: true, adminId: actor.adminId, reason: why.reason };
}

export function detectForgedActorFields(req, authoritativeUserId) {
  const blockers = [];
  if (!req || typeof req !== "object") return blockers;
  const auth = String(authoritativeUserId || "").trim();
  const check = (obj, prefix) => {
    if (!obj || typeof obj !== "object") return;
    for (const key of [
      "actorAdminId",
      "adminId",
      "admin_id",
      "actor",
      "operatorId",
    ]) {
      if (obj[key] == null) continue;
      const v = String(obj[key]).trim();
      if (v && v !== auth) blockers.push(`${prefix}_forged_${key}`);
      else if (v && v === auth) {
        blockers.push(`${prefix}_untrusted_actor_field_${key}`);
      }
    }
  };
  check(req.body, "body");
  check(req.query, "query");
  check(req.headers, "header");
  if (req.headers && typeof req.headers === "object") {
    for (const key of ["x-admin-id", "x-actor-admin-id", "x-operator-id"]) {
      if (req.headers[key] != null) {
        blockers.push(`header_untrusted_actor_field_${key}`);
      }
    }
  }
  return [...new Set(blockers)];
}

export const M81_CANARY_RESERVATION_ADMIN_ROLE = "m81_canary_reservation";

/**
 * M8.1 mutation isolation — constants and mode resolution.
 *
 * Modes:
 * - off: legacy same-process mutations (default; production cutover NOT activated)
 * - required: app process must IPC to worker; in-process mutation refuses
 * - worker: process is the privileged mutation worker
 *
 * canCloseM81 remains false until ops credential separation + review.
 */

export const M81_ISOLATION_MODE_ENV = "M81_MUTATION_ISOLATION_MODE";
export const M81_ISOLATION_WORKER_ENV = "M81_MUTATION_ISOLATION_WORKER";
export const M81_ISOLATION_SECRET_ENV = "M81_MUTATION_ISOLATION_HMAC_SECRET";
export const M81_ISOLATION_HOST_ENV = "M81_MUTATION_ISOLATION_HOST";
export const M81_ISOLATION_PORT_ENV = "M81_MUTATION_ISOLATION_PORT";

export const M81_ISOLATION_ACTIONS = Object.freeze([
  "acquire",
  "renew",
  "release",
  "invalidate",
  "health",
]);

/**
 * Protected Mongo collection names (canonical + aliases).
 * Canonical names match Model.collection.name + tip constant — see protectedResources.js.
 */
export const M81_PROTECTED_COLLECTION_NAMES = Object.freeze([
  "m81canaryreservations",
  "m81canaryreservationoperations",
  "m81canaryreservationaudits",
  "m81_canary_reservation_audit_chain_tips",
  // aliases / historical labels also treated as protected
  "m81_canary_reservations",
  "m81_canary_reservation",
  "m81_canary_reservation_operations",
  "m81_canary_reservation_operation",
  "m81_canary_reservation_audits",
  "m81_canary_reservation_audit",
]);

export function resolveIsolationMode(env = process.env) {
  const raw = String(env?.[M81_ISOLATION_MODE_ENV] || "off")
    .trim()
    .toLowerCase();
  if (raw === "required" || raw === "on" || raw === "1" || raw === "true") {
    return "required";
  }
  if (raw === "worker") return "worker";
  return "off";
}

export function isIsolationWorkerProcess(env = process.env) {
  return (
    String(env?.[M81_ISOLATION_WORKER_ENV] || "") === "1" ||
    resolveIsolationMode(env) === "worker"
  );
}

export function isIsolationRequired(env = process.env) {
  return resolveIsolationMode(env) === "required";
}

export function resolveIsolationListen(env = process.env) {
  const host = String(env?.[M81_ISOLATION_HOST_ENV] || "127.0.0.1").trim();
  const port = Number(env?.[M81_ISOLATION_PORT_ENV] || 27181);
  return {
    host: host || "127.0.0.1",
    port: Number.isFinite(port) && port > 0 ? port : 27181,
  };
}

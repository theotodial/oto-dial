/**
 * M8.1 protected MongoDB resource inventory — derived from repository models
 * and native tip access, not guessed labels.
 *
 * Actual Mongoose collection names (verified via Model.collection.name):
 *   m81canaryreservations
 *   m81canaryreservationoperations
 *   m81canaryreservationaudits
 *
 * Native tip collection (AUDIT_CHAIN_TIP_COLLECTION constant):
 *   m81_canary_reservation_audit_chain_tips
 *
 * Snake_case aliases appear in historical docs/tests/$merge probes and are
 * included so privilege evaluation rejects broader grants that would cover them.
 */

export const M81_AUDIT_CHAIN_TIP_COLLECTION =
  "m81_canary_reservation_audit_chain_tips";

/** Canonical live collection names used by Mongoose models + tip module. */
export const M81_PROTECTED_COLLECTIONS_CANONICAL = Object.freeze([
  "m81canaryreservations",
  "m81canaryreservationoperations",
  "m81canaryreservationaudits",
  M81_AUDIT_CHAIN_TIP_COLLECTION,
]);

/**
 * Additional names referenced in code/tests as write targets (alias / legacy).
 * Privilege grants on these are treated as protected-resource grants.
 */
export const M81_PROTECTED_COLLECTION_ALIASES = Object.freeze([
  "m81_canary_reservation",
  "m81_canary_reservations",
  "m81_canary_reservation_operation",
  "m81_canary_reservation_operations",
  "m81_canary_reservation_audit",
  "m81_canary_reservation_audits",
  "m81canaryreservation",
  "m81canaryreservationoperation",
  "m81canaryreservationaudit",
]);

export function resolveM81ProtectedCollectionSet() {
  return new Set([
    ...M81_PROTECTED_COLLECTIONS_CANONICAL,
    ...M81_PROTECTED_COLLECTION_ALIASES,
  ]);
}

/**
 * Collection/action matrix from actual repository behavior.
 * Actions use MongoDB privilege action names.
 */
export const M81_COLLECTION_ACTION_INVENTORY = Object.freeze({
  m81canaryreservations: {
    model: "M81CanaryReservation",
    workerWrites: [
      "findOneAndUpdate (acquire/renew/release/invalidate/reclaim)",
      "updateOne (tip fields / recovery helpers)",
      "create / bootstrap upsert",
      "createCollection + syncIndexes (ensureCollectionsReady)",
    ],
    workerReads: ["findOne (prechecks, ownership, reconcile helpers)"],
    appReads: [
      "findOne (assertCanaryReservationOwnership)",
      "findOne (reconcileCanaryReservationSlot)",
      "findOne (JIT revalidate reads)",
    ],
    appWrites: "none — must be refused by Mongo role when isolation required",
    mongoActionsWorkerRequired: [
      "find",
      "insert",
      "update",
      "remove",
      "createIndex",
      "createCollection",
    ],
    mongoActionsWorkerAllowedExtra: ["dropIndex", "listIndexes", "collStats"],
    mongoActionsAppAllowed: ["find", "listIndexes", "collStats"],
  },
  m81canaryreservationoperations: {
    model: "M81CanaryReservationOperation",
    workerWrites: [
      "create / updateOne / updateMany (journal statuses)",
      "createCollection + syncIndexes",
    ],
    workerReads: ["findOne (idempotency / recovery)"],
    appReads: ["findOne (reconcile journal view)"],
    appWrites: "none",
    mongoActionsWorkerRequired: [
      "find",
      "insert",
      "update",
      "remove",
      "createIndex",
      "createCollection",
    ],
    mongoActionsWorkerAllowedExtra: ["dropIndex", "listIndexes", "collStats"],
    mongoActionsAppAllowed: ["find", "listIndexes", "collStats"],
  },
  m81canaryreservationaudits: {
    model: "M81CanaryReservationAudit",
    workerWrites: [
      "create (append-only sealed audit)",
      "createCollection + syncIndexes",
    ],
    workerReads: ["find / findOne / countDocuments (integrity verification)"],
    appReads: [
      "findOne / find / countDocuments (reconcile + integrity reads)",
    ],
    appWrites: "none (append path is worker-only under isolation)",
    mongoActionsWorkerRequired: [
      "find",
      "insert",
      "update",
      "remove",
      "createIndex",
      "createCollection",
    ],
    mongoActionsWorkerAllowedExtra: ["dropIndex", "listIndexes", "collStats"],
    mongoActionsAppAllowed: ["find", "listIndexes", "collStats"],
  },
  [M81_AUDIT_CHAIN_TIP_COLLECTION]: {
    model: null,
    nativeModule: "m81CanaryReservationAuditIntegrity",
    workerWrites: [
      "insertOne / updateOne (advanceAuditChainTip)",
      "createIndex (tip uniqueness)",
    ],
    workerReads: ["findOne (tip head)"],
    appReads: ["findOne (integrity / reconcile tip verification)"],
    appWrites: "none",
    mongoActionsWorkerRequired: [
      "find",
      "insert",
      "update",
      "remove",
      "createIndex",
      "createCollection",
    ],
    mongoActionsWorkerAllowedExtra: ["dropIndex", "listIndexes", "collStats"],
    mongoActionsAppAllowed: ["find", "listIndexes", "collStats"],
  },
});

/** Indirect write surfaces that rely on the same Mongo actions above. */
export const M81_INDIRECT_WRITE_SURFACES = Object.freeze([
  "multi-document transactions (startSession / withTransaction)",
  "bulkWrite / updateMany / deleteMany via native collection handles",
  "aggregate $merge / $out (requires insert/update/remove on destination)",
  "Model.syncIndexes / createIndex DDL",
  "native tip collection writes outside Mongoose",
]);

export function describeProtectedResourceInventory() {
  return {
    canonicalCollections: [...M81_PROTECTED_COLLECTIONS_CANONICAL],
    aliasesAlsoProtected: [...M81_PROTECTED_COLLECTION_ALIASES],
    matrix: M81_COLLECTION_ACTION_INVENTORY,
    indirectWriteSurfaces: [...M81_INDIRECT_WRITE_SURFACES],
    canCloseM81: false,
  };
}

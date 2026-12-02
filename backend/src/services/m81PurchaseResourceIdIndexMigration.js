/**
 * M8.1-C6.2/C6.3: Safe migration helpers for TelnyxNumberPurchaseOperation
 * telnyxPhoneNumberResourceId uniqueness.
 *
 * Old: telnyxPhoneNumberResourceId_unique_isolation (sparse unique on field)
 * New: telnyxPhoneNumberResourceId_unique_active_isolation
 *
 * Canonical partial filter (MUST match createIndex + duplicate scanner).
 *
 * IMPORTANT (C6.4 real MongoDB): `$ne` is NOT supported in partialFilterExpression
 * (server rewrites it to `$not/$eq` → CannotCreateIndex). Use explicit `$in` of
 * every non-completed purchase status instead.
 *
 *   {
 *     telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
 *     status: { $in: [ ...nonCompletedStatuses ] }
 *   }
 *
 * Empty string is excluded via $gt: "". Whitespace-only still matches $gt:"" and
 * is a migration blocker (manual remediation to null; no auto-rewrite).
 *
 * This module / CLI is the sole controlled authority for creating/dropping the
 * unique active isolation index. The Mongoose model must NOT schema.index() it.
 */

/** Non-completed statuses that participate in resource-id uniqueness. */
export const RESOURCE_ID_INDEXED_STATUSES = [
  "submitting",
  "provider_submitting",
  "provider_order_accepted",
  "awaiting_phone_number_resource",
  "phone_number_resource_verified",
  "failed_retryable",
  "requires_operator_review",
];

/** Exact MongoDB match used by the unique partial index and duplicate detection. */
export const RESOURCE_ID_ACTIVE_PARTIAL_FILTER = {
  telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
  status: { $in: [...RESOURCE_ID_INDEXED_STATUSES] },
};

export const OLD_RESOURCE_ID_INDEX_NAME = "telnyxPhoneNumberResourceId_unique_isolation";
export const NEW_RESOURCE_ID_INDEX_NAME = "telnyxPhoneNumberResourceId_unique_active_isolation";

export const NEW_RESOURCE_ID_INDEX_SPEC = {
  key: { telnyxPhoneNumberResourceId: 1 },
  options: {
    unique: true,
    name: NEW_RESOURCE_ID_INDEX_NAME,
    partialFilterExpression: { ...RESOURCE_ID_ACTIVE_PARTIAL_FILTER },
    background: true,
  },
};

/** True if a stored value is empty or whitespace-only (invalid resource id). */
export function isInvalidStoredResourceId(value) {
  if (value == null) return false; // null/missing are valid "unset"
  if (typeof value !== "string") return true;
  return value.trim() === "";
}

/**
 * Non-completed ops that share the same indexed resource id (would violate new index).
 * Match semantics === RESOURCE_ID_ACTIVE_PARTIAL_FILTER.
 */
export async function findActiveDuplicateResourceIds(collection, limit = 20) {
  const rows = await collection
    .aggregate([
      { $match: { ...RESOURCE_ID_ACTIVE_PARTIAL_FILTER } },
      {
        $group: {
          _id: "$telnyxPhoneNumberResourceId",
          count: { $sum: 1 },
          statuses: { $addToSet: "$status" },
          operationKeys: { $push: "$operationKey" },
          ids: { $push: "$_id" },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: Math.max(1, Number(limit) || 20) },
    ])
    .toArray();
  return rows.map((r) => ({
    telnyxPhoneNumberResourceId: r._id,
    count: r.count,
    statuses: r.statuses || [],
    sampleOperationKeys: (r.operationKeys || []).slice(0, 5),
    sampleIds: (r.ids || []).slice(0, 5).map((id) => String(id)),
  }));
}

/**
 * Empty / whitespace-only resource ids (any status). Reported; never auto-rewritten.
 */
export async function findInvalidResourceIdValues(collection, limit = 50) {
  const cursor = collection.find(
    {
      $or: [
        { telnyxPhoneNumberResourceId: "" },
        { telnyxPhoneNumberResourceId: { $type: "string", $regex: /^\s+$/ } },
      ],
    },
    {
      projection: {
        operationKey: 1,
        status: 1,
        telnyxPhoneNumberResourceId: 1,
      },
      limit: Math.max(1, Number(limit) || 50),
    }
  );
  const rows = typeof cursor.toArray === "function" ? await cursor.toArray() : [];
  return rows.map((r) => ({
    id: String(r._id),
    operationKey: r.operationKey || null,
    status: r.status || null,
    telnyxPhoneNumberResourceId: r.telnyxPhoneNumberResourceId,
    kind:
      r.telnyxPhoneNumberResourceId === ""
        ? "empty_string"
        : "whitespace_only",
  }));
}

/**
 * Historical completed pairs sharing a non-empty resource id — accepted by design.
 */
export async function findCompletedSharedResourceIds(collection, limit = 20) {
  const rows = await collection
    .aggregate([
      {
        $match: {
          telnyxPhoneNumberResourceId: { $type: "string", $gt: "" },
          status: "completed",
        },
      },
      {
        $group: {
          _id: "$telnyxPhoneNumberResourceId",
          count: { $sum: 1 },
          operationKeys: { $push: "$operationKey" },
          ids: { $push: "$_id" },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: Math.max(1, Number(limit) || 20) },
    ])
    .toArray();
  return rows.map((r) => ({
    telnyxPhoneNumberResourceId: r._id,
    count: r.count,
    sampleOperationKeys: (r.operationKeys || []).slice(0, 5),
    sampleIds: (r.ids || []).slice(0, 5).map((id) => String(id)),
  }));
}

function indexesEqualPartial(a, b) {
  return JSON.stringify(a || null) === JSON.stringify(b || null);
}

export function describeIndexEntry(idx) {
  if (!idx) return null;
  return {
    name: idx.name,
    key: idx.key,
    unique: Boolean(idx.unique),
    sparse: Boolean(idx.sparse),
    partialFilterExpression: idx.partialFilterExpression || null,
  };
}

export async function inspectResourceIdIndexes(collection) {
  const indexes = await collection.indexes();
  const oldIdx = indexes.find((i) => i.name === OLD_RESOURCE_ID_INDEX_NAME) || null;
  const newIdx = indexes.find((i) => i.name === NEW_RESOURCE_ID_INDEX_NAME) || null;
  const otherResourceId = indexes.filter(
    (i) =>
      i.name !== OLD_RESOURCE_ID_INDEX_NAME &&
      i.name !== NEW_RESOURCE_ID_INDEX_NAME &&
      i.key &&
      Object.prototype.hasOwnProperty.call(i.key, "telnyxPhoneNumberResourceId")
  );
  return {
    oldIndex: describeIndexEntry(oldIdx),
    newIndex: describeIndexEntry(newIdx),
    otherResourceIdIndexes: otherResourceId.map(describeIndexEntry),
    allIndexNames: indexes.map((i) => i.name),
  };
}

export function newIndexMatchesSpec(indexEntry) {
  if (!indexEntry || indexEntry.name !== NEW_RESOURCE_ID_INDEX_NAME) return false;
  if (!indexEntry.unique) return false;
  if (!indexEntry.key || indexEntry.key.telnyxPhoneNumberResourceId !== 1) return false;
  return indexesEqualPartial(
    indexEntry.partialFilterExpression,
    NEW_RESOURCE_ID_INDEX_SPEC.options.partialFilterExpression
  );
}

/**
 * Pure migration planner (no writes). Used by CLI and tests.
 */
export async function planResourceIdIndexMigration(
  collection,
  { databaseIdentity = null, collectionName = null } = {}
) {
  const inspection = await inspectResourceIdIndexes(collection);
  const activeDuplicates = await findActiveDuplicateResourceIds(collection, 50);
  const completedShared = await findCompletedSharedResourceIds(collection, 20);
  const invalidResourceIds = await findInvalidResourceIdValues(collection, 50);
  const newReady = newIndexMatchesSpec(inspection.newIndex);
  return {
    database: databaseIdentity,
    collectionName: collectionName || "telnyxnumberpurchaseoperations",
    oldIndexName: OLD_RESOURCE_ID_INDEX_NAME,
    newIndexName: NEW_RESOURCE_ID_INDEX_NAME,
    newIndexSpec: NEW_RESOURCE_ID_INDEX_SPEC,
    partialFilter: RESOURCE_ID_ACTIVE_PARTIAL_FILTER,
    inspection,
    activeDuplicates,
    completedSharedHistorical: completedShared,
    invalidResourceIds,
    warnings: [],
    blockers: [
      ...(activeDuplicates.length
        ? [
            {
              code: "active_duplicate_resource_ids",
              detail:
                "Non-completed operations share a non-empty telnyxPhoneNumberResourceId — refuse migration; no auto-cleanup",
            },
          ]
        : []),
      ...(invalidResourceIds.length
        ? [
            {
              code: "invalid_empty_or_whitespace_resource_ids",
              detail:
                "Empty/whitespace telnyxPhoneNumberResourceId values must be manually remediated to null before migration (no auto-rewrite). Verify each value is not a genuine provider resource ID first.",
              count: invalidResourceIds.length,
            },
          ]
        : []),
    ],
    newIndexVerified: newReady,
    canCreateNewIndex: activeDuplicates.length === 0 && invalidResourceIds.length === 0,
    canDropOldIndex: newReady === true,
  };
}

function classifyCreateError(msg) {
  const s = String(msg || "");
  if (/already exists/i.test(s) && !/IndexOptionsConflict|IndexKeySpecsConflict/i.test(s)) {
    return { ok: true, reason: "index_already_present" };
  }
  if (/IndexOptionsConflict|IndexKeySpecsConflict|already exists with a different name/i.test(s)) {
    return { ok: false, reason: "index_definition_conflict", error: s.slice(0, 500) };
  }
  if (/duplicate key/i.test(s)) {
    return { ok: false, reason: "active_duplicate_resource_ids", error: s.slice(0, 500) };
  }
  return { ok: false, reason: "index_create_failed", error: s.slice(0, 500) };
}

/**
 * Apply migration steps. Never drops old index unless new index is verified.
 */
export async function applyResourceIdIndexMigration(
  collection,
  {
    applyCreate = false,
    applyDropOld = false,
    databaseIdentity = null,
    collectionName = null,
  } = {}
) {
  const plan = await planResourceIdIndexMigration(collection, {
    databaseIdentity,
    collectionName,
  });
  const result = {
    ok: false,
    plan,
    created: false,
    droppedOld: false,
    steps: [],
  };

  if (!applyCreate && !applyDropOld) {
    result.ok = true;
    result.reason = "dry_run";
    result.steps.push("dry_run_only");
    return result;
  }

  if (plan.blockers.length) {
    result.reason = "blocked";
    result.steps.push("refused_due_to_blockers");
    return result;
  }

  if (applyCreate) {
    if (plan.newIndexVerified) {
      result.steps.push("new_index_already_verified");
      result.created = false;
    } else {
      try {
        await collection.createIndex(
          NEW_RESOURCE_ID_INDEX_SPEC.key,
          NEW_RESOURCE_ID_INDEX_SPEC.options
        );
        result.created = true;
        result.steps.push("created_new_index");
      } catch (err) {
        const classified = classifyCreateError(err?.message || err);
        result.ok = false;
        result.reason = classified.reason;
        result.error = classified.error;
        result.steps.push("create_failed_old_index_preserved");
        return result;
      }
    }
  }

  const afterCreate = await inspectResourceIdIndexes(collection);
  const verified = newIndexMatchesSpec(afterCreate.newIndex);
  result.plan.inspection = afterCreate;
  result.plan.newIndexVerified = verified;
  result.plan.canDropOldIndex = verified;

  if (!verified) {
    result.ok = false;
    result.reason = "new_index_not_verified";
    result.steps.push("refused_drop_old_without_verified_new");
    return result;
  }

  if (applyDropOld) {
    if (afterCreate.oldIndex) {
      await collection.dropIndex(OLD_RESOURCE_ID_INDEX_NAME);
      result.droppedOld = true;
      result.steps.push("dropped_old_index");
    } else {
      result.steps.push("old_index_absent");
    }
  }

  // Never drop unrelated indexes.
  result.ok = true;
  result.reason = applyDropOld ? "migrated" : "new_index_ready";
  return result;
}

/**
 * D59 / D66 — AddonPurchaseGrant unique-index readiness (read-only).
 * Does not create indexes or mutate grant/balance data.
 */

import { indexKeysEqual } from "./checkoutSessionIndexReadinessService.js";

export const ADDON_GRANT_IDEMPOTENCY_INDEX_NAME = "idempotencyKey_1";

export const ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC = {
  key: { idempotencyKey: 1 },
  name: ADDON_GRANT_IDEMPOTENCY_INDEX_NAME,
  unique: true,
};

/**
 * @param {object} collection
 */
export async function listAddonGrantIdempotencyIndexPresence(collection) {
  if (!collection) {
    return { present: false, indexes: [], reason: "no_collection" };
  }
  let indexes = [];
  try {
    if (typeof collection.indexes === "function") {
      indexes = await collection.indexes();
    } else if (typeof collection.listIndexes === "function") {
      const cursor = collection.listIndexes();
      indexes =
        typeof cursor?.toArray === "function" ? await cursor.toArray() : [];
    } else {
      return { present: false, indexes: [], reason: "indexes_api_unavailable" };
    }
  } catch (err) {
    return {
      present: false,
      indexes: [],
      reason: "indexes_list_failed",
      error: String(err?.message || err),
    };
  }

  const expected = ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC;
  const byName = (indexes || []).find(
    (idx) => idx?.name === ADDON_GRANT_IDEMPOTENCY_INDEX_NAME
  );
  const byKey = (indexes || []).find((idx) =>
    indexKeysEqual(idx?.key, expected.key)
  );
  const match = byName || byKey || null;

  if (!match) {
    return {
      present: false,
      uniqueMatch: null,
      keyMatch: null,
      definitionMatch: false,
      index: null,
      indexes: (indexes || []).map((idx) => ({
        name: idx?.name || null,
        unique: idx?.unique === true,
        key: idx?.key || null,
      })),
      reason: "missing",
    };
  }

  const uniqueMatch = match.unique === true;
  const keyMatch = indexKeysEqual(match.key, expected.key);
  const definitionMatch = uniqueMatch && keyMatch;

  let reason = "found";
  if (!definitionMatch) {
    if (!uniqueMatch) reason = "found_unique_mismatch";
    else if (!keyMatch) reason = "found_key_mismatch";
    else reason = "found_definition_mismatch";
  }

  return {
    present: true,
    uniqueMatch,
    keyMatch,
    definitionMatch,
    index: {
      name: match.name || null,
      unique: match.unique === true,
      key: match.key || null,
    },
    indexes: (indexes || []).map((idx) => ({
      name: idx?.name || null,
      unique: idx?.unique === true,
      key: idx?.key || null,
    })),
    reason,
  };
}

/**
 * Find duplicate idempotencyKey groups (should be empty when unique index exists).
 */
export async function findDuplicateAddonGrantKeys(collection, opts = {}) {
  if (!collection || typeof collection.aggregate !== "function") {
    throw new Error("collection_aggregate_required");
  }
  const limit = Math.min(200, Math.max(1, Number(opts.limit) || 50));
  const maxTimeMS = Math.max(1000, Number(opts.maxTimeMS) || 10000);
  const cursor = collection.aggregate(
    [
      {
        $match: {
          idempotencyKey: { $type: "string", $gt: "" },
        },
      },
      {
        $group: {
          _id: "$idempotencyKey",
          count: { $sum: 1 },
        },
      },
      { $match: { count: { $gt: 1 } } },
      { $limit: limit },
    ],
    { maxTimeMS }
  );
  if (typeof cursor?.toArray === "function") return cursor.toArray();
  if (Array.isArray(cursor)) return cursor;
  return [];
}

export function redactAddonGrantDuplicateGroups(groups) {
  return (groups || []).slice(0, 20).map((g) => ({
    idempotencyKeyPrefix:
      typeof g?._id === "string" ? g._id.slice(0, 16) + "…" : "[key]",
    count: Number(g?.count) || 0,
  }));
}

/**
 * @param {{
 *   duplicateScanError?: string|null,
 *   duplicateGroupCount?: number,
 *   indexPresence?: object,
 *   collectionAvailable?: boolean,
 *   topology?: { kind?: string, supported?: boolean }|null
 * }} input
 */
export function classifyAddonGrantReadinessStatus(input = {}) {
  const topo = input.topology || null;
  if (topo) {
    const kind = String(topo.kind || "").toLowerCase();
    if (kind === "sharded" || topo.supported === false) {
      return "unsupported_topology";
    }
  }
  if (input.collectionAvailable === false) {
    return "database_unavailable";
  }
  if (input.duplicateScanError) {
    return "scan_incomplete";
  }
  if ((input.duplicateGroupCount || 0) > 0) {
    return "duplicate_data";
  }
  const presence = input.indexPresence || {};
  if (!presence.present) {
    return "required_index_missing";
  }
  if (presence.definitionMatch === false) {
    return "index_mismatch";
  }
  if (presence.uniqueMatch === false || presence.keyMatch === false) {
    return "index_mismatch";
  }
  return "ready";
}

/**
 * Read-only readiness assessment. Never builds indexes.
 */
export async function assessAddonPurchaseGrantIndexReadiness({
  collection = null,
  allowIndexBuild = false,
  topology = null,
} = {}) {
  if (!collection) {
    return {
      indexSpec: ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC,
      indexPresent: false,
      indexPresence: { present: false, reason: "no_collection" },
      duplicateGroupCount: 0,
      duplicateGroups: [],
      duplicateScanError: null,
      readinessState: "not_ready",
      readinessStatus: "database_unavailable",
      readyToBuildIndex: false,
      allowIndexBuild: Boolean(allowIndexBuild),
      mutatesData: false,
      buildsIndexes: false,
      blockerReasons: ["no_collection"],
      atomicityNotes: [],
      operatorChecklist: [],
    };
  }

  if (
    classifyAddonGrantReadinessStatus({ topology, collectionAvailable: true }) ===
    "unsupported_topology"
  ) {
    return {
      indexSpec: ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC,
      indexPresent: false,
      indexPresence: { present: false, reason: "unsupported_topology" },
      duplicateGroupCount: 0,
      duplicateGroups: [],
      duplicateScanError: null,
      readinessState: "not_ready",
      readinessStatus: "unsupported_topology",
      readyToBuildIndex: false,
      allowIndexBuild: Boolean(allowIndexBuild),
      mutatesData: false,
      buildsIndexes: false,
      blockerReasons: ["unsupported_topology"],
      atomicityNotes: [],
      operatorChecklist: [
        "Sharded MongoDB is unsupported — fail closed",
        "Use a replica set for AddonPurchaseGrant transactions",
      ],
    };
  }

  const indexPresence = await listAddonGrantIdempotencyIndexPresence(collection);

  let duplicateGroups = [];
  let duplicateScanError = null;
  try {
    duplicateGroups = await findDuplicateAddonGrantKeys(collection);
  } catch (err) {
    duplicateScanError = String(err?.message || err);
    duplicateGroups = [];
  }

  const blockerReasons = [];
  if (duplicateScanError) {
    blockerReasons.push(`duplicate_scan_error:${duplicateScanError}`);
  }
  if (duplicateGroups.length > 0) {
    blockerReasons.push("duplicate_idempotency_keys");
  }
  if (!indexPresence.present) {
    blockerReasons.push("unique_idempotency_index_missing");
  } else if (indexPresence.definitionMatch === false) {
    if (indexPresence.uniqueMatch === false) {
      blockerReasons.push("unique_flag_mismatch");
    }
    if (indexPresence.keyMatch === false) {
      blockerReasons.push("key_mismatch");
    }
  }

  const readinessState = duplicateScanError
    ? "unknown"
    : indexPresence.present &&
        indexPresence.definitionMatch === true &&
        duplicateGroups.length === 0
      ? "ready"
      : "not_ready";

  const readinessStatus = classifyAddonGrantReadinessStatus({
    topology,
    collectionAvailable: true,
    duplicateScanError,
    duplicateGroupCount: duplicateGroups.length,
    indexPresence,
  });

  return {
    indexSpec: ADDON_GRANT_IDEMPOTENCY_INDEX_SPEC,
    indexPresent: Boolean(indexPresence.present),
    definitionMatch: Boolean(indexPresence.definitionMatch),
    indexPresence,
    duplicateGroupCount: duplicateGroups.length,
    duplicateGroups: redactAddonGrantDuplicateGroups(duplicateGroups),
    duplicateScanError,
    readinessState,
    readinessStatus,
    readyToBuildIndex:
      Boolean(allowIndexBuild) &&
      !duplicateScanError &&
      duplicateGroups.length === 0,
    allowIndexBuild: Boolean(allowIndexBuild),
    mutatesData: false,
    buildsIndexes: false,
    blockerReasons,
    atomicityNotes: [
      "Minutes/SMS: insert AddonPurchaseGrant then bump Subscription.addons inside one transaction",
      "Duplicate key loser must not bump balances",
      "Credits: CreditLedger unique idempotencyKey remains economic authority",
      "Standalone Mongo without transactions must fail closed (withTransaction error)",
    ],
    operatorChecklist: [
      "Verify unique index on AddonPurchaseGrant.idempotencyKey in disposable/staging first",
      "Resolve any duplicate keys manually with approval before creating unique index",
      "Confirm readiness uses definitionMatch (unique+key), not name alone",
      "Do not autoIndex unique constraints blindly in production startup",
      "Confirm applyAddonFromCheckoutSession still requires mongoose transactions",
      "Sharded topologies are unsupported — fail closed",
    ],
  };
}

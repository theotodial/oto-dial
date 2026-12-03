/**
 * D54 / D61 / D66 — Checkout session unique-index readiness (application-side only).
 *
 * Does NOT create indexes, delete duplicates, or connect to production.
 * Operators must build the index after verifying zero conflicting rows.
 */

export const CHECKOUT_SESSION_UNIQUE_INDEX_NAME = "checkoutSessionId_unique_partial";

/** Must stay in sync with Subscription.js schema index options. */
export const CHECKOUT_SESSION_UNIQUE_INDEX_SPEC = {
  key: { checkoutSessionId: 1 },
  name: CHECKOUT_SESSION_UNIQUE_INDEX_NAME,
  unique: true,
  partialFilterExpression: {
    checkoutSessionId: { $type: "string", $gt: "" },
  },
};

/**
 * Ordered key equality (key order matters for Mongo indexes).
 */
export function indexKeysEqual(actual, expected) {
  const a = actual && typeof actual === "object" ? actual : null;
  const e = expected && typeof expected === "object" ? expected : null;
  if (!a || !e) return false;
  const aKeys = Object.keys(a);
  const eKeys = Object.keys(e);
  if (aKeys.length !== eKeys.length) return false;
  for (let i = 0; i < eKeys.length; i++) {
    if (aKeys[i] !== eKeys[i]) return false;
    if (Number(a[aKeys[i]]) !== Number(e[eKeys[i]])) return false;
  }
  return true;
}

export function partialFiltersEqual(actual, expected) {
  try {
    return JSON.stringify(actual ?? null) === JSON.stringify(expected ?? null);
  } catch {
    return false;
  }
}

/**
 * Values that must NOT participate in the unique constraint.
 */
export function isCheckoutSessionIdExcludedFromUnique(value) {
  if (value == null) return true;
  if (typeof value !== "string") return true;
  return value.length === 0;
}

/**
 * Valid non-empty session ids that the unique index protects.
 */
export function isCheckoutSessionIdCoveredByUnique(value) {
  return typeof value === "string" && value.length > 0;
}

/**
 * Aggregate duplicate non-empty checkoutSessionId groups.
 * @param {object} collection Mongo collection-like with aggregate()
 * @param {{ limit?: number, maxTimeMS?: number }} [opts]
 */
export async function findDuplicateCheckoutSessionGroups(collection, opts = {}) {
  if (!collection || typeof collection.aggregate !== "function") {
    throw new Error("collection_aggregate_required");
  }
  const limit = Math.min(500, Math.max(1, Number(opts.limit) || 50));
  const maxTimeMS = Math.max(1000, Number(opts.maxTimeMS) || 10000);
  const pipeline = [
    {
      $match: {
        checkoutSessionId: { $type: "string", $gt: "" },
      },
    },
    {
      $group: {
        _id: "$checkoutSessionId",
        count: { $sum: 1 },
        sampleIds: { $push: "$_id" },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $limit: limit },
  ];

  const cursor = collection.aggregate(pipeline, { maxTimeMS });
  if (typeof cursor?.toArray === "function") {
    return cursor.toArray();
  }
  if (Array.isArray(cursor)) return cursor;
  return [];
}

/**
 * Inspect whether the expected unique partial index is present.
 * Definition is verified (unique + key order + partial filter), not name alone.
 * @param {object} collection Mongo collection-like with indexes() or listIndexes()
 */
export async function listCheckoutSessionIndexPresence(collection) {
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

  const expected = CHECKOUT_SESSION_UNIQUE_INDEX_SPEC;
  const byName = (indexes || []).find(
    (idx) => idx?.name === CHECKOUT_SESSION_UNIQUE_INDEX_NAME
  );
  const byKey = (indexes || []).find(
    (idx) => indexKeysEqual(idx?.key, expected.key)
  );
  const match = byName || byKey || null;

  if (!match) {
    return {
      present: false,
      filterMatch: null,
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
  const filterMatch = partialFiltersEqual(
    match.partialFilterExpression || null,
    expected.partialFilterExpression
  );
  const definitionMatch = uniqueMatch && keyMatch && filterMatch;

  let reason = "found";
  if (!definitionMatch) {
    if (!uniqueMatch) reason = "found_unique_mismatch";
    else if (!keyMatch) reason = "found_key_mismatch";
    else if (!filterMatch) reason = "found_filter_mismatch";
    else reason = "found_definition_mismatch";
  }

  return {
    present: true,
    filterMatch,
    uniqueMatch,
    keyMatch,
    definitionMatch,
    index: {
      name: match.name || null,
      unique: match.unique === true,
      key: match.key || null,
      partialFilterExpression: match.partialFilterExpression || null,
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
 * Classify operator-facing status (never upgrades scan failure to ready).
 * @param {{
 *   duplicateScanError?: string|null,
 *   duplicateGroupCount?: number,
 *   indexPresence?: object,
 *   collectionAvailable?: boolean,
 *   topology?: { kind?: string, supported?: boolean }|null
 * }} input
 */
export function classifyCheckoutSessionReadinessStatus(input = {}) {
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
  // Legacy: filterMatch false without definitionMatch field
  if (presence.filterMatch === false || presence.uniqueMatch === false || presence.keyMatch === false) {
    return "index_mismatch";
  }
  return "ready";
}

/**
 * Read-only readiness assessment. Never mutates data or creates indexes.
 */
export async function assessCheckoutSessionIndexReadiness({
  collection = null,
  allowIndexBuild = false,
  topology = null,
} = {}) {
  if (!collection) {
    return {
      indexSpec: CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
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
      operatorChecklist: [],
    };
  }

  const topoStatus = classifyCheckoutSessionReadinessStatus({
    topology,
    collectionAvailable: true,
  });
  if (topoStatus === "unsupported_topology") {
    return {
      indexSpec: CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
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
      operatorChecklist: [
        "Sharded MongoDB is unsupported for billing uniqueness — fail closed",
        "Use a replica set topology for transactional billing invariants",
      ],
    };
  }

  const duplicates = await findDuplicateCheckoutSessionGroups(collection).catch(
    (err) => ({
      error: String(err?.message || err),
    })
  );
  const duplicateGroups = Array.isArray(duplicates) ? duplicates : [];
  const duplicateScanError = Array.isArray(duplicates)
    ? null
    : duplicates?.error || "duplicate_scan_failed";

  const indexPresence = await listCheckoutSessionIndexPresence(collection);

  const blockerReasons = [];
  if (duplicateScanError) {
    blockerReasons.push(`duplicate_scan_error:${duplicateScanError}`);
  }
  if (duplicateGroups.length > 0) {
    blockerReasons.push("duplicate_checkout_session_rows");
  }
  if (!indexPresence.present) {
    blockerReasons.push("unique_index_missing");
  } else if (indexPresence.definitionMatch === false) {
    if (indexPresence.uniqueMatch === false) {
      blockerReasons.push("unique_index_unique_flag_mismatch");
    }
    if (indexPresence.keyMatch === false) {
      blockerReasons.push("unique_index_key_mismatch");
    }
    if (indexPresence.filterMatch === false) {
      blockerReasons.push("unique_index_partial_filter_mismatch");
    }
  }

  const readyToBuildIndex =
    !duplicateScanError &&
    duplicateGroups.length === 0 &&
    Boolean(allowIndexBuild);

  /** Never claim ready when scan failed or definition mismatches. */
  const readinessState = duplicateScanError
    ? "unknown"
    : indexPresence.present &&
        indexPresence.definitionMatch === true &&
        duplicateGroups.length === 0
      ? "ready"
      : "not_ready";

  const readinessStatus = classifyCheckoutSessionReadinessStatus({
    topology,
    collectionAvailable: true,
    duplicateScanError,
    duplicateGroupCount: duplicateGroups.length,
    indexPresence,
  });

  const redactedDuplicates = duplicateGroups.slice(0, 20).map((g) => ({
    checkoutSessionId:
      typeof g?._id === "string" ? g._id.slice(0, 12) + "…" : "[id]",
    count: Number(g?.count) || 0,
    sampleCount: Array.isArray(g?.sampleIds) ? g.sampleIds.length : 0,
  }));

  return {
    indexSpec: CHECKOUT_SESSION_UNIQUE_INDEX_SPEC,
    // present = candidate found by name/key; ready requires definitionMatch
    indexPresent: Boolean(indexPresence.present),
    definitionMatch: Boolean(indexPresence.definitionMatch),
    indexPresence,
    duplicateGroupCount: duplicateGroups.length,
    duplicateGroups: redactedDuplicates,
    duplicateScanError,
    readinessState,
    readinessStatus,
    readyToBuildIndex,
    allowIndexBuild: Boolean(allowIndexBuild),
    mutatesData: false,
    buildsIndexes: false,
    blockerReasons,
    operatorChecklist: [
      "Run duplicate scan on a disposable/staging copy first",
      "Resolve or merge duplicate non-empty checkoutSessionId rows manually with approval",
      "Confirm null/missing/empty checkoutSessionId rows remain (partial index excludes them)",
      "Create unique partial index with exact name/key/filter from CHECKOUT_SESSION_UNIQUE_INDEX_SPEC",
      "Verify readiness checks definitionMatch (unique+key+filter), not name alone",
      "Verify application createOrUpdateSubscription race handling still catches E11000",
      "Do not autoIndex unique constraints blindly in production startup",
      "Sharded topologies are unsupported — fail closed",
    ],
  };
}

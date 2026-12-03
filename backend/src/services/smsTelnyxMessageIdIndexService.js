/**
 * M8.2: safe preflight for SMS.telnyxMessageId unique partial index.
 * Never deletes or rewrites SMS rows. Reports duplicate provider IDs and
 * only attempts index creation when the collection is clean.
 *
 * Exact MongoDB index definition:
 *   key: { telnyxMessageId: 1 }
 *   unique: true
 *   name: telnyxMessageId_unique_sparse
 *   partialFilterExpression: { telnyxMessageId: { $type: "string", $gt: "" } }
 *
 * Behavior under this definition:
 *   - missing field: not indexed (no collision)
 *   - null: not indexed (no collision)
 *   - "": not indexed (no collision)
 *   - non-empty string: unique across the collection
 *
 * Operational procedure:
 *   1. Run findDuplicateTelnyxMessageIds() / ensureTelnyxMessageIdUniqueIndex().
 *   2. If legacy_duplicate_telnyx_message_ids, resolve duplicates manually (no auto-delete).
 *   3. Re-run ensure until ok (index_ready or index_already_present with matching options).
 *   4. Do not assume uniqueness in production until ensure returns ok: true.
 */

import SMS from "../models/SMS.js";

export const TELNYX_MESSAGE_ID_INDEX_NAME = "telnyxMessageId_unique_sparse";

/** Canonical createIndex options — keep in sync with SMS.js schema index. */
export const TELNYX_MESSAGE_ID_INDEX_SPEC = {
  key: { telnyxMessageId: 1 },
  options: {
    unique: true,
    name: TELNYX_MESSAGE_ID_INDEX_NAME,
    partialFilterExpression: {
      telnyxMessageId: { $type: "string", $gt: "" },
    },
    background: true,
  },
};

/**
 * Find telnyxMessageId values that appear more than once (legacy collisions).
 * Only non-empty strings are considered (matches the partial index filter).
 * @param {number} [limit=20]
 */
export async function findDuplicateTelnyxMessageIds(limit = 20) {
  const rows = await SMS.aggregate([
    {
      $match: {
        telnyxMessageId: { $type: "string", $gt: "" },
      },
    },
    {
      $group: {
        _id: "$telnyxMessageId",
        count: { $sum: 1 },
        users: { $addToSet: "$user" },
        ids: { $push: "$_id" },
      },
    },
    { $match: { count: { $gt: 1 } } },
    { $limit: Math.max(1, Number(limit) || 20) },
  ]);
  return rows.map((r) => ({
    telnyxMessageId: r._id,
    count: r.count,
    userCount: Array.isArray(r.users) ? r.users.filter(Boolean).length : 0,
    sampleIds: (r.ids || []).slice(0, 5).map((id) => String(id)),
  }));
}

function classifyIndexCreateError(msg) {
  const s = String(msg || "");
  // Same name/options already present — success.
  if (/already exists/i.test(s) && !/IndexOptionsConflict|IndexKeySpecsConflict/i.test(s)) {
    return { ok: true, reason: "index_already_present" };
  }
  // Name or key conflict with a *different* definition — not silently successful.
  if (/IndexOptionsConflict|IndexKeySpecsConflict|already exists with a different name/i.test(s)) {
    return { ok: false, reason: "index_definition_conflict", error: s.slice(0, 500) };
  }
  if (/duplicate key/i.test(s)) {
    return { ok: false, reason: "legacy_duplicate_telnyx_message_ids", error: s.slice(0, 500) };
  }
  return { ok: false, reason: "index_create_failed", error: s.slice(0, 500) };
}

/**
 * @returns {Promise<{
 *   ok: boolean,
 *   reason: string,
 *   duplicates?: Array<object>,
 *   indexName?: string,
 *   error?: string,
 * }>}
 */
export async function ensureTelnyxMessageIdUniqueIndex() {
  const duplicates = await findDuplicateTelnyxMessageIds(20);
  if (duplicates.length > 0) {
    return {
      ok: false,
      reason: "legacy_duplicate_telnyx_message_ids",
      duplicates,
      indexName: TELNYX_MESSAGE_ID_INDEX_NAME,
    };
  }

  try {
    await SMS.collection.createIndex(
      TELNYX_MESSAGE_ID_INDEX_SPEC.key,
      TELNYX_MESSAGE_ID_INDEX_SPEC.options
    );
    return {
      ok: true,
      reason: "index_ready",
      indexName: TELNYX_MESSAGE_ID_INDEX_NAME,
    };
  } catch (err) {
    const classified = classifyIndexCreateError(err?.message || err);
    return {
      ...classified,
      indexName: TELNYX_MESSAGE_ID_INDEX_NAME,
    };
  }
}

export { classifyIndexCreateError };

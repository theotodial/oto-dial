/**
 * Effective MongoDB privilege verification for M8.1 isolation.
 *
 * Uses the authenticated connection's connectionStatus { showPrivileges: true }
 * (includes inherited role expansions). Does NOT trust env var names, URI
 * string compares, role-name assumptions, or Mongoose hooks as proof of DB authz.
 *
 * Fail-closed on missing/incomplete/malformed privilege metadata.
 */

import {
  resolveM81ProtectedCollectionSet,
  M81_PROTECTED_COLLECTIONS_CANONICAL,
} from "./protectedResources.js";
import {
  M81_MUTATION_ACTION_SET,
  M81_APP_ALLOWED_SET,
  M81_WORKER_REQUIRED_ON_PROTECTED,
  M81_WORKER_ALLOWED_ON_PROTECTED_SET,
  isWorkerForbiddenAction,
  classifyActionForApp,
} from "./privilegeActions.js";

export const M81_PRIVILEGE_PROBE_COMMAND = Object.freeze({
  connectionStatus: 1,
  showPrivileges: true,
});

/**
 * Normalize a privilege resource into a scope descriptor relative to dbName
 * and the protected collection set.
 *
 * @returns {{ kind: 'unrelated'|'collection'|'db_wildcard'|'cluster'|'malformed', collections?: string[] }}
 */
export function classifyPrivilegeResourceScope(
  resource,
  { dbName, protectedCollections }
) {
  if (resource == null || typeof resource !== "object") {
    return { kind: "malformed" };
  }

  if (resource.anyResource === true) {
    return { kind: "cluster" };
  }
  if (resource.cluster === true) {
    return { kind: "cluster" };
  }

  const db = resource.db;
  const coll = resource.collection;

  // Cluster-shaped empty resource used by some Mongo builds
  if (db === "" && (coll === "" || coll == null)) {
    return { kind: "cluster" };
  }

  if (typeof db !== "string") {
    return { kind: "malformed" };
  }

  // Other databases are unrelated unless wildcard / empty db meaning all
  if (db !== dbName && db !== "*") {
    return { kind: "unrelated" };
  }

  if (coll === "" || coll == null || coll === "*") {
    return { kind: "db_wildcard" };
  }

  if (typeof coll !== "string" || !coll) {
    return { kind: "malformed" };
  }

  if (protectedCollections.has(coll)) {
    return { kind: "collection", collections: [coll] };
  }

  return { kind: "unrelated" };
}

function safeActionsList(actions) {
  if (!Array.isArray(actions)) return null;
  const out = [];
  for (const a of actions) {
    if (typeof a !== "string" || !a) return null;
    out.push(a);
  }
  return out;
}

/**
 * Pure evaluation of authenticatedUserPrivileges against an expected identity profile.
 *
 * @param {'application'|'worker'} profile
 * @param {object} authInfo - connectionStatus.authInfo
 * @param {{ dbName: string, protectedCollections?: Set<string> }} ctx
 */
export function evaluateEffectivePrivileges(profile, authInfo, ctx = {}) {
  const dbName = String(ctx.dbName || "").trim();
  if (!dbName) {
    return {
      ok: false,
      reason: "privilege_eval_missing_db_name",
      canCloseM81: false,
    };
  }

  if (!authInfo || typeof authInfo !== "object") {
    return {
      ok: false,
      reason: "privilege_authinfo_missing",
      canCloseM81: false,
    };
  }

  const users = authInfo.authenticatedUsers;
  if (!Array.isArray(users) || users.length === 0) {
    return {
      ok: false,
      reason: "privilege_no_authenticated_user",
      note:
        "MongoDB authentication is required for M8.1 privilege boundary. Unauthenticated deployments fail closed.",
      canCloseM81: false,
    };
  }

  const privileges = authInfo.authenticatedUserPrivileges;
  if (!Array.isArray(privileges)) {
    return {
      ok: false,
      reason: "privilege_list_unavailable",
      note:
        "connectionStatus.showPrivileges did not return authenticatedUserPrivileges. Fail closed.",
      canCloseM81: false,
    };
  }

  // Empty privilege list for an authenticated user is suspicious / incomplete.
  if (privileges.length === 0) {
    return {
      ok: false,
      reason: "privilege_list_empty",
      note:
        "Authenticated user reported zero effective privileges — treat as incomplete metadata.",
      canCloseM81: false,
    };
  }

  const protectedCollections =
    ctx.protectedCollections instanceof Set
      ? ctx.protectedCollections
      : resolveM81ProtectedCollectionSet();

  /** @type {Map<string, Set<string>>} */
  const effectiveByCollection = new Map();
  for (const name of M81_PROTECTED_COLLECTIONS_CANONICAL) {
    effectiveByCollection.set(name, new Set());
  }

  const violations = [];
  let malformed = false;

  for (let i = 0; i < privileges.length; i++) {
    const entry = privileges[i];
    if (!entry || typeof entry !== "object") {
      malformed = true;
      violations.push({ code: "malformed_privilege_entry", index: i });
      continue;
    }

    const actions = safeActionsList(entry.actions);
    if (!actions) {
      malformed = true;
      violations.push({ code: "malformed_actions", index: i });
      continue;
    }

    const scope = classifyPrivilegeResourceScope(entry.resource, {
      dbName,
      protectedCollections,
    });

    if (scope.kind === "malformed") {
      malformed = true;
      violations.push({ code: "malformed_resource", index: i });
      continue;
    }

    if (scope.kind === "unrelated") {
      // Worker must not hold forbidden cluster/user-admin actions even on other DBs
      // when those actions are cluster-scoped — handled below for cluster/db.
      // Collection grants on unrelated collections are fine for the app
      // (app may write other business collections).
      if (profile === "worker") {
        for (const action of actions) {
          if (isWorkerForbiddenAction(action)) {
            violations.push({
              code: "worker_forbidden_action_unrelated_resource",
              action,
              // Do not echo full resource names beyond kind
              scope: "unrelated",
            });
          }
        }
      }
      continue;
    }

    // Touches protected resources (collection-specific, db wildcard, or cluster)
    for (const action of actions) {
      if (profile === "application") {
        const cls = classifyActionForApp(action);
        if (cls === "forbidden_mutation" || cls === "unknown_fail_closed") {
          violations.push({
            code:
              cls === "forbidden_mutation"
                ? "app_mutation_privilege_on_protected"
                : "app_unknown_action_on_protected",
            action,
            scope: scope.kind,
          });
        }
      } else if (profile === "worker") {
        if (isWorkerForbiddenAction(action)) {
          violations.push({
            code: "worker_forbidden_admin_action",
            action,
            scope: scope.kind,
          });
        }
        if (
          scope.kind === "cluster" ||
          scope.kind === "db_wildcard"
        ) {
          // Broad scopes that include mutation are only acceptable if every
          // action is within the worker allowlist for protected resources.
          // Prefer collection-scoped roles; reject broad admin-ish grants.
          if (
            M81_MUTATION_ACTION_SET.has(action) &&
            !M81_WORKER_ALLOWED_ON_PROTECTED_SET.has(action)
          ) {
            violations.push({
              code: "worker_broad_scope_disallowed_action",
              action,
              scope: scope.kind,
            });
          }
          // Database-wide or cluster mutation grants are over-broad even if
          // action is in the allowlist — worker must not get db-wide write.
          if (M81_MUTATION_ACTION_SET.has(action)) {
            violations.push({
              code: "worker_mutation_via_broad_scope",
              action,
              scope: scope.kind,
              note:
                "Worker mutations must be collection-scoped to M8.1 protected resources only.",
            });
          }
        }
      }
    }

    // Accumulate effective actions for required-check
    if (scope.kind === "collection") {
      for (const c of scope.collections) {
        if (!effectiveByCollection.has(c)) {
          effectiveByCollection.set(c, new Set());
        }
        const set = effectiveByCollection.get(c);
        for (const action of actions) set.add(action);
      }
    } else if (scope.kind === "db_wildcard" || scope.kind === "cluster") {
      for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
        const set = effectiveByCollection.get(c);
        for (const action of actions) set.add(action);
      }
    }
  }

  if (malformed) {
    return {
      ok: false,
      reason: "privilege_metadata_malformed",
      violationCount: violations.length,
      violationCodes: [...new Set(violations.map((v) => v.code))],
      canCloseM81: false,
    };
  }

  if (profile === "application") {
    // App must not mutate protected resources (including via broad scopes).
    const mutationViolations = violations.filter((v) =>
      [
        "app_mutation_privilege_on_protected",
        "app_unknown_action_on_protected",
      ].includes(v.code)
    );
    if (mutationViolations.length > 0) {
      return {
        ok: false,
        reason: "app_has_protected_mutation_privileges",
        violationCount: mutationViolations.length,
        violationCodes: [
          ...new Set(mutationViolations.map((v) => v.code)),
        ],
        // Safe summary only — never dump full privilege documents
        sampleActions: [
          ...new Set(mutationViolations.map((v) => v.action).filter(Boolean)),
        ].slice(0, 12),
        canCloseM81: false,
      };
    }

    // Soft: ensure find exists on canonical collections (fail closed if missing —
    // otherwise app cannot perform required reads and "ready" would be dishonest).
    const missingFind = [];
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      const set = effectiveByCollection.get(c) || new Set();
      if (!set.has("find")) missingFind.push(c);
    }
    if (missingFind.length > 0) {
      return {
        ok: false,
        reason: "app_missing_required_find_on_protected",
        missingCollectionCount: missingFind.length,
        canCloseM81: false,
      };
    }

    return {
      ok: true,
      profile: "application",
      authenticatedUserCount: users.length,
      privilegeEntryCount: privileges.length,
      canCloseM81: false,
    };
  }

  if (profile === "worker") {
    if (violations.length > 0) {
      return {
        ok: false,
        reason: "worker_privilege_policy_violation",
        violationCount: violations.length,
        violationCodes: [...new Set(violations.map((v) => v.code))],
        sampleActions: [
          ...new Set(violations.map((v) => v.action).filter(Boolean)),
        ].slice(0, 12),
        canCloseM81: false,
      };
    }

    const missing = [];
    for (const c of M81_PROTECTED_COLLECTIONS_CANONICAL) {
      const set = effectiveByCollection.get(c) || new Set();
      for (const req of M81_WORKER_REQUIRED_ON_PROTECTED) {
        if (!set.has(req)) {
          missing.push({ collection: c, action: req });
        }
      }
      // Reject unexpected extras on protected collections
      for (const action of set) {
        if (!M81_WORKER_ALLOWED_ON_PROTECTED_SET.has(action)) {
          // Allow harmless read-ish unknowns? Fail closed per mission.
          if (!M81_APP_ALLOWED_SET.has(action)) {
            violations.push({
              code: "worker_unexpected_action_on_protected",
              action,
              collection: c,
            });
          }
        }
      }
    }

    if (violations.length > 0) {
      return {
        ok: false,
        reason: "worker_unexpected_protected_actions",
        violationCount: violations.length,
        violationCodes: [...new Set(violations.map((v) => v.code))],
        canCloseM81: false,
      };
    }

    if (missing.length > 0) {
      return {
        ok: false,
        reason: "worker_missing_required_privileges",
        missingCount: missing.length,
        // collection names are not secrets; limit volume
        missingSample: missing.slice(0, 8),
        canCloseM81: false,
      };
    }

    return {
      ok: true,
      profile: "worker",
      authenticatedUserCount: users.length,
      privilegeEntryCount: privileges.length,
      canCloseM81: false,
    };
  }

  return {
    ok: false,
    reason: "privilege_unknown_profile",
    profile: String(profile),
    canCloseM81: false,
  };
}

/**
 * Fetch connectionStatus.showPrivileges from a MongoDB db handle (native or mongoose).
 * @param {import('mongodb').Db | { admin: Function, databaseName?: string, namespace?: string }} db
 */
export async function fetchAuthenticatedPrivilegeSnapshot(db) {
  if (!db || typeof db.admin !== "function") {
    return {
      ok: false,
      reason: "privilege_db_handle_unavailable",
      canCloseM81: false,
    };
  }

  let raw;
  try {
    raw = await db.admin().command({ ...M81_PRIVILEGE_PROBE_COMMAND });
  } catch (err) {
    return {
      ok: false,
      reason: "privilege_connection_status_failed",
      errorClass: err?.codeName || err?.name || "Error",
      // Never include URI / credentials; message may still leak — redact aggressively
      errorSafe: String(err?.codeName || err?.message || "command_failed").slice(
        0,
        120
      ),
      canCloseM81: false,
    };
  }

  if (!raw || typeof raw !== "object") {
    return {
      ok: false,
      reason: "privilege_connection_status_malformed",
      canCloseM81: false,
    };
  }

  if (raw.ok !== 1 && raw.ok !== true) {
    return {
      ok: false,
      reason: "privilege_connection_status_not_ok",
      canCloseM81: false,
    };
  }

  const authInfo = raw.authInfo;
  if (!authInfo || typeof authInfo !== "object") {
    return {
      ok: false,
      reason: "privilege_authinfo_missing",
      canCloseM81: false,
    };
  }

  // Some deployments omit showPrivileges expansion when unauthorized —
  // authenticatedUserPrivileges must be present as an array.
  if (!Object.prototype.hasOwnProperty.call(authInfo, "authenticatedUserPrivileges")) {
    return {
      ok: false,
      reason: "privilege_show_privileges_unsupported_or_stripped",
      note:
        "MongoDB did not expose authenticatedUserPrivileges. Keep readiness fail-closed; do not invent a weaker check.",
      canCloseM81: false,
    };
  }

  const dbName =
    (typeof db.databaseName === "string" && db.databaseName) ||
    (typeof db.namespace === "string" && db.namespace) ||
    null;

  return {
    ok: true,
    authInfo,
    dbName,
    // Never return raw privilege documents to callers that might log them.
  };
}

/**
 * End-to-end verify for a db handle.
 * @param {'application'|'worker'} profile
 */
export async function verifyM81MongoPrivileges(db, profile, opts = {}) {
  const snap = await fetchAuthenticatedPrivilegeSnapshot(db);
  if (!snap.ok) return snap;

  const dbName = String(opts.dbName || snap.dbName || "").trim();
  if (!dbName) {
    return {
      ok: false,
      reason: "privilege_eval_missing_db_name",
      canCloseM81: false,
    };
  }

  return evaluateEffectivePrivileges(profile, snap.authInfo, {
    dbName,
    protectedCollections: opts.protectedCollections,
  });
}

/**
 * Evaluate a pre-fetched / injected authInfo (tests + negative fixtures).
 */
export function verifyM81MongoPrivilegesFromAuthInfo(
  profile,
  authInfo,
  { dbName, protectedCollections } = {}
) {
  return evaluateEffectivePrivileges(profile, authInfo, {
    dbName,
    protectedCollections,
  });
}

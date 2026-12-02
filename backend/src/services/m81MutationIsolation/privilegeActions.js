/**
 * MongoDB privilege action classification for M8.1 boundary enforcement.
 * Uses MongoDB action names from connectionStatus / role privileges.
 */

/** Actions that mutate data, schema, or bypass validation on a resource. */
export const M81_MUTATION_OR_ADMIN_ACTIONS = Object.freeze([
  "insert",
  "update",
  "remove",
  "createIndex",
  "dropIndex",
  "createCollection",
  "dropCollection",
  "collMod",
  "convertToCapped",
  "emptycapped",
  "reIndex",
  "renameCollectionFrom",
  "renameCollectionTo",
  "bypassDocumentValidation",
  "dropDatabase",
]);

/** Cluster / user-admin actions the mutation worker must not hold. */
export const M81_WORKER_FORBIDDEN_ACTIONS = Object.freeze([
  "dropDatabase",
  "createUser",
  "dropUser",
  "createRole",
  "dropRole",
  "grantRole",
  "revokeRole",
  "viewUser",
  "viewRole",
  "authSchemaUpgrade",
  "invalidateUserCache",
  "userAdmin",
  "userAdminAnyDatabase",
  "dbAdminAnyDatabase",
  "clusterAdmin",
  "clusterManager",
  "shutdown",
  "replSetConfigure",
  "replSetGetConfig",
  "addShard",
  "removeShard",
  "enableSharding",
  "flushRouterConfig",
  "planCacheWrite",
  "impersonate",
  "inprog",
  "killop",
  "applyOps",
]);

/** Read-oriented actions acceptable for the ordinary application on M8.1 resources. */
export const M81_APP_ALLOWED_ON_PROTECTED = Object.freeze([
  "find",
  "listIndexes",
  "collStats",
  "dbHash",
  "changeStream",
]);

/** Minimum actions the worker must effectively hold on each protected collection. */
export const M81_WORKER_REQUIRED_ON_PROTECTED = Object.freeze([
  "find",
  "insert",
  "update",
  "remove",
  "createIndex",
  "createCollection",
]);

/** Extra actions worker may hold on protected collections without being over-privileged. */
export const M81_WORKER_ALLOWED_EXTRA_ON_PROTECTED = Object.freeze([
  "dropIndex",
  "listIndexes",
  "collStats",
  "dbHash",
  "changeStream",
  "bypassDocumentValidation",
]);

export const M81_MUTATION_ACTION_SET = new Set(M81_MUTATION_OR_ADMIN_ACTIONS);
export const M81_WORKER_FORBIDDEN_SET = new Set(M81_WORKER_FORBIDDEN_ACTIONS);
export const M81_APP_ALLOWED_SET = new Set(M81_APP_ALLOWED_ON_PROTECTED);
export const M81_WORKER_REQUIRED_SET = new Set(M81_WORKER_REQUIRED_ON_PROTECTED);
export const M81_WORKER_ALLOWED_ON_PROTECTED_SET = new Set([
  ...M81_WORKER_REQUIRED_ON_PROTECTED,
  ...M81_WORKER_ALLOWED_EXTRA_ON_PROTECTED,
]);

export function classifyActionForApp(action) {
  const a = String(action || "");
  if (M81_MUTATION_ACTION_SET.has(a)) return "forbidden_mutation";
  if (M81_APP_ALLOWED_SET.has(a)) return "allowed_read";
  // Unknown actions on protected resources fail closed for the app.
  return "unknown_fail_closed";
}

export function isWorkerForbiddenAction(action) {
  return M81_WORKER_FORBIDDEN_SET.has(String(action || ""));
}

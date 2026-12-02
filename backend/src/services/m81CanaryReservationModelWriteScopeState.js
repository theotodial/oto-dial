/**
 * M8.1-D39 — Module-private write-scope ALS (not process isolation).
 *
 * Holds a branded write-scope handle in AsyncLocalStorage. Never uses
 * globalThis, Symbol.for, or caller-supplied tokens as authority.
 * Same-process code that can import authorized service entry points remains
 * inside the same trust boundary.
 */

import { AsyncLocalStorage } from "node:async_hooks";

/** Module-local brand — not Symbol.for (not forgeable across realms by name). */
const M81_WRITE_SCOPE_BRAND = Symbol("m81.serviceModelWriteScope");

const writeScopeAls = new AsyncLocalStorage();

/**
 * @typedef {{
 *   status: 'active'|'completed'|'failed',
 *   mintedAt: number,
 *   connectionLease: object|null,
 *   session: object|null,
 *   operationIdentity: object|null,
 *   databaseName: string|null,
 *   generation: number,
 * }} M81WriteScopeHandle
 */

/**
 * @param {object} binding
 * @param {() => any} fn
 */
export function runWithBrandedWriteScope(binding, fn) {
  /** @type {M81WriteScopeHandle} */
  const handle = {
    [M81_WRITE_SCOPE_BRAND]: true,
    status: "active",
    mintedAt: Date.now(),
    connectionLease: binding?.connectionLease || null,
    session: binding?.session ?? null,
    operationIdentity: binding?.operationIdentity || null,
    databaseName: binding?.databaseName || null,
    generation: Number(binding?.generation) || 1,
  };

  return writeScopeAls.run(handle, () => {
    try {
      const result = fn();
      if (result != null && typeof result.then === "function") {
        return Promise.resolve(result).then(
          (v) => {
            if (handle.status === "active") handle.status = "completed";
            return v;
          },
          (err) => {
            if (handle.status === "active") handle.status = "failed";
            throw err;
          }
        );
      }
      if (handle.status === "active") handle.status = "completed";
      return result;
    } catch (err) {
      if (handle.status === "active") handle.status = "failed";
      throw err;
    }
  });
}

/** Active branded write-scope handle, or null. */
export function getActiveBrandedWriteScope() {
  const store = writeScopeAls.getStore();
  if (!store || store[M81_WRITE_SCOPE_BRAND] !== true) return null;
  if (store.status !== "active") return null;
  return store;
}

export function isBrandedWriteScopeActive() {
  return getActiveBrandedWriteScope() != null;
}

/** Test/diagnostic: prove globalThis depth is ignored. */
export function getLegacyGlobalWriteDepthIgnored() {
  return Number(globalThis.__otodialM81ModelWriteGuardState?.depth || 0);
}

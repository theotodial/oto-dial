/**
 * M8.1-D18.1: Authoritative admin HTTP principal (WeakMap-sealed).
 *
 * Attached only by requireAdmin after DB-backed role/status checks.
 * Fabricated `req` objects cannot mint reservation authority without this seal —
 * setting Symbol flags alone is insufficient.
 *
 * Residual: a compromised process that can invoke requireAdmin's attach path
 * (or import test attach under disposable test runtime) can still obtain a principal.
 */

import crypto from "node:crypto";
import { getAdminRolesForUser } from "../constants/adminAccess.js";
import { isDisposableReservationTestRuntime } from "./m81CanaryReservationMutationAuthority.testRuntime.js";

const principalRegistry = new WeakMap();

/** Same marker requireAdmin already sets for nested middleware reuse. */
export const ADMIN_AUTHZ_AUTHORITATIVE = Symbol.for(
  "otodial.adminAuthzAuthoritative"
);

/** Opaque principal handle — JSON clones are useless. */
export const ADMIN_REQUEST_PRINCIPAL = Symbol.for(
  "otodial.adminRequestPrincipal"
);

const PRINCIPAL_KIND = "m81-d181-admin-request-principal";

/**
 * Attach after successful requireAdmin authorization.
 */
export function attachAuthoritativeAdminPrincipal(req, user) {
  if (!req || typeof req !== "object" || !user) {
    throw new Error("admin_principal_attach_requires_req_and_user");
  }
  const userId = String(user._id || user.id || "").trim();
  if (!userId) {
    throw new Error("admin_principal_attach_requires_user_id");
  }
  if (user.role !== "admin") {
    throw new Error("admin_principal_attach_requires_admin_role");
  }
  if (user.status && user.status !== "active") {
    throw new Error("admin_principal_attach_requires_active_status");
  }

  const handle = Object.freeze({ kind: PRINCIPAL_KIND, v: 1 });
  principalRegistry.set(handle, {
    kind: PRINCIPAL_KIND,
    userId,
    adminRoles: getAdminRolesForUser(user),
    status: user.status || "active",
    role: "admin",
    attachedAt: Date.now(),
    nonce: crypto.randomBytes(12).toString("hex"),
  });

  req[ADMIN_AUTHZ_AUTHORITATIVE] = true;
  req[ADMIN_REQUEST_PRINCIPAL] = handle;
  return handle;
}

/**
 * Resolve sealed principal from an HTTP request. Plain/fabricated req → null.
 */
export function resolveAuthoritativeAdminPrincipal(req) {
  if (!req || typeof req !== "object") return null;
  if (req[ADMIN_AUTHZ_AUTHORITATIVE] !== true) return null;
  const handle = req[ADMIN_REQUEST_PRINCIPAL];
  if (!handle || typeof handle !== "object") return null;
  const material = principalRegistry.get(handle);
  if (!material || material.kind !== PRINCIPAL_KIND) return null;
  if (!material.userId || material.role !== "admin") return null;
  return {
    userId: material.userId,
    adminRoles: [...(material.adminRoles || [])],
    status: material.status,
    attachedAt: material.attachedAt,
    nonce: material.nonce,
  };
}

export function isAuthoritativeAdminRequest(req) {
  return resolveAuthoritativeAdminPrincipal(req) != null;
}

/**
 * Disposable-test-only attach. Refuses production runtime.
 */
export function attachAuthoritativeAdminPrincipalForTests(req, user, env = process.env) {
  if (!isDisposableAdminPrincipalTestRuntime(env)) {
    return {
      ok: false,
      reason: "admin_principal_test_attach_refused_outside_disposable_runtime",
    };
  }
  attachAuthoritativeAdminPrincipal(req, user);
  return { ok: true };
}

/**
 * D30: admin principal test attach uses the same disposable classifier as
 * reservation mint/hooks — no independent weaker gate.
 */
export function isDisposableAdminPrincipalTestRuntime(env = process.env) {
  return isDisposableReservationTestRuntime(env);
}

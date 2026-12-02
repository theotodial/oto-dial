/**
 * M8.1-D18/D18.1/D28/D28.1: HTTP control helpers for canary reservation mutations.
 *
 * No mutation router is mounted by default. When added under
 *   /api/admin/m81-canary-reservation/*
 * it must sit behind authenticateUser + requireAdmin (which attaches the
 * WeakMap admin principal). Mint only via .httpMint.js — never via fabricated req.
 *
 * D28/D28.1: HTTP responses preserve outcomeClass distinctions — never collapse
 * indeterminate / audit durability failure into generic 200/500 alone.
 * 409 never means "mint a new operation ID".
 */

import jwt from "jsonwebtoken";
import { mintHttpAdminMutationAuthority } from "./m81CanaryReservationMutationAuthority.httpMint.js";
import {
  M81_CANARY_RESERVATION_ADMIN_ROLE,
  detectForgedActorFields,
} from "./m81CanaryReservationMutationAuthority.js";
import { resolveAuthoritativeAdminPrincipal } from "./m81AdminRequestPrincipal.js";
import {
  acquireCanaryReservation,
  renewCanaryReservation,
  releaseCanaryReservation,
  invalidateCanaryReservation,
  reconcileCanaryReservationSlot,
  finalizeReservationOutcome,
  sanitizeReservationDiagnosticDeep,
  describeReservationHttpRetryContract,
  M81_RESERVATION_OUTCOME_CLASS,
} from "./m81CanaryReservationService.js";

export { M81_CANARY_RESERVATION_ADMIN_ROLE, detectForgedActorFields };

/** D28.1: mutation HTTP router remains intentionally unmounted. */
export const M81_HTTP_MUTATION_ROUTER_MOUNTED = false;

/**
 * Worker isolation requires an independently verifiable actor proof JWT for
 * HTTP_ADMIN attestations. Prefer the request Bearer token; otherwise mint a
 * short-lived proof from the already-authorized admin principal (server-side).
 * Never trust client-supplied role expansions as proof.
 */
export function resolveHttpActorProofJwt(req, { principal, env = process.env } = {}) {
  const authHeader = String(req?.headers?.authorization || "");
  if (authHeader.startsWith("Bearer ")) {
    const bearer = authHeader.slice("Bearer ".length).trim();
    if (bearer) return { ok: true, actorProofJwt: bearer, source: "authorization_bearer" };
  }

  const secret = String(env.JWT_SECRET || "").trim();
  if (!secret) {
    return { ok: false, reason: "jwt_secret_missing_for_http_actor_proof" };
  }
  const userId = String(principal?.userId || "").trim();
  if (!userId) {
    return { ok: false, reason: "actor_proof_principal_missing" };
  }
  const adminRoles = Array.isArray(principal?.adminRoles)
    ? principal.adminRoles.map(String)
    : [];
  const actorProofJwt = jwt.sign(
    {
      userId,
      adminRoles,
      role: "admin",
      purpose: "m81_isolation_actor_proof",
    },
    secret,
    { expiresIn: "2m" }
  );
  return { ok: true, actorProofJwt, source: "minted_from_admin_principal" };
}

/**
 * Map a reservation service result to an HTTP-safe envelope (status + body).
 * Does not invent confirmation; recursively strips tokens/secrets.
 */
export function mapReservationOutcomeToHttp(result = {}) {
  const finalized = finalizeReservationOutcome(result);
  const body = sanitizeReservationDiagnosticDeep(finalized, {
    includeOwnerToken: false,
  });
  // Always strip ownerToken from HTTP — even if finalize preserved it.
  if (body && typeof body === "object") {
    delete body.ownerToken;
  }

  const oc = String(body.outcomeClass || "");
  const retry = describeReservationHttpRetryContract(oc);
  let httpStatus = 500;
  if (
    oc === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_COMMITTED ||
    oc === M81_RESERVATION_OUTCOME_CLASS.REPLAY_CONFIRMED ||
    oc === M81_RESERVATION_OUTCOME_CLASS.OBSERVED_ONLY
  ) {
    httpStatus = body.ok === true ? 200 : 409;
  } else if (oc === M81_RESERVATION_OUTCOME_CLASS.CONFIRMED_DENIED) {
    httpStatus = 409;
  } else if (oc === M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED) {
    httpStatus = 403;
  } else if (oc === M81_RESERVATION_OUTCOME_CLASS.OPERATION_ID_CONFLICT) {
    httpStatus = 409;
  } else if (
    oc === M81_RESERVATION_OUTCOME_CLASS.INDETERMINATE ||
    oc === M81_RESERVATION_OUTCOME_CLASS.RECONCILIATION_REQUIRED ||
    oc === M81_RESERVATION_OUTCOME_CLASS.AUDIT_DURABILITY_FAILURE ||
    oc === M81_RESERVATION_OUTCOME_CLASS.RETRY_EXHAUSTED
  ) {
    // 409 Conflict-with-uncertainty: must not look like 500 "safe to retry new op"
    // or 200 "confirmed". Clients must reconcile with the same operationId.
    httpStatus = 409;
    body.httpOutcomeHint =
      "indeterminate_or_durability_unconfirmed_reconcile_before_retry";
  } else if (body.ok === true) {
    httpStatus = 200;
  } else if (
    /unauthenticated|insufficient|authorization|permission|forged/i.test(
      String(body.reason || "")
    )
  ) {
    httpStatus = 403;
  } else {
    httpStatus = 409;
  }

  return {
    httpStatus,
    body: {
      ...body,
      mayRetry: retry.mayRetry,
      reconcileRequired: retry.reconcileRequired,
      retainOperationId: retry.retainOperationId,
      mintNewOperationIdAllowed: false,
      httpRetryNote: retry.note,
      canaryExecutionAllowed: false,
      m81Status: body.m81Status || "CRITICAL_OPEN",
      httpMutationRouterMounted: M81_HTTP_MUTATION_ROUTER_MOUNTED,
    },
  };
}

/**
 * Authorize an HTTP mutation from requireAdmin's sealed principal only.
 */
export function authorizeHttpReservationMutation(req, { reason, action } = {}) {
  return mintHttpAdminMutationAuthority({ req, reason, action });
}

/**
 * Execute a mutation after HTTP authorization.
 * Returns service result; use mapReservationOutcomeToHttp for status mapping.
 */
export async function executeAuthorizedHttpReservationMutation({
  req,
  action,
  reason,
  params = {},
  env = process.env,
} = {}) {
  const minted = mintHttpAdminMutationAuthority({
    req,
    reason,
    action,
    allowedActions: action ? [String(action)] : null,
  });
  if (!minted.ok) {
    return finalizeReservationOutcome({
      ok: false,
      reason: minted.reason,
      requiredRole: minted.requiredRole || M81_CANARY_RESERVATION_ADMIN_ROLE,
      blockers: minted.blockers || null,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      outcomeClass: M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED,
    });
  }

  // Isolation worker re-verifies HTTP_ADMIN via JWT; pass Bearer or mint from principal.
  const principal = resolveAuthoritativeAdminPrincipal(req);
  const proof = resolveHttpActorProofJwt(req, {
    principal: principal || {
      userId: minted.actorAdminId,
      adminRoles: [M81_CANARY_RESERVATION_ADMIN_ROLE],
    },
    env,
  });
  if (!proof.ok) {
    return finalizeReservationOutcome({
      ok: false,
      reason: proof.reason,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      outcomeClass: M81_RESERVATION_OUTCOME_CLASS.AUTHORIZATION_DENIED,
    });
  }

  const common = {
    mutationAuthority: minted.authority,
    reason: minted.reason,
    actorProofJwt: proof.actorProofJwt,
    env,
  };

  let result;
  switch (String(action || "")) {
    case "acquire":
      result = await acquireCanaryReservation({
        ...common,
        binding: params.binding,
        operationId: params.operationId,
      });
      break;
    case "renew":
      result = await renewCanaryReservation({
        ...common,
        ownerToken: params.ownerToken,
        fencingGeneration: params.fencingGeneration,
        operationId: params.operationId,
      });
      break;
    case "release":
      result = await releaseCanaryReservation({
        ...common,
        ownerToken: params.ownerToken,
        fencingGeneration: params.fencingGeneration,
        operationId: params.operationId,
      });
      break;
    case "invalidate":
      result = await invalidateCanaryReservation({
        ...common,
        ownerToken: params.ownerToken,
        fencingGeneration: params.fencingGeneration,
        operationId: params.operationId,
      });
      break;
    default:
      result = {
        ok: false,
        reason: "unsupported_http_mutation_action",
        canaryExecutionAllowed: false,
      };
  }
  return finalizeReservationOutcome(result);
}

export async function executeHttpReservationReconcile(params = {}) {
  return finalizeReservationOutcome(
    await reconcileCanaryReservationSlot(params)
  );
}

export function listForbiddenMintImportsForHttpRoutes() {
  return [
    "mintTrustedLocalCliMutationAuthority",
    "mintTestHarnessMutationAuthority",
    "mintInternalServiceMutationAuthority",
    "m81CanaryReservationMutationAuthority.cliMint",
    "m81CanaryReservationMutationAuthority.testMint",
    "m81CanaryReservationMutationAuthority.internalMint",
  ];
}

/** Intentionally NOT re-exported: mintHttpAdminMutationAuthority stays channel-local. */
export const HTTP_MUTATION_MINT_MODULE =
  "m81CanaryReservationMutationAuthority.httpMint.js";

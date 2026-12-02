import { M81_ISOLATION_ACTIONS } from "./constants.js";
import {
  resolveIsolationHmacSecret,
  verifyIsolationRequest,
} from "./crypto.js";
import { claimIsolationReplayKey } from "./replayGuard.js";
import { verifyAndNormalizeIsolationAttestation } from "./actorAttestation.js";
import { sealReservationMutationAuthority } from "../m81CanaryReservationMutationAuthority.seal.js";
import { mintReservationDeploymentBinding } from "../m81CanaryReservationDeploymentIdentity.js";

export const M81_ISOLATION_MAX_FRAME_BYTES = 64 * 1024;

/**
 * Handle one isolation RPC frame inside the privileged worker process.
 */
export async function handleIsolationFrame(
  frame,
  { env = process.env, executors, maxFrameBytes = M81_ISOLATION_MAX_FRAME_BYTES } = {}
) {
  const secret = resolveIsolationHmacSecret(env);
  if (!secret) {
    return { ok: false, reason: "isolation_hmac_secret_missing_or_short" };
  }
  if (!frame || typeof frame !== "object") {
    return { ok: false, reason: "malformed_frame" };
  }

  // Bound serialized size if caller passed raw string length via meta
  if (
    typeof frame.__rawByteLength === "number" &&
    frame.__rawByteLength > maxFrameBytes
  ) {
    return { ok: false, reason: "frame_too_large" };
  }

  const { body, signature } = frame;
  const verified = verifyIsolationRequest(body, signature, secret);
  if (!verified.ok) return { ok: false, reason: verified.reason };

  const action = String(body?.action || "");
  if (!M81_ISOLATION_ACTIONS.includes(action)) {
    return { ok: false, reason: "unknown_isolation_action" };
  }
  // Health is idempotent. Empty/missing nonce must not claim `health::` (collision).
  // If a nonce is provided, replay protection still applies.
  if (action === "health" && !body?.nonce) {
    return {
      ok: true,
      worker: true,
      canaryExecutionAllowed: false,
      canCloseM81: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  if (!body?.nonce) {
    return { ok: false, reason: "nonce_required" };
  }

  const replayKey = `${action}:${body.nonce}:${body.operationId || ""}`;
  const replay = claimIsolationReplayKey(replayKey);
  if (!replay.ok) return { ok: false, reason: replay.reason };

  if (action === "health") {
    return {
      ok: true,
      worker: true,
      canaryExecutionAllowed: false,
      canCloseM81: false,
      m81Status: "CRITICAL_OPEN",
    };
  }

  const exec = executors?.[action];
  if (typeof exec !== "function") {
    return { ok: false, reason: "executor_missing", action };
  }

  const payload =
    body.payload && typeof body.payload === "object" ? body.payload : {};

  const attCheck = verifyAndNormalizeIsolationAttestation({
    attestation: payload.isolationAttestation,
    actorProofJwt: payload.actorProofJwt || null,
    env,
  });
  if (!attCheck.ok) {
    return { ok: false, reason: attCheck.reason };
  }

  // Mint deployment binding on the worker (authoritative). Never trust a
  // client-supplied binding over IPC — authorizeReservationMutation requires it.
  const deploy = mintReservationDeploymentBinding();
  if (!deploy.ok || !deploy.binding) {
    return {
      ok: false,
      reason: deploy.reason || "deployment_binding_mint_failed",
      canaryExecutionAllowed: false,
      canCloseM81: false,
    };
  }

  let mutationAuthority;
  try {
    mutationAuthority = sealReservationMutationAuthority({
      ...attCheck.material,
      // Scope authority to the IPC action being executed (not a full action dump).
      allowedActions: [action],
      deploymentBinding: deploy.binding,
      mintedAt: Date.now(),
      nonce: body.nonce,
    });
  } catch (err) {
    return {
      ok: false,
      reason: "attestation_seal_failed",
      detail: String(err?.message || err).slice(0, 200),
    };
  }

  try {
    const {
      isolationAttestation: _att,
      actorProofJwt: _proof,
      ...safePayload
    } = payload;
    const result = await exec({
      ...safePayload,
      actorAdminId: attCheck.material.actorAdminId,
      mutationAuthority,
      env,
      operationId: payload.operationId || body.operationId || null,
    });
    return result && typeof result === "object"
      ? result
      : { ok: false, reason: "executor_returned_non_object" };
  } catch (err) {
    return {
      ok: false,
      reason: "executor_threw",
      detail: String(err?.message || err).slice(0, 300),
      canaryExecutionAllowed: false,
    };
  }
}

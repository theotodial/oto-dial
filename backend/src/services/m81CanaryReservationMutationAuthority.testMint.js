/**
 * M8.1-D18.1 / D30: Test-harness mutation authority mint.
 * Not re-exported from m81CanaryReservationService.
 * Refuses production / non-disposable runtimes; binds disposable DB identity.
 */

import {
  sealReservationMutationAuthority,
  isReservedReservationServiceActor,
  M81_RESERVATION_AUTHORITY_SOURCES,
  M81_RESERVATION_MUTATION_ACTIONS,
} from "./m81CanaryReservationMutationAuthority.seal.js";
import {
  validateActorIdShape,
  validateMutationReason,
} from "./m81CanaryReservationMutationAuthority.validators.js";
import {
  isDisposableReservationTestRuntime,
  snapshotDisposableRuntimeBinding,
} from "./m81CanaryReservationMutationAuthority.testRuntime.js";
import { mintReservationDeploymentBinding } from "./m81CanaryReservationDeploymentIdentity.js";

export function mintTestHarnessMutationAuthority({
  env = process.env,
  actorAdminId,
  reason = "test",
  allowedActions = M81_RESERVATION_MUTATION_ACTIONS,
} = {}) {
  if (!isDisposableReservationTestRuntime(env)) {
    return {
      ok: false,
      authority: null,
      reason: "test_harness_mint_refused_outside_disposable_runtime",
      note: "Requires disposable test runtime (not production). Caller-supplied NODE_ENV=test cannot override a production/staging process.",
    };
  }
  const snap = snapshotDisposableRuntimeBinding(env);
  if (!snap.ok) {
    return {
      ok: false,
      authority: null,
      reason: snap.reason || "test_harness_runtime_binding_failed",
    };
  }
  const deploy = mintReservationDeploymentBinding();
  if (!deploy.ok) {
    return {
      ok: false,
      authority: null,
      reason: deploy.reason || "deployment_binding_failed",
    };
  }
  const actor = validateActorIdShape(actorAdminId);
  if (!actor.ok) return { ok: false, authority: null, reason: actor.reason };
  if (isReservedReservationServiceActor(actor.adminId)) {
    return {
      ok: false,
      authority: null,
      reason: "reserved_service_actor_not_mintable",
    };
  }
  const why = validateMutationReason(reason);
  if (!why.ok) return { ok: false, authority: null, reason: why.reason };

  const authority = sealReservationMutationAuthority({
    actorAdminId: actor.adminId,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
    permission: "test_harness",
    allowedActions,
    runtimeBinding: snap.binding,
    deploymentBinding: deploy.binding,
  });
  return {
    ok: true,
    authority,
    actorAdminId: actor.adminId,
    reason: why.reason,
    authorizationSource: M81_RESERVATION_AUTHORITY_SOURCES.TEST_HARNESS,
    allowedActions: [...allowedActions],
    runtimeBinding: {
      dbFingerprint: snap.binding.dbFingerprint,
      dbUnbound: snap.binding.dbUnbound,
      dbHostRedacted: snap.binding.dbHostRedacted,
      dbName: snap.binding.dbName,
    },
    deploymentBinding: {
      fingerprint: deploy.binding.fingerprint,
      unbound: deploy.binding.unbound,
      uriDatabaseName: deploy.binding.uriDatabaseName,
      uriReplicaSet: deploy.binding.uriReplicaSet,
      effectiveDatabaseName: deploy.binding.effectiveDatabaseName,
      liveDbName: deploy.binding.liveDbName,
      liveReplicaSet: deploy.binding.liveReplicaSet,
      topologyClass: deploy.binding.topologyClass,
    },
    canaryExecutionAllowed: false,
    operationallyVerified: false,
    m81Status: "CRITICAL_OPEN",
  };
}

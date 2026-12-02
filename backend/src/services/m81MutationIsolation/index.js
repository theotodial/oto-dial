export {
  M81_ISOLATION_MODE_ENV,
  M81_ISOLATION_WORKER_ENV,
  M81_ISOLATION_SECRET_ENV,
  M81_ISOLATION_ACTIONS,
  M81_PROTECTED_COLLECTION_NAMES,
  resolveIsolationMode,
  isIsolationWorkerProcess,
  isIsolationRequired,
  resolveIsolationListen,
} from "./constants.js";
export {
  resolveIsolationHmacSecret,
  mintIsolationNonce,
  signIsolationRequest,
  verifyIsolationRequest,
  stableStringify,
  canonicalIsolationPayload,
} from "./crypto.js";
export {
  claimIsolationReplayKey,
  __resetIsolationReplayGuardForTests,
  configureIsolationReplayDurableStore,
  getIsolationReplayDurableStatus,
} from "./replayGuard.js";
export {
  assertInProcessM81MutationAllowed,
  describeSameProcessRawMongoResidual,
  assertProductionIsolationDeploymentGuard,
  assertIsolationReadyForAppMutation,
} from "./processGate.js";
export {
  M81_MUTATION_MONGO_URI_ENV,
  fingerprintMongoEndpoint,
  classifyMongoUriSafety,
  resolveWorkerMongoUri,
  assertAppProcessCredentialBoundary,
  describeCredentialOwnershipMatrix,
} from "./credentials.js";
export { verifyAndNormalizeIsolationAttestation } from "./actorAttestation.js";
export { invokeIsolatedMutation } from "./client.js";
export {
  handleIsolationFrame,
  M81_ISOLATION_MAX_FRAME_BYTES,
} from "./serverHandler.js";
export { routePublicM81Mutation } from "./routePublicMutation.js";
export {
  M81_PROTECTED_COLLECTIONS_CANONICAL,
  M81_AUDIT_CHAIN_TIP_COLLECTION,
  describeProtectedResourceInventory,
  resolveM81ProtectedCollectionSet,
} from "./protectedResources.js";
export {
  evaluateEffectivePrivileges,
  fetchAuthenticatedPrivilegeSnapshot,
  verifyM81MongoPrivileges,
  verifyM81MongoPrivilegesFromAuthInfo,
  classifyPrivilegeResourceScope,
} from "./privilegeVerifier.js";
export {
  getM81PrivilegeGateState,
  describeM81PrivilegeBoundaryForHealth,
  assertM81PrivilegeGateReady,
  runM81PrivilegeVerification,
  runM81PrivilegeVerificationSerialized,
  installM81PrivilegeReconnectHooks,
  assertM81PrivilegeBoundaryReadyForApp,
  assertM81PrivilegeBoundaryReadyForWorker,
  __resetM81PrivilegeGateForTests,
  __resetM81PrivilegeHooksForTests,
  __forceM81PrivilegeGateForTests,
} from "./privilegeGate.js";
export {
  M81_MUTATION_OR_ADMIN_ACTIONS,
  M81_WORKER_REQUIRED_ON_PROTECTED,
  M81_APP_ALLOWED_ON_PROTECTED,
} from "./privilegeActions.js";
export {
  M81_APP_ROLE_NAME,
  M81_WORKER_ROLE_NAME,
  buildM81AppReaderRolePrivileges,
  buildM81WorkerRolePrivileges,
  buildM81RoleProvisioningCommands,
  describeM81PermissionMatrices,
} from "./roleDefinitions.js";
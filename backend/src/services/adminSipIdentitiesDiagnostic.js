/**
 * M8.1-C1: Admin SIP / identity diagnostics with explicit config vs provider-truth boundary.
 * Read-only. No Telnyx API calls. Never returns API keys, SIP passwords, or tokens.
 */

import User from "../models/User.js";
import PhoneNumber from "../models/PhoneNumber.js";
import UserTelephonyCredential from "../models/UserTelephonyCredential.js";

function redactConn(id) {
  const s = String(id || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}

/**
 * @param {NodeJS.ProcessEnv} [env]
 * @param {{
 *   findActiveNumbers?: Function,
 *   findUsers?: Function,
 *   findCredentials?: Function,
 * }} [deps]
 */
export async function buildAdminSipIdentitiesDiagnostic(
  env = process.env,
  deps = {}
) {
  const findActiveNumbers =
    deps.findActiveNumbers ||
    (() =>
      PhoneNumber.find({ status: "active" })
        .select("userId phoneNumber telnyxPhoneNumberId")
        .lean());
  const findUsers =
    deps.findUsers ||
    ((ids) => User.find({ _id: { $in: ids } }).select("_id email").lean());
  const findCredentials =
    deps.findCredentials ||
    ((ids) =>
      UserTelephonyCredential.find({ userId: { $in: ids } })
        .select("userId status sipUsername connectionId")
        .lean());

  const activeNumbers = await findActiveNumbers();
  const list = Array.isArray(activeNumbers) ? activeNumbers : [];
  const userIds = [...new Set(list.map((n) => n.userId).filter(Boolean))];

  const [users, creds] = await Promise.all([
    userIds.length ? findUsers(userIds) : [],
    userIds.length ? findCredentials(userIds) : [],
  ]);

  const usersById = new Map();
  for (const u of users || []) usersById.set(String(u._id), u.email);

  const credByUser = new Map();
  for (const c of creds || []) {
    if (c?.userId != null) credByUser.set(String(c.userId), c);
  }

  const credentialConnectionId =
    String(env.TELNYX_CONNECTION_ID || "").trim() || null;
  const inboundCallControlConnectionId =
    String(env.TELNYX_INBOUND_CONNECTION_ID || "").trim() || null;
  const legacySharedSipUsername =
    String(env.TELNYX_SIP_USERNAME || "").trim() || null;

  const ownershipRows = list.map((n) => {
    const uid = n.userId != null ? String(n.userId) : null;
    const cred = uid ? credByUser.get(uid) : null;
    return {
      userId: uid,
      userEmail: uid ? usersById.get(uid) || null : null,
      phoneNumber: n.phoneNumber || null,
      telnyxPhoneNumberId: n.telnyxPhoneNumberId || null,
      /**
       * @deprecated Never treated as provider-side DID connection.
       * Kept null so consumers cannot mistake env config for per-DID truth.
       */
      connectionId: null,
      /**
       * @deprecated Do not use shared env SIP user as per-account identity.
       * Prefer telephonySipUsername from the user's ready credential.
       */
      sipUsername: null,
      telephonyCredentialStatus: cred?.status || "missing",
      telephonySipUsername:
        cred?.status === "ready" && cred?.sipUsername
          ? String(cred.sipUsername)
          : null,
      telephonyCredentialConnectionId:
        cred?.connectionId != null ? String(cred.connectionId) : null,
      providerDidConnectionAssignment: "unverified",
      providerDidConnectionId: null,
      providerDidAssignmentReason:
        "No authoritative Telnyx DID connection_id evidence in-app; Mission Control inventory required",
    };
  });

  return {
    success: true,
    summary: {
      uniqueSipIdentityPerAccount: true,
      authMode: "per_user_telephony_jwt",
      inboundDeliveryMode: "call_control_transfer_to_owner_sip",
      inboundMediaIsolatedInCode: true,
      inboundMediaIsolationProvenInProduction: false,
      providerDidAssignment: "unverified",
      canCloseM81: false,
      m81Status: "CRITICAL_OPEN",
      reason:
        "M8.1-B delivers inbound via Call Control answer+transfer to the owner's telephony SIP URI only (no shared SIP fallback in code). Per-DID Telnyx connection assignment is unverified without provider inventory. M8.1 stays OPEN until DIDs are rebound off the shared Credential Connection and sandbox A/B media isolation is proven.",
    },
    /**
     * Local application configuration only — not provider DID proof.
     * `connectionId` retained for older UI that reads globalCredentials.connectionId.
     */
    globalCredentials: {
      connectionId: credentialConnectionId,
      connectionIdMeaning: "application_TELNYX_CONNECTION_ID_config",
      sipUsername: legacySharedSipUsername,
      sipUsernameMeaning: "application_TELNYX_SIP_USERNAME_config_legacy",
    },
    applicationConfiguration: {
      credentialConnectionId,
      credentialConnectionIdRedacted: redactConn(credentialConnectionId),
      inboundCallControlConnectionId,
      inboundCallControlConnectionIdRedacted: redactConn(
        inboundCallControlConnectionId
      ),
      legacySharedSipUsernameConfigured: Boolean(legacySharedSipUsername),
      connectionsAreDistinct:
        Boolean(credentialConnectionId) &&
        Boolean(inboundCallControlConnectionId) &&
        credentialConnectionId !== inboundCallControlConnectionId,
    },
    providerVerification: {
      didConnectionAssignment: "unverified",
      evidence: "none_in_application",
      note: "Configuring TELNYX_INBOUND_CONNECTION_ID does not verify any DID is bound to that app on Telnyx.",
    },
    rows: ownershipRows,
  };
}

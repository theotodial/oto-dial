#!/usr/bin/env node
/**
 * M8.1-C3→D1 prep: Mongo-only canary owner credential preflight.
 *
 * Does NOT call Telnyx. Does NOT provision credentials or mint tokens.
 * Does NOT authorize canary execution — application evidence only.
 * A PASS here is not a permanent authorization; re-run provider inventory gate.
 *
 * Usage:
 *   node scripts/m81CanaryOwnerPreflight.mjs --phone-number-id <PhoneNumber._id>
 *
 * Optional: M81_FORCE_MONGODB_URI for one-shot DB override (see loadEnv / inventory CLI).
 */

import "../loadEnv.js";
import mongoose from "mongoose";
import PhoneNumber from "../src/models/PhoneNumber.js";
import UserTelephonyCredential from "../src/models/UserTelephonyCredential.js";
import User from "../src/models/User.js";
import { buildOwnerTelephonySipUri } from "../src/services/inboundDeliveryDestination.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

function redactId(raw) {
  const s = String(raw || "").trim();
  if (!s) return null;
  if (s.length <= 8) return `${s.slice(0, 2)}…`;
  return `${s.slice(0, 4)}…${s.slice(-4)}`;
}
function redactPhone(raw) {
  const s = String(raw || "");
  if (s.length < 6) return "***";
  return `${s.slice(0, 3)}…${s.slice(-2)}`;
}

function parseArgs(argv) {
  const out = { phoneNumberId: null, help: false };
  for (let i = 0; i < argv.length; i += 1) {
    if (argv[i] === "--phone-number-id") {
      out.phoneNumberId = argv[i + 1] || null;
      i += 1;
    } else if (argv[i] === "--help" || argv[i] === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.phoneNumberId) {
  console.log(`Usage: node scripts/m81CanaryOwnerPreflight.mjs --phone-number-id <id>
Mongo-only. No Telnyx. No credential create.`);
  process.exit(args.help ? 0 : 2);
}

const forced = String(process.env.M81_FORCE_MONGODB_URI || "").trim();
if (forced) {
  process.env.MONGODB_URI = forced;
  process.env.M81_MONGO_URI_SOURCE = "M81_FORCE_MONGODB_URI";
} else {
  process.env.M81_MONGO_URI_SOURCE = "loadEnv:backend/.env";
}

const identity = describeMongoUriIdentity(
  process.env.MONGODB_URI,
  process.env.M81_MONGO_URI_SOURCE
);

try {
  await mongoose.connect(process.env.MONGODB_URI, {
    serverSelectionTimeoutMS: 20000,
  });
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_unavailable",
      detail: String(err?.message || err).slice(0, 200),
      database: identity,
    })
  );
  process.exit(2);
}

try {
  const pn = await PhoneNumber.findById(args.phoneNumberId)
    .select("_id userId phoneNumber status isActive telnyxPhoneNumberId")
    .lean();
  if (!pn) {
    console.log(
      JSON.stringify({
        ok: false,
        error: "phone_number_not_found",
        database: identity,
      })
    );
    process.exitCode = 2;
  } else {
    const cred = pn.userId
      ? await UserTelephonyCredential.findOne({ userId: pn.userId })
          .select("status sipUsername connectionId telnyxCredentialId provisionLockUntil lastError")
          .lean()
      : null;
    const owner = pn.userId
      ? await User.findById(pn.userId).select("status features.voiceEnabled").lean()
      : null;
    const sipOk = Boolean(buildOwnerTelephonySipUri(cred?.sipUsername));
    const expectedCredConn = String(process.env.TELNYX_CONNECTION_ID || "").trim();
    const sharedSip = String(process.env.TELNYX_SIP_USERNAME || "").trim();
    const blockers = [];
    if (pn.status !== "active" || pn.isActive === false) blockers.push("phone_not_active");
    if (!pn.userId) blockers.push("owner_missing");
    if (!owner) blockers.push("owner_evidence_missing");
    else if (String(owner.status || "") !== "active") blockers.push("owner_not_active");
    else if (owner.features?.voiceEnabled === false) blockers.push("owner_voice_disabled");
    if (!cred) blockers.push("credential_document_missing");
    else if (cred.status !== "ready") blockers.push(`credential_status_${cred.status}`);
    if (!sipOk) blockers.push("sip_username_invalid_or_missing");
    if (
      sharedSip &&
      cred?.sipUsername &&
      String(cred.sipUsername).trim() === sharedSip
    ) {
      blockers.push("shared_sip_username_forbidden");
    }
    if (
      !cred?.connectionId ||
      !expectedCredConn ||
      String(cred.connectionId) !== expectedCredConn
    ) {
      blockers.push("credential_connection_id_mismatch");
    }

    const ok = blockers.length === 0;
    console.log(
      JSON.stringify(
        {
          ok,
          m81Status: "CRITICAL_OPEN",
          canCloseM81: false,
          canaryExecutionAllowed: false,
          notPermanentAuthorization: true,
          telnyxApiCalled: false,
          provisioned: false,
          evidenceKind: "application_mongo_only",
          database: identity,
          phone: {
            applicationPhoneNumberId: String(pn._id),
            e164Redacted: redactPhone(pn.phoneNumber),
            status: pn.status,
            applicationResourceIdRedacted: redactId(pn.telnyxPhoneNumberId),
            ownerRedacted: redactId(pn.userId),
          },
          owner: owner
            ? {
                status: owner.status,
                voiceEnabled:
                  owner.features?.voiceEnabled === undefined ||
                  owner.features?.voiceEnabled === null
                    ? true
                    : Boolean(owner.features.voiceEnabled),
              }
            : null,
          credential: cred
            ? {
                status: cred.status,
                sipUsernamePresent: Boolean(cred.sipUsername),
                sipUsernameValidGencred: sipOk,
                connectionIdRedacted: redactId(cred.connectionId),
                telnyxCredentialIdRedacted: redactId(cred.telnyxCredentialId),
                lastError: cred.lastError
                  ? String(cred.lastError).slice(0, 120)
                  : null,
              }
            : null,
          blockers,
          nextOpsStep: !ok
            ? blockers.includes("credential_document_missing") ||
              blockers.some((b) => String(b).startsWith("credential_status_"))
              ? "Owner authenticates and calls GET /api/webrtc/token once (existing ensureUserTelephonyCredential). Do not bulk-provision. Do not rebind DIDs."
              : "Resolve listed application blockers, then run provider inventory report with fresh snapshot."
            : "Application-only PASS — not canary authorization. Re-run m81ProviderInventoryReport with fresh scoped snapshot + --phone-number-id before any controlled canary.",
        },
        null,
        2
      )
    );
    process.exitCode = ok ? 0 : 1;
  }
} finally {
  await mongoose.disconnect().catch(() => {});
}

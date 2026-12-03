/**
 * D28.1 isolated service-instance worker (child process).
 * Speaks IPC JSON; never prints secrets.
 */
import mongoose from "mongoose";
import {
  acquireCanaryReservation,
  reconcileCanaryReservationSlot,
  buildReservationBinding,
} from "../../src/services/m81CanaryReservationService.js";

const payload = JSON.parse(
  String(process.env.M81_D281_WORKER_PAYLOAD || "{}")
);
const URI = String(
  process.env.M81_FORCE_MONGODB_URI || process.env.MONGODB_URI || ""
).trim();

const ENV = {
  NODE_ENV: "test",
  M81_AUDIT_INTEGRITY_ALLOW_TEST_KEYS: "1",
  M81_RESERVATION_AUDIT_INTEGRITY_KEY:
    process.env.M81_RESERVATION_AUDIT_INTEGRITY_KEY,
  M81_RESERVATION_TEST_SUPPORT: "1",
  M81_RESERVATION_DISPOSABLE_TEST: "1",
  M81_CANARY_RESERVATION_LEASE_MS: String(120 * 1000),
  M81_CANARY_RESERVATION_MAX_LIFETIME_MS: String(30 * 60 * 1000),
  M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct-d281",
  M81_PROVIDER_INVENTORY_MAX_AGE_MS: String(2 * 60 * 60 * 1000),
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_INBOUND_CONNECTION_ID: "cc-1",
  TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
};

function publicize(result) {
  if (!result || typeof result !== "object") return result;
  const out = { ...result };
  delete out.ownerToken;
  delete out.ownerTokenCurrent;
  delete out.ownerTokenHash;
  if (out.reservation && typeof out.reservation === "object") {
    out.reservation = { ...out.reservation };
    delete out.reservation.ownerToken;
  }
  return out;
}

function defaultBinding() {
  return buildReservationBinding({
    evidenceFingerprint: "fp-d281",
    providerInventoryFetchedAt: new Date().toISOString(),
    providerAccountScope: "acct-d281",
    e164: "+15551110281",
    providerPhoneNumberId: "pn-d281",
    providerClassification: "call_control",
    applicationPhoneNumberId: "app-d281",
    ownerUserId: "owner-d281",
    ownerStatus: "active",
    ownerVoiceEnabled: true,
    credentialId: "cred-d281",
    credentialStatus: "ready",
    credentialConnectionId: "cred-conn-1",
    inboundConnectionId: "cc-1",
    credentialConnectionEnvId: "cred-conn-1",
    deliveryEnabled: true,
    sharedInboundBindAllowed: false,
  });
}

try {
  if (!URI) throw new Error("worker_uri_missing");
  await mongoose.connect(URI, { serverSelectionTimeoutMS: 20000 });
  let result;
  if (payload.action === "reconcile") {
    result = await reconcileCanaryReservationSlot({
      operationId: payload.operationId,
      env: ENV,
    });
  } else {
    result = await acquireCanaryReservation({
      // Must match original actor for request-fingerprint replay.
      actorAdminId: payload.actorAdminId || "a",
      reason: payload.reason || "instance-replay",
      binding: payload.binding || defaultBinding(),
      env: ENV,
      operationId: payload.operationId,
    });
  }
  const pub = publicize(result);
  if (typeof process.send === "function") {
    process.send(pub);
  }
  process.stdout.write(JSON.stringify(pub));
  await mongoose.disconnect().catch(() => {});
  process.exit(0);
} catch (err) {
  const fail = {
    ok: false,
    reason: "instance_worker_error",
    detail: String(err?.message || err).slice(0, 200),
  };
  if (typeof process.send === "function") process.send(fail);
  try {
    process.stdout.write(JSON.stringify(fail));
  } catch {
    /* ignore */
  }
  await mongoose.disconnect().catch(() => {});
  process.exit(1);
}

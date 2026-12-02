/**
 * M8.1-D12: Application inventory evidence — fixture-first adversarial tests.
 * No Mongo connect, Telnyx, Redis, reservation mutations, or credential provisioning.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import mongoose from "mongoose";
import {
  M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
  assessApplicationInventorySourceSafety,
  buildApplicationInventoryEvidenceSnapshot,
  reconcileApplicationInventoryEvidence,
  detectApplicationInventoryCriticalChanges,
  assertApplicationInventorySnapshotSafe,
  hashAppInventoryPayload,
} from "../src/services/m81ApplicationInventoryEvidence.js";
import { buildM81EvidenceManifest } from "../src/services/m81EvidenceManifest.js";
import { isCanaryExecutionEnabled } from "../src/services/m81CanaryReservationService.js";

const NOW = "2026-11-29T18:00:00.000Z";
const ENV = {
  TELNYX_CONNECTION_ID: "cred-conn-1",
  TELNYX_SIP_USERNAME: "gencredSharedLegacy",
};

const userA = "507f1f77bcf86cd7994390aa";
const userB = "507f1f77bcf86cd7994390bb";

function validFixture(overrides = {}) {
  return {
    complete: true,
    capturedAt: "2026-11-29T17:30:00.000Z",
    scopeIdentifier: "fixture-d12",
    phoneNumbers: [
      {
        _id: "pn-app-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "telnyx-pn-1",
        status: "active",
        isActive: true,
      },
    ],
    users: [
      {
        _id: userA,
        status: "active",
        features: { voiceEnabled: true },
      },
    ],
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
        telnyxCredentialId: "cred-A",
      },
    ],
    ...overrides,
  };
}

test("M8.1-D12 fixture mode purity: no Mongo connection required", () => {
  assert.notEqual(mongoose.connection.readyState, 1);
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture(),
  });
  assert.equal(snap.collectionMode, "fixture");
  assert.equal(snap.canaryExecutionAllowed, false);
  assert.notEqual(mongoose.connection.readyState, 1);
  assertApplicationInventorySnapshotSafe(snap);
  const dump = JSON.stringify(snap);
  assert.ok(!/mongodb(\+srv)?:\/\//i.test(dump));
  assert.ok(!dump.includes("sipPassword"));
  assert.ok(!dump.includes("ownerToken"));
  assert.ok(!dump.includes(String(ENV.TELNYX_SIP_USERNAME)) || dump.includes("…"));
});

test("M8.1-D12 source safety rejects live mongo / missing mode / prod names", () => {
  assert.equal(
    assessApplicationInventorySourceSafety({ evidenceMode: "", collectionMode: "fixture" })
      .ok,
    false
  );
  assert.equal(
    assessApplicationInventorySourceSafety({
      evidenceMode: "read",
      collectionMode: "fixture",
      mongoUri: "mongodb://127.0.0.1:27017/x",
    }).ok,
    false
  );
  const live = assessApplicationInventorySourceSafety({
    evidenceMode: "read",
    collectionMode: "disposable_mongo_readonly",
    allowDisposableMongo: true,
  });
  assert.equal(live.ok, false);
  assert.ok(live.blockers.some((b) => /fixture|unimplemented|mongo/i.test(b)));
  assert.equal(
    assessApplicationInventorySourceSafety({
      evidenceMode: "read",
      collectionMode: "fixture",
      databaseName: "production",
    }).ok,
    false
  );
});

test("M8.1-D12 valid ownership + credential snapshot verifies", () => {
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture(),
  });
  assert.equal(snap.schemaVersion, M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION);
  assert.equal(snap.sourceStatus, "verified");
  assert.equal(snap.manifestInject.applicationOwnership.ok, true);
  assert.equal(snap.manifestInject.credentialReadiness.ok, true);
  assert.ok(snap.evidenceFingerprint);
  assert.equal(snap.records.phoneNumbers[0].e164Masked.includes("…"), true);
});

test("M8.1-D12 phone ownership adversarial cases", () => {
  const missingOwner = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-1",
        status: "active",
      },
    ],
    users: [],
    credentials: [],
    env: ENV,
  });
  assert.ok(missingOwner.blockers.includes("phone_number_without_owner"));

  const ownerMissing = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-1",
        status: "active",
        isActive: true,
      },
    ],
    users: [],
    credentials: [],
    env: ENV,
  });
  assert.ok(ownerMissing.blockers.includes("phone_number_owner_not_found"));

  const disabled = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-1",
        status: "active",
        isActive: true,
      },
    ],
    users: [{ _id: userA, status: "suspended", features: { voiceEnabled: true } }],
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(disabled.blockers.includes("phone_number_owner_disabled"));

  const conflict = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-1",
        status: "active",
        isActive: true,
      },
      {
        _id: "pn-2",
        userId: userB,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-2",
        status: "active",
        isActive: true,
      },
    ],
    users: [
      { _id: userA, status: "active", features: { voiceEnabled: true } },
      { _id: userB, status: "active", features: { voiceEnabled: true } },
    ],
    credentials: [],
    env: ENV,
  });
  assert.ok(conflict.blockers.includes("duplicate_conflicting_ownership"));

  const noRid = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        status: "active",
        isActive: true,
      },
    ],
    users: [{ _id: userA, status: "active", features: { voiceEnabled: true } }],
    credentials: [],
    env: ENV,
  });
  assert.ok(noRid.blockers.includes("resource_id_missing"));

  const badRid = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "!!",
        status: "active",
        isActive: true,
      },
    ],
    users: [{ _id: userA, status: "active", features: { voiceEnabled: true } }],
    credentials: [],
    env: ENV,
  });
  assert.ok(badRid.blockers.includes("resource_id_malformed"));

  const mismatch = reconcileApplicationInventoryEvidence({
    phoneNumbers: [
      {
        _id: "pn-1",
        userId: userA,
        phoneNumber: "+15551110001",
        telnyxPhoneNumberId: "rid-app",
        status: "active",
        isActive: true,
      },
    ],
    users: [{ _id: userA, status: "active", features: { voiceEnabled: true } }],
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
    ],
    providerRows: [{ id: "rid-provider", phone_number: "+15551110001" }],
    env: ENV,
  });
  assert.ok(mismatch.blockers.includes("resource_id_mismatch"));
});

test("M8.1-D12 credential adversarial cases", () => {
  const baseUsers = [{ _id: userA, status: "active", features: { voiceEnabled: true } }];
  const basePn = [
    {
      _id: "pn-1",
      userId: userA,
      phoneNumber: "+15551110001",
      telnyxPhoneNumberId: "rid-1",
      status: "active",
      isActive: true,
    },
  ];

  const missing = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [],
    env: ENV,
  });
  assert.ok(missing.blockers.includes("credential_missing_for_eligible_number"));

  const orphan = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userB,
        status: "ready",
        sipUsername: "gencredUserB",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(orphan.blockers.includes("credential_orphaned"));

  const dup = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA2",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(dup.blockers.includes("duplicate_credentials_for_user"));

  const wrongConn = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredUserA",
        connectionId: "wrong-conn",
      },
    ],
    env: ENV,
  });
  assert.ok(wrongConn.blockers.includes("credential_connection_mismatch"));

  const notReady = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userA,
        status: "pending",
        sipUsername: "gencredUserA",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(notReady.blockers.includes("credential_not_ready"));

  const shared = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredSharedLegacy",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(shared.blockers.includes("shared_sip_identity"));
  assert.equal(shared.sharedSipDetected, true);

  const malformed = reconcileApplicationInventoryEvidence({
    phoneNumbers: basePn,
    users: baseUsers,
    credentials: [
      {
        userId: userA,
        status: "ready",
        sipUsername: "UBumair",
        connectionId: "cred-conn-1",
      },
    ],
    env: ENV,
  });
  assert.ok(malformed.blockers.includes("malformed_sip_username"));
});

test("M8.1-D12 integrity: incomplete / future / fingerprint change", () => {
  const incomplete = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture({ complete: false }),
  });
  assert.ok(
    incomplete.sourceStatus === "incomplete" ||
      incomplete.manifestInject.applicationOwnership.complete === false
  );
  assert.equal(incomplete.manifestInject.applicationOwnership.ok, false);

  const future = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture({ capturedAt: "2026-11-29T20:00:00.000Z" }),
  });
  assert.ok(
    future.sourceStatus === "invalid" ||
      future.integrityChecks.timestampIssues.includes("future_timestamp")
  );

  const a = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture(),
  });
  const b = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture({
      phoneNumbers: [
        {
          _id: "pn-app-1",
          userId: userA,
          phoneNumber: "+15551110001",
          telnyxPhoneNumberId: "telnyx-pn-CHANGED",
          status: "active",
          isActive: true,
        },
      ],
    }),
  });
  const delta = detectApplicationInventoryCriticalChanges(a, b);
  assert.equal(delta.match, false);
  assert.equal(delta.d1CanaryFingerprintForked, false);

  const fp1 = hashAppInventoryPayload({ z: 1, a: 2 });
  const fp2 = hashAppInventoryPayload({ a: 2, z: 1 });
  assert.equal(fp1, fp2);
});

test("M8.1-D12 D10 manifest integration: conflicts propagate; media unproven", () => {
  const good = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture(),
  });
  const manifest = buildM81EvidenceManifest({
    now: NOW,
    env: {
      ...ENV,
      M81_EVIDENCE_MODE: "read",
      M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE: "acct",
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
      TELNYX_INBOUND_CONNECTION_ID: "cc-1",
    },
    evidenceMode: "read",
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d12",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [] },
    deliveryPath: { blocking: [] },
    providerFetch: {
      ok: true,
      rows: [{ id: "telnyx-pn-1", phone_number: "+15551110001", connection_id: "cc-1" }],
      fetchedAt: "2026-11-29T17:30:00.000Z",
      complete: true,
      accountScope: "acct",
      evidenceSource: "fixture",
    },
    applicationInventorySnapshot: good,
    tenantAB: { codeIsolationChecks: true },
  });
  assert.equal(manifest.canaryExecutionAllowed, false);
  assert.equal(manifest.canCloseM81, false);
  assert.equal(manifest.overallReady, false);
  assert.equal(manifest.entries.media_isolation_tenant_ab.verificationResult, "missing");
  assert.equal(isCanaryExecutionEnabled({}), false);
  // D13: unsigned fixture inventory is structurally consistent but authenticity-unverified.
  assert.equal(manifest.entries.application_ownership.verificationResult, "unverified");
  assert.equal(manifest.entries.per_user_credential.verificationResult, "unverified");
  assert.equal(
    manifest.entries.application_ownership.provenance?.authenticityStatus,
    "missing_provenance"
  );
  assert.equal(manifest.provenance?.operationallyVerified, false);

  const bad = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture({
      credentials: [
        {
          userId: userA,
          status: "ready",
          sipUsername: "gencredSharedLegacy",
          connectionId: "cred-conn-1",
        },
      ],
    }),
  });
  const m2 = buildM81EvidenceManifest({
    now: NOW,
    env: {
      ...ENV,
      M81_EVIDENCE_MODE: "read",
      TELNYX_INBOUND_CONNECTION_ID: "cc-1",
      TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    },
    evidenceMode: "read",
    mongoUri: "mongodb://127.0.0.1:27035/otodial-m81d12",
    localConfig: { ok: true, localConfigReadyForCanaryPrep: true, blocking: [] },
    deliveryPath: { blocking: [] },
    providerFetch: null,
    applicationInventorySnapshot: bad,
  });
  assert.equal(m2.entries.per_user_credential.verificationResult, "contradictory");
  assert.equal(m2.canaryExecutionAllowed, false);
});

test("M8.1-D12 marker secrets never leak in snapshot", () => {
  const MARKER = `d12secret_${"e".repeat(48)}_MARK`;
  const snap = buildApplicationInventoryEvidenceSnapshot({
    evidenceMode: "read",
    collectionMode: "fixture",
    now: NOW,
    env: ENV,
    ...validFixture({
      credentials: [
        {
          userId: userA,
          status: "ready",
          sipUsername: "gencredUserA",
          connectionId: "cred-conn-1",
          sipPassword: MARKER,
          apiKey: MARKER,
        },
      ],
    }),
  });
  const dump = JSON.stringify(snap);
  assert.ok(!dump.includes(MARKER));
  assert.ok(!dump.includes("sipPassword"));
});

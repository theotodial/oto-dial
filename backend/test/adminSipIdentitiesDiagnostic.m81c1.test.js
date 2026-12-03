/**
 * M8.1-C1: admin SIP diagnostics must not present env connection as per-DID provider truth.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import { buildAdminSipIdentitiesDiagnostic } from "../src/services/adminSipIdentitiesDiagnostic.js";
import { buildM81ReadinessReport } from "../src/services/m81InboundMediaIsolationReadiness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const ADMIN_SRC = join(__dirname, "../src/routes/admin/adminCalls.js");
const FE_SRC = join(
  __dirname,
  "../../frontend/src/pages/admin/AdminCalls.jsx"
);

test("M8.1-C1 source: admin route uses diagnostic builder; no per-row global connection echo", () => {
  const src = readFileSync(ADMIN_SRC, "utf8");
  assert.match(src, /buildAdminSipIdentitiesDiagnostic/);
  assert.doesNotMatch(
    src,
    /connectionId:\s*globalConnectionId/
  );
  const fe = readFileSync(FE_SRC, "utf8");
  assert.match(fe, /Provider DID assignment/);
  assert.match(fe, /Inbound Call Control \(config\)/);
});

test("M8.1-C1: global config is configuration; per-DID assignment unverified", async () => {
  const userA = new mongoose.Types.ObjectId();
  const secret = "sk-live-must-not-appear";
  const report = await buildAdminSipIdentitiesDiagnostic(
    {
      TELNYX_API_KEY: secret,
      TELNYX_CONNECTION_ID: "cred-conn-abcdef12",
      TELNYX_INBOUND_CONNECTION_ID: "cc-app-xyz98765",
      TELNYX_SIP_USERNAME: "legacyShared",
    },
    {
      findActiveNumbers: async () => [
        {
          userId: userA,
          phoneNumber: "+15551110001",
          telnyxPhoneNumberId: "pn-1",
        },
      ],
      findUsers: async () => [{ _id: userA, email: "a@example.com" }],
      findCredentials: async () => [
        {
          userId: userA,
          status: "ready",
          sipUsername: "gencredUserA",
          connectionId: "cred-conn-abcdef12",
        },
      ],
    }
  );

  assert.equal(report.success, true);
  assert.equal(report.summary.canCloseM81, false);
  assert.equal(report.summary.providerDidAssignment, "unverified");
  assert.equal(report.providerVerification.didConnectionAssignment, "unverified");
  assert.equal(
    report.applicationConfiguration.credentialConnectionId,
    "cred-conn-abcdef12"
  );
  assert.equal(
    report.applicationConfiguration.inboundCallControlConnectionId,
    "cc-app-xyz98765"
  );
  assert.equal(report.applicationConfiguration.connectionsAreDistinct, true);

  // Compat: globalCredentials.connectionId remains app config, not per-DID proof.
  assert.equal(report.globalCredentials.connectionId, "cred-conn-abcdef12");
  assert.equal(
    report.globalCredentials.connectionIdMeaning,
    "application_TELNYX_CONNECTION_ID_config"
  );

  assert.equal(report.rows.length, 1);
  assert.equal(report.rows[0].connectionId, null);
  assert.equal(report.rows[0].sipUsername, null);
  assert.equal(report.rows[0].providerDidConnectionAssignment, "unverified");
  assert.equal(report.rows[0].providerDidConnectionId, null);
  assert.equal(report.rows[0].telephonySipUsername, "gencredUserA");

  const blob = JSON.stringify(report);
  assert.equal(blob.includes(secret), false);
});

test("M8.1-C1: inbound config alone cannot verify DID assignment", async () => {
  const report = await buildAdminSipIdentitiesDiagnostic(
    {
      TELNYX_CONNECTION_ID: "cred",
      TELNYX_INBOUND_CONNECTION_ID: "cc",
    },
    {
      findActiveNumbers: async () => [],
      findUsers: async () => [],
      findCredentials: async () => [],
    }
  );
  assert.equal(report.providerVerification.didConnectionAssignment, "unverified");
  assert.match(
    report.providerVerification.note,
    /does not verify/i
  );
});

test("M8.1-C1: missing connection config reported; readiness stays unclosed", async () => {
  const report = await buildAdminSipIdentitiesDiagnostic(
    {},
    {
      findActiveNumbers: async () => [],
      findUsers: async () => [],
      findCredentials: async () => [],
    }
  );
  assert.equal(report.applicationConfiguration.credentialConnectionId, null);
  assert.equal(report.applicationConfiguration.inboundCallControlConnectionId, null);
  assert.equal(report.applicationConfiguration.connectionsAreDistinct, false);

  const readiness = await buildM81ReadinessReport(
    {
      TELNYX_CONNECTION_ID: "cred",
      TELNYX_INBOUND_CONNECTION_ID: "cc",
    },
    {
      findActiveNumbers: async () => [],
      findCredentials: async () => [],
    }
  );
  assert.equal(readiness.canCloseM81, false);
  assert.ok(
    readiness.layers.localConfiguration.criteria.some(
      (c) =>
        c.id === "provider_did_connection_assignment" && c.status === "unverified"
    )
  );
});

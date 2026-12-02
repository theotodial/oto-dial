/**
 * M8.1-C: read-only readiness utility — no Telnyx mutations, no false closure.
 */
import assert from "node:assert/strict";
import crypto from "node:crypto";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import mongoose from "mongoose";

import {
  assessM81ConfigReadiness,
  assessM81DataReadiness,
  assessM81DeliveryPathContract,
  buildM81ReadinessReport,
  evaluateM81Closure,
} from "../src/services/m81InboundMediaIsolationReadiness.js";

const __dirname = dirname(fileURLToPath(import.meta.url));
const SRC = join(__dirname, "../src/services/m81InboundMediaIsolationReadiness.js");

const { publicKey } = crypto.generateKeyPairSync("ed25519");
const VALID_PUBLIC_KEY_B64 = publicKey
  .export({ type: "spki", format: "der" })
  .subarray(-32)
  .toString("base64");

test("M8.1-C source: readiness is read-only (no Telnyx HTTP / no writes)", () => {
  const src = readFileSync(SRC, "utf8");
  assert.doesNotMatch(src, /api\.telnyx\.com/);
  assert.doesNotMatch(src, /axios\.(post|put|patch|delete)/i);
  assert.doesNotMatch(src, /\.create\(/);
  assert.doesNotMatch(src, /\.updateOne\(/);
  assert.doesNotMatch(src, /\.deleteOne\(/);
  assert.doesNotMatch(src, /\.findOneAndUpdate\(/);
  assert.doesNotMatch(src, /createIndex/);
  assert.match(src, /canCloseM81:\s*false/);
  assert.match(src, /unverified/);
  // Must not invent non-consumer env alias as primary inbound id.
  assert.doesNotMatch(src, /TELNYX_CALL_CONTROL_APP_ID/);
});

test("M8.1-C config: missing inbound connection / public key / non-distinct ids fail", () => {
  const missingInbound = assessM81ConfigReadiness({
    TELNYX_API_KEY: "key",
    TELNYX_CONNECTION_ID: "conn-cred",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  });
  assert.equal(missingInbound.m81Status, "CRITICAL_OPEN");
  assert.equal(missingInbound.localConfigReadyForCanaryPrep, false);
  assert.ok(missingInbound.blocking.includes("inbound_call_control_connection"));

  const sameConn = assessM81ConfigReadiness({
    TELNYX_API_KEY: "key",
    TELNYX_CONNECTION_ID: "same",
    TELNYX_INBOUND_CONNECTION_ID: "same",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
  });
  assert.ok(sameConn.blocking.includes("credential_vs_inbound_connection_distinct"));

  const allowShared = assessM81ConfigReadiness({
    TELNYX_API_KEY: "key",
    TELNYX_CONNECTION_ID: "cred",
    TELNYX_INBOUND_CONNECTION_ID: "cc",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND: "true",
  });
  assert.ok(allowShared.blocking.includes("allow_outbound_connection_for_inbound"));
});

test("M8.1-C config: secrets never appear in report details", () => {
  const secret = "sk-live-super-secret-value-do-not-leak";
  const r = assessM81ConfigReadiness({
    TELNYX_API_KEY: secret,
    TELNYX_CONNECTION_ID: "conn-cred-abcdefgh",
    TELNYX_INBOUND_CONNECTION_ID: "conn-cc-ijklmnop",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_SIP_USERNAME: "legacyUser",
  });
  const blob = JSON.stringify(r);
  assert.equal(blob.includes(secret), false);
  assert.ok(r.criteria.some((c) => c.id === "provider_did_connection_assignment" && c.status === "unverified"));
});

test("M8.1-C config: complete local config still leaves provider unverified; cannot close", async () => {
  const config = assessM81ConfigReadiness({
    TELNYX_API_KEY: "key",
    TELNYX_CONNECTION_ID: "conn-cred",
    TELNYX_INBOUND_CONNECTION_ID: "conn-cc",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_INBOUND_CALL_CONTROL_DELIVERY: "true",
    TELNYX_SIP_USERNAME: "legacySharedUser",
  });
  assert.equal(config.localConfigReadyForCanaryPrep, true);
  assert.ok(
    config.criteria.some(
      (c) => c.id === "provider_did_connection_assignment" && c.status === "unverified"
    )
  );

  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const data = await assessM81DataReadiness({
    expectedConnectionId: "conn-cred",
    findActiveNumbers: async () => [
      { userId: userA, phoneNumber: "+15551110001" },
      { userId: userB, phoneNumber: "+15552220002" },
    ],
    findCredentials: async () => [
      {
        userId: userA,
        status: "ready",
        sipUsername: "gencredA",
        connectionId: "conn-cred",
      },
      {
        userId: userB,
        status: "ready",
        sipUsername: "gencredB",
        connectionId: "conn-cred",
      },
    ],
  });
  assert.equal(data.providerDidAssignment, "unverified");
  assert.equal(data.numbersProviderAssignmentUnverified, 2);
  assert.equal(data.coverage.numbersWithReadyOwnerCredential, 2);

  const report = await buildM81ReadinessReport(
    {
      TELNYX_API_KEY: "key",
      TELNYX_CONNECTION_ID: "conn-cred",
      TELNYX_INBOUND_CONNECTION_ID: "conn-cc",
      TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    },
    {
      findActiveNumbers: async () => [
        { userId: userA, phoneNumber: "+15551110001" },
      ],
      findCredentials: async () => [
        {
          userId: userA,
          status: "ready",
          sipUsername: "gencredA",
          connectionId: "conn-cred",
        },
      ],
    },
    {
      // Even if operator claims everything, utility must not close.
      production_dids_rebound_to_call_control: true,
      tenant_ab_adversarial_media_isolation_proven: true,
    }
  );
  assert.equal(report.canCloseM81, false);
  assert.equal(report.m81Status, "CRITICAL_OPEN");
  assert.equal(report.readOnly, true);
  assert.ok(report.blockersBeforeCanary.includes("provider_did_rebind_unverified"));
  assert.ok(report.blockersBeforeCanary.includes("sandbox_tenant_ab_proof_missing"));
  assert.equal(JSON.stringify(report).includes("sk-live"), false);
});

test("M8.1-C data: missing/pending/revoked credentials and shared gencred detection", async () => {
  const userA = new mongoose.Types.ObjectId();
  const userB = new mongoose.Types.ObjectId();
  const data = await assessM81DataReadiness({
    expectedConnectionId: "conn-cred",
    findActiveNumbers: async () => [
      { userId: userA, phoneNumber: "+15551110001" },
      { userId: userB, phoneNumber: "+15552220002" },
    ],
    findCredentials: async () => [
      {
        userId: userA,
        status: "pending",
        sipUsername: "gencredA",
        connectionId: "conn-cred",
      },
      // userB missing credential entirely
    ],
  });
  assert.equal(data.coverage.numbersOwnerCredentialPending, 1);
  assert.equal(data.coverage.numbersMissingOwnerCredential, 1);
  assert.ok(data.blocking.includes("owners_have_ready_credentials"));

  const dup = await assessM81DataReadiness({
    findActiveNumbers: async () => [],
    findCredentials: async () => [
      { userId: userA, status: "ready", sipUsername: "gencredSame", connectionId: "c" },
      { userId: userB, status: "ready", sipUsername: "gencredSame", connectionId: "c" },
    ],
  });
  assert.equal(dup.duplicateReadySipUsernames, true);
  assert.ok(dup.blocking.includes("ready_sip_usernames_unique"));
});

test("M8.1-C data: database unavailability is unknown not passed", async () => {
  const data = await assessM81DataReadiness({
    findActiveNumbers: async () => {
      throw new Error("connect ECONNREFUSED");
    },
    findCredentials: async () => [],
  });
  assert.equal(data.available, false);
  assert.equal(data.reason, "database_unavailable");
  assert.ok(data.inventoryCommand);
  assert.ok(data.criteria.some((c) => c.status === "unknown"));
});

test("M8.1-C delivery path contract: source wiring pass; live C3 unverified", () => {
  const r = assessM81DeliveryPathContract();
  assert.equal(r.m81Status, "CRITICAL_OPEN");
  assert.ok(r.criteria.some((c) => c.id === "uses_deliver_to_owner" && c.status === "pass"));
  assert.ok(r.criteria.some((c) => c.id === "no_shared_sip_password_fallback" && c.status === "pass"));
  assert.ok(
    r.criteria.some((c) => c.id === "live_webhook_signature_runtime" && c.status === "unverified")
  );
});

test("M8.1-C closure: evaluateM81Closure never returns canCloseM81 true", () => {
  const empty = evaluateM81Closure();
  assert.equal(empty.canCloseM81, false);
  assert.ok(empty.criteria.every((c) => c.status === "unverified" || c.status === "fail"));

  const claimed = evaluateM81Closure({
    production_dids_inventoried: true,
    production_dids_rebound_to_call_control: true,
    shared_credential_connection_inbound_contained: true,
    legacy_shared_sip_exposure_contained: true,
    per_user_credentials_and_routing_verified: true,
    sandbox_inbound_delivery_proven: true,
    tenant_ab_adversarial_media_isolation_proven: true,
    no_operational_shared_inbound_fallback: true,
    logs_and_provider_correlation_verified: true,
  });
  assert.equal(claimed.canCloseM81, false);
  assert.ok(claimed.criteria.every((c) => c.status === "unverified"));
});

test("M8.1-C shared gencred-shaped TELNYX_SIP_USERNAME is a blocker", () => {
  const r = assessM81ConfigReadiness({
    TELNYX_API_KEY: "k",
    TELNYX_CONNECTION_ID: "a",
    TELNYX_INBOUND_CONNECTION_ID: "b",
    TELNYX_PUBLIC_KEY: VALID_PUBLIC_KEY_B64,
    TELNYX_SIP_USERNAME: "gencredSharedLegacy",
  });
  assert.ok(r.blocking.includes("shared_sip_username_config"));
});

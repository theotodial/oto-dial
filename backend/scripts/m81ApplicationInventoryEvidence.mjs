#!/usr/bin/env node
/**
 * M8.1-D12: Read-only application inventory evidence CLI (fixture-first).
 *
 * Never connects to Telnyx, Redis, or production Mongo.
 * Never provisions credentials or mutates records.
 *
 * Usage:
 *   M81_EVIDENCE_MODE=read node scripts/m81ApplicationInventoryEvidence.mjs --evidence \
 *     --application-fixture ./app-inventory.fixture.json
 *
 * Fixture shape:
 *   {
 *     "complete": true,
 *     "capturedAt": ISO,
 *     "scopeIdentifier": "fixture-lab",
 *     "phoneNumbers": [{ "_id", "userId", "phoneNumber", "telnyxPhoneNumberId", "status", "isActive" }],
 *     "users": [{ "_id", "status", "features": { "voiceEnabled": true } }],
 *     "credentials": [{ "userId", "status", "sipUsername", "connectionId", "telnyxCredentialId?" }],
 *     "providerRows": []  // optional offline provider join
 *   }
 */

import { readFileSync } from "node:fs";
import {
  buildApplicationInventoryEvidenceSnapshot,
  assertApplicationInventorySnapshotSafe,
  assessApplicationInventorySourceSafety,
  M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
} from "../src/services/m81ApplicationInventoryEvidence.js";

function parseArgs(argv) {
  const out = {
    evidence: false,
    help: false,
    applicationFixture: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--evidence") out.evidence = true;
    else if (a === "--application-fixture" || a === "--fixture") {
      out.applicationFixture = argv[++i];
    } else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.evidence) {
  console.log(`M8.1-D12 application inventory evidence (fixture-only; read-only)

  Required:
    M81_EVIDENCE_MODE=read
    node scripts/m81ApplicationInventoryEvidence.mjs --evidence --application-fixture ./fixture.json

  Live Mongo collection is not supported on this CLI (fail closed).
  canaryExecutionAllowed is always false.

Exit: 0 inspection ok (M8.1 still OPEN);
      1 required evidence incomplete/contradictory;
      2 env/mode/source gate;
      4 indeterminate / unreadable fixture;
      3 leak prevented.
`);
  process.exit(args.help ? 0 : 2);
}

process.env.M81_EVIDENCE_MODE =
  process.env.M81_EVIDENCE_MODE || (args.evidence ? "read" : "");

const sourceGate = assessApplicationInventorySourceSafety({
  evidenceMode: process.env.M81_EVIDENCE_MODE,
  collectionMode: "fixture",
  mongoUri: null,
});
if (!sourceGate.ok) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "application_inventory_source_rejected",
      blockers: sourceGate.blockers,
      schemaVersion: M81_APP_INVENTORY_EVIDENCE_SCHEMA_VERSION,
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
      readOnly: true,
    })
  );
  process.exit(2);
}

if (!args.applicationFixture) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "application_fixture_required",
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(2);
}

let fixture;
try {
  fixture = JSON.parse(readFileSync(args.applicationFixture, "utf8"));
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "application_fixture_unreadable",
      detail: String(err?.message || err).slice(0, 200),
      canaryExecutionAllowed: false,
      m81Status: "CRITICAL_OPEN",
    })
  );
  process.exit(4);
}

const snapshot = buildApplicationInventoryEvidenceSnapshot({
  evidenceMode: process.env.M81_EVIDENCE_MODE,
  collectionMode: "fixture",
  complete: fixture.complete === true,
  capturedAt: fixture.capturedAt,
  scopeIdentifier: fixture.scopeIdentifier || "fixture",
  phoneNumbers: fixture.phoneNumbers || fixture.appNumbers || [],
  users: fixture.users || fixture.owners || [],
  credentials: fixture.credentials || [],
  providerRows: fixture.providerRows || [],
  env: {
    TELNYX_CONNECTION_ID: process.env.TELNYX_CONNECTION_ID,
    TELNYX_SIP_USERNAME: process.env.TELNYX_SIP_USERNAME,
  },
  now: new Date().toISOString(),
});

try {
  assertApplicationInventorySnapshotSafe(snapshot);
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: String(err.message || err),
      canaryExecutionAllowed: false,
    })
  );
  process.exit(3);
}

const dumped = JSON.stringify(snapshot, null, 2);
if (/mongodb(\+srv)?:\/\//i.test(dumped) || /sipPassword|ownerToken/i.test(dumped)) {
  console.error(JSON.stringify({ ok: false, error: "secret_leak_prevented" }));
  process.exit(3);
}

console.log(dumped);

if (snapshot.sourceStatus === "refused" || snapshot.sourceStatus === "unavailable") {
  process.exitCode = 2;
} else if (
  snapshot.sourceStatus === "missing" ||
  snapshot.sourceStatus === "incomplete" ||
  snapshot.sourceStatus === "invalid" ||
  snapshot.sourceStatus === "contradictory" ||
  snapshot.integrityChecks?.ok !== true
) {
  process.exitCode = 1;
} else {
  process.exitCode = 0;
}

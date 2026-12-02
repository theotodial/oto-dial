#!/usr/bin/env node
/**
 * M8.1-D10: Read-only evidence manifest / readiness view.
 *
 * Never acquires reservations, never calls Telnyx, never provisions credentials,
 * never executes canary. Exit codes:
 *   0 — assessment produced and required evidence not in failing states
 *       (still canaryExecutionAllowed=false; M8.1 stays OPEN)
 *   1 — required evidence missing/stale/invalid/contradictory/incomplete
 *   2 — environment gate failed or mode missing
 *   4 — indeterminate (source integrity/connectivity cannot be established)
 *   3 — secret leak prevented
 */

import "../loadEnv.js";
import { readFileSync } from "node:fs";
import {
  buildM81EvidenceManifest,
  assertEvidenceAssessmentSafe,
  assessEvidenceEnvironmentSafety,
  redactEvidenceSecrets,
  M81_EVIDENCE_MANIFEST_VERSION,
} from "../src/services/m81EvidenceManifest.js";
import {
  assessM81ConfigReadiness,
  assessM81DeliveryPathContract,
} from "../src/services/m81InboundMediaIsolationReadiness.js";
import { buildApplicationInventoryEvidenceSnapshot } from "../src/services/m81ApplicationInventoryEvidence.js";

function parseArgs(argv) {
  const out = {
    evidence: false,
    help: false,
    providerSnapshot: null,
    applicationFixture: null,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--evidence" || a === "--readiness") out.evidence = true;
    else if (a === "--provider-snapshot") {
      out.providerSnapshot = argv[++i];
    } else if (a === "--application-fixture") {
      out.applicationFixture = argv[++i];
    } else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help || !args.evidence) {
  console.log(`M8.1-D10 evidence manifest (read-only; no canary; no Telnyx)

  Required:
    M81_EVIDENCE_MODE=read
    node scripts/m81EvidenceManifest.mjs --evidence
    [--provider-snapshot ./snapshot.json]
    [--application-fixture ./app-inventory.fixture.json]

  Snapshots are optional. Missing provider/app evidence is classified missing.
  Application fixture is offline-only (D12). Never mutates reservations/credentials.
  canaryExecutionAllowed is always false.

Exit: 0 assessment ok for inspection (M8.1 still OPEN);
      1 required evidence failing; 2 env/mode gate; 4 indeterminate; 3 leak prevented.
`);
  process.exit(args.help ? 0 : 2);
}

process.env.M81_EVIDENCE_MODE =
  process.env.M81_EVIDENCE_MODE || (args.evidence ? "read" : "");

const forced = String(process.env.M81_FORCE_MONGODB_URI || "").trim();
if (forced) {
  process.env.MONGODB_URI = forced;
  process.env.M81_MONGO_URI_SOURCE = "M81_FORCE_MONGODB_URI";
}

const envSafety = assessEvidenceEnvironmentSafety({
  mongoUri: process.env.MONGODB_URI,
  sourceHint: process.env.M81_MONGO_URI_SOURCE || "loadEnv",
  evidenceMode: process.env.M81_EVIDENCE_MODE,
});

if (!envSafety.ok) {
  console.error(
    JSON.stringify(
      redactEvidenceSecrets({
        ok: false,
        error: "evidence_environment_rejected",
        blockers: envSafety.blockers,
        environmentIdentity: envSafety.identity,
        manifestVersion: M81_EVIDENCE_MANIFEST_VERSION,
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
        readOnly: true,
      }),
      null,
      2
    )
  );
  process.exit(2);
}

let providerFetch = null;
if (args.providerSnapshot) {
  try {
    providerFetch = JSON.parse(readFileSync(args.providerSnapshot, "utf8"));
  } catch (err) {
    console.error(
      JSON.stringify({
        ok: false,
        error: "provider_snapshot_unreadable",
        detail: String(err?.message || err).slice(0, 200),
        canaryExecutionAllowed: false,
        m81Status: "CRITICAL_OPEN",
      })
    );
    process.exit(4);
  }
}

const config = assessM81ConfigReadiness(process.env);
const delivery = assessM81DeliveryPathContract();

let applicationInventorySnapshot = null;
if (args.applicationFixture) {
  try {
    const fixture = JSON.parse(readFileSync(args.applicationFixture, "utf8"));
    applicationInventorySnapshot = buildApplicationInventoryEvidenceSnapshot({
      evidenceMode: process.env.M81_EVIDENCE_MODE,
      collectionMode: "fixture",
      complete: fixture.complete === true,
      capturedAt: fixture.capturedAt,
      scopeIdentifier: fixture.scopeIdentifier || "fixture",
      phoneNumbers: fixture.phoneNumbers || fixture.appNumbers || [],
      users: fixture.users || fixture.owners || [],
      credentials: fixture.credentials || [],
      providerRows: fixture.providerRows || providerFetch?.rows || [],
      env: process.env,
      now: new Date().toISOString(),
    });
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
}

const manifest = buildM81EvidenceManifest({
  evidenceMode: process.env.M81_EVIDENCE_MODE,
  mongoUri: process.env.MONGODB_URI,
  mongoSourceHint: process.env.M81_MONGO_URI_SOURCE || "loadEnv",
  environmentSafety: envSafety,
  env: process.env,
  localConfig: config,
  deliveryPath: delivery,
  providerFetch,
  providerCollectionMethod: args.providerSnapshot
    ? "manual_snapshot_file"
    : "none",
  applicationInventorySnapshot,
  applicationOwnership: applicationInventorySnapshot
    ? undefined
    : {
        ok: false,
        missing: true,
        reason: "application_inventory_fixture_not_supplied",
      },
  credentialReadiness: applicationInventorySnapshot
    ? undefined
    : {
        ok: false,
        missing: true,
        reason: "application_inventory_fixture_not_supplied",
      },
  tenantAB: {
    codeIsolationChecks: true,
  },
});

try {
  assertEvidenceAssessmentSafe(manifest);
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

const dumped = JSON.stringify(manifest, null, 2);
const leakNeedles = [
  process.env.TELNYX_API_KEY,
  process.env.MONGODB_URI?.match(/\/\/([^@]+)@/)?.[1],
].filter(Boolean);
for (const needle of leakNeedles) {
  if (needle && dumped.includes(String(needle))) {
    console.error(JSON.stringify({ ok: false, error: "secret_leak_prevented" }));
    process.exit(3);
  }
}

console.log(dumped);

const failing = ["missing", "stale", "incomplete", "invalid", "contradictory"];
const requiredFailing = Object.values(manifest.entries || {}).some(
  (e) => e.required !== false && failing.includes(e.verificationResult)
);

if (manifest.environmentSafety?.ok !== true) process.exitCode = 2;
else if (
  manifest.entries?.provider_inventory?.verificationResult === "invalid" &&
  (manifest.entries.provider_inventory.assessedBlockers || []).includes(
    "provider_inventory_unavailable"
  )
) {
  process.exitCode = 4;
} else if (requiredFailing || manifest.contradictionCount > 0) {
  process.exitCode = 1;
} else {
  // Still OPEN / no canary — exit 0 only means the assessment ran cleanly for inspection.
  process.exitCode = 0;
}

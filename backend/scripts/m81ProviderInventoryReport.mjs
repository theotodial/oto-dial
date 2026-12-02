#!/usr/bin/env node
/**
 * M8.1-C2/C3/D1 operator CLI — read-only provider DID inventory / reconciliation.
 *
 * Usage (from backend/):
 *   node scripts/m81ProviderInventoryReport.mjs
 *   node scripts/m81ProviderInventoryReport.mjs --allow-provider-read
 *   node scripts/m81ProviderInventoryReport.mjs --provider-snapshot path/to/snapshot.json
 *   node scripts/m81ProviderInventoryReport.mjs --provider-snapshot ./snap.json --phone-number-id <id>
 *
 * Snapshot JSON must include fetchedAt + accountScope (or set M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE).
 * Stale / incomplete / unscopeable evidence fails closed (exit 1).
 *
 * Never prints Mongo credentials, Telnyx API keys, or SIP passwords.
 * Never provisions telephony credentials. Never PATCHes Telnyx numbers.
 * A canary eligible/authorized result is ephemeral — not canary execution.
 */

import "../loadEnv.js";
import mongoose from "mongoose";
import { readFileSync } from "node:fs";
import { buildM81ProviderInventoryReport } from "../src/services/m81ProviderDidInventory.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

function parseArgs(argv) {
  const out = {
    allowProviderRead: false,
    providerSnapshot: null,
    phoneNumberId: null,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--allow-provider-read") out.allowProviderRead = true;
    else if (a === "--provider-snapshot") {
      out.providerSnapshot = argv[i + 1] || null;
      i += 1;
    } else if (a === "--phone-number-id") {
      out.phoneNumberId = argv[i + 1] || null;
      i += 1;
    } else if (a === "--help" || a === "-h") out.help = true;
  }
  return out;
}

function applyForcedMongoUri() {
  const forced = String(process.env.M81_FORCE_MONGODB_URI || "").trim();
  if (forced) {
    process.env.MONGODB_URI = forced;
    process.env.M81_MONGO_URI_SOURCE = "M81_FORCE_MONGODB_URI";
  } else {
    process.env.M81_MONGO_URI_SOURCE = "loadEnv:backend/.env";
  }
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`M8.1 provider inventory report (read-only; D1 freshness+exclusivity)

  node scripts/m81ProviderInventoryReport.mjs
  node scripts/m81ProviderInventoryReport.mjs --allow-provider-read
  node scripts/m81ProviderInventoryReport.mjs --provider-snapshot ./snapshot.json
  node scripts/m81ProviderInventoryReport.mjs --provider-snapshot ./snapshot.json --phone-number-id <PhoneNumber._id>

Snapshot JSON shape:
  { "ok": true, "rows": [...], "fetchedAt": ISO, "accountScope": "...", "complete": true, "evidenceSource": "..." }

Env: M81_EXPECTED_PROVIDER_ACCOUNT_SCOPE (required for canary auth)
     M81_PROVIDER_INVENTORY_MAX_AGE_MS (optional; 60000..86400000; default 7200000)
DB: loadEnv.js; optional M81_FORCE_MONGODB_URI

Exit: 0 only when app inventory available AND canary authorization authorized (ephemeral).
      1 blockers / not authorized; 2 DB unavailable; 3 secret leak prevented.
`);
  process.exit(0);
}

applyForcedMongoUri();

const identity = describeMongoUriIdentity(
  process.env.MONGODB_URI,
  process.env.M81_MONGO_URI_SOURCE
);

if (!identity.configured) {
  console.error(
    JSON.stringify({
      ok: false,
      error: "mongodb_uri_missing",
      detail: "MONGODB_URI not configured after loadEnv — refusing to report empty inventory",
      database: identity,
    })
  );
  process.exit(2);
}

if (identity.looksLocal) {
  console.error(
    JSON.stringify({
      warning: "mongodb_looks_local",
      detail:
        "Connected URI host looks local — confirm this is intentional before trusting inventory counts",
      database: identity,
    })
  );
}

let injectedFetch;
if (args.providerSnapshot) {
  const raw = JSON.parse(readFileSync(args.providerSnapshot, "utf8"));
  // Do NOT invent fetchedAt — missing timestamp must fail closed at evidence assess.
  injectedFetch = {
    ok: raw.ok === true && Array.isArray(raw.rows),
    reason: raw.reason || (raw.ok ? "snapshot" : "invalid_snapshot"),
    rows: Array.isArray(raw.rows) ? raw.rows : null,
    fetchedAt: raw.fetchedAt || null,
    evidenceSource: raw.evidenceSource || "provider_snapshot_file",
    httpMethod: "GET",
    complete: raw.complete !== false && raw.truncatedIncomplete !== true,
    truncatedIncomplete: raw.truncatedIncomplete === true,
    accountScope: raw.accountScope || raw.accountScopeHint || null,
    pagination: raw.pagination || undefined,
  };
}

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
      note: "Database unavailable — not an empty PhoneNumber inventory",
    })
  );
  process.exit(2);
}

try {
  const report = await buildM81ProviderInventoryReport({
    allowProviderRead: args.allowProviderRead && !injectedFetch,
    providerFetch: injectedFetch,
    env: process.env,
    requestedApplicationPhoneNumberId: args.phoneNumberId,
  });

  const dumped = JSON.stringify(report);
  const secretNeedles = [
    process.env.TELNYX_API_KEY,
    process.env.MONGODB_URI,
    process.env.TELNYX_SIP_PASSWORD,
    process.env.JWT_SECRET,
  ].filter((s) => s && String(s).length >= 8);
  for (const needle of secretNeedles) {
    if (dumped.includes(String(needle))) {
      console.error(JSON.stringify({ ok: false, error: "secret_leak_prevented" }));
      process.exit(3);
    }
  }

  console.log(dumped);
  if (report.applicationInventoryStatus === "unavailable") {
    process.exitCode = 2;
  } else if (
    report.canary?.authorization?.authorized !== true ||
    report.canary?.summaryIntegrity?.ok !== true ||
    report.providerInventoryEvidence?.ok !== true
  ) {
    process.exitCode = 1;
  } else {
    process.exitCode = 0;
  }
} finally {
  await mongoose.disconnect().catch(() => {});
}

#!/usr/bin/env node
/**
 * M8.1-C5/C6 operator CLI — list / recover Telnyx number purchase operations.
 *
 * Default is list-only (no Telnyx, no writes). Recovery requires:
 *   --recover --operation-id <id> --confirm
 * and will call Telnyx retrieve APIs only (never createOrder).
 *
 *   node scripts/m81NumberPurchaseRecover.mjs --list
 *   node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm
 *   node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm --allow-operator-review
 *
 * DB: loadEnv.js (backend/.env overrides). Optional M81_FORCE_MONGODB_URI.
 */

import "../loadEnv.js";
import mongoose from "mongoose";
import TelnyxNumberPurchaseOperation from "../src/models/TelnyxNumberPurchaseOperation.js";
import getTelnyxClient from "../src/services/telnyxService.js";
import {
  recoverPurchaseOperation,
  redactPurchaseOperation,
} from "../src/services/telnyxNumberPurchaseOperationService.js";
import { describeMongoUriIdentity } from "../src/utils/mongoConnectionIdentity.js";

function parseArgs(argv) {
  const out = {
    list: false,
    recover: false,
    operationId: null,
    confirm: false,
    allowOperatorReview: false,
    help: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === "--list") out.list = true;
    else if (a === "--recover") out.recover = true;
    else if (a === "--confirm") out.confirm = true;
    else if (a === "--allow-operator-review") out.allowOperatorReview = true;
    else if (a === "--operation-id") {
      out.operationId = argv[i + 1] || null;
      i += 1;
    } else if (a === "--help" || a === "-h") out.help = true;
  }
  if (!out.list && !out.recover) out.list = true;
  return out;
}

const args = parseArgs(process.argv.slice(2));
if (args.help) {
  console.log(`M8.1-C6 purchase operation recovery

  node scripts/m81NumberPurchaseRecover.mjs --list
  node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm
  node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm --allow-operator-review

Never creates Telnyx orders. Recovery only retrieves existing order / phone number.
Requires an explicit operation id (never guesses from E.164).
List mode is read-only.
`);
  process.exit(0);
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
  if (args.list && !args.recover) {
    const pending = await TelnyxNumberPurchaseOperation.find({
      status: {
        $in: [
          "submitting",
          "provider_submitting",
          "provider_order_accepted",
          "awaiting_phone_number_resource",
          "phone_number_resource_verified",
          "failed_retryable",
          "requires_operator_review",
        ],
      },
    })
      .sort({ updatedAt: -1 })
      .limit(100)
      .lean();
    console.log(
      JSON.stringify(
        {
          database: identity,
          mode: "list",
          writes: false,
          telnyxCreateOrderCalled: false,
          count: pending.length,
          operations: pending.map(redactPurchaseOperation),
          runbook: {
            findPending: "This --list output",
            identifyProviderOrder: "telnyxOrderIdRedacted / Mission Control Orders",
            verifyResource: "Mission Control Numbers → phone_numbers.id",
            resume:
              "node scripts/m81NumberPurchaseRecover.mjs --recover --operation-id <id> --confirm",
            operatorReviewResume:
              "Add --allow-operator-review only after manual Mission Control reconciliation",
            conflictingIds: "requires_operator_review — do not silent overwrite",
            uncorrelated:
              "provider_uncertain / provider_submitting without order id — reconcile in Mission Control; never submit a second order with a new operation key for the same DID",
            preventDuplicates:
              "Always reuse clientOperationId / same operationKey; recovery never calls createOrder",
          },
        },
        null,
        2
      )
    );
  } else if (args.recover) {
    if (!args.operationId) {
      console.error(
        JSON.stringify({
          ok: false,
          error: "operation_id_required",
          detail: "Recovery requires --operation-id <Mongo operation id>",
        })
      );
      process.exitCode = 2;
    } else if (!args.confirm) {
      console.error(
        JSON.stringify({
          ok: false,
          error: "confirm_required",
          detail:
            "Mutation/recovery mode requires explicit --confirm after verifying database identity",
          database: identity,
        })
      );
      process.exitCode = 2;
    } else {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        console.error(JSON.stringify({ ok: false, error: "telnyx_not_configured" }));
        process.exitCode = 2;
      } else {
        let createOrderCalled = false;
        const result = await recoverPurchaseOperation(args.operationId, {
          allowOperatorReviewResume: args.allowOperatorReview === true,
          provider: {
            async retrieveOrder(orderId) {
              const raw = await telnyx.numberOrders.retrieve(orderId);
              return raw?.data || raw;
            },
            async retrievePhoneNumber(e164) {
              const raw = await telnyx.phoneNumbers.retrieve(e164);
              return raw?.data || null;
            },
            async createOrder() {
              createOrderCalled = true;
              throw new Error("CLI recovery must never call numberOrders.create");
            },
          },
        });
        console.log(
          JSON.stringify(
            {
              ok: result.outcome === "completed",
              outcome: result.outcome,
              operation: redactPurchaseOperation(result.operation),
              database: identity,
              telnyxCreateOrderCalled: createOrderCalled,
              allowOperatorReviewResume: args.allowOperatorReview === true,
            },
            null,
            2
          )
        );
        if (result.outcome !== "completed") process.exitCode = 1;
      }
    }
  }
} catch (err) {
  console.error(
    JSON.stringify({
      ok: false,
      error: err?.code || "recovery_failed",
      detail: String(err?.message || err).slice(0, 500),
      database: identity,
      telnyxCreateOrderCalled: false,
    })
  );
  process.exitCode = process.exitCode || 1;
} finally {
  await mongoose.disconnect().catch(() => {});
}

process.exit(process.exitCode || 0);

/**
 * D79 — Non-destructive evidence that M8.1 Model guards do not equal process isolation.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import fs from "node:fs";
import {
  pipelineContainsCollectionMutationStage,
  assertM81AggregationPipelineMutationAllowed,
} from "../src/services/m81CanaryReservationModelWriteGuard.js";

test("D79: Model.aggregate $merge/$out refused by guard helper", () => {
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $match: { a: 1 } }]),
    false
  );
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $merge: { into: "x" } }]),
    true
  );
  assert.equal(
    pipelineContainsCollectionMutationStage([{ $out: "x" }]),
    true
  );
  const denied = assertM81AggregationPipelineMutationAllowed([
    { $merge: { into: "m81_canary_reservation" } },
  ]);
  assert.equal(denied.ok, false);
});

test("D79: write-guard source documents native collection.aggregate residual", () => {
  const src = fs.readFileSync(
    new URL(
      "../src/services/m81CanaryReservationModelWriteGuard.js",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(src, /Does not intercept db\.collection\(\)\.aggregate/);
  assert.match(src, /\$merge/);
  assert.match(src, /\$out/);
});

test("D79: integrity module uses native tip collection; same-process residual noted", () => {
  const src = fs.readFileSync(
    new URL(
      "../src/services/m81CanaryReservationAuditIntegrity.js",
      import.meta.url
    ),
    "utf8"
  );
  assert.match(src, /m81_canary_reservation_audit_chain_tips/);
  assert.match(src, /db\.collection\(/);
  assert.match(src, /same-process/);
});

test("D79: canary gate keeps execution closed", async () => {
  const gate = await import("../src/services/m81CanaryGate.js");
  // Prefer exported constants/helpers if present
  const src = fs.readFileSync(
    new URL("../src/services/m81CanaryGate.js", import.meta.url),
    "utf8"
  );
  assert.match(src, /canaryExecutionAllowed:\s*false/);
  assert.match(src, /canCloseM81:\s*false/);
  assert.ok(gate);
});

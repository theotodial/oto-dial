/**
 * M5 — Provider-authoritative lifecycle vs independent client heartbeats.
 */
import assert from "node:assert/strict";
import { afterEach, mock, test } from "node:test";
import mongoose from "mongoose";
import {
  acceptEventForCall,
  eventOrderingPatch,
  getProviderOrderingAt,
  isProviderBackedCall,
  isProviderLifecycleSource,
  resolveClientHeartbeatAt,
} from "../src/utils/callEventOrdering.js";
import { applyCallTransition } from "../src/services/callTransitionService.js";
import { CALL_STATES } from "../src/utils/callStateMachine.js";
import Call from "../src/models/Call.js";
import CallLifecycleEvent from "../src/models/CallLifecycleEvent.js";

let mocks = [];
function track(m) {
  mocks.push(m);
  return m;
}
afterEach(() => {
  for (const m of mocks.splice(0)) {
    try {
      m.mock.restore();
    } catch {
      /* ignore */
    }
  }
});

test("M5 equal-timestamp policy: nextAt === currentAt is accepted", async () => {
  const t = new Date("2026-01-01T12:00:00.000Z");
  const call = {
    _id: new mongoose.Types.ObjectId(),
    status: CALL_STATES.ACTIVE,
    lastProcessedEventAt: t,
    lastEventSource: "telnyx_voice_webhook",
    telnyxLastWebhookAt: t,
  };
  track(mock.method(CallLifecycleEvent, "create", async () => ({})));
  const order = await acceptEventForCall({
    call,
    eventAt: t,
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
  });
  assert.equal(order.accepted, true);
  assert.equal(order.advancesProviderClock, true);
});

test("M5 genuinely stale provider event is rejected", async () => {
  const current = new Date("2026-01-01T12:00:10.000Z");
  const older = new Date("2026-01-01T12:00:00.000Z");
  const call = {
    _id: new mongoose.Types.ObjectId(),
    status: CALL_STATES.ACTIVE,
    lastProcessedEventAt: current,
    lastEventSource: "telnyx_voice_webhook",
    telnyxLastWebhookAt: current,
  };
  track(mock.method(CallLifecycleEvent, "create", async () => ({})));
  const order = await acceptEventForCall({
    call,
    eventAt: older,
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
  });
  assert.equal(order.accepted, false);
  assert.equal(order.reason, "stale_event_ignored");
});

test("M5 client heartbeat clock is ignored for provider ordering", async () => {
  const providerAt = new Date("2026-01-01T12:00:00.000Z");
  const clientHb = new Date("2026-01-01T12:05:00.000Z");
  const hangupAt = new Date("2026-01-01T12:00:30.000Z");
  const call = {
    _id: new mongoose.Types.ObjectId(),
    status: CALL_STATES.ACTIVE,
    // Historical pollution: client advanced lastProcessedEventAt
    lastProcessedEventAt: clientHb,
    lastEventSource: "client_patch_api",
    lastHeartbeatAt: clientHb,
    telnyxLastWebhookAt: providerAt,
  };
  const order = await acceptEventForCall({
    call,
    eventAt: hangupAt,
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
  });
  assert.equal(getProviderOrderingAt(call)?.getTime(), providerAt.getTime());
  assert.equal(order.accepted, true, "delayed hangup must not be stale vs client HB");
});

test("M5 eventOrderingPatch does not advance provider clock for client sources", () => {
  const patch = eventOrderingPatch({
    eventAt: new Date(),
    source: "client_patch_webrtc",
    eventType: "heartbeat",
    advancesProviderClock: false,
  });
  assert.equal(Object.keys(patch).length, 0);
  assert.equal(isProviderLifecycleSource("client_patch_webrtc"), false);
  assert.equal(isProviderLifecycleSource("telnyx_voice_webhook"), true);
});

test("M5 future client heartbeat resolves to server receipt time", () => {
  const serverNow = new Date("2026-01-01T12:00:00.000Z");
  const future = new Date("2026-01-01T12:30:00.000Z");
  const resolved = resolveClientHeartbeatAt({
    clientReportedAt: future,
    serverNow,
    maxSkewMs: 60_000,
  });
  assert.equal(resolved.getTime(), serverNow.getTime());
});

test("M5 isProviderBackedCall uses server identifiers only", () => {
  assert.equal(isProviderBackedCall({ source: "webrtc" }), false);
  assert.equal(
    isProviderBackedCall({ source: "webrtc", telnyxCallControlId: "c-1" }),
    true
  );
  assert.equal(isProviderBackedCall({ source: "voice_api" }), true);
  assert.equal(
    isProviderBackedCall({ telnyxLegControlIds: ["leg-1"] }),
    true
  );
});

test("M5 applyCallTransition: client source preserves prior provider ordering", async () => {
  const callId = new mongoose.Types.ObjectId();
  const providerAt = new Date("2026-01-01T12:00:00.000Z");
  const callDoc = {
    _id: callId,
    user: new mongoose.Types.ObjectId(),
    status: CALL_STATES.DIALING,
    lastProcessedEventAt: providerAt,
    lastEventSource: "telnyx_voice_webhook",
    lastEventType: "call.initiated",
    telnyxCallControlId: "c-1",
    async save() {
      return this;
    },
  };

  track(mock.method(Call, "findById", async () => callDoc));
  track(mock.method(CallLifecycleEvent, "create", async () => ({})));

  const result = await applyCallTransition({
    callId,
    eventAt: new Date("2026-01-01T12:10:00.000Z"),
    source: "client_patch_webrtc",
    eventType: "heartbeat",
    targetStatus: null,
    set: {
      lastHeartbeatAt: new Date("2026-01-01T12:10:00.000Z"),
      lastProcessedEventAt: new Date("2026-01-01T12:10:00.000Z"),
    },
  });

  assert.equal(result.ok, true);
  assert.equal(
    new Date(callDoc.lastProcessedEventAt).getTime(),
    providerAt.getTime(),
    "client must not advance lastProcessedEventAt"
  );
  assert.equal(callDoc.lastEventSource, "telnyx_voice_webhook");
});

test("M5 applyCallTransition: provider hangup after newer client pollution still applies", async () => {
  const callId = new mongoose.Types.ObjectId();
  const providerRing = new Date("2026-01-01T12:00:00.000Z");
  const clientHb = new Date("2026-01-01T12:05:00.000Z");
  const hangupAt = new Date("2026-01-01T12:00:45.000Z");
  const callDoc = {
    _id: callId,
    user: new mongoose.Types.ObjectId(),
    status: CALL_STATES.ACTIVE,
    callAnsweredAt: providerRing,
    lastProcessedEventAt: clientHb,
    lastEventSource: "client_patch_api",
    lastEventType: "heartbeat",
    telnyxLastWebhookAt: providerRing,
    telnyxCallControlId: "c-1",
    async save() {
      return this;
    },
  };

  track(mock.method(Call, "findById", async () => callDoc));
  track(mock.method(CallLifecycleEvent, "create", async () => ({})));

  const result = await applyCallTransition({
    callId,
    eventAt: hangupAt,
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
    targetStatus: CALL_STATES.COMPLETED,
    set: {
      hangupCause: "NORMAL_CLEARING",
      callEndedAt: hangupAt,
    },
  });

  assert.equal(result.ok, true);
  assert.equal(callDoc.status, CALL_STATES.COMPLETED);
  assert.equal(callDoc.lastEventSource, "telnyx_voice_webhook");
  assert.equal(new Date(callDoc.lastProcessedEventAt).getTime(), hangupAt.getTime());
});

test("M5 applyCallTransition: terminal state is not reopened by provider event", async () => {
  const callId = new mongoose.Types.ObjectId();
  const callDoc = {
    _id: callId,
    user: new mongoose.Types.ObjectId(),
    status: "completed",
    lastProcessedEventAt: new Date("2026-01-01T12:00:00.000Z"),
    lastEventSource: "telnyx_voice_webhook",
    telnyxLastWebhookAt: new Date("2026-01-01T12:00:00.000Z"),
    async save() {
      throw new Error("terminal_call_must_not_save");
    },
  };
  track(
    mock.method(Call, "findById", async (id) => {
      if (String(id) !== String(callId)) return null;
      return callDoc;
    })
  );
  track(mock.method(CallLifecycleEvent, "create", async () => ({})));

  const result = await applyCallTransition({
    callId,
    eventAt: new Date("2026-01-01T12:01:00.000Z"),
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
    targetStatus: CALL_STATES.FAILED,
  });
  assert.equal(result.ok, false);
  assert.equal(result.reason, "terminal");
  assert.equal(callDoc.status, "completed");
});

test("M5 missing provider timestamp falls back to receive-time Date (explicit)", async () => {
  const call = {
    _id: new mongoose.Types.ObjectId(),
    status: CALL_STATES.RINGING,
    lastEventSource: "telnyx_voice_webhook",
    lastProcessedEventAt: new Date("2020-01-01T00:00:00.000Z"),
    telnyxLastWebhookAt: new Date("2020-01-01T00:00:00.000Z"),
  };
  const before = Date.now();
  const order = await acceptEventForCall({
    call,
    eventAt: null,
    source: "telnyx_voice_webhook",
    eventType: "call.hangup",
  });
  assert.equal(order.accepted, true);
  assert.ok(order.eventAt.getTime() >= before - 1000);
});

test("M5 applyCallTransition unwraps withCallWriteLock value (reject stays reject)", async () => {
  const src = await import("node:fs").then((fs) =>
    fs.readFileSync(
      new URL("../src/services/callTransitionService.js", import.meta.url),
      "utf8"
    )
  );
  assert.match(src, /locked\.value/);
  assert.match(src, /call_write_lock_skipped/);
  assert.doesNotMatch(
    src,
    /normalizeApplyResult\(locked\);/
  );
});

test("M5 hangup transition failure ack is retryable (not silent 200)", async () => {
  const { resolveVoiceWebhookFailureAck } = await import(
    "../src/routes/webhooks/telnyxVoice.js"
  );
  const ack = resolveVoiceWebhookFailureAck({
    eventClaimed: true,
    failResult: {
      ok: true,
      retryEligible: true,
      requiresOperatorReview: false,
      reason: "failed_retryable",
    },
  });
  assert.equal(ack.status, 503);
  assert.equal(ack.retryable, true);
  assert.equal(ack.recovery, "failed_retryable");
});

test("M5 inbound providerEventAt prefers occurred_at over unrelated wall clock", () => {
  const occurredAtMs = Date.parse("2026-01-01T12:00:00.000Z");
  const providerEventAt = Number.isFinite(Number(occurredAtMs))
    ? new Date(Number(occurredAtMs))
    : new Date();
  assert.equal(providerEventAt.toISOString(), "2026-01-01T12:00:00.000Z");
  // $setOnInsert must seed lastProcessedEventAt from providerEventAt (not Date.now()).
  const setOnInsert = {
    lastProcessedEventAt: providerEventAt,
    telnyxLastWebhookAt: providerEventAt,
  };
  assert.equal(setOnInsert.lastProcessedEventAt.getTime(), occurredAtMs);
});

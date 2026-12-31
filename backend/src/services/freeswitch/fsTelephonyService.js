/**
 * FreeSWITCH telephony engine: ESL connection, DID-owner sync, outbound call authorization,
 * and the CDR/event adapter that drives Call rows + credit billing for FS calls.
 *
 * Call legs (set by the Lua dialplan scripts in infra/freeswitch):
 *   outbound: A = browser (otodial_leg=browser_out, context otodial_out)
 *             B = Telnyx trunk (otodial_leg=pstn_out)
 *   inbound:  A = Telnyx trunk (otodial_leg=pstn_in, public context)
 *             B = the DID owner's browser registration(s) (otodial_leg=browser_in)
 * Every otodial leg carries otodial_user_id (tenant) and, for outbound, otodial_call_id (Call _id).
 */
import mongoose from "mongoose";
import Call from "../../models/Call.js";
import PhoneNumber from "../../models/PhoneNumber.js";
import { EslClient } from "./eslClient.js";
import transcriptService from "../transcriptService.js";
import recordingService, { setFsApi } from "../recordingService.js";
import { fsSettings, isObjectIdString, normalizeNanpE164 } from "./fsSettings.js";
import { applyCallTransition } from "../callTransitionService.js";
import { CALL_STATES, isTerminalStatus, mapHangupToTerminalStatus } from "../../utils/callStateMachine.js";
import {
  billConnectedDurationIntervals,
  chargeCallLifecycleEvent,
  releaseUnusedCallReservation,
} from "../callCreditBillingService.js";
import { finalizeTelecomCallAccounting } from "../telecomCallAccountingService.js";
import { isRatingV1Enabled, CALL_BILLING_EVENT } from "../telecomRatingEngine.js";
import { resolveInboundOwner } from "../../utils/inboundOwnership.js";
import { loadUserSubscription } from "../subscriptionService.js";
import { pushToUser, userHasPushDevices, isFcmConfigured } from "../push/fcmPushService.js";
import MobileDevice from "../../models/MobileDevice.js";

const SOURCE = "freeswitch_esl";
const DID_REALM = "otodial_did";
const AUTH_REALM = "otodial_auth";
// Users with a native app that can be woken by FCM; otodial_inbound.lua waits briefly for the app to
// register before ringing (only when this flag is set, so web-only users see no change).
const PUSH_REALM = "otodial_push";

let esl = null;
let didSyncTimer = null;
const state = {
  connectedAt: null,
  lastEventAt: null,
  eventsHandled: 0,
  lastDidSync: null,
  lastError: null,
};

const log = (msg, fields = {}) => console.log(`[FS] ${msg}`, fields);
const warn = (msg, fields = {}) => console.warn(`[FS] ${msg}`, fields);

export function getFsStatus() {
  return {
    eslConnected: Boolean(esl?.connected),
    ...state,
  };
}

export function getEsl() {
  return esl;
}

async function fsApi(cmd, timeoutMs) {
  if (!esl?.connected) throw new Error("freeswitch_unavailable");
  return esl.api(cmd, timeoutMs);
}

// ---------------------------------------------------------------------------
// DID -> owner sync (mod_db, persisted in FreeSWITCH's sqlite; survives FS restarts)
// ---------------------------------------------------------------------------
export async function syncDidOwners() {
  const rows = await PhoneNumber.find({ status: "active" }).select("phoneNumber userId").lean();
  const owners = new Map();
  const dupes = new Set();
  for (const r of rows) {
    const e164 = normalizeNanpE164(r.phoneNumber);
    if (!e164 || !r.userId) continue;
    const uid = String(r.userId);
    if (owners.has(e164) && owners.get(e164) !== uid) dupes.add(e164);
    owners.set(e164, uid);
  }
  for (const d of dupes) owners.delete(d); // ambiguous ownership => never route

  const listing = await fsApi(`db list/${DID_REALM}`).catch(() => "");
  const existing = new Set(
    listing
      .split(/[,\n]/)
      .map((x) => x.trim())
      .filter((x) => x.startsWith("+1"))
  );
  let upserts = 0;
  let deletes = 0;
  for (const [e164, uid] of owners) {
    const cur = existing.has(e164) ? await fsApi(`db select/${DID_REALM}/${e164}`).catch(() => "") : "";
    if (cur !== uid) {
      await fsApi(`db insert/${DID_REALM}/${e164}/${uid}`);
      upserts += 1;
    }
  }
  for (const e164 of existing) {
    if (!owners.has(e164)) {
      await fsApi(`db delete/${DID_REALM}/${e164}`);
      deletes += 1;
    }
  }
  state.lastDidSync = { at: new Date().toISOString(), numbers: owners.size, upserts, deletes, ambiguous: dupes.size };
  if (upserts || deletes || dupes.size) log("DID owner sync", state.lastDidSync);
  return state.lastDidSync;
}

// ---------------------------------------------------------------------------
// Native app push flags (mod_db realm otodial_push: userId -> 1)
// ---------------------------------------------------------------------------
export async function refreshPushFlagForUser(userId) {
  if (!esl?.connected || !isObjectIdString(String(userId))) return;
  const uid = String(userId);
  const on = isFcmConfigured() && (await userHasPushDevices(uid));
  if (on) await fsApi(`db insert/${PUSH_REALM}/${uid}/1`);
  else await fsApi(`db delete/${PUSH_REALM}/${uid}`);
}

export async function syncPushFlags() {
  if (!esl?.connected) return null;
  const want = new Set();
  if (isFcmConfigured()) {
    const ids = await MobileDevice.distinct("user", { disabledAt: null }).catch(() => []);
    for (const id of ids) if (id) want.add(String(id));
  }
  const listing = await fsApi(`db list/${PUSH_REALM}`).catch(() => "");
  const have = new Set(listing.split(/[,\n]/).map((x) => x.trim()).filter((x) => isObjectIdString(x)));
  let changes = 0;
  for (const uid of want) if (!have.has(uid)) { await fsApi(`db insert/${PUSH_REALM}/${uid}/1`); changes += 1; }
  for (const uid of have) if (!want.has(uid)) { await fsApi(`db delete/${PUSH_REALM}/${uid}`); changes += 1; }
  if (changes) log("push flag sync", { users: want.size, changes });
  return { users: want.size, changes };
}

/** Phone tapped Decline: reject the ringing inbound call for this user only. */
export async function declineInboundCallForUser(uuid, userId) {
  const call = await Call.findOne({ fsCallUuid: uuid, user: userId }).select("_id status callAnsweredAt").lean();
  if (!call) return { ok: false, status: 404, reason: "not_found" };
  if (call.callAnsweredAt || isTerminalStatus(call.status)) return { ok: false, status: 409, reason: "not_ringing" };
  await fsApi(`uuid_kill ${uuid} USER_BUSY`);
  log("inbound declined from mobile", { uuid, userId: String(userId) });
  return { ok: true };
}

function pushCallEvent(uid, data) {
  if (!uid || !isFcmConfigured()) return;
  pushToUser(uid, { ...data, ts: Date.now() }, { ttlSeconds: 30, collapseKey: `call_${data.uuid}` })
    .then((r) => {
      if (r.devices) log("call push", { type: data.type, uuid: data.uuid, userId: String(uid), sent: r.sent, devices: r.devices });
    })
    .catch((e) => warn("call push failed", { error: e?.message }));
}

// ---------------------------------------------------------------------------
// Outbound authorization (one-shot, consumed by otodial_outbound.lua)
// ---------------------------------------------------------------------------
/**
 * Authorize exactly one outbound INVITE for an already-created + reserved Call row.
 * The Lua dialplan only bridges to the Telnyx trunk when callId, SIP user, destination and
 * caller ID all match this record, and deletes it on use.
 */
export async function authorizeFsOutboundCall(call) {
  if (!call?._id || !call.user) throw new Error("call_missing");
  const to = normalizeNanpE164(call.toNumber || call.phoneNumber);
  const from = normalizeNanpE164(call.fromNumber);
  if (!to) {
    const e = new Error("Only +1 US/Canada destinations are supported.");
    e.httpStatus = 403;
    throw e;
  }
  if (!from) {
    const e = new Error("Caller ID must be one of your +1 numbers.");
    e.httpStatus = 400;
    throw e;
  }
  const owned = await PhoneNumber.findOne({ userId: call.user, phoneNumber: from, status: "active" })
    .select("_id")
    .lean();
  if (!owned) {
    const e = new Error("Caller ID must be one of your active numbers.");
    e.httpStatus = 403;
    throw e;
  }
  const exp = Math.floor(Date.now() / 1000) + fsSettings().outboundAuthTtlSec;
  // Per-user FreeSWITCH channel limit = plan concurrency (incl. extra seats), min 1, max 10 (account limit).
  // Appended as an optional 5th field; older Lua ignores nothing only after the Lua update, so the Lua
  // accepts both 4- and 5-field records.
  let chanLimit = 10;
  try {
    const { getFairUseContext } = await import("../dialerFairUseService.js");
    const ctx = await getFairUseContext(call.user, { fresh: true });
    if (ctx?.limits?.maxConcurrentCalls) {
      chanLimit = Math.min(10, Math.max(1, Math.floor(Number(ctx.limits.maxConcurrentCalls) || 1)));
    }
  } catch {
    chanLimit = 10;
  }
  await fsApi(`hash insert/${AUTH_REALM}/${String(call._id)}/${String(call.user)}|${to}|${from}|${exp}|${chanLimit}`);
  await Call.updateOne(
    { _id: call._id },
    { $set: { provider: "freeswitch", toNumber: to, fromNumber: from } }
  );
  return { to, from, expiresAt: new Date(exp * 1000).toISOString() };
}

/** Server-side hangup for an FS call (user hangup API, admin, enforcement). */
export async function hangupFsCall(callDoc, cause = "NORMAL_CLEARING") {
  const uuids = [callDoc?.fsCallUuid, callDoc?.fsBLegUuid].filter(Boolean);
  for (const u of uuids) {
    if (!/^[0-9a-f-]{36}$/i.test(u)) continue;
    const r = await fsApi(`uuid_kill ${u} ${cause}`).catch((e) => `-ERR ${e.message}`);
    if (r.startsWith("+OK")) return { ok: true, uuid: u };
  }
  return { ok: false, error: "no_live_fs_channel" };
}

// ---------------------------------------------------------------------------
// Event adapter
// ---------------------------------------------------------------------------
const chains = new Map(); // per-call serialization of event handling
function serialize(key, fn) {
  const prev = chains.get(key) || Promise.resolve();
  const next = prev.then(fn, fn).finally(() => {
    if (chains.get(key) === next) chains.delete(key);
  });
  chains.set(key, next);
  return next;
}

const v = (ev, name) => ev[`variable_${name}`] ?? null;
const evDate = (ev) => {
  const us = Number(ev["Event-Date-Timestamp"]);
  return Number.isFinite(us) && us > 0 ? new Date(Math.floor(us / 1000)) : new Date();
};

function trunkRatePerMin(direction, did) {
  if (direction === "outbound") return Number(process.env.FREESWITCH_TRUNK_RATE_OUT || 0.005);
  const tollFree = /^\+18(00|33|44|55|66|77|88)/.test(String(did || ""));
  return tollFree
    ? Number(process.env.FREESWITCH_TRUNK_RATE_IN_TOLLFREE || 0.015)
    : Number(process.env.FREESWITCH_TRUNK_RATE_IN || 0.0032);
}

async function transition(callId, toStatus, eventType, set, eventAt) {
  const cur = await Call.findById(callId).select("status").lean();
  if (!cur) return { ok: false, reason: "not_found" };
  return applyCallTransition({
    callId,
    eventAt: eventAt || new Date(),
    source: SOURCE,
    eventType,
    targetStatus: toStatus,
    guard: { currentStatus: cur.status },
    set,
  });
}

async function onOutboundStart(ev) {
  const callId = v(ev, "otodial_call_id");
  const uid = v(ev, "otodial_user_id");
  if (!isObjectIdString(callId) || !isObjectIdString(uid)) return;
  const at = evDate(ev);
  const res = await Call.updateOne(
    { _id: callId, user: new mongoose.Types.ObjectId(uid), direction: "outbound" },
    {
      $set: {
        provider: "freeswitch",
        fsCallUuid: ev["Unique-ID"],
        lastEventSource: SOURCE,
        lastEventType: "outbound_start",
        lastProcessedEventAt: at,
      },
    }
  );
  if (!res.matchedCount) {
    warn("TENANT SECURITY outbound_start for call not owned by SIP user; killing", { callId, uid });
    await fsApi(`uuid_kill ${ev["Unique-ID"]} CALL_REJECTED`).catch(() => {});
    return;
  }
  await transition(callId, CALL_STATES.DIALING, "fs.outbound_start", { callInitiatedAt: at }, at);
}

async function onPstnOutProgress(ev, media) {
  const callId = v(ev, "otodial_call_id");
  if (!isObjectIdString(callId)) return;
  const at = evDate(ev);
  const call = await Call.findById(callId);
  if (!call || isTerminalStatus(call.status)) return;
  await Call.updateOne({ _id: callId }, { $set: { fsBLegUuid: ev["Unique-ID"] } });
  const target = media ? CALL_STATES.EARLY_MEDIA : CALL_STATES.RINGING;
  await transition(
    callId,
    target,
    media ? "fs.progress_media" : "fs.progress",
    {
      callRingingAt: call.callRingingAt || at,
      callInitiatedAt: call.callInitiatedAt || at,
      ...(media ? { callEarlyMediaAt: call.callEarlyMediaAt || at } : {}),
      lastProcessedEventAt: at,
    },
    at
  );
  if (isRatingV1Enabled()) {
    const fresh = await Call.findById(callId).select("_id user direction billedCallEvents status");
    await chargeCallLifecycleEvent(fresh, CALL_BILLING_EVENT.ROUTED, { sourcePath: "fs:progress", eventType: "fs.progress" });
    if (!media) {
      await chargeCallLifecycleEvent(fresh, CALL_BILLING_EVENT.RINGING, { sourcePath: "fs:progress", eventType: "fs.progress" });
    }
  }
}

async function onAnswered(callId, ev, direction) {
  try {
    if (transcriptService.isRecordingEnabled() && callId && ev?.["Unique-ID"]) {
      fsApi(transcriptService.startRecordingCommand(ev["Unique-ID"], String(callId))).catch((e) => warn("record start failed", { error: e?.message }));
    }
  } catch (e) {
    warn("record start skipped", { error: e?.message });
  }
  if (callId && ev?.["Unique-ID"]) {
    Call.findById(callId).select("user").lean()
      .then((c) => c?.user && recordingService.onCallAnswered({ callId: String(callId), userId: String(c.user), fsUuid: ev["Unique-ID"], at: evDate(ev) }))
      .catch((e) => warn("recording onCallAnswered failed", { error: e?.message }));
  }
  const at = evDate(ev);
  const call = await Call.findById(callId);
  if (!call || isTerminalStatus(call.status)) return;
  await Call.updateOne(
    { _id: callId, callAnsweredAt: null },
    { $set: { callAnsweredAt: at, callStartedAt: call.callStartedAt || at } }
  );
  await transition(callId, CALL_STATES.ANSWERED, "fs.answer", { lastProcessedEventAt: at }, at);
  await transition(callId, CALL_STATES.ACTIVE, "fs.answer", { lastProcessedEventAt: at }, at);
  const latest = await Call.findById(callId).select(
    "_id user status direction callAnsweredAt callStartedAt durationCreditsCharged attemptChargedAt creditReservationHeld billedCallEvents createdAt callEndedAt"
  );
  if (isRatingV1Enabled() && direction === "outbound") {
    await withLockRetry("routed charge", () =>
      chargeCallLifecycleEvent(latest, CALL_BILLING_EVENT.ROUTED, { sourcePath: "fs:answer", eventType: "fs.answer" })
    );
    await withLockRetry("answered charge", () =>
      chargeCallLifecycleEvent(latest, CALL_BILLING_EVENT.ANSWERED, { sourcePath: "fs:answer", eventType: "fs.answer" })
    );
  }
  await withLockRetry("interval billing", () => billConnectedDurationIntervals(latest));
}


/** Billing steps can lose the per-call economic lock to a concurrent worker; retry instead of
 *  silently skipping (a skipped release leaves a held reservation, which blocks startup readiness). */
async function withLockRetry(label, fn, tries = 6) {
  let r;
  for (let i = 0; i < tries; i += 1) {
    try {
      r = await fn();
    } catch (e) {
      r = { ok: false, code: e?.message || String(e) };
    }
    if (!/lock/i.test(JSON.stringify(r?.code || r?.reason || ""))) return r;
    await new Promise((res) => setTimeout(res, 400 * (i + 1)));
  }
  warn(`${label}: economic lock still busy after retries`, { result: r });
  return r;
}

async function finalize(callId, ev, { direction, did }) {
  let call = await Call.findById(callId);
  if (!call) return;
  if (isTerminalStatus(call.status)) return;
  if (transcriptService.isRecordingEnabled() && callId) {
    const uuids = [call.fsCallUuid, call.fsBLegUuid].filter(Boolean);
    for (const u of uuids) {
      fsApi(`uuid_record ${u} stop all`).catch(() => {});
    }
    if (call.userRecording?.requested && call.userRecording.segments?.some((s) => !s.end)) {
      recordingService.stop(call).catch((e) => warn("recording stop on finalize failed", { error: e?.message }));
    }
    const ownerId = call.user ? String(call.user) : null;
    if (ownerId) {
      const t = setTimeout(() => {
        transcriptService.enqueueTranscriptionAfterWait({ ownerId, callId: String(callId), maxWaitMs: 20000 })
          .catch((e) => warn("transcript enqueue failed", { error: e?.message }));
      }, 1500);
      t.unref?.();
    }
  }
  const at = evDate(ev);
  const answered = Boolean(call.callAnsweredAt);
  const billsec = answered ? Math.max(0, Number(v(ev, "billsec") || 0)) : 0;
  const cause =
    (answered ? null : v(ev, "originate_disposition") || v(ev, "last_bridge_hangup_cause")) ||
    v(ev, "hangup_cause") ||
    ev["Hangup-Cause"] ||
    "NORMAL_CLEARING";
  const rejectReason = v(ev, "otodial_reject_reason");
  let finalStatus = mapHangupToTerminalStatus({ hangupCause: cause, callAnsweredAt: call.callAnsweredAt });
  if (rejectReason) finalStatus = CALL_STATES.FAILED;
  const ringingDuration = call.callInitiatedAt
    ? Math.max(0, Math.floor(((call.callAnsweredAt || at) - call.callInitiatedAt) / 1000))
    : 0;
  const cost = Number(((billsec / 60) * trunkRatePerMin(direction, did)).toFixed(6));
  const r = await transition(
    callId,
    finalStatus,
    "fs.hangup",
    {
      callEndedAt: at,
      durationSeconds: billsec,
      billedSeconds: billsec,
      billedMinutes: billsec / 60,
      answeredDuration: billsec,
      ringingDuration,
      cost,
      costPerSecond: billsec > 0 ? cost / billsec : 0,
      hangupCause: String(cause).toLowerCase(),
      fsHangupCause: cause,
      ...(finalStatus === CALL_STATES.FAILED
        ? { failReason: rejectReason || String(cause).toLowerCase() }
        : {}),
      terminationSource: SOURCE,
      lastProcessedEventAt: at,
    },
    at
  );
  call = r.call || (await Call.findById(callId));
  if (!call) return;
  try {
    if (isRatingV1Enabled() && direction === "outbound") {
      const wasRouted =
        Boolean(call.callRingingAt || call.callEarlyMediaAt || call.callAnsweredAt) ||
        (Array.isArray(call.billedCallEvents) &&
          (call.billedCallEvents.includes(CALL_BILLING_EVENT.ROUTED) ||
            call.billedCallEvents.includes(CALL_BILLING_EVENT.RINGING)));
      let terminalEvent = null;
      if (finalStatus === CALL_STATES.BUSY) terminalEvent = CALL_BILLING_EVENT.BUSY;
      else if (finalStatus === CALL_STATES.NO_ANSWER) terminalEvent = CALL_BILLING_EVENT.NO_ANSWER;
      else if (finalStatus === CALL_STATES.FAILED && wasRouted) terminalEvent = CALL_BILLING_EVENT.FAILED_AFTER_ROUTING;
      if (terminalEvent) {
        await chargeCallLifecycleEvent(call, CALL_BILLING_EVENT.ROUTED, { sourcePath: "fs:hangup", eventType: "fs.hangup" });
        await chargeCallLifecycleEvent(call, terminalEvent, { sourcePath: "fs:hangup", eventType: "fs.hangup" });
      }
    }
  } catch (e) {
    warn("terminal billing failed", { callId: String(callId), error: e?.message });
  }
  // Catch up every completed 6 s bucket before the timeline is finalized.
  await withLockRetry("final interval billing", () => billConnectedDurationIntervals(call));
  await withLockRetry("reservation release", async () => releaseUnusedCallReservation(await Call.findById(call._id)));
  await finalizeTelecomCallAccounting(call._id, {
    sourcePath: "fs:hangup",
    terminationSource: SOURCE,
    eventType: "fs.hangup",
  }).catch((e) => warn("finalize failed", { error: e?.message }));
  log("call finalized", {
    callId: String(callId),
    userId: String(call.user),
    direction,
    status: finalStatus,
    billsec,
    cause,
    uuid: ev["Unique-ID"],
  });
}

async function onInboundRing(ev) {
  const uid = v(ev, "otodial_user_id");
  const did = normalizeNanpE164(v(ev, "otodial_did"));
  const from = v(ev, "otodial_from") || ev["Caller-Caller-ID-Number"] || null;
  const uuid = ev["Unique-ID"];
  if (!uuid || !did) return;
  const at = evDate(ev);
  // Defense in depth: re-resolve the DID owner from Mongo; mismatch => never deliver.
  const ownership = await resolveInboundOwner({ rawCalledNumber: did, callControlId: `fs:${uuid}` }).catch(
    (e) => ({ ok: false, reason: `owner_lookup_error:${e?.message}` })
  );
  const ownerOk = ownership.ok && isObjectIdString(uid) && String(ownership.resolvedUserId) === uid;
  const doc = await Call.findOneAndUpdate(
    { fsCallUuid: uuid },
    {
      $setOnInsert: {
        ...(ownerOk ? { user: new mongoose.Types.ObjectId(uid), ownedNumberId: ownership.ownedNumber?._id || null } : { user: null }),
        status: "ringing",
        fsCallUuid: uuid,
        provider: "freeswitch",
        callInitiatedAt: at,
        callRingingAt: at,
      },
      $set: {
        fromNumber: from,
        toNumber: did,
        phoneNumber: from || did,
        direction: "inbound",
        source: "voice_api",
        lastEventSource: SOURCE,
        lastEventType: "inbound_ring",
        lastProcessedEventAt: at,
      },
    },
    { upsert: true, new: true }
  );
  if (!ownerOk) {
    warn("TENANT SECURITY inbound owner mismatch; rejecting", { did, fsOwner: uid, reason: ownership.reason || "mismatch" });
    await fsApi(`uuid_kill ${uuid} CALL_REJECTED`).catch(() => {});
    if (doc?._id) {
      await transition(doc._id, CALL_STATES.FAILED, "fs.inbound_rejected", {
        failReason: `routing-error:${ownership.reason || "owner_mismatch"}`,
        hangupCause: "routing-error",
        callEndedAt: new Date(),
      });
    }
    return;
  }
  // Ring-time credit gate (inbound billing policy owns the rule; fail-open on lookup errors).
  try {
    const mod = await import("../inboundBillingPolicy.js").catch(() => null);
    if (mod?.evaluateInboundCallCreditGate) {
      const sub = await loadUserSubscription(uid).catch(() => null);
      let gate = mod.evaluateInboundCallCreditGate(sub);
      if (!sub || (sub.status !== "active" && sub.status !== "custom_override")) {
        gate = { ok: false, reason: "subscription_unpaid" };
      }
      try {
        const { checkInboundVoiceAllowed } = await import("../dialerFairUseService.js");
        const fairUseGate = await checkInboundVoiceAllowed(uid);
        if (fairUseGate.fairUse) gate = fairUseGate.ok ? { ok: true } : { ok: false, reason: fairUseGate.code };
      } catch {
        /* keep credit gate */
      }
      if (!gate.ok) {
        warn("inbound not delivered: insufficient credits", { userId: uid, did, ...gate });
        await Call.updateOne(
          { _id: doc._id },
          { $set: { failReason: "inbound-delivery:insufficient_credits" } }
        );
        await fsApi(`uuid_kill ${uuid} NO_USER_RESPONSE`).catch(() => {});
        return;
      }
    }
  } catch (e) {
    warn("inbound credit gate error (fail-open)", { error: e?.message });
  }
  try {
    const { getFairUseContext, countActiveOutboundCalls } = await import("../dialerFairUseService.js");
    const ctx = await getFairUseContext(uid, { fresh: true });
    if (ctx) {
      const active = await countActiveOutboundCalls(uid);
      // This inbound row is already counted; allow up to the plan limit, reject the next one.
      if (active > ctx.limits.maxConcurrentCalls) {
        warn("inbound not delivered: concurrent call limit", { userId: uid, did, active, limit: ctx.limits.maxConcurrentCalls });
        await Call.updateOne({ _id: doc._id }, { $set: { failReason: "inbound-delivery:concurrency_limit", status: "busy", callEndedAt: new Date() } });
        await fsApi(`uuid_kill ${uuid} USER_BUSY`).catch(() => {});
        return;
      }
    }
  } catch (e) {
    warn("inbound concurrency gate error (fail-open)", { error: e?.message });
  }
  // Wake the owner's phone app (FCM). Fire-and-forget; no-op without FCM config / devices.
  pushCallEvent(uid, { type: "incoming_call", uuid, caller: from || "", did });
}

let conferenceHangupHook = null;
/** conferenceService registers this so a conference ends when its owner's call leg hangs up. */
export function setConferenceHangupHook(fn) {
  conferenceHangupHook = typeof fn === "function" ? fn : null;
}

async function handleEvent(ev) {
  const name = ev["Event-Name"];
  const sub = ev["Event-Subclass"];
  const leg = v(ev, "otodial_leg");
  if (!leg && !(name === "CUSTOM" && String(sub || "").startsWith("otodial::"))) return;
  state.lastEventAt = new Date().toISOString();
  state.eventsHandled += 1;
  const uuid = ev["Unique-ID"];

  if (name === "CUSTOM" && sub === "otodial::outbound_start") {
    const callId = v(ev, "otodial_call_id");
    return serialize(callId || uuid, () => onOutboundStart(ev));
  }
  if (name === "CUSTOM" && sub === "otodial::inbound_ring") {
    return serialize(uuid, () => onInboundRing(ev));
  }

  if (leg === "conf_out") {
    // Participant dialed into a FreeSWITCH conference (mod_conference bgdial): billed like a normal outbound leg.
    const callId = v(ev, "otodial_call_id");
    if (!isObjectIdString(callId)) return;
    return serialize(callId, async () => {
      if (name === "CHANNEL_PROGRESS") return onPstnOutProgress(ev, false);
      if (name === "CHANNEL_PROGRESS_MEDIA") return onPstnOutProgress(ev, true);
      if (name === "CHANNEL_ANSWER") return onAnswered(callId, ev, "outbound");
      if (name === "CHANNEL_HANGUP_COMPLETE") return finalize(callId, ev, { direction: "outbound" });
    });
  }

  if (leg === "pstn_out" || leg === "browser_out") {
    const callId = v(ev, "otodial_call_id");
    if (!isObjectIdString(callId)) return;
    return serialize(callId, async () => {
      if (leg === "pstn_out" && name === "CHANNEL_PROGRESS") return onPstnOutProgress(ev, false);
      if (leg === "pstn_out" && name === "CHANNEL_PROGRESS_MEDIA") return onPstnOutProgress(ev, true);
      if (leg === "pstn_out" && name === "CHANNEL_ANSWER") return onAnswered(callId, ev, "outbound");
      if (leg === "browser_out" && name === "CHANNEL_HANGUP_COMPLETE") {
        await finalize(callId, ev, { direction: "outbound" });
        if (conferenceHangupHook) await Promise.resolve(conferenceHangupHook(callId)).catch(() => {});
        return;
      }
    });
  }

  if (leg === "pstn_in") {
    return serialize(uuid, async () => {
      const call = await Call.findOne({ fsCallUuid: uuid }).select("_id user").lean();
      if (!call) return;
      if (name === "CHANNEL_ANSWER") {
        pushCallEvent(call.user, { type: "call_cancel", uuid, reason: "answered" });
        return onAnswered(call._id, ev, "inbound");
      }
      if (name === "CHANNEL_HANGUP_COMPLETE") {
        pushCallEvent(call.user, { type: "call_cancel", uuid, reason: "ended" });
        await finalize(call._id, ev, { direction: "inbound", did: v(ev, "otodial_did") });
        if (conferenceHangupHook) await Promise.resolve(conferenceHangupHook(String(call._id))).catch(() => {});
        return;
      }
    });
  }
}

export function startFreeswitchEngine({ env = process.env } = {}) {
  const s = fsSettings(env);
  if (esl) return esl;
  if (!s.eslPassword) {
    warn("FREESWITCH_ESL_PASSWORD not set; FreeSWITCH engine not started");
    return null;
  }
  setFsApi(fsApi);
  transcriptService.setBeforeRecordingDelete((j) => recordingService.encodeForCall(j));
  esl = new EslClient({
    host: s.eslHost,
    port: s.eslPort,
    password: s.eslPassword,
    events: [
      "CHANNEL_PROGRESS",
      "CHANNEL_PROGRESS_MEDIA",
      "CHANNEL_ANSWER",
      "CHANNEL_HANGUP_COMPLETE",
      "CUSTOM",
      "otodial::outbound_start",
      "otodial::inbound_ring",
    ],
    log: console,
  });
  esl.on("connected", () => {
    state.connectedAt = new Date().toISOString();
    log("ESL connected", { host: s.eslHost, port: s.eslPort });
    syncDidOwners().catch((e) => {
      state.lastError = `did_sync:${e?.message}`;
      warn("DID sync failed", { error: e?.message });
    });
    syncPushFlags().catch((e) => warn("push flag sync failed", { error: e?.message }));
  });
  esl.on("disconnected", () => warn("ESL disconnected (will reconnect)"));
  esl.on("event", (ev) => {
    Promise.resolve(handleEvent(ev)).catch((e) => {
      state.lastError = `event:${e?.message}`;
      warn("event handling failed", { event: ev?.["Event-Name"], error: e?.message, stack: e?.stack });
    });
  });
  esl.start();
  if (!didSyncTimer) {
    didSyncTimer = setInterval(() => {
      if (esl?.connected) syncDidOwners().catch((e) => warn("DID sync failed", { error: e?.message }));
      if (esl?.connected) syncPushFlags().catch((e) => warn("push flag sync failed", { error: e?.message }));
    }, Number(env.FREESWITCH_DID_SYNC_MS || 120000));
    didSyncTimer.unref?.();
  }
  return esl;
}

/** For tests. */
export const __test = { handleEvent, onInboundRing, finalize };

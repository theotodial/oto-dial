import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import { createConferenceService, ConferenceError } from "../src/services/conferenceService.js";
import { createConferenceRouter } from "../src/routes/conferenceRoutes.js";
import { normalizeNanpE164 } from "../src/services/freeswitch/fsSettings.js";

const U = "695fb4573925f8cf08a60ff2";
const OTHER = "6a0000000000000000000001";
const CALL = "6b0000000000000000000abc";
const A = "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee";
const B = "bbbbbbbb-cccc-dddd-eeee-ffffffffffff";
const ROOM = `otodial_conf_${U}_abcd1234`;

function make(opts = {}) {
  const esl = { connected: opts.connected ?? true, cmds: [], api: async (c) => { esl.cmds.push(c); return (opts.reply && opts.reply(c)) ?? "+OK"; } };
  const calls = [{ _id: CALL, user: U, status: "in-progress", provider: "freeswitch", direction: "outbound", fsCallUuid: A, fsBLegUuid: B, fromNumber: "+12025550100", toNumber: "+12025550111" }];
  const created = [], updates = [];
  const match = (q) => calls.find((c) => (!q._id || String(c._id) === String(q._id)) && String(c.user) === String(q.user)) || null;
  const Call = {
    findOne: (q) => { const r = match(q); const chain = { lean: async () => r, sort: () => chain }; return chain; },
    create: async (d) => { const doc = { _id: "6c00000000000000000000" + String(created.length).padStart(2, "0"), ...d }; created.push(doc); return doc; },
    updateOne: async (f, u) => { updates.push({ f, u }); return { matchedCount: 1 }; },
  };
  const PhoneNumber = { findOne: (q) => ({ select: () => ({ lean: async () => (String(q.userId) === U && q.phoneNumber === "+12025550100" ? { _id: 1 } : null) }) }) };
  const svc = createConferenceService({
    getEsl: () => esl, Call, PhoneNumber,
    isFreeswitchEnabledForUser: () => true,
    normalizeNanpE164,
    enforceTelecomPolicy: async () => ({ allowed: opts.policy ?? true }),
    getUserProfitGuardrails: async () => ({ reservationMultiplier: 1 }),
    assertUserHasOutboundDialCredits: async () => ({ ok: opts.credits ?? true, code: "insufficient_credits" }),
    reserveCreditsForOutboundCall: async () => ({ ok: true }),
    releaseUnusedCallReservation: async () => ({ ok: true }),
    randomId: () => "abcd1234",
    checkOutboundCallAllowed: async () => opts.dialerGate ?? ({ ok: true, fairUse: false }),
  });
  return { svc, esl, created, updates };
}

const rejectsWith = (p, status) => assert.rejects(p, (e) => e instanceof ConferenceError && e.httpStatus === status);

test("merge transfers both legs into the user's FreeSWITCH room", async () => {
  const { svc, esl } = make();
  const conf = await svc.createOrMergeConference(U, { callId: CALL });
  assert.equal(conf.id, ROOM);
  assert.deepEqual(esl.cmds, [`uuid_transfer ${A} -both conference:${ROOM}@default inline`]);
});

test("merge without callId picks the caller's own live FS call", async () => {
  const { svc } = make();
  const conf = await svc.createOrMergeConference(U, {});
  assert.equal(conf.callId, CALL);
});

test("tenant isolation: other user cannot merge, add, list, control or end", async () => {
  const { svc, esl } = make();
  await rejectsWith(svc.createOrMergeConference(OTHER, { callId: CALL }), 404);
  await svc.createOrMergeConference(U, { callId: CALL });
  esl.cmds.length = 0;
  await rejectsWith(svc.addParticipant(OTHER, ROOM, { to: "+12025550199" }), 404);
  await rejectsWith(svc.listParticipants(OTHER, ROOM), 404);
  await rejectsWith(svc.controlParticipant(OTHER, ROOM, "7", "kick"), 404);
  await rejectsWith(svc.endConference(OTHER, ROOM), 404);
  assert.equal(esl.cmds.length, 0);
});

test("addParticipant enforces caller ID ownership, policy and credits before dialing", async () => {
  for (const [opts, input, status] of [
    [{}, { to: "+12025550199", callerId: "+13105550000" }, 403],
    [{ policy: false }, { to: "+12025550199" }, 403],
    [{ credits: false }, { to: "+12025550199" }, 402],
    [{}, { to: "12" }, 400],
  ]) {
    const { svc, esl, created } = make(opts);
    await svc.createOrMergeConference(U, { callId: CALL });
    esl.cmds.length = 0;
    await rejectsWith(svc.addParticipant(U, ROOM, input), status);
    assert.equal(esl.cmds.length, 0);
    assert.equal(created.length, 0);
  }
});

test("addParticipant bgdials through the Telnyx gateway with owned caller ID and billing vars", async () => {
  const { svc, esl, created } = make();
  await svc.createOrMergeConference(U, { callId: CALL });
  const r = await svc.addParticipant(U, ROOM, { to: "(202) 555-0199" });
  assert.equal(created.length, 1);
  assert.equal(created[0].source, "conference");
  const cmd = esl.cmds.at(-1);
  assert.match(cmd, new RegExp("^conference " + ROOM + " bgdial \\{"));
  assert.ok(cmd.includes("otodial_leg=conf_out"));
  assert.ok(cmd.includes("otodial_call_id=" + r.callId));
  assert.ok(cmd.includes("otodial_user_id=" + U));
  assert.ok(cmd.includes("origination_caller_id_number=+12025550100"));
  assert.ok(cmd.includes("}sofia/gateway/telnyx/+12025550199 +12025550100 +12025550100"));
});

test("controlParticipant validates input and issues conference commands", async () => {
  const { svc, esl } = make();
  await svc.createOrMergeConference(U, { callId: CALL });
  await rejectsWith(svc.controlParticipant(U, ROOM, "7;hup all", "mute"), 400);
  await rejectsWith(svc.controlParticipant(U, ROOM, "7", "hup"), 400);
  await svc.controlParticipant(U, ROOM, 7, "mute");
  assert.equal(esl.cmds.at(-1), `conference ${ROOM} mute 7`);
});

test("listParticipants parses json_list and handles ended rooms", async () => {
  const list = JSON.stringify([{ conference_name: ROOM, members: [
    { type: "caller", id: 3, uuid: A, caller_id_number: "+12025550111", caller_id_name: "Bob", flags: { can_speak: false, talking: false } },
    { type: "caller", id: 5, uuid: B, caller_id_number: "+12025550199", caller_id_name: "", flags: { can_speak: true, talking: true } },
  ] }]);
  let reply = list;
  const { svc } = make({ reply: (c) => (c.endsWith("json_list") ? reply : undefined) });
  await svc.createOrMergeConference(U, { callId: CALL });
  const r = await svc.listParticipants(U, ROOM);
  assert.equal(r.participants.length, 2);
  assert.equal(r.participants[0].muted, true);
  assert.equal(r.participants[1].talking, true);
  reply = "-ERR Conference " + ROOM + " not found";
  const e = await svc.listParticipants(U, ROOM);
  assert.equal(e.status, "ended");
});

test("endConference and owner hangup hang up everyone", async () => {
  const { svc, esl } = make();
  await svc.createOrMergeConference(U, { callId: CALL });
  await svc.endConference(U, ROOM);
  assert.equal(esl.cmds.at(-1), `conference ${ROOM} hup all`);
  const m = make();
  await m.svc.createOrMergeConference(U, { callId: CALL });
  await m.svc.endConferencesForCall(CALL);
  assert.equal(m.esl.cmds.at(-1), `conference ${ROOM} hup all`);
  assert.equal(m.svc.getActiveConference(U), null);
});

test("ESL down -> 503", async () => {
  const { svc } = make({ connected: false });
  await rejectsWith(svc.createOrMergeConference(U, { callId: CALL }), 503);
});

test("routes: id validation and error mapping", async () => {
  const { svc } = make({ connected: false });
  const app = express();
  app.use(express.json());
  app.use((req, _res, next) => { req.userId = U; next(); });
  app.use("/api/conference", createConferenceRouter(svc));
  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const base = `http://127.0.0.1:${server.address().port}/api/conference`;
  try {
    let res = await fetch(base + "/bad_id/participants");
    assert.equal(res.status, 400);
    res = await fetch(base, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ callId: CALL }) });
    assert.equal(res.status, 503);
    const body = await res.json();
    assert.equal(body.success, false);
    assert.equal(body.code, "fs_unavailable");
    res = await fetch(base + "/active");
    assert.equal(res.status, 200);
  } finally {
    server.closeAllConnections?.();
    await new Promise((r) => server.close(r));
  }
});

test("addParticipant applies dialer guardrails and blocks non-US/Canada +1 destinations", async () => {
  {
    const { svc, esl, created } = make({ dialerGate: { ok: false, httpStatus: 429, code: "DAILY_CALL_CAP", error: "paused" } });
    await svc.createOrMergeConference(U, { callId: CALL });
    esl.cmds.length = 0;
    await rejectsWith(svc.addParticipant(U, ROOM, { to: "+12025550199" }), 429);
    assert.equal(esl.cmds.length, 0);
    assert.equal(created.length, 0);
  }
  for (const to of ["+18765550100", "+19005550100", "+18095550100"]) {
    const { svc, esl } = make();
    await svc.createOrMergeConference(U, { callId: CALL });
    esl.cmds.length = 0;
    await rejectsWith(svc.addParticipant(U, ROOM, { to }), 403);
    assert.equal(esl.cmds.length, 0);
  }
});

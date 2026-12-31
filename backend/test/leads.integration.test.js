/**
 * OTO DIAL leads + callbacks over HTTP against an in-memory MongoDB: import (CSV), mapping, dedupe,
 * assignment, callbacks, and strict tenant isolation between accounts (plus team-member mapping).
 * Skipped when mongodb-memory-server is not installed (set MMS_MODULE to its path to run).
 */
import test, { before, after, beforeEach } from "node:test";
import assert from "node:assert/strict";
import mongoose from "mongoose";
import jwt from "jsonwebtoken";
import express from "express";

process.env.DIALER_NOTIFY_EMAILS = "false";
process.env.DIALER_FAIR_USE_WORKER = "false";
process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret-leads";
delete process.env.REDIS_URL;

let MMS = null;
try {
  MMS = await import(process.env.MMS_MODULE || "mongodb-memory-server");
} catch {
  MMS = null;
}
const skip = !MMS && "mongodb-memory-server not installed";
const { ObjectId } = mongoose.Types;
let server;
let http;
let base;
let M;
let team;

before(async () => {
  if (skip) return;
  server = await MMS.MongoMemoryServer.create();
  await mongoose.connect(server.getUri("leads"));
  M = {
    User: (await import("../src/models/User.js")).default,
    Subscription: (await import("../src/models/Subscription.js")).default,
    Contact: (await import("../src/models/Contact.js")).default,
    LeadCallback: (await import("../src/models/LeadCallback.js")).default,
    Call: (await import("../src/models/Call.js")).default,
  };
  team = await import("../src/services/dialerTeamService.js");
  const auth = (await import("../src/middleware/authenticateUser.js")).default;
  const leadRoutes = (await import("../src/routes/leadRoutes.js")).default;
  await M.Contact.init();
  const app = express();
  app.use(express.json({ limit: "25mb" }));
  app.use("/api/leads", auth, leadRoutes);
  await new Promise((r) => { http = app.listen(0, r); });
  base = `http://127.0.0.1:${http.address().port}`;
});

after(async () => {
  if (skip) return;
  await new Promise((r) => http.close(r));
  await mongoose.disconnect();
  await server.stop();
});

beforeEach(async () => {
  if (skip) return;
  for (const c of ["users", "subscriptions", "contacts", "lead_callbacks", "lead_mappings", "calls"]) {
    await mongoose.connection.db.collection(c).deleteMany({});
  }
  team.clearMemberAccessCache();
});

async function makeOwner(plan = "super") {
  const userId = new ObjectId();
  await M.User.collection.insertOne({ _id: userId, email: `owner${userId}@example.test`, name: `Owner ${plan}`, status: "active" });
  const now = new Date();
  await M.Subscription.collection.insertOne({
    userId, planName: plan === "basic" ? "Basic Plan" : "Super Plan", planKey: plan === "basic" ? "Basic Plan" : "Super Plan", planType: plan,
    status: "active", periodStart: new Date(now - 5 * 86400000), periodEnd: new Date(+now + 25 * 86400000), extraUserSeats: 0, createdAt: now,
  });
  return userId;
}
async function makeMember(ownerId) {
  const id = new ObjectId();
  await M.User.collection.insertOne({ _id: id, email: `m${id}@example.test`, name: "Mate", status: "active", accountOwnerId: ownerId, teamRole: "member", teamStatus: "active", teamJoinedAt: new Date() });
  return id;
}
async function api(userId, method, path, body) {
  const token = jwt.sign({ userId: String(userId) }, process.env.JWT_SECRET);
  const r = await fetch(base + path, { method, headers: { authorization: `Bearer ${token}`, "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  return { status: r.status, body: await r.json() };
}

const SAMPLE = [
  "First Name,Last Name,Phone,Email,Policy Type,City,State,Notes,Age",
  "Jane,Doe,(206) 555-0123,jane@example.test,Term life,Seattle,WA,Wants quote,41",
  "Bob,Ray,212-555-0100,bob@example.test,Final expense,New York,NY,,67",
  "Ann,Lee,+1 312 555 0111,,Whole life,Chicago,IL,Call after 5,35",
  "Dup,Row,2065550123,,,,,,",
  "Bad,Number,+44 20 7946 0958,,,,,,",
].join("\n");

async function importSample(ownerId, extra = {}) {
  const parsed = await api(ownerId, "POST", "/api/leads/import/parse", { kind: "csv", text: SAMPLE });
  assert.equal(parsed.status, 200, JSON.stringify(parsed.body));
  return api(ownerId, "POST", "/api/leads/import", {
    rows: parsed.body.rows,
    fields: parsed.body.suggestedMapping,
    customFields: [{ column: "Age", key: "Age" }],
    ...extra,
  });
}

test("import: 5-row CSV -> 3 created, 1 in-file duplicate, 1 invalid; E.164 stored; custom fields; mapping saved", { skip }, async () => {
  const a = await makeOwner();
  const r = await importSample(a, { saveMappingAs: "Insurance CSV" });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  assert.equal(r.body.created, 3);
  assert.equal(r.body.duplicatesInFile, 1);
  assert.equal(r.body.invalidCount, 1);
  assert.equal(r.body.invalid[0].row, 6);
  const jane = await M.Contact.findOne({ userId: a, phoneNumber: "12065550123" }).lean();
  assert.equal(jane.name, "Jane Doe");
  assert.equal(jane.productInterest, "Term life");
  assert.equal(jane.state, "WA");
  assert.equal(jane.customFields.Age, "41");
  assert.equal(jane.source, "import");
  const maps = await api(a, "GET", "/api/leads/mappings");
  assert.equal(maps.body.mappings.length, 1);
  assert.equal(maps.body.mappings[0].fields.phone, "Phone");
  // Re-import: dedupe by phone against existing leads (update mode), nothing new created
  const again = await importSample(a);
  assert.equal(again.body.created, 0);
  const skipMode = await importSample(a, { duplicates: "skip" });
  assert.equal(skipMode.body.created, 0);
  assert.equal(skipMode.body.skippedExisting, 3);
  assert.equal(await M.Contact.countDocuments({ userId: a }), 3);
  // existing contact saved as 10 digits is matched by its last 10 digits
  await M.Contact.create({ userId: a, name: "Old", phoneNumber: "4155550100" });
  const one = await api(a, "POST", "/api/leads/import", { rows: [{ P: "+1 (415) 555-0100", N: "Old Updated" }], fields: { phone: "P", name: "N" } });
  assert.equal(one.body.created, 0);
  assert.equal(one.body.updated, 1);
  assert.equal(await M.Contact.countDocuments({ userId: a }), 4);
});

test("import requires a phone column and rejects unknown sources", { skip }, async () => {
  const a = await makeOwner("basic");
  const r = await api(a, "POST", "/api/leads/import", { rows: [{ x: "1" }], fields: { name: "x" } });
  assert.equal(r.status, 400);
  assert.match(r.body.error, /Phone/);
  const p = await api(a, "POST", "/api/leads/import/parse", { kind: "gsheet", url: "https://evil.example/spreadsheets/d/x" });
  assert.equal(p.status, 400);
});

test("assignment: round robin across owner + member; members can't be assigned across accounts", { skip }, async () => {
  const a = await makeOwner("super");
  const m = await makeMember(a);
  const b = await makeOwner("super");
  const bm = await makeMember(b);
  const as = await api(a, "GET", "/api/leads/assignees");
  assert.deepEqual(as.body.assignees.map((x) => x.role), ["owner", "member"]);
  const r = await importSample(a, { assign: { mode: "round_robin", userIds: [String(a), String(m)] } });
  assert.equal(r.status, 200, JSON.stringify(r.body));
  const docs = await M.Contact.find({ userId: a }).sort({ createdAt: 1 }).lean();
  assert.deepEqual(docs.map((d) => String(d.assignedTo)).sort(), [String(a), String(a), String(m)].sort());
  // B's member is not on A's team
  const bad = await importSample(a, { assign: { mode: "single", userIds: [String(bm)] } });
  assert.equal(bad.status, 403);
  const badPatch = await api(a, "PATCH", "/api/leads/assign", { ids: [String(docs[0]._id)], userId: String(bm) });
  assert.equal(badPatch.status, 403);
  // member sees the owner's leads (shared account) and "my leads"
  const mine = await api(m, "GET", "/api/leads?assigned=me");
  assert.equal(mine.status, 200, JSON.stringify(mine.body));
  assert.equal(mine.body.leads.length, 1);
  assert.equal(mine.body.leads[0].assignedTo, String(m));
  const all = await api(m, "GET", "/api/leads");
  assert.equal(all.body.pagination.total, 3);
  assert.ok(all.body.leads.every((l) => l.local && "withinCallingHours" in l.local));
});

test("tenant isolation: account B can't read, change, assign or schedule against account A's leads", { skip }, async () => {
  const a = await makeOwner();
  const b = await makeOwner();
  const bm = await makeMember(b);
  await importSample(a);
  const lead = await M.Contact.findOne({ userId: a }).lean();
  const id = String(lead._id);
  for (const who of [b, bm]) {
    const list = await api(who, "GET", "/api/leads");
    assert.equal(list.body.pagination.total, 0);
    const q = await api(who, "GET", "/api/leads?q=Jane");
    assert.equal(q.body.leads.length, 0);
    assert.equal((await api(who, "GET", `/api/leads/${id}`)).status, 404);
    assert.equal((await api(who, "PATCH", `/api/leads/${id}`, { name: "Hijack" })).status, 404);
    const as = await api(who, "PATCH", "/api/leads/assign", { ids: [id], userId: null });
    assert.equal(as.body.matched, 0);
    const cb = await api(who, "POST", "/api/leads/callbacks", { contactId: id, date: "2030-01-01", time: "10:00" });
    assert.equal(cb.status, 404);
    assert.equal((await api(who, "GET", "/api/leads/mappings")).body.mappings.length, 0);
  }
  const still = await M.Contact.findById(lead._id).lean();
  assert.equal(still.name, lead.name);
  // B importing the same numbers creates B's own copies, A's untouched
  const rb = await importSample(b);
  assert.equal(rb.body.created, 3);
  assert.equal(await M.Contact.countDocuments({ userId: a }), 3);
});

test("callbacks: schedule in the lead's timezone, list groups, due reminders, complete; isolated per account", { skip }, async () => {
  const a = await makeOwner();
  const m = await makeMember(a);
  const b = await makeOwner();
  await importSample(a);
  const jane = await M.Contact.findOne({ userId: a, phoneNumber: "12065550123" }).lean();
  const call = await M.Call.collection.insertOne({ user: a, phoneNumber: "+12065550123", toNumber: "+12065550123", direction: "outbound", status: "completed", durationSeconds: 42, createdAt: new Date() });

  const future = new Date(Date.now() + 3 * 86400000);
  const ymd = new Intl.DateTimeFormat("en-CA", { timeZone: "America/Los_Angeles", year: "numeric", month: "2-digit", day: "2-digit" }).format(future);
  const c1 = await api(a, "POST", "/api/leads/callbacks", { contactId: String(jane._id), date: ymd, time: "10:30", note: "Send quote first", callId: String(call.insertedId) });
  assert.equal(c1.status, 201, JSON.stringify(c1.body));
  assert.equal(c1.body.callback.timezone, "America/Los_Angeles"); // from the 206 area code
  assert.match(c1.body.callback.scheduledLocal, /10:30/);
  assert.equal(c1.body.callback.callId, String(call.insertedId));
  assert.equal(c1.body.callback.assignedTo, String(a));

  // past -> rejected; foreign callId -> dropped
  const past = await api(a, "POST", "/api/leads/callbacks", { phoneNumber: "2125550100", scheduledAt: new Date(Date.now() - 3600000).toISOString() });
  assert.equal(past.status, 400);
  // due now (assigned to the member), from a call-history number that is a lead
  const due = await api(a, "POST", "/api/leads/callbacks", { phoneNumber: "+1 212 555 0100", scheduledAt: new Date(Date.now() + 20000).toISOString(), assignedTo: String(m) });
  assert.equal(due.status, 201, JSON.stringify(due.body));
  assert.ok(due.body.callback.contactId, "linked to the existing lead by phone");
  // overdue
  await M.LeadCallback.create({ userId: a, phoneNumber: "13125550111", scheduledAt: new Date(Date.now() - 7200000), assignedTo: a, createdBy: a });

  const ownerList = await api(a, "GET", "/api/leads/callbacks?scope=all&tz=America/New_York");
  assert.deepEqual(ownerList.body.counts, { overdue: 1, today: ownerList.body.counts.today, upcoming: ownerList.body.counts.upcoming });
  assert.equal(ownerList.body.counts.overdue + ownerList.body.counts.today + ownerList.body.counts.upcoming, 3);
  const mine = await api(a, "GET", "/api/leads/callbacks?scope=mine");
  assert.equal(mine.body.overdue.length + mine.body.today.length + mine.body.upcoming.length, 2);
  const memberDue = await api(m, "GET", "/api/leads/callbacks/due");
  assert.equal(memberDue.body.due.length, 1);
  assert.equal(memberDue.body.due[0].phoneNumber, "12125550100");
  assert.equal((await api(a, "GET", "/api/leads/callbacks/due")).body.due.length, 1); // owner's overdue one

  // lead detail: last call + callbacks
  const detail = await api(a, "GET", `/api/leads/${jane._id}`);
  assert.equal(detail.body.lastCalls.length, 1);
  assert.equal(detail.body.lastCalls[0].durationSeconds, 42);
  assert.equal(detail.body.callbacks.length, 1);

  // isolation
  const bl = await api(b, "GET", "/api/leads/callbacks?scope=all");
  assert.equal(bl.body.overdue.length + bl.body.today.length + bl.body.upcoming.length, 0);
  assert.equal((await api(b, "GET", "/api/leads/callbacks/due")).body.due.length, 0);
  const cbId = c1.body.callback._id;
  assert.equal((await api(b, "PATCH", `/api/leads/callbacks/${cbId}`, { status: "done" })).status, 404);
  assert.equal((await api(b, "DELETE", `/api/leads/callbacks/${cbId}`)).status, 404);
  const bCall = await api(b, "POST", "/api/leads/callbacks", { phoneNumber: "2065550123", scheduledAt: future.toISOString(), callId: String(call.insertedId) });
  assert.equal(bCall.status, 201);
  assert.equal(bCall.body.callback.callId, null);
  assert.equal(bCall.body.callback.contactId, null);

  // complete + snooze
  const done = await api(a, "PATCH", `/api/leads/callbacks/${cbId}`, { status: "done" });
  assert.equal(done.body.callback.status, "done");
  const snooze = await api(a, "PATCH", `/api/leads/callbacks/${due.body.callback._id}`, { snoozeMinutes: 15 });
  assert.ok(new Date(snooze.body.callback.scheduledAt) > new Date(Date.now() + 14 * 60000));
  assert.equal((await api(a, "DELETE", `/api/leads/callbacks/${cbId}`)).status, 200);
});

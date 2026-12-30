import test from "node:test";
import assert from "node:assert/strict";
import { deleteAgentSafely, findAgentReferences } from "../src/services/otovoice/agents/agentReferences.js";

const U1 = "u1", U2 = "u2";
const q = (v) => ({ select() { return this; }, lean: async () => v });
const get = (d, k) => k.split(".").reduce((o, p) => (o == null ? o : Array.isArray(o) ? o.map((x) => x?.[p]) : o[p]), d);
const match = (d, f) => Object.entries(f).every(([k, v]) => {
  const val = get(d, k);
  if (v && typeof v === "object" && "$ne" in v) return String(val) !== String(v.$ne);
  if (Array.isArray(val)) return val.map(String).includes(String(v));
  return String(val) === String(v);
});
function coll(docs) {
  return {
    docs,
    find: (f) => q(docs.filter((d) => match(d, f))),
    findOne: (f) => q(docs.find((d) => match(d, f)) || null),
    updateMany: async (f, u) => {
      let n = 0;
      for (const d of docs.filter((x) => match(x, f))) {
        n += 1;
        if (u.$set) Object.assign(d, u.$set);
        if (u.$pull?.handoffTargets) d.handoffTargets = d.handoffTargets.filter((t) => t.agentId !== u.$pull.handoffTargets.agentId);
      }
      return { modifiedCount: n };
    },
    updateOne: async (f, u, opts) => {
      const d = docs.find((x) => match(x, f));
      if (d && opts?.arrayFilters) for (const r of d.numberRoutes) if (String(r.agentId) === String(opts.arrayFilters[0]["r.agentId"])) r.agentId = null;
      return {};
    },
    deleteOne: async (f) => { const i = docs.findIndex((x) => match(x, f)); if (i >= 0) docs.splice(i, 1); return { deletedCount: i >= 0 ? 1 : 0 }; },
  };
}
function world() {
  return {
    Agent: coll([
      { _id: "a1", userId: U1, name: "Riley", handoffTargets: [] },
      { _id: "a2", userId: U1, name: "Max", handoffTargets: [{ agentId: "a1", name: "Riley" }, { agentId: "a3", name: "Nova" }] },
      { _id: "a3", userId: U1, name: "Nova", handoffTargets: [] },
      { _id: "b1", userId: U2, name: "Other tenant", handoffTargets: [{ agentId: "a1", name: "x" }] },
    ]),
    Number: coll([
      { _id: "n1", userId: U1, agentId: "a1", phoneNumber: "+15555550142", status: "active" },
      { _id: "n2", userId: U2, agentId: "a1", phoneNumber: "+15555550999", status: "active" },
    ]),
    Campaign: coll([
      { _id: "c1", userId: U1, agentId: "a3", name: "Q1 follow-ups", status: "running" },
      { _id: "c2", userId: U1, agentId: "a1", name: "Old", status: "completed" },
    ]),
    Integration: coll([{ _id: "i1", userId: U1, numberRoutes: [{ phoneNumber: "+15555550100", agentId: "a1" }, { phoneNumber: "+15555550101", agentId: "a2" }] }]),
  };
}

test("delete is tenant-scoped: another user's agent id is 404 and untouched", async () => {
  const m = world();
  const r = await deleteAgentSafely({ userId: U2, agentId: "a1", models: m });
  assert.equal(r.status, 404);
  assert.equal(m.Agent.docs.length, 4);
});

test("invalid or missing id is 404", async () => {
  const r = await deleteAgentSafely({ userId: U1, agentId: "zzz", models: world(), isValidId: () => false });
  assert.equal(r.status, 404);
});

test("references list numbers, routes, campaigns and handoffs for the owner only", async () => {
  const refs = await findAgentReferences({ userId: U1, agentId: "a1", models: world() });
  assert.deepEqual(refs.numbers.map((n) => n.phoneNumber), ["+15555550142"]);
  assert.deepEqual(refs.routes.map((r) => r.phoneNumber), ["+15555550100"]);
  assert.deepEqual(refs.campaigns.map((c) => [c.name, c.blocking]), [["Old", false]]);
  assert.deepEqual(refs.handoffAgents.map((a) => a.name), ["Max"]);
});

test("delete unassigns the owner's numbers, routes and handoffs, never another tenant's", async () => {
  const m = world();
  const r = await deleteAgentSafely({ userId: U1, agentId: "a1", models: m });
  assert.equal(r.status, 200);
  assert.deepEqual(r.body.unassigned, { numbers: 1, routes: 1, handoffs: 1 });
  assert.equal(m.Agent.docs.some((a) => a._id === "a1"), false);
  assert.equal(m.Number.docs.find((n) => n._id === "n1").agentId, null);
  assert.equal(m.Number.docs.find((n) => n._id === "n2").agentId, "a1");
  assert.equal(m.Integration.docs[0].numberRoutes[0].agentId, null);
  assert.equal(m.Integration.docs[0].numberRoutes[1].agentId, "a2");
  assert.deepEqual(m.Agent.docs.find((a) => a._id === "a2").handoffTargets.map((t) => t.agentId), ["a3"]);
  assert.equal(m.Agent.docs.find((a) => a._id === "b1").handoffTargets.length, 1);
});

test("delete is blocked with 409 while a running or paused campaign uses the agent", async () => {
  const m = world();
  const r = await deleteAgentSafely({ userId: U1, agentId: "a3", models: m });
  assert.equal(r.status, 409);
  assert.equal(r.body.code, "agent_in_use");
  assert.match(r.body.error, /Q1 follow-ups/);
  assert.equal(m.Agent.docs.some((a) => a._id === "a3"), true);
});

test("deleting twice: second call is 404 (idempotent from the UI's view)", async () => {
  const m = world();
  assert.equal((await deleteAgentSafely({ userId: U1, agentId: "a2", models: m })).status, 200);
  assert.equal((await deleteAgentSafely({ userId: U1, agentId: "a2", models: m })).status, 404);
});

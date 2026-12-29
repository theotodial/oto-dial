import test from "node:test";
import assert from "node:assert/strict";
import { sanitizeCustomTools, publicCustomTools, engineToolSchemas, executeCustomTool, decodeHeaders, MASK } from "../src/services/otovoice/tools/customTools.js";
import { handlePhoneAction, __test } from "../src/services/otovoice/phone/telnyxPhone.js";

const base = { name: "check_order", description: "Look up an order by its number", method: "POST", url: "https://api.example.com/orders", parameters: [{ name: "order_id", type: "string", description: "Order number", required: true }], headers: [{ name: "Authorization", value: "Bearer secret-123" }] };

test("custom tools are validated: https only, no private hosts, no reserved or duplicate names", () => {
  assert.match(sanitizeCustomTools([{ ...base, url: "http://api.example.com/x" }]).error, /https/);
  assert.match(sanitizeCustomTools([{ ...base, url: "https://127.0.0.1/x" }]).error, /https/);
  assert.match(sanitizeCustomTools([{ ...base, url: "https://localhost/x" }]).error, /https/);
  assert.match(sanitizeCustomTools([{ ...base, name: "end_call" }]).error, /built-in/);
  assert.match(sanitizeCustomTools([base, base]).error, /Duplicate/);
  assert.match(sanitizeCustomTools([{ ...base, headers: [{ name: "Host", value: "x" }] }]).error, /not allowed/);
  assert.match(sanitizeCustomTools(Array.from({ length: 11 }, (_, i) => ({ ...base, name: "t_" + i }))).error, /At most/);
  const ok = sanitizeCustomTools([base]);
  assert.equal(ok.tools.length, 1);
  assert.ok(ok.tools[0].headersEnc && !ok.tools[0].headersEnc.includes("secret-123"));
  assert.deepEqual(decodeHeaders(ok.tools[0].headersEnc), { Authorization: "Bearer secret-123" });
});

test("header secrets are masked for the browser, kept when the mask comes back, and never reach the engine", () => {
  const saved = sanitizeCustomTools([base]).tools;
  const view = publicCustomTools(saved);
  assert.equal(view[0].headers[0].value, MASK);
  assert.equal(view[0].headersEnc, undefined);
  const again = sanitizeCustomTools([{ ...view[0] }], saved).tools;
  assert.deepEqual(decodeHeaders(again[0].headersEnc), { Authorization: "Bearer secret-123" });
  const eng = engineToolSchemas(saved);
  assert.deepEqual(eng[0].required, ["order_id"]);
  assert.equal(JSON.stringify(eng).includes("api.example.com"), false);
  assert.equal(JSON.stringify(eng).includes("secret"), false);
});

test("POST tools send typed arguments + call context with the stored headers; GET uses the query string", async () => {
  const [tool] = sanitizeCustomTools([{ ...base, parameters: [...base.parameters, { name: "qty", type: "number" }] }]).tools;
  let seen = null;
  const fetchImpl = async (url, init) => { seen = { url, init }; return { status: 200, headers: { get: () => null }, text: async () => JSON.stringify({ status: "shipped" }) }; };
  const out = await executeCustomTool(tool, { order_id: 10422, qty: "2", extra: "dropped" }, { callId: "c1", agentId: "a1", from: "+1415" }, { fetchImpl });
  assert.equal(out.ok, true);
  assert.deepEqual(out.result, { status: "shipped" });
  const body = JSON.parse(seen.init.body);
  assert.deepEqual(body.arguments, { order_id: "10422", qty: 2 });
  assert.equal(body.call.callId, "c1");
  assert.equal(seen.init.headers.Authorization, "Bearer secret-123");
  const [g] = sanitizeCustomTools([{ ...base, method: "GET" }]).tools;
  await executeCustomTool(g, { order_id: "7" }, {}, { fetchImpl });
  assert.equal(seen.url, "https://api.example.com/orders?order_id=7");
  assert.equal(seen.init.body, undefined);
});

test("redirects to private addresses are blocked and failures are reported, not thrown", async () => {
  const [tool] = sanitizeCustomTools([base]).tools;
  const redirect = async () => ({ status: 302, headers: { get: (k) => (k === "location" ? "https://10.0.0.5/admin" : null) }, text: async () => "" });
  const out = await executeCustomTool(tool, { order_id: "1" }, {}, { fetchImpl: redirect });
  assert.equal(out.ok, false);
  assert.equal(out.error, "blocked_url");
  const boom = async () => { throw new Error("ECONNRESET"); };
  assert.equal((await executeCustomTool(tool, {}, {}, { fetchImpl: boom })).error, "request_failed");
});

test("engine custom_tool action runs the agent's tool and logs it on the call", async () => {
  __test.sessions.clear();
  const [tool] = sanitizeCustomTools([base]).tools;
  const s = { token: "t".repeat(64), reportToken: "r".repeat(64), callId: "c1", callControlId: "v3:cc", ourNumber: "+18334932923", agent: { _id: "a1", customTools: [tool] }, hungUp: false };
  __test.sessions.set(s.token, s);
  const res = { body: null, code: 200, status(c) { this.code = c; return this; }, json(b) { this.body = b; return this; }, end() { return this; } };
  const deps = { config: { apiKey: "k" }, executeTool: async (t, args) => ({ ok: true, status: 200, ms: 40, args, result: { status: "shipped" } }) };
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "custom_tool", tool: "check_order", args: { order_id: "1" } } }, res, deps);
  assert.deepEqual(res.body.result, { status: "shipped" });
  assert.equal(s.toolCalls[0].name, "check_order");
  const r2 = { ...res, body: null };
  await handlePhoneAction({ socket: { remoteAddress: "127.0.0.1" }, headers: {}, body: { sessionId: "c1", token: "r".repeat(64), action: "custom_tool", tool: "nope" } }, r2, deps);
  assert.equal(r2.body.error, "unknown_tool");
  __test.sessions.clear();
});

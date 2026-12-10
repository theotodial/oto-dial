import test from "node:test";
import assert from "node:assert/strict";
import http from "node:http";
import express from "express";
import jwt from "jsonwebtoken";
import SupportTicket from "../src/models/SupportTicket.js";
import User from "../src/models/User.js";
import publicContactRoutes from "../src/routes/publicContactRoutes.js";

const created = [];
SupportTicket.create = async (doc) => {
  created.push(doc);
  return { _id: "507f1f77bcf86cd799439011", ...doc };
};
User.findById = () => ({ select: () => ({ lean: async () => null }) });

const app = express();
app.use(express.json());
app.use("/api/contact", publicContactRoutes);
const server = http.createServer(app);
await new Promise((r) => server.listen(0, r));
const base = `http://127.0.0.1:${server.address().port}`;

async function post(body, headers = {}) {
  const r = await fetch(`${base}/api/contact`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });
  return { status: r.status, json: await r.json() };
}

const form = {
  businessCategory: "Retail",
  name: "Test Person",
  email: "Test@Example.com",
  phone: "+1 206 555 0100",
  businessDescription: "A shop",
  serviceRequest: "Need a number",
  isUrgent: false,
};

test("public contact: `phone` payload (web form) creates a support ticket", async () => {
  created.length = 0;
  const r = await post(form);
  assert.equal(r.status, 201);
  assert.equal(r.json.success, true);
  assert.equal(created.length, 1);
  assert.equal(created[0].phone, "+1 206 555 0100");
  assert.equal(created[0].email, "test@example.com");
  assert.equal(created[0].serviceRequest, "Need a number");
  assert.match(created[0].message, /Need a number/);
  assert.equal(created[0].user, null);
});

test("public contact: `phoneNumber` alias is accepted", async () => {
  created.length = 0;
  const { phone, ...rest } = form;
  const r = await post({ ...rest, phoneNumber: phone });
  assert.equal(r.status, 201);
  assert.equal(created[0].phone, phone);
});

test("public contact: urgent flag sets urgent priority", async () => {
  created.length = 0;
  await post({ ...form, isUrgent: true });
  assert.equal(created[0].priority, "urgent");
});

test("public contact: missing/invalid email or name -> 400, nothing stored", async () => {
  created.length = 0;
  assert.equal((await post({ ...form, email: "nope" })).status, 400);
  assert.equal((await post({ ...form, name: "" })).status, 400);
  assert.equal((await post({ ...form, serviceRequest: "", businessDescription: "" })).status, 400);
  assert.equal(created.length, 0);
});

test("public contact: honeypot silently drops bot submissions", async () => {
  created.length = 0;
  const r = await post({ ...form, website: "http://spam" });
  assert.equal(r.status, 201);
  assert.equal(created.length, 0);
});

test("public contact: invalid bearer token is ignored (still public)", async () => {
  created.length = 0;
  const tok = jwt.sign({ userId: "507f1f77bcf86cd799439012" }, "wrong");
  const r = await post(form, { authorization: `Bearer ${tok}` });
  assert.equal(r.status, 201);
});

test.after(() => server.close());

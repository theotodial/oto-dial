/**
 * WA-004: /api/contact must serve the public ContactRequest form,
 * not unauthenticated CRM contactRoutes.
 */
import assert from "node:assert/strict";
import { describe, test, mock, afterEach } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_SRC = join(__dirname, "../index.js");
const PUBLIC_ROUTE_SRC = join(__dirname, "../src/routes/publicContactRoutes.js");
const CONTACT_PAGE_SRC = join(
  __dirname,
  "../../frontend/src/pages/Contact.jsx"
);

describe("WA-004 public /api/contact mount", () => {
  afterEach(() => {
    mock.restoreAll();
  });

  test("source: index mounts publicContactRoutes at /api/contact", () => {
    const src = readFileSync(INDEX_SRC, "utf8");
    assert.match(src, /import publicContactRoutes from "\.\/src\/routes\/publicContactRoutes\.js"/);
    assert.match(src, /app\.use\("\/api\/contact", publicContactRoutes\)/);
    // CRM must remain authenticated on the plural path only.
    assert.match(
      src,
      /app\.use\("\/api\/contacts", authenticateUser, contactRoutes\)/
    );
    // Must not remount CRM contactRoutes on the singular public path.
    assert.doesNotMatch(
      src,
      /app\.use\("\/api\/contact",\s*contactRoutes\)/
    );
  });

  test("source: public route persists ContactRequest, not CRM Contact", () => {
    const src = readFileSync(PUBLIC_ROUTE_SRC, "utf8");
    assert.match(src, /ContactRequest/);
    assert.match(src, /createRateLimiter/);
    assert.doesNotMatch(src, /from "\.\.\/models\/Contact\.js"/);
    assert.doesNotMatch(src, /req\.user/);
  });

  test("source: marketing Contact page posts /api/contact", () => {
    const src = readFileSync(CONTACT_PAGE_SRC, "utf8");
    assert.match(src, /API\.post\('\/api\/contact'/);
    assert.match(src, /businessCategory/);
    assert.match(src, /serviceRequest/);
  });

  test("POST / rejects missing name/email before persistence", async () => {
    const mod = await import("../src/routes/publicContactRoutes.js");
    const layer = mod.default.stack.find(
      (l) => l?.route?.path === "/" && l.route.methods?.post
    );
    assert.ok(layer, "POST / route missing");
    // stack: [rateLimit, handler]
    const handler = layer.route.stack[layer.route.stack.length - 1]?.handle;
    assert.equal(typeof handler, "function");

    let statusCode = null;
    let body = null;
    const req = {
      body: { businessDescription: "hello" },
      ip: "127.0.0.1",
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
      setHeader() {
        return this;
      },
    };

    await handler(req, res);
    assert.equal(statusCode, 400);
    assert.equal(body?.success, false);
    assert.match(String(body?.error || ""), /Name and email/i);
  });

  test("POST / creates ContactRequest and returns 201", async () => {
    const ContactRequest = (await import("../src/models/ContactRequest.js"))
      .default;
    const createdId = "507f1f77bcf86cd799439099";
    const createMock = mock.method(ContactRequest, "create", async (doc) => ({
      _id: createdId,
      ...doc,
    }));

    const mod = await import("../src/routes/publicContactRoutes.js");
    const layer = mod.default.stack.find(
      (l) => l?.route?.path === "/" && l.route.methods?.post
    );
    const handler = layer.route.stack[layer.route.stack.length - 1]?.handle;

    let statusCode = null;
    let body = null;
    const req = {
      body: {
        name: "Ada Lovelace",
        email: "ada@example.com",
        phone: "+15551212",
        businessCategory: "Telecom",
        businessDescription: "Need numbers",
        serviceRequest: "Virtual DID",
        isUrgent: true,
      },
      ip: "127.0.0.1",
    };
    const res = {
      status(code) {
        statusCode = code;
        return this;
      },
      json(payload) {
        body = payload;
        return this;
      },
      setHeader() {
        return this;
      },
    };

    await handler(req, res);
    assert.equal(statusCode, 201);
    assert.equal(body?.success, true);
    assert.equal(String(body?.id), createdId);
    assert.equal(createMock.mock.callCount(), 1);
    const persisted = createMock.mock.calls[0].arguments[0];
    assert.equal(persisted.name, "Ada Lovelace");
    assert.equal(persisted.email, "ada@example.com");
    assert.equal(persisted.isUrgent, true);
  });
});

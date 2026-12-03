/**
 * WA-005: /api/contacts/import must exist on authenticated CRM contactRoutes
 * (Contact model), matching Recents device-import UI.
 */
import assert from "node:assert/strict";
import { describe, test } from "node:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const __dirname = dirname(fileURLToPath(import.meta.url));
const INDEX_SRC = join(__dirname, "../index.js");
const CONTACT_ROUTES_SRC = join(__dirname, "../src/routes/contactRoutes.js");
const RECENTS_SRC = join(__dirname, "../../frontend/src/pages/Recents.jsx");

describe("WA-005 contacts import mount", () => {
  test("source: Recents posts /api/contacts/import", () => {
    const src = readFileSync(RECENTS_SRC, "utf8");
    assert.match(src, /API\.post\('\/api\/contacts\/import'/);
  });

  test("source: contactRoutes implements POST /import on Contact model", () => {
    const src = readFileSync(CONTACT_ROUTES_SRC, "utf8");
    assert.match(src, /WA-005/);
    assert.match(src, /router\.post\("\/import"/);
    assert.match(src, /Contact\.create/);
    assert.match(src, /userId:\s*req\.user\._id|userId = req\.user\._id/);
    assert.doesNotMatch(src, /from ["'].*UserContact/);
  });

  test("source: index does not mount orphan userContactRoutes", () => {
    const src = readFileSync(INDEX_SRC, "utf8");
    assert.doesNotMatch(src, /app\.use\([^\n]*userContactRoutes/);
    assert.match(
      src,
      /app\.use\("\/api\/contacts", authenticateUser, contactRoutes\)/
    );
  });

  test("POST /import handler rejects empty list before DB", async () => {
    const mod = await import("../src/routes/contactRoutes.js");
    const layer = mod.default.stack.find(
      (l) => l?.route?.path === "/import" && l.route.methods?.post
    );
    assert.ok(layer, "POST /import missing on contactRoutes");
    const handler = layer.route.stack[0]?.handle;
    assert.equal(typeof handler, "function");

    let statusCode = null;
    let body = null;
    const req = {
      user: { _id: "507f1f77bcf86cd799439011" },
      body: { contacts: [] },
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
    };

    await handler(req, res);
    assert.equal(statusCode, 400);
    assert.equal(body?.success, false);
    assert.match(String(body?.error || ""), /contacts array required/i);
  });
});

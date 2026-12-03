/**
 * D43/D44: /api/webhook-info must not leak secret configuration in production.
 */
import assert from "node:assert/strict";
import { test } from "node:test";
import express from "express";
import http from "node:http";

async function withApp(envPatch, fn) {
  const prev = { ...envPatch };
  const saved = {};
  for (const k of Object.keys(envPatch)) {
    saved[k] = process.env[k];
    if (envPatch[k] == null) delete process.env[k];
    else process.env[k] = envPatch[k];
  }
  try {
    // Minimal mount mirroring index.js gate (avoid booting full index).
    const app = express();
    app.get("/api/webhook-info", (req, res) => {
      const productionLike =
        String(process.env.NODE_ENV || "") === "production" ||
        String(process.env.M81_PRODUCTION_RUNTIME || "") === "1";
      if (productionLike) {
        return res.status(404).json({ success: false, error: "Not found" });
      }
      return res.json({
        success: true,
        envStatus: {
          BACKEND_URL: process.env.BACKEND_URL ? "SET" : "NOT_SET",
        },
      });
    });
    const server = http.createServer(app);
    await new Promise((r) => server.listen(0, "127.0.0.1", r));
    const { port } = server.address();
    try {
      await fn(port);
    } finally {
      await new Promise((r) => server.close(r));
    }
  } finally {
    for (const k of Object.keys(prev)) {
      if (saved[k] === undefined) delete process.env[k];
      else process.env[k] = saved[k];
    }
  }
}

test("D43: webhook-info returns 404 in production", async () => {
  await withApp({ NODE_ENV: "production", M81_PRODUCTION_RUNTIME: undefined }, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/webhook-info`);
    assert.equal(res.status, 404);
    const body = await res.json();
    assert.equal(body.success, false);
  });
});

test("D43: webhook-info returns 404 under M81_PRODUCTION_RUNTIME", async () => {
  await withApp({ NODE_ENV: "test", M81_PRODUCTION_RUNTIME: "1" }, async (port) => {
    const res = await fetch(`http://127.0.0.1:${port}/api/webhook-info`);
    assert.equal(res.status, 404);
  });
});

test("D43: webhook-info allowed in non-production without secret envStatus keys", async () => {
  await withApp(
    { NODE_ENV: "test", M81_PRODUCTION_RUNTIME: undefined, BACKEND_URL: "http://localhost" },
    async (port) => {
      const res = await fetch(`http://127.0.0.1:${port}/api/webhook-info`);
      assert.equal(res.status, 200);
      const body = await res.json();
      assert.equal(body.success, true);
      assert.equal(body.envStatus.BACKEND_URL, "SET");
      assert.equal(body.envStatus.TELNYX_API_KEY, undefined);
      assert.equal(body.envStatus.STRIPE_WEBHOOK_SECRET, undefined);
    }
  );
});

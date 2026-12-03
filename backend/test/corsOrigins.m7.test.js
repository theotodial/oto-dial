/**
 * M7: exact-origin CORS allowlist — unit + Express middleware integration.
 */
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import express from "express";
import cors from "cors";
import http from "node:http";

import {
  CORS_CREDENTIALS_ENABLED,
  CORS_DEV_DEFAULT_ORIGINS,
  assertCorsConfigForEnvironment,
  createCorsOriginDelegate,
  getSharedCorsOptions,
  isOriginAllowed,
  normalizeConfiguredOrigin,
  normalizeRequestOrigin,
  parseCorsAllowedOriginsCsv,
  resolveCorsAllowedOrigins,
} from "../src/utils/corsOrigins.js";

const __dirname = dirname(fileURLToPath(import.meta.url));

test("M7 normalizeConfiguredOrigin: exact origin only", () => {
  assert.equal(normalizeConfiguredOrigin("https://otodial.com"), "https://otodial.com");
  assert.equal(normalizeConfiguredOrigin("https://otodial.com/"), "https://otodial.com");
  assert.equal(normalizeConfiguredOrigin("https://otodial.com/app"), null);
  assert.equal(normalizeConfiguredOrigin("https://otodial.com?x=1"), null);
  assert.equal(normalizeConfiguredOrigin("not-a-url"), null);
  assert.equal(normalizeConfiguredOrigin("ftp://otodial.com"), null);
});

test("M7 normalizeRequestOrigin rejects path-bearing / malformed Origin", () => {
  assert.equal(normalizeRequestOrigin("https://otodial.com"), "https://otodial.com");
  assert.equal(normalizeRequestOrigin("https://otodial.com/"), null);
  assert.equal(normalizeRequestOrigin("https://evil.test"), "https://evil.test");
  assert.equal(normalizeRequestOrigin("totally-bogus"), null);
  assert.equal(normalizeRequestOrigin(""), null);
});

test("M7 allowlist: scheme and port mismatch; no substring match", () => {
  const env = {
    NODE_ENV: "production",
    CORS_ALLOWED_ORIGINS: "https://otodial.com",
    FRONTEND_URL: "",
    APP_URL: "",
  };
  assert.equal(isOriginAllowed("https://otodial.com", env), true);
  assert.equal(isOriginAllowed("http://otodial.com", env), false);
  assert.equal(isOriginAllowed("https://evil.otodial.com", env), false);
  assert.equal(isOriginAllowed("https://otodial.com.evil.test", env), false);
  assert.equal(isOriginAllowed("https://otodial.com:8443", env), false);
});

test("M7 resolveCorsAllowedOrigins: FRONTEND_URL + CORS_ALLOWED_ORIGINS; no prod localhost", () => {
  const prod = resolveCorsAllowedOrigins({
    NODE_ENV: "production",
    FRONTEND_URL: "https://otodial.com",
    APP_URL: "https://otodial.com",
    CORS_ALLOWED_ORIGINS: "https://www.otodial.com",
  });
  assert.ok(prod.includes("https://otodial.com"));
  assert.ok(prod.includes("https://www.otodial.com"));
  assert.equal(prod.some((o) => o.includes("localhost")), false);

  const dev = resolveCorsAllowedOrigins({
    NODE_ENV: "development",
    FRONTEND_URL: "https://otodial.com",
  });
  for (const o of CORS_DEV_DEFAULT_ORIGINS) {
    assert.ok(dev.includes(o));
  }
});

test("M7 assertCorsConfigForEnvironment: production missing/invalid fails", () => {
  assert.throws(
    () =>
      assertCorsConfigForEnvironment({
        NODE_ENV: "production",
        CORS_ALLOWED_ORIGINS: "",
        FRONTEND_URL: "",
        APP_URL: "",
      }),
    /at least one allowed origin/
  );
  assert.throws(
    () =>
      assertCorsConfigForEnvironment({
        NODE_ENV: "production",
        CORS_ALLOWED_ORIGINS: "http://localhost:3000",
        FRONTEND_URL: "",
        APP_URL: "",
      }),
    /https:\/\//
  );
  const ok = assertCorsConfigForEnvironment({
    NODE_ENV: "production",
    FRONTEND_URL: "https://otodial.com",
  });
  assert.equal(ok.ok, true);
});

test("M7 createCorsOriginDelegate: missing Origin allowed; untrusted denied", async () => {
  const env = {
    NODE_ENV: "production",
    FRONTEND_URL: "https://otodial.com",
  };
  const delegate = createCorsOriginDelegate(env);
  const ask = (origin) =>
    new Promise((resolve) => {
      delegate(origin, (err, allowed) => resolve({ err, allowed }));
    });

  assert.deepEqual(await ask(undefined), { err: null, allowed: true });
  assert.deepEqual(await ask(""), { err: null, allowed: true });
  assert.deepEqual(await ask("https://otodial.com"), { err: null, allowed: true });
  assert.deepEqual(await ask("https://evil.test"), { err: null, allowed: false });
  assert.deepEqual(await ask("https://otodial.com.evil.test"), {
    err: null,
    allowed: false,
  });
});

test("M7 credentials disabled to match Bearer localStorage auth model", () => {
  assert.equal(CORS_CREDENTIALS_ENABLED, false);
  const opts = getSharedCorsOptions({
    NODE_ENV: "production",
    FRONTEND_URL: "https://otodial.com",
  });
  assert.equal(opts.credentials, false);
});

test("M7 Express middleware: allowed vs untrusted Origin; no reflection of evil", async () => {
  const env = {
    NODE_ENV: "production",
    FRONTEND_URL: "https://otodial.com",
  };
  const app = express();
  app.use(cors(getSharedCorsOptions(env)));
  app.get("/api/ping", (_req, res) => res.json({ ok: true }));

  const server = http.createServer(app);
  await new Promise((r) => server.listen(0, "127.0.0.1", r));
  const { port } = server.address();

  try {
    const allowed = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      headers: { Origin: "https://otodial.com" },
    });
    assert.equal(allowed.status, 200);
    assert.equal(
      allowed.headers.get("access-control-allow-origin"),
      "https://otodial.com"
    );
    assert.equal(allowed.headers.get("access-control-allow-credentials"), null);

    const evil = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      headers: { Origin: "https://evil.test" },
    });
    assert.equal(evil.status, 200);
    assert.equal(evil.headers.get("access-control-allow-origin"), null);

    const noOrigin = await fetch(`http://127.0.0.1:${port}/api/ping`);
    assert.equal(noOrigin.status, 200);

    const preflightOk = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://otodial.com",
        "Access-Control-Request-Method": "GET",
      },
    });
    assert.ok(preflightOk.status === 204 || preflightOk.status === 200);
    assert.equal(
      preflightOk.headers.get("access-control-allow-origin"),
      "https://otodial.com"
    );

    const preflightBad = await fetch(`http://127.0.0.1:${port}/api/ping`, {
      method: "OPTIONS",
      headers: {
        Origin: "https://evil.test",
        "Access-Control-Request-Method": "GET",
      },
    });
    assert.equal(preflightBad.headers.get("access-control-allow-origin"), null);
  } finally {
    await new Promise((r) => server.close(r));
  }
});

test("M7 source: Express and Socket.IO share getSharedCorsOptions; no origin:true", () => {
  const indexSrc = readFileSync(join(__dirname, "../index.js"), "utf8");
  assert.match(indexSrc, /getSharedCorsOptions/);
  assert.match(indexSrc, /cors:\s*sharedCors/);
  assert.match(indexSrc, /app\.use\(cors\(sharedCors\)\)/);
  assert.equal(/cors\(\{\s*origin:\s*true/.test(indexSrc), false);
  assert.equal(/origin:\s*true,\s*credentials:\s*true/.test(indexSrc), false);

  const helper = readFileSync(join(__dirname, "../src/utils/corsOrigins.js"), "utf8");
  assert.match(helper, /getSharedCorsOptions/);
  assert.match(helper, /createCorsOriginDelegate/);
});

test("M7 parseCorsAllowedOriginsCsv skips malformed entries", () => {
  assert.deepEqual(
    parseCorsAllowedOriginsCsv("https://otodial.com, not-valid, https://www.otodial.com/path"),
    ["https://otodial.com"]
  );
});

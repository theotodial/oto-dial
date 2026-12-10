import test from "node:test";
import assert from "node:assert/strict";
import crypto from "node:crypto";

process.env.JWT_SECRET = process.env.JWT_SECRET || "test-secret";
const mod = await import("../src/routes/auth.js");
const router = mod.default;
const { issueMobileOAuthCode, mobileOAuthCodes } = mod.__mobileOAuthTest();

function exchangeHandler() {
  const layer = router.stack.find((l) => l.route?.path === "/google/mobile/exchange" && l.route.methods.post);
  assert.ok(layer, "exchange route registered");
  return layer.route.stack[layer.route.stack.length - 1].handle;
}

function call(handler, body) {
  return new Promise((resolve) => {
    const res = {
      statusCode: 200,
      status(c) { this.statusCode = c; return this; },
      json(j) { resolve({ status: this.statusCode, body: j }); return this; },
    };
    handler({ body }, res);
  });
}

test("mobile Google exchange rejects wrong verifier and unknown codes", async () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const code = issueMobileOAuthCode({ token: "jwt", userId: "000000000000000000000000", challenge });
  const h = exchangeHandler();
  const bad = await call(h, { code, verifier: "wrong-verifier-wrong-verifier-wrong-verifier" });
  assert.equal(bad.status, 400);
  assert.ok(mobileOAuthCodes.has(code), "failed verifier does not burn the code");
  const unknown = await call(h, { code: "nope", verifier });
  assert.equal(unknown.status, 400);
});

test("mobile Google codes expire", async () => {
  const verifier = crypto.randomBytes(32).toString("base64url");
  const challenge = crypto.createHash("sha256").update(verifier).digest("base64url");
  const code = issueMobileOAuthCode({ token: "jwt", userId: "000000000000000000000000", challenge });
  mobileOAuthCodes.get(code).exp = Date.now() - 1;
  const r = await call(exchangeHandler(), { code, verifier });
  assert.equal(r.status, 400);
  assert.equal(mobileOAuthCodes.has(code), false);
});

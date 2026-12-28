import test from "node:test";
import assert from "node:assert/strict";
import { isBlockedIp, checkUrlShape, assertPublicUrl, safeFetch } from "../src/services/otovoice/utils/safeUrl.js";
import { isSafeTimezone, isLoopbackPeer } from "../src/services/otovoice/audio/fsBridge.js";
import { fetchUrlText } from "../src/services/otovoice/knowledge/index.js";
import { deliverWebhookWithRetries } from "../src/services/otovoice/webhooks/dispatcher.js";

const publicLookup = async () => [{ address: "93.184.216.34", family: 4 }];

test("SSRF guard blocks loopback, private, metadata, mapped and numeric hosts", async () => {
  for (const ip of ["127.0.0.1", "10.1.2.3", "172.20.0.1", "192.168.1.1", "169.254.169.254", "100.64.0.1", "0.0.0.0", "::1", "fd00::1", "fe80::1", "::ffff:127.0.0.1"]) {
    assert.equal(isBlockedIp(ip), true, ip);
  }
  assert.equal(isBlockedIp("93.184.216.34"), false);
  for (const u of ["http://localhost:5000", "http://0x7f.1/", "http://2130706433/", "ftp://example.com", "https://u:p@example.com", "http://[::ffff:127.0.0.1]/", "http://metadata.internal/"]) {
    assert.equal(checkUrlShape(u), null, u);
  }
  assert.ok(checkUrlShape("https://cafe.be/menu"));
  await assert.rejects(assertPublicUrl("https://rebind.example", { lookup: async () => [{ address: "127.0.0.1", family: 4 }] }));
  await assert.rejects(assertPublicUrl("https://mixed.example", { lookup: async () => [{ address: "93.184.216.34", family: 4 }, { address: "10.0.0.2", family: 4 }] }));
  assert.ok(await assertPublicUrl("https://example.com/x", { lookup: publicLookup }));
});

test("safeFetch re-validates redirects and refuses internal hops", async () => {
  const fetchImpl = async (url) => url.includes("start")
    ? { status: 302, headers: { get: () => "http://127.0.0.1:8765/health" } }
    : { status: 200, ok: true, headers: { get: () => null } };
  await assert.rejects(safeFetch("https://example.com/start", {}, { fetchImpl, lookup: publicLookup }));
});

test("KB URL ingestion refuses private targets", async () => {
  await assert.rejects(fetchUrlText("http://127.0.0.1:8765/health", async () => ({ ok: true })));
  await assert.rejects(fetchUrlText("http://[::1]/", async () => ({ ok: true })));
});

test("webhook delivery never posts to internal addresses", async () => {
  let called = 0;
  const out = await deliverWebhookWithRetries({
    userId: "u1", url: "http://127.0.0.1:8021/", payload: { a: 1 }, maxRetries: 0, DeliveryModel: null,
    fetchImpl: async () => { called += 1; return { ok: true, status: 200 }; },
  });
  assert.equal(called, 0);
  assert.equal(out.status, "failed");
});

test("ESL originate inputs: timezone allow-list and loopback-only bridge", () => {
  assert.equal(isSafeTimezone("America/New_York"), true);
  assert.equal(isSafeTimezone("America/New_York,api_on_answer=system"), false);
  assert.equal(isSafeTimezone("Etc/GMT+5"), true);
  assert.equal(isSafeTimezone("x}bgapi"), false);
  assert.equal(isLoopbackPeer({ socket: { remoteAddress: "127.0.0.1" }, headers: {} }), true);
  assert.equal(isLoopbackPeer({ socket: { remoteAddress: "127.0.0.1" }, headers: { "x-forwarded-for": "1.2.3.4" } }), false);
  assert.equal(isLoopbackPeer({ socket: { remoteAddress: "203.0.113.9" }, headers: {} }), false);
});

import test from "node:test";
import assert from "node:assert/strict";
import {
  groqEnvKeys,
  groqKeyPool,
  groqKeyCandidates,
  markGroqKeyLimited,
  groqFetchWithRotation,
  parseGroqRetryMs,
  _resetGroqKeyCooldowns,
} from "../src/services/otovoice/providers/groqKeys.js";

const NAMES = ["GROQ_API_KEY", "GROQ_API_KEY_2", "GROQ_API_KEY_3"];

function withKeys(values, fn) {
  const saved = NAMES.map((n) => process.env[n]);
  NAMES.forEach((n, i) => {
    if (values[i] === undefined) delete process.env[n];
    else process.env[n] = values[i];
  });
  _resetGroqKeyCooldowns();
  const origWarn = console.warn;
  console.warn = () => {};
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      console.warn = origWarn;
      NAMES.forEach((n, i) => (saved[i] === undefined ? delete process.env[n] : (process.env[n] = saved[i])));
      _resetGroqKeyCooldowns();
    });
}

const resp = (status, body = "{}") => new Response(body, { status });

test("groq key pool keeps GROQ_API_KEY first and dedupes backups", () =>
  withKeys(["k1", "k2", "k1"], () => {
    assert.deepEqual(groqEnvKeys().map((k) => k.name), ["GROQ_API_KEY", "GROQ_API_KEY_2"]);
  }));

test("a BYOK key that isn't ours is used alone", () =>
  withKeys(["k1", "k2", "k3"], () => {
    assert.deepEqual(groqKeyPool("custom").map((k) => k.name), ["BYOK"]);
    assert.equal(groqKeyPool("k1").length, 3);
  }));

test("429 rotates to the next key and cools the limited key per model", () =>
  withKeys(["k1", "k2", "k3"], async () => {
    const used = [];
    const res = await groqFetchWithRotation(
      async (key) => {
        used.push(key);
        return key === "k1" ? resp(429, '{"error":{"message":"Rate limit reached. Please try again in 1m30s."}}') : resp(200);
      },
      { model: "openai/gpt-oss-20b" },
    );
    assert.equal(res.status, 200);
    assert.deepEqual(used, ["k1", "k2"]);
    assert.deepEqual(groqKeyCandidates(undefined, "openai/gpt-oss-20b").map((k) => k.name), ["GROQ_API_KEY_2", "GROQ_API_KEY_3"]);
    assert.equal(groqKeyCandidates(undefined, "openai/gpt-oss-120b").length, 3, "cooldown is per model");
  }));

test("when every key is limited the last 429 is returned (caller then falls back to another model)", () =>
  withKeys(["k1", "k2", "k3"], async () => {
    let calls = 0;
    const res = await groqFetchWithRotation(async () => (calls++, resp(429)), { model: "m" });
    assert.equal(res.status, 429);
    assert.equal(calls, 3);
    assert.equal(groqKeyCandidates(undefined, "m").length, 0);
  }));

test("cooldown is short and bounded", () =>
  withKeys(["k1"], () => {
    assert.equal(parseGroqRetryMs("try again in 2m3.5s"), 123500);
    assert.equal(markGroqKeyLimited("GROQ_API_KEY", "m", 10), 5000);
    assert.equal(markGroqKeyLimited("GROQ_API_KEY", "m", 99999999), 3600000);
  }));

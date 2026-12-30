import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

import { maskSecrets } from "../src/services/otovoice/utils/maskSecrets.js";
import { getVoiceCatalog, isKnownVoice, mapVoiceToDeepgram, providerForVoice, synthesizeStream } from "../src/services/otovoice/providers/tts/index.js";
import { CARTESIA_VOICES, cartesiaFallbackVoice, normalizeEmotion } from "../src/services/otovoice/providers/tts/cartesia.js";
import { buildEngineSessionConfig, resolveEngineTts, DEFAULT_ENGINE_LLM_MODEL } from "../src/services/otovoice/engine/engineProxy.js";
import OtoVoiceAgent from "../src/models/otovoice/OtoVoiceAgent.js";

const root = fileURLToPath(new URL("../..", import.meta.url));
const read = (p) => readFileSync(root + p, "utf8");

function withEnv(vars, fn) {
  const saved = {};
  for (const k of Object.keys(vars)) {
    saved[k] = process.env[k];
    if (vars[k] === undefined) delete process.env[k];
    else process.env[k] = vars[k];
  }
  const restore = () => {
    for (const [k, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  };
  try {
    const out = fn();
    if (out && typeof out.then === "function") return out.finally(restore);
    restore();
    return out;
  } catch (err) {
    restore();
    throw err;
  }
}

describe("OTO Voice soul fixes: 120b default, short turns, barge-in, Cartesia, key masking", () => {
  it("masks key values and key shapes in log text", () => {
    withEnv({ DEEPGRAM_API_KEY: "0123456789abcdef0123456789abcdef01234567" }, () => {
      // the mask caches env for 30 s; a fresh value appears through the exact-shape rules or after rescan
      const out = maskSecrets("deepgram failed: Token 0123456789abcdef0123456789abcdef01234567 groq gsk_abcdefghijklmnop cartesia sk_car_abcdefghijkl");
      assert.doesNotMatch(out, /0123456789abcdef0123456789abcdef01234567/);
      assert.doesNotMatch(out, /gsk_abcdefghijklmnop/);
      assert.doesNotMatch(out, /sk_car_abcdefghijkl/);
    });
    assert.equal(maskSecrets("plain log line"), "plain log line");
  });

  it("installs the console mask first thing in backend startup", () => {
    const idx = read("backend/index.js").split("\n");
    assert.match(idx[1], /loadEnv/);
    assert.match(idx[2], /installConsoleMask/);
  });

  it("lists Cartesia Sonic voices only when CARTESIA_API_KEY is set", () => {
    withEnv({ CARTESIA_API_KEY: undefined }, () => {
      assert.ok(!getVoiceCatalog().some((v) => v.provider === "cartesia"));
    });
    withEnv({ CARTESIA_API_KEY: "test-cartesia-key-not-real" }, () => {
      const cat = getVoiceCatalog();
      const c = cat.filter((v) => v.provider === "cartesia");
      assert.equal(c.length, CARTESIA_VOICES.length);
      assert.ok(c.every((v) => v.id.startsWith("cartesia:") && v.fallbackVoice.startsWith("aura-2-")));
      assert.equal(cat[0].provider, "deepgram", "Aura-2 stays first / default");
    });
    assert.ok(isKnownVoice(CARTESIA_VOICES[0].id));
  });

  it("phone / legacy paths speak a Cartesia voice through its Aura-2 stand-in", () => {
    const id = CARTESIA_VOICES[0].id;
    assert.equal(mapVoiceToDeepgram(id), cartesiaFallbackVoice(id));
    assert.equal(providerForVoice(id), "deepgram");
    assert.equal(normalizeEmotion("SYMPATHETIC"), "sympathetic");
    assert.equal(normalizeEmotion("warm-ish"), "auto");
  });

  it("voice preview without a Cartesia key falls back to Aura-2 instead of failing", async () => {
    await withEnv({ CARTESIA_API_KEY: undefined, DEEPGRAM_API_KEY: undefined }, async () => {
      const res = await synthesizeStream("Hi there.", CARTESIA_VOICES[0].id, { allowCartesia: true, encoding: "mp3" }).catch((e) => ({ error: e }));
      assert.ok(!res.error, "never throws");
      assert.notEqual(res.provider, "cartesia");
    });
  });

  it("engine config: gpt-oss-120b default, agent override, Cartesia only with a key", () => {
    const agent = { name: "Helena", voice: "aura-2-helena-en", firstMessage: "Hi!" };
    const cfg = buildEngineSessionConfig({ agent });
    assert.equal(cfg.llmModel, "openai/gpt-oss-120b");
    assert.equal(DEFAULT_ENGINE_LLM_MODEL, "openai/gpt-oss-120b");
    assert.equal(cfg.ttsProvider, "deepgram");
    assert.equal(buildEngineSessionConfig({ agent: { ...agent, llmModel: "openai/gpt-oss-20b" } }).llmModel, "openai/gpt-oss-20b");
    assert.equal(buildEngineSessionConfig({ agent: { ...agent, llmModel: "gpt-4o" } }).llmModel, "openai/gpt-oss-120b");
    const cart = { ...agent, voice: CARTESIA_VOICES[1].id, voiceEmotion: "sympathetic" };
    withEnv({ CARTESIA_API_KEY: undefined }, () => {
      const t = resolveEngineTts(cart);
      assert.equal(t.ttsProvider, "deepgram");
      assert.equal(t.voiceId, CARTESIA_VOICES[1].fallbackVoice);
    });
    withEnv({ CARTESIA_API_KEY: "test-cartesia-key-not-real" }, () => {
      const t = resolveEngineTts(cart);
      assert.equal(t.ttsProvider, "cartesia");
      assert.equal(t.cartesiaVoiceId, CARTESIA_VOICES[1].uuid);
      assert.equal(t.voiceEmotion, "sympathetic");
      assert.ok(t.fallbackVoice.startsWith("aura-2-"));
      const viaConnectors = resolveEngineTts(agent, { providers: { tts: { provider: "cartesia" } } });
      assert.equal(viaConnectors.ttsProvider, "cartesia");
      assert.equal(viaConnectors.fallbackVoice, "aura-2-helena-en");
    });
  });

  it("agent schema defaults the live model to 120b and validates emotion", () => {
    const a = new OtoVoiceAgent({ userId: "000000000000000000000000", name: "x" });
    assert.equal(a.llmModel, "openai/gpt-oss-120b");
    assert.equal(a.voiceEmotion, "auto");
    const bad = new OtoVoiceAgent({ userId: "000000000000000000000000", name: "x", llmModel: "gpt-4o" });
    assert.ok(bad.validateSync()?.errors?.llmModel);
  });

  it("engine: fast 20b live default (agent's 120b as first fallback), 32-token spoken ceiling, hedged start, smart-turn pause capped, barge-in flush log", () => {
    const py = read("otovoice-engine/engine.py");
    // 8638be6 moved the live engine to gpt-oss-20b (lower first-token latency); an agent that picks 120b gets it as the first fallback.
    assert.match(py, /OTOVOICE_ENGINE_LLM_MODEL", "openai\/gpt-oss-20b"/);
    assert.match(py, /PREFER_FAST_MODEL = os\.getenv\("OTOVOICE_ENGINE_PREFER_FAST", "1"\) != "0"/);
    assert.match(py, /OTOVOICE_ENGINE_LLM_FALLBACKS", "openai\/gpt-oss-20b/);
    assert.match(py, /OTOVOICE_ENGINE_MAX_TOKENS", "32"/);
    assert.match(py, /max_retries=0/);
    assert.match(py, /LLM_HEDGE_SECS/);
    assert.match(py, /SmartTurnParams\(stop_secs=TURN_MAX_PAUSE\)/);
    assert.match(py, /\[BargeIn\] aborted=true flushedChunks=/);
    assert.match(py, /CartesiaTTSService/);
    assert.match(py, /class TTSFailover/);
    assert.match(py, /secret_mask\.install\(\)/);
    assert.match(read("otovoice-engine/requirements.txt"), /cartesia/);
  });

  it("barge-in is server side over WebRTC: the engine flushes its track and reports clear_audio", () => {
    const py = read("otovoice-engine/engine.py");
    assert.match(py, /"type": "clear_audio"/);
    assert.match(py, /def flush_output_track/);
    assert.match(py, /allow_interruptions=True/);
    const js = read("frontend/src/otovoice/engineClient.js");
    assert.doesNotMatch(js, /activeSources|nextPlayTime/);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";

import {
  humanizeForSpeech,
  markSpeechPauses,
  prepareTextForTts,
  stripMarkdownForSpeech,
  pickBackchannel,
  BACKCHANNEL_PHRASES,
} from "../src/services/otovoice/speech/shaping.js";

import {
  getVoiceCatalog,
  isKnownVoice,
  formatEdgeRate,
  formatEdgePitch,
  providerForVoice,
  clampSpeechRate,
} from "../src/services/otovoice/providers/tts/index.js";

import { buildComfortNoiseWav, clampComfortDb } from "../src/services/otovoice/audio/comfortNoise.js";
import { validateWavBuffer } from "../src/services/otovoice/audio/playback.js";

describe("OTO Voice Phase 5 — human speech", () => {
  it("keeps the existing markdown stripper behavior", () => {
    const clean = stripMarkdownForSpeech("**Hello!** Here is the deal:\n- Save 20%\n- Only $49 today!");
    assert.ok(!clean.includes("**"));
    assert.match(clean, /20 percent/);
    assert.match(clean, /49 dollars/);
  });

  it("humanizes robotic replies into short spoken turns", () => {
    const spoken = humanizeForSpeech(
      "Certainly! I'd be happy to assist you with that. I am free Tuesday the 23rd at 2:30. Email john@gmail.com or call 415-555-1234. https://example.com 🎉",
      { maxSentences: 2 }
    );
    assert.doesNotMatch(spoken, /certainly/i);
    assert.doesNotMatch(spoken, /happy to assist/i);
    assert.doesNotMatch(spoken, /https?:/);
    assert.match(spoken, /I'm free/);
    assert.match(spoken, /Tuesday the twenty-third/);
    assert.match(spoken, /two thirty/);
    assert.match(spoken, /john at gmail dot com/);
    assert.match(spoken, /four one five, five five five, one two three four/);
    assert.equal(spoken.split(/(?<=[.!?])\s+/).filter(Boolean).length <= 2, true);
  });

  it("marks short pauses after commas, dashes, and filler words", () => {
    const marked = markSpeechPauses("Sure, I can do that — Tuesday works.");
    assert.match(marked, /Sure, \[\[pause:220\]\]/);
    assert.match(marked, /\[\[pause:260\]\]/);
    const prepared = prepareTextForTts("Got it, thanks.");
    assert.match(prepared, /\[\[pause:/);
  });

  it("lists the natural phone voices first and accepts Kokoro and Chirp ids", () => {
    const catalog = getVoiceCatalog();
    const natural = ["en-US-JennyNeural", "en-US-AriaNeural", "en-US-GuyNeural", "en-US-RogerNeural", "en-US-DavisNeural", "en-GB-RyanNeural"];
    for (const id of natural) {
      assert.equal(catalog.find((v) => v.id === id)?.natural, true);
      assert.equal(isKnownVoice(id), true);
    }
    assert.equal(catalog[0].provider, "deepgram");
    assert.equal(catalog[0].id, "aura-2-thalia-en");
    assert.equal(isKnownVoice("af_heart"), true);
    assert.equal(isKnownVoice("en-US-Chirp3-HD-Aoede"), true);
    assert.equal(isKnownVoice("aura-2-thalia-en"), true);
    assert.equal(providerForVoice("af_bella"), "kokoro_local");
    assert.equal(providerForVoice("en-US-Chirp3-HD-Charon"), "google_chirp3_hd");
    assert.equal(providerForVoice("en-US-JennyNeural"), "edge_tts");
    assert.equal(providerForVoice("aura-2-thalia-en"), "deepgram");
  });

  it("clamps rate and pitch to the Edge TTS ranges", () => {
    assert.equal(clampSpeechRate(40), 15);
    assert.equal(formatEdgeRate(4), "+4%");
    assert.equal(formatEdgeRate(-10), "-10%");
    assert.equal(formatEdgePitch(0), "+0Hz");
    assert.equal(formatEdgePitch(-3), "-3Hz");
  });

  it("builds a quiet comfort-noise wav and exposes backchannel clips", () => {
    assert.equal(clampComfortDb(-20), -35);
    assert.equal(clampComfortDb(-50), -40);
    const wav = buildComfortNoiseWav({ sampleRate: 16000, db: -38, seconds: 1 });
    const meta = validateWavBuffer(wav);
    assert.equal(meta.valid, true);
    assert.equal(meta.sampleRate, 16000);
    assert.ok(BACKCHANNEL_PHRASES.includes(pickBackchannel()));
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import {
  validateWavBuffer,
  transcodeMp3ToWav,
  createCallPlaybackQueue,
} from "../src/services/otovoice/audio/playback.js";
import { pcm16ToWav } from "../src/services/otovoice/audio/vad.js";

function makeStubWavSynthesizeFn(durationMs = 120, sampleRate = 16000) {
  const samples = Math.floor((sampleRate * durationMs) / 1000);
  const pcm = Buffer.alloc(samples * 2);
  const wav = pcm16ToWav(pcm, sampleRate, 1);
  const audioBase64 = wav.toString("base64");
  return async () => ({
    audioBase64,
    mimeType: "audio/wav",
    ttsMs: 5,
  });
}

function parseBroadcastPath(cmd, uuid) {
  const m = cmd.match(new RegExp(`^uuid_broadcast ${uuid} (.+) aleg$`));
  return m ? m[1] : null;
}

describe("otovoice playback", () => {
  it("validateWavBuffer verifies 16kHz mono s16le WAV from pcm16ToWav", () => {
    const pcm = Buffer.alloc(16000); // 8000 samples @ 16kHz = 500ms
    const wav = pcm16ToWav(pcm, 16000, 1);
    const meta = validateWavBuffer(wav);
    assert.equal(meta.valid, true);
    assert.equal(meta.audioFormat, 1);
    assert.equal(meta.sampleRate, 16000);
    assert.equal(meta.channels, 1);
    assert.equal(meta.bitsPerSample, 16);
    assert.equal(meta.durationMs, 500);
  });

  it("transcodeMp3ToWav converts real 0.3s MP3 to valid 16kHz mono s16le WAV", async (t) => {
    const check = spawnSync("ffmpeg", ["-version"], { stdio: "ignore" });
    if (check.status !== 0) {
      t.skip("ffmpeg not installed");
      return;
    }
    const gen = spawnSync("ffmpeg", [
      "-y", "-hide_banner", "-loglevel", "error",
      "-f", "lavfi", "-i", "sine=frequency=440:duration=0.3",
      "-ar", "24000", "-ac", "1", "-f", "mp3", "pipe:1",
    ]);
    assert.equal(gen.status, 0);
    const mp3 = gen.stdout;
    assert.ok(mp3.length > 500);

    const out = await transcodeMp3ToWav(mp3, { sampleRate: 16000 });
    assert.equal(out.audioFormat, 1);
    assert.equal(out.sampleRate, 16000);
    assert.equal(out.channels, 1);
    assert.equal(out.bitsPerSample, 16);
    assert.ok(out.durationMs >= 200, `expected durationMs >= 200, got ${out.durationMs}`);
    const recheck = validateWavBuffer(out.wavBuffer);
    assert.equal(recheck.valid, true);
  });

  it("createCallPlaybackQueue plays two sentences in order via stub eslApi and cleans up WAV files", async () => {
    const uuid = "test-uuid-1";
    const callId = "test-call-1";
    const commands = [];
    const existedDuringBroadcast = [];
    const broadcastPaths = [];

    const eslApi = async (cmd) => {
      commands.push(cmd);
      const p = parseBroadcastPath(cmd, uuid);
      if (p) {
        broadcastPaths.push(p);
        existedDuringBroadcast.push(existsSync(p));
      }
      return "+OK";
    };

    const queue = createCallPlaybackQueue({
      callId,
      fsUuid: uuid,
      eslApi,
      sampleRate: 16000,
      synthesizeFn: makeStubWavSynthesizeFn(80, 16000),
      logger: { log() {}, warn() {}, error() {} },
    });

    await queue.enqueueText("Hello world.", { voice: "en-US-AriaNeural", label: "first" });
    await queue.enqueueText("How can I help?", { voice: "en-US-AriaNeural", label: "second" });

    assert.equal(broadcastPaths.length, 2);
    assert.deepEqual(existedDuringBroadcast, [true, true]);
    assert.notEqual(broadcastPaths[0], broadcastPaths[1]);

    // Files cleaned up after playback
    assert.equal(existsSync(broadcastPaths[0]), false);
    assert.equal(existsSync(broadcastPaths[1]), false);

    await queue.cleanup();
  });

  it("createCallPlaybackQueue.clear('barge_in') immediately sends uuid_break and stops queued sentences", async () => {
    const uuid = "test-uuid-2";
    const callId = "test-call-2";
    const commands = [];
    const eslApi = async (cmd) => {
      commands.push(cmd);
      return "+OK";
    };

    const queue = createCallPlaybackQueue({
      callId,
      fsUuid: uuid,
      eslApi,
      sampleRate: 16000,
      synthesizeFn: makeStubWavSynthesizeFn(500, 16000),
      logger: { log() {}, warn() {}, error() {} },
    });

    const p1 = queue.enqueueText("First long sentence playing right now.", { voice: "en-US-AriaNeural", label: "s1" });
    const p2 = queue.enqueueText("Second sentence that should never play.", { voice: "en-US-AriaNeural", label: "s2" });

    await new Promise((r) => setTimeout(r, 60));
    queue.clear("barge_in");
    await Promise.all([p1, p2]);
    await new Promise((r) => setTimeout(r, 260));

    const breakIdx = commands.findIndex((c) => c === `uuid_break ${uuid} all`);
    assert.ok(breakIdx >= 0, "expected uuid_break <uuid> all");

    const broadcasts = commands.filter((c) => c.startsWith(`uuid_broadcast ${uuid} `));
    assert.equal(broadcasts.length, 1, "second sentence must not broadcast after barge-in");

    const broadcastsAfterBreak = commands
      .slice(breakIdx + 1)
      .filter((c) => c.startsWith(`uuid_broadcast ${uuid} `));
    assert.equal(broadcastsAfterBreak.length, 0);

    await queue.cleanup();
  });
});

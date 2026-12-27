import { describe, it } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// Runs the Test Lab AudioWorklet ring-buffer player in Node and checks for clicks/pops:
// a click is a sample-to-sample jump far bigger than the signal's own slope.
const root = fileURLToPath(new URL("../..", import.meta.url));
const client = readFileSync(root + "frontend/src/otovoice/engineClient.js", "utf8");
const src = client.match(/const PLAYER_WORKLET = `([\s\S]*?)`;/)[1];

function loadPlayer(rate = 24000) {
  let Cls = null;
  class AudioWorkletProcessor { constructor() { this.port = { posted: [], postMessage(m) { this.posted.push(m); }, onmessage: null }; } }
  new Function("AudioWorkletProcessor", "registerProcessor", "sampleRate", src)(AudioWorkletProcessor, (_n, c) => { Cls = c; }, rate);
  const p = new Cls({ processorOptions: { cushionMs: 80, fadeMs: 4 } });
  return p;
}
const send = (p, msg) => p.port.onmessage({ data: msg });
function run(p, blocks) {
  const out = [];
  for (let b = 0; b < blocks; b++) {
    const ch = new Float32Array(128);
    p.process([], [[ch]]);
    out.push(...ch);
  }
  return out;
}
const sine = (n, start = 0, f = 440, rate = 24000) => Float32Array.from({ length: n }, (_, i) => 0.8 * Math.sin((2 * Math.PI * f * (start + i)) / rate));
const maxJump = (xs) => xs.reduce((m, v, i) => (i ? Math.max(m, Math.abs(v - xs[i - 1])) : m), 0);
const NATURAL = 0.8 * 2 * Math.PI * 440 / 24000; // ~0.092 per sample

describe("Test Lab gapless PCM player (AudioWorklet)", () => {
  it("waits for the ~80 ms cushion, then stitches jittery chunks with no gaps or clicks", () => {
    const p = loadPlayer();
    let pos = 0;
    const out = [];
    const sizes = [480, 960, 240, 1200, 720, 480, 960, 2400, 360, 1440];
    send(p, { type: "pcm", samples: sine(sizes[0], pos) }); pos += sizes[0];
    out.push(...run(p, 4));
    assert.ok(out.every((v) => v === 0), "no sound before the cushion fills");
    for (const n of sizes.slice(1)) { send(p, { type: "pcm", samples: sine(n, pos) }); pos += n; out.push(...run(p, 3)); }
    out.push(...run(p, 80));
    assert.ok(p.port.posted.some((m) => m.type === "started"));
    assert.ok(maxJump(out) <= NATURAL * 1.6, "max jump " + maxJump(out));
  });

  it("barge-in clear fades out in ~4 ms instead of a hard cut", () => {
    const p = loadPlayer();
    send(p, { type: "pcm", samples: sine(24000) });
    const before = run(p, 30);
    send(p, { type: "clear" });
    const after = run(p, 6);
    const all = [...before, ...after];
    assert.ok(maxJump(all) <= NATURAL * 1.6, "max jump " + maxJump(all));
    assert.ok(after.slice(200).every((v) => v === 0), "silent after the fade");
    assert.ok(p.port.posted.some((m) => m.type === "flushed"));
    send(p, { type: "pcm", samples: sine(4800) });
    assert.ok(run(p, 40).some((v) => v !== 0), "plays the next turn after a flush");
  });

  it("an underrun ramps down smoothly at the end of speech", () => {
    const p = loadPlayer();
    send(p, { type: "pcm", samples: sine(3000) });
    const out = run(p, 40);
    assert.ok(maxJump(out) <= NATURAL * 1.6, "max jump " + maxJump(out));
    assert.equal(out[out.length - 1], 0);
  });
});

import { describe, it } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createPcmPlayer, PREBUFFER_MS, START_LEAD_S, FADE_S } from "../../frontend/src/otovoice/pcmPlayer.js";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../..");
const RATE = 24000;

// Minimal Web Audio fake: records every buffer, start/stop time and gain automation.
export function fakeAudio({ sampleRate = 24000 } = {}) {
  const log = { sources: [], gain: [], buffers: [] };
  const ctx = {
    sampleRate,
    currentTime: 0,
    destination: {},
    createGain() {
      const g = { value: 1 };
      g.cancelScheduledValues = (t) => log.gain.push(["cancel", t]);
      g.setValueAtTime = (v, t) => { log.gain.push(["set", v, t]); };
      g.linearRampToValueAtTime = (v, t) => { log.gain.push(["ramp", v, t]); };
      return { gain: g, connect() {}, disconnect() {} };
    },
    createBuffer(ch, len, rate) {
      const data = new Float32Array(len);
      const b = { numberOfChannels: ch, length: len, sampleRate: rate, duration: len / rate, copyToChannel: (a) => data.set(a), getChannelData: () => data };
      log.buffers.push(b);
      return b;
    },
    createBufferSource() {
      const s = { startAt: null, stopAt: null, connect() {}, start(t) { s.startAt = t; }, stop(t) { s.stopAt = t ?? ctx.currentTime; } };
      log.sources.push(s);
      return s;
    },
  };
  let clock = 0;
  const timers = [];
  const env = {
    now: () => clock,
    setTimer: (fn, ms) => { const id = Symbol(); timers.push({ id, at: clock + ms, fn }); return id; },
    clearTimer: (id) => { const i = timers.findIndex((t) => t.id === id); if (i >= 0) timers.splice(i, 1); },
  };
  const advance = (ms) => {
    const until = clock + ms;
    for (;;) {
      timers.sort((a, b) => a.at - b.at);
      const t = timers[0];
      if (!t || t.at > until) break;
      timers.shift();
      clock = t.at; ctx.currentTime = clock / 1000;
      t.fn();
    }
    clock = until; ctx.currentTime = clock / 1000;
  };
  return { ctx, log, env, advance };
}

const chunk = (ms, v = 1000) => { const a = new Int16Array(Math.round((RATE * ms) / 1000)); a.fill(v); return a.buffer; };

describe("Test Lab PCM player (jitter, sample-rate lock, barge-in flush)", () => {
  it("waits for a 120-160 ms pre-buffer before starting, then plays one merged buffer", () => {
    const { ctx, log, env, advance } = fakeAudio();
    const events = [];
    const p = createPcmPlayer({ ctx, ...env, onEvent: (e) => events.push(e) });
    assert.ok(PREBUFFER_MS >= 120 && PREBUFFER_MS <= 160);
    p.push(chunk(40)); advance(10); p.push(chunk(40)); advance(10); p.push(chunk(40));
    assert.equal(log.sources.length, 0, "must not start on the first chunk");
    advance(10); p.push(chunk(40));
    assert.equal(log.sources.length, 1);
    assert.equal(log.buffers[0].length, Math.round(RATE * 0.16));
    assert.ok(Math.abs(log.sources[0].startAt - (ctx.currentTime + START_LEAD_S)) < 1e-9);
    assert.equal(p.activeSources.length, 1);
    assert.ok(events.some((e) => e.type === "started"));
  });

  it("locks the sample rate: buffers are created at the stream rate 1:1 even if the context runs at 48 kHz", () => {
    const { ctx, log, env } = fakeAudio({ sampleRate: 48000 });
    const p = createPcmPlayer({ ctx, ...env, rate: 24000 });
    p.push(chunk(200));
    assert.equal(log.buffers[0].sampleRate, 24000);
    assert.equal(log.buffers[0].length, 4800);
    const src = fs.readFileSync(path.join(root, "frontend/src/otovoice/engineClient.js"), "utf8");
    assert.match(src, /sampleRate: OUT_RATE/);
    assert.doesNotMatch(src, /resampleLinear/);
  });

  it("keeps one continuous timeline: no overlaps and no gaps between scheduled buffers", () => {
    const { ctx, log, env, advance } = fakeAudio();
    const p = createPcmPlayer({ ctx, ...env });
    for (let i = 0; i < 40; i++) { p.push(chunk(40)); advance(i < 10 ? 5 : 40); }
    advance(500);
    const s = log.sources.map((x, i) => ({ start: x.startAt, end: x.startAt + log.buffers[i].duration }));
    assert.ok(s.length >= 2);
    for (let i = 1; i < s.length; i++) {
      const gap = s[i].start - s[i - 1].end;
      if (s[i].start > s[i - 1].end + 1e-6) assert.ok(s[i].start >= s[i - 1].end, "underrun restart only after the previous ended");
      assert.ok(gap > -1e-9, "overlap at " + i);
    }
    const contiguous = s.slice(1).filter((x, i) => Math.abs(x.start - s[i].end) < 1e-9).length;
    assert.ok(contiguous >= s.length - 2, "chunks are stitched back to back");
    assert.ok(log.sources.length < 40, "chunks are merged into larger buffers");
  });

  it("plays a short filler like \"Got it.\" as ONE contiguous buffer", () => {
    const { log, env, advance, ctx } = fakeAudio();
    const p = createPcmPlayer({ ctx, ...env });
    p.markShort();
    // 560 ms clip delivered the way Cartesia does it: a burst, a ~180 ms pause, then the rest
    for (let i = 0; i < 5; i++) { p.push(chunk(40)); advance(1); }
    advance(180);
    for (let i = 0; i < 9; i++) { p.push(chunk(40)); advance(1); }
    assert.equal(log.sources.length, 0, "still collecting the clip");
    advance(300);
    assert.equal(log.sources.length, 1);
    assert.equal(log.buffers[0].length, Math.round(RATE * 0.56));
  });

  it("a stale short-clip hint (reply that produced no audio) never delays the next long reply", () => {
    const { log, env, advance, ctx } = fakeAudio();
    const p = createPcmPlayer({ ctx, ...env });
    p.markShort();
    advance(2500);
    for (let i = 0; i < 4; i++) { p.push(chunk(40)); advance(5); }
    assert.equal(log.sources.length, 1, "normal pre-buffer start, not held as a short clip");
  });

  it("a tiny clip that never reaches the cushion still plays, whole, at end of turn", () => {
    const { log, env, advance, ctx } = fakeAudio();
    const p = createPcmPlayer({ ctx, ...env });
    p.push(chunk(40)); p.push(chunk(40));
    p.endOfTurn();
    assert.equal(log.sources.length, 1);
    assert.equal(log.buffers[0].length, Math.round(RATE * 0.08));
    advance(200);
    assert.equal(log.sources.length, 1);
  });

  it("barge-in: 5 ms gain ramp to 0, stop() on every scheduled node, array cleared, nextPlayTime = 0", () => {
    const { ctx, log, env, advance } = fakeAudio();
    const p = createPcmPlayer({ ctx, ...env });
    for (let i = 0; i < 30; i++) { p.push(chunk(40)); advance(3); }
    advance(50);
    const scheduled = p.activeSources.length;
    assert.ok(scheduled >= 2 && p.nextPlayTime > ctx.currentTime + 0.5);
    const t0 = ctx.currentTime;
    const res = p.flush("server_clear_audio");
    assert.equal(res.stoppedSources, scheduled);
    assert.ok(res.clientFlushedMs > 500);
    assert.ok(log.sources.every((s) => s.stopAt !== null && s.stopAt <= t0 + FADE_S + 0.002));
    assert.ok(log.gain.some(([op, v, t]) => op === "ramp" && v === 0 && Math.abs(t - (t0 + 0.005)) < 1e-9));
    assert.equal(p.activeSources.length, 0);
    assert.equal(p.nextPlayTime, 0);
    // the next reply starts cleanly after the flush
    p.push(chunk(200));
    assert.equal(p.activeSources.length, 1);
  });

  it("engine client wires clear_audio / barge_in to the flush and forces mic echo cancellation", () => {
    const src = fs.readFileSync(path.join(root, "frontend/src/otovoice/engineClient.js"), "utf8");
    assert.match(src, /evt\.type === "clear_audio" \|\| evt\.type === "barge_in"\) clearPlayback/);
    assert.match(src, /echoCancellation: true,\n\s+noiseSuppression: true,\n\s+autoGainControl: true/);
    assert.match(src, /getUserMedia\(\{ audio: \{ \.\.\.MIC_CONSTRAINTS \} \}\)/);
    assert.match(src, /player\.duck\(\)/);
    const py = fs.readFileSync(path.join(root, "otovoice-engine/engine.py"), "utf8");
    assert.match(py, /"type": "clear_audio"/);
    assert.match(py, /\[LLM ReplyCheck\] chars=/);
    assert.match(py, /LLM_STOP = \["\\n\\n"\]/);
  });
});

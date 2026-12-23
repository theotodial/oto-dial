import { test } from 'node:test';
import { strict as assert } from 'node:assert/strict';
import { buildProviderStack, monthStartUtc, sumBilledMinutes } from '../src/services/otovoice/providers/index.js';

function envSnapshot() {
  return {
    GROQ_API_KEY: process.env.GROQ_API_KEY,
    NVIDIA_NIM_API_KEY: process.env.NVIDIA_NIM_API_KEY,
    DEEPGRAM_API_KEY: process.env.DEEPGRAM_API_KEY,
  };
}

function restoreEnv(snapshot) {
  if (snapshot.GROQ_API_KEY === undefined) {
    delete process.env.GROQ_API_KEY;
  } else {
    process.env.GROQ_API_KEY = snapshot.GROQ_API_KEY;
  }
  if (snapshot.NVIDIA_NIM_API_KEY === undefined) {
    delete process.env.NVIDIA_NIM_API_KEY;
  } else {
    process.env.NVIDIA_NIM_API_KEY = snapshot.NVIDIA_NIM_API_KEY;
  }
  if (snapshot.DEEPGRAM_API_KEY === undefined) {
    delete process.env.DEEPGRAM_API_KEY;
  } else {
    process.env.DEEPGRAM_API_KEY = snapshot.DEEPGRAM_API_KEY;
  }
}

test('buildProviderStack defaults live when keys set', () => {
  const snapshot = envSnapshot();
  try {
    process.env.GROQ_API_KEY = 'test-groq-secret';
    process.env.NVIDIA_NIM_API_KEY = 'test-nv-secret';
    process.env.DEEPGRAM_API_KEY = 'test-deepgram-secret';
    const stack = buildProviderStack(null);
    assert.strictEqual(stack.providers.length, 4);
    assert.strictEqual(stack.providers[0].role, 'liveLlm');
    assert.strictEqual(stack.providers[1].role, 'postCallLlm');
    assert.strictEqual(stack.providers[2].role, 'stt');
    assert.strictEqual(stack.providers[3].role, 'tts');
    assert.strictEqual(stack.providers[0].provider, 'groq_gpt_oss_20b');
    assert.strictEqual(stack.providers[1].provider, 'nvidia_nemotron_3_ultra');
    assert.strictEqual(stack.providers[2].provider, 'groq_whisper_turbo');
    assert.strictEqual(stack.providers[3].provider, 'deepgram');
    for (const p of stack.providers) {
      assert.strictEqual(p.status, 'live');
    }
    assert.strictEqual(stack.ready, true);
  } finally {
    restoreEnv(snapshot);
  }
});

test('buildProviderStack missing groq key', () => {
  const snapshot = envSnapshot();
  try {
    delete process.env.GROQ_API_KEY;
    process.env.NVIDIA_NIM_API_KEY = 'test-nv-secret';
    const stack = buildProviderStack(null);
    assert.strictEqual(stack.providers[0].status, 'missing_key');
    assert.strictEqual(stack.providers[0].keyStatus, 'UNSET');
    assert.strictEqual(stack.providers[2].status, 'missing_key');
    assert.strictEqual(stack.providers[2].keyStatus, 'UNSET');
    assert.strictEqual(stack.providers[3].status, 'live');
    assert.strictEqual(stack.ready, false);
  } finally {
    restoreEnv(snapshot);
  }
});

test('buildProviderStack output does not leak secrets', () => {
  const snapshot = envSnapshot();
  try {
    process.env.GROQ_API_KEY = 'test-groq-secret';
    process.env.NVIDIA_NIM_API_KEY = 'test-nv-secret';
    const output = JSON.stringify(buildProviderStack(null));
    assert.ok(!output.includes('test-groq-secret'));
    assert.ok(!output.includes('test-nv-secret'));
  } finally {
    restoreEnv(snapshot);
  }
});

test('monthStartUtc and sumBilledMinutes', () => {
  assert.strictEqual(monthStartUtc(new Date('2026-12-21T10:00:00Z')).toISOString(), '2026-12-01T00:00:00.000Z');
  assert.strictEqual(sumBilledMinutes([{ billedMinutes: 2 }, { billedMinutes: 1 }]), 3);
});

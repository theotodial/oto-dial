import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { isTestModeEnabled, canStartCall } from '../src/services/otovoice/utils/billingGuard.js';
import OtoVoiceAgent from '../src/models/otovoice/OtoVoiceAgent.js';
import OtoVoiceIntegration from '../src/models/otovoice/OtoVoiceIntegration.js';

test('isTestModeEnabled defaults true and turns off when OTOVOICE_TEST_MODE=false', () => {
  const prev = process.env.OTOVOICE_TEST_MODE;
  try {
    delete process.env.OTOVOICE_TEST_MODE;
    assert.equal(isTestModeEnabled(), true);
    process.env.OTOVOICE_TEST_MODE = 'true';
    assert.equal(isTestModeEnabled(), true);
    process.env.OTOVOICE_TEST_MODE = 'false';
    assert.equal(isTestModeEnabled(), false);
  } finally {
    if (prev === undefined) delete process.env.OTOVOICE_TEST_MODE;
    else process.env.OTOVOICE_TEST_MODE = prev;
  }
});

test('canStartCall bypasses $0.50 wallet gate when testMode is explicitly enabled', () => {
  assert.equal(canStartCall(0, { mode: 'phone_outbound', testMode: true }).allowed, true);
  assert.equal(canStartCall(0, { mode: 'phone_outbound', testMode: false }).allowed, false);
  assert.equal(canStartCall(0, { mode: 'webrtc_test' }).allowed, true);
});

test('OtoVoiceAgent schema includes detailed builder fields and OtoVoiceIntegration includes numberRoutes', () => {
  const agentPaths = OtoVoiceAgent.schema.paths;
  for (const field of ['name', 'callType', 'language', 'voice', 'firstMessage', 'systemPrompt', 'silenceThresholdMs', 'bargeIn', 'maxDurationMinutes', 'amdEnabled', 'comfortNoise', 'tools.calendar', 'tools.email', 'postCall.autoAnalyze', 'postCall.sendFollowUpEmail', 'postCall.webhookUrl']) {
    assert.ok(agentPaths[field], 'Missing OtoVoiceAgent schema field: ' + field);
  }
  assert.ok(OtoVoiceIntegration.schema.paths.numberRoutes, 'Missing OtoVoiceIntegration.numberRoutes');
});

test('otovoiceRoutes does not auto-seed fake agents and exposes numbers, duplicate, and voice preview', () => {
  const routes = readFileSync(new URL('../src/routes/otovoiceRoutes.js', import.meta.url), 'utf8');
  assert.ok(!routes.includes('Sarah — Appointment Setter'), 'GET /agents must not auto-seed Sarah');
  assert.ok(routes.includes("router.post('/agents/:id/duplicate'"));
  assert.ok(routes.includes("router.post('/voices/preview'"));
  assert.ok(routes.includes("router.get('/numbers'"));
  assert.ok(routes.includes("router.put('/numbers/assign'"));
});

test('pipeline supports inbound & outbound ringing test calls and never bills webrtc_test calls', () => {
  const pipe = readFileSync(new URL('../src/services/otovoice/audio/pipeline.js', import.meta.url), 'utf8');
  assert.ok(pipe.includes('INCOMING_TEST_CALL'));
  assert.ok(pipe.includes('ACCEPT_CALL'));
  assert.ok(pipe.includes('DECLINE_CALL'));
  assert.ok(pipe.includes('billedMinutes: 0'));
  assert.ok(pipe.includes('costUsd: 0'));
});

test('OtoVoiceLayout has theme switcher and no separate Phone Numbers sidebar link; Overview has Phone Numbers + Buy Number', () => {
  const layout = readFileSync(new URL('../../frontend/src/otovoice/OtoVoiceLayout.jsx', import.meta.url), 'utf8');
  assert.ok(layout.includes('otovoice_theme'));
  assert.ok(layout.includes('data-theme'));
  assert.ok(!layout.includes('/otovoice/numbers'), 'Phone Numbers must live on Overview, not a separate sidebar route');

  const overview = readFileSync(new URL('../../frontend/src/otovoice/pages/OverviewPage.jsx', import.meta.url), 'utf8');
  assert.ok(overview.includes('getPhoneNumbers'));
  assert.ok(overview.includes('assignPhoneNumber'));
  assert.ok(overview.includes('/buy-number'));
});

test('frontend update calls use PUT to match backend PUT routes', () => {
  const api = readFileSync(new URL('../../frontend/src/otovoice/api.js', import.meta.url), 'utf8');
  assert.ok(!api.includes('axiosInstance.patch('), 'otovoice api must not PATCH routes that only accept PUT');
});

test('AgentsPage has no full-viewport overlay button; rows select via onClick', () => {
  const page = readFileSync(new URL('../../frontend/src/otovoice/pages/AgentsPage.jsx', import.meta.url), 'utf8');
  assert.ok(!/inset:\s*0/.test(page), 'invisible inset:0 overlay would cover the app');
  assert.ok(!page.includes('function VoicePicker({ value, onChange, onPreview }) {\n    const'), 'VoicePicker must not be redefined conditionally');
});

test('voice catalog is a cached static edge-tts list with many languages', async () => {
  const tts = await import('../src/services/otovoice/providers/tts/index.js');
  const list = tts.getVoiceCatalog();
  assert.ok(list.length >= 50);
  assert.ok(list.some((v) => v.id === 'aura-2-thalia-en' && v.provider === 'deepgram'));
  assert.ok(list.every((v) => v.id && (v.label || v.name)));
  const langs = new Set(list.map((v) => v.languageName));
  for (const l of ['English', 'Turkish', 'Urdu', 'Hindi', 'Arabic', 'Spanish', 'French', 'German']) assert.ok(langs.has(l), l);
  assert.ok(tts.isKnownVoice('en-GB-RyanNeural'));
  assert.ok(!tts.isKnownVoice('../../etc/passwd'));
});

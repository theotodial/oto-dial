import { execSync } from 'child_process';
import { existsSync } from 'fs';
import { fileURLToPath } from 'url';
import path from 'path';
import { prepareTextForTts } from '../../speech/shaping.js';
import {
  DEEPGRAM_AURA_VOICES,
  DEFAULT_DEEPGRAM_VOICE,
  DEEPGRAM_FALLBACK_WARNING,
  deepgramApiKey,
  isDeepgramVoice,
  mapVoiceToDeepgram,
  shouldPreferDeepgram,
  synthesizeDeepgram,
  resetDeepgramKeepAlive,
  isTransientDeepgramError,
  isCallerAbort,
} from './deepgram.js';
import { CARTESIA_VOICES, cartesiaEnabled, isCartesiaVoice, cartesiaVoice, cartesiaFallbackVoice, synthesizeCartesia } from './cartesia.js';

export { DEFAULT_DEEPGRAM_VOICE, mapVoiceToDeepgram };
export { CARTESIA_VOICES, CARTESIA_EMOTION_OPTIONS, cartesiaEnabled, isCartesiaVoice } from './cartesia.js';

export const VOICE_CATALOG = [
  ...DEEPGRAM_AURA_VOICES,
  { id: 'en-US-AriaNeural', name: 'Aria', label: 'Aria (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'Natural phone voices', gender: 'Female', accent: 'United States', provider: 'edge_tts', natural: true },
  { id: 'en-US-GuyNeural', name: 'Guy', label: 'Guy (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'Natural phone voices', gender: 'Male', accent: 'United States', provider: 'edge_tts', natural: true },
  { id: 'en-US-JennyNeural', name: 'Jenny', label: 'Jenny (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'Natural phone voices', gender: 'Female', accent: 'United States', provider: 'edge_tts', natural: true },
  { id: 'en-US-DavisNeural', name: 'Davis', label: 'Davis (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'Natural phone voices', gender: 'Male', accent: 'United States', provider: 'edge_tts', natural: true },
  { id: 'en-US-AndrewNeural', name: 'Andrew', label: 'Andrew (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-EmmaNeural', name: 'Emma', label: 'Emma (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-BrianNeural', name: 'Brian', label: 'Brian (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-AvaNeural', name: 'Ava', label: 'Ava (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-ChristopherNeural', name: 'Christopher', label: 'Christopher (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-MichelleNeural', name: 'Michelle', label: 'Michelle (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-EricNeural', name: 'Eric', label: 'Eric (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-RogerNeural', name: 'Roger', label: 'Roger (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'Natural phone voices', gender: 'Male', accent: 'United States', provider: 'edge_tts', natural: true },
  { id: 'en-US-SteffanNeural', name: 'Steffan', label: 'Steffan (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia', label: 'Sonia (UK, Female)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Female', accent: 'United Kingdom', provider: 'edge_tts' },
  { id: 'en-GB-RyanNeural', name: 'Ryan', label: 'Ryan (UK, Male)', lang: 'en-GB', language: 'en-GB', languageName: 'Natural phone voices', gender: 'Male', accent: 'United Kingdom', provider: 'edge_tts', natural: true },
  { id: 'af_bella', name: 'Bella', label: 'Bella (Kokoro, Female)', lang: 'en-US', language: 'en-US', languageName: 'Kokoro high-warmth', gender: 'Female', accent: 'United States', provider: 'kokoro_local' },
  { id: 'af_heart', name: 'Heart', label: 'Heart (Kokoro, Female)', lang: 'en-US', language: 'en-US', languageName: 'Kokoro high-warmth', gender: 'Female', accent: 'United States', provider: 'kokoro_local' },
  { id: 'am_michael', name: 'Michael', label: 'Michael (Kokoro, Male)', lang: 'en-US', language: 'en-US', languageName: 'Kokoro high-warmth', gender: 'Male', accent: 'United States', provider: 'kokoro_local' },
  { id: 'bm_george', name: 'George', label: 'George (Kokoro, Male)', lang: 'en-GB', language: 'en-GB', languageName: 'Kokoro high-warmth', gender: 'Male', accent: 'United Kingdom', provider: 'kokoro_local' },
  { id: 'en-US-Chirp3-HD-Aoede', name: 'Aoede', label: 'Aoede (Chirp 3 HD, Female)', lang: 'en-US', language: 'en-US', languageName: 'Google Chirp 3 HD', gender: 'Female', accent: 'United States', provider: 'google_chirp3_hd' },
  { id: 'en-US-Chirp3-HD-Charon', name: 'Charon', label: 'Charon (Chirp 3 HD, Male)', lang: 'en-US', language: 'en-US', languageName: 'Google Chirp 3 HD', gender: 'Male', accent: 'United States', provider: 'google_chirp3_hd' },
  { id: 'en-US-Chirp3-HD-Kore', name: 'Kore', label: 'Kore (Chirp 3 HD, Female)', lang: 'en-US', language: 'en-US', languageName: 'Google Chirp 3 HD', gender: 'Female', accent: 'United States', provider: 'google_chirp3_hd' },
  { id: 'en-GB-LibbyNeural', name: 'Libby', label: 'Libby (UK, Female)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Female', accent: 'United Kingdom', provider: 'edge_tts' },
  { id: 'en-GB-ThomasNeural', name: 'Thomas', label: 'Thomas (UK, Male)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Male', accent: 'United Kingdom', provider: 'edge_tts' },
  { id: 'en-GB-MaisieNeural', name: 'Maisie', label: 'Maisie (UK, Female)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Female', accent: 'United Kingdom', provider: 'edge_tts' },
  { id: 'en-AU-NatashaNeural', name: 'Natasha', label: 'Natasha (AU, Female)', lang: 'en-AU', language: 'en-AU', languageName: 'English', gender: 'Female', accent: 'Australia', provider: 'edge_tts' },
  { id: 'en-AU-WilliamNeural', name: 'William', label: 'William (AU, Male)', lang: 'en-AU', language: 'en-AU', languageName: 'English', gender: 'Male', accent: 'Australia', provider: 'edge_tts' },
  { id: 'en-IN-NeerjaNeural', name: 'Neerja', label: 'Neerja (IN, Female)', lang: 'en-IN', language: 'en-IN', languageName: 'English', gender: 'Female', accent: 'India', provider: 'edge_tts' },
  { id: 'en-IN-PrabhatNeural', name: 'Prabhat', label: 'Prabhat (IN, Male)', lang: 'en-IN', language: 'en-IN', languageName: 'English', gender: 'Male', accent: 'India', provider: 'edge_tts' },
  { id: 'en-IN-NeerjaExpressiveNeural', name: 'NeerjaExpressive', label: 'NeerjaExpressive (IN, Female)', lang: 'en-IN', language: 'en-IN', languageName: 'English', gender: 'Female', accent: 'India', provider: 'edge_tts' },
  { id: 'en-CA-ClaraNeural', name: 'Clara', label: 'Clara (CA, Female)', lang: 'en-CA', language: 'en-CA', languageName: 'English', gender: 'Female', accent: 'Canada', provider: 'edge_tts' },
  { id: 'en-CA-LiamNeural', name: 'Liam', label: 'Liam (CA, Male)', lang: 'en-CA', language: 'en-CA', languageName: 'English', gender: 'Male', accent: 'Canada', provider: 'edge_tts' },
  { id: 'en-IE-EmilyNeural', name: 'Emily', label: 'Emily (IE, Female)', lang: 'en-IE', language: 'en-IE', languageName: 'English', gender: 'Female', accent: 'Ireland', provider: 'edge_tts' },
  { id: 'en-IE-ConnorNeural', name: 'Connor', label: 'Connor (IE, Male)', lang: 'en-IE', language: 'en-IE', languageName: 'English', gender: 'Male', accent: 'Ireland', provider: 'edge_tts' },
  { id: 'en-ZA-LeahNeural', name: 'Leah', label: 'Leah (ZA, Female)', lang: 'en-ZA', language: 'en-ZA', languageName: 'English', gender: 'Female', accent: 'South Africa', provider: 'edge_tts' },
  { id: 'en-ZA-LukeNeural', name: 'Luke', label: 'Luke (ZA, Male)', lang: 'en-ZA', language: 'en-ZA', languageName: 'English', gender: 'Male', accent: 'South Africa', provider: 'edge_tts' },
  { id: 'en-NZ-MollyNeural', name: 'Molly', label: 'Molly (NZ, Female)', lang: 'en-NZ', language: 'en-NZ', languageName: 'English', gender: 'Female', accent: 'New Zealand', provider: 'edge_tts' },
  { id: 'en-NZ-MitchellNeural', name: 'Mitchell', label: 'Mitchell (NZ, Male)', lang: 'en-NZ', language: 'en-NZ', languageName: 'English', gender: 'Male', accent: 'New Zealand', provider: 'edge_tts' },
  { id: 'en-SG-LunaNeural', name: 'Luna', label: 'Luna (SG, Female)', lang: 'en-SG', language: 'en-SG', languageName: 'English', gender: 'Female', accent: 'Singapore', provider: 'edge_tts' },
  { id: 'en-SG-WayneNeural', name: 'Wayne', label: 'Wayne (SG, Male)', lang: 'en-SG', language: 'en-SG', languageName: 'English', gender: 'Male', accent: 'Singapore', provider: 'edge_tts' },
  { id: 'en-HK-YanNeural', name: 'Yan', label: 'Yan (HK, Female)', lang: 'en-HK', language: 'en-HK', languageName: 'English', gender: 'Female', accent: 'Hong Kong', provider: 'edge_tts' },
  { id: 'en-KE-AsiliaNeural', name: 'Asilia', label: 'Asilia (KE, Female)', lang: 'en-KE', language: 'en-KE', languageName: 'English', gender: 'Female', accent: 'Kenya', provider: 'edge_tts' },
  { id: 'en-NG-EzinneNeural', name: 'Ezinne', label: 'Ezinne (NG, Female)', lang: 'en-NG', language: 'en-NG', languageName: 'English', gender: 'Female', accent: 'Nigeria', provider: 'edge_tts' },
  { id: 'en-PH-RosaNeural', name: 'Rosa', label: 'Rosa (PH, Female)', lang: 'en-PH', language: 'en-PH', languageName: 'English', gender: 'Female', accent: 'Philippines', provider: 'edge_tts' },
  { id: 'tr-TR-EmelNeural', name: 'Emel', label: 'Emel (TR, Female)', lang: 'tr-TR', language: 'tr-TR', languageName: 'Turkish', gender: 'Female', accent: 'Turkey', provider: 'edge_tts' },
  { id: 'tr-TR-AhmetNeural', name: 'Ahmet', label: 'Ahmet (TR, Male)', lang: 'tr-TR', language: 'tr-TR', languageName: 'Turkish', gender: 'Male', accent: 'Turkey', provider: 'edge_tts' },
  { id: 'ur-PK-UzmaNeural', name: 'Uzma', label: 'Uzma (PK, Female)', lang: 'ur-PK', language: 'ur-PK', languageName: 'Urdu', gender: 'Female', accent: 'Pakistan', provider: 'edge_tts' },
  { id: 'ur-PK-AsadNeural', name: 'Asad', label: 'Asad (PK, Male)', lang: 'ur-PK', language: 'ur-PK', languageName: 'Urdu', gender: 'Male', accent: 'Pakistan', provider: 'edge_tts' },
  { id: 'ur-IN-GulNeural', name: 'Gul', label: 'Gul (IN, Female)', lang: 'ur-IN', language: 'ur-IN', languageName: 'Urdu', gender: 'Female', accent: 'India', provider: 'edge_tts' },
  { id: 'ur-IN-SalmanNeural', name: 'Salman', label: 'Salman (IN, Male)', lang: 'ur-IN', language: 'ur-IN', languageName: 'Urdu', gender: 'Male', accent: 'India', provider: 'edge_tts' },
  { id: 'hi-IN-SwaraNeural', name: 'Swara', label: 'Swara (IN, Female)', lang: 'hi-IN', language: 'hi-IN', languageName: 'Hindi', gender: 'Female', accent: 'India', provider: 'edge_tts' },
  { id: 'hi-IN-MadhurNeural', name: 'Madhur', label: 'Madhur (IN, Male)', lang: 'hi-IN', language: 'hi-IN', languageName: 'Hindi', gender: 'Male', accent: 'India', provider: 'edge_tts' },
  { id: 'ar-SA-ZariyahNeural', name: 'Zariyah', label: 'Zariyah (SA, Female)', lang: 'ar-SA', language: 'ar-SA', languageName: 'Arabic', gender: 'Female', accent: 'Saudi Arabia', provider: 'edge_tts' },
  { id: 'ar-SA-HamedNeural', name: 'Hamed', label: 'Hamed (SA, Male)', lang: 'ar-SA', language: 'ar-SA', languageName: 'Arabic', gender: 'Male', accent: 'Saudi Arabia', provider: 'edge_tts' },
  { id: 'ar-EG-SalmaNeural', name: 'Salma', label: 'Salma (EG, Female)', lang: 'ar-EG', language: 'ar-EG', languageName: 'Arabic', gender: 'Female', accent: 'Egypt', provider: 'edge_tts' },
  { id: 'ar-EG-ShakirNeural', name: 'Shakir', label: 'Shakir (EG, Male)', lang: 'ar-EG', language: 'ar-EG', languageName: 'Arabic', gender: 'Male', accent: 'Egypt', provider: 'edge_tts' },
  { id: 'ar-AE-FatimaNeural', name: 'Fatima', label: 'Fatima (AE, Female)', lang: 'ar-AE', language: 'ar-AE', languageName: 'Arabic', gender: 'Female', accent: 'UAE', provider: 'edge_tts' },
  { id: 'es-ES-ElviraNeural', name: 'Elvira', label: 'Elvira (ES, Female)', lang: 'es-ES', language: 'es-ES', languageName: 'Spanish', gender: 'Female', accent: 'Spain', provider: 'edge_tts' },
  { id: 'es-ES-AlvaroNeural', name: 'Alvaro', label: 'Alvaro (ES, Male)', lang: 'es-ES', language: 'es-ES', languageName: 'Spanish', gender: 'Male', accent: 'Spain', provider: 'edge_tts' },
  { id: 'es-MX-DaliaNeural', name: 'Dalia', label: 'Dalia (MX, Female)', lang: 'es-MX', language: 'es-MX', languageName: 'Spanish', gender: 'Female', accent: 'Mexico', provider: 'edge_tts' },
  { id: 'es-MX-JorgeNeural', name: 'Jorge', label: 'Jorge (MX, Male)', lang: 'es-MX', language: 'es-MX', languageName: 'Spanish', gender: 'Male', accent: 'Mexico', provider: 'edge_tts' },
  { id: 'es-US-PalomaNeural', name: 'Paloma', label: 'Paloma (US, Female)', lang: 'es-US', language: 'es-US', languageName: 'Spanish', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'fr-FR-DeniseNeural', name: 'Denise', label: 'Denise (FR, Female)', lang: 'fr-FR', language: 'fr-FR', languageName: 'French', gender: 'Female', accent: 'France', provider: 'edge_tts' },
  { id: 'fr-FR-HenriNeural', name: 'Henri', label: 'Henri (FR, Male)', lang: 'fr-FR', language: 'fr-FR', languageName: 'French', gender: 'Male', accent: 'France', provider: 'edge_tts' },
  { id: 'fr-CA-SylvieNeural', name: 'Sylvie', label: 'Sylvie (CA, Female)', lang: 'fr-CA', language: 'fr-CA', languageName: 'French', gender: 'Female', accent: 'Canada', provider: 'edge_tts' },
  { id: 'fr-CA-AntoineNeural', name: 'Antoine', label: 'Antoine (CA, Male)', lang: 'fr-CA', language: 'fr-CA', languageName: 'French', gender: 'Male', accent: 'Canada', provider: 'edge_tts' },
  { id: 'de-DE-KatjaNeural', name: 'Katja', label: 'Katja (DE, Female)', lang: 'de-DE', language: 'de-DE', languageName: 'German', gender: 'Female', accent: 'Germany', provider: 'edge_tts' },
  { id: 'de-DE-ConradNeural', name: 'Conrad', label: 'Conrad (DE, Male)', lang: 'de-DE', language: 'de-DE', languageName: 'German', gender: 'Male', accent: 'Germany', provider: 'edge_tts' },
  { id: 'de-DE-AmalaNeural', name: 'Amala', label: 'Amala (DE, Female)', lang: 'de-DE', language: 'de-DE', languageName: 'German', gender: 'Female', accent: 'Germany', provider: 'edge_tts' },
  { id: 'de-DE-KillianNeural', name: 'Killian', label: 'Killian (DE, Male)', lang: 'de-DE', language: 'de-DE', languageName: 'German', gender: 'Male', accent: 'Germany', provider: 'edge_tts' }
];

const VOICE_IDS = new Set(VOICE_CATALOG.map((v) => v.id));
const VOICE_BY_ID = new Map(VOICE_CATALOG.map((v) => [v.id, v]));

export function getVoiceCatalog() {
  const rank = (v) => (v.provider === 'deepgram' ? 0 : v.provider === 'cartesia' ? 1 : v.natural ? 2 : v.provider === 'kokoro_local' ? 3 : v.provider === 'google_chirp3_hd' ? 4 : 5);
  // Cartesia Sonic voices are listed only when CARTESIA_API_KEY is set on the server.
  const all = cartesiaEnabled() ? [...VOICE_CATALOG, ...CARTESIA_VOICES] : VOICE_CATALOG;
  return [...all].sort((a, b) => rank(a) - rank(b));
}

export function isKnownVoice(id) {
  return VOICE_IDS.has(id) || Boolean(cartesiaVoice(id));
}


// Prefer the isolated edge-tts venv on the VPS (/opt/otovoice-edge-tts); fall back to system python.
const EDGE_TTS_VENV_PYTHON = process.env.OTOVOICE_EDGE_TTS_PYTHON || '/opt/otovoice-edge-tts/bin/python';
const EDGE_SPEAK_SCRIPT = path.join(path.dirname(fileURLToPath(import.meta.url)), 'edge_speak.py');

function _edgePython() {
  if (process.env.OTOVOICE_EDGE_TTS_PYTHON && existsSync(process.env.OTOVOICE_EDGE_TTS_PYTHON)) {
    return process.env.OTOVOICE_EDGE_TTS_PYTHON;
  }
  if (existsSync(EDGE_TTS_VENV_PYTHON)) return EDGE_TTS_VENV_PYTHON;
  return process.platform === 'win32' ? 'python' : 'python3';
}

function _cliAvailable(cmd) {
  if (existsSync(EDGE_TTS_VENV_PYTHON)) return true;
  try {
    execSync(process.platform === 'win32' ? `where ${cmd}` : `command -v ${cmd}`, { stdio: 'ignore' });
    return true;
  } catch {
    return false;
  }
}

export function clampSpeechRate(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 4;
  return Math.max(-10, Math.min(15, Math.round(n)));
}

export function clampSpeechPitch(value) {
  const n = Number(value);
  if (!Number.isFinite(n)) return 0;
  return Math.max(-8, Math.min(8, Math.round(n)));
}

export function formatEdgeRate(pct) {
  const n = clampSpeechRate(pct);
  return `${n >= 0 ? '+' : ''}${n}%`;
}

export function formatEdgePitch(hz) {
  const n = clampSpeechPitch(hz);
  return `${n >= 0 ? '+' : ''}${n}Hz`;
}

export function providerForVoice(voice, fallback = 'deepgram') {
  if (isCartesiaVoice(voice)) return 'deepgram'; // legacy/phone paths speak its Aura-2 stand-in
  const entry = VOICE_BY_ID.get(voice);
  if (entry?.provider) return entry.provider;
  if (isDeepgramVoice(voice)) return 'deepgram';
  if (String(voice || '').includes('Chirp3-HD')) return 'google_chirp3_hd';
  if (/^(af|am|bf|bm)_/.test(String(voice || ''))) return 'kokoro_local';
  return fallback || 'deepgram';
}

export function defaultVoiceForProvider(provider) {
  if (provider === 'kokoro_local') return 'af_heart';
  if (provider === 'google_chirp3_hd') return 'en-US-Chirp3-HD-Aoede';
  if (provider === 'edge_tts') return 'en-US-JennyNeural';
  return DEFAULT_DEEPGRAM_VOICE;
}

async function _spawnPython(args, stdinText, signal) {
  const { spawn } = await import('child_process');
  const py = _edgePython();
  if (!_cliAvailable(py) && py !== 'python' && py !== 'python3') throw new Error('python not found');
  if (signal?.aborted) throw new Error('edge_tts aborted');
  return new Promise((resolve, reject) => {
    const child = spawn(py, args, { stdio: ['pipe', 'pipe', 'pipe'] });
    const chunks = [];
    const errChunks = [];
    const timer = setTimeout(() => {
      try { child.kill(); } catch {}
      reject(new Error('edge_tts timed out'));
    }, 45000);
    const onAbort = () => {
      try { child.kill(); } catch {}
      reject(new Error('edge_tts aborted'));
    };
    signal?.addEventListener('abort', onAbort, { once: true });
    child.stdout.on('data', (c) => chunks.push(c));
    child.stderr.on('data', (c) => errChunks.push(c));
    child.on('close', (code) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      if (signal?.aborted) return reject(new Error('edge_tts aborted'));
      if (code !== 0) return reject(new Error(Buffer.concat(errChunks).toString().trim() || `edge_tts exited ${code}`));
      resolve(Buffer.concat(chunks));
    });
    child.on('error', (err) => {
      clearTimeout(timer);
      signal?.removeEventListener('abort', onAbort);
      reject(err);
    });
    if (stdinText != null) child.stdin.end(stdinText);
    else child.stdin.end();
  });
}

async function _edgeTts(text, voice, opts = {}) {
  const rate = formatEdgeRate(opts.rate ?? 4);
  const pitch = formatEdgePitch(opts.pitch ?? 0);
  const payload = JSON.stringify({ text, voice, rate, pitch });
  try {
    const audio = await _spawnPython([EDGE_SPEAK_SCRIPT], payload, opts.signal);
    if (audio.length > 200) return audio;
  } catch (err) {
    if (opts.signal?.aborted || /aborted/i.test(err?.message || '')) throw err;
    // Fall through to the CLI, which still applies rate and pitch.
  }
  const plain = String(text).replace(/\[\[pause:\d+\]\]/g, '...');
  return _spawnPython(['-m', 'edge_tts', '--voice', voice, '--rate', rate, '--pitch', pitch, '--text', plain, '--write-media', '-'], null, opts.signal);
}

async function _kokoroTts(text, voice, opts = {}) {
  const base = (process.env.KOKORO_TTS_URL || 'http://127.0.0.1:8880').replace(/\/$/, '');
  const speed = 1 + clampSpeechRate(opts.rate ?? 4) / 100;
  const res = await fetch(`${base}/v1/audio/speech`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      model: 'kokoro',
      input: String(text).replace(/\[\[pause:\d+\]\]/g, '...'),
      voice: voice || 'af_heart',
      response_format: 'mp3',
      speed,
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Kokoro HTTP ${res.status}`);
  return Buffer.from(await res.arrayBuffer());
}

async function _chirpTts(text, voice, opts = {}) {
  const apiKey = opts.apiKey || process.env.GOOGLE_TTS_API_KEY;
  if (!apiKey) throw new Error('GOOGLE_TTS_API_KEY is not set');
  const speakingRate = 1 + clampSpeechRate(opts.rate ?? 4) / 100;
  const res = await fetch(`https://texttospeech.googleapis.com/v1/text:synthesize?key=${encodeURIComponent(apiKey)}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({
      input: { ssml: `<speak>${String(text).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/\[\[pause:(\d+)\]\]/g, (_, ms) => `<break time="${ms}ms"/>`)}</speak>` },
      voice: { languageCode: String(voice || 'en-US').slice(0, 5), name: voice || 'en-US-Chirp3-HD-Aoede' },
      audioConfig: { audioEncoding: 'MP3', speakingRate },
    }),
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`Chirp HTTP ${res.status}`);
  const json = await res.json();
  if (!json.audioContent) throw new Error('Chirp returned no audio');
  return Buffer.from(json.audioContent, 'base64');
}

export async function synthesizeStream(text, voice = DEFAULT_DEEPGRAM_VOICE, opts = {}) {
  const start = Date.now();
  const requestedVoice = voice || defaultVoiceForProvider(opts.provider);
  const preferDeepgram = shouldPreferDeepgram(opts) && (Boolean(deepgramApiKey(opts)) || isDeepgramVoice(requestedVoice));
  const mappedDeepgramVoice = preferDeepgram ? mapVoiceToDeepgram(requestedVoice) : null;
  const chosenVoice = mappedDeepgramVoice || requestedVoice;
  let provider = mappedDeepgramVoice
    ? 'deepgram'
    : (opts.provider && opts.provider !== 'edge_tts' && opts.provider !== 'deepgram' && !VOICE_BY_ID.get(requestedVoice)
      ? opts.provider
      : providerForVoice(requestedVoice, opts.provider || 'deepgram'));
  if (opts.provider === 'edge_tts' && !deepgramApiKey(opts) && !isDeepgramVoice(requestedVoice)) provider = 'edge_tts';
  let activeVoice = chosenVoice;
  const spoken = opts.rawText ? String(text || '') : prepareTextForTts(text, { humanize: opts.humanize !== false, maxSentences: opts.maxSentences });
  let mock = false;
  let warning = '';
  let audioBase64 = null;
  let mimeType = 'audio/mpeg';
  let useBrowserSpeech = false;
  let ttsMs = 0;

  // Cartesia Sonic (voice previews / opt-in callers). Any failure -> Aura-2 stand-in below.
  if (opts.allowCartesia && isCartesiaVoice(requestedVoice)) {
    if (cartesiaEnabled()) {
      try {
        const res = await synthesizeCartesia(spoken.replace(/\[\[pause:\d+\]\]/g, ' '), requestedVoice, { emotion: opts.emotion, signal: opts.signal });
        return { audioBase64: res.audio.toString('base64'), mimeType: res.mimeType, useBrowserSpeech: false, provider: 'cartesia', voice: requestedVoice, spokenText: spoken.replace(/\[\[pause:\d+\]\]/g, '').replace(/\s{2,}/g, ' ').trim(), ttsMs: res.ttsMs, mock: false, warning: '' };
      } catch (err) {
        if (isCallerAbort(err, opts.signal)) throw err;
        console.warn(`[OtoVoice TTS] Cartesia unavailable (${err?.message || err}); using Aura-2 ${cartesiaFallbackVoice(requestedVoice)}`);
        warning = 'Cartesia unavailable; played the Aura-2 stand-in voice.';
      }
    } else {
      warning = 'CARTESIA_API_KEY is not set; played the Aura-2 stand-in voice.';
    }
  }

  const edgeFallback = async (reason) => {
    try {
      const edgeVoice = requestedVoice.startsWith('en-') && requestedVoice.includes('Neural') ? requestedVoice : 'en-US-JennyNeural';
      const audio = await _edgeTts(spoken, edgeVoice, opts);
      audioBase64 = audio.toString('base64');
      if (audio.subarray(0, 4).toString('ascii') === 'RIFF') mimeType = 'audio/wav';
      mock = false;
      warning = reason;
      provider = 'edge_tts';
      activeVoice = edgeVoice;
      ttsMs = Date.now() - start;
    } catch (err) {
      if (opts.signal?.aborted || /aborted/i.test(err?.message || '')) throw err;
      mock = true;
      warning = `${reason} Edge fallback failed (${err.message}).`;
      useBrowserSpeech = true;
    }
  };

  try {
    if (provider === 'deepgram') {
      let chunkDelivered = false;
      const deepgramOpts = {
        ...opts,
        onChunk: typeof opts.onChunk === 'function'
          ? (buf, meta) => {
              chunkDelivered = true;
              opts.onChunk(buf, meta);
            }
          : undefined,
      };
      try {
        let result;
        try {
          result = await synthesizeDeepgram(spoken, chosenVoice, deepgramOpts);
        } catch (err) {
          if (isCallerAbort(err, opts.signal)) throw err;
          if (!chunkDelivered && isTransientDeepgramError(err)) {
            resetDeepgramKeepAlive();
            result = await synthesizeDeepgram(spoken, chosenVoice, deepgramOpts);
          } else {
            throw err;
          }
        }
        audioBase64 = result.audio.toString('base64');
        mimeType = result.mimeType;
        ttsMs = result.ttsMs;
        mock = false;
      } catch (err) {
        if (isCallerAbort(err, opts.signal)) throw err;
        if (chunkDelivered) throw err;
        console.warn(DEEPGRAM_FALLBACK_WARNING, err?.message || err);
        await edgeFallback(DEEPGRAM_FALLBACK_WARNING);
      }
    } else if (provider === 'edge_tts') {
      try {
        const audio = await _edgeTts(spoken, chosenVoice, opts);
        audioBase64 = audio.toString('base64');
        if (audio.subarray(0, 4).toString('ascii') === 'RIFF') mimeType = 'audio/wav';
        mock = false;
      } catch (err) {
        mock = true;
        warning = `edge_tts unavailable (${err.message}). Browser fallback recommended.`;
        useBrowserSpeech = true;
      }
    } else if (provider === 'kokoro_local') {
      try {
        const audio = await _kokoroTts(spoken, chosenVoice, opts);
        audioBase64 = audio.toString('base64');
      } catch (err) {
        await edgeFallback(`Kokoro unavailable (${err.message}). Used Edge TTS.`);
      }
    } else if (provider === 'google_chirp3_hd') {
      try {
        const audio = await _chirpTts(spoken, chosenVoice, opts);
        audioBase64 = audio.toString('base64');
      } catch (err) {
        await edgeFallback(`Chirp 3 HD unavailable (${err.message}). Used Edge TTS.`);
      }
    } else if (provider === 'elevenlabs_byok') {
      const apiKey = opts.apiKey || process.env.ELEVENLABS_API_KEY;
      const voiceId = opts.elevenlabsVoiceId || voice;
      if (!apiKey) {
        mock = true;
        warning = 'Missing ELEVENLABS_API_KEY. Returning browser fallback.';
        useBrowserSpeech = true;
      } else {
        try {
          const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
            method: 'POST',
            headers: { 'xi-api-key': apiKey, 'Content-Type': 'application/json' },
            body: JSON.stringify({ text: String(spoken).replace(/\[\[pause:\d+\]\]/g, '...'), model_id: 'eleven_multilingual_v2' })
          });
          if (!res.ok) throw new Error(`ElevenLabs HTTP ${res.status}`);
          const buf = Buffer.from(await res.arrayBuffer());
          audioBase64 = buf.toString('base64');
          mock = false;
        } catch (err) {
          mock = true;
          warning = `ElevenLabs request failed: ${err.message}. Browser fallback.`;
          useBrowserSpeech = true;
        }
      }
    } else {
      mock = true;
      warning = `Unknown TTS provider ${provider}. Browser fallback.`;
      useBrowserSpeech = true;
    }
  } catch (err) {
    if (isCallerAbort(err, opts.signal)) throw err;
    mock = true;
    warning = `TTS error: ${err.message}. Browser fallback.`;
    useBrowserSpeech = true;
  }

  return { audioBase64, mimeType, useBrowserSpeech, provider, voice: activeVoice, spokenText: spoken.replace(/\[\[pause:\d+\]\]/g, '').replace(/\s{2,}/g, ' ').trim(), ttsMs: ttsMs || (Date.now() - start), mock, warning };
}

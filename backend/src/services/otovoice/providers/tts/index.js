import { execSync } from 'child_process';
import { existsSync } from 'fs';

export const VOICE_CATALOG = [
  { id: 'en-US-AriaNeural', name: 'Aria', label: 'Aria (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-GuyNeural', name: 'Guy', label: 'Guy (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-JennyNeural', name: 'Jenny', label: 'Jenny (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-AndrewNeural', name: 'Andrew', label: 'Andrew (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-EmmaNeural', name: 'Emma', label: 'Emma (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-BrianNeural', name: 'Brian', label: 'Brian (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-AvaNeural', name: 'Ava', label: 'Ava (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-ChristopherNeural', name: 'Christopher', label: 'Christopher (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-MichelleNeural', name: 'Michelle', label: 'Michelle (US, Female)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Female', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-EricNeural', name: 'Eric', label: 'Eric (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-RogerNeural', name: 'Roger', label: 'Roger (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-US-SteffanNeural', name: 'Steffan', label: 'Steffan (US, Male)', lang: 'en-US', language: 'en-US', languageName: 'English', gender: 'Male', accent: 'United States', provider: 'edge_tts' },
  { id: 'en-GB-SoniaNeural', name: 'Sonia', label: 'Sonia (UK, Female)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Female', accent: 'United Kingdom', provider: 'edge_tts' },
  { id: 'en-GB-RyanNeural', name: 'Ryan', label: 'Ryan (UK, Male)', lang: 'en-GB', language: 'en-GB', languageName: 'English', gender: 'Male', accent: 'United Kingdom', provider: 'edge_tts' },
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

export function getVoiceCatalog() {
  return VOICE_CATALOG;
}

export function isKnownVoice(id) {
  return VOICE_IDS.has(id);
}


// Prefer the isolated edge-tts venv on the VPS (/opt/otovoice-edge-tts); fall back to system python3.
const EDGE_TTS_VENV_PYTHON = process.env.OTOVOICE_EDGE_TTS_PYTHON || '/opt/otovoice-edge-tts/bin/python';
function _edgePython() {
  return existsSync(EDGE_TTS_VENV_PYTHON) ? EDGE_TTS_VENV_PYTHON : 'python3';
}

function _cliAvailable(cmd) {
  if (cmd === 'python3' && existsSync(EDGE_TTS_VENV_PYTHON)) return true;
  try { execSync(`command -v ${cmd}`, { stdio: 'ignore' }); return true; } catch { return false; }
}

async function _edgeTts(text, voice) {
  if (!_cliAvailable('python3')) throw new Error('python3 not found');
  const { spawn } = await import('child_process');
  return new Promise((resolve, reject) => {
    const py = spawn(_edgePython(), ['-m', 'edge_tts', '--voice', voice, '--text', text, '--write-media', '-']);
    const chunks = [];
    py.stdout.on('data', (c) => chunks.push(c));
    py.on('close', (code) => {
      if (code !== 0) return reject(new Error(`edge_tts exited ${code}`));
      resolve(Buffer.concat(chunks));
    });
    py.on('error', reject);
  });
}

export async function synthesizeStream(text, voice = 'en-US-AriaNeural', opts = {}) {
  const start = Date.now();
  const provider = opts.provider || 'edge_tts';
  let mock = false;
  let warning = '';
  let audioBase64 = null;
  let mimeType = 'audio/mpeg';
  let useBrowserSpeech = false;

  try {
    if (provider === 'edge_tts') {
      try {
        const audio = await _edgeTts(text, voice);
        audioBase64 = audio.toString('base64');
        mock = false;
      } catch (err) {
        mock = true;
        warning = `edge_tts CLI unavailable (${err.message}). Browser fallback recommended.`;
        useBrowserSpeech = true;
      }
    } else if (provider === 'kokoro_local') {
      mock = true;
      warning = 'kokoro_local is a stub; no local TTS model downloaded on KVM.';
      useBrowserSpeech = true;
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
            body: JSON.stringify({ text, model_id: 'eleven_multilingual_v2' })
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
    mock = true;
    warning = `TTS error: ${err.message}. Browser fallback.`;
    useBrowserSpeech = true;
  }

  return { audioBase64, mimeType, useBrowserSpeech, provider, voice, ttsMs: Date.now() - start, mock, warning };
}

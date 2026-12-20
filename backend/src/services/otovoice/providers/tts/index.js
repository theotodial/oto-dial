import { execSync } from 'child_process';

export const VOICE_CATALOG = [
  { id: 'en-US-AriaNeural', label: 'Aria (US, Female)', lang: 'en-US', provider: 'edge_tts' },
  { id: 'en-US-GuyNeural', label: 'Guy (US, Male)', lang: 'en-US', provider: 'edge_tts' },
  { id: 'en-US-JennyNeural', label: 'Jenny (US, Female)', lang: 'en-US', provider: 'edge_tts' },
  { id: 'en-GB-SoniaNeural', label: 'Sonia (UK, Female)', lang: 'en-GB', provider: 'edge_tts' },
  { id: 'en-AU-NatashaNeural', label: 'Natasha (AU, Female)', lang: 'en-AU', provider: 'edge_tts' },
  { id: 'es-ES-ElviraNeural', label: 'Elvira (ES, Female)', lang: 'es-ES', provider: 'edge_tts' }
];

function _cliAvailable(cmd) {
  try { execSync(`command -v ${cmd}`, { stdio: 'ignore' }); return true; } catch { return false; }
}

async function _edgeTts(text, voice) {
  if (!_cliAvailable('python3')) throw new Error('python3 not found');
  const { spawn } = await import('child_process');
  return new Promise((resolve, reject) => {
    const py = spawn('python3', ['-m', 'edge_tts', '--voice', voice, '--text', text, '--write-media', '-']);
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

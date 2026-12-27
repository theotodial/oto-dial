import { groqFetchWithRotation } from '../groqKeys.js';
import { trimWavSilence } from '../../audio/vad.js';
import { normalizeSpokenEmails, WHISPER_DOMAIN_PROMPT } from '../../speech/emailNormalizer.js';

function _toBuffer(audioInput) {
  if (!audioInput) return Buffer.alloc(0);
  if (Buffer.isBuffer(audioInput)) return audioInput;
  if (typeof audioInput === 'string') {
    try { return Buffer.from(audioInput, 'base64'); } catch { return Buffer.from(audioInput, 'utf8'); }
  }
  return Buffer.alloc(0);
}

function fileMeta(mimeType, buffer) {
  const mime = String(mimeType || '').toLowerCase();
  const riff = buffer.length >= 12 && buffer.subarray(0, 4).toString('ascii') === 'RIFF';
  if (riff || mime.includes('wav')) return { filename: 'audio.wav', mimeType: 'audio/wav', wav: true };
  if (mime.includes('mpeg') || mime.includes('mp3')) return { filename: 'audio.mp3', mimeType: 'audio/mpeg', wav: false };
  if (mime.includes('mp4') || mime.includes('m4a')) return { filename: 'audio.mp4', mimeType: 'audio/mp4', wav: false };
  if (mime.includes('ogg')) return { filename: 'audio.ogg', mimeType: 'audio/ogg', wav: false };
  return { filename: 'audio.webm', mimeType: mimeType || 'audio/webm', wav: false };
}

export async function transcribeStream(audioInput, opts = {}) {
  const start = Date.now();
  const provider = opts.provider || 'groq_whisper_turbo';
  let buffer = _toBuffer(audioInput);
  let mimeType = opts.mimeType || 'audio/webm';
  let mock = false;
  let warning = '';

  if (buffer.length === 0) {
    mock = true;
    warning = 'Empty audio input. Returning empty STT result.';
    return { text: '', provider, mock, warning, sttMs: Date.now() - start, silent: true };
  }

  const meta = fileMeta(mimeType, buffer);
  mimeType = meta.mimeType;
  if (meta.wav) {
    const trimmed = trimWavSilence(buffer);
    buffer = trimmed.wav;
    if (trimmed.silent || buffer.length < 44) {
      return {
        text: '',
        provider,
        mock: false,
        warning: 'No speech detected in the recording.',
        sttMs: Date.now() - start,
        silent: true,
      };
    }
  }

  try {
    if (provider === 'groq_whisper_turbo') {
      const apiKey = opts.apiKey || process.env.GROQ_API_KEY;
      if (!apiKey) {
        mock = true;
        warning = 'Missing GROQ_API_KEY. Returning mock STT.';
        return { text: '[mock transcription]', provider, mock, warning, sttMs: Date.now() - start };
      }

      const form = new FormData();
      const blob = new Blob([buffer], { type: mimeType });
      form.append('file', blob, meta.filename);
      form.append('model', 'whisper-large-v3-turbo');
      form.append('response_format', 'json');
      const language = String(opts.language || 'en').toLowerCase().startsWith('en') ? 'en' : String(opts.language).split('-')[0];
      form.append('language', language || 'en');
      form.append('prompt', String(opts.prompt || WHISPER_DOMAIN_PROMPT).slice(0, 800));

      const res = await groqFetchWithRotation((key) => fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${key}` },
        body: form
      }), { explicitKey: apiKey, model: 'whisper-large-v3-turbo' });
      if (!res.ok) throw new Error(`Groq STT HTTP ${res.status}`);
      const data = await res.json();
      const rawText = data.text || '';
      return { text: normalizeSpokenEmails(rawText), rawText, provider, mock: false, warning, sttMs: Date.now() - start };
    }

    if (provider === 'local_faster_whisper') {
      mock = true;
      warning = 'local_faster_whisper is a stub; no local model downloaded on KVM.';
      return { text: '[mock local transcription]', provider, mock, warning, sttMs: Date.now() - start };
    }

    if (provider === 'deepgram_byok') {
      const apiKey = opts.apiKey || process.env.DEEPGRAM_API_KEY;
      if (!apiKey) {
        mock = true;
        warning = 'Missing DEEPGRAM_API_KEY. Returning mock STT.';
        return { text: '[mock deepgram transcription]', provider, mock, warning, sttMs: Date.now() - start };
      }
      try {
        const res = await fetch('https://api.deepgram.com/v1/listen', {
          method: 'POST',
          headers: { Authorization: `Token ${apiKey}`, 'Content-Type': mimeType },
          body: buffer
        });
        if (!res.ok) throw new Error(`Deepgram HTTP ${res.status}`);
        const data = await res.json();
        return {
          text: data.results?.channels?.[0]?.alternatives?.[0]?.transcript || '',
          provider,
          mock: false,
          warning,
          sttMs: Date.now() - start
        };
      } catch (err) {
        mock = true;
        warning = `Deepgram request failed: ${err.message}. Returning mock STT.`;
        return { text: '[mock deepgram transcription]', provider, mock, warning, sttMs: Date.now() - start };
      }
    }

    mock = true;
    warning = `Unknown STT provider ${provider}. Returning mock.`;
    return { text: '', provider, mock, warning, sttMs: Date.now() - start };
  } catch (err) {
    mock = true;
    warning = `STT error: ${err.message}. Returning mock.`;
    return { text: '', provider, mock, warning, sttMs: Date.now() - start };
  }
}

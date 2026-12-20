function _toBuffer(audioInput) {
  if (!audioInput) return Buffer.alloc(0);
  if (Buffer.isBuffer(audioInput)) return audioInput;
  if (typeof audioInput === 'string') {
    try { return Buffer.from(audioInput, 'base64'); } catch { return Buffer.from(audioInput, 'utf8'); }
  }
  return Buffer.alloc(0);
}

export async function transcribeStream(audioInput, opts = {}) {
  const start = Date.now();
  const provider = opts.provider || 'groq_whisper_turbo';
  const mimeType = opts.mimeType || 'audio/webm';
  const buffer = _toBuffer(audioInput);
  let mock = false;
  let warning = '';

  if (buffer.length === 0) {
    mock = true;
    warning = 'Empty audio input. Returning empty STT result.';
    return { text: '', provider, mock, warning, sttMs: Date.now() - start };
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
      form.append('file', blob, 'audio.webm');
      form.append('model', 'whisper-large-v3-turbo');
      form.append('response_format', 'json');
      if (opts.language) form.append('language', opts.language);

      const res = await fetch('https://api.groq.com/openai/v1/audio/transcriptions', {
        method: 'POST',
        headers: { Authorization: `Bearer ${apiKey}` },
        body: form
      });
      if (!res.ok) throw new Error(`Groq STT HTTP ${res.status}`);
      const data = await res.json();
      return { text: data.text || '', provider, mock: false, warning, sttMs: Date.now() - start };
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

# OTO Voice streaming engine (Pipecat)

Self-contained Python worker for the /otovoice Test Lab voice call (and, later, a FreeSWITCH bridge).

Pipeline: WebSocket (PCM16 mono 16 kHz in) -> Silero VAD (barge-in) -> Deepgram nova-3 streaming STT ->
Groq `openai/gpt-oss-120b` (streaming, 20b fallback + key rotation, 45 spoken tokens / one short sentence, reasoning hidden) -> Deepgram Aura-2 or Cartesia Sonic streaming TTS (emotion, auto-failover to Aura-2)
(speed 1.1) -> PCM16 24 kHz out on the same socket, plus JSON events (transcript, agent_text, timing, clear_audio).

* Listens on 127.0.0.1:8765 only. The Node backend authenticates the user at `/api/otovoice/engine/ws`,
  loads the saved agent and sends the session config (system prompt, company, voice, greeting, history).
* Keys: `GROQ_API_KEY`, `DEEPGRAM_API_KEY` read from `backend/.env` (or `OTOVOICE_ENV_FILE`). Never logged.
* `GET /health` -> `{ ok, sessions, keys: { groq, deepgram } }` (booleans only).
* Node flag: `USE_PIPECAT_ENGINE=true|false` in backend/.env. Off, or worker down -> Test Lab uses the legacy loop.

## Install (VPS)

    python3 -m venv /opt/otovoice-engine-venv
    /opt/otovoice-engine-venv/bin/pip install -r /var/www/oto-dial/otovoice-engine/requirements.txt
    pm2 start /var/www/oto-dial/otovoice-engine/engine.py --name otovoice-engine \
      --interpreter /opt/otovoice-engine-venv/bin/python --cwd /var/www/oto-dial/otovoice-engine \
      --max-memory-restart 700M
    pm2 save

## Local

    cd otovoice-engine && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python engine.py
    # backend/.env: USE_PIPECAT_ENGINE=true, then restart the backend; Vite proxies /api websockets to :5000.

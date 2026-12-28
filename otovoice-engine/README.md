# OTO Voice streaming engine (Pipecat)

Self-contained Python worker for the /otovoice Test Lab voice call.

Pipeline (Pipecat `SmallWebRTCTransport`):
`transport.input()` (browser mic over WebRTC, Opus, browser echo cancellation) -> Silero VAD (barge-in) ->
Deepgram nova-3 streaming STT -> Groq `openai/gpt-oss-120b` (streaming, 20b fallback + key rotation, code-level
reply cap: 32 spoken tokens, one short sentence, read-backs up to two, `[LLM ReplyCheck]` log) ->
Cartesia Sonic (emotion) with automatic Deepgram Aura-2 failover -> `transport.output()` (native WebRTC audio track).
`allow_interruptions=True`: when the caller talks over the agent the outgoing track stops at once (`[BargeIn]` log +
`clear_audio` server message). Live UI events go to the browser as RTVI server messages on the data channel.

* HTTP listens on 127.0.0.1:8765 only:
  * `POST /api/offer` — SDP offer -> answer (SmallWebRTCRequestHandler). Reached only through Node
    `POST /api/otovoice/engine/offer`, which checks the JWT + agent ownership and adds `requestData.config`.
  * `PATCH /api/offer` — trickle ICE (Node `PATCH /api/otovoice/engine/offer`, owner-checked).
  * `GET /health` -> `{ ok, webrtc, udpPorts, sessions, keys: { groq, deepgram, cartesia } }` (booleans only).
* Media: UDP host candidates bound to `OTOVOICE_WEBRTC_UDP_PORTS` (default 40000-40199, open in the firewall).
  Browsers get Google STUN plus our coturn (`OTOVOICE_TURN_URLS`, `OTOVOICE_TURN_SECRET`; short-lived TURN REST
  credentials from Node `GET /api/otovoice/engine/ice`) for mobile carrier NAT.
* When a call ends the engine posts transcript + timings to Node on loopback with a one-time token; Node saves the
  call (Call Logs), runs post-call analysis/QA/webhooks and the self-learning summary.
* Keys: `GROQ_API_KEY` (+ `_2`, `_3`), `DEEPGRAM_API_KEY`, `CARTESIA_API_KEY` read from `backend/.env`
  (or `OTOVOICE_ENV_FILE`). Never logged (secret_mask). Missing keys -> 503 and the Test Lab uses the legacy loop.
* Node flag: `USE_PIPECAT_ENGINE=true|false` in backend/.env. Off, or worker down -> Test Lab uses the legacy loop.

## Install (VPS)

    python3 -m venv /opt/otovoice-engine-venv
    /opt/otovoice-engine-venv/bin/pip install -r /var/www/oto-dial/otovoice-engine/requirements.txt
    pm2 start /var/www/oto-dial/otovoice-engine/engine.py --name otovoice-engine \
      --interpreter /opt/otovoice-engine-venv/bin/python --cwd /var/www/oto-dial/otovoice-engine \
      --max-memory-restart 700M
    pm2 save

## Verify

    python tools/wrtc_probe.py direct http://127.0.0.1:8765           # headless WebRTC caller, 4 turns + barge-in
    python tools/wrtc_probe.py node https://otodial.com TOKEN_FILE AGENT_ID [--relay]   # through Node auth, optional TURN-only

## Local

    cd otovoice-engine && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python engine.py
    # backend/.env: USE_PIPECAT_ENGINE=true, then restart the backend. Needs Python 3.10-3.13 (aiortc/av wheels).

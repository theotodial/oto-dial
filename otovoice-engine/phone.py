"""Real phone calls on the OTO Voice Pipecat pipeline.

Telnyx Call Control dials (or answers) the PSTN leg and opens a bidirectional media stream
(PCMU 8 kHz over WebSocket). Node authenticates the user, checks the agent, wallet, DNC and caller ID,
builds the same session config the Test Lab uses, registers it here over loopback with a one-time
token, and proxies Telnyx's WebSocket to /ws/phone/<token>. The pipeline is the exact Test Lab one
(Deepgram STT -> Groq LLM -> Cartesia / Aura-2 TTS, barge-in, one-sentence cap); only the transport differs.
"""

import asyncio
import json
import time

import httpx

from fastapi import HTTPException, Request, WebSocket
from loguru import logger

try:
    from pipecat.serializers.telnyx import TelnyxFrameSerializer
    from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport
    PHONE_IMPORT_ERROR = ""
except Exception as _err:  # noqa: BLE001
    TelnyxFrameSerializer = None
    FastAPIWebsocketTransport = None
    FastAPIWebsocketParams = None
    PHONE_IMPORT_ERROR = type(_err).__name__

try:
    import base64 as _b64

    from pipecat.audio.dtmf.types import KeypadEntry
    from pipecat.frames.frames import InputAudioRawFrame, InputDTMFFrame, InterruptionFrame, OutputAudioRawFrame
    from pipecat.serializers.base_serializer import FrameSerializer

    class FsStreamSerializer(FrameSerializer):
        """Otodial FreeSWITCH (mod_ov_stream) media over the backend's loopback proxy.

        In:  binary frames = caller audio, PCM16 LE mono at 8 kHz; text {"event":"dtmf","digit":"5"}.
        Out: {"type":"ovAudio","data":<base64 PCM16 8 kHz>} (FreeSWITCH plays it with a ~100 ms jitter buffer),
             {"type":"ovClear"} on barge-in (flushes what FreeSWITCH has queued).
        """

        WIRE_RATE = 8000

        def __init__(self, params=None, **kwargs):
            super().__init__(params or FrameSerializer.InputParams(audio_in_sample_rate=self.WIRE_RATE, audio_out_sample_rate=self.WIRE_RATE), **kwargs)

        async def serialize(self, frame):
            if isinstance(frame, InterruptionFrame):
                await self._reset_audio_out()
                return [json.dumps({"type": "ovClear"})]
            if isinstance(frame, OutputAudioRawFrame):
                data = await self._resample_audio_out(frame)
                if not data:
                    return []
                return [json.dumps({"type": "ovAudio", "data": _b64.b64encode(data).decode("ascii")})]
            return []

        async def deserialize(self, data):
            if isinstance(data, (bytes, bytearray)):
                if not data:
                    return []
                audio = await self._resample_audio_in(bytes(data))
                if not audio:
                    return []
                return [InputAudioRawFrame(audio=audio, num_channels=1, sample_rate=self._sample_rate)]
            try:
                msg = json.loads(data)
            except Exception:  # noqa: BLE001
                return []
            if isinstance(msg, dict) and msg.get("event") == "dtmf":
                try:
                    return [InputDTMFFrame(KeypadEntry(str(msg.get("digit") or "")))]
                except ValueError:
                    return []
            return []
except Exception:  # noqa: BLE001
    FsStreamSerializer = None

try:
    from pipecat.adapters.schemas.function_schema import FunctionSchema
    from pipecat.adapters.schemas.tools_schema import ToolsSchema
except Exception:  # noqa: BLE001
    FunctionSchema = None
    ToolsSchema = None

PENDING: dict = {}
TOKEN_TTL_S = 180
PHONE_TASKS: set = set()


def _prune(now: float | None = None):
    now = now or time.time()
    for k in [k for k, v in PENDING.items() if v["exp"] < now]:
        PENDING.pop(k, None)


def _is_loopback(request: Request) -> bool:
    host = request.client.host if request.client else ""
    return host in ("127.0.0.1", "::1") and not request.headers.get("x-forwarded-for")


def valid_token(token: str) -> bool:
    return isinstance(token, str) and 32 <= len(token) <= 128 and all(c in "0123456789abcdef" for c in token)


async def wait_for_start(websocket: WebSocket, timeout: float = 15.0) -> dict | None:
    """Telnyx sends 'connected' then 'start' (stream_id, call_control_id, media_format)."""
    deadline = time.time() + timeout
    while time.time() < deadline:
        try:
            raw = await asyncio.wait_for(websocket.receive_text(), timeout=max(0.1, deadline - time.time()))
        except Exception:  # noqa: BLE001
            return None
        try:
            msg = json.loads(raw)
        except Exception:  # noqa: BLE001
            continue
        if msg.get("event") == "start":
            return msg
    return None


def _destination_names(phone_tools: dict) -> list:
    return [str(d.get("name")) for d in (phone_tools.get("destinations") or []) if isinstance(d, dict) and d.get("name")][:8]


def _transfer_props(phone_tools: dict) -> dict:
    props = {
        "reason": {"type": "string", "description": "Short reason for the transfer."},
        "summary": {"type": "string", "description": "One sentence for the human who picks up: who the caller is and what they need."},
    }
    names = _destination_names(phone_tools)
    if names:
        detail = "; ".join(f"{d.get('name')}: {d.get('description')}" if d.get("description") else str(d.get("name")) for d in phone_tools.get("destinations") or [] if isinstance(d, dict) and d.get("name"))
        props["destination"] = {"type": "string", "enum": names, "description": "Which team to connect the caller to. " + detail[:400]}
    return props


def build_call_tools(phone_tools: dict, meta: dict):
    """end_call is always available on phone calls; transfer_call only when the agent has a transfer number.
    Each tool asks Node (loopback, per-call token) to act on the carrier leg after the spoken line plays."""
    if not isinstance(phone_tools, dict) or FunctionSchema is None or not meta.get("actionUrl"):
        return None, {}
    schemas, handlers = [], {}

    async def _act(action: str, reason: str = "", extra: dict | None = None, timeout: float = 5) -> dict:
        try:
            async with httpx.AsyncClient(timeout=timeout) as client:
                body = {"sessionId": meta.get("sessionId"), "token": meta.get("callbackToken"), "action": action, "reason": reason[:200]}
                body.update(extra or {})
                r = await client.post(meta["actionUrl"], json=body)
                return r.json() if r.status_code == 200 else {"ok": False}
        except Exception:  # noqa: BLE001
            return {"ok": False}

    if phone_tools.get("endCall"):
        schemas.append(FunctionSchema(
            name="end_call",
            description="Hang up the phone call. Use only after you have said a short goodbye and the caller is done, or the caller asks you to stop calling.",
            properties={"reason": {"type": "string", "description": "Why the call is ending, in a few words."}},
            required=[],
        ))

        async def _end(params):
            out = await _act("end_call", str((params.arguments or {}).get("reason") or ""))
            await params.result_callback({"ok": bool(out.get("ok")), "note": "The line will close in a moment. Do not say anything else."})

        handlers["end_call"] = _end
    if phone_tools.get("transfer"):
        schemas.append(FunctionSchema(
            name="transfer_call",
            description="Transfer the caller to a human team member. Use when the caller asks for a person, or for anything you cannot handle. Tell them you're connecting them first.",
            properties=_transfer_props(phone_tools),
            required=["destination"] if _destination_names(phone_tools) else [],
        ))

        async def _transfer(params):
            args = params.arguments or {}
            out = await _act("transfer_call", str(args.get("reason") or ""), {"summary": str(args.get("summary") or "")[:400], "destination": str(args.get("destination") or "")[:60]})
            if out.get("ok") and out.get("mode") == "warm":
                note = "Say one short line like 'Please hold one moment while I get someone for you.' and nothing else."
            elif out.get("ok"):
                note = "Connecting now; say one short line like 'Connecting you now, one sec.'"
            else:
                note = "Transfer is not available; offer to take a message instead."
            await params.result_callback({"ok": bool(out.get("ok")), "note": note})

        handlers["transfer_call"] = _transfer
        schemas.append(FunctionSchema(
            name="transfer_to_human",
            description="Transfer the live call to a human agent. Use when the caller asks for a person, mentions a billing dispute, or needs urgent dispatch. Pass a short reason and a one-sentence summary.",
            properties={
                "reason": {"type": "string", "description": "Why the caller needs a human."},
                "summary": {"type": "string", "description": "One sentence for the human: who the caller is and what they need."},
            },
            required=["reason"],
        ))

        async def _transfer_human(params):
            args = params.arguments or {}
            out = await _act("transfer_to_human", str(args.get("reason") or ""), {"summary": str(args.get("summary") or "")[:400], "destination": str(args.get("destination") or "")[:60]})
            if out.get("ok") and out.get("mode") in ("warm", "warm_whisper"):
                note = "Say one short line like 'Please hold one moment while I get someone for you.' and nothing else."
            elif out.get("ok"):
                note = "Connecting now; say one short line like 'Connecting you now, one sec.'"
            else:
                note = "Transfer is not available; offer to take a message instead."
            await params.result_callback({"ok": bool(out.get("ok")), "note": note})

        handlers["transfer_to_human"] = _transfer_human
    if phone_tools.get("calendar"):
        schemas.append(FunctionSchema(
            name="check_available_slots",
            description="Check open appointment slots for a date. Use before offering times to the caller.",
            properties={"date": {"type": "string", "description": "Date to check, YYYY-MM-DD."}},
            required=["date"],
        ))

        async def _slots(params):
            args = params.arguments or {}
            out = await _act("check_available_slots", "", {"date": str(args.get("date") or "")[:10]}, timeout=12)
            await params.result_callback(out if isinstance(out, dict) else {"ok": False})

        handlers["check_available_slots"] = _slots
        schemas.append(FunctionSchema(
            name="book_appointment",
            description="Book an appointment for the caller after they pick a time.",
            properties={
                "caller_name": {"type": "string"},
                "caller_phone": {"type": "string"},
                "caller_email": {"type": "string"},
                "start_time": {"type": "string", "description": "ISO start time the caller chose."},
                "notes": {"type": "string"},
            },
            required=["caller_name", "start_time"],
        ))

        async def _book(params):
            args = dict(params.arguments or {})
            out = await _act("book_appointment", "", {"args": args, "caller_name": str(args.get("caller_name") or "")[:80], "start_time": str(args.get("start_time") or "")[:40]}, timeout=12)
            await params.result_callback(out if isinstance(out, dict) else {"ok": False})

        handlers["book_appointment"] = _book
    if phone_tools.get("dtmf"):
        schemas.append(FunctionSchema(
            name="press_digits",
            description="Press phone keypad keys to navigate an automated phone menu (IVR), e.g. '1' or '2#'. Use 'w' for a half-second pause.",
            properties={"digits": {"type": "string", "description": "Keys to press: 0-9, *, #, w (pause)."}},
            required=["digits"],
        ))

        async def _dtmf(params):
            out = await _act("send_dtmf", "", {"digits": str((params.arguments or {}).get("digits") or "")[:32]})
            await params.result_callback({"ok": bool(out.get("ok")), "note": "Keys sent; stay quiet and listen for the next prompt." if out.get("ok") else "Could not press those keys."})

        handlers["press_digits"] = _dtmf
    # Agent-to-agent handoff: another AI agent on the same account takes over this call (same line, same
    # conversation). Node resolves the name to an agent it owns and returns that agent's config; the engine
    # swaps prompt, voice and tools in place (meta["apply_handoff"], set by run_session).
    targets = [t for t in (phone_tools.get("handoff") or []) if isinstance(t, dict) and t.get("name")][:5]
    if targets:
        names = [str(t.get("name"))[:40] for t in targets]
        detail = "; ".join(f"{t.get('name')}: {t.get('description')}" if t.get("description") else str(t.get("name")) for t in targets)
        schemas.append(FunctionSchema(
            name="handoff_to_agent",
            description="Hand this live call to another AI specialist on your team. The caller stays on the same line and the specialist continues the conversation. Tell the caller in one short line first.",
            properties={
                "agent": {"type": "string", "enum": names, "description": "Who takes over. " + detail[:400]},
                "summary": {"type": "string", "description": "One sentence for the specialist: who the caller is and what they need."},
            },
            required=["agent"],
        ))

        async def _handoff(params):
            args = params.arguments or {}
            out = await _act("handoff", "", {"agent": str(args.get("agent") or "")[:60], "summary": str(args.get("summary") or "")[:400]}, timeout=10)
            apply = meta.get("apply_handoff")
            if out.get("ok") and isinstance(out.get("config"), dict) and apply is not None:
                try:
                    await apply(out["config"], params, str(out.get("agentName") or ""))
                except Exception as err:  # noqa: BLE001
                    logger.warning(f"[OtoVoice Engine] handoff apply failed: {type(err).__name__}")
                    await params.result_callback({"ok": False, "note": "That specialist isn't available right now. Keep helping the caller yourself."})
                    return
                await params.result_callback({"ok": True, "note": f"You are now {out.get('agentName') or 'the specialist'}. Introduce yourself in one short line and continue helping the caller from where the conversation left off."})
            else:
                await params.result_callback({"ok": False, "note": "That specialist isn't available right now. Keep helping the caller yourself and don't mention a handoff again."})

        handlers["handoff_to_agent"] = _handoff
    # Customer business tools: Node holds the URL + secret headers and makes the HTTPS call; the LLM only
    # sees the name, description and argument schema.
    for spec in (phone_tools.get("custom") or [])[:10]:
        name = str(spec.get("name") or "")
        if not name or name in handlers:
            continue
        props = spec.get("properties") if isinstance(spec.get("properties"), dict) else {}
        req = [r for r in (spec.get("required") or []) if r in props]
        schemas.append(FunctionSchema(name=name, description=str(spec.get("description") or name)[:500], properties=props, required=req))
        wait_s = min(10.0, max(2.0, float(spec.get("timeoutMs") or 5000) / 1000 + 1.5))

        def _make(tool_name: str, wait: float):
            async def _custom(params):
                out = await _act("custom_tool", "", {"tool": tool_name, "args": dict(params.arguments or {})}, timeout=wait)
                if out.get("ok"):
                    await params.result_callback({"ok": True, "result": out.get("result")})
                else:
                    await params.result_callback({"ok": False, "note": "That lookup didn't work just now. Tell the caller briefly and offer another way to help; do not make up an answer."})
            return _custom

        handlers[name] = _make(name, wait_s)
    if not schemas:
        return None, {}
    return ToolsSchema(standard_tools=schemas), handlers


def register(app, run_session, missing_keys, has_capacity):
    @app.post("/api/phone/prepare")
    async def phone_prepare(request: Request):
        if not _is_loopback(request):
            raise HTTPException(status_code=404)
        body = await request.json()
        token = str(body.get("token") or "")
        cfg = body.get("config")
        if not valid_token(token) or not isinstance(cfg, dict) or cfg.get("type") != "config":
            raise HTTPException(status_code=400, detail="token and config required")
        if TelnyxFrameSerializer is None:
            return {"ok": False, "error": "phone_transport_unavailable", "detail": PHONE_IMPORT_ERROR}
        if missing_keys():
            return {"ok": False, "error": "engine_missing_keys"}
        if not has_capacity():
            return {"ok": False, "error": "engine_busy"}
        _prune()
        meta = {k: body.get("meta", {}).get(k) for k in ("sessionId", "callbackUrl", "callbackToken", "actionUrl")}
        if not str(meta.get("actionUrl") or "").startswith("http://127.0.0.1:"):
            meta["actionUrl"] = None
        meta["greetDelay"] = 0.35
        tools, functions = build_call_tools(cfg.get("phoneTools"), meta)
        if tools is not None:
            meta["tools"], meta["functions"] = tools, functions
        meta["build_tools"] = build_call_tools
        PENDING[token] = {"cfg": cfg, "meta": meta, "exp": time.time() + TOKEN_TTL_S}
        return {"ok": True}

    @app.websocket("/ws/phone/{token}")
    async def phone_ws(websocket: WebSocket, token: str):
        host = websocket.client.host if websocket.client else ""
        if host not in ("127.0.0.1", "::1"):
            await websocket.close(code=1008)
            return
        _prune()
        entry = PENDING.pop(token, None) if valid_token(token) else None
        await websocket.accept()
        if not entry:
            logger.warning("[OtoVoice Phone] unknown or expired stream token")
            await websocket.close(code=1008)
            return
        start = await wait_for_start(websocket)
        if not start:
            logger.warning("[OtoVoice Phone] no Telnyx start event within 15s")
            await websocket.close(code=1011)
            return
        info = start.get("start") or {}
        fmt = info.get("media_format") or {}
        enc = str(fmt.get("encoding") or "PCMU").upper()
        serializer = TelnyxFrameSerializer(
            stream_id=str(start.get("stream_id") or ""),
            outbound_encoding=enc,
            inbound_encoding="PCMU",
            call_control_id=str(info.get("call_control_id") or ""),
            params=TelnyxFrameSerializer.InputParams(auto_hang_up=False),
        )
        transport = FastAPIWebsocketTransport(
            websocket=websocket,
            params=FastAPIWebsocketParams(
                audio_in_enabled=True,
                audio_out_enabled=True,
                add_wav_header=False,
                serializer=serializer,
            ),
        )
        logger.info(f"[OtoVoice Phone] stream start encoding={enc} session={entry['meta'].get('sessionId', '')}")
        await run_session(None, entry["cfg"], entry["meta"], transport=transport)
        logger.info(f"[OtoVoice Phone] stream end session={entry['meta'].get('sessionId', '')}")

    @app.websocket("/ws/fsphone/{token}")
    async def fs_phone_ws(websocket: WebSocket, token: str):
        """Same pipeline as /ws/phone, fed by Otodial's FreeSWITCH (mod_ov_stream) through the backend proxy."""
        host = websocket.client.host if websocket.client else ""
        if host not in ("127.0.0.1", "::1") or FsStreamSerializer is None:
            await websocket.close(code=1008)
            return
        _prune()
        entry = PENDING.pop(token, None) if valid_token(token) else None
        await websocket.accept()
        if not entry:
            logger.warning("[OtoVoice Phone] unknown or expired FreeSWITCH stream token")
            await websocket.close(code=1008)
            return
        transport = FastAPIWebsocketTransport(
            websocket=websocket,
            params=FastAPIWebsocketParams(
                audio_in_enabled=True,
                audio_out_enabled=True,
                add_wav_header=False,
                serializer=FsStreamSerializer(),
            ),
        )
        logger.info(f"[OtoVoice Phone] freeswitch stream start session={entry['meta'].get('sessionId', '')}")
        await run_session(None, entry["cfg"], entry["meta"], transport=transport)
        logger.info(f"[OtoVoice Phone] freeswitch stream end session={entry['meta'].get('sessionId', '')}")

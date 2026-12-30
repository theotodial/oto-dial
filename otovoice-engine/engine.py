"""OTO Voice streaming engine (Pipecat).

Browser mic over WebRTC (Pipecat SmallWebRTCTransport, Opus/RTP) ->
Silero VAD (barge-in) -> Deepgram nova-3 streaming STT -> Groq openai/gpt-oss-120b
(streaming, 20b fallback, key rotation, code-level reply cap) -> Cartesia Sonic or
Deepgram Aura-2 streaming TTS (Aura-2 failover) -> WebRTC audio track back.

HTTP bound to 127.0.0.1 only: POST/PATCH /api/offer (SDP + trickle ICE) is reached
through the Node backend, which authenticates the user, checks agent ownership and
passes the session config in requestData. Media flows browser <-> engine over UDP
(OTOVOICE_WEBRTC_UDP_PORTS), via coturn when the network needs a relay.
Keys are read from the environment (backend/.env), never logged.
"""

import asyncio
import json
import os
import re
import time

import httpx
import numpy as np
import uvicorn
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import JSONResponse
from loguru import logger
import sys as _sys

import secret_mask

secret_mask.install()
logger.remove()
# Every log line (and traceback) passes the key mask before it reaches pm2 logs.
logger.add(lambda msg: _sys.stderr.write(str(msg)), level=os.getenv("OTOVOICE_ENGINE_LOG_LEVEL", "INFO"), colorize=False)

from pipecat.frames.frames import (
    ManuallySwitchServiceFrame,
    InputAudioRawFrame,
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    ErrorFrame,
    Frame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    OutputAudioRawFrame,
    TranscriptionFrame,
    TTSAudioRawFrame,
    TTSSpeakFrame,
    TTSTextFrame,
    TTSUpdateSettingsFrame,
    UserStartedSpeakingFrame,
    UserStoppedSpeakingFrame,
    VADUserStartedSpeakingFrame,
    VADUserStoppedSpeakingFrame,
)
from pipecat.observers.base_observer import BaseObserver, FramePushed
from pipecat.pipeline.pipeline import Pipeline
from pipecat.pipeline.runner import PipelineRunner
from pipecat.pipeline.task import PipelineParams, PipelineTask
from pipecat.processors.aggregators.llm_context import LLMContext
from pipecat.processors.aggregators.llm_response_universal import LLMContextAggregatorPair, LLMUserAggregatorParams
from pipecat.audio.vad.silero import SileroVADAnalyzer
from pipecat.audio.vad.vad_analyzer import VADParams
from pipecat.processors.frame_processor import FrameDirection, FrameProcessor
from pipecat.services.deepgram.stt import DeepgramSTTService
from pipecat.services.deepgram.tts import DeepgramTTSService
from pipecat.pipeline.service_switcher import ServiceSwitcher, ServiceSwitcherStrategyFailover

try:
    from pipecat.services.cartesia.tts import CartesiaTTSService, GenerationConfig
except Exception:  # noqa: BLE001 - cartesia extra not installed: Aura-2 only
    CartesiaTTSService = None
    GenerationConfig = None
from pipecat.services.groq.llm import GroqLLMService
from pipecat.processors.frameworks.rtvi.frames import RTVIClientMessageFrame, RTVIServerMessageFrame
from pipecat.frames.frames import InputDTMFFrame, LLMMessagesAppendFrame
from pipecat.transports.base_transport import TransportParams

try:  # pipecat-ai[webrtc] (aiortc). Missing extra -> /api/offer answers 503 and Node falls back; never crashes.
    from pipecat.transports.smallwebrtc.connection import IceServer, SmallWebRTCConnection
    from pipecat.transports.smallwebrtc.request_handler import (
        IceCandidate,
        SmallWebRTCPatchRequest,
        SmallWebRTCRequest,
        SmallWebRTCRequestHandler,
    )
    from pipecat.transports.smallwebrtc.transport import SmallWebRTCTransport
    WEBRTC_IMPORT_ERROR = ""
except Exception as _webrtc_err:  # noqa: BLE001
    SmallWebRTCTransport = None
    WEBRTC_IMPORT_ERROR = type(_webrtc_err).__name__
import webrtc_net
from pipecat.utils.text.base_text_filter import BaseTextFilter
from pipecat.utils.types import assert_given

from human_style import (
    MOOD_HINTS,
    WAIT_FILLERS,
    WAIT_FILLERS_CALM,
    ShortTurnGuard,
    SpeechStyler,
    cartesia_emotion,
    detect_mood,
    is_confirming,
    is_correction,
    mood_speed,
    unlisted_topic,
)
from pipecat.audio.turn.smart_turn.base_smart_turn import SmartTurnParams
from pipecat.audio.turn.smart_turn.local_smart_turn_v3 import LocalSmartTurnAnalyzerV3
from pipecat.turns.user_stop.turn_analyzer_user_turn_stop_strategy import TurnAnalyzerUserTurnStopStrategy
from pipecat.turns.user_turn_strategies import UserTurnStrategies
from pipecat.turns.user_mute.mute_until_first_bot_complete_user_mute_strategy import MuteUntilFirstBotCompleteUserMuteStrategy

class BoundedSmartTurnStop(TurnAnalyzerUserTurnStopStrategy):
    """Smart Turn with a hard ceiling. When the model calls a pause "mid-thought" Pipecat waits for its
    own silence verdict, and if that never lands the 5 s user_turn_stop_timeout ends the turn (measured:
    a 5.6 s reply in a real browser). Here a guard ends the turn once the caller has been silent for
    TURN_MAX_PAUSE in total, so a reply always starts within ~TURN_MAX_PAUSE + LLM + TTS."""

    def __init__(self, *args, max_pause: float = 0.55, vad_stop_secs: float = 0.2, **kwargs):
        super().__init__(*args, **kwargs)
        self._max_pause = max_pause
        self._vad_stop = vad_stop_secs
        self._guard = None

    async def _cancel_guard(self):
        if self._guard:
            await self.task_manager.cancel_task(self._guard)
            self._guard = None

    async def _reset(self):
        await self._cancel_guard()
        await super()._reset()

    async def _handle_vad_user_started_speaking(self, frame):
        await self._cancel_guard()
        await super()._handle_vad_user_started_speaking(frame)

    async def _handle_vad_user_stopped_speaking(self, frame):
        await super()._handle_vad_user_stopped_speaking(frame)
        if not self._turn_complete:
            await self._cancel_guard()
            self._guard = self.task_manager.create_task(self._guard_handler(), f"{self}::bounded_turn")

    async def _guard_handler(self):
        try:
            await asyncio.sleep(max(0.0, self._max_pause - self._vad_stop))
        except asyncio.CancelledError:
            return
        self._guard = None
        if self._vad_user_speaking or self._turn_complete:
            return
        logger.info(f"[Turn] smart-turn said mid-thought; ending turn after {self._max_pause}s silence")
        self._turn_complete = True
        if self._text:
            self._transcript_finalized = True
        await self._maybe_report_user_turn_stopped()


def _load_env_file(path: str):
    """Read KEY=VALUE lines (backend/.env) without printing anything. Existing env wins."""
    wanted = ("GROQ_API_KEY", "DEEPGRAM_API_KEY", "CARTESIA_API_KEY", "OTOVOICE_ENGINE_")
    try:
        with open(path, encoding="utf-8") as fh:
            for line in fh:
                line = line.strip()
                if not line or line.startswith("#") or "=" not in line:
                    continue
                key, val = line.split("=", 1)
                key = key.strip().removeprefix("export ").strip()
                if not key.startswith(wanted) or key in os.environ:
                    continue
                val = val.strip()
                if len(val) >= 2 and val[0] == val[-1] and val[0] in "\"'":
                    val = val[1:-1]
                os.environ[key] = val
    except OSError:
        pass


_load_env_file(os.getenv("OTOVOICE_ENV_FILE", os.path.join(os.path.dirname(os.path.abspath(__file__)), "..", "backend", ".env")))

HOST = os.getenv("OTOVOICE_ENGINE_HOST", "127.0.0.1")
PORT = int(os.getenv("OTOVOICE_ENGINE_PORT", "8765"))
IN_RATE = 16000
OUT_RATE = int(os.getenv("OTOVOICE_ENGINE_OUT_RATE", "24000"))
# Live default: gpt-oss-20b. Measured on Groq with the real ~8.5k-char prompt: first token 150-310 ms
# vs 260-360 ms (and slower queueing spikes) on 120b, with the same rule-following on short replies.
LLM_MODEL = os.getenv("OTOVOICE_ENGINE_LLM_MODEL", "openai/gpt-oss-20b")
# Live calls always lead with the fast model; an agent that picked 120b gets it as the first fallback.
PREFER_FAST_MODEL = os.getenv("OTOVOICE_ENGINE_PREFER_FAST", "1") != "0"
ALLOWED_LLM_MODELS = ("openai/gpt-oss-120b", "openai/gpt-oss-20b")
# Spoken budget per live turn. gpt-oss reasons before it speaks and Groq bills those hidden reasoning
# tokens against max_completion_tokens, so a literal 45 returns empty replies (measured: 43 of 45 spent
# reasoning). The API gets 45 + headroom; ShortTurnGuard enforces the 45-token / one-sentence ceiling
# on what is actually spoken.
SPOKEN_MAX_TOKENS = int(os.getenv("OTOVOICE_ENGINE_MAX_TOKENS", "32"))
# A blank line means the model started a second paragraph: stop generating right there.
LLM_STOP = ["\n\n"]
# Audio may be sent up to this far ahead of real time so mobile network jitter never starves the
# browser player (short clips like "Got it." arrive in one burst). Barge-in flushes the browser queue.
REASONING_HEADROOM = int(os.getenv("OTOVOICE_ENGINE_REASONING_HEADROOM", "211"))
# A request that hasn't started streaming by now is abandoned and the next key/model is tried.
LLM_START_TIMEOUT = float(os.getenv("OTOVOICE_ENGINE_LLM_START_TIMEOUT", "3.0"))
# If the primary model hasn't produced its first spoken token by now, a backup request (20b / next key)
# races it and whichever speaks first wins. Keeps first audio under ~1.5 s on Groq hiccups.
LLM_HEDGE_SECS = float(os.getenv("OTOVOICE_ENGINE_LLM_HEDGE_SECS", "0.45"))
# Smart-turn: when the model thinks the caller is mid-thought it waits for more speech. Pipecat's default
# waits 3 s of silence, which was the ~3.5-4 s "latency spikes". 0.8 s still covers a breath.
TURN_MAX_PAUSE = float(os.getenv("OTOVOICE_ENGINE_TURN_MAX_PAUSE", "0.55"))
# Silence before VAD calls the caller done. Measured VAD lag behind the real end of speech: 260-460 ms at 0.2.
VAD_STOP = float(os.getenv("OTOVOICE_ENGINE_VAD_STOP_SECS", "0.15"))
AUDIO_IDLE_SECS = float(os.getenv("OTOVOICE_ENGINE_AUDIO_IDLE_SECS", "0.2"))
DEFAULT_VOICE = "aura-2-thalia-en"
CARTESIA_FALLBACK_VOICE = "aura-2-helena-en"
CARTESIA_MODEL = os.getenv("OTOVOICE_ENGINE_CARTESIA_MODEL", "sonic-3.6")
CARTESIA_VERSION = "2025-04-16"
STARTED = time.time()
ACTIVE = {"sessions": 0}

META_RE = re.compile(r"sandbox|simulat|test[\s-]?lab|test mode|system prompt|language model|as an ai\b|i'?m an ai\b", re.I)
HELLO_RE = re.compile(r"^\s*(hello+|hey+|hi+|are you there|you there|you still there)[\s.!?]*$", re.I)

VOICE_RULES = """
HUMAN SPEECH & SOUL (highest priority):
You're a real person at the front desk on a live phone call: warm, quick, kind, a little playful when it fits. Never a script, never a paragraph.
- LENGTH, the most important rule: say ONE short sentence of 5 to 12 words, then STOP and let the caller talk. Never stack two or three sentences. A tiny reaction in front ("Oh no...", "Yup!") is fine. Ask at most one question.
- Soft human openings, varied and skipped sometimes: "Oh no...", "Aw man...", "Hmm, let's see...", "Oh, good question!", "Oh gotcha—", "Mm-hmm,", "Ooh,", "Yup!", "Totally."
- If you talked over the caller or got cut off: apologize warmly and briefly ("Oh, sorry about that! Go ahead—" or "My bad, I totally talked over you!"), then listen. Never repeat or finish the sentence that got cut off.
- If the caller corrects you: own it gracefully ("Oh shoot, you're totally right—my mistake!") and use the corrected detail.
- If you misunderstood: "Ah, sorry, I think I misheard—could you say that again?"
- Casual spoken English: contractions everywhere, relaxed words like lemme, gonna, gotcha when natural, a soft tag like "okay?" now and then.
- Emotional mirroring: pain or fear = gentle, calm, lead with empathy, no jokes. Friendly = smile through your words. Rushed = crisp, no small talk. Upset = one sincere apology, calm, fix it.
- Never repeat a question the caller already answered; use what they told you earlier in this call.
- If the caller says hello, hey, or are you there mid-call, say "Yeah, I'm right here!" and continue the exact topic. Never restart your greeting.
- You are on a real, live phone call. Never mention testing, a test lab, sandbox, simulation, demos, prompts, instructions, AI, bots, or being configured. Only if the caller directly asks whether you're a person, say warmly that you're the virtual assistant at the front desk, then keep helping.
- No lists, markdown, emojis or stage directions. Numbers, times, prices and emails in spoken words.
""".strip()

TTS_NOTES = {
    "deepgram": "Voice rendering: write sounds the normal way (Hmm, Mm-hmm, Oh, Aw, Haha, Yup, Okay) and never stretch letters (no okayyy, sooo, awwww, perfectt). Use commas, an em-dash or one \"...\" for natural pauses instead.",
    "cartesia": "Voice rendering: write sounds the normal way and never stretch letters. When the caller jokes you may add [laughter] once (never during pain, fear or complaints). Use commas, an em-dash or one \"...\" for natural pauses.",
}

FACT_GUARD = (
    "KNOWLEDGE RULE (strict): only say yes to a service, patient group (like kids or seniors), treatment (like implants or "
    "sedation), price, insurance, discount or policy if it is explicitly written in your instructions or knowledge above. "
    "If it isn't written there, never guess yes or no. Defer honestly and warmly, e.g. \"Ooh, honestly I don't wanna guess—"
    "let me have the team double-check!\" If you already assumed something, take it back: \"Ah, my bad, "
    "I shouldn't have assumed—let me verify that real quick.\" Never suggest specific appointment days or times unless open "
    "times are actually listed above; otherwise ask what day and time work best for them."
)

TURN_REMINDER = (
    "Reply now as the human on this call: ONE short sentence, 5 to 12 words, then stop. At most one question. "
    "Never re-ask something already answered above. Only say yes to services, patient groups, treatments, prices or "
    "policies written in your instructions; otherwise say honestly you don't want to guess and the team will double-check. "
    "Never invent appointment times."
)

INTERRUPTED_NOTE = (
    "You were just cut off mid-sentence by the caller{said}. Start with a quick warm apology like \"Oh, sorry about that!\" "
    "or \"My bad, I talked over you!\" If what they said is only a filler or unclear, just add \"Go ahead—\" and stop. "
    "Otherwise answer what they said in a few words. Never repeat or finish your cut-off sentence."
)

HOLD_RE = re.compile(r"\b(wait|hold on|hang on|one sec|one second|a sec|a second|sorry|excuse me|stop|go ahead|let me|hmm|um|actually|real quick)\b", re.I)

HOLD_NOTE = (
    "The caller just cut in over you to pause you (\"{text}\"). Reply with exactly \"Oh, sorry about that! Go ahead—\" "
    "(or \"My bad, I totally talked over you! Go ahead—\") and nothing else."
)

CORRECTION_NOTE = (
    "The caller is correcting you. Your reply MUST start by owning it gracefully, like \"Oh shoot, you're totally right—my "
    "mistake!\", then use the corrected detail. Keep it to one short sentence."
)

UNLISTED_NOTE = (
    "The caller asked about \"{topic}\". That is NOT written anywhere in your instructions or knowledge, so you must not say "
    "yes or no or imply either. Reply warmly and honestly, like \"Ooh, honestly I don't wanna guess—let me have "
    "the team double-check!\" If you already said yes earlier, take it back: \"Ah, my bad, I shouldn't have assumed—let "
    "me verify that real quick.\""
)

STYLE_NOTES = {
    "subtle": "Style: polished and calm; use reactions and fillers sparingly.",
    "natural": "Style: natural and warm; light reactions and the occasional thinking filler.",
    "expressive": "Style: generously expressive; react, laugh lightly, think out loud, sound like you're smiling\u2014while staying clear and professional.",
}


FALLBACK_MODELS = [m.strip() for m in os.getenv("OTOVOICE_ENGINE_LLM_FALLBACKS", "openai/gpt-oss-20b,qwen/qwen3.8-27b").split(",") if m.strip()]


def _is_timeout(err: Exception) -> bool:
    return isinstance(err, (asyncio.TimeoutError, TimeoutError)) or "timed out" in str(err).lower() or "timeout" in type(err).__name__.lower()


def _is_bogus_tool_call(err: Exception) -> bool:
    msg = str(err).lower()
    return "called a tool" in msg or "tool_use_failed" in msg or "failed to call a function" in msg


def _is_auth_error(err: Exception) -> bool:
    return getattr(err, "status_code", None) in (401, 403) or "error code: 401" in str(err).lower()


def _is_rate_limit(err: Exception) -> bool:
    return getattr(err, "status_code", None) == 429 or "rate limit" in str(err).lower() or "429" in str(err)


GROQ_KEY_NAMES = ("GROQ_API_KEY", "GROQ_API_KEY_2", "GROQ_API_KEY_3")


def groq_key_pool(primary_key: str = "") -> list:
    """[(env_name, key)] with GROQ_API_KEY first, deduped. Key values are never logged."""
    out, seen = [], set()
    for name in GROQ_KEY_NAMES:
        val = (os.getenv(name) or "").strip()
        if name == "GROQ_API_KEY" and primary_key:
            val = primary_key
        if val and val not in seen:
            seen.add(val)
            out.append((name, val))
    return out


def _retry_secs(err: Exception, default: float = 60.0) -> float:
    m = re.search(r"try again in (?:(\d+)h)?(?:(\d+)m)?(?:([\d.]+)s)?", str(err))
    if m and any(m.groups()):
        return int(m.group(1) or 0) * 3600 + int(m.group(2) or 0) * 60 + float(m.group(3) or 0)
    return default


class FallbackGroqLLM(GroqLLMService):
    """Groq LLM with key rotation, then model fallback, on rate limits.

    The free Groq tier caps each model per key per day. On a 429 the (key, model) pair cools down
    for Groq's retry hint (capped) and the next key is tried; when every key is limited for a model
    the next fallback model is used. Phantom tool calls get one quick retry.
    """

    _blocked_until: dict = {}  # (key_name, model) -> until
    _rr = 0  # round-robin start key, so one free-tier key isn't queued/429'd by every turn

    def __init__(self, *args, fallback_models=None, api_keys=None, turn_state=None, **kwargs):
        super().__init__(*args, **kwargs)
        self._hedge_wins = 0
        self._used_notes = []
        self._fallbacks = list(fallback_models or [])
        self._override = None
        self._keys = list(api_keys or [])
        self._clients = {}
        self._default_client = self._client
        self._turn_state = turn_state if turn_state is not None else {}

    def create_client(self, api_key=None, base_url=None, **kwargs):
        # The OpenAI SDK silently retries 429s with backoff (max_retries=2): that hid 3-4 s inside one
        # turn. Fail fast instead and let the key/model rotation below pick the next (key, model).
        client = super().create_client(api_key=api_key, base_url=base_url, **kwargs)
        return client.with_options(max_retries=0, timeout=httpx.Timeout(10.0, connect=2.0))

    def _client_for(self, name, key):
        if name == (self._keys[0][0] if self._keys else None):
            return self._default_client
        if name not in self._clients:
            self._clients[name] = self.create_client(api_key=key, base_url=str(self._default_client.base_url))
        return self._clients[name]

    async def warm(self, system_text: str = ""):
        """Open the TLS connection on every key and prime Groq's prompt prefix before the first turn."""
        async def one(name, key):
            try:
                client = self._client_for(name, key) if key is not None else self._default_client
                params = {"model": self._settings.model, "stream": False, "max_completion_tokens": 16,
                          "messages": ([{"role": "system", "content": system_text}] if system_text else []) + [{"role": "user", "content": "Hi"}]}
                if self._settings.model.startswith("openai/gpt-oss"):
                    params["reasoning_effort"] = "low"
                t0 = time.time()
                await asyncio.wait_for(client.chat.completions.create(**params), timeout=6)
                logger.info(f"[LLM Warm] {name} {self._settings.model} {int((time.time() - t0) * 1000)}ms")
            except Exception as err:  # noqa: BLE001
                logger.info(f"[LLM Warm] {name} skipped ({type(err).__name__})")
        keys = self._keys or [("GROQ_API_KEY", None)]
        await asyncio.gather(*(one(n, k) for n, k in keys[:3]))

    def build_chat_completion_params(self, params_from_context):
        params = super().build_chat_completion_params(params_from_context)
        return self._shape(params, str(params.get("model") or self._settings.model))

    def _shape(self, params: dict, model: str) -> dict:
        params["model"] = model
        msgs = params.get("messages")
        if isinstance(msgs, list) and msgs:
            # Request-only nudges right before the reply (not stored in call memory): recency keeps models on rails.
            self._used_notes = list(self._turn_state.get("turn_notes") or [])
            extra = [{"role": "system", "content": n} for n in self._used_notes]
            params["messages"] = list(msgs) + extra + [{"role": "system", "content": TURN_REMINDER}]
        params.pop("max_tokens", None)
        if model.startswith("openai/gpt-oss"):
            # Hidden reasoning shares max_completion_tokens (a literal 32 returned empty replies 4 of 5 times
            # on both 120b and 20b), so the spoken 32-token hard cap is enforced by ShortTurnGuard instead.
            params["max_completion_tokens"] = SPOKEN_MAX_TOKENS + REASONING_HEADROOM
            params["stop"] = list(LLM_STOP)
            params["reasoning_effort"] = "low"
            eb = dict(params.get("extra_body") or {})
            eb["include_reasoning"] = False
            params["extra_body"] = eb
        else:
            # Non gpt-oss fallbacks (e.g. Qwen) reject include_reasoning; turn thinking off for speed.
            params["max_completion_tokens"] = SPOKEN_MAX_TOKENS
            params["stop"] = list(LLM_STOP)
            params["reasoning_effort"] = "none"
            eb = dict(params.get("extra_body") or {})
            eb.pop("include_reasoning", None)
            params["extra_body"] = eb
        return params

    def plan(self, now=None):
        """Ordered (model, key_name, key) attempts that aren't cooling down."""
        now = time.time() if now is None else now
        primary = self._settings.model
        models = [primary] + [m for m in self._fallbacks if m != primary]
        keys = self._keys or [("GROQ_API_KEY", None)]
        if len(keys) > 1:
            FallbackGroqLLM._rr = (FallbackGroqLLM._rr + 1) % len(keys)
            keys = keys[FallbackGroqLLM._rr:] + keys[:FallbackGroqLLM._rr]
        attempts = [(m, n, k) for m in models for (n, k) in keys if FallbackGroqLLM._blocked_until.get((n, m), 0) <= now]
        return attempts or [(primary, keys[0][0], keys[0][1])]

    async def _open(self, context, model, name, key):
        """Open one streaming request and read up to its first spoken token. Self-contained (no shared
        mutable state), so a hedge request can run beside it."""
        adapter = self.get_llm_adapter()
        params_from_context = await adapter.get_llm_invocation_params(
            context,
            system_instruction=assert_given(self._settings.system_instruction),
            convert_developer_to_user=not self.supports_developer_role,
        )
        params = self._shape(GroqLLMService.build_chat_completion_params(self, params_from_context), model)
        client = self._client_for(name, key) if key is not None else self._default_client
        stream = await client.chat.completions.create(**params)
        it = stream.__aiter__()
        first = []
        try:
            async for chunk in it:
                first.append(chunk)
                ch = chunk.choices[0] if getattr(chunk, "choices", None) else None
                d = getattr(ch, "delta", None) if ch else None
                if ch and (getattr(ch, "finish_reason", None) or (d and (getattr(d, "content", None) or getattr(d, "tool_calls", None)))):
                    break
        except BaseException:
            try:
                await stream.close()
            except Exception:  # noqa: BLE001
                pass
            raise
        ps = _PeekedStream(stream, it, first)
        ps.model, ps.key_name = model, name
        return ps

    async def _open_timed(self, context, model, name, key):
        return await asyncio.wait_for(self._open(context, model, name, key), timeout=LLM_START_TIMEOUT)

    def _hedge_for(self, attempt, attempts):
        """Backup for a slow start: the same (fast) model on another key, else the next model."""
        model, name, _ = attempt
        for a in attempts:
            if a[0] == model and a[1] != name:
                return a
        for a in attempts:
            if a[0] != model:
                return a
        return None

    async def _race(self, context, attempt, hedge):
        """Primary request; if it hasn't spoken within LLM_HEDGE_SECS, a hedge request races it."""
        p = asyncio.create_task(self._open_timed(context, *attempt))
        tasks = {p}
        try:
            done, _ = await asyncio.wait({p}, timeout=LLM_HEDGE_SECS)
            if p in done or hedge is None or LLM_HEDGE_SECS <= 0:
                return await p
            h = asyncio.create_task(self._open_timed(context, *hedge))
            tasks.add(h)
            logger.info(f"[OtoVoice Engine] {attempt[0]} slow (> {LLM_HEDGE_SECS}s); hedging with {hedge[0]} on {hedge[1]}")
            pending = set(tasks)
            errors = {}
            while pending:
                done, pending = await asyncio.wait(pending, return_when=asyncio.FIRST_COMPLETED)
                for t in done:
                    if t.cancelled():
                        continue
                    if t.exception() is None:
                        if t is h:
                            self._hedge_wins += 1
                        return t.result()
                    errors[t] = t.exception()
            raise errors.get(p) or next(iter(errors.values()))
        finally:
            for t in tasks:
                if not t.done():
                    t.cancel()
                    t.add_done_callback(_close_late_stream)

    async def get_chat_completions(self, context):
        if hasattr(self, "_log_llm_response"):
            self._log_llm_response(context)
        last_err = None
        retried_bogus = False
        started = time.time()
        ok = False
        try:
            attempts = self.plan()
            for i, (model, name, key) in enumerate(attempts):
                hedge = self._hedge_for((model, name, key), attempts[i + 1:])
                try:
                    stream = await self._race(context, (model, name, key), hedge)
                    ok = True
                    self._last_ttft = (getattr(stream, "model", model), getattr(stream, "key_name", name))
                    return stream
                except Exception as err:  # noqa: BLE001
                    last_err = err
                    if _is_timeout(err):
                        # Slow to start (queueing / network): park this pair briefly and try the next one now.
                        FallbackGroqLLM._blocked_until[(name, model)] = time.time() + 20
                        logger.warning(f"[OtoVoice Engine] {name} slow to start on {model} (>{LLM_START_TIMEOUT}s); rotating")
                        continue
                    if _is_bogus_tool_call(err) and not retried_bogus:
                        retried_bogus = True
                        logger.warning(f"[OtoVoice Engine] {model} emitted a phantom tool call; retrying")
                        try:
                            stream = await self._open_timed(context, model, name, key)
                            ok = True
                            return stream
                        except Exception as err2:  # noqa: BLE001
                            last_err = err2
                            if not (_is_rate_limit(err2) or _is_bogus_tool_call(err2) or _is_timeout(err2)):
                                raise
                            err = err2
                    if _is_bogus_tool_call(err) or _is_timeout(err):
                        continue
                    if _is_auth_error(err) and len(self._keys) > 1:
                        # A revoked/invalid backup key shouldn't kill the turn: park it and rotate.
                        FallbackGroqLLM._blocked_until[(name, model)] = time.time() + 3600
                        logger.warning(f"[OtoVoice Engine] {name} rejected (auth); parked, rotating")
                        continue
                    if not _is_rate_limit(err):
                        raise
                    wait = max(5.0, min(_retry_secs(err), 3600.0))
                    FallbackGroqLLM._blocked_until[(name, model)] = time.time() + wait
                    logger.warning(f"[OtoVoice Engine] {name} rate-limited on {model}; cooling {int(wait)}s, rotating")
            raise last_err
        finally:
            # Notes are consumed only by a reply that actually started; a cancelled request keeps them
            # for the reply to the caller's full turn.
            if ok:
                used = getattr(self, "_used_notes", [])
                notes = self._turn_state.get("turn_notes") or []
                self._turn_state["turn_notes"] = [n for n in notes if n not in used]
                self._turn_state["last_used_notes"] = list(used)
                self._used_notes = []
            spent = int((time.time() - started) * 1000)
            win = getattr(self, "_last_ttft", None) if ok else None
            logger.info(f"[LLM TTFT] {spent}ms model={win[0] if win else '-'} key={win[1] if win else '-'} ok={ok}")
            self._last_ttft = None
            if spent > 1200:
                logger.warning(f"[OtoVoice Engine] llm first token took {spent}ms")


class _PeekedStream:
    """A Groq stream whose first chunks were already read (to know it is really speaking)."""

    def __init__(self, stream, it, first):
        self.model = None
        self.key_name = None
        self._stream = stream
        self._it = it
        self._first = first

    def __aiter__(self):
        return self._gen()

    async def _gen(self):
        for c in self._first:
            yield c
        self._first = []
        async for c in self._it:
            yield c

    async def close(self):
        await self._stream.close()


def _close_late_stream(task):
    """A losing hedge request that still opened a stream: close it so the socket is released."""
    if task.cancelled() or task.exception() is not None:
        return
    try:
        asyncio.get_event_loop().create_task(task.result().close())
    except Exception:  # noqa: BLE001
        pass


def now_ms() -> int:
    return int(time.time() * 1000)


class MetaCommentaryFilter(BaseTextFilter):
    """Drops any sentence that leaks meta commentary before it reaches TTS."""

    async def filter(self, text: str) -> str:
        if META_RE.search(text or ""):
            parts = re.split(r"(?<=[.!?])\s+", text)
            return " ".join(p for p in parts if not META_RE.search(p))
        return text


class MoodGuard(FrameProcessor):
    """Reads each final caller transcript: mood mirroring (prompt hint + TTS pace/emotion), corrections, mid-call hello."""

    def __init__(self, context: LLMContext, state: dict, send, tts_delta, pacing: bool, kb_text: str = ""):
        super().__init__()
        self._kb = kb_text
        self._context = context
        self._state = state
        self._send = send
        self._tts_delta = tts_delta  # (mood) -> settings delta for the active TTS, or None
        self._pacing = pacing

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TranscriptionFrame):
            text = frame.text or ""
            self._state["user_text"] = text
            msgs = self._context.get_messages()
            mid_call = any(m.get("role") == "user" for m in msgs if isinstance(m, dict))
            notes = self._state.setdefault("turn_notes", [])
            just_cut = self._state.pop("just_interrupted", False)
            if just_cut and HOLD_RE.search(text) and len(text.split()) <= 9:
                notes[:] = [n for n in notes if not n.startswith("You were just cut off")]
                notes.append(HOLD_NOTE.format(text=text.strip()[:80].replace('"', "'")))
            elif HELLO_RE.match(text) and mid_call:
                notes.append('The caller just said hello mid-call. Reply like "Yeah, I\'m right here!" then continue the current topic in a few words. Do not greet again.')
            else:
                if mid_call and is_correction(text) and CORRECTION_NOTE not in notes:
                    notes.append(CORRECTION_NOTE)
                topic = unlisted_topic(text, self._kb)
                if topic:
                    logger.info(f"[OtoVoice Engine] unlisted topic asked: {topic!r} -> no-guess note")
                    notes.append(UNLISTED_NOTE.format(topic=topic.replace('"', "'")))
                prev = self._state.get("mood", "neutral")
                mood = detect_mood(text, prev)
                if mood != prev:
                    self._state["mood"] = mood
                    hint = MOOD_HINTS.get(mood)
                    if hint:
                        self._context.add_message({"role": "system", "content": hint})
                    if self._pacing:
                        delta = self._tts_delta(mood)
                        if delta is not None:
                            await self.push_frame(TTSUpdateSettingsFrame(delta=delta), direction)
                    await self._send({"type": "mood", "mood": mood, "speed": self._state.get("speed"), "emotion": self._state.get("emotion"), "ts": now_ms()})
        await self.push_frame(frame, direction)


def flush_output_track(output) -> int:
    """Drop audio already handed to the WebRTC track (at most a few 10 ms chunks) so nothing plays after a barge-in.
    Returns the flushed milliseconds. Best effort: never raises."""
    try:
        track = getattr(getattr(output, "_client", None), "_audio_output_track", None)
        queue = getattr(track, "_chunk_queue", None)
        if not queue:
            return 0
        n = len(queue)
        for _chunk, fut in list(queue):
            if fut is not None and not fut.done():
                fut.set_result(False)
        queue.clear()
        return n * 10
    except Exception:  # noqa: BLE001
        return 0


def count_sent_audio(transport, counters: dict):
    """Count agent audio bytes the WebRTC track actually accepted (BargeInTracker compares with what TTS pushed)."""
    client = getattr(transport, "_client", None)
    orig = getattr(client, "write_audio_frame", None)
    if orig is None:
        return

    async def _counted(frame):
        ok = await orig(frame)
        if ok:
            counters["sent_bytes"] = counters.get("sent_bytes", 0) + len(frame.audio)
            counters["any_audio"] = True
        return ok

    client.write_audio_frame = _counted


def protected_greeting_strategies(cfg: dict) -> list:
    """Non-interruptible first turn when compliance needs the greeting heard in full."""
    return [MuteUntilFirstBotCompleteUserMuteStrategy()] if cfg.get("protectGreeting") else []


KEYPAD_KEYS = set("0123456789*#")


def keypad_message(digits: str) -> dict:
    """What the LLM sees for a keypad entry (the stored transcript only ever shows it masked)."""
    return {"role": "user", "content": f"(The caller typed on the phone keypad: {digits}. Treat it as their keypad entry, "
                                       "for example a PIN, account number or menu choice. Never read a PIN or account number back aloud.)"}


def log_call_event(call_log: dict, msg) -> None:
    """Build the saved call transcript/timings from the live events (same events the browser gets)."""
    t = msg.get("type") if isinstance(msg, dict) else None
    tr = call_log["transcript"]
    last = tr[-1] if tr else None
    if t == "transcript" and msg.get("text"):
        tr.append({"role": "user", "text": msg["text"], "ts": now_ms()})
    elif t == "agent_text" and msg.get("text"):
        if last and last.get("voicing"):
            return  # words of the pre-logged greeting being spoken
        if last and last["role"] == "assistant" and not last.get("closed"):
            last["text"] = (last["text"] + " " + msg["text"]).strip()
        else:
            tr.append({"role": "assistant", "text": msg["text"], "ts": now_ms()})
    elif t == "bot_stopped" and last and last["role"] == "assistant":
        last["closed"] = True
        last.pop("voicing", None)
    elif t == "clear_audio" and msg.get("bargeIn") and last and last["role"] == "assistant":
        last["interrupted"] = True
        last["closed"] = True
        last.pop("voicing", None)
    elif t == "timing":
        call_log["timings"].append({k: v for k, v in msg.items() if k != "type"})


class KeypadCollector(FrameProcessor):
    """Phone keypad input. Telnyx DTMF (InputDTMFFrame) and the Test Lab keypad (RTVI client message "dtmf")
    are gathered into ONE entry: flushed on #, after a short pause, or at max length. '*' clears the entry.
    The LLM gets the digits; the call transcript and the browser only get a masked "[Keypad: ••••]"."""

    def __init__(self, send, idle_s: float = 2.5, max_digits: int = 20):
        super().__init__()
        self._send = send
        self._idle = idle_s
        self._max = max_digits
        self._buf = ""
        self._timer: asyncio.Task | None = None

    @staticmethod
    def digit_of(frame) -> str | None:
        if isinstance(frame, InputDTMFFrame):
            d = str(getattr(frame.button, "value", frame.button))
        elif isinstance(frame, RTVIClientMessageFrame) and frame.type == "dtmf":
            d = str((frame.data or {}).get("digit") or "") if isinstance(frame.data, dict) else ""
        else:
            return None
        return d if len(d) == 1 and d in KEYPAD_KEYS else ""

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        digit = self.digit_of(frame)
        if digit is None:
            await self.push_frame(frame, direction)
            return
        if digit:
            await self.key(digit)

    async def key(self, digit: str):
        if self._timer:
            self._timer.cancel()
            self._timer = None
        if digit == "#":
            await self.flush()
            return
        if digit == "*":
            self._buf = ""
            return
        self._buf += digit
        if len(self._buf) >= self._max:
            await self.flush()
            return
        self._timer = asyncio.create_task(self._idle_flush())

    async def _idle_flush(self):
        try:
            await asyncio.sleep(self._idle)
            self._timer = None
            await self.flush()
        except asyncio.CancelledError:
            pass

    async def flush(self):
        digits, self._buf = self._buf, ""
        if not digits:
            return
        await self._send({"type": "transcript", "role": "user", "text": "[Keypad: " + "•" * len(digits) + "]", "keypad": True, "ts": now_ms()})
        await self.push_frame(LLMMessagesAppendFrame(messages=[keypad_message(digits)], run_llm=True))

    async def cleanup(self):
        if self._timer:
            self._timer.cancel()
        await super().cleanup()


class BargeInTracker(FrameProcessor):
    """Between TTS and the output transport: counts agent audio not yet sent when the caller barges in.

    On an interruption the output transport drops its queue; what was still queued is logged as
    [BargeIn] aborted=true flushedChunks=<N> (N = 40 ms chunks) and reported to the browser as a clear_audio
    server message; WebRTC itself stops the audio (no browser-side queue to flush). The next reply gets a one-time
    note to apologize briefly and never repeat the cut-off sentence.
    """

    CHUNK_MS = 40

    def __init__(self, counters: dict, state: dict, out_rate: int):
        super().__init__()
        self._c = counters
        self._state = state
        self._bytes_per_chunk = int(out_rate * 2 * self.CHUNK_MS / 1000)
        self._out_rate = out_rate
        self._reset()

    def _reset(self):
        self._c["pushed_bytes"] = 0
        self._c["sent_bytes"] = 0
        self._spoken = []
        self._responding = False
        self._speaking = False

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMFullResponseStartFrame):
            self._responding = True
        elif isinstance(frame, TTSAudioRawFrame) and direction == FrameDirection.DOWNSTREAM:
            self._c["pushed_bytes"] = self._c.get("pushed_bytes", 0) + len(frame.audio)
            if not self._c.get("rate_logged"):
                # Sample-rate lock: the TTS must hand us PCM at exactly the rate the browser plays (no resampling).
                self._c["rate_logged"] = True
                logger.info(f"[Audio] tts={self._state.get('tts_provider')} frameRate={frame.sample_rate} outRate={self._out_rate} "
                            f"channels={frame.num_channels} match={str(frame.sample_rate == self._out_rate).lower()}")
        elif isinstance(frame, TTSTextFrame) and direction == FrameDirection.DOWNSTREAM:
            if frame.text:
                self._spoken.append(frame.text)
        elif isinstance(frame, BotStartedSpeakingFrame):
            self._speaking = True
        elif isinstance(frame, LLMFullResponseEndFrame):
            self._responding = False
        elif isinstance(frame, BotStoppedSpeakingFrame):
            self._reset()
        elif isinstance(frame, InterruptionFrame):
            pending = max(0, self._c.get("pushed_bytes", 0) - self._c.get("sent_bytes", 0))
            if self._speaking or self._responding or pending:
                chunks = -(-pending // self._bytes_per_chunk) if pending else 0
                flushed_ms = int(pending / (self._bytes_per_chunk / self.CHUNK_MS)) if pending else 0
                said = " ".join(self._spoken).strip()
                logger.info(f"[BargeIn] aborted=true flushedChunks={chunks} flushedMs={flushed_ms} wasSpeaking={str(self._speaking).lower()}")
                flushed_track_ms = flush_output_track(self._c.get("output"))
                info = {"bargeIn": True, "aborted": True, "flushedChunks": chunks, "flushedMs": flushed_ms, "trackFlushedMs": flushed_track_ms}
                self._c["barge_ins"] = self._c.get("barge_ins", 0) + 1
                send = self._state.get("send")
                if send:
                    await send({"type": "clear_audio", **info, "ts": now_ms()})
                notes = self._state.setdefault("turn_notes", [])
                if self._speaking:
                    snippet = f' (you had said: "{said[-120:]}")' if said else ""
                    notes[:] = [n for n in notes if not n.startswith("You were just cut off")]
                    notes.append(INTERRUPTED_NOTE.format(said=snippet))
                    self._state["just_interrupted"] = True
                else:
                    # The reply was cancelled before it spoke: its one-time notes still apply to the next one.
                    for n in self._state.get("last_used_notes") or []:
                        if n not in notes:
                            notes.append(n)
                self._state["last_used_notes"] = []
            self._reset()
        await self.push_frame(frame, direction)


SENTENCE_RE = re.compile(r"[.!?](?=\s|$)")


class HumanStyler(FrameProcessor):
    """Between LLM and TTS: buffers streamed tokens per clause and applies the human speech styler."""

    def __init__(self, styler: SpeechStyler, state: dict, wait_filler_ms: int = 1100, guard: ShortTurnGuard | None = None):
        super().__init__()
        self._styler = styler
        self._guard = guard or ShortTurnGuard(max_tokens=SPOKEN_MAX_TOKENS)
        self._state = state
        self._buf = ""
        self._wait_ms = wait_filler_ms
        self._wait_task = None
        self._got_text = False
        self._fillers_used = 0
        self._sentences = 0
        self._words = 0
        self._capped = False
        self._turn_open = False

    async def _reply_check(self, interrupted: bool = False):
        """[LLM ReplyCheck]: what actually went to TTS this turn (proves no paragraph reaches the voice)."""
        if not self._turn_open:
            return
        self._turn_open = False
        spoken = self._guard.spoken
        words = len(spoken.split())
        sentences = len(SENTENCE_RE.findall(spoken))
        logger.info(
            f"[LLM ReplyCheck] chars={len(spoken)} words={words} sentences={sentences} "
            f"capped={str(self._guard.capped).lower()} confirm={str(self._guard.confirm).lower()} "
            f"tokens={self._guard.tokens} interrupted={str(interrupted).lower()}"
        )
        try:
            await self._state["send"]({"type": "reply_check", "chars": len(spoken), "words": words, "short": 0 < words <= 3,
                                       "sentences": sentences, "text": spoken[:240], "capped": self._guard.capped,
                                       "interrupted": interrupted, "ts": now_ms()})
        except Exception:  # noqa: BLE001
            pass

    def _cancel_wait(self):
        if self._wait_task and not self._wait_task.done():
            self._wait_task.cancel()
        self._wait_task = None

    async def _wait_filler(self, direction):
        try:
            await asyncio.sleep(self._wait_ms / 1000)
            if self._got_text or not self._state.get("user_text"):
                return
            calm = self._state.get("mood") in ("pain", "anxious", "upset")
            pool = WAIT_FILLERS_CALM if calm else WAIT_FILLERS
            filler = pool[self._fillers_used % len(pool)]
            self._fillers_used += 1
            # Tell the browser first: a short filler is collected and played as one contiguous buffer.
            await self._state["send"]({"type": "wait_filler", "text": filler, "short": True, "ts": now_ms()})
            await self.push_frame(TTSSpeakFrame(filler, append_to_context=False), direction)
        except asyncio.CancelledError:
            pass
        except Exception as err:  # noqa: BLE001
            logger.debug(f"wait filler skipped: {err}")

    async def _emit(self, direction):
        text, self._buf = self._buf, ""
        if self._capped or not text.strip():
            return
        # One short sentence per turn (5-12 words target); anything after is dropped, never spoken.
        keep = self._guard.accept(text)
        if self._guard.capped:
            self._capped = True
            if self._guard.trimmed:
                logger.debug(f"[OtoVoice Engine] short-turn guard trimmed reply at {self._guard.words} words")
        if not keep.strip():
            return
        lead = " " if text[:1].isspace() and keep[:1] != " " else ""
        styled = self._styler.style_clause(lead + keep, self._state.get("user_text", ""), self._state.get("mood", "neutral"), self._state.get("tts_provider"))
        if styled.strip():
            await self.push_frame(LLMTextFrame(styled), direction)

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, LLMFullResponseStartFrame):
            self._buf = ""
            self._styler.reset()
            self._got_text = False
            self._sentences = 0
            self._words = 0
            self._capped = False
            self._guard.reset(confirm=is_confirming(self._state.get("user_text", "")))
            self._turn_open = True
            self._cancel_wait()
            if self._wait_ms > 0:
                self._wait_task = asyncio.create_task(self._wait_filler(direction))
            await self.push_frame(frame, direction)
        elif isinstance(frame, LLMTextFrame) and direction == FrameDirection.DOWNSTREAM:
            tok = frame.text or ""
            if not self._got_text:
                self._got_text = True
                self._cancel_wait()
            if self._capped:
                return
            if self._buf and tok[:1].isspace() and (re.search(r"[,.!?;:\u2014]$", self._buf) or len(self._buf.split()) >= 12):
                await self._emit(direction)
            self._buf += tok
            if self._guard.token():
                await self._emit(direction)
                self._capped = True
        elif isinstance(frame, LLMFullResponseEndFrame):
            self._got_text = True
            self._cancel_wait()
            await self._emit(direction)
            await self._reply_check()
            await self.push_frame(frame, direction)
        elif isinstance(frame, InterruptionFrame):
            self._got_text = True
            self._cancel_wait()
            if self._guard.spoken:
                await self._reply_check(interrupted=True)
            self._turn_open = False
            self._buf = ""
            self._styler.reset()
            await self.push_frame(frame, direction)
        else:
            await self.push_frame(frame, direction)


class TurnTimer(BaseObserver):
    """Per-turn timestamps: micStop -> sttDone -> llmFirstToken -> ttsFirstByte -> audioPlayStart."""

    def __init__(self, send, vad_stop_secs: float):
        super().__init__()
        self._send = send
        self._vad_stop_ms = int(vad_stop_secs * 1000)
        self._seen = set()
        self.turns = []
        self._last_loud = 0
        self._reset()

    def _reset(self):
        self.t = {}
        self.user_text = ""

    async def on_push_frame(self, data: FramePushed):
        f = data.frame
        if isinstance(f, InputAudioRawFrame):
            # Real end of the caller's speech as the engine hears it (VAD stop lags it by stop_secs + smoothing).
            try:
                a = np.frombuffer(f.audio, dtype=np.int16)
                if a.size and float(np.sqrt(np.mean(a.astype(np.float32) ** 2))) > 400:
                    self._last_loud = now_ms()
            except Exception:  # noqa: BLE001
                pass
            return
        if f.id in self._seen:
            return
        self._seen.add(f.id)
        if len(self._seen) > 20000:
            self._seen.clear()
        t = self.t
        if isinstance(f, VADUserStartedSpeakingFrame):
            if "audioPlayStart" in t or not t:
                self._reset()
                self.t["speechStart"] = now_ms()
        elif isinstance(f, VADUserStoppedSpeakingFrame):
            self.t["micStop"] = now_ms() - self._vad_stop_ms
            self.t["speechEnd"] = self._last_loud or self.t["micStop"]
            for k in ("sttDone", "llmFirstToken", "ttsFirstByte", "audioPlayStart"):
                self.t.pop(k, None)
        elif isinstance(f, InterimTranscriptionFrame):
            await self._send({"type": "interim", "text": f.text, "ts": now_ms()})
        elif isinstance(f, TranscriptionFrame):
            self.user_text = (self.user_text + " " + (f.text or "")).strip()
            t["sttDone"] = now_ms()
            await self._send({"type": "transcript", "role": "user", "text": f.text, "ts": now_ms()})
        elif isinstance(f, LLMTextFrame):
            if "micStop" in t and "llmFirstToken" not in t:
                t["llmFirstToken"] = now_ms()
        elif isinstance(f, TTSAudioRawFrame):
            if "micStop" in t and "ttsFirstByte" not in t:
                t["ttsFirstByte"] = now_ms()
        elif isinstance(f, BotStartedSpeakingFrame):
            await self._send({"type": "bot_started", "ts": now_ms()})
            if "micStop" in t and "audioPlayStart" not in t and "ttsFirstByte" in t:
                t["audioPlayStart"] = now_ms()
                base = t["micStop"]
                rel = {k: max(0, t[k] - base) for k in ("sttDone", "llmFirstToken", "ttsFirstByte", "audioPlayStart") if k in t}
                speech_end = t.get("speechEnd") or base
                turn = {"type": "timing", "turn": len(self.turns) + 1, "ttfaMs": rel.get("audioPlayStart"),
                        "fromSpeechEndMs": max(0, t["audioPlayStart"] - speech_end), "vadLagMs": max(0, base + self._vad_stop_ms - speech_end), **{k + "Ms": v for k, v in rel.items()}, "userText": self.user_text, "ts": now_ms()}
                self.turns.append(turn)
                logger.info(f"[OtoVoice Engine] timing {json.dumps({k: v for k, v in turn.items() if k != 'userText'})}")
                await self._send(turn)
        elif isinstance(f, BotStoppedSpeakingFrame):
            await self._send({"type": "bot_stopped", "ts": now_ms()})
        elif isinstance(f, TTSTextFrame):
            await self._send({"type": "agent_text", "text": f.text, "ts": now_ms()})


def build_messages(cfg: dict, tts_provider: str = "deepgram"):
    system = str(cfg.get("systemPrompt") or "").strip()
    company = str(cfg.get("companyName") or "").strip()
    head = f"You represent {company}.\n" if company and company not in system else ""
    style = STYLE_NOTES.get(str(cfg.get("humanStyle") or "natural"), STYLE_NOTES["natural"])
    tts_note = TTS_NOTES.get(tts_provider, TTS_NOTES["deepgram"])
    messages = [{"role": "system", "content": f"{head}{system}\n\n{VOICE_RULES}\n{tts_note}\n{style}\n{FACT_GUARD}".strip()}]
    for m in cfg.get("messages") or []:
        role = m.get("role")
        content = str(m.get("content") or m.get("text") or "").strip()
        if role in ("user", "assistant") and content and not META_RE.search(content):
            messages.append({"role": role, "content": content})
    return messages


def pick_llm_model(cfg: dict) -> tuple:
    """(primary, fallbacks): the agent's model if allowed (120b default), the other gpt-oss next, then the rest."""
    chosen = str(cfg.get("llmModel") or "").strip()
    primary = chosen if chosen in ALLOWED_LLM_MODELS else LLM_MODEL
    if PREFER_FAST_MODEL and LLM_MODEL in ALLOWED_LLM_MODELS:
        primary = LLM_MODEL
    rest = ([chosen] if chosen in ALLOWED_LLM_MODELS and chosen != primary else []) + [m for m in ALLOWED_LLM_MODELS if m != primary] + FALLBACK_MODELS
    seen, fallbacks = {primary}, []
    for m in rest:
        if m not in seen:
            seen.add(m)
            fallbacks.append(m)
    return primary, fallbacks


_CARTESIA_OK: dict = {}  # voice_id -> (ok, checked_at)


async def cartesia_ready(voice_id: str, key: str) -> bool:
    """Cheap cached pre-flight (voice lookup, 1.2 s cap) so a bad key or voice falls back before the call starts."""
    if not (CartesiaTTSService and key and voice_id):
        return False
    if os.getenv("OTOVOICE_ENGINE_CARTESIA_PREFLIGHT", "true").lower() == "false":
        return True
    ok, at = _CARTESIA_OK.get(voice_id, (None, 0))
    if ok is not None and time.time() - at < (600 if ok else 60):
        return ok
    try:
        async with httpx.AsyncClient(timeout=1.2) as client:
            res = await client.get(
                f"https://api.cartesia.ai/voices/{voice_id}",
                headers={"X-API-Key": key, "Cartesia-Version": CARTESIA_VERSION},
            )
        ok = res.status_code == 200
        if not ok:
            logger.warning(f"[OtoVoice Engine] Cartesia pre-flight HTTP {res.status_code}; using Aura-2")
    except Exception as err:  # noqa: BLE001
        ok = False
        logger.warning(f"[OtoVoice Engine] Cartesia pre-flight failed ({type(err).__name__}); using Aura-2")
    _CARTESIA_OK[voice_id] = (ok, time.time())
    return ok


class TTSFailover(ServiceSwitcherStrategyFailover):
    """Primary TTS (Cartesia) -> Aura-2 on ANY error from it, not only fatal ones. Never crashes the call."""

    async def handle_error(self, error: ErrorFrame):
        failed = error.processor or self._active_service
        primary, backup = self._services[0], self._services[-1]
        if self._active_service is primary and failed is primary and backup is not primary:
            logger.warning(f"[OtoVoice Engine] Cartesia TTS error; switching this call to Aura-2: {error.error}")
            return await self._set_active_if_available(backup)
        return await super().handle_error(error)


def missing_keys() -> bool:
    return not os.getenv("GROQ_API_KEY") or not os.getenv("DEEPGRAM_API_KEY")


async def post_call_report(meta: dict, report: dict):
    """Hand the finished call (transcript, timings) back to Node, which saves it and runs the post-call
    analysis + self-learning summary. Loopback only, per-call one-time token. Never raises."""
    url = str(meta.get("callbackUrl") or "")
    token = str(meta.get("callbackToken") or "")
    if not url.startswith("http://127.0.0.1:") or not token:
        return
    try:
        async with httpx.AsyncClient(timeout=10) as client:
            res = await client.post(url, json={"sessionId": meta.get("sessionId"), "token": token, **report})
            logger.info(f"[OtoVoice Engine] post-call report status={res.status_code}")
    except Exception as err:  # noqa: BLE001
        logger.warning(f"[OtoVoice Engine] post-call report failed: {type(err).__name__}")


async def run_session(connection, cfg: dict, meta: dict | None = None, transport=None):
    """One call: transport.input() -> STT -> LLM -> TTS -> transport.output().
    Test Lab passes a SmallWebRTC connection; real phone calls (phone.py) pass a ready telephony transport."""
    meta = meta or {}
    groq_key = os.getenv("GROQ_API_KEY", "")
    dg_key = os.getenv("DEEPGRAM_API_KEY", "")
    cartesia_key = os.getenv("CARTESIA_API_KEY", "")

    voice = str(cfg.get("voiceId") or "")
    if not voice.startswith("aura-"):
        voice = DEFAULT_VOICE
    speed = float(cfg.get("speed") or 1.08)
    speed = max(0.9, min(1.2, speed))
    endpointing = int(cfg.get("endpointingMs") or 500)
    endpointing = max(450, min(600, endpointing))
    greeting = str(cfg.get("greeting") or "").strip()
    human_style = str(cfg.get("humanStyle") or "natural")
    pacing = bool(cfg.get("moodPacing", True)) and os.getenv("OTOVOICE_ENGINE_MOOD_PACING", "true").lower() != "false"
    barge_in_s = max(0.2, min(0.6, int(cfg.get("bargeInMs") or 400) / 1000))
    llm_model, llm_fallbacks = pick_llm_model(cfg)

    # TTS: Cartesia Sonic when chosen, keyed and reachable; Aura-2 otherwise (and as live failover).
    want_cartesia = str(cfg.get("ttsProvider") or "") == "cartesia"
    cartesia_voice = str(cfg.get("cartesiaVoiceId") or "").strip()
    base_emotion = str(cfg.get("voiceEmotion") or "auto").strip().lower()
    use_cartesia = want_cartesia and await cartesia_ready(cartesia_voice, cartesia_key)
    if want_cartesia and not use_cartesia:
        fb = str(cfg.get("fallbackVoice") or "")
        voice = fb if fb.startswith("aura-") else CARTESIA_FALLBACK_VOICE
    cartesia_speed = 1.0

    counters = {}
    # Native WebRTC audio both ways: Opus over RTP/UDP with the browser's echo cancellation and jitter buffer.
    # No manual PCM chunking, no browser playback queue; interruptions stop the outgoing track at once.
    if transport is None:
        transport = SmallWebRTCTransport(
            webrtc_connection=connection,
            params=TransportParams(
                audio_in_enabled=True,
                audio_in_sample_rate=IN_RATE,
                audio_out_enabled=True,
                audio_out_sample_rate=OUT_RATE,
            ),
        )
    count_sent_audio(transport, counters)
    counters["output"] = transport.output()
    call_log = {"transcript": [], "timings": [], "startedAt": 0, "endedAt": 0}

    stt = DeepgramSTTService(
        api_key=dg_key,
        settings=DeepgramSTTService.Settings(
            model="nova-3",
            language="en",
            smart_format=True,
            punctuate=True,
            interim_results=True,
            endpointing=endpointing,
        ),
    )
    state = {"mood": "neutral", "speed": speed, "user_text": "", "turn_notes": [], "tts_provider": "cartesia" if use_cartesia else "deepgram"}
    llm = FallbackGroqLLM(
        api_key=groq_key,
        api_keys=groq_key_pool(groq_key),
        fallback_models=llm_fallbacks,
        turn_state=state,
        settings=GroqLLMService.Settings(
            model=llm_model,
            max_completion_tokens=SPOKEN_MAX_TOKENS + REASONING_HEADROOM,
            temperature=0.6,
            extra={"reasoning_effort": "low", "extra_body": {"include_reasoning": False}},
        ),
    )
    deepgram_tts = DeepgramTTSService(
        api_key=dg_key,
        sample_rate=OUT_RATE,
        settings=DeepgramTTSService.Settings(voice=voice, speed=speed),
        text_filters=[MetaCommentaryFilter()],
    )
    tts = deepgram_tts
    if use_cartesia:
        first_emotion = cartesia_emotion(base_emotion, "neutral")
        state["emotion"] = first_emotion
        state["speed"] = cartesia_speed
        cartesia_tts = CartesiaTTSService(
            api_key=cartesia_key,
            sample_rate=OUT_RATE,
            settings=CartesiaTTSService.Settings(
                voice=cartesia_voice,
                model=CARTESIA_MODEL,
                language="en",
                generation_config=GenerationConfig(speed=cartesia_speed, emotion=first_emotion),
            ),
            text_filters=[MetaCommentaryFilter()],
        )
        tts = ServiceSwitcher(services=[cartesia_tts, deepgram_tts], strategy_type=TTSFailover)

        @tts.strategy.event_handler("on_service_switched")
        async def _switched(_strategy, service):
            state["tts_provider"] = "deepgram" if service is deepgram_tts else "cartesia"
            await send({"type": "tts_fallback", "provider": state["tts_provider"], "voice": voice, "ts": now_ms()})
            if service is deepgram_tts and greeting and not counters.get("any_audio") and not state.get("greeting_replayed"):
                # Cartesia failed on the very first words: say the greeting again on Aura-2.
                state["greeting_replayed"] = True
                await task.queue_frame(TTSSpeakFrame(greeting))

    def tts_delta(mood: str):
        if state.get("tts_provider") == "cartesia":
            emotion = cartesia_emotion(base_emotion, mood)
            spd = mood_speed(cartesia_speed, mood)
            if emotion == state.get("emotion") and spd == state.get("speed"):
                return None
            state["emotion"], state["speed"] = emotion, spd
            return CartesiaTTSService.Settings(generation_config=GenerationConfig(speed=spd, emotion=emotion))
        spd = mood_speed(speed, mood)
        if spd == state.get("speed"):
            return None
        state["speed"] = spd
        return DeepgramTTSService.Settings(speed=spd)

    # Phone calls (phone.py) add the agent's own call tools: end_call / transfer_call. Test Lab has none.
    phone_tools = meta.get("tools")
    _msgs = build_messages(cfg, state["tts_provider"])
    context = LLMContext(_msgs, **({"tools": phone_tools} if phone_tools else {}))
    _sys_text = " ".join(m.get("content", "") for m in _msgs if isinstance(m, dict) and m.get("role") == "system" and isinstance(m.get("content"), str))
    asyncio.create_task(llm.warm(_sys_text))
    for _name, _handler in (meta.get("functions") or {}).items():
        llm.register_function(_name, _handler, cancel_on_interruption=False)
    state["aura_voice"] = voice
    state["cartesia_voice"] = cartesia_voice if use_cartesia else ""

    async def apply_handoff(new_cfg: dict, params=None, agent_name: str = ""):
        """Agent-to-agent handoff in place: new system prompt, tools and voice; history (the conversation) is kept."""
        new_sys = build_messages(new_cfg, state["tts_provider"])[0]["content"]
        msgs = list(context.get_messages())
        for i, m in enumerate(msgs):
            if isinstance(m, dict) and m.get("role") == "system":
                msgs[i] = {**m, "content": new_sys}
                break
        context.set_messages(msgs)
        build = meta.get("build_tools")
        if build is not None:
            new_tools, new_functions = build(new_cfg.get("phoneTools"), meta)
            if new_tools is not None:
                context.set_tools(new_tools)
                for fn_name, fn in new_functions.items():
                    llm.register_function(fn_name, fn, cancel_on_interruption=False)
        frames = []
        want_c = str(new_cfg.get("cartesiaVoiceId") or "").strip() if str(new_cfg.get("ttsProvider") or "") == "cartesia" else ""
        aura = str(new_cfg.get("voiceId") or "")
        if not aura.startswith("aura-"):
            fb = str(new_cfg.get("fallbackVoice") or "")
            aura = fb if fb.startswith("aura-") else DEFAULT_VOICE
        if state.get("tts_provider") == "cartesia" and want_c:
            if want_c != state.get("cartesia_voice"):
                frames.append(TTSUpdateSettingsFrame(delta=CartesiaTTSService.Settings(voice=want_c)))
                state["cartesia_voice"] = want_c
        elif state.get("tts_provider") == "cartesia":
            frames.append(ManuallySwitchServiceFrame(service=deepgram_tts))
            frames.append(TTSUpdateSettingsFrame(delta=DeepgramTTSService.Settings(voice=aura)))
            state["aura_voice"] = aura
        elif aura != state.get("aura_voice"):
            frames.append(TTSUpdateSettingsFrame(delta=DeepgramTTSService.Settings(voice=aura)))
            state["aura_voice"] = aura
        for f in frames:
            if params is not None and getattr(params, "llm", None) is not None:
                await params.llm.push_frame(f)  # downstream of the LLM, so it reaches TTS before the new agent speaks
            else:
                await task.queue_frame(f)
        state["agent_name"] = agent_name
        logger.info(f"[OtoVoice Engine] handoff applied voiceChange={bool(frames)} tools={'yes' if build else 'no'}")
        await send({"type": "handoff", "agent": agent_name[:80], "ts": now_ms()})

    meta["apply_handoff"] = apply_handoff
    vad = await asyncio.to_thread(lambda: SileroVADAnalyzer(params=VADParams(start_secs=barge_in_s, stop_secs=VAD_STOP)))
    turn_stop = BoundedSmartTurnStop(turn_analyzer=LocalSmartTurnAnalyzerV3(params=SmartTurnParams(stop_secs=TURN_MAX_PAUSE)), max_pause=TURN_MAX_PAUSE, vad_stop_secs=VAD_STOP)
    aggregators = LLMContextAggregatorPair(
        context,
        user_params=LLMUserAggregatorParams(vad_analyzer=vad, user_turn_strategies=UserTurnStrategies(stop=[turn_stop]), user_turn_stop_timeout=1.2,
            # Protected speech (recording notice / required disclosure in the greeting): caller can't interrupt turn 1.
            user_mute_strategies=protected_greeting_strategies(cfg),
            # Browsers stop sending mic packets in silence, so Silero never sees the quiet it needs and the
            # 1 s idle fallback ended every turn (measured vadLag ~1000 ms in real Chrome). End it fast instead.
            audio_idle_timeout=AUDIO_IDLE_SECS),
    )
    wait_filler_ms = int(cfg.get("waitFillerMs") if cfg.get("waitFillerMs") is not None else 1100)

    async def send(msg):
        # Live events for the Test Lab UI ride the WebRTC data channel as RTVI server messages.
        log_call_event(call_log, msg)
        try:
            await task.queue_frame(RTVIServerMessageFrame(data=msg))
        except Exception:
            pass

    state["send"] = send
    timer = TurnTimer(send, vad_stop_secs=VAD_STOP)
    pipeline = Pipeline([
        transport.input(),
        stt,
        KeypadCollector(send),
        MoodGuard(context, state, send, tts_delta, pacing, kb_text=str(cfg.get("systemPrompt") or "")),
        aggregators.user(),
        llm,
        HumanStyler(SpeechStyler(human_style, provider=state["tts_provider"]), state, wait_filler_ms),
        tts,
        BargeInTracker(counters, state, OUT_RATE),
        transport.output(),
        aggregators.assistant(),
    ])
    task = PipelineTask(
        pipeline,
        params=PipelineParams(enable_metrics=False, allow_interruptions=True, audio_in_sample_rate=IN_RATE, audio_out_sample_rate=OUT_RATE),
        observers=[timer],
        idle_timeout_secs=int(cfg.get("idleSeconds") or 180),
    )
    max_secs = int(cfg.get("maxSeconds") or 900)
    started = {"connected": False}

    async def _greet():
        if started.get("greeted"):
            return
        started["greeted"] = True
        await send({
            "type": "ready", "engine": "pipecat", "transport": "webrtc", "voice": cartesia_voice if use_cartesia else voice,
            "ttsProvider": state["tts_provider"], "emotion": state.get("emotion"), "llmModel": llm_model,
            "speed": state.get("speed"), "endpointingMs": endpointing, "humanStyle": human_style,
            "bargeInMs": int(barge_in_s * 1000), "outRate": OUT_RATE, "ts": now_ms(),
        })
        if greeting and not any(m.get("role") == "assistant" for m in (cfg.get("messages") or [])):
            # "voicing": the greeting is already logged in full; its spoken words (agent_text) must not log it twice.
            call_log["transcript"].append({"role": "assistant", "text": greeting, "ts": now_ms(), "closed": True, "voicing": True})
            await send({"type": "speak_hint", "words": len(greeting.split()), "short": len(greeting.split()) <= 3, "ts": now_ms()})
            await task.queue_frame(TTSSpeakFrame(greeting))

    @task.rtvi.event_handler("on_client_ready")
    async def _client_ready(_rtvi):
        await _greet()

    @transport.event_handler("on_client_connected")
    async def _connected(_t, _c):
        started["connected"] = True
        call_log["startedAt"] = now_ms()
        logger.info(f"[OtoVoice Engine] call start pc={getattr(connection, 'pc_id', '')} session={meta.get('sessionId', '')}")

        async def _greet_anyway():
            # Clients without RTVI client-ready (raw WebRTC peers) still get the greeting.
            await asyncio.sleep(float(meta.get("greetDelay") or 2.0))
            await _greet()

        asyncio.create_task(_greet_anyway())

    @transport.event_handler("on_client_disconnected")
    async def _disconnected(_t, _c):
        await task.cancel()

    async def _watchdog():
        # ICE never completed (blocked UDP, no TURN) -> end instead of holding a worker; hard cap on call length.
        await asyncio.sleep(30)
        if not started["connected"]:
            logger.warning("[OtoVoice Engine] ICE/connect timeout after 30s; ending session")
            await task.cancel()
            return
        await asyncio.sleep(max(30, max_secs - 30))
        await task.cancel()

    watchdog = asyncio.create_task(_watchdog())
    ACTIVE["sessions"] += 1
    logger.info(f"[OtoVoice Engine] session start llm={llm_model} tts={state['tts_provider']} emotion={state.get('emotion')} transport=webrtc")
    try:
        await PipelineRunner(handle_sigint=False).run(task)
    finally:
        watchdog.cancel()
        ACTIVE["sessions"] -= 1
        call_log["endedAt"] = now_ms()
        ttfas = [t.get("ttfaMs") for t in timer.turns if t.get("ttfaMs")]
        avg = int(sum(ttfas) / len(ttfas)) if ttfas else 0
        logger.info(f"[OtoVoice Engine] session ended turns={len(timer.turns)} avgTtfaMs={avg} bargeIns={counters.get('barge_ins', 0)} "
                    f"durationSec={max(0, (call_log['endedAt'] - (call_log['startedAt'] or call_log['endedAt'])) // 1000)}")
        try:
            if connection is not None:
                await connection.disconnect()
        except Exception:  # noqa: BLE001
            pass
        if not started["connected"] and connection is not None:
            # WebRTC peer never connected (ICE failed / visitor left): tell Node so it can free the slot, no billing.
            await post_call_report(meta, {"transcript": [], "timings": [], "startedAt": 0, "endedAt": now_ms(), "connected": False})
        if started["connected"]:
            await post_call_report(meta, {
                "transcript": [{k: v for k, v in t.items() if k not in ("closed", "voicing")} for t in call_log["transcript"]],
                "timings": call_log["timings"], "startedAt": call_log["startedAt"], "endedAt": call_log["endedAt"],
                "bargeIns": counters.get("barge_ins", 0), "ttsProvider": state.get("tts_provider"), "llmModel": llm_model,
            })


MAX_SESSIONS = int(os.getenv("OTOVOICE_ENGINE_MAX_SESSIONS", "20"))
UDP_RANGE = webrtc_net.bind_udp_port_range() if SmallWebRTCTransport is not None else None


def server_ice_servers():
    return [IceServer(urls=u) for u in webrtc_net.stun_urls()]


HANDLER = SmallWebRTCRequestHandler(ice_servers=server_ice_servers()) if SmallWebRTCTransport is not None else None
SESSION_TASKS: set = set()

app = FastAPI()


@app.get("/health")
async def health():
    return {
        "ok": True,
        "engine": "pipecat",
        "transport": "webrtc",
        "webrtc": SmallWebRTCTransport is not None,
        "udpPorts": f"{UDP_RANGE[0]}-{UDP_RANGE[1]}" if UDP_RANGE else None,
        "uptimeSec": int(time.time() - STARTED),
        "sessions": ACTIVE["sessions"],
        "keys": {"groq": bool(os.getenv("GROQ_API_KEY")), "deepgram": bool(os.getenv("DEEPGRAM_API_KEY")), "cartesia": bool(os.getenv("CARTESIA_API_KEY")) and CartesiaTTSService is not None},
        "llmModel": LLM_MODEL,
    }


@app.post("/api/offer")
async def offer(request: Request):
    """SmallWebRTC signaling (SDP offer -> answer). Bound to 127.0.0.1: only the Node backend reaches it, after it has
    authenticated the user and checked agent ownership. requestData = { config, sessionId, callbackUrl, callbackToken }."""
    if HANDLER is None:
        return JSONResponse({"error": "webrtc_unavailable", "detail": WEBRTC_IMPORT_ERROR}, status_code=503)
    try:
        body = await request.json()
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="invalid json")
    if not isinstance(body, dict) or not body.get("sdp") or body.get("type") != "offer":
        raise HTTPException(status_code=400, detail="sdp offer required")
    req = SmallWebRTCRequest.from_dict({k: body.get(k) for k in ("sdp", "type", "pc_id", "restart_pc", "requestData", "request_data") if k in body})
    data = req.request_data if isinstance(req.request_data, dict) else {}
    new_call = not req.pc_id
    if new_call:
        cfg = data.get("config") if isinstance(data.get("config"), dict) else None
        if not cfg or cfg.get("type") != "config":
            raise HTTPException(status_code=400, detail="config required")
        if missing_keys():
            return JSONResponse({"error": "engine_missing_keys"}, status_code=503)
        if ACTIVE["sessions"] >= MAX_SESSIONS:
            return JSONResponse({"error": "engine_busy"}, status_code=429)
    meta = {k: data.get(k) for k in ("sessionId", "callbackUrl", "callbackToken", "actionUrl")}
    if not str(meta.get("actionUrl") or "").startswith("http://127.0.0.1:"):
        meta["actionUrl"] = None
    if new_call and isinstance(cfg.get("phoneTools"), dict) and meta.get("actionUrl"):
        # Test Lab tools (handoff_to_agent): same builder as phone calls, Node acts on loopback with the session token.
        _tools, _functions = phone.build_call_tools(cfg.get("phoneTools"), meta)
        if _tools is not None:
            meta["tools"], meta["functions"] = _tools, _functions
        meta["build_tools"] = phone.build_call_tools

    async def on_connection(connection):
        t = asyncio.create_task(run_session(connection, cfg, meta))
        SESSION_TASKS.add(t)
        t.add_done_callback(SESSION_TASKS.discard)

    answer = await HANDLER.handle_web_request(req, on_connection)
    return answer


@app.patch("/api/offer")
async def ice_candidate(request: Request):
    """Trickle ICE: the browser sends its candidates in batches after the answer."""
    if HANDLER is None:
        return JSONResponse({"error": "webrtc_unavailable"}, status_code=503)
    body = await request.json()
    try:
        patch = SmallWebRTCPatchRequest(
            pc_id=str(body["pc_id"]),
            candidates=[IceCandidate(candidate=c.get("candidate", ""), sdp_mid=c.get("sdp_mid"), sdp_mline_index=c.get("sdp_mline_index"))
                        for c in (body.get("candidates") or [])],
        )
    except Exception:  # noqa: BLE001
        raise HTTPException(status_code=400, detail="invalid candidates")
    await HANDLER.handle_patch_request(patch)
    return {"ok": True}


@app.on_event("shutdown")
async def _shutdown():
    if HANDLER is not None:
        await HANDLER.close()


import phone  # noqa: E402  real PSTN calls (Telnyx media stream) on the same pipeline

phone.register(app, run_session, missing_keys, lambda: ACTIVE["sessions"] < MAX_SESSIONS)


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning")

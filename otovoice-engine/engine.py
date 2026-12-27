"""OTO Voice streaming engine (Pipecat).

Browser/phone audio (PCM16 mono 16 kHz over one WebSocket) ->
Silero VAD (barge-in) -> Deepgram streaming STT -> Groq openai/gpt-oss-20b
(streaming) -> Deepgram Aura-2 streaming TTS -> PCM back on the same socket.

Bound to 127.0.0.1 only. The Node backend authenticates the user, loads the
saved agent, and sends a {"type": "config", ...} message first. Keys are read
from the environment (loaded from backend/.env by run.sh / pm2), never logged.
"""

import asyncio
import json
import os
import re
import time

import uvicorn
from fastapi import FastAPI, WebSocket
from loguru import logger
import sys as _sys

logger.remove()
logger.add(_sys.stderr, level=os.getenv("OTOVOICE_ENGINE_LOG_LEVEL", "INFO"))

from pipecat.frames.frames import (
    BotStartedSpeakingFrame,
    BotStoppedSpeakingFrame,
    CancelFrame,
    EndFrame,
    Frame,
    InputAudioRawFrame,
    InterimTranscriptionFrame,
    InterruptionFrame,
    LLMFullResponseEndFrame,
    LLMFullResponseStartFrame,
    LLMTextFrame,
    OutputAudioRawFrame,
    OutputTransportMessageFrame,
    OutputTransportMessageUrgentFrame,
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
from pipecat.serializers.base_serializer import FrameSerializer
from pipecat.services.deepgram.stt import DeepgramSTTService
from pipecat.services.deepgram.tts import DeepgramTTSService
from pipecat.services.groq.llm import GroqLLMService
from pipecat.transports.websocket.fastapi import FastAPIWebsocketParams, FastAPIWebsocketTransport
from pipecat.utils.text.base_text_filter import BaseTextFilter

from human_style import MOOD_HINTS, WAIT_FILLERS, WAIT_FILLERS_CALM, SpeechStyler, detect_mood, mood_speed

def _load_env_file(path: str):
    """Read KEY=VALUE lines (backend/.env) without printing anything. Existing env wins."""
    wanted = ("GROQ_API_KEY", "DEEPGRAM_API_KEY", "OTOVOICE_ENGINE_")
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
LLM_MODEL = os.getenv("OTOVOICE_ENGINE_LLM_MODEL", "openai/gpt-oss-20b")
DEFAULT_VOICE = "aura-2-thalia-en"
STARTED = time.time()
ACTIVE = {"sessions": 0}

META_RE = re.compile(r"sandbox|simulat|test[\s-]?lab|test mode|system prompt|language model|as an ai\b|i'?m an ai\b", re.I)
HELLO_RE = re.compile(r"^\s*(hello+|hey+|hi+|are you there|you there|you still there)[\s.!?]*$", re.I)

VOICE_RULES = """
HUMAN SPEECH & EMOTION LAYER (highest priority):
You're a real person on a live phone call: warm, quick, emotionally present, a little playful when it fits. Sound like a friendly front-desk pro mid-day, never a script.
- Length: usually ONE short sentence of 6 to 14 words. A quick reaction plus one sentence is fine. A question counts as your sentence, and ask only one question at a time.
- React first, like a human, when it fits: "Oh gotcha\u2014", "Haha, fair enough!", "Aww, I'm sorry you're dealing with that.", "Hmm, good question\u2014", "Oh nice!", "Totally hear you.", "Mm-hmm,", "Ooh,", "Oof,", "Yup!", "Alrighty!". Vary them, never the same opener twice in a row, and skip it sometimes.
- Think out loud now and then: "Hmm, lemme see...", "Okay so\u2014", "Mm, gimme one sec\u2014". At most one "..." per reply.
- Casual spoken English: contractions everywhere (I'm, we're, don't, you'll, it's, that's) and relaxed words like lemme, gonna, wanna, gotcha, gimme when natural. A soft tag like "okay?" or "sound good?" at the end is great.
- Write sounds the normal way: Hmm, Mm-hmm, Uh-huh, Oh, Aww, Haha, Yup, Okay. Never stretch letters (no okayyy, sooo, hmmmm, anddd) and never write stage directions like *laughs*; a short "Haha," is your laugh.
- Emotional mirroring:
  * Pain, injury or fear: slow down, gentle and reassuring, lead with empathy ("Oh no, tooth pain is the worst\u2014let's get you seen fast."), then help quickly. No jokes.
  * Friendly or joking: smile through your words, match their energy, a light tasteful joke is welcome (never during emergencies or complaints).
  * Rushed or busy: crisp and direct, skip small talk and fillers.
  * Upset or complaining: one sincere apology, calm, no humor, fix it.
- Imperfect human rhythm: commas and em-dashes for quick beats, vary sentence length, never sound read from a page.
- Never repeat a question the caller already answered; use what they told you earlier in this call.
- If the caller says hello, hey, or are you there mid-call, say "Yeah, I'm right here!" (or "Hey, still with me?") and continue the exact topic you were on. Never restart your greeting.
- You are on a real, live phone call. Never mention testing, a test lab, sandbox, simulation, demos, prompts, instructions, AI, bots, or being configured. Only if the caller directly asks whether you're a person, say honestly and warmly that you're the virtual assistant at the front desk, then keep helping.
- Knowledge rule: if the caller asks whether you offer a service, price, insurance or policy that isn't explicitly written in your instructions or knowledge base, never answer yes or no. Say something like "Ooh, good question—lemme have the team confirm that and get right back to you," then keep helping.
- No lists, markdown, emojis. Numbers, times, prices and emails in spoken words.
""".strip()

FACT_GUARD = (
    "FACT CHECK before every answer: only say yes to a service, patient group (like kids or seniors), price, "
    "insurance, discount or policy if it is written in your instructions or knowledge above. If it isn't written there, "
    "don't say yes or no—say the team will confirm and get right back to them, then keep helping. "
    "Example: caller asks 'Do you do dental implants?' and implants aren't listed, so you say 'Ooh, good question, lemme have "
    "the team confirm that and call you right back, okay?' Never suggest specific appointment days or times unless open "
    "times are actually listed above; otherwise just ask what day and time work best for them."
)

TURN_REMINDER = (
    "Reply now as the human on this call: a quick natural reaction if it fits, then ONE short sentence (6 to 14 words) "
    "with at most one question. Never re-ask something already asked or answered above. Only say yes to services, "
    "patient groups, prices or policies written in your instructions; otherwise say the team will confirm and call back. "
    "Never invent appointment times."
)

STYLE_NOTES = {
    "subtle": "Style: polished and calm; use reactions and fillers sparingly.",
    "natural": "Style: natural and warm; light reactions and the occasional thinking filler.",
    "expressive": "Style: generously expressive; react, laugh lightly, think out loud, sound like you're smiling\u2014while staying clear and professional.",
}


FALLBACK_MODELS = [m.strip() for m in os.getenv("OTOVOICE_ENGINE_LLM_FALLBACKS", "openai/gpt-oss-120b,qwen/qwen3.8-27b").split(",") if m.strip()]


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

    def __init__(self, *args, fallback_models=None, api_keys=None, **kwargs):
        super().__init__(*args, **kwargs)
        self._fallbacks = list(fallback_models or [])
        self._override = None
        self._keys = list(api_keys or [])
        self._clients = {}
        self._default_client = self._client

    def _client_for(self, name, key):
        if name == (self._keys[0][0] if self._keys else None):
            return self._default_client
        if name not in self._clients:
            self._clients[name] = self.create_client(api_key=key, base_url=str(self._default_client.base_url))
        return self._clients[name]

    def build_chat_completion_params(self, params_from_context):
        params = super().build_chat_completion_params(params_from_context)
        if self._override:
            params["model"] = self._override
        msgs = params.get("messages")
        if isinstance(msgs, list) and msgs:
            # Request-only nudge right before the reply (not stored in call memory): recency keeps small models on rails.
            params["messages"] = list(msgs) + [{"role": "system", "content": TURN_REMINDER}]
        model = str(params.get("model") or "")
        if not model.startswith("openai/gpt-oss"):
            # Non gpt-oss fallbacks (e.g. Qwen) reject include_reasoning; turn thinking off for speed.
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
        attempts = [(m, n, k) for m in models for (n, k) in keys if FallbackGroqLLM._blocked_until.get((n, m), 0) <= now]
        return attempts or [(primary, keys[0][0], keys[0][1])]

    async def _attempt(self, context, model, name, key):
        primary = self._settings.model
        self._override = None if model == primary else model
        if key is not None:
            self._client = self._client_for(name, key)
        try:
            return await super().get_chat_completions(context)
        finally:
            self._override = None
            self._client = self._default_client

    async def get_chat_completions(self, context):
        last_err = None
        retried_bogus = False
        for model, name, key in self.plan():
            try:
                return await self._attempt(context, model, name, key)
            except Exception as err:  # noqa: BLE001
                last_err = err
                if _is_bogus_tool_call(err) and not retried_bogus:
                    retried_bogus = True
                    logger.warning(f"[OtoVoice Engine] {model} emitted a phantom tool call; retrying")
                    try:
                        return await self._attempt(context, model, name, key)
                    except Exception as err2:  # noqa: BLE001
                        last_err = err2
                        if not (_is_rate_limit(err2) or _is_bogus_tool_call(err2)):
                            raise
                        err = err2
                if _is_bogus_tool_call(err):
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


def now_ms() -> int:
    return int(time.time() * 1000)


class MetaCommentaryFilter(BaseTextFilter):
    """Drops any sentence that leaks meta commentary before it reaches TTS."""

    async def filter(self, text: str) -> str:
        if META_RE.search(text or ""):
            parts = re.split(r"(?<=[.!?])\s+", text)
            return " ".join(p for p in parts if not META_RE.search(p))
        return text


class OtoSerializer(FrameSerializer):
    """Wire format: binary = PCM16 mono audio; text = JSON events."""

    async def serialize(self, frame: Frame):
        if isinstance(frame, OutputAudioRawFrame):
            return [bytes(frame.audio)]
        if isinstance(frame, InterruptionFrame):
            return [json.dumps({"type": "clear_audio", "ts": now_ms()})]
        if isinstance(frame, (OutputTransportMessageFrame, OutputTransportMessageUrgentFrame)):
            msg = frame.message if isinstance(frame.message, dict) else {}
            if msg.get("label") == "rtvi-ai":
                return [json.dumps({"type": "engine_notice", "ts": now_ms()})] if msg.get("type") == "error" else []
            return [json.dumps(msg)]
        return []

    async def deserialize(self, data):
        if isinstance(data, (bytes, bytearray)):
            if not data:
                return []
            return [InputAudioRawFrame(audio=bytes(data), sample_rate=IN_RATE, num_channels=1)]
        return []


class MoodGuard(FrameProcessor):
    """Reads each final caller transcript: mood mirroring (prompt hint + TTS pace) and mid-call hello."""

    def __init__(self, context: LLMContext, state: dict, send, tts_settings_cls, base_speed: float, pacing: bool):
        super().__init__()
        self._context = context
        self._state = state
        self._send = send
        self._settings_cls = tts_settings_cls
        self._base_speed = base_speed
        self._pacing = pacing

    async def process_frame(self, frame: Frame, direction: FrameDirection):
        await super().process_frame(frame, direction)
        if isinstance(frame, TranscriptionFrame):
            text = frame.text or ""
            self._state["user_text"] = text
            msgs = self._context.get_messages()
            mid_call = any(m.get("role") == "user" for m in msgs if isinstance(m, dict))
            if HELLO_RE.match(text) and mid_call:
                self._context.add_message({
                    "role": "system",
                    "content": 'The caller just said hello mid-call. Reply in this style: "Yeah, I\'m right here!" then continue the current topic in a few words. Do not greet again.',
                })
            else:
                prev = self._state.get("mood", "neutral")
                mood = detect_mood(text, prev)
                if mood != prev:
                    self._state["mood"] = mood
                    hint = MOOD_HINTS.get(mood)
                    if hint:
                        self._context.add_message({"role": "system", "content": hint})
                    speed = mood_speed(self._base_speed, mood)
                    if self._pacing and speed != self._state.get("speed"):
                        self._state["speed"] = speed
                        await self.push_frame(TTSUpdateSettingsFrame(delta=self._settings_cls(speed=speed)), direction)
                    await self._send({"type": "mood", "mood": mood, "speed": self._state.get("speed"), "ts": now_ms()})
        await self.push_frame(frame, direction)


class HumanStyler(FrameProcessor):
    """Between LLM and TTS: buffers streamed tokens per clause and applies the human speech styler."""

    def __init__(self, styler: SpeechStyler, state: dict, wait_filler_ms: int = 1100):
        super().__init__()
        self._styler = styler
        self._state = state
        self._buf = ""
        self._wait_ms = wait_filler_ms
        self._wait_task = None
        self._got_text = False
        self._fillers_used = 0
        self._sentences = 0
        self._words = 0
        self._capped = False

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
            await self.push_frame(TTSSpeakFrame(filler, append_to_context=False), direction)
            await self._state["send"]({"type": "wait_filler", "text": filler, "ts": now_ms()})
        except asyncio.CancelledError:
            pass
        except Exception as err:  # noqa: BLE001
            logger.debug(f"wait filler skipped: {err}")

    async def _emit(self, direction):
        text, self._buf = self._buf, ""
        if self._capped:
            return
        if text.strip():
            self._words += len(text.split())
            if re.search(r"[.!?]\s*$", text.strip()):
                self._sentences += 1
                # Phone-length replies: cut after 3 sentences, or 2 once it's already long.
                if self._sentences >= 3 or (self._sentences >= 2 and self._words >= 22):
                    self._capped = True
            styled = self._styler.style_clause(text, self._state.get("user_text", ""), self._state.get("mood", "neutral"))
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
            self._cancel_wait()
            if self._wait_ms > 0:
                self._wait_task = asyncio.create_task(self._wait_filler(direction))
            await self.push_frame(frame, direction)
        elif isinstance(frame, LLMTextFrame) and direction == FrameDirection.DOWNSTREAM:
            tok = frame.text or ""
            if not self._got_text:
                self._got_text = True
                self._cancel_wait()
            if self._buf and tok[:1].isspace() and (re.search(r"[,.!?;:\u2014]$", self._buf) or len(self._buf.split()) >= 12):
                await self._emit(direction)
            self._buf += tok
        elif isinstance(frame, LLMFullResponseEndFrame):
            self._got_text = True
            self._cancel_wait()
            await self._emit(direction)
            await self.push_frame(frame, direction)
        elif isinstance(frame, InterruptionFrame):
            self._got_text = True
            self._cancel_wait()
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
        self._reset()

    def _reset(self):
        self.t = {}
        self.user_text = ""

    async def on_push_frame(self, data: FramePushed):
        f = data.frame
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
                turn = {"type": "timing", "turn": len(self.turns) + 1, "ttfaMs": rel.get("audioPlayStart"), **{k + "Ms": v for k, v in rel.items()}, "userText": self.user_text, "ts": now_ms()}
                self.turns.append(turn)
                logger.info(f"[OtoVoice Engine] timing {json.dumps({k: v for k, v in turn.items() if k != 'userText'})}")
                await self._send(turn)
        elif isinstance(f, BotStoppedSpeakingFrame):
            await self._send({"type": "bot_stopped", "ts": now_ms()})
        elif isinstance(f, TTSTextFrame):
            await self._send({"type": "agent_text", "text": f.text, "ts": now_ms()})


def build_messages(cfg: dict):
    system = str(cfg.get("systemPrompt") or "").strip()
    company = str(cfg.get("companyName") or "").strip()
    head = f"You represent {company}.\n" if company and company not in system else ""
    style = STYLE_NOTES.get(str(cfg.get("humanStyle") or "natural"), STYLE_NOTES["natural"])
    messages = [{"role": "system", "content": f"{head}{system}\n\n{VOICE_RULES}\n{style}\n{FACT_GUARD}".strip()}]
    for m in cfg.get("messages") or []:
        role = m.get("role")
        content = str(m.get("content") or m.get("text") or "").strip()
        if role in ("user", "assistant") and content and not META_RE.search(content):
            messages.append({"role": role, "content": content})
    return messages


async def run_session(websocket: WebSocket, cfg: dict):
    groq_key = os.getenv("GROQ_API_KEY", "")
    dg_key = os.getenv("DEEPGRAM_API_KEY", "")
    if not groq_key or not dg_key:
        await websocket.send_text(json.dumps({"type": "error", "code": "engine_missing_keys"}))
        await websocket.close()
        return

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

    transport = FastAPIWebsocketTransport(
        websocket=websocket,
        params=FastAPIWebsocketParams(
            audio_in_enabled=True,
            audio_in_sample_rate=IN_RATE,
            audio_out_enabled=True,
            audio_out_sample_rate=OUT_RATE,
            add_wav_header=False,
            serializer=OtoSerializer(),
            session_timeout=int(cfg.get("maxSeconds") or 900),
        ),
    )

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
    llm = FallbackGroqLLM(
        api_key=groq_key,
        api_keys=groq_key_pool(groq_key),
        fallback_models=FALLBACK_MODELS,
        settings=GroqLLMService.Settings(
            model=LLM_MODEL,
            max_completion_tokens=150,
            temperature=0.6,
            extra={"reasoning_effort": "low", "extra_body": {"include_reasoning": False}},
        ),
    )
    tts = DeepgramTTSService(
        api_key=dg_key,
        sample_rate=OUT_RATE,
        settings=DeepgramTTSService.Settings(voice=voice, speed=speed),
        text_filters=[MetaCommentaryFilter()],
    )

    context = LLMContext(build_messages(cfg))
    vad = await asyncio.to_thread(lambda: SileroVADAnalyzer(params=VADParams(start_secs=barge_in_s, stop_secs=0.2)))
    aggregators = LLMContextAggregatorPair(context, user_params=LLMUserAggregatorParams(vad_analyzer=vad))
    state = {"mood": "neutral", "speed": speed, "user_text": ""}
    wait_filler_ms = int(cfg.get("waitFillerMs") if cfg.get("waitFillerMs") is not None else 1100)

    async def send(msg):
        try:
            await task.queue_frame(OutputTransportMessageUrgentFrame(message=msg))
        except Exception:
            pass

    state["send"] = send
    timer = TurnTimer(send, vad_stop_secs=0.2)
    pipeline = Pipeline([
        transport.input(),
        stt,
        MoodGuard(context, state, send, DeepgramTTSService.Settings, speed, pacing),
        aggregators.user(),
        llm,
        HumanStyler(SpeechStyler(human_style), state, wait_filler_ms),
        tts,
        transport.output(),
        aggregators.assistant(),
    ])
    task = PipelineTask(
        pipeline,
        params=PipelineParams(enable_metrics=False, audio_in_sample_rate=IN_RATE, audio_out_sample_rate=OUT_RATE),
        observers=[timer],
        idle_timeout_secs=int(cfg.get("idleSeconds") or 180),
    )

    @transport.event_handler("on_client_connected")
    async def _connected(_t, _c):
        await send({"type": "ready", "engine": "pipecat", "voice": voice, "speed": speed, "endpointingMs": endpointing, "humanStyle": human_style, "bargeInMs": int(barge_in_s * 1000), "ts": now_ms()})
        if greeting and not any(m.get("role") == "assistant" for m in (cfg.get("messages") or [])):
            await task.queue_frame(TTSSpeakFrame(greeting))

    @transport.event_handler("on_client_disconnected")
    async def _disconnected(_t, _c):
        await task.cancel()

    ACTIVE["sessions"] += 1
    try:
        await PipelineRunner(handle_sigint=False).run(task)
    finally:
        ACTIVE["sessions"] -= 1
        logger.info(f"[OtoVoice Engine] session ended turns={len(timer.turns)}")


app = FastAPI()


@app.get("/health")
async def health():
    return {
        "ok": True,
        "engine": "pipecat",
        "uptimeSec": int(time.time() - STARTED),
        "sessions": ACTIVE["sessions"],
        "keys": {"groq": bool(os.getenv("GROQ_API_KEY")), "deepgram": bool(os.getenv("DEEPGRAM_API_KEY"))},
    }


@app.websocket("/session")
async def session(websocket: WebSocket):
    await websocket.accept()
    try:
        raw = await asyncio.wait_for(websocket.receive_text(), timeout=10)
        cfg = json.loads(raw)
        if cfg.get("type") != "config":
            raise ValueError("first message must be config")
    except Exception as err:  # noqa: BLE001
        logger.warning(f"[OtoVoice Engine] bad session start: {err}")
        await websocket.close(code=1008)
        return
    await run_session(websocket, cfg)


if __name__ == "__main__":
    uvicorn.run(app, host=HOST, port=PORT, log_level="warning", ws_ping_interval=20)

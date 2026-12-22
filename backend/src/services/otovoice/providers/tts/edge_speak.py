"""Synthesize one Edge TTS utterance.

Stdin JSON: { "text", "voice", "rate", "pitch" }
Pause markers like [[pause:220]] are removed before synthesis. Edge's free
endpoint rejects SSML <break> tags, so the pauses are spliced into the audio
afterward using word boundaries. Output is 24 kHz mono WAV on stdout when
ffmpeg is available, otherwise MP3.
"""
import asyncio
import json
import re
import shutil
import subprocess
import sys
import wave
from io import BytesIO

PAUSE = re.compile(r"\[\[pause:(\d+)\]\]")
TICKS_PER_SEC = 10_000_000
SAMPLE_RATE = 24000


def split_pauses(text: str):
    parts = []
    pauses = []
    last = 0
    for match in PAUSE.finditer(text):
        parts.append(text[last:match.start()])
        pauses.append(max(150, min(300, int(match.group(1)))))
        last = match.end()
    parts.append(text[last:])
    spoken = " ".join(p.strip() for p in parts if p.strip())
    # Word index after which each pause should land.
    anchors = []
    consumed = 0
    for i, part in enumerate(parts[:-1]):
        consumed += len(re.findall(r"[A-Za-z0-9']+", part))
        anchors.append((max(consumed - 1, 0), pauses[i]))
    return spoken or " ", anchors


async def synth_mp3(text: str, voice: str, rate: str, pitch: str, want_boundaries: bool = False):
    import edge_tts

    kwargs = {"rate": rate, "pitch": pitch}
    if want_boundaries:
        kwargs["boundary"] = "WordBoundary"
    communicate = edge_tts.Communicate(text, voice, **kwargs)
    audio = bytearray()
    words = []
    async for chunk in communicate.stream():
        if chunk.get("type") == "audio":
            audio.extend(chunk["data"])
        elif chunk.get("type") == "WordBoundary":
            words.append(chunk)
    return bytes(audio), words


def mp3_to_pcm(mp3: bytes) -> bytes:
    ffmpeg = shutil.which("ffmpeg")
    if not ffmpeg:
        raise RuntimeError("ffmpeg not found")
    proc = subprocess.run(
        [ffmpeg, "-hide_banner", "-loglevel", "error", "-i", "pipe:0", "-ac", "1", "-ar", str(SAMPLE_RATE), "-f", "s16le", "pipe:1"],
        input=mp3,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        check=False,
    )
    if proc.returncode != 0 or not proc.stdout:
        raise RuntimeError(proc.stderr.decode("utf-8", "ignore") or "ffmpeg failed")
    return proc.stdout


def splice_pauses(pcm: bytes, words, anchors) -> bytes:
    if not anchors or not words:
        return pcm
    # Insert from the end so earlier offsets stay valid.
    out = bytearray(pcm)
    for word_index, ms in reversed(anchors):
        if word_index >= len(words):
            word_index = len(words) - 1
        word = words[word_index]
        end_tick = int(word.get("offset") or 0) + int(word.get("duration") or 0)
        sample = int((end_tick / TICKS_PER_SEC) * SAMPLE_RATE)
        byte_at = max(0, min(len(out), sample * 2))
        silence = b"\x00\x00" * int(SAMPLE_RATE * (ms / 1000))
        out[byte_at:byte_at] = silence
    return bytes(out)


def pcm_to_wav(pcm: bytes) -> bytes:
    buf = BytesIO()
    with wave.open(buf, "wb") as wav:
        wav.setnchannels(1)
        wav.setsampwidth(2)
        wav.setframerate(SAMPLE_RATE)
        wav.writeframes(pcm)
    return buf.getvalue()


async def main() -> None:
    req = json.load(sys.stdin)
    text = str(req.get("text") or " ")
    voice = str(req.get("voice") or "en-US-JennyNeural")
    rate = str(req.get("rate") or "+4%")
    pitch = str(req.get("pitch") or "+0Hz")
    spoken, anchors = split_pauses(text)
    try:
        mp3, words = await synth_mp3(spoken, voice, rate, pitch, want_boundaries=bool(anchors))
    except Exception as exc:
        sys.stderr.write(str(exc))
        sys.exit(1)
    if not mp3:
        sys.stderr.write("edge-tts returned no audio")
        sys.exit(2)

    if anchors and shutil.which("ffmpeg"):
        try:
            pcm = splice_pauses(mp3_to_pcm(mp3), words, anchors)
            sys.stdout.buffer.write(pcm_to_wav(pcm))
            return
        except Exception as exc:
            sys.stderr.write(f"pause splice skipped: {exc}\n")
    sys.stdout.buffer.write(mp3)


if __name__ == "__main__":
    asyncio.run(main())

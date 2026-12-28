"""Masks API keys in every log line and stream the engine writes (no Pipecat imports).

Any env var whose name looks like a credential (KEY, SECRET, TOKEN, PASSWORD) is replaced by its
name, and known key shapes (Groq gsk_..., Cartesia sk_car_..., "Token <x>" / "Bearer <x>" headers)
are masked even when they never came from the environment.
"""

import os
import re
import sys

SECRET_NAME = re.compile(r"(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)", re.I)
SHAPES = [
    re.compile(r"gsk_[A-Za-z0-9]{8,}"),
    re.compile(r"sk_car_[A-Za-z0-9_\-]{8,}"),
    re.compile(r"nvapi-[A-Za-z0-9_\-]{8,}"),
    re.compile(r"(?i)((?:token|bearer)\s+)[A-Za-z0-9._\-]{16,}"),
    re.compile(r"(?i)((?:api[_-]?key|x-api-key|authorization)[\"']?\s*[:=]\s*[\"']?)(?!\[masked)[A-Za-z0-9._\-]{16,}"),
]
_cache = {"env": None, "pairs": []}


def _pairs():
    env = tuple(sorted((k, v) for k, v in os.environ.items() if SECRET_NAME.search(k) and v and len(v.strip()) >= 12))
    if env != _cache["env"]:
        _cache["env"] = env
        _cache["pairs"] = sorted(((v.strip(), k) for k, v in env), key=lambda p: -len(p[0]))
    return _cache["pairs"]


def mask(text) -> str:
    s = text if isinstance(text, str) else str(text)
    if not s:
        return s
    for val, name in _pairs():
        if val in s:
            s = s.replace(val, f"[masked:{name}]")
    for rx in SHAPES:
        s = rx.sub(lambda m: (m.group(1) if m.groups() else "") + "[masked]", s)
    return s


class MaskingStream:
    """Wraps stdout/stderr so tracebacks and third-party prints are masked too."""

    def __init__(self, inner):
        self._inner = inner

    def write(self, data):
        try:
            return self._inner.write(mask(data))
        except Exception:  # noqa: BLE001
            return 0

    def flush(self):
        try:
            self._inner.flush()
        except Exception:  # noqa: BLE001
            pass

    def __getattr__(self, name):
        return getattr(self._inner, name)


def install():
    if not isinstance(sys.stderr, MaskingStream):
        sys.stderr = MaskingStream(sys.stderr)
    if not isinstance(sys.stdout, MaskingStream):
        sys.stdout = MaskingStream(sys.stdout)

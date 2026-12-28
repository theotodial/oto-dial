"""WebRTC networking helpers for the OTO Voice engine.

* Bounded UDP port range for the engine's ICE host candidates, so the VPS firewall only has to
  open a small range (OTOVOICE_WEBRTC_UDP_PORTS, default 40000-40199) instead of all ephemeral ports.
  aioice binds each host candidate with local_addr=(address, 0); we wrap only aioice's view of
  asyncio so the rest of the process (uvicorn, httpx, Deepgram, Groq) is untouched.
* ICE server list (STUN + optional TURN with short-lived REST credentials) built from env, never logged.
"""

import asyncio
import base64
import hashlib
import hmac
import os
import random
import time


def parse_port_range(spec: str, default=(40000, 40199)):
    try:
        lo, hi = (int(p) for p in str(spec or "").replace(":", "-").split("-", 1))
        if 1024 <= lo <= hi <= 65535:
            return lo, hi
    except Exception:  # noqa: BLE001
        pass
    return default


class _LoopProxy:
    """Delegates to the real loop; create_datagram_endpoint(local_addr=(host, 0)) picks a port in range."""

    def __init__(self, loop, lo: int, hi: int):
        self._loop = loop
        self._lo, self._hi = lo, hi

    def __getattr__(self, name):
        return getattr(self._loop, name)

    async def create_datagram_endpoint(self, protocol_factory, local_addr=None, **kwargs):
        if not local_addr or local_addr[1] not in (0, None):
            return await self._loop.create_datagram_endpoint(protocol_factory, local_addr=local_addr, **kwargs)
        ports = list(range(self._lo, self._hi + 1))
        random.shuffle(ports)
        last = None
        for port in ports:
            try:
                return await self._loop.create_datagram_endpoint(protocol_factory, local_addr=(local_addr[0], port), **kwargs)
            except OSError as err:  # port busy -> try the next one
                last = err
        raise last or OSError("no free UDP port in OTOVOICE_WEBRTC_UDP_PORTS")


class _AsyncioShim:
    def __init__(self, lo: int, hi: int):
        self._lo, self._hi = lo, hi

    def __getattr__(self, name):
        return getattr(asyncio, name)

    def get_running_loop(self):
        return _LoopProxy(asyncio.get_running_loop(), self._lo, self._hi)

    def get_event_loop(self):
        return _LoopProxy(asyncio.get_event_loop(), self._lo, self._hi)


def bind_udp_port_range(spec: str | None = None):
    """Restrict aioice host-candidate sockets to a port range. Returns (lo, hi) or None if aioice is missing."""
    try:
        import aioice.ice as ice
    except Exception:  # noqa: BLE001
        return None
    lo, hi = parse_port_range(spec if spec is not None else os.getenv("OTOVOICE_WEBRTC_UDP_PORTS", ""))
    ice.asyncio = _AsyncioShim(lo, hi)
    return lo, hi


def turn_rest_credentials(secret: str, user: str = "otovoice", ttl: int = 3600, now: float | None = None):
    """coturn use-auth-secret (TURN REST API): username = <expiry>:<user>, credential = b64(HMAC-SHA1(secret, username))."""
    expiry = int((now if now is not None else time.time()) + max(60, ttl))
    username = f"{expiry}:{user}"
    digest = hmac.new(secret.encode(), username.encode(), hashlib.sha1).digest()
    return username, base64.b64encode(digest).decode()


def stun_urls() -> list:
    raw = os.getenv("OTOVOICE_WEBRTC_STUN", "stun:stun.l.google.com:19302")
    return [u.strip() for u in raw.split(",") if u.strip()]

"""Headless WebRTC caller for the OTO Voice engine (aiortc). Plays TTS caller lines into the mic track,
measures client-side time-to-first-audio per turn, collects RTVI server messages, and tests barge-in.

usage: python wrtc_probe.py direct http://127.0.0.1:8799 [--relay]
       python wrtc_probe.py node https://otodial.com TOKEN_FILE AGENT_ID [--relay]
"""
import asyncio, fractions, json, os, sys, time, urllib.request, uuid
import numpy as np
import av
from aiortc import RTCPeerConnection, RTCSessionDescription, RTCConfiguration, RTCIceServer, MediaStreamTrack

MODE = sys.argv[1]
BASE = sys.argv[2].rstrip("/")
RELAY = "--relay" in sys.argv
TOKEN = open(sys.argv[3]).read().strip() if MODE == "node" else ""
AGENT = sys.argv[4] if MODE == "node" else ""
RATE = 48000
LINES = [
    "Hi, my back tooth has been killing me since last night.",
    "Okay. Do you guys also see kids, like my six year old son?",
    "What are your hours, do you take Delta Dental, and is there parking?",
    "Can you tell me everything about your whitening options and the prices?",
]
INTERRUPT = "Oh wait, sorry, hold on a second."


def tts(text):
    req = urllib.request.Request(
        "https://api.deepgram.com/v1/speak?model=aura-2-orion-en&encoding=linear16&sample_rate=48000&container=none",
        data=json.dumps({"text": text}).encode(),
        headers={"Authorization": "Token " + os.environ["DEEPGRAM_API_KEY"], "Content-Type": "application/json"})
    return np.frombuffer(urllib.request.urlopen(req, timeout=30).read(), dtype=np.int16)


class CallerTrack(MediaStreamTrack):
    kind = "audio"

    def __init__(self):
        super().__init__()
        self.queue = np.zeros(0, dtype=np.int16)
        self.pts = 0
        self.t0 = None
        self.done_at = None  # wall time the current clip's last sample went out

    def say(self, pcm):
        n = RATE // 50
        pad = (-len(pcm)) % n
        pcm = np.concatenate([pcm, np.zeros(pad, dtype=np.int16)])
        self.queue = np.concatenate([self.queue, pcm])
        self.done_at = None

    async def recv(self):
        n = RATE // 50
        if self.t0 is None:
            self.t0 = time.time()
        wait = self.t0 + self.pts / RATE - time.time()
        if wait > 0:
            await asyncio.sleep(wait)
        if len(self.queue) >= n:
            chunk, self.queue = self.queue[:n], self.queue[n:]
            if len(self.queue) == 0:
                self.done_at = time.time()
        else:
            chunk = np.zeros(n, dtype=np.int16)
        f = av.AudioFrame.from_ndarray(chunk[None, :], format="s16", layout="mono")
        f.sample_rate = RATE
        f.pts = self.pts
        f.time_base = fractions.Fraction(1, RATE)
        self.pts += n
        return f


def http(method, url, body=None, headers=None):
    h = {"Content-Type": "application/json", **(headers or {})}
    req = urllib.request.Request(url, data=json.dumps(body).encode() if body is not None else None, headers=h, method=method)
    with urllib.request.urlopen(req, timeout=30) as r:
        return json.loads(r.read() or b"{}")


async def main():
    clips = [tts(t) for t in LINES]
    cut = tts(INTERRUPT)
    auth = {"Authorization": "Bearer " + TOKEN} if TOKEN else {}
    if MODE == "node":
        ice = http("GET", BASE + "/api/otovoice/engine/ice", headers=auth)["iceServers"]
    else:
        ice = [{"urls": ["stun:stun.l.google.com:19302"]}]
    servers = []
    for s in ice:
        urls = s["urls"] if isinstance(s["urls"], list) else [s["urls"]]
        if RELAY:
            urls = [u for u in urls if u.startswith("turn")]
            if not urls:
                continue
        servers.append(RTCIceServer(urls=urls, username=s.get("username"), credential=s.get("credential")))
    if RELAY and not servers:
        print("NO_TURN_SERVERS"); return
    cfg = RTCConfiguration(iceServers=servers)
    if RELAY:
        cfg.iceTransportPolicy = "relay"
    pc = RTCPeerConnection(cfg)
    mic = CallerTrack()
    pc.addTrack(mic)
    dc = pc.createDataChannel("chat", ordered=True)
    events = []
    st = {"speaking": False, "first_audio": None, "loud_since": None, "last_loud": 0.0, "frames": 0}

    @dc.on("open")
    def _open():
        dc.send(json.dumps({"label": "rtvi-ai", "type": "client-ready", "id": str(uuid.uuid4())[:8],
                            "data": {"version": "1.2.0", "about": {"library": "oto-wrtc-test"}}}))

    @dc.on("message")
    def _msg(m):
        try:
            d = json.loads(m)
        except Exception:
            return
        if d.get("type") == "server-message" and isinstance(d.get("data"), dict):
            e = dict(d["data"]); e["_t"] = time.time(); events.append(e)
            if e.get("type") == "bot_started": st["speaking"] = True
            if e.get("type") == "bot_stopped": st["speaking"] = False

    async def read_audio(track):
        while True:
            try:
                fr = await track.recv()
            except Exception:
                return
            a = fr.to_ndarray().astype(np.float32)
            rms = float(np.sqrt(np.mean(a * a))) if a.size else 0.0
            now = time.time()
            st["frames"] += 1
            if rms > 300:
                st["last_loud"] = now
                if st["first_audio"] is None:
                    st["first_audio"] = now

    @pc.on("track")
    def _track(track):
        if track.kind == "audio":
            asyncio.ensure_future(read_audio(track))

    await pc.setLocalDescription(await pc.createOffer())
    t_offer = time.time()
    if MODE == "node":
        ans = http("POST", BASE + "/api/otovoice/engine/offer", {"sdp": pc.localDescription.sdp, "type": "offer",
                   "requestData": {"agentId": AGENT, "timezone": "America/New_York", "variables": {}}}, auth)
    else:
        conf = json.load(open(os.environ.get("PROBE_CFG", "dental_cfg.json")))
        conf.update({"llmModel": "openai/gpt-oss-120b", "ttsProvider": "cartesia", "cartesiaVoiceId": "6ccbfb76-1fc6-48f7-b71d-91ac6298247b",
                     "voiceEmotion": "auto", "fallbackVoice": "aura-2-helena-en", "voiceId": "aura-2-helena-en"})
        ans = http("POST", BASE + "/api/offer", {"sdp": pc.localDescription.sdp, "type": "offer", "requestData": {"config": conf}})
    await pc.setRemoteDescription(RTCSessionDescription(sdp=ans["sdp"], type=ans["type"]))
    t0 = time.time()
    while pc.iceConnectionState not in ("completed", "connected") and time.time() - t0 < 20:
        await asyncio.sleep(0.05)
    ice_ms = int((time.time() - t_offer) * 1000)
    pair = None
    try:
        tr = pc.getTransceivers()[0].sender.transport.transport
        conn = tr._connection
        nom = conn._nominated.get(1) if hasattr(conn, "_nominated") else None
        if nom:
            pair = {"local": nom.local_candidate.type, "remote": nom.remote_candidate.type, "remoteAddr": f"{nom.remote_candidate.host}:{nom.remote_candidate.port}"}
    except Exception:
        pass
    print(json.dumps({"ice": pc.iceConnectionState, "connectMs": ice_ms, "relayOnly": RELAY, "pair": pair}))
    if pc.iceConnectionState not in ("completed", "connected"):
        await pc.close(); return

    # greeting
    t0 = time.time()
    while not any(e.get("type") == "bot_stopped" for e in events) and time.time() - t0 < 15:
        await asyncio.sleep(0.05)
    await asyncio.sleep(0.6)
    greet = [e for e in events if e.get("type") == "reply_check" or e.get("type") == "ready"]
    print(json.dumps({"ready": next((e for e in events if e.get("type") == "ready"), {}).get("ttsProvider"), "greetingAudio": st["first_audio"] is not None}))

    results = []
    for i, clip in enumerate(clips):
        n0 = len(events)
        st["first_audio"] = None
        mic.say(clip)
        while mic.done_at is None:
            await asyncio.sleep(0.01)
        end = mic.done_at
        st["first_audio"] = None
        t0 = time.time()
        barge = None
        if i == len(clips) - 1:
            # interrupt this reply ~0.7 s after the agent starts talking
            while st["first_audio"] is None and time.time() - t0 < 8:
                await asyncio.sleep(0.01)
            first = st["first_audio"]
            await asyncio.sleep(0.7)
            cut_start = time.time()
            mic.say(cut)
            # wait for the agent audio to go silent
            while time.time() - cut_start < 6:
                await asyncio.sleep(0.01)
                if st["last_loud"] < time.time() - 0.25 and time.time() - cut_start > 0.3:
                    break
            silent_at = st["last_loud"]
            barge = {"agentAudioStoppedMsAfterCallerStarted": int((silent_at - cut_start) * 1000), "cutStartEpoch": round(cut_start, 3),
                     "callerVoiceOnsetMs": int(np.argmax(np.abs(cut) > 1000) / RATE * 1000)}
            t1 = time.time()
            while not any(e.get("type") == "bot_stopped" for e in events[n0:]) and time.time() - t1 < 4:
                await asyncio.sleep(0.05)
            # wait for the apology/follow-up reply
            t2 = time.time()
            while time.time() - t2 < 10:
                await asyncio.sleep(0.1)
                rc = [e for e in events[n0:] if e.get("type") == "reply_check"]
                if len(rc) >= 2 and not st["speaking"]:
                    break
            await asyncio.sleep(1.0)
        else:
            while time.time() - t0 < 12:
                await asyncio.sleep(0.02)
                if st["first_audio"] is not None and any(e.get("type") == "bot_stopped" for e in events[n0:]):
                    break
            first = st["first_audio"]
            await asyncio.sleep(0.9)
        new = events[n0:]
        timing = next((e for e in new if e.get("type") == "timing"), {})
        rcs = [e for e in new if e.get("type") == "reply_check"]
        clear = [e for e in new if e.get("type") == "clear_audio"]
        heard = " ".join(e.get("text", "") for e in new if e.get("type") == "transcript")
        res = {"turn": i + 1, "caller": LINES[i], "heard": heard,
               "clientTtfaMs": int((first - end) * 1000) if first else None,
               "serverTtfaMs": timing.get("ttfaMs"),
               "replyChecks": [{k: r.get(k) for k in ("words", "sentences", "chars", "capped", "interrupted", "text")} for r in rcs]}
        if barge is not None:
            res["bargeIn"] = {**barge, "clear_audio": [{k: c.get(k) for k in ("bargeIn", "aborted", "flushedChunks", "flushedMs", "trackFlushedMs")} for c in clear]}
        print(json.dumps(res))
        results.append(res)
    await pc.close()
    await asyncio.sleep(2)


asyncio.run(main())

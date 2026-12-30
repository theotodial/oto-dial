// OTO Voice streaming engine client: Pipecat's official WebRTC transport (SmallWebRTCTransport).
// The browser sends its SDP offer to /api/otovoice/engine/offer (JWT auth; Node checks agent ownership and
// forwards to the Pipecat worker). Mic and agent audio then flow as native WebRTC tracks (Opus over UDP,
// via our TURN relay when the network needs it): the browser's own jitter buffer and echo cancellation,
// no PCM chunks, no hand-made playback queue. Barge-in is handled by the engine: it stops the outgoing
// track the moment the caller speaks, so nothing stale can keep playing here.
// Live UI events (transcript, agent text, timing, clear_audio, ...) arrive as RTVI server messages.

import { resolvedApiBaseURL } from "../api";

export const ENGINE_OFFER_PATH = "/api/otovoice/engine/offer";
export const ENGINE_ICE_PATH = "/api/otovoice/engine/ice";

// Forced on so the agent's own voice from the phone speaker never re-triggers barge-in.
export const MIC_CONSTRAINTS = {
  echoCancellation: true,
  noiseSuppression: true,
  autoGainControl: true,
  channelCount: 1,
};

const DEFAULT_ICE = [{ urls: ["stun:stun.l.google.com:19302"] }];

function apiUrl(path) {
  const base = String(resolvedApiBaseURL || "").replace(/\/$/, "");
  return base ? base + path : path;
}

async function fetchIceServers(token) {
  try {
    const res = await fetch(apiUrl(ENGINE_ICE_PATH), { headers: { Authorization: "Bearer " + token }, cache: "no-store" });
    if (!res.ok) return DEFAULT_ICE;
    const data = await res.json();
    return Array.isArray(data?.iceServers) && data.iceServers.length ? data.iceServers : DEFAULT_ICE;
  } catch {
    return DEFAULT_ICE;
  }
}

/** Warm the WebRTC client chunks while the user looks at the Test Lab, so Start Call doesn't wait on a download. */
export function preloadWebRTC() {
  import("@pipecat-ai/client-js").catch(() => {});
  import("@pipecat-ai/small-webrtc-transport").catch(() => {});
}

/** Plain-language reason for a failed start, shown in the Test Lab. */
export function describeStartError(err) {
  const name = err?.name || "";
  const msg = String(err?.message || err || "");
  if (name === "NotAllowedError" || name === "SecurityError" || /permission|denied|not allowed/i.test(msg)) {
    return "Microphone blocked. Allow mic access for otodial.com in your browser settings, then start the call again.";
  }
  if (name === "NotFoundError" || /requested device not found/i.test(msg)) return "No microphone found on this device.";
  if (name === "NotReadableError") return "Your microphone is busy in another app. Close it and try again.";
  return "";
}

export function createEngineCall({ token, agentId, variables = {}, timezone = "", messages = [], onEvent, onFallback, onEnded, onError } = {}) {
  let client = null;
  let audioEl = null;
  let ready = false;
  let ended = false;
  let fellBack = false;
  let connectTimer = null;

  const emit = (evt) => {
    try { onEvent?.(evt); } catch {}
  };

  const cleanup = () => {
    if (connectTimer) clearTimeout(connectTimer);
    connectTimer = null;
    if (audioEl) {
      try { audioEl.pause(); } catch {}
      audioEl.srcObject = null;
      audioEl.remove();
    }
    audioEl = null;
    rtc = null;
  };

  const fallBack = (reason) => {
    if (fellBack || ended) return;
    fellBack = true;
    const c = client;
    client = null;
    cleanup();
    c?.disconnect().catch(() => {});
    onFallback?.(reason);
  };

  const finish = () => {
    if (ended || fellBack) return;
    ended = true;
    cleanup();
    onEnded?.();
  };

  let botTrackId = "";
  const localTrackIds = new Set();
  // Attach the agent's remote WebRTC track to our <audio> element. SmallWebRTCTransport fires
  // onTrackStarted for REMOTE tracks without a participant argument (and again on every unmute),
  // so "no participant" means remote; only the local mic carries { local: true }.
  const playBotTrack = (track) => {
    if (!audioEl || !track || track.kind !== "audio" || localTrackIds.has(track.id)) return;
    if (botTrackId !== track.id || !audioEl.srcObject) {
      botTrackId = track.id;
      audioEl.srcObject = new MediaStream([track]);
      lowLatencyPlayout(track);
    }
    if (!audioEl.paused) return;
    const p = audioEl.play();
    if (p?.catch) p.catch(() => onError?.("Tap the page once to let the agent's voice play."));
  };
  let rtc = null; // our SmallWebRTCTransport (its RTCPeerConnection is rtc.pc)
  // Ask Chrome's jitter buffer to play as early as the network allows (it still adapts to real jitter):
  // measured ~300 ms average buffering on a 250 ms-RTT link without this hint.
  const lowLatencyPlayout = (track) => {
    try {
      const r = rtc?.pc?.getReceivers?.().find((x) => x.track === track || x.track?.id === track.id);
      if (!r) return;
      if ("jitterBufferTarget" in r) r.jitterBufferTarget = 0;
      if ("playoutDelayHint" in r) r.playoutDelayHint = 0;
    } catch {}
  };
  const attachFromClient = () => {
    try {
      const local = client?.tracks?.()?.local?.audio;
      if (local) localTrackIds.add(local.id);
      // Belt and braces: take the agent's audio straight from the peer connection's receiver.
      const recv = rtc?.pc?.getReceivers?.().find((r) => r.track?.kind === "audio" && r.track.readyState === "live");
      if (recv?.track) playBotTrack(recv.track);
    } catch {}
  };

  return {
    async start() {
      // Unlock audio output inside the user's tap (mobile Chrome autoplay rules).
      audioEl = document.createElement("audio");
      audioEl.autoplay = true;
      audioEl.setAttribute("playsinline", "");
      audioEl.style.display = "none";
      document.body.appendChild(audioEl);
      try { audioEl.play().catch(() => {}); } catch {}

      // Ask for the mic first so a denied permission gets a clear message (not a silent fallback).
      try {
        const probe = await navigator.mediaDevices.getUserMedia({ audio: { ...MIC_CONSTRAINTS } });
        probe.getTracks().forEach((t) => t.stop());
      } catch (err) {
        cleanup();
        const friendly = describeStartError(err);
        const e = new Error(friendly || "Microphone unavailable: " + (err?.message || err));
        e.micDenied = true;
        throw e;
      }

      const [{ PipecatClient }, { SmallWebRTCTransport }, iceServers] = await Promise.all([
        import("@pipecat-ai/client-js"),
        import("@pipecat-ai/small-webrtc-transport"),
        fetchIceServers(token),
      ]);
      emit({ type: "transport_info", transport: "webrtc", iceServers: iceServers.length, turn: iceServers.some((s) => [].concat(s.urls).some((u) => /^turns?:/.test(u))) });

      const transport = (rtc = new SmallWebRTCTransport({
        iceServers,
        waitForICEGathering: false,
        webrtcRequestParams: {
          endpoint: apiUrl(ENGINE_OFFER_PATH),
          headers: new Headers({ Authorization: "Bearer " + token }),
          requestData: { agentId, variables, timezone, messages },
          timeout: 20000,
        },
      }));

      client = new PipecatClient({
        transport,
        enableMic: true,
        enableCam: false,
        callbacks: {
          onServerMessage: (data) => {
            if (!data || typeof data !== "object") return;
            if (data.type === "ready") {
              ready = true;
              if (connectTimer) clearTimeout(connectTimer);
              attachFromClient();
            }
            if (data.type === "bot_started") attachFromClient();
            emit(data);
          },
          onTrackStarted: (track, participant) => {
            if (track?.kind !== "audio") return;
            if (participant?.local) { localTrackIds.add(track.id); return; }
            playBotTrack(track);
          },
          onTransportStateChanged: (state) => {
            emit({ type: "transport_state", state });
            if (state === "error" && !ready) fallBack("webrtc_error");
          },
          onDisconnected: () => {
            if (!ready) fallBack("webrtc_closed");
            else finish();
          },
          onBotDisconnected: () => {
            if (ready) finish();
          },
          onError: (msg) => {
            const text = msg?.data?.message || msg?.data?.error || "";
            if (!ready) fallBack("webrtc_error");
            else if (text) onError?.("Voice engine: " + text);
          },
        },
      });

      // ICE that never completes (strict firewall) -> fall back to the legacy loop instead of hanging.
      connectTimer = setTimeout(() => {
        if (!ready) {
          onError?.("Couldn't open a live audio connection on this network. Switched to the backup voice loop.");
          fallBack("ice_timeout");
        }
      }, 15000);

      try {
        await client.connect();
        attachFromClient();
      } catch (err) {
        if (!ready) fallBack("offer_failed");
        else onError?.("Voice engine connection error");
      }
    },
    stop() {
      const c = client;
      client = null;
      ended = true;
      cleanup();
      c?.disconnect().catch(() => {});
    },
    /** Phone keypad press (0-9, *, #): the engine collects digits and flushes on # or a short pause. */
    sendDtmf(digit) {
      if (!client || !ready || !/^[0-9*#]$/.test(String(digit))) return false;
      try { client.sendClientMessage("dtmf", { digit: String(digit) }); return true; } catch { return false; }
    },
    interrupt() {
      // WebRTC barge-in is server side (the engine stops the outgoing track as soon as you speak).
      emit({ type: "client_flush", clientFlushedMs: 0, stoppedSources: 0, reason: "webrtc" });
    },
  };
}

import { useState, useEffect, useRef, useCallback } from "react";
import { io } from "socket.io-client";
import { useSearchParams, useNavigate } from "react-router-dom";
import { MessageSquareText, Mic, MicOff, Phone, PhoneOff, PhoneIncoming, PhoneOutgoing, PhoneCall, Loader2, Activity, Bot, Send, Hand, Wrench, ListChecks, BookOpen, SlidersHorizontal, FlaskConical, Plus, Radio, Timer, Wifi, WifiOff, ChevronDown, Sparkles } from "lucide-react";
import ScenarioSuitePanel from "../components/ScenarioSuitePanel";
import { listAgents, runTextTest, callMyPhoneToTest, getEngineStatus } from "../api";
import { createEngineCall, preloadWebRTC } from "../engineClient";
import { createBrowserCapture, blobToBase64 } from "../browserCapture";
import { createVoicePlayer, bargeInProfile, defaultBargeLevel } from "../voicePlayer";
import { PageHero, Card, EmptyState, Field, Tabs, errMsg } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";

const SOCKET_URL = "/otovoice-voice";
const getAgentId = (a) => (a ? a._id || a.id : null);
const fmtClock = (s) => `${String(Math.floor(s / 60)).padStart(2, "0")}:${String(s % 60).padStart(2, "0")}`;

const TABS = [
  { id: "voice", label: "Voice call", icon: Mic },
  { id: "text", label: "Text chat", icon: MessageSquareText },
  { id: "scenarios", label: "Scenario suite", icon: ListChecks },
  { id: "phone", label: "Call my phone", icon: Phone },
];

const TIMEZONES = ["America/New_York", "America/Chicago", "America/Denver", "America/Los_Angeles", "Europe/London", "Asia/Karachi", "Asia/Dubai", "UTC"];

function Meter({ label, value, color, max = 1500 }) {
  const v = Number(value) || 0;
  return (
    <div className="ov-card-alt" style={{ padding: 12 }}>
      <div className="ov-text-muted" style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.06em", textTransform: "uppercase" }}>{label}</div>
      <div className="ov-mono" style={{ fontSize: 20, fontWeight: 800, marginTop: 4 }}>
        {v ? v : "—"}
        {v ? <span className="ov-text-muted" style={{ fontSize: 11, fontWeight: 500 }}> ms</span> : null}
      </div>
      <div className="ov-progress" style={{ height: 4, marginTop: 8 }}>
        <span style={{ width: `${Math.min(100, (v / max) * 100)}%`, background: color }} />
      </div>
    </div>
  );
}

// Compact per-turn timing bar: micStop -> sttDone -> llmFirstToken -> ttsFirstByte -> audioPlayStart.
function legacyTiming(l) {
  if (!l) return null;
  const stt = Number(l.sttMs) || 0;
  const llm = stt + (Number(l.ragOrToolMs) || 0) + (Number(l.llmTtftMs) || Number(l.llmMs) || 0);
  const tts = llm + (Number(l.ttsFirstByteMs) || Number(l.ttsMs) || 0);
  const play = Math.max(tts, Number(l.micStopToAudioStartMs) || 0);
  return { sttDoneMs: stt, llmFirstTokenMs: llm, ttsFirstByteMs: tts, audioPlayStartMs: play, ttfaMs: play, legacy: true };
}

function TimingBar({ timing }) {
  if (!timing || !timing.audioPlayStartMs) return null;
  const s = Number(timing.sttDoneMs) || 0;
  const l = Math.max(s, Number(timing.llmFirstTokenMs) || s);
  const t = Math.max(l, Number(timing.ttsFirstByteMs) || l);
  const p = Math.max(t, Number(timing.audioPlayStartMs) || t);
  const total = Math.max(1, p);
  const segs = [
    { k: "stt", ms: s, c: "#38bdf8" },
    { k: "llm", ms: l - s, c: "#a78bfa" },
    { k: "tts", ms: t - l, c: "#f59e0b" },
    { k: "play", ms: p - t, c: "#34d399" },
  ];
  const slow = p > 2000;
  return (
    <div style={{ margin: "4px 6px 0", width: 260, maxWidth: "80vw" }} title="micStop → sttDone → llmFirstToken → ttsFirstByte → audioPlayStart">
      <div style={{ display: "flex", height: 6, borderRadius: 3, overflow: "hidden", background: "var(--ov-surface-alt)" }}>
        {segs.map((g) => <span key={g.k} style={{ width: `${(g.ms / total) * 100}%`, background: g.c }} />)}
      </div>
      <div className="ov-text-muted ov-mono" style={{ fontSize: 10.5, marginTop: 3 }}>
        {segs.map((g) => `${g.k} ${g.ms}`).join(" · ")} · <b style={{ color: slow ? "#ef4444" : "inherit" }}>{p}ms</b>{timing.legacy ? " (legacy)" : ""}
      </div>
    </div>
  );
}

function VoiceOrb({ active, listening, speaking }) {
  const state = listening ? "listening" : speaking ? "speaking" : active ? "live" : "idle";
  const ring = listening ? "#f87171" : "#38bdf8";
  return (
    <div className="relative flex items-center justify-center" style={{ width: 168, height: 168 }}>
      {active &&
        [0, 1, 2].map((i) => (
          <span
            key={i}
            style={{
              position: "absolute",
              inset: 0,
              borderRadius: "50%",
              border: `2px solid ${ring}`,
              opacity: 0,
              animation: `ov-ping 2.4s cubic-bezier(0,0,.2,1) ${i * 0.8}s infinite`,
            }}
          />
        ))}
      <div
        className="flex items-center justify-center"
        style={{
          width: 132,
          height: 132,
          borderRadius: "50%",
          background: active ? (listening ? "radial-gradient(circle at 30% 30%, #fca5a5, #dc2626 70%)" : "radial-gradient(circle at 30% 30%, #7dd3fc, #3b82f6 55%, #7c5cff)") : "var(--ov-surface-alt)",
          boxShadow: active ? `0 0 60px -10px ${listening ? "#ef4444" : "#3b82f6"}, inset 0 2px 0 rgba(255,255,255,.25)` : "inset 0 0 0 1px var(--ov-border-strong)",
          transition: "all .4s cubic-bezier(.22,1,.36,1)",
          transform: speaking ? "scale(1.04)" : "scale(1)",
          animation: speaking ? "ov-float 1.6s ease-in-out infinite" : undefined,
        }}
      >
        {active ? (
          <span className={`ov-wave ${state === "live" ? "idle" : ""}`} style={{ height: 40, gap: 4 }}>
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} style={{ width: 4, background: "#fff" }} />
            ))}
          </span>
        ) : (
          <Mic size={40} className="ov-text-muted" />
        )}
      </div>
    </div>
  );
}

export default function TestLabPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { testMode } = useOtoVoice();
  const [agents, setAgents] = useState([]);
  const [agentsLoaded, setAgentsLoaded] = useState(false);
  const [selectedAgent, setSelectedAgent] = useState(null);
  const [tab, setTab] = useState("voice");
  const [showVars, setShowVars] = useState(false);
  const [variables, setVariables] = useState({
    first_name: "",
    company: "",
    company_name: "",
    agent_name: "",
    service_type: "",
    target_outcome: "",
    calendar_link_or_tool: "",
    fallback_phone: "",
    date_time: "",
    timezone: (typeof Intl !== "undefined" && Intl.DateTimeFormat().resolvedOptions().timeZone) || "America/New_York",
  });

  const [voiceConnected, setVoiceConnected] = useState(false);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const [sessionActive, setSessionActive] = useState(false);
  const [starting, setStarting] = useState(false);
  const [speaking, setSpeaking] = useState(false);
  const [direction, setDirection] = useState(null);
  const [callId, setCallId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [ringing, setRinging] = useState(null);
  const [transcript, setTranscript] = useState([]);
  const [telemetry, setTelemetry] = useState({ sttMs: 0, llmMs: 0, llmTtftMs: 0, ttsMs: 0, ragOrToolMs: 0, totalMs: 0, micStopToAudioStartMs: 0, toolEvents: [] });
  const [bargeLevel, setBargeLevel] = useState(defaultBargeLevel);
  const [turnState, setTurnState] = useState("idle");
  const bargedRef = useRef(false);
  const [heardText, setHeardText] = useState("");
  const [handsFree, setHandsFree] = useState(true);
  const [spokenText, setSpokenText] = useState("");
  const [callerPhone, setCallerPhone] = useState("");
  const [flowState, setFlowState] = useState(null);
  const [kbHits, setKbHits] = useState([]);

  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(null);

  const [testPhone, setTestPhone] = useState("");
  const [testTz, setTestTz] = useState("America/New_York");
  const [callingPhone, setCallingPhone] = useState(false);
  const [phoneCallResult, setPhoneCallResult] = useState(null);

  const socketRef = useRef(null);
  const engineRef = useRef(null);
  const engineStatusRef = useRef(null);
  useEffect(() => {
    getEngineStatus().then((s) => {
      engineStatusRef.current = s;
      if (s?.enabled && s?.healthy) preloadWebRTC();
    });
  }, []);
  const captureRef = useRef(null);
  const playerRef = useRef(null);
  const sessionActiveRef = useRef(false);
  const sessionIdRef = useRef("");
  const handsFreeRef = useRef(true);
  const micStopAtRef = useRef(0);
  const resumeListeningRef = useRef(() => {});
  const timerRef = useRef(null);
  const transcriptEndRef = useRef(null);
  const chatEndRef = useRef(null);

  useEffect(() => {
    listAgents()
      .then((list) => {
        setAgents(list);
        const paramId = searchParams.get("agentId");
        setSelectedAgent((paramId && list.find((a) => getAgentId(a) === paramId)) || list[0] || null);
      })
      .catch(() => setAgents([]))
      .finally(() => setAgentsLoaded(true));
  }, [searchParams]);

  useEffect(() => {
    transcriptEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [transcript]);
  useEffect(() => {
    chatEndRef.current?.scrollIntoView({ behavior: "smooth", block: "nearest" });
  }, [messages, isSending]);

  const resumeListening = useCallback(() => {
    if (!sessionActiveRef.current) return;
    setSpeaking(false);
    setTurnState("listening");
    if (handsFreeRef.current) captureRef.current?.arm();
  }, []);

  const stopAudio = useCallback(() => {
    playerRef.current?.stop("aborted");
    setSpeaking(false);
  }, []);

  const enqueuePlayback = useCallback((item) => {
    if (!item) return;
    captureRef.current?.setAiSpeaking(true);
    setSpeaking(true);
    setTurnState("speaking");
    playerRef.current?.enqueue(item);
  }, []);

  const playAudioBase64 = useCallback(
    (base64, mt) => {
      if (!base64) return;
      enqueuePlayback({ kind: "audio", base64, mime: mt || "audio/mpeg" });
    },
    [enqueuePlayback],
  );

  const speakText = useCallback(
    (text) => {
      if (!text) return;
      enqueuePlayback({ kind: "speech", text });
    },
    [enqueuePlayback],
  );

  useEffect(() => {
    resumeListeningRef.current = resumeListening;
  }, [resumeListening]);

  useEffect(() => {
    playerRef.current = createVoicePlayer({
      onFirstAudio: () => {
        if (!micStopAtRef.current) return;
        const micStopToAudioStartMs = Date.now() - micStopAtRef.current;
        micStopAtRef.current = 0;
        setTelemetry((t) => ({ ...t, micStopToAudioStartMs }));
        setTranscript((prev) => {
          const next = [...prev];
          for (let i = next.length - 1; i >= 0; i--) {
            if (next[i].role === "agent") {
              next[i] = { ...next[i], latency: { ...(next[i].latency || {}), micStopToAudioStartMs } };
              break;
            }
          }
          return next;
        });
      },
      onQueueEmpty: () => {
        captureRef.current?.setAiSpeaking(false);
        socketRef.current?.emit("PLAYBACK_DONE");
        resumeListeningRef.current?.();
      },
    });
    return () => playerRef.current?.stop("aborted");
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("token") || "";
    const socket = io(SOCKET_URL, { auth: { token }, transports: ["websocket", "polling"], reconnection: true, reconnectionAttempts: 12 });
    socketRef.current = socket;

    socket.on("connect", () => {
      setVoiceConnected(true);
      setVoiceError(null);
      if (sessionActiveRef.current && sessionIdRef.current) {
        socket.emit("RESUME_SESSION", { sessionId: sessionIdRef.current }, (res) => {
          if (!res?.ok) setVoiceError("The call dropped. Start again to keep talking.");
        });
      }
    });
    socket.on("disconnect", () => setVoiceConnected(false));
    socket.on("SESSION_RESUMED", (data) => {
      if (data?.sessionId) sessionIdRef.current = data.sessionId;
      setSessionActive(true);
      sessionActiveRef.current = true;
      setVoiceError(null);
    });
    socket.on("connect_error", (err) => setVoiceError(err.message));

    socket.on("INCOMING_TEST_CALL", (data) => {
      setStarting(false);
      setRinging(data);
      try {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.connect(gain);
        gain.connect(ac.destination);
        osc.frequency.setValueAtTime(880, ac.currentTime);
        gain.gain.setValueAtTime(0.1, ac.currentTime);
        osc.start();
        osc.stop(ac.currentTime + 0.6);
      } catch {}
    });

    socket.on("SESSION_READY", (data) => {
      setStarting(false);
      setRinging(null);
      setSessionActive(true);
      sessionActiveRef.current = true;
      setTurnState("speaking");
      setHeardText("");
      setElapsed(0);
      setCallId(data.sessionId);
      sessionIdRef.current = data.sessionId || "";
      setDirection(data.direction);
      setFlowState(data.totalSteps ? { stepIndex: data.currentStepIndex || 0, totalSteps: data.totalSteps, stepName: "" } : null);
      setKbHits([]);
      setTranscript(data.firstMessage ? [{ role: "agent", text: data.firstMessage }] : []);
      setTelemetry({ sttMs: 0, llmMs: 0, llmTtftMs: 0, ttsMs: 0, ragOrToolMs: 0, totalMs: 0, micStopToAudioStartMs: 0, toolEvents: [] });
      playerRef.current?.unlock();
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
      const tts = data.tts || {};
      captureRef.current?.start().catch((err) => setVoiceError("Microphone unavailable: " + err.message));
      if (tts.streamed) {
        setTelemetry((t) => ({ ...t, ttsMs: tts.ttsMs || t.ttsMs }));
      } else if (tts.useBrowserSpeech && data.firstMessage) speakText(data.firstMessage);
      else if (tts.audioBase64) playAudioBase64(tts.audioBase64, tts.mimeType || "audio/mpeg");
      else if (data.firstMessage) speakText(data.firstMessage);
      else resumeListening();
    });

    socket.on("TRANSCRIPT", (data) => {
      const text = data.text || "";
      if (!text) {
        if (data.warning) setVoiceError(data.warning);
        return;
      }
      if ((data.role || "agent") === "user") setHeardText(text);
      setVoiceError(null);
      setTranscript((prev) => {
        const last = prev[prev.length - 1];
        if (data.role === "user" && last?.role === "user" && last.text === text) return prev;
        return [...prev, { role: data.role || "agent", text }];
      });
    });
    socket.on("TURN_STATE", (data) => {
      if (data?.state) setTurnState(data.state);
      if (data?.userText) setHeardText(data.userText);
      if (data?.error) setVoiceError(data.error);
      if (data?.state === "transcribing" || data?.state === "thinking") bargedRef.current = false;
      if (data?.state === "listening" && !playerRef.current?.isPlaying()) resumeListening();
    });
    socket.on("ERROR", (data) => {
      setVoiceError(data?.error || data?.code || "Voice turn failed");
      setTurnState("listening");
      resumeListening();
    });
    socket.on("SESSION_ERROR", (data) => {
      setStarting(false);
      setVoiceError(data?.error || "Could not start the session");
      setTurnState("idle");
    });
    socket.on("TOOL_CALL", (d) => setTelemetry((t) => ({ ...t, toolEvents: [...t.toolEvents, d] })));
    socket.on("LLM_REPLY", (data) => {
      if (data.text) setTranscript((prev) => [...prev, { role: "agent", text: data.text }]);
      setTelemetry((t) => ({ ...t, llmTtftMs: data.ttftMs ?? t.llmTtftMs }));
    });
    socket.on("TTS_AUDIO", (d) => {
      if (bargedRef.current) return;
      if (d.useBrowserSpeech && d.text) speakText(d.text);
      else if (d.audioBase64) playAudioBase64(d.audioBase64, d.mimeType || "audio/mp3");
      setTelemetry((t) => ({ ...t, ttsMs: d.ttsMs ?? t.ttsMs }));
    });
    const streams = new Map();
    socket.on("TTS_AUDIO_CHUNK", (d) => {
      if (bargedRef.current || !d?.streamId) return;
      let stream = streams.get(d.streamId);
      if (!stream) {
        stream = { kind: "stream", mime: d.mimeType || "audio/mpeg", chunks: [], done: false };
        streams.set(d.streamId, stream);
        enqueuePlayback(stream);
      }
      if (d.audioBase64) {
        const binary = atob(d.audioBase64);
        const bytes = new Uint8Array(binary.length);
        for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
        stream.chunks.push(bytes);
      }
      if (d.done) {
        playerRef.current?.notifyStreamDone(stream);
        streams.delete(d.streamId);
      }
      if (d.ttsMs) setTelemetry((t) => ({ ...t, ttsMs: d.ttsMs }));
    });
    socket.on("LATENCY", (d) => {
      const latency = {
        sttMs: d.sttMs ?? 0,
        llmMs: d.llmMs ?? d.llmTtftMs ?? 0,
        ttsMs: d.ttsMs ?? 0,
        ragOrToolMs: d.ragOrToolMs ?? 0,
        totalMs: d.totalMs ?? 0,
        micStopToAudioStartMs: d.micStopToAudioStartMs ?? 0,
        llmTtftMs: d.llmTtftMs ?? 0,
        ttsFirstByteMs: d.ttsFirstByteMs ?? 0,
      };
      setTelemetry((t) => ({ ...t, ...latency, llmTtftMs: d.llmTtftMs ?? t.llmTtftMs, micStopToAudioStartMs: t.micStopToAudioStartMs || latency.micStopToAudioStartMs || 0 }));
      setTranscript((prev) => {
        const next = [...prev];
        for (let i = next.length - 1; i >= 0; i--) {
          if (next[i].role === "agent") {
            next[i] = { ...next[i], latency };
            break;
          }
        }
        return next;
      });
    });
    socket.on("FLOW_STEP", (d) => setFlowState({ stepIndex: d.stepIndex, totalSteps: d.totalSteps, stepName: d.stepName || "" }));
    socket.on("KB_HITS", (d) => setKbHits(Array.isArray(d.hits) ? d.hits : []));
    socket.on("SILENCE_REPROMPT", (d) => {
      if (d?.text) setTranscript((prev) => [...prev, { role: "agent", text: d.text }]);
    });
    socket.on("CLEAR_AUDIO", () => {
      bargedRef.current = true;
      stopAudio();
      captureRef.current?.setAiSpeaking(false);
      resumeListening();
    });
    socket.on("SESSION_ENDED", (data) => {
      setSessionActive(false);
      sessionActiveRef.current = false;
      sessionIdRef.current = "";
      setVoiceRecording(false);
      setTurnState("idle");
      captureRef.current?.stop();
      setStarting(false);
      if (timerRef.current) clearInterval(timerRef.current);
      if (data?.callId) setCallId(data.callId);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      stopAudio();
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [playAudioBase64, speakText, stopAudio, resumeListening, enqueuePlayback]);

  useEffect(() => {
    captureRef.current?.setBargeProfile(bargeInProfile(bargeLevel));
  }, [bargeLevel]);

  useEffect(() => {
    handsFreeRef.current = handsFree;
    captureRef.current?.setMode(handsFree ? "handsfree" : "hold");
    if (sessionActiveRef.current && handsFree && !playerRef.current?.isPlaying() && turnState === "listening") {
      captureRef.current?.arm();
    }
  }, [handsFree, turnState]);

  useEffect(() => {
    captureRef.current = createBrowserCapture({
      endpointMs: 520,
      ...bargeInProfile(bargeLevel),
      bargeMsLimit: bargeInProfile(bargeLevel).bargeMs,
      onBargeIn: () => {
        bargedRef.current = true;
        stopAudio();
        socketRef.current?.emit("BARGE_IN");
        setTurnState("listening");
        setSpeaking(false);
      },
      onSpeechStart: () => {
        setVoiceRecording(true);
        setTurnState("listening");
        socketRef.current?.emit("SPEECH_START");
      },
      onUtterance: async (blob, meta) => {
        setVoiceRecording(false);
        if (!blob || meta?.silent) {
          if (meta?.manual) setVoiceError("No speech captured. Hold the button and speak, then release.");
          resumeListening();
          return;
        }
        setTurnState("transcribing");
        bargedRef.current = false;
        captureRef.current?.disarm();
        micStopAtRef.current = Date.now();
        socketRef.current?.emit("AUDIO_IN", {
          audioBase64: await blobToBase64(blob),
          mimeType: "audio/wav",
        });
      },
    });
    return () => captureRef.current?.stop();
  }, [resumeListening, stopAudio]);

  const startEngineSession = async () => {
    // Streaming engine over WebRTC (Pipecat SmallWebRTCTransport). Resolves false to use the legacy loop.
    if (!selectedAgent) return false;
    const status = engineStatusRef.current || (await getEngineStatus());
    if (!status.enabled || !status.healthy) return false;
    return new Promise((resolve) => {
      let settled = false;
      const done = (ok) => { if (!settled) { settled = true; resolve(ok); } };
      const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || variables.timezone || "America/New_York";
      const call = createEngineCall({
        token: localStorage.getItem("token") || "",
        agentId: getAgentId(selectedAgent),
        variables: { ...variables, timezone: variables.timezone || browserTz },
        timezone: browserTz,
        onFallback: () => { engineRef.current = null; done(false); },
        onEnded: () => {
          if (engineRef.current !== call) return;
          engineRef.current = null;
          setSessionActive(false);
          sessionActiveRef.current = false;
          setTurnState("idle");
          setSpeaking(false);
          if (timerRef.current) clearInterval(timerRef.current);
        },
        onError: (msg) => setVoiceError(msg),
        onEvent: (evt) => {
          if (evt.type === "ready") {
            done(true);
            setStarting(false);
            setRinging(null);
            setSessionActive(true);
            sessionActiveRef.current = true;
            setTurnState("listening");
            setElapsed(0);
            setCallId(null);
            setDirection("inbound");
            setTranscript([]);
            setTelemetry({ sttMs: 0, llmMs: 0, llmTtftMs: 0, ttsMs: 0, ragOrToolMs: 0, totalMs: 0, micStopToAudioStartMs: 0, toolEvents: [] });
            if (timerRef.current) clearInterval(timerRef.current);
            timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
          } else if (evt.type === "interim") {
            setHeardText(evt.text || "");
          } else if (evt.type === "transcript" && evt.text) {
            setHeardText(evt.text);
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role === "user" && !last.closed) return [...prev.slice(0, -1), { ...last, text: `${last.text} ${evt.text}` }];
              return [...prev, { role: "user", text: evt.text }];
            });
          } else if (evt.type === "agent_text" && evt.text) {
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              if (last?.role === "agent" && !last.closed) return [...prev.slice(0, -1), { ...last, text: `${last.text} ${evt.text}` }];
              const closedPrev = last?.role === "user" ? [...prev.slice(0, -1), { ...last, closed: true }] : prev;
              return [...closedPrev, { role: "agent", text: evt.text }];
            });
          } else if (evt.type === "bot_started") {
            setSpeaking(true);
            setTurnState("speaking");
          } else if (evt.type === "bot_stopped") {
            setSpeaking(false);
            setTurnState("listening");
            setTranscript((prev) => {
              const last = prev[prev.length - 1];
              return last?.role === "agent" ? [...prev.slice(0, -1), { ...last, closed: true }] : prev;
            });
          } else if (evt.type === "clear_audio") {
            setSpeaking(false);
            setTurnState("listening");
            if (evt.bargeIn) {
              // Barge-in: the engine stopped the WebRTC audio and dropped flushedChunks (40 ms each) of the unsent reply.
              setTranscript((prev) => {
                const next = [...prev];
                for (let i = next.length - 1; i >= 0; i--) {
                  if (next[i].role === "agent") {
                    next[i] = { ...next[i], bargeIn: { flushedChunks: evt.flushedChunks || 0, flushedMs: evt.flushedMs || 0 } };
                    break;
                  }
                }
                return next;
              });
            }
          } else if (evt.type === "client_flush") {
            setTranscript((prev) => {
              const next = [...prev];
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].role === "agent" && next[i].bargeIn) {
                  next[i] = { ...next[i], bargeIn: { ...next[i].bargeIn, clientFlushedMs: evt.clientFlushedMs || 0, stoppedSources: evt.stoppedSources || 0 } };
                  break;
                }
              }
              return next;
            });
          } else if (evt.type === "tts_fallback") {
            setVoiceError(evt.provider === "deepgram" ? "Cartesia voice hiccup: this call switched to Aura-2 automatically." : "");
          } else if (evt.type === "timing") {
            setTelemetry((t) => ({ ...t, sttMs: evt.sttDoneMs || 0, llmTtftMs: (evt.llmFirstTokenMs || 0) - (evt.sttDoneMs || 0), ttsMs: (evt.ttsFirstByteMs || 0) - (evt.llmFirstTokenMs || 0), totalMs: evt.ttfaMs || 0, micStopToAudioStartMs: evt.ttfaMs || 0 }));
            setTranscript((prev) => {
              const next = [...prev];
              for (let i = next.length - 1; i >= 0; i--) {
                if (next[i].role === "agent") {
                  next[i] = { ...next[i], timing: evt };
                  break;
                }
              }
              return next;
            });
          }
        },
      });
      engineRef.current = call;
      call.start().catch((err) => {
        engineRef.current = null;
        setVoiceError(err?.micDenied ? err.message : "Microphone unavailable: " + err.message);
        // A blocked mic would fail the backup loop too: stop here with the clear message instead.
        done(err?.micDenied ? "blocked" : false);
      });
      // WebRTC needs the offer/answer + ICE; give it 16 s before using the backup loop.
      setTimeout(() => done(false), 16000);
    });
  };

  const startSession = async (dir) => {
    if (!selectedAgent) return;
    if (!handsFree) return startLegacySession(dir);
    setStarting(true);
    setVoiceError(null);
    const ok = await startEngineSession().catch(() => false);
    if (ok === "blocked") {
      setStarting(false);
      return;
    }
    if (ok) return;
    engineRef.current?.stop();
    engineRef.current = null;
    startLegacySession(dir);
  };

  const startLegacySession = (dir) => {
    if (!selectedAgent) return;
    bargedRef.current = false;
    setStarting(true);
    playerRef.current?.unlock();
    captureRef.current?.start().catch((err) => setVoiceError("Microphone unavailable: " + err.message));
    setCallId(null);
    sessionIdRef.current = "";
    const browserTz = Intl.DateTimeFormat().resolvedOptions().timeZone || variables.timezone || "America/New_York";
    socketRef.current?.emit("START_SESSION", { agentId: getAgentId(selectedAgent), direction: dir, variables: { ...variables, timezone: variables.timezone || browserTz }, callerPhone: callerPhone.trim(), timezone: browserTz });
    setTranscript([]);
      setTelemetry({ sttMs: 0, llmMs: 0, llmTtftMs: 0, ttsMs: 0, ragOrToolMs: 0, totalMs: 0, micStopToAudioStartMs: 0, toolEvents: [] });
    setTimeout(() => setStarting(false), 12000);
  };

  const acceptCall = () => {
    captureRef.current?.start().catch((err) => setVoiceError("Microphone unavailable: " + err.message));
    socketRef.current?.emit("ACCEPT_CALL");
    setRinging(null);
  };
  const declineCall = () => {
    socketRef.current?.emit("DECLINE_CALL");
    setRinging(null);
  };

  const beginHold = async () => {
    try {
      stopAudio();
      captureRef.current?.disarm();
      await captureRef.current?.start();
      captureRef.current?.beginHold();
      setHandsFree(false);
      handsFreeRef.current = false;
      setVoiceRecording(true);
      setTurnState("listening");
      setVoiceError(null);
    } catch (err) {
      setVoiceError("Microphone unavailable: " + err.message);
    }
  };
  const endHold = () => {
    if (!voiceRecording) return;
    setVoiceRecording(false);
    captureRef.current?.endHold();
  };
  const sendTurn = () => {
    captureRef.current?.sendTurn();
  };

  const handleBargeIn = () => {
    engineRef.current?.interrupt();
    bargedRef.current = true;
    socketRef.current?.emit("BARGE_IN");
    stopAudio();
    captureRef.current?.setAiSpeaking(false);
    resumeListening();
  };
  const handleEndCall = () => {
    engineRef.current?.stop();
    engineRef.current = null;
    socketRef.current?.emit("STOP_SESSION");
    captureRef.current?.stop();
    setVoiceRecording(false);
    setSessionActive(false);
    sessionActiveRef.current = false;
    sessionIdRef.current = "";
    setTurnState("idle");
    stopAudio();
    if (timerRef.current) clearInterval(timerRef.current);
  };

  const handleSpokenText = (e) => {
    e?.preventDefault();
    if (!spokenText.trim()) return;
    bargedRef.current = false;
    captureRef.current?.disarm();
    setTurnState("thinking");
    micStopAtRef.current = Date.now();
    socketRef.current?.emit("AUDIO_IN", { textOverride: spokenText });
    setTranscript((prev) => [...prev, { role: "user", text: spokenText }]);
    setSpokenText("");
  };

  const handleTextSubmit = async (e) => {
    e.preventDefault();
    if (!selectedAgent || !chatInput.trim()) return;
    setIsSending(true);
    const userMsg = { role: "user", content: chatInput };
    setMessages((prev) => [...prev, userMsg]);
    setChatInput("");
    const start = performance.now();
    try {
      const res = await runTextTest({ agentId: getAgentId(selectedAgent), messages: [...messages, userMsg], variables, callerPhone: callerPhone.trim(), timezone: variables.timezone || "" });
      setCurrentTurn({ latencyMs: Math.round(performance.now() - start), ttftMs: res.ttftMs || 0, toolCalls: res.toolCalls || [], systemPrompt: res.renderedSystemPrompt ?? res.systemPrompt ?? "" });
      setMessages((prev) => [...prev, { role: "assistant", content: res.reply || "" }]);
    } catch (err) {
      setMessages((prev) => [...prev, { role: "error", content: errMsg(err) }]);
    } finally {
      setIsSending(false);
    }
  };

  const handleCallMyPhone = async () => {
    if (!selectedAgent || !testPhone.trim()) return;
    setCallingPhone(true);
    setPhoneCallResult(null);
    try {
      const res = await callMyPhoneToTest({ agentId: getAgentId(selectedAgent), toNumber: testPhone.trim(), timezone: testTz });
      setPhoneCallResult({ ok: true, msg: `Calling ${testPhone.trim()} now. Call ID ${res.callId || "created"}.` });
    } catch (err) {
      setPhoneCallResult({ ok: false, msg: errMsg(err, "Failed to place test call") });
    } finally {
      setCallingPhone(false);
    }
  };

  const totalMs = telemetry.totalMs || ((telemetry.sttMs || 0) + (telemetry.llmMs || telemetry.llmTtftMs || 0) + (telemetry.ttsMs || 0));
  const stateLabel = {
    idle: "Idle",
    listening: "Listening...",
    transcribing: "Transcribing...",
    thinking: "Thinking...",
    speaking: "Speaking...",
  }[turnState] || "Idle";

  if (agentsLoaded && agents.length === 0) {
    return (
      <div className="flex flex-col gap-6">
        <PageHero art="testLab" eyebrow="Test Lab" eyebrowIcon={FlaskConical} title="Talk to your AI agents before customers do" subtitle="Run live voice calls in your browser, chat over text, execute scenario suites or ring your own phone." />
        <div className="ov-card">
          <EmptyState
            icon={Bot}
            title="Create an agent to start testing"
            text="You need at least one agent before you can run voice, text or phone tests."
            action={
              <button type="button" className="ov-btn-primary" onClick={() => navigate("/otovoice/agents")}>
                <Plus /> Create agent
              </button>
            }
          />
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-6">
      <PageHero
        art="testLab"
        eyebrow="Test Lab"
        eyebrowIcon={FlaskConical}
        title="Talk to your AI agents before customers do"
        subtitle="Browser voice tests run the real speech, LLM and voice pipeline, show up in Call Logs and are always free. Deepgram Aura-2 Thalia is the default voice. Edge TTS stays available as the automatic fallback."
      />

      <div className="ov-card" style={{ padding: 16 }}>
        <div className="flex flex-wrap items-end gap-3">
          <Field label="Agent" style={{ minWidth: 220, flex: "1 1 220px" }}>
            <select className="ov-select" value={getAgentId(selectedAgent) || ""} onChange={(e) => setSelectedAgent(agents.find((a) => getAgentId(a) === e.target.value) || null)}>
              {agents.map((a) => (
                <option key={getAgentId(a)} value={getAgentId(a)}>
                  {a.name}
                </option>
              ))}
            </select>
          </Field>
          <Field label="Caller phone (memory & timezone)" style={{ minWidth: 200, flex: "1 1 200px" }}>
            <input className="ov-input ov-mono" placeholder="+15551234567" value={callerPhone} onChange={(e) => setCallerPhone(e.target.value)} />
          </Field>
          <button type="button" className="ov-btn-secondary" onClick={() => setShowVars((v) => !v)}>
            <SlidersHorizontal /> Variables
            <ChevronDown style={{ transform: showVars ? "rotate(180deg)" : "none", transition: "transform .25s" }} />
          </button>
          <span className={voiceConnected ? "ov-badge-live" : "ov-badge-warn"} style={{ marginLeft: "auto", alignSelf: "center" }} title={voiceError || undefined}>
            {voiceConnected ? <Wifi size={12} /> : <WifiOff size={12} />}
            {voiceConnected ? "Voice server connected" : "Connecting…"}
          </span>
        </div>
        {showVars && (
          <div className="grid grid-cols-2 md:grid-cols-3 gap-3 ov-animate-in" style={{ marginTop: 14 }}>
            {[
              ["first_name", "First name", "Jane"],
              ["agent_name", "Agent name", "Jenny"],
              ["company_name", "Company name", "OTO Dial"],
              ["company", "Company", "Acme Inc."],
              ["service_type", "Service type", "a quick intro call"],
              ["target_outcome", "Target outcome", "book a 15-minute appointment"],
              ["calendar_link_or_tool", "Calendar link or tool", "the calendar"],
              ["fallback_phone", "Fallback phone", "+15551234567"],
              ["date_time", "Date / time", "Tomorrow 3pm"],
            ].map(([key, label, ph]) => (
              <Field key={key} label={label}>
                <input className="ov-input" placeholder={ph} value={variables[key]} onChange={(e) => setVariables({ ...variables, [key]: e.target.value })} />
              </Field>
            ))}
            <Field label="Timezone">
              <select className="ov-select" value={variables.timezone} onChange={(e) => setVariables({ ...variables, timezone: e.target.value })}>
                {TIMEZONES.map((tz) => (
                  <option key={tz}>{tz}</option>
                ))}
              </select>
            </Field>
          </div>
        )}
      </div>

      <Tabs tabs={TABS} value={tab} onChange={setTab} />

      <div key={tab} className="ov-animate-in">
        {tab === "voice" && (
          <div className="grid grid-cols-1 xl:grid-cols-[1fr_340px] gap-6">
            <div className="flex flex-col gap-6 min-w-0">
              <div className="ov-card relative overflow-hidden" style={{ padding: 28 }}>
                <div style={{ position: "absolute", inset: 0, background: "radial-gradient(60% 80% at 50% 0%, var(--ov-aurora-1), transparent 70%)", pointerEvents: "none" }} />
                <div className="relative flex flex-col items-center text-center gap-5">
                  {ringing ? (
                    <>
                      <div className="flex items-center justify-center" style={{ width: 120, height: 120, borderRadius: "50%", background: "var(--ov-success-bg)", color: "var(--ov-success-text)", animation: "ov-float 1s ease-in-out infinite" }}>
                        <PhoneIncoming size={48} />
                      </div>
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 20 }}>Incoming test call</div>
                        <div className="ov-text-muted" style={{ fontSize: 13 }}>
                          {ringing.agentName || selectedAgent?.name} · {ringing.direction}
                        </div>
                      </div>
                      <div className="flex gap-3">
                        <button type="button" className="ov-btn-primary ov-btn-lg" style={{ background: "linear-gradient(135deg,#10b981,#059669)" }} onClick={acceptCall}>
                          <Phone /> Accept
                        </button>
                        <button type="button" className="ov-btn-danger ov-btn-lg" onClick={declineCall}>
                          <PhoneOff /> Decline
                        </button>
                      </div>
                    </>
                  ) : (
                    <>
                      <VoiceOrb active={sessionActive} listening={voiceRecording} speaking={speaking} />
                      <div>
                        <div style={{ fontWeight: 800, fontSize: 20, letterSpacing: "-0.02em" }}>
                          {sessionActive ? stateLabel : starting ? "Connecting…" : `Call ${selectedAgent?.name || "your agent"}`}
                        </div>
                        {sessionActive && (
                          <div className="ov-text-muted" style={{ fontSize: 13, marginTop: 6 }}>
                            {heardText ? `Heard: “${heardText}”` : "Say something after the greeting, or hold to talk."}
                          </div>
                        )}
                        <div className="flex items-center justify-center gap-2 flex-wrap" style={{ marginTop: 8 }}>
                          {sessionActive ? (
                            <>
                              <span className="ov-badge-live">
                                <Radio size={12} /> Live · {direction}
                              </span>
                              <span className="ov-badge-neutral ov-mono">
                                <Timer size={12} /> {fmtClock(elapsed)}
                              </span>
                              {flowState && (
                                <span className="ov-badge-info">
                                  Step {flowState.stepIndex + 1}/{flowState.totalSteps}
                                  {flowState.stepName ? ` · ${flowState.stepName}` : ""}
                                </span>
                              )}
                              <span className="ov-badge-neutral">Free test</span>
                            </>
                          ) : (
                            <span className="ov-text-muted" style={{ fontSize: 13 }}>
                              Simulate an inbound or outbound call. Your browser mic is used for speech.
                            </span>
                          )}
                        </div>
                      </div>

                      {sessionActive ? (
                        <div className="flex flex-col items-center gap-4 w-full" style={{ maxWidth: 560 }}>
                          <div className="flex items-center gap-3 flex-wrap justify-center">
                            <button type="button" onClick={handleBargeIn} className="ov-icon-btn" style={{ width: 52, height: 52, borderRadius: 999 }} title="Interrupt (barge-in)" aria-label="Barge in">
                              <Hand />
                            </button>
                            <button
                              type="button"
                              onPointerDown={beginHold}
                              onPointerUp={endHold}
                              onPointerLeave={endHold}
                              aria-label="Hold to talk"
                              style={{
                                width: 72,
                                height: 72,
                                borderRadius: 999,
                                border: 0,
                                cursor: "pointer",
                                color: "#fff",
                                background: voiceRecording ? "linear-gradient(135deg,#ef4444,#dc2626)" : "var(--ov-brand-gradient)",
                                boxShadow: voiceRecording ? "0 10px 30px -8px #ef4444" : "0 10px 30px -8px #3b82f6",
                                transition: "all .25s",
                              }}
                              className="flex items-center justify-center"
                            >
                              {voiceRecording ? <MicOff size={28} /> : <Mic size={28} />}
                            </button>
                            <button type="button" onClick={handleEndCall} aria-label="Hang up" style={{ width: 52, height: 52, borderRadius: 999, border: 0, cursor: "pointer", color: "#fff", background: "#ef4444" }} className="flex items-center justify-center" title="Hang up">
                              <PhoneOff size={20} />
                            </button>
                          </div>
                          <div className="flex flex-wrap justify-center gap-2">
                            <button type="button" className={handsFree ? "ov-btn-primary ov-btn-sm" : "ov-btn-secondary ov-btn-sm"} onClick={() => setHandsFree(true)}>
                              Hands-free
                            </button>
                            <button type="button" className={!handsFree ? "ov-btn-primary ov-btn-sm" : "ov-btn-secondary ov-btn-sm"} onClick={() => { setHandsFree(false); captureRef.current?.disarm(); }}>
                              Hold to talk
                            </button>
                            <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={sendTurn}>
                              Send turn
                            </button>
                            <label className="ov-text-muted" style={{ fontSize: 12, display: "flex", alignItems: "center", gap: 6 }}>
                              Barge-in
                              <select className="ov-select" value={bargeLevel} onChange={(e) => setBargeLevel(e.target.value)} style={{ minWidth: 110, padding: "6px 8px" }}>
                                <option value="low">Low (phone)</option>
                                <option value="normal">Normal</option>
                                <option value="high">High</option>
                              </select>
                            </label>
                          </div>
                          <div className="ov-text-muted" style={{ fontSize: 12 }}>
                            {handsFree ? "Hands-free is on. The mic opens as soon as the agent finishes speaking." : "Hold the mic button while you speak, then release. Send turn also submits what was captured."}
                          </div>
                          <form onSubmit={handleSpokenText} className="flex gap-2 w-full">
                            <input className="ov-input" value={spokenText} onChange={(e) => setSpokenText(e.target.value)} placeholder="Or type what the caller says…" />
                            <button type="submit" className="ov-btn-secondary" disabled={!spokenText.trim()}>
                              <Send /> Send
                            </button>
                          </form>
                        </div>
                      ) : (
                        <div className="flex flex-wrap justify-center gap-3">
                          <button type="button" className="ov-btn-primary ov-btn-lg" disabled={!selectedAgent || !voiceConnected || starting} onClick={() => startSession("inbound")}>
                            {starting ? <Loader2 className="ov-spin" /> : <PhoneIncoming />} Simulate inbound
                          </button>
                          <button type="button" className="ov-btn-secondary ov-btn-lg" disabled={!selectedAgent || !voiceConnected || starting} onClick={() => startSession("outbound")}>
                            <PhoneOutgoing /> Simulate outbound
                          </button>
                        </div>
                      )}
                      {voiceError && <div className="ov-badge-danger">{voiceError}</div>}
                      {!sessionActive && callId && (
                        <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => navigate("/otovoice/calls")}>
                          View this call in Call Logs →
                        </button>
                      )}
                    </>
                  )}
                </div>
              </div>

              <Card title="Live transcript" subtitle={transcript.length ? `${transcript.length} turns` : "Conversation appears here in real time"} icon={MessageSquareText}>
                <div className="flex flex-col gap-3 ov-scroll" style={{ maxHeight: 420, minHeight: 160, overflowY: "auto", paddingRight: 4 }}>
                  {transcript.length === 0 ? (
                    <div className="ov-text-muted flex items-center justify-center" style={{ fontSize: 13, minHeight: 140 }}>
                      Start a call to see the transcript.
                    </div>
                  ) : (
                    transcript.map((t, i) => (
                      <div key={i} className={`flex flex-col ${t.role === "user" ? "items-end" : "items-start"}`}>
                        <span className="ov-text-muted" style={{ fontSize: 11, fontWeight: 600, margin: "0 6px 4px" }}>{t.role === "user" ? "Caller" : selectedAgent?.name || "Agent"}</span>
                        <div className={`ov-chat-bubble ${t.role === "user" ? "user" : "agent"}`}>{t.text}</div>
                        <TimingBar timing={t.timing || legacyTiming(t.latency)} />
                        {t.bargeIn && (
                          <span className="ov-text-muted ov-mono" style={{ fontSize: 10.5, margin: "3px 6px 0" }} title="Caller spoke over the agent: queued audio was dropped instantly">
                            [BargeIn] aborted=true flushedChunks={t.bargeIn.flushedChunks} · {t.bargeIn.flushedMs}ms cut{t.bargeIn.clientFlushedMs !== undefined ? ` · browser stopped ${t.bargeIn.stoppedSources || 0} queued clips (${t.bargeIn.clientFlushedMs}ms)` : ""}
                          </span>
                        )}
                        {t.latency && !t.timing && (
                          <span className="ov-text-muted ov-mono" style={{ fontSize: 11, margin: "4px 6px 0" }}>
                            sttMs {t.latency.sttMs} · llmMs {t.latency.llmMs} · ttsMs {t.latency.ttsMs} · ragOrToolMs {t.latency.ragOrToolMs ?? 0} · totalMs {t.latency.totalMs} · micStopToAudioStartMs {t.latency.micStopToAudioStartMs || telemetry.micStopToAudioStartMs || 0}
                          </span>
                        )}
                      </div>
                    ))
                  )}
                  <div ref={transcriptEndRef} />
                </div>
              </Card>
            </div>

            <div className="flex flex-col gap-6">
              <Card title="Latency" subtitle="Last turn" icon={Activity} actions={totalMs > 0 && <span className={totalMs < 900 ? "ov-badge-live" : totalMs < 1600 ? "ov-badge-info" : "ov-badge-warn"}>{totalMs} ms</span>}>
                <div className="grid grid-cols-2 gap-3">
                  <Meter label="STT" value={telemetry.sttMs} color="#38bdf8" max={800} />
                  <Meter label="LLM" value={telemetry.llmMs || telemetry.llmTtftMs} color="#a78bfa" max={1600} />
                  <Meter label="TTS" value={telemetry.ttsMs} color="#34d399" max={800} />
                  <Meter label="RAG / tools" value={telemetry.ragOrToolMs} color="#f59e0b" max={800} />
                  <Meter label="Total" value={totalMs} color="var(--ov-brand-gradient)" max={2500} />
                  <Meter label="Mic stop → audio" value={telemetry.micStopToAudioStartMs} color="#fb7185" max={4000} />
                </div>
              </Card>
              <Card title="Tool calls" subtitle={`${telemetry.toolEvents.length} this session`} icon={Wrench}>
                {telemetry.toolEvents.length === 0 ? (
                  <p className="ov-text-muted" style={{ fontSize: 13 }}>No tools called yet.</p>
                ) : (
                  <ul className="flex flex-col gap-2 ov-scroll" style={{ maxHeight: 220, overflowY: "auto" }}>
                    {telemetry.toolEvents.map((ev, i) => (
                      <li key={i} className="ov-card-alt ov-animate-in" style={{ padding: 10 }}>
                        <div className="ov-mono" style={{ fontWeight: 700, fontSize: 12.5 }}>{ev.name || "tool"}</div>
                        <div className="ov-mono ov-text-muted" style={{ fontSize: 11, wordBreak: "break-all", marginTop: 2 }}>{JSON.stringify(ev.args || {})}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
              <Card title="Knowledge hits" subtitle="Retrieved for the last turn" icon={BookOpen}>
                {kbHits.length === 0 ? (
                  <p className="ov-text-muted" style={{ fontSize: 13 }}>No knowledge retrieved yet.</p>
                ) : (
                  <ul className="flex flex-col gap-2">
                    {kbHits.slice(0, 4).map((h, i) => (
                      <li key={i} className="ov-card-alt" style={{ padding: 10, fontSize: 12.5 }}>
                        <div style={{ fontWeight: 600 }} className="truncate">{h.sourceTitle || h.title || "Source"}</div>
                        <div className="ov-text-muted" style={{ marginTop: 2, display: "-webkit-box", WebkitLineClamp: 2, WebkitBoxOrient: "vertical", overflow: "hidden" }}>{h.content || h.text}</div>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === "text" && (
          <div className="grid grid-cols-1 xl:grid-cols-[1fr_380px] gap-6">
            <div className="ov-card flex flex-col" style={{ minHeight: 520 }}>
              <div className="ov-card-head" style={{ paddingBottom: 14, borderBottom: "1px solid var(--ov-border)" }}>
                <div className="flex items-center gap-3">
                  <span className="ov-icon-tile">
                    <Bot />
                  </span>
                  <div>
                    <div className="ov-card-title">{selectedAgent?.name || "Agent"}</div>
                    <div className="ov-card-sub">Prompt-level chat · no audio</div>
                  </div>
                </div>
                {messages.length > 0 && (
                  <button
                    type="button"
                    className="ov-btn-ghost ov-btn-sm"
                    onClick={() => {
                      setMessages([]);
                      setCurrentTurn(null);
                    }}
                  >
                    Clear
                  </button>
                )}
              </div>
              <div className="flex-1 flex flex-col gap-3 ov-scroll" style={{ padding: 20, overflowY: "auto", maxHeight: 560 }}>
                {messages.length === 0 && (
                  <div className="ov-empty" style={{ flex: 1 }}>
                    <span className="ov-empty-icon">
                      <Sparkles />
                    </span>
                    <div className="ov-empty-title">Start the conversation</div>
                    <div className="ov-empty-text">Type as if you were the caller. The agent replies using its prompt, tools and knowledge.</div>
                  </div>
                )}
                {messages.map((m, i) => (
                  <div key={i} className={`flex ${m.role === "user" ? "justify-end" : "justify-start"}`}>
                    <div className={`ov-chat-bubble ${m.role === "user" ? "user" : "agent"}`} style={m.role === "error" ? { color: "var(--ov-danger-text)", borderColor: "var(--ov-danger-border)" } : undefined}>
                      {m.content}
                    </div>
                  </div>
                ))}
                {isSending && (
                  <div className="ov-chat-bubble agent" style={{ width: "fit-content" }}>
                    <span className="ov-wave" style={{ height: 14 }}>
                      {[0, 1, 2, 3, 4].map((i) => (
                        <span key={i} />
                      ))}
                    </span>
                  </div>
                )}
                <div ref={chatEndRef} />
              </div>
              <form onSubmit={handleTextSubmit} className="flex gap-2" style={{ padding: 16, borderTop: "1px solid var(--ov-border)" }}>
                <input className="ov-input" value={chatInput} onChange={(e) => setChatInput(e.target.value)} placeholder="Message as the caller…" disabled={isSending} autoFocus />
                <button type="submit" className="ov-btn-primary" disabled={isSending || !selectedAgent || !chatInput.trim()}>
                  {isSending ? <Loader2 className="ov-spin" /> : <Send />}
                </button>
              </form>
            </div>

            <div className="flex flex-col gap-6">
              <Card title="Turn inspector" subtitle="Details for the last reply" icon={Activity}>
                {!currentTurn ? (
                  <p className="ov-text-muted" style={{ fontSize: 13 }}>Send a message to inspect latency, tools and the rendered prompt.</p>
                ) : (
                  <div className="flex flex-col gap-4">
                    <div className="grid grid-cols-2 gap-3">
                      <Meter label="Round trip" value={currentTurn.latencyMs} color="var(--ov-brand-gradient)" max={3000} />
                      <Meter label="TTFT" value={currentTurn.ttftMs} color="#a78bfa" max={1200} />
                    </div>
                    <div>
                      <div className="ov-label">Tool calls</div>
                      {(currentTurn.toolCalls || []).length === 0 ? (
                        <p className="ov-text-muted" style={{ fontSize: 12.5 }}>None</p>
                      ) : (
                        <ul className="flex flex-col gap-2">
                          {currentTurn.toolCalls.map((tc, i) => (
                            <li key={i} className="ov-card-alt" style={{ padding: 10 }}>
                              <div className="ov-mono" style={{ fontWeight: 700, fontSize: 12.5 }}>{tc.name || tc.function?.name || "tool"}</div>
                              <div className="ov-mono ov-text-muted" style={{ fontSize: 11, wordBreak: "break-all" }}>{JSON.stringify(tc.arguments || tc.function?.arguments || {})}</div>
                            </li>
                          ))}
                        </ul>
                      )}
                    </div>
                    <details>
                      <summary className="ov-label" style={{ cursor: "pointer" }}>Rendered system prompt</summary>
                      <pre className="ov-mono ov-scroll" style={{ fontSize: 11.5, maxHeight: 260, overflow: "auto", padding: 12, borderRadius: 10, background: "var(--ov-surface-alt)", border: "1px solid var(--ov-border)", whiteSpace: "pre-wrap", marginTop: 8, color: "var(--ov-text-soft)" }}>{currentTurn.systemPrompt || "—"}</pre>
                    </details>
                  </div>
                )}
              </Card>
            </div>
          </div>
        )}

        {tab === "scenarios" && <ScenarioSuitePanel selectedAgent={selectedAgent} variables={variables} callerPhone={callerPhone.trim()} timezone={variables.timezone || ""} />}

        {tab === "phone" && (
          <div className="grid grid-cols-1 lg:grid-cols-[1fr_1fr] gap-6">
            <Card title="Call my phone" subtitle="Your agent places a real call to your number" icon={PhoneCall}>
              <div className="flex flex-col gap-4">
                <Field label="Your phone number">
                  <input type="tel" className="ov-input ov-mono" placeholder="+15551234567" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} style={{ fontSize: 16, padding: "12px 14px" }} />
                </Field>
                <Field label="Timezone">
                  <select className="ov-select" value={testTz} onChange={(e) => setTestTz(e.target.value)}>
                    {TIMEZONES.map((tz) => (
                      <option key={tz}>{tz}</option>
                    ))}
                  </select>
                </Field>
                <button type="button" className="ov-btn-primary ov-btn-lg" disabled={callingPhone || !selectedAgent || !testPhone.trim()} onClick={handleCallMyPhone}>
                  {callingPhone ? <Loader2 className="ov-spin" /> : <PhoneCall />} {callingPhone ? "Dialing…" : `Have ${selectedAgent?.name || "the agent"} call me`}
                </button>
                {phoneCallResult && (
                  <div className={phoneCallResult.ok ? "ov-badge-live" : "ov-badge-danger"} style={{ padding: "10px 12px", borderRadius: 10, fontSize: 13, whiteSpace: "normal" }}>
                    {phoneCallResult.msg}
                  </div>
                )}
              </div>
            </Card>
            <div className="ov-card flex flex-col justify-center gap-4" style={{ padding: 24 }}>
              <div className="flex items-center gap-3">
                <span className="ov-icon-tile lg" style={testMode ? { color: "var(--ov-warn-text)", background: "var(--ov-warn-bg)" } : { color: "var(--ov-success-text)", background: "var(--ov-success-bg)" }}>
                  {testMode ? <FlaskConical /> : <Radio />}
                </span>
                <div>
                  <div style={{ fontWeight: 700, fontSize: 15 }}>{testMode ? "Test mode: no wallet check" : "Live mode: billed per minute"}</div>
                  <div className="ov-text-muted" style={{ fontSize: 13 }}>{testMode ? "Phone test calls skip the AI wallet balance requirement." : "Requires at least $0.50 in your AI wallet. Use the switch in the header to change modes."}</div>
                </div>
              </div>
              <ul className="flex flex-col gap-2 ov-text-muted" style={{ fontSize: 13 }}>
                <li>• Uses real SIP and telephony, just like production calls.</li>
                <li>• Recorded, transcribed and analyzed in Call Logs.</li>
                <li>• Answer on your phone and talk naturally.</li>
              </ul>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

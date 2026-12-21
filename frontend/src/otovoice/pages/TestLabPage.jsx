import { useState, useEffect, useRef, useCallback } from "react";
import ScenarioSuitePanel from "../components/ScenarioSuitePanel";
import { io } from "socket.io-client";
import { useSearchParams, useNavigate } from "react-router-dom";
import {
  listAgents,
  runTextTest,
  callMyPhoneToTest,
  getProviderStatus,
} from "../api";
import {
  MessageCircle, Mic, MicOff, StopCircle, Phone, X, Loader2, Activity,
  Terminal, Bot, AlertTriangle, Clock, Send, Pause, Headphones, Link,
} from "lucide-react";

const SOCKET_URL = "/otovoice-voice";

const getAgentId = (a) => (a ? a._id || a.id : null);

const css = {
  root: { minHeight: "100vh", backgroundColor: "var(--ov-bg)", color: "var(--ov-text)" },
  banner: {
    backgroundColor: "var(--ov-info-bg)", color: "var(--ov-info-text)",
    border: "1px solid var(--ov-border)", padding: "10px 14px", borderRadius: "8px",
    margin: "12px 16px", fontSize: "13px", lineHeight: "1.5",
  },
  bar: { borderBottom: "1px solid var(--ov-border)", padding: "12px 16px", display: "flex", flexDirection: "column", gap: "12px" },
  barRow: { display: "flex", alignItems: "center", gap: "12px", flexWrap: "wrap" },
  tabs: { display: "flex", gap: "6px", border: "1px solid var(--ov-border)", borderRadius: "6px", overflow: "hidden" },
  tabBtn: (active) => ({
    padding: "6px 10px", fontSize: "12px", fontWeight: "600", cursor: "pointer",
    backgroundColor: active ? "var(--ov-accent-bg)" : "var(--ov-surface-alt)",
    color: active ? "var(--ov-accent)" : "var(--ov-text-soft)",
    border: "1px solid var(--ov-border)",
  }),
  input: {
    backgroundColor: "var(--ov-input-bg)", border: "1px solid var(--ov-input-border)",
    color: "var(--ov-text)", padding: "6px 10px", borderRadius: "6px", fontSize: "13px", outline: "none",
  },
  select: (w) => ({ ...css.input, minWidth: w || "140px" }),
  card: {
    backgroundColor: "var(--ov-surface)", border: "1px solid var(--ov-border)", borderRadius: "8px", padding: "12px",
  },
  cardAlt: {
    backgroundColor: "var(--ov-surface-alt)", border: "1px solid var(--ov-border)", borderRadius: "8px", padding: "12px",
  },
  btn: (bg, color, disabled) => ({
    padding: "8px 14px", borderRadius: "6px", border: "none", fontSize: "13px", fontWeight: "600", cursor: disabled ? "not-allowed" : "pointer",
    backgroundColor: bg, color: color, opacity: disabled ? 0.5 : 1,
  }),
  btnOutline: (color, disabled) => ({
    padding: "8px 14px", borderRadius: "6px", border: `1px solid ${color}`, fontSize: "13px", fontWeight: "600", cursor: disabled ? "not-allowed" : "pointer",
    backgroundColor: "transparent", color: color, opacity: disabled ? 0.5 : 1,
  }),
  muted: { color: "var(--ov-text-muted)", fontSize: "12px" },
  soft: { color: "var(--ov-text-soft)", fontSize: "12px" },
  transcriptItem: (role) => ({
    padding: "6px 10px", borderRadius: "6px", fontSize: "13px", maxWidth: "80%",
    alignSelf: role === "user" ? "flex-end" : "flex-start",
    backgroundColor: role === "user" ? "var(--ov-accent-bg)" : "var(--ov-surface-alt)",
    color: role === "user" ? "var(--ov-accent)" : "var(--ov-text)",
  }),
  meter: {
    backgroundColor: "var(--ov-surface-alt)", padding: "8px", borderRadius: "6px", border: "1px solid var(--ov-border)",
  },
};

export default function TestLabPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const [agents, setAgents] = useState([]);
  const [selectedAgent, setSelectedAgent] = useState(null);
  const [status, setStatus] = useState(null);
  const [tab, setTab] = useState("voice");
  const [variables, setVariables] = useState({ first_name: "", company: "", date_time: "", timezone: "America/New_York" });

  const [voiceConnected, setVoiceConnected] = useState(false);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const [sessionActive, setSessionActive] = useState(false);
  const [direction, setDirection] = useState(null);
  const [callId, setCallId] = useState(null);
  const [elapsed, setElapsed] = useState(0);
  const [ringing, setRinging] = useState(null);
  const [transcript, setTranscript] = useState([]);
  const [telemetry, setTelemetry] = useState({ sttMs: 0, llmTtftMs: 0, ttsMs: 0, toolEvents: [] });
  const [useBrowserSpeech, setUseBrowserSpeech] = useState(false);
  const [mimeType, setMimeType] = useState("audio/mp3");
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
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const audioElRef = useRef(null);
  const utteranceRef = useRef(null);
  const turnStartRef = useRef(null);
  const timerRef = useRef(null);

  useEffect(() => {
    listAgents().then((data) => {
      const list = Array.isArray(data) ? data : [];
      setAgents(list);
      const paramId = searchParams.get("agentId");
      const match = paramId ? list.find((a) => getAgentId(a) === paramId) : null;
      setSelectedAgent(match || list[0] || null);
    }).catch(() => setAgents([]));
  }, [searchParams]);

  useEffect(() => {
    getProviderStatus?.().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("token") || "";
    const socket = io(SOCKET_URL, { auth: { token }, transports: ["websocket", "polling"] });
    socketRef.current = socket;

    socket.on("connect", () => setVoiceConnected(true));
    socket.on("disconnect", () => setVoiceConnected(false));
    socket.on("connect_error", (err) => setVoiceError(err.message));

    socket.on("INCOMING_TEST_CALL", (data) => {
      setRinging(data);
      try {
        const ac = new (window.AudioContext || window.webkitAudioContext)();
        const osc = ac.createOscillator();
        const gain = ac.createGain();
        osc.connect(gain); gain.connect(ac.destination);
        osc.frequency.setValueAtTime(880, ac.currentTime);
        gain.gain.setValueAtTime(0.1, ac.currentTime);
        osc.start(); osc.stop(ac.currentTime + 0.6);
      } catch (e) {}
    });

    socket.on("SESSION_READY", (data) => {
      setRinging(null);
      setSessionActive(true);
      setCallId(data.sessionId);
      setDirection(data.direction);
      setFlowState(data.totalSteps ? { stepIndex: data.currentStepIndex || 0, totalSteps: data.totalSteps, stepName: "" } : null);
      setKbHits([]);
      setTranscript(data.firstMessage ? [{ role: "agent", text: data.firstMessage }] : []);
      setTelemetry({ sttMs: 0, llmTtftMs: 0, ttsMs: 0, toolEvents: [] });
      turnStartRef.current = performance.now();
      timerRef.current = setInterval(() => setElapsed((e) => e + 1), 1000);
      const tts = data.tts || {};
      if (tts.useBrowserSpeech && window.speechSynthesis && data.firstMessage) {
        stopAudio();
        const utt = new window.SpeechSynthesisUtterance(data.firstMessage);
        window.speechSynthesis.speak(utt);
        utteranceRef.current = utt;
      } else if (tts.audioBase64) {
        playAudioBase64(tts.audioBase64, tts.mimeType || "audio/mp3");
      }
    });

    socket.on("TRANSCRIPT", (data) => {
      const text = data.text || "";
      if (!text) return;
      setTranscript((prev) => {
        if (data.role === "user" && prev.length > 0) {
          const last = prev[prev.length - 1];
          if (last.role === "user" && last.text === text) return prev;
        }
        return [...prev, { role: data.role || "agent", text }];
      });
    });
    socket.on("TOOL_CALL", (d) => setTelemetry((t) => ({ ...t, toolEvents: [...t.toolEvents, d] })));
    socket.on("LLM_REPLY", (data) => {
      const text = data.text || "";
      if (text) {
        setTranscript((prev) => [...prev, { role: "agent", text }]);
      }
      setTelemetry((t) => ({ ...t, llmTtftMs: data.ttftMs ?? t.llmTtftMs }));
    });
    socket.on("TTS_AUDIO", (d) => {
      if (d.useBrowserSpeech && window.speechSynthesis && d.text) {
        stopAudio();
        const utt = new window.SpeechSynthesisUtterance(d.text);
        window.speechSynthesis.speak(utt);
        utteranceRef.current = utt;
      } else if (d.audioBase64) {
        playAudioBase64(d.audioBase64, d.mimeType || "audio/mp3");
      }
      setTelemetry((t) => ({ ...t, ttsMs: d.ttsMs ?? t.ttsMs }));
    });
    socket.on("LATENCY", (d) => {
      setTelemetry((t) => ({
        ...t,
        sttMs: d.sttMs ?? t.sttMs,
        llmTtftMs: d.llmTtftMs ?? t.llmTtftMs,
        ttsMs: d.ttsMs ?? t.ttsMs,
      }));
    });
    socket.on("FLOW_STEP", (d) => setFlowState({ stepIndex: d.stepIndex, totalSteps: d.totalSteps, stepName: d.stepName || "" }));
    socket.on("KB_HITS", (d) => setKbHits(Array.isArray(d.hits) ? d.hits : []));
    socket.on("SILENCE_REPROMPT", (d) => {
      if (d?.text) setTranscript((prev) => [...prev, { role: "agent", text: d.text }]);
    });
    socket.on("CLEAR_AUDIO", stopAudio);
    socket.on("SESSION_ENDED", (data) => {
      setSessionActive(false);
      setVoiceRecording(false);
      if (timerRef.current) clearInterval(timerRef.current);
      if (data?.callId) setCallId(data.callId);
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      stopAudio();
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [useBrowserSpeech]);

  const playAudioBase64 = useCallback((base64, mt) => {
    stopAudio();
    const audio = new Audio(`data:${mt};base64,${base64}`);
    audioElRef.current = audio;
    audio.play().catch(() => {});
  }, []);

  const stopAudio = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = "";
      audioElRef.current = null;
    }
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  }, []);

  const blobToBase64 = (blob) => new Promise((resolve) => {
    const r = new FileReader();
    r.onloadend = () => resolve(r.result.split(",")[1]);
    r.readAsDataURL(blob);
  });

  const startSession = (dir) => {
    if (!selectedAgent) return;
    socketRef.current?.emit("START_SESSION", { agentId: getAgentId(selectedAgent), direction: dir, variables, callerPhone: callerPhone.trim(), timezone: variables.timezone || "" });
    setTranscript([]);
    setTelemetry({ sttMs: 0, llmTtftMs: 0, ttsMs: 0, toolEvents: [] });
    turnStartRef.current = performance.now();
  };

  const acceptCall = () => { socketRef.current?.emit("ACCEPT_CALL"); setRinging(null); };
  const declineCall = () => { socketRef.current?.emit("DECLINE_CALL"); setRinging(null); };

  const toggleMic = async () => {
    if (voiceRecording) { mediaRecorderRef.current?.stop(); setVoiceRecording(false); return; }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      mediaRecorderRef.current = rec;
      audioChunksRef.current = [];
      rec.ondataavailable = (e) => { if (e.data.size) audioChunksRef.current.push(e.data); };
      rec.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        const base64 = await blobToBase64(blob);
        socketRef.current?.emit("AUDIO_IN", { audioBase64: base64 });
        stream.getTracks().forEach((t) => t.stop());
      };
      rec.start();
      setVoiceRecording(true);
    } catch (err) { setVoiceError("Microphone unavailable: " + err.message); }
  };

  const handleBargeIn = () => { socketRef.current?.emit("BARGE_IN"); stopAudio(); };
  const handleEndCall = () => {
    socketRef.current?.emit("STOP_SESSION");
    setVoiceRecording(false);
    setSessionActive(false);
    stopAudio();
    if (timerRef.current) clearInterval(timerRef.current);
  };

  const handleSpokenText = () => {
    if (!spokenText.trim()) return;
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
    const start = performance.now();
    try {
      const res = await runTextTest({ agentId: getAgentId(selectedAgent), messages: [...messages, userMsg], variables, callerPhone: callerPhone.trim(), timezone: variables.timezone || "" });
      const latency = Math.round(performance.now() - start);
      setCurrentTurn({ reply: res.reply || "", latencyMs: latency, ttftMs: res.ttftMs || 0, toolCalls: res.toolCalls || [], systemPrompt: res.renderedSystemPrompt ?? res.systemPrompt ?? "" });
      setMessages((prev) => [...prev, { role: "assistant", content: res.reply || "" }]);
    } catch (err) {
      setCurrentTurn({ reply: "Error: " + err.message, latencyMs: 0, ttftMs: 0, toolCalls: [], systemPrompt: "" });
    } finally { setIsSending(false); setChatInput(""); }
  };

  const handleCallMyPhone = async () => {
    if (!selectedAgent || !testPhone.trim()) return;
    setCallingPhone(true);
    setPhoneCallResult(null);
    try {
      const res = await callMyPhoneToTest({ agentId: getAgentId(selectedAgent), toNumber: testPhone.trim(), timezone: testTz });
      setPhoneCallResult({ ok: true, msg: `Test call queued (Call ID: ${res.callId || "created"})` });
    } catch (err) {
      const d = err?.response?.data;
      setPhoneCallResult({ ok: false, msg: d?.error || err?.message || "Failed to place test call" });
    } finally { setCallingPhone(false); }
  };

  const tabBtn = (label, value) => (
    <button
      onClick={() => setTab(value)}
      style={css.tabBtn(tab === value)}
    >
      {label}
    </button>
  );

  return (
    <div className="otovoice-root" style={css.root}>
      {status?.testMode && (
        <div style={css.banner}>
          <strong>Test Mode Active —</strong> No subscription or wallet balance required. WebRTC test calls run the real STT → LLM → TTS pipeline, log as WebRTC Test in Call Logs, and are never billed.
        </div>
      )}
      <div style={css.bar}>
        <div style={css.barRow}>
          <select
            value={selectedAgent ? getAgentId(selectedAgent) : ""}
            onChange={(e) => setSelectedAgent(agents.find((a) => getAgentId(a) === e.target.value) || null)}
            style={css.select("160px")}
          >
            <option value="">Select Agent</option>
            {agents.map((a) => (
              <option key={getAgentId(a)} value={getAgentId(a)}>{a.name}</option>
            ))}
          </select>
          {agents.length === 0 && (
            <a
              href="#"
              onClick={(e) => { e.preventDefault(); navigate("/otovoice/agents/create"); }}
              style={{ ...css.soft, color: "var(--ov-accent)", textDecoration: "underline", fontSize: "12px" }}
            >
              Create Agent
            </a>
          )}
          <input
            placeholder="caller_phone (memory/tz)"
            value={callerPhone}
            onChange={(e) => setCallerPhone(e.target.value)}
            style={css.input}
          />
          {["first_name", "company", "date_time", "timezone"].map((key) => (
            <input
              key={key}
              placeholder={key}
              value={variables[key]}
              onChange={(e) => setVariables({ ...variables, [key]: e.target.value })}
              style={css.input}
            />
          ))}
        </div>
        <div style={css.tabs}>
          {tabBtn("Browser Voice Test (WebRTC/WS)", "voice")}
          {tabBtn("Prompt Text Chat", "text")}
          {tabBtn("Scenario Suite", "scenarios")}
          {tabBtn("Call My Phone (SIP)", "phone")}
        </div>
      </div>

      <div style={{ padding: "16px" }}>
        {tab === "voice" && (
          <div style={{ display: "flex", flexDirection: "column", gap: "16px" }}>
            {ringing && (
              <div style={{
                ...css.cardAlt,
                backgroundColor: "var(--ov-warn-bg)",
                color: "var(--ov-warn-text)",
                display: "flex",
                flexDirection: "column",
                alignItems: "center",
                gap: "12px",
              }}>
                <Phone size={48} style={{ color: "var(--ov-warn-text)" }} />
                <div style={{ fontWeight: "600" }}>Incoming Test Call</div>
                <div>{ringing.agentName || "Agent"} · {ringing.direction}</div>
                <div style={{ display: "flex", gap: "8px" }}>
                  <button onClick={acceptCall} style={css.btn("var(--ov-accent)", "var(--ov-text)")}>Accept Call</button>
                  <button onClick={declineCall} style={css.btnOutline("var(--ov-border)", "var(--ov-text)")}>Decline</button>
                </div>
              </div>
            )}
            <div style={{ display: "flex", gap: "12px", alignItems: "flex-start" }}>
              <div style={{ flex: 1, display: "flex", flexDirection: "column", gap: "12px" }}>
                {!sessionActive && !ringing && (
                  <div style={{ display: "flex", gap: "8px" }}>
                    <button onClick={() => startSession("inbound")} style={css.btn("var(--ov-accent-bg)", "var(--ov-accent)")}>Simulate Inbound Call</button>
                    <button onClick={() => startSession("outbound")} style={css.btn("var(--ov-surface-alt)", "var(--ov-text)")}>Simulate Outbound Call</button>
                  </div>
                )}
                {sessionActive && (
                  <div style={{ display: "flex", flexDirection: "column", gap: "10px" }}>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", flexWrap: "wrap" }}>
                      <span style={{ fontSize: "11px", fontWeight: "600", textTransform: "uppercase", letterSpacing: "0.05em", color: "var(--ov-text-soft)" }}>Live Session</span>
                      <span style={{
                        backgroundColor: "var(--ov-accent-soft)", color: "var(--ov-accent)",
                        border: "1px solid var(--ov-accent)", padding: "2px 8px", borderRadius: "12px", fontSize: "11px", fontWeight: "600",
                      }}>{direction}</span>
                      <span style={css.muted}>Elapsed: {elapsed}s</span>
                      <span style={{
                        backgroundColor: "var(--ov-accent-bg)", color: "var(--ov-accent)",
                        border: "1px solid var(--ov-accent)", padding: "2px 8px", borderRadius: "12px", fontSize: "11px", fontWeight: "600",
                      }}>WebRTC Test · $0.00{flowState ? ` · Step ${flowState.stepIndex + 1}/${flowState.totalSteps}${flowState.stepName ? " (" + flowState.stepName + ")" : ""}` : ""}{kbHits.length > 0 ? ` · KB: ${kbHits.length} hit(s)` : ""}</span>
                    </div>
                    <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                      <button
                        onClick={toggleMic}
                        style={css.btn(voiceRecording ? "var(--ov-danger-bg)" : "var(--ov-accent-bg)", voiceRecording ? "var(--ov-danger-text)" : "var(--ov-accent)")}
                      >
                        {voiceRecording ? <MicOff size={18} /> : <Mic size={18} />} {voiceRecording ? "Stop Mic" : "Record Mic"}
                      </button>
                      <input
                        value={spokenText}
                        onChange={(e) => setSpokenText(e.target.value)}
                        placeholder="Scripted text..."
                        style={css.input}
                      />
                      <button onClick={handleSpokenText} disabled={!spokenText.trim()} style={css.btn("var(--ov-surface-alt)", "var(--ov-text)", !spokenText.trim())}>Send over WS</button>
                      <button onClick={handleBargeIn} style={css.btn("var(--ov-warn-bg)", "var(--ov-warn-text)")}>Barge-In</button>
                      <button onClick={handleEndCall} style={css.btn("var(--ov-danger-bg)", "var(--ov-danger-text)")}>Hang Up</button>
                    </div>
                  </div>
                )}
                <div style={{ ...css.card, minHeight: "200px", overflowY: "auto", display: "flex", flexDirection: "column", gap: "8px" }}>
                  {transcript.map((t, i) => (
                    <div key={i} style={css.transcriptItem(t.role)}>
                      <strong style={{ fontSize: "10px", textTransform: "uppercase", opacity: 0.7, display: "block", marginBottom: "2px" }}>{t.role}</strong>
                      {t.text}
                    </div>
                  ))}
                  {transcript.length === 0 && <span style={css.muted}>No transcript yet</span>}
                </div>
              </div>
              <div style={{ width: "340px", display: "flex", flexDirection: "column", gap: "12px" }}>
                <div style={css.card}>
                  <div style={{ fontSize: "11px", fontWeight: "600", textTransform: "uppercase", marginBottom: "10px", color: "var(--ov-text-soft)" }}>Latency</div>
                  <div style={{ display: "grid", gridTemplateColumns: "1fr 1fr", gap: "8px" }}>
                    <div style={css.meter}>
                      <div style={css.muted}>STT ms</div>
                      <div style={{ fontFamily: "monospace", fontWeight: "bold" }}>{telemetry.sttMs}</div>
                    </div>
                    <div style={css.meter}>
                      <div style={css.muted}>LLM TTFT ms</div>
                      <div style={{ fontFamily: "monospace", fontWeight: "bold" }}>{telemetry.llmTtftMs}</div>
                    </div>
                    <div style={css.meter}>
                      <div style={css.muted}>TTS ms</div>
                      <div style={{ fontFamily: "monospace", fontWeight: "bold" }}>{telemetry.ttsMs}</div>
                    </div>
                    <div style={css.meter}>
                      <div style={css.muted}>Total ms</div>
                      <div style={{ fontFamily: "monospace", fontWeight: "bold" }}>{turnStartRef.current ? Math.round(performance.now() - turnStartRef.current) : 0}</div>
                    </div>
                  </div>
                </div>
                <div style={css.card}>
                  <div style={{ fontSize: "11px", fontWeight: "600", textTransform: "uppercase", marginBottom: "8px", color: "var(--ov-text-soft)" }}>Tool Call Events</div>
                  <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "6px", maxHeight: "160px", overflowY: "auto" }}>
                    {telemetry.toolEvents.map((ev, i) => (
                      <li key={i} style={{
                        padding: "6px 8px", backgroundColor: "var(--ov-accent-bg)", color: "var(--ov-accent)",
                        borderRadius: "6px", border: "1px solid var(--ov-accent)", fontSize: "12px",
                      }}>
                        {ev.name || "tool"}: {JSON.stringify(ev.args || {})}
                      </li>
                    ))}
                    {telemetry.toolEvents.length === 0 && <span style={css.muted}>None</span>}
                  </ul>
                </div>
              </div>
            </div>
          </div>
        )}

        {tab === "text" && (
          <div style={{ display: "flex", gap: "16px" }}>
            <div style={{ flex: 1, minHeight: "400px", display: "flex", flexDirection: "column", gap: "10px" }}>
              <div style={{ flex: 1, overflowY: "auto", ...css.card, display: "flex", flexDirection: "column", gap: "10px" }}>
                {messages.map((m, i) => (
                  <div key={i} style={css.transcriptItem(m.role)}>{m.content}</div>
                ))}
                {isSending && <div style={{ alignSelf: "flex-start", ...css.muted, fontStyle: "italic" }}>Assistant typing...</div>}
              </div>
              <form onSubmit={handleTextSubmit} style={{ display: "flex", gap: "8px", borderTop: "1px solid var(--ov-border)", paddingTop: "10px" }}>
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Type a message..."
                  style={{ ...css.input, flex: 1 }}
                  disabled={isSending}
                />
                <button
                  type="submit"
                  disabled={isSending || !selectedAgent}
                  style={css.btn("var(--ov-accent-bg)", "var(--ov-accent)", isSending || !selectedAgent)}
                >
                  <Send size={18} /> Send
                </button>
              </form>
              {currentTurn && (
                <div style={css.cardAlt} style={{ marginTop: "10px" }}>
                  <div style={{ display: "flex", alignItems: "center", gap: "8px", ...css.muted, marginBottom: "8px" }}>
                    <Clock size={14} /> Latency: {currentTurn.latencyMs} ms &nbsp;·&nbsp; TTFT: {currentTurn.ttftMs} ms
                  </div>
                  <div style={{ fontSize: "11px", fontWeight: "600", textTransform: "uppercase", marginBottom: "6px", color: "var(--ov-text-soft)" }}>Rendered System Prompt</div>
                  <pre style={{
                    fontSize: "12px", overflow: "auto", maxHeight: "160px",
                    backgroundColor: "var(--ov-input-bg)", border: "1px solid var(--ov-input-border)",
                    borderRadius: "6px", padding: "8px", color: "var(--ov-text-soft)", margin: 0,
                  }}>{currentTurn.systemPrompt || "—"}</pre>
                  <div style={{ fontSize: "11px", fontWeight: "600", textTransform: "uppercase", marginTop: "10px", marginBottom: "6px", color: "var(--ov-text-soft)" }}>Tool Calls</div>
                  <ul style={{ margin: 0, padding: 0, listStyle: "none", display: "flex", flexDirection: "column", gap: "6px" }}>
                    {(currentTurn.toolCalls || []).map((tc, i) => (
                      <li key={i} style={{
                        padding: "6px 8px", backgroundColor: "var(--ov-accent-bg)", color: "var(--ov-accent)",
                        borderRadius: "6px", border: "1px solid var(--ov-accent)", fontSize: "12px",
                      }}>
                        <div style={{ fontWeight: "600" }}>{tc.name || "tool"}</div>
                        <div style={{ fontSize: "11px", opacity: 0.9 }}>{JSON.stringify(tc.arguments || {})}</div>
                      </li>
                    ))}
                    {(currentTurn.toolCalls || []).length === 0 && <span style={css.muted}>No tool calls</span>}
                  </ul>
                </div>
              )}
            </div>
          </div>
        )}

        {tab === "scenarios" && (
          <ScenarioSuitePanel
            selectedAgent={selectedAgent}
            variables={variables}
            callerPhone={callerPhone.trim()}
            timezone={variables.timezone || ""}
          />
        )}

        {tab === "phone" && (
          <div style={{
            ...css.cardAlt,
            backgroundColor: "var(--ov-surface-alt)",
            display: "flex", flexDirection: "column", gap: "12px", padding: "18px",
          }}>
            <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
              <Phone size={20} style={{ color: "var(--ov-accent)" }} />
              <span style={{ fontWeight: "600" }}>Call My Phone (SIP)</span>
            </div>
            <p style={{ margin: 0, fontSize: "13px", color: "var(--ov-text-soft)" }}>
              Places a real SIP test call. {status?.testMode ? "Test Mode is active: wallet gate is bypassed." : "Requires AI wallet balance >= $0.50."}
            </p>
            <div style={{ display: "flex", gap: "10px", alignItems: "center", flexWrap: "wrap" }}>
              <input type="tel" placeholder="+15551234567" value={testPhone} onChange={(e) => setTestPhone(e.target.value)} style={{ ...css.input, width: "200px" }} />
              <select value={testTz} onChange={(e) => setTestTz(e.target.value)} style={css.select("150px")}>
                <option value="America/New_York">America/New_York</option>
                <option value="America/Chicago">America/Chicago</option>
                <option value="America/Los_Angeles">America/Los_Angeles</option>
                <option value="Asia/Karachi">Asia/Karachi</option>
                <option value="UTC">UTC</option>
              </select>
              <button
                disabled={callingPhone || !selectedAgent || !testPhone.trim()}
                onClick={handleCallMyPhone}
                style={css.btn("var(--ov-accent-bg)", "var(--ov-accent)", callingPhone || !selectedAgent || !testPhone.trim())}
              >
                {callingPhone ? <Loader2 size={18} style={{ animation: "spin 1s linear infinite" }} /> : <Phone size={18} />} Call My Phone
              </button>
            </div>
            {phoneCallResult && (
              <div style={{
                padding: "8px 12px", borderRadius: "6px", fontSize: "12px",
                backgroundColor: phoneCallResult.ok ? "var(--ov-success-bg)" : "var(--ov-danger-bg)",
                color: phoneCallResult.ok ? "var(--ov-success-text)" : "var(--ov-danger-text)",
                border: "1px solid var(--ov-border)",
              }}>
                {phoneCallResult.msg}
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}

import { useState, useEffect, useRef, useCallback } from "react";
import { io } from "socket.io-client";
import { listAgents, runTextTest, callMyPhoneToTest } from "../api";
import {
  MessageCircle,
  Mic,
  MicOff,
  StopCircle,
  Phone,
  X,
  Loader2,
  Activity,
  Terminal,
  Bot,
  AlertTriangle,
  Clock,
  Send,
  Pause,
} from "lucide-react";

const SOCKET_URL = "/otovoice-voice";

export default function TestLabPage() {
  const [agents, setAgents] = useState([]);
  const [selectedAgent, setSelectedAgent] = useState(null);
  const [tab, setTab] = useState("text");
  const [variables, setVariables] = useState({
    first_name: "",
    company: "",
    date_time: "",
    timezone: "",
  });
  const [messages, setMessages] = useState([]);
  const [chatInput, setChatInput] = useState("");
  const [spokenText, setSpokenText] = useState("");
  const [isSending, setIsSending] = useState(false);
  const [currentTurn, setCurrentTurn] = useState(null);

  const [voiceConnected, setVoiceConnected] = useState(false);
  const [voiceRecording, setVoiceRecording] = useState(false);
  const [voiceError, setVoiceError] = useState(null);
  const [testPhone, setTestPhone] = useState("");
  const [testTz, setTestTz] = useState("America/New_York");
  const [adminDemoSkip, setAdminDemoSkip] = useState(false);
  const [callingPhone, setCallingPhone] = useState(false);
  const [phoneCallResult, setPhoneCallResult] = useState(null);

  const handleCallMyPhone = async () => {
    if (!selectedAgent?._id || !testPhone.trim()) return;
    setCallingPhone(true);
    setPhoneCallResult(null);
    try {
      const res = await callMyPhoneToTest({
        agentId: selectedAgent._id,
        toNumber: testPhone.trim(),
        timezone: testTz,
        adminDemoSkip,
      });
      setPhoneCallResult({ ok: true, msg: `Live test call queued (Call ID: ${res.callId || "created"})` });
    } catch (err) {
      const d = err?.response?.data;
      setPhoneCallResult({ ok: false, msg: d?.reason === "insufficient_balance" ? `Wallet balance (${Number(d.balanceUsd || 0).toFixed(2)}) is below the $0.50 minimum for real SIP calls.` : (d?.error || err?.message || "Failed to place test call") });
    } finally {
      setCallingPhone(false);
    }
  };
  const [transcript, setTranscript] = useState("");
  const [telemetry, setTelemetry] = useState({
    sttMs: 0,
    llmTtftMs: 0,
    ttsMs: 0,
    toolEvents: [],
  });
  const [useBrowserSpeech, setUseBrowserSpeech] = useState(false);

  const socketRef = useRef(null);
  const mediaRecorderRef = useRef(null);
  const audioChunksRef = useRef([]);
  const audioElRef = useRef(null);
  const utteranceRef = useRef(null);
  const turnStartRef = useRef(null);

  useEffect(() => {
    listAgents()
      .then((data) => setAgents(Array.isArray(data) ? data : []))
      .catch(() => setAgents([]));
  }, []);

  useEffect(() => {
    const token = localStorage.getItem("token") || "";
    const socket = io(SOCKET_URL, {
      auth: { token },
      transports: ["websocket", "polling"],
    });
    socketRef.current = socket;

    socket.on("connect", () => setVoiceConnected(true));
    socket.on("disconnect", () => setVoiceConnected(false));
    socket.on("connect_error", (err) => setVoiceError(err.message));

    socket.on("TRANSCRIPT", (data) =>
      setTranscript((prev) => (prev ? prev + " " : "") + (data.text || ""))
    );
    socket.on("STT_RESULT", (data) =>
      setTelemetry((t) => ({ ...t, sttMs: data.ms }))
    );
    socket.on("LLM_TTFT", (data) =>
      setTelemetry((t) => ({ ...t, llmTtftMs: data.ms }))
    );
    socket.on("TTS_START", () =>
      setTelemetry((t) => ({ ...t, ttsMs: 0 }))
    );
    socket.on("TTS_END", (data) =>
      setTelemetry((t) => ({ ...t, ttsMs: data.ms }))
    );
    socket.on("TOOL_CALL", (data) =>
      setTelemetry((t) => ({ ...t, toolEvents: [...t.toolEvents, data] }))
    );
    socket.on("TTS_TEXT", (data) => {
      if (useBrowserSpeech && window.speechSynthesis && data.text) {
        stopAudio();
        const utt = new window.SpeechSynthesisUtterance(data.text);
        window.speechSynthesis.speak(utt);
        utteranceRef.current = utt;
      }
    });
    socket.on("AUDIO_OUT", (data) => {
      if (data.audioBase64 && !useBrowserSpeech) playAudioBase64(data.audioBase64);
    });
    socket.on("CLEAR_AUDIO", stopAudio);
    socket.on("SESSION_ENDED", () => {
      setVoiceRecording(false);
      setTranscript("");
    });

    return () => {
      socket.disconnect();
      socketRef.current = null;
      stopAudio();
    };
  }, [useBrowserSpeech]);

  const playAudioBase64 = useCallback((base64) => {
    const audio = new Audio(`data:audio/mp3;base64,${base64}`);
    audioElRef.current = audio;
    audio.play().catch(() => {});
  }, []);

  const stopAudio = useCallback(() => {
    if (audioElRef.current) {
      audioElRef.current.pause();
      audioElRef.current.src = "";
      audioElRef.current = null;
    }
    if (typeof window !== "undefined" && window.speechSynthesis) {
      window.speechSynthesis.cancel();
    }
  }, []);

  const blobToBase64 = (blob) =>
    new Promise((resolve) => {
      const reader = new FileReader();
      reader.onloadend = () => resolve(reader.result.split(",")[1]);
      reader.readAsDataURL(blob);
    });

  const handleTextSubmit = async (e) => {
    e.preventDefault();
    if (!selectedAgent || !chatInput.trim()) return;
    setIsSending(true);
    const userMsg = { role: "user", content: chatInput, time: Date.now() };
    setMessages((prev) => [...prev, userMsg]);
    const start = performance.now();
    try {
      const res = await runTextTest({
        agentId: selectedAgent.id,
        messages: [...messages, userMsg],
        variables,
      });
      const latency = Math.round(performance.now() - start);
      setCurrentTurn({
        reply: res.reply || "",
        latencyMs: latency,
        ttftMs: res.ttftMs || 0,
        toolCalls: res.toolCalls || [],
        systemPrompt: res.systemPrompt || "",
        isMock: res.isMock || false,
      });
      setMessages((prev) => [
        ...prev,
        { role: "assistant", content: res.reply || "", time: Date.now() },
      ]);
    } catch (err) {
      setCurrentTurn({
        reply: "Error: " + err.message,
        latencyMs: 0,
        ttftMs: 0,
        toolCalls: [],
        systemPrompt: "",
        isMock: false,
      });
    } finally {
      setIsSending(false);
      setChatInput("");
    }
  };

  const handleStartVoice = () => {
    socketRef.current?.emit("START_SESSION", {
      agentId: selectedAgent?.id,
      variables,
    });
    setTranscript("");
    setTelemetry({ sttMs: 0, llmTtftMs: 0, ttsMs: 0, toolEvents: [] });
    turnStartRef.current = performance.now();
  };

  const toggleMic = async () => {
    if (voiceRecording) {
      mediaRecorderRef.current?.stop();
      setVoiceRecording(false);
      return;
    }
    try {
      const stream = await navigator.mediaDevices.getUserMedia({ audio: true });
      const rec = new MediaRecorder(stream);
      mediaRecorderRef.current = rec;
      audioChunksRef.current = [];
      rec.ondataavailable = (e) => {
        if (e.data.size) audioChunksRef.current.push(e.data);
      };
      rec.onstop = async () => {
        const blob = new Blob(audioChunksRef.current, { type: "audio/webm" });
        const base64 = await blobToBase64(blob);
        socketRef.current?.emit("AUDIO_IN", { audioBase64: base64 });
        stream.getTracks().forEach((t) => t.stop());
      };
      rec.start();
      setVoiceRecording(true);
    } catch (err) {
      setVoiceError("Microphone unavailable: " + err.message);
    }
  };

  const handleBargeIn = () => {
    socketRef.current?.emit("BARGE_IN");
    stopAudio();
  };

  const handleEndCall = () => {
    socketRef.current?.emit("STOP_SESSION");
    setVoiceRecording(false);
    stopAudio();
  };

  const handleSpokenText = () => {
    if (!spokenText.trim()) return;
    socketRef.current?.emit("AUDIO_IN", { textOverride: spokenText });
    setTranscript((prev) => (prev ? prev + " " : "") + spokenText);
    setSpokenText("");
  };

  const tabBtn = (label, value) => (
    <button
      onClick={() => setTab(value)}
      className={`px-4 py-2 text-xs font-medium rounded-none ${
        tab === value
          ? "bg-blue-600 text-white"
          : "bg-gray-100 text-gray-600 hover:bg-gray-200"
      }`}
    >
      {label}
    </button>
  );

  return (
    <div className="min-h-screen bg-gray-50 border border-gray-200">
      <div className="border-b border-gray-200 bg-white p-4 flex flex-col sm:flex-row gap-4 items-start sm:items-center justify-between">
        <div className="flex flex-col sm:flex-row gap-3 items-start sm:items-center">
          <select
            className="border border-gray-300 rounded px-3 py-2 text-sm bg-white focus:ring-2 focus:ring-blue-500 outline-none"
            value={selectedAgent?.id || ""}
            onChange={(e) =>
              setSelectedAgent(agents.find((a) => a.id === e.target.value) || null)
            }
          >
            <option value="">Select Agent</option>
            {(Array.isArray(agents) ? agents : []).map((a) => (
              <option key={a.id} value={a.id}>
                {a.name}
              </option>
            ))}
          </select>
          <div className="flex gap-2">
            {["first_name", "company", "date_time", "timezone"].map((key) => (
              <input
                key={key}
                placeholder={key}
                value={variables[key]}
                onChange={(e) =>
                  setVariables({ ...variables, [key]: e.target.value })
                }
                className="border border-gray-300 rounded px-2 py-2 text-sm focus:ring-2 focus:ring-blue-500 outline-none w-32"
              />
            ))}
          </div>
        </div>
        <div className="flex gap-2 text-xs font-medium border border-gray-200 rounded-md overflow-hidden">
          {tabBtn("Prompt Text Chat Tester", "text")}
          {tabBtn("Browser Voice Test (WebRTC/WS)", "voice")}
        </div>
      </div>

      <div className="p-4">
        {tab === "text" ? (
          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
            <div className="lg:col-span-8 flex flex-col gap-4">
              <div className="flex-1 min-h-[400px] border border-gray-200 rounded-lg bg-white p-4 overflow-y-auto flex flex-col gap-3">
                {(Array.isArray(messages) ? messages : []).map((m, i) => (
                  <div
                    key={i}
                    className={`p-3 rounded-lg max-w-[80%] ${
                      m.role === "user"
                        ? "bg-blue-100 text-blue-900 ml-auto"
                        : "bg-gray-100 text-gray-900"
                    }`}
                  >
                    {m.content}
                  </div>
                ))}
                {isSending && (
                  <div className="text-gray-500 text-sm italic">
                    Assistant typing...
                  </div>
                )}
              </div>
              <form onSubmit={handleTextSubmit} className="flex gap-2 border-t border-gray-200 pt-3">
                <input
                  value={chatInput}
                  onChange={(e) => setChatInput(e.target.value)}
                  placeholder="Type a message..."
                  className="flex-1 border border-gray-300 rounded-lg px-4 py-2 focus:ring-2 focus:ring-blue-500 outline-none disabled:opacity-50"
                  disabled={isSending}
                />
                <button
                  type="submit"
                  disabled={isSending || !selectedAgent}
                  className="bg-blue-600 text-white px-4 py-2 rounded-lg disabled:opacity-50 flex items-center gap-2"
                >
                  <Send size={18} /> Send
                </button>
              </form>
              {currentTurn && (
                <div className="mt-3 p-3 rounded-lg border bg-gray-50 text-xs text-gray-600 space-y-1">
                  <div className="flex items-center gap-2">
                    {currentTurn.isMock && (
                      <span className="flex items-center gap-1">
                        <AlertTriangle size={14} className="text-orange-500" />
                        <span className="font-bold text-orange-700">
                          MOCK / SANDBOX
                        </span>
                      </span>
                    )}
                    <span>
                      <Clock size={14} /> Latency: {currentTurn.latencyMs} ms
                    </span>
                    <span>
                      <Clock size={14} className="text-gray-400" /> TTFT:{nbsp}
                      {currentTurn.ttftMs} ms
                    </span>
                  </div>
                </div>
              )}
            </div>
            <div className="lg:col-span-4 flex flex-col gap-4">
              <div className="border border-gray-200 rounded-lg bg-white p-4">
                <h3 className="font-semibold mb-2 flex items-center gap-2">
                  <Bot size={18} /> Rendered System Prompt
                </h3>
                <pre className="text-xs overflow-auto max-h-64 bg-gray-100 p-2 rounded border border-gray-200">
                  {currentTurn?.systemPrompt || "—"}
                </pre>
              </div>
              <div className="border border-gray-200 rounded-lg bg-white p-4 flex-1">
                <h3 className="font-semibold mb-2 flex items-center gap-2">
                  <Activity size={18} /> Tool Call Log
                </h3>
                <ul className="space-y-2 text-xs">
                  {(Array.isArray(currentTurn?.toolCalls) ? currentTurn.toolCalls : []).map((tc, i) => (
                    <li key={i} className="p-2 rounded bg-blue-50 border border-blue-100">
                      <div className="font-bold text-blue-800">
                        {tc.name || "tool"}
                      </div>
                      <div className="text-gray-600 break-all">
                        {JSON.stringify(tc.arguments || {})}
                      </div>
                    </li>
                  ))}
                  {currentTurn?.toolCalls?.length === 0 && (
                    <p className="text-gray-400">No tool calls</p>
                  )}
                </ul>
              </div>
            </div>
          </div>
        ) : (
          <div className="flex flex-col lg:flex-row gap-6">
            <div className="lg:w-1/2 flex flex-col gap-4">
              <div className="p-4 rounded-lg border bg-white flex flex-col items-center justify-center min-h-[300px]">
                {voiceConnected ? (
                  <div className="flex flex-col items-center gap-3">
                    <span className="flex items-center gap-1 text-green-600 font-medium">
                      <span className="w-2 h-2 bg-green-500 rounded-full animate-pulse" />
                      Connected
                    </span>
                    <div className="flex gap-2">
                      <button
                        onClick={handleStartVoice}
                        disabled={!voiceConnected}
                        className="bg-green-600 text-white px-4 py-2 rounded-lg disabled:opacity-50 flex items-center gap-2"
                      >
                        <Phone size={18} /> Start Voice Test
                      </button>
                      <button
                        onClick={toggleMic}
                        className={`${voiceRecording ? "bg-red-600" : "bg-blue-600"} text-white px-4 py-2 rounded-lg flex items-center gap-2`}
                      >
                        {voiceRecording ? <MicOff size={18} /> : <Mic size={18} />}
                        {voiceRecording ? "Hold Mic (Stop)" : "Hold Mic (Record)"}
                      </button>
                      <button
                        onClick={handleBargeIn}
                        className="bg-orange-600 text-white px-4 py-2 rounded-lg flex items-center gap-2"
                      >
                        <Pause size={18} /> Barge-In
                      </button>
                      <button
                        onClick={handleEndCall}
                        className="bg-gray-700 text-white px-4 py-2 rounded-lg flex items-center gap-2"
                      >
                        <StopCircle size={18} /> End Call
                      </button>
                    </div>
                    {voiceError && <p className="text-red-600 text-xs">{voiceError}</p>}
                    <label className="flex items-center gap-2 text-sm cursor-pointer">
                      <input
                        type="checkbox"
                        checked={useBrowserSpeech}
                        onChange={(e) => setUseBrowserSpeech(e.target.checked)}
                        className="accent-blue-600"
                      />
                      Use browser speechSynthesis fallback
                    </label>
                  </div>
                ) : (
                  <div className="text-gray-500">Socket not connected</div>
                )}
              </div>
              <div className="border border-gray-200 rounded-lg bg-white p-4">
                <h3 className="font-semibold mb-2">Quick Spoken Text (Fallback)</h3>
                <div className="flex gap-2">
                  <input
                    value={spokenText}
                    onChange={(e) => setSpokenText(e.target.value)}
                    placeholder="Type text to speak..."
                    className="flex-1 border border-gray-300 rounded px-3 py-2 focus:ring-2 focus:ring-blue-500 outline-none"
                  />
                  <button
                    onClick={handleSpokenText}
                    className="bg-blue-600 text-white px-3 py-2 rounded-lg"
                  >
                    Send
                  </button>
                </div>
              </div>
            </div>
            <div className="lg:w-1/2 border border-gray-200 rounded-lg bg-white p-4">
              <h3 className="font-semibold mb-3 flex items-center gap-2">
                <Terminal size={18} /> Live Telemetry
              </h3>
              <div className="grid grid-cols-2 gap-4 text-xs mb-4">
                <div className="p-2 rounded bg-gray-50 border border-gray-100">
                  <div className="text-gray-500">STT ms</div>
                  <div className="font-mono font-bold">{telemetry.sttMs}</div>
                </div>
                <div className="p-2 rounded bg-gray-50 border border-gray-100">
                  <div className="text-gray-500">LLM TTFT ms</div>
                  <div className="font-mono font-bold">{telemetry.llmTtftMs}</div>
                </div>
                <div className="p-2 rounded bg-gray-50 border border-gray-100">
                  <div className="text-gray-500">TTS ms</div>
                  <div className="font-mono font-bold">{telemetry.ttsMs}</div>
                </div>
                <div className="p-2 rounded bg-gray-50 border border-gray-100">
                  <div className="text-gray-500">Total ms</div>
                  <div className="font-mono font-bold">
                    {turnStartRef.current
                      ? Math.round(performance.now() - turnStartRef.current)
                      : 0}
                  </div>
                </div>
              </div>
              <div className="mb-3">
                <div className="text-xs font-medium mb-1">Live Transcript</div>
                <div className="p-3 rounded border border-gray-200 bg-gray-50 h-32 overflow-y-auto text-sm">
                  {transcript || "—"}
                </div>
              </div>
              <div>
                <div className="text-xs font-medium mb-1">Tool Call Events</div>
                <ul className="space-y-1 text-xs max-h-40 overflow-y-auto">
                  {(Array.isArray(telemetry?.toolEvents) ? telemetry.toolEvents : []).map((ev, i) => (
                    <li key={i} className="p-1 rounded bg-blue-50 border border-blue-100">
                      {ev.name || "tool"}: {JSON.stringify(ev.args || {})}
                    </li>
                  ))}
                  {telemetry.toolEvents.length === 0 && (
                    <p className="text-gray-400 p-1">None</p>
                  )}
                </ul>
              </div>
            </div>
          </div>
        )}
      </div>
    
      {/* Phase 2: Call My Phone to Test (Real FreeSWITCH SIP Bridge) */}
      <div className="mt-6 rounded-xl border border-indigo-500/30 bg-slate-900 p-4 text-slate-200">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <div className="flex items-center gap-2 font-semibold text-white text-sm">
              <Phone className="w-4 h-4 text-indigo-400" />
              Call My Phone to Test (Live FreeSWITCH Bridge)
            </div>
            <p className="text-xs text-slate-400 mt-0.5">
              Places a real SIP test call via isolated context <code className="text-indigo-300">otovoice_ai_call</code>. Requires AI wallet balance &gt;= $0.50 (or admin/demo flag).
            </p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <input
              type="tel"
              placeholder="+15551234567"
              value={testPhone}
              onChange={(e) => setTestPhone(e.target.value)}
              className="px-3 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white w-40"
            />
            <select
              value={testTz}
              onChange={(e) => setTestTz(e.target.value)}
              className="px-2.5 py-1.5 rounded-lg bg-slate-800 border border-slate-700 text-xs text-white"
            >
              <option value="America/New_York">America/New_York</option>
              <option value="America/Chicago">America/Chicago</option>
              <option value="America/Los_Angeles">America/Los_Angeles</option>
              <option value="Asia/Karachi">Asia/Karachi</option>
              <option value="UTC">UTC</option>
            </select>
            <label className="inline-flex items-center gap-1.5 text-[11px] text-slate-400 cursor-pointer">
              <input type="checkbox" checked={adminDemoSkip} onChange={(e) => setAdminDemoSkip(e.target.checked)} />
              Admin/Demo skip gate
            </label>
            <button
              type="button"
              disabled={callingPhone || !selectedAgent || !testPhone.trim()}
              onClick={handleCallMyPhone}
              className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg bg-indigo-600 hover:bg-indigo-500 disabled:opacity-50 text-white text-xs font-medium"
            >
              {callingPhone ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Phone className="w-3.5 h-3.5" />}
              Call My Phone to Test
            </button>
          </div>
        </div>
        {phoneCallResult && (
          <div className={`mt-3 text-xs px-3 py-2 rounded-lg ${phoneCallResult.ok ? "bg-emerald-500/15 text-emerald-300 border border-emerald-500/30" : "bg-amber-500/15 text-amber-300 border border-amber-500/30"}`}>
            {phoneCallResult.msg}
          </div>
        )}
      </div>
</div>
  );
}

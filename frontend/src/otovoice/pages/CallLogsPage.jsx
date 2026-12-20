import { useState, useEffect } from 'react';
import {
  Table,
  FileText,
  Play,
  Mic,
  Phone,
  Clock,
  CheckCircle,
  XCircle,
  AlertTriangle,
  AudioLines as Audio,
  Bot,
  Mail,
  Code,
  X,
  ChevronRight,
  Loader2,
} from 'lucide-react';
import { listCalls, analyzeCall } from '../api';

const MODE_LABELS = {
  webrtc_test: 'WebRTC Test',
  phone_outbound: 'Phone Outbound',
  phone_inbound: 'Phone Inbound',
};

const MODE_COLORS = {
  webrtc_test: 'bg-blue-100 text-blue-800 border-blue-200',
  phone_outbound: 'bg-green-100 text-green-800 border-green-200',
  phone_inbound: 'bg-purple-100 text-purple-800 border-purple-200',
};

const OUTCOME_COLORS = {
  completed: 'bg-green-100 text-green-800',
  failed: 'bg-red-100 text-red-800',
  transferred: 'bg-yellow-100 text-yellow-800',
  abandoned: 'bg-gray-100 text-gray-800',
};

const billedMinutes = (sec) => Math.ceil((sec || 0) / 60);

export default function CallLogsPage() {
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCall, setSelectedCall] = useState(null);
  const [analyzingId, setAnalyzingId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    listCalls()
      .then((data) => { if (!cancelled) setCalls(Array.isArray(data) ? data : []); })
      .catch((err) => { if (!cancelled) setError(err.message || 'Failed to load calls'); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, []);

  const handleAnalyze = async (id) => {
    setAnalyzingId(id);
    try {
      const res = await analyzeCall(id);
      setSelectedCall((prev) =>
        prev && prev._id === id ? { ...prev, ...res, analyzed: true } : prev
      );
      const updated = await listCalls();
      setCalls(Array.isArray(updated) ? updated : []);
    } catch (err) {
      alert(err.message || 'Analysis failed');
    } finally {
      setAnalyzingId(null);
    }
  };

  if (loading) {
    return (
      <div className="min-h-screen bg-gray-50 p-6">
        <div className="flex items-center gap-2 text-gray-500">
          <Loader2 className="w-5 h-5 animate-spin" /> Loading call logs...
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-gray-50 p-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-6">
        <div>
          <h1 className="text-2xl font-bold text-gray-900">Call Logs</h1>
          <p className="text-gray-600">OT0 Voice call history and post-call analysis</p>
        </div>
        {error && (
          <div className="bg-red-50 border border-red-200 text-red-800 px-4 py-3 rounded flex items-center gap-2">
            <AlertTriangle className="w-4 h-4" /> {error}
          </div>
        )}
      </div>

      <div className="bg-white rounded-xl shadow border border-gray-200 overflow-hidden">
        <table className="w-full text-left border-collapse">
          <thead>
            <tr className="bg-gray-50 border-b border-gray-200">
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Call ID</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Agent</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Mode</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Duration</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Latency (STT/TTFT/TTS)</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Outcome</th>
              <th className="px-6 py-3 text-xs font-semibold text-gray-500 uppercase">Actions</th>
            </tr>
          </thead>
          <tbody className="divide-y divide-gray-100">
            {(Array.isArray(calls) ? calls : []).map((call) => (
              <tr
                key={call._id}
                className="hover:bg-gray-50 cursor-pointer transition-colors"
                onClick={() => setSelectedCall(call)}
              >
                <td className="px-6 py-4 font-mono text-sm text-gray-900">{call._id}</td>
                <td className="px-6 py-4 text-sm text-gray-700">{call.agentName || 'Unknown Agent'}</td>
                <td className="px-6 py-4">
                  <span className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border ${MODE_COLORS[call.mode] || 'bg-gray-100 text-gray-800 border-gray-200'}`}>
                    {call.mode === 'phone_outbound' ? (
                      <Phone className="w-3 h-3" />
                    ) : call.mode === 'phone_inbound' ? (
                      <Mic className="w-3 h-3" />
                    ) : (
                      <Play className="w-3 h-3" />
                    )}
                    {MODE_LABELS[call.mode] || call.mode}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm text-gray-700">
                  <div className="font-mono">{call.durationSeconds}s</div>
                  <div className="text-xs text-gray-500">Billed: {billedMinutes(call.durationSeconds)} min</div>
                </td>
                <td className="px-6 py-4 text-sm text-gray-700 font-mono">
                  STT {call.latency?.sttMs ?? '-'}ms / TTFT {call.latency?.ttftMs ?? '-'}ms / TTS {call.latency?.ttsMs ?? '-'}ms
                </td>
                <td className="px-6 py-4">
                  <span className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${OUTCOME_COLORS[call.outcome] || 'bg-gray-100 text-gray-800'}`}>
                    {call.outcome === 'completed' ? (
                      <CheckCircle className="w-3 h-3" />
                    ) : call.outcome === 'failed' ? (
                      <XCircle className="w-3 h-3" />
                    ) : (
                      <ChevronRight className="w-3 h-3" />
                    )}
                    {call.outcome || '—'}
                  </span>
                </td>
                <td className="px-6 py-4 text-right">
                  <button
                    onClick={(e) => { e.stopPropagation(); setSelectedCall(call); }}
                    className="text-xs text-blue-600 hover:underline"
                  >
                    View
                  </button>
                </td>
              </tr>
            ))}
            {calls.length === 0 && (
              <tr>
                <td colSpan={7} className="px-6 py-8 text-center text-gray-500">
                  No call logs found.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {selectedCall && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8">
          <div className="absolute inset-0 bg-black/40 backdrop-blur-sm" onClick={() => setSelectedCall(null)} />
          <div className="relative w-full max-w-4xl max-h-[90vh] bg-white rounded-xl shadow-2xl border border-gray-200 flex flex-col overflow-hidden">
            <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100 bg-gray-50">
              <div className="flex items-center gap-3">
                <div className="w-10 h-10 rounded-lg bg-blue-100 text-blue-700 flex items-center justify-center">
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold text-gray-900">Call Detail: {selectedCall._id}</h2>
                  <p className="text-sm text-gray-500">
                    {selectedCall.agentName || 'Unknown Agent'} • {MODE_LABELS[selectedCall.mode] || selectedCall.mode}
                  </p>
                </div>
              </div>
              <button onClick={() => setSelectedCall(null)} className="p-2 hover:bg-gray-200 rounded-lg text-gray-600">
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto">
              {/* Opus Audio */}
              <div className="mb-6 p-4 rounded-lg border border-gray-200 bg-gray-50">
                <div className="flex items-center gap-3 mb-3">
                  <Audio className="w-5 h-5 text-gray-600" />
                  <span className="font-semibold text-gray-900">Opus Audio Playback</span>
                </div>
                {selectedCall.audioUrl ? (
                  <audio controls className="w-full" src={selectedCall.audioUrl} />
                ) : (
                  <div className="flex items-center justify-center h-24 rounded border-2 border-dashed border-gray-300 bg-white text-gray-400 text-sm">
                    No Opus audio available for this call
                  </div>
                )}
              </div>

              {/* Transcript */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <FileText className="w-4 h-4 text-gray-500" />
                  <h3 className="font-semibold text-gray-900">Transcript</h3>
                </div>
                <div className="rounded-lg border border-gray-200 bg-white max-h-64 overflow-y-auto p-3 text-sm text-gray-700 space-y-2">
                  {(() => {
                    const items = Array.isArray(selectedCall.transcript)
                      ? selectedCall.transcript
                      : selectedCall.transcript
                        ? [{ speaker: 'System', text: String(selectedCall.transcript) }]
                        : [];
                    return items.length > 0 ? (
                      items.map((t, i) => (
                        <div key={i} className="flex gap-2">
                          <span className="w-16 text-xs font-mono text-gray-500">{t.speaker || 'Agent'}:</span>
                          <p>{t.text}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-gray-400 text-xs italic">No transcript available.</p>
                    );
                  })()}
                </div>
              </div>

              {/* Tool Calls */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Code className="w-4 h-4 text-gray-500" />
                  <h3 className="font-semibold text-gray-900">Tool Calls</h3>
                </div>
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs font-mono text-gray-600 overflow-auto max-h-48">
                  {(() => {
                    const tc = Array.isArray(selectedCall.toolCalls) ? selectedCall.toolCalls : [];
                    return tc.length > 0 ? (
                      tc.map((call, i) => (
                        <div key={i} className="mb-2">
                          <div className="text-gray-900 mb-1">{call.name || 'tool'}</div>
                          <div>{JSON.stringify(call.arguments ?? {}, null, 2)}</div>
                        </div>
                      ))
                    ) : (
                      <p className="text-gray-400 italic">No tool calls recorded.</p>
                    );
                  })()}
                </div>
              </div>

              {/* Nemotron Summary */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Bot className="w-4 h-4 text-gray-500" />
                  <h3 className="font-semibold text-gray-900">Nemotron Post-Call Summary</h3>
                </div>
                <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
                  {selectedCall.summary ? (
                    <p>{selectedCall.summary}</p>
                  ) : (
                    <p className="text-gray-400 italic">No summary available. Run analysis below.</p>
                  )}
                </div>
              </div>

              {/* Outcome JSON */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Code className="w-4 h-4 text-gray-500" />
                  <h3 className="font-semibold text-gray-900">Outcome JSON</h3>
                </div>
                <div className="rounded-lg border border-gray-200 bg-gray-50 p-3 text-xs font-mono text-gray-600 overflow-auto max-h-48">
                  {selectedCall.outcomeJson !== undefined && selectedCall.outcomeJson !== null ? (
                    <pre>
                      {typeof selectedCall.outcomeJson === 'string'
                        ? selectedCall.outcomeJson
                        : JSON.stringify(selectedCall.outcomeJson, null, 2)}
                    </pre>
                  ) : (
                    <p className="text-gray-400 italic">No outcome JSON available.</p>
                  )}
                </div>
              </div>

              {/* Action Items */}
              {Array.isArray(selectedCall.actionItems) && selectedCall.actionItems.length > 0 && (
                <div className="mb-6">
                  <h3 className="font-semibold text-gray-900 mb-2">Action Items</h3>
                  <ul className="list-disc pl-5 space-y-1 text-sm text-gray-700 bg-gray-50 border border-gray-200 rounded-lg p-3">
                    {selectedCall.actionItems.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Email Draft */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Mail className="w-4 h-4 text-gray-500" />
                  <h3 className="font-semibold text-gray-900">Email Draft</h3>
                </div>
                <div className="rounded-lg border border-gray-200 bg-white p-4 text-sm text-gray-700">
                  {selectedCall.emailDraft ? (
                    typeof selectedCall.emailDraft === 'string' ? (
                      <p>{selectedCall.emailDraft}</p>
                    ) : (
                      <pre>{JSON.stringify(selectedCall.emailDraft, null, 2)}</pre>
                    )
                  ) : (
                    <p className="text-gray-400 italic">No email draft available.</p>
                  )}
                </div>
              </div>

              {/* Run Analysis */}
              <div className="pt-4 flex items-center gap-3">
                <button
                  onClick={() => handleAnalyze(selectedCall._id)}
                  disabled={analyzingId === selectedCall._id}
                  className="flex items-center gap-2 px-4 py-2 bg-blue-600 hover:bg-blue-700 disabled:opacity-60 disabled:cursor-not-allowed text-white text-sm font-medium rounded-lg transition-colors"
                >
                  {analyzingId === selectedCall._id ? (
                    <>
                      <Loader2 className="w-4 h-4 animate-spin" /> Analyzing...
                    </>
                  ) : (
                    <>
                      <Bot className="w-4 h-4" /> Run Nemotron Analysis
                    </>
                  )}
                </button>
                <p className="text-xs text-gray-500 ml-auto">Re-runs post-call analysis for this record.</p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

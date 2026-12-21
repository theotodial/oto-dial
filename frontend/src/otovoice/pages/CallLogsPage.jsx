import { useState, useEffect } from 'react';
import {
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
import CallQaRubricCard from '../components/CallQaRubricCard';
import CallLatencyBreakdownCard from '../components/CallLatencyBreakdownCard';

const MODE_LABELS = {
  webrtc_test: 'WebRTC Test',
  phone_outbound: 'Phone Outbound',
  phone_inbound: 'Phone Inbound',
};

const billedMinutes = (sec) => Math.ceil((sec || 0) / 60);

const costText = (call) => {
  if (call.mode === 'webrtc_test' || call.costUsd === 0) {
    return '$0.00 (Free Test)';
  }
  return `$${(call.costUsd ?? 0).toFixed(2)}`;
};

const modeBadgeClass = (mode) => (mode === 'webrtc_test' ? 'ov-badge-info' : 'ov-badge-neutral');

const outcomeBadgeClass = (outcome) => {
  switch (outcome) {
    case 'completed':
      return 'ov-badge-neutral';
    case 'failed':
      return 'ov-badge-danger';
    case 'transferred':
      return 'ov-badge-warn';
    default:
      return 'ov-badge-neutral';
  }
};

export default function CallLogsPage() {
  const [calls, setCalls] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCall, setSelectedCall] = useState(null);
  const [analyzingId, setAnalyzingId] = useState(null);

  useEffect(() => {
    let cancelled = false;
    listCalls()
      .then((data) => {
        if (!cancelled) setCalls(Array.isArray(data) ? data : []);
      })
      .catch((err) => {
        if (!cancelled) setError(err.message || 'Failed to load calls');
      })
      .finally(() => {
        if (!cancelled) setLoading(false);
      });
    return () => {
      cancelled = true;
    };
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

  const pageStyle = {
    backgroundColor: 'var(--ov-bg)',
    color: 'var(--ov-text)',
    minHeight: '100vh',
    padding: '1.5rem',
  };

  const mutedStyle = { color: 'var(--ov-text-muted)' };
  const softStyle = { color: 'var(--ov-text-soft)' };
  const borderStyle = { borderColor: 'var(--ov-border)' };
  const surfaceStyle = { backgroundColor: 'var(--ov-surface)' };
  const surfaceAltStyle = { backgroundColor: 'var(--ov-surface-alt)' };
  const surfaceHoverStyle = { backgroundColor: 'var(--ov-surface-hover)' };

  if (loading) {
    return (
      <div style={pageStyle} className="flex flex-col items-center justify-center gap-2">
        <Loader2 className="w-5 h-5 animate-spin" style={mutedStyle} />
        <p style={softStyle}>Loading call logs...</p>
      </div>
    );
  }

  return (
    <div style={pageStyle} className="flex flex-col gap-6">
      <div className="flex flex-col md:flex-row md:items-center justify-between gap-4">
        <div>
          <h1 className="text-2xl font-bold" style={{ color: 'var(--ov-text)' }}>
            Call Logs
          </h1>
          <p className="text-sm" style={softStyle}>
            OT0 Voice call history and post-call analysis
          </p>
        </div>
        {error && (
          <div
            className="flex items-center gap-2 px-4 py-3 rounded"
            style={{
              backgroundColor: 'var(--ov-danger-bg)',
              border: '1px solid var(--ov-border)',
              color: 'var(--ov-danger-text)',
            }}
          >
            <AlertTriangle className="w-4 h-4" style={mutedStyle} />
            {error}
          </div>
        )}
      </div>

      <div className="ov-card w-full overflow-hidden" style={{ border: '1px solid var(--ov-border)' }}>
        <table className="ov-table w-full text-left border-collapse">
          <thead>
            <tr className="border-b" style={{ borderColor: 'var(--ov-border)', backgroundColor: 'var(--ov-surface-alt)' }}>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Call ID
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Agent
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Mode
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Duration
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Cost
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Latency (STT/TTFT/TTS)
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase" style={mutedStyle}>
                Outcome
              </th>
              <th className="px-6 py-3 text-xs font-semibold uppercase text-right" style={mutedStyle}>
                Actions
              </th>
            </tr>
          </thead>
          <tbody className="divide-y" style={{ borderColor: 'var(--ov-border)' }}>
            {(Array.isArray(calls) ? calls : []).map((call) => (
              <tr
                key={call._id}
                className="cursor-pointer transition-colors"
                style={surfaceHoverStyle}
                onClick={() => setSelectedCall(call)}
              >
                <td className="px-6 py-4 font-mono text-sm" style={{ color: 'var(--ov-text)' }}>
                  {call._id}
                </td>
                <td className="px-6 py-4 text-sm" style={{ color: 'var(--ov-text)' }}>
                  {call.agentName || 'Unknown Agent'}
                </td>
                <td className="px-6 py-4">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium border ${modeBadgeClass(call.mode)}`}
                    style={borderStyle}
                  >
                    {call.mode === 'phone_outbound' ? (
                      <Phone className="w-3 h-3" style={mutedStyle} />
                    ) : call.mode === 'phone_inbound' ? (
                      <Mic className="w-3 h-3" style={mutedStyle} />
                    ) : (
                      <Play className="w-3 h-3" style={mutedStyle} />
                    )}
                    {MODE_LABELS[call.mode] || call.mode}
                  </span>
                </td>
                <td className="px-6 py-4 text-sm font-mono" style={{ color: 'var(--ov-text)' }}>
                  <div>{call.durationSeconds}s</div>
                  <div className="text-xs" style={mutedStyle}>
                    Billed: {billedMinutes(call.durationSeconds)} min
                  </div>
                </td>
                <td className="px-6 py-4 text-sm font-mono" style={{ color: 'var(--ov-text)' }}>
                  {costText(call)}
                </td>
                <td className="px-6 py-4 text-sm font-mono" style={{ color: 'var(--ov-text)' }}>
                  STT {call.latency?.sttMs ?? '-'}ms / TTFT {call.latency?.ttftMs ?? '-'}ms / TTS{' '}
                  {call.latency?.ttsMs ?? '-'}ms
                </td>
                <td className="px-6 py-4">
                  <span
                    className={`inline-flex items-center gap-1 px-2 py-1 rounded text-xs font-medium ${outcomeBadgeClass(call.outcome)}`}
                  >
                    {call.outcome === 'completed' ? (
                      <CheckCircle className="w-3 h-3" style={mutedStyle} />
                    ) : call.outcome === 'failed' ? (
                      <XCircle className="w-3 h-3" style={mutedStyle} />
                    ) : (
                      <ChevronRight className="w-3 h-3" style={mutedStyle} />
                    )}
                    {call.outcome || '—'}
                  </span>
                </td>
                <td className="px-6 py-4 text-right">
                  <button
                    onClick={(e) => {
                      e.stopPropagation();
                      setSelectedCall(call);
                    }}
                    className="ov-btn-ghost text-xs"
                    style={{ color: 'var(--ov-accent)' }}
                  >
                    View
                  </button>
                </td>
              </tr>
            ))}
            {calls.length === 0 && (
              <tr>
                <td colSpan={8} className="px-6 py-12 text-center" style={softStyle}>
                  No AI calls yet. Run a WebRTC or text test in Test Lab to see call logs here.
                </td>
              </tr>
            )}
          </tbody>
        </table>
      </div>

      {selectedCall && (
        <div className="fixed inset-0 z-50 flex items-center justify-center p-4 md:p-8">
          <div
            className="absolute inset-0"
            onClick={() => setSelectedCall(null)}
            style={{
              backgroundColor: 'rgba(0, 0, 0, 0.45)',
              backdropFilter: 'blur(6px)',
            }}
          />
          <div
            className="relative w-full max-w-4xl max-h-[90vh] ov-card flex flex-col overflow-hidden"
            style={{
              border: '1px solid var(--ov-border)',
              backgroundColor: 'var(--ov-surface)',
              color: 'var(--ov-text)',
            }}
          >
            <div
              className="flex items-center justify-between px-6 py-4 border-b"
              style={{
                borderColor: 'var(--ov-border)',
                backgroundColor: 'var(--ov-surface-alt)',
              }}
            >
              <div className="flex items-center gap-3">
                <div
                  className="w-10 h-10 rounded-lg flex items-center justify-center"
                  style={{
                    backgroundColor: 'var(--ov-accent-bg)',
                    color: 'var(--ov-accent)',
                  }}
                >
                  <FileText className="w-5 h-5" />
                </div>
                <div>
                  <h2 className="text-lg font-bold" style={{ color: 'var(--ov-text)' }}>
                    Call Detail: {selectedCall._id}
                  </h2>
                  <p className="text-sm" style={softStyle}>
                    {selectedCall.agentName || 'Unknown Agent'} •{' '}
                    {MODE_LABELS[selectedCall.mode] || selectedCall.mode} •{' '}
                    {costText(selectedCall)}
                  </p>
                </div>
              </div>
              <button
                onClick={() => setSelectedCall(null)}
                className="ov-btn-ghost p-2"
                style={{ color: 'var(--ov-text-muted)' }}
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="p-6 overflow-y-auto">
              {/* Opus Audio */}
              <div className="mb-6 p-4 rounded-lg border" style={{ borderColor: 'var(--ov-border)', backgroundColor: 'var(--ov-surface-alt)' }}>
                <div className="flex items-center gap-3 mb-3">
                  <Audio className="w-5 h-5" style={mutedStyle} />
                  <span className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Opus Audio Playback
                  </span>
                </div>
                {selectedCall.audioUrl ? (
                  <audio controls className="w-full" src={selectedCall.audioUrl} />
                ) : (
                  <div
                    className="flex items-center justify-center h-24 rounded border-2 border-dashed text-sm"
                    style={{
                      borderColor: 'var(--ov-border)',
                      backgroundColor: 'var(--ov-surface)',
                      color: 'var(--ov-text-muted)',
                    }}
                  >
                    No Opus audio available for this call
                  </div>
                )}
              </div>

              {/* Per-Turn Latency Breakdown */}
              <div className="mb-6">
                <CallLatencyBreakdownCard latency={selectedCall.latency} turnLatencies={selectedCall.turnLatencies} />
              </div>

              {/* AI QA Rubric */}
              <div className="mb-6">
                <CallQaRubricCard qaResult={selectedCall.qaResult} />
              </div>

              {/* Transcript */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <FileText className="w-4 h-4" style={mutedStyle} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Transcript
                  </h3>
                </div>
                <div
                  className="rounded-lg border p-3 text-sm max-h-64 overflow-y-auto space-y-2"
                  style={{
                    borderColor: 'var(--ov-border)',
                    backgroundColor: 'var(--ov-surface)',
                    color: 'var(--ov-text)',
                  }}
                >
                  {(() => {
                    const items = Array.isArray(selectedCall.transcript)
                      ? selectedCall.transcript
                      : selectedCall.transcript
                        ? [{ speaker: 'System', text: String(selectedCall.transcript) }]
                        : [];
                    return items.length > 0 ? (
                      items.map((t, i) => (
                        <div key={i} className="flex gap-2">
                          <span className="w-16 text-xs font-mono" style={mutedStyle}>
                            {t.speaker || (t.role === 'user' ? 'Caller' : t.role === 'assistant' ? 'Agent' : t.role) || 'Agent'}:
                          </span>
                          <p>{t.text}</p>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs italic" style={mutedStyle}>
                        No transcript available.
                      </p>
                    );
                  })()}
                </div>
              </div>

              {/* Tool Calls */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Code className="w-4 h-4" style={mutedStyle} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Tool Calls
                  </h3>
                </div>
                <div
                  className="rounded-lg border p-3 text-xs font-mono overflow-auto max-h-48"
                  style={{
                    borderColor: 'var(--ov-border)',
                    backgroundColor: 'var(--ov-surface-alt)',
                    color: 'var(--ov-text-muted)',
                  }}
                >
                  {(() => {
                    const tc = Array.isArray(selectedCall.toolCalls) ? selectedCall.toolCalls : [];
                    return tc.length > 0 ? (
                      tc.map((toolCall, i) => (
                        <div key={i} className="mb-2">
                          <div className="mb-1" style={{ color: 'var(--ov-text)' }}>
                            {toolCall.name || 'tool'}
                          </div>
                          <div>{JSON.stringify(toolCall.arguments ?? {}, null, 2)}</div>
                        </div>
                      ))
                    ) : (
                      <p className="text-xs italic" style={mutedStyle}>
                        No tool calls recorded.
                      </p>
                    );
                  })()}
                </div>
              </div>

              {/* Nemotron Summary */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Bot className="w-4 h-4" style={mutedStyle} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Nemotron Post-Call Summary
                  </h3>
                </div>
                <div
                  className="rounded-lg border p-4 text-sm"
                  style={{
                    borderColor: 'var(--ov-border)',
                    backgroundColor: 'var(--ov-surface)',
                    color: 'var(--ov-text)',
                  }}
                >
                  {selectedCall.summary ? (
                    <p>{selectedCall.summary}</p>
                  ) : (
                    <p className="text-xs italic" style={mutedStyle}>
                      No summary available. Run analysis below.
                    </p>
                  )}
                </div>
              </div>

              {/* Outcome JSON */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Code className="w-4 h-4" style={mutedStyle} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Outcome JSON
                  </h3>
                </div>
                <div
                  className="rounded-lg border p-3 text-xs font-mono overflow-auto max-h-48"
                  style={{
                    borderColor: 'var(--ov-border)',
                    backgroundColor: 'var(--ov-surface-alt)',
                    color: 'var(--ov-text-muted)',
                  }}
                >
                  {selectedCall.outcomeJson !== undefined && selectedCall.outcomeJson !== null ? (
                    <pre style={{ color: 'var(--ov-text)' }}>
                      {typeof selectedCall.outcomeJson === 'string'
                        ? selectedCall.outcomeJson
                        : JSON.stringify(selectedCall.outcomeJson, null, 2)}
                    </pre>
                  ) : (
                    <p className="text-xs italic" style={mutedStyle}>
                      No outcome JSON available.
                    </p>
                  )}
                </div>
              </div>

              {/* Action Items */}
              {Array.isArray(selectedCall.actionItems) && selectedCall.actionItems.length > 0 && (
                <div className="mb-6">
                  <h3 className="font-semibold mb-2" style={{ color: 'var(--ov-text)' }}>
                    Action Items
                  </h3>
                  <ul
                    className="list-disc pl-5 space-y-1 text-sm rounded-lg p-3"
                    style={{
                      border: '1px solid var(--ov-border)',
                      backgroundColor: 'var(--ov-surface-alt)',
                      color: 'var(--ov-text)',
                    }}
                  >
                    {selectedCall.actionItems.map((item, idx) => (
                      <li key={idx}>{item}</li>
                    ))}
                  </ul>
                </div>
              )}

              {/* Email Draft */}
              <div className="mb-6">
                <div className="flex items-center gap-2 mb-3">
                  <Mail className="w-4 h-4" style={mutedStyle} />
                  <h3 className="font-semibold" style={{ color: 'var(--ov-text)' }}>
                    Email Draft
                  </h3>
                </div>
                <div
                  className="rounded-lg border p-4 text-sm"
                  style={{
                    borderColor: 'var(--ov-border)',
                    backgroundColor: 'var(--ov-surface)',
                    color: 'var(--ov-text)',
                  }}
                >
                  {selectedCall.emailDraft ? (
                    typeof selectedCall.emailDraft === 'string' ? (
                      <p>{selectedCall.emailDraft}</p>
                    ) : (
                      <pre>{JSON.stringify(selectedCall.emailDraft, null, 2)}</pre>
                    )
                  ) : (
                    <p className="text-xs italic" style={mutedStyle}>
                      No email draft available.
                    </p>
                  )}
                </div>
              </div>

              {/* Run Analysis */}
              <div className="pt-4 flex items-center gap-3">
                <button
                  onClick={() => handleAnalyze(selectedCall._id)}
                  disabled={analyzingId === selectedCall._id}
                  className="ov-btn-primary"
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
                <p className="text-xs ml-auto" style={mutedStyle}>
                  Re-runs post-call analysis for this record.
                </p>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}

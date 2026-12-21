import { Activity } from 'lucide-react';

export default function CallLatencyBreakdownCard({ latency, turnLatencies = [] }) {
  const metrics = [
    { label: 'VAD→STT', value: latency?.vadEndToSttMs ?? '-' },
    { label: 'STT', value: latency?.sttMs ?? '-' },
    { label: 'LLM TTFT', value: latency?.llmTtftMs ?? '-' },
    { label: 'TTS 1st Byte', value: latency?.ttsFirstByteMs ?? latency?.ttsMs ?? '-' },
    { label: 'Total Turn', value: latency?.totalTurnLatencyMs ?? latency?.totalMs ?? '-' },
  ];

  return (
    <div className="ov-card" style={{ padding: 'var(--ov-space-4)', display: 'flex', flexDirection: 'column', gap: 'var(--ov-space-3)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ov-space-2)' }}>
        <Activity size={16} strokeWidth={2} />
        <h3 style={{ margin: 0, fontSize: '0.95rem', color: 'var(--ov-text)' }}>Latency Breakdown (ms)</h3>
      </div>

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(5, 1fr)', gap: 'var(--ov-space-2)' }}>
        {metrics.map((m) => (
          <div key={m.label} style={{ display: 'flex', flexDirection: 'column', gap: 'var(--ov-space-1)' }}>
            <span style={{ fontSize: '0.7rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ov-text-muted)' }}>
              {m.label}
            </span>
            <span style={{ fontSize: '0.95rem', fontWeight: 600, color: 'var(--ov-text)' }}>{m.value}</span>
          </div>
        ))}
      </div>

      {turnLatencies.length > 0 && (
        <div style={{ overflowX: 'auto' }}>
          <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: '0.85rem' }}>
            <thead>
              <tr style={{ textAlign: 'left', color: 'var(--ov-text-muted)', borderBottom: '1px solid var(--ov-border)' }}>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>Turn #</th>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>VAD→STT</th>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>STT</th>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>LLM TTFT</th>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>TTS 1st Byte</th>
                <th style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>Total ms</th>
              </tr>
            </thead>
            <tbody>
              {turnLatencies.map((t, i) => (
                <tr key={i} style={{ borderBottom: '1px solid var(--ov-border-muted)' }}>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', color: 'var(--ov-text)' }}>{i + 1}</td>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)' }}>{t.vadEndToSttMs ?? '-'}</td>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)' }}>{t.sttMs ?? '-'}</td>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)' }}>{t.llmTtftMs ?? '-'}</td>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)' }}>{t.ttsFirstByteMs ?? t.ttsMs ?? '-'}</td>
                  <td style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontWeight: 600 }}>{t.totalTurnLatencyMs ?? t.totalMs ?? '-'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

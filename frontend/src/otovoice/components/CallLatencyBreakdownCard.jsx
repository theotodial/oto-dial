import { Activity } from "lucide-react";

const SEGMENTS = [
  { key: "vadEndToSttMs", label: "VAD → STT", color: "#94a3b8" },
  { key: "sttMs", label: "STT", color: "#38bdf8" },
  { key: "llmTtftMs", label: "LLM first token", color: "#a78bfa" },
  { key: "ttsFirstByteMs", alt: "ttsMs", label: "TTS first byte", color: "#34d399" },
];

const val = (o, s) => {
  const v = Number(o?.[s.key] ?? (s.alt ? o?.[s.alt] : undefined));
  return Number.isFinite(v) ? v : null;
};

const totalOf = (o) => {
  const t = Number(o?.totalTurnLatencyMs ?? o?.totalMs);
  if (Number.isFinite(t) && t > 0) return t;
  return SEGMENTS.reduce((sum, s) => sum + (val(o, s) || 0), 0);
};

const grade = (ms) => (ms <= 0 ? null : ms < 900 ? { label: "Excellent", cls: "ov-badge-live" } : ms < 1600 ? { label: "Good", cls: "ov-badge-info" } : { label: "Slow", cls: "ov-badge-warn" });

export default function CallLatencyBreakdownCard({ latency, turnLatencies = [] }) {
  const total = totalOf(latency);
  const g = grade(total);
  const turns = Array.isArray(turnLatencies) ? turnLatencies : [];
  const maxTurn = Math.max(1, ...turns.map(totalOf));

  return (
    <div className="ov-card-alt" style={{ padding: 18 }}>
      <div className="flex items-center justify-between gap-3">
        <div className="flex items-center gap-2" style={{ fontWeight: 700, fontSize: 14 }}>
          <Activity size={16} className="ov-accent" /> Latency breakdown
        </div>
        <div className="flex items-center gap-2">
          {g && <span className={g.cls}>{g.label}</span>}
          <span className="ov-mono" style={{ fontWeight: 700, fontSize: 15 }}>{total ? `${Math.round(total)} ms` : "—"}</span>
        </div>
      </div>

      <div className="flex overflow-hidden" style={{ height: 10, borderRadius: 999, marginTop: 14, background: "var(--ov-surface-hover)" }}>
        {total > 0 &&
          SEGMENTS.map((s) => {
            const v = val(latency, s);
            if (!v) return null;
            return <div key={s.key} title={`${s.label}: ${v} ms`} style={{ width: `${(v / total) * 100}%`, background: s.color, transition: "width .6s" }} />;
          })}
      </div>

      <div className="grid grid-cols-2 md:grid-cols-4 gap-3" style={{ marginTop: 14 }}>
        {SEGMENTS.map((s) => {
          const v = val(latency, s);
          return (
            <div key={s.key}>
              <div className="flex items-center gap-2 ov-text-muted" style={{ fontSize: 11.5, fontWeight: 600 }}>
                <span style={{ width: 8, height: 8, borderRadius: 3, background: s.color }} />
                {s.label}
              </div>
              <div className="ov-mono" style={{ fontWeight: 700, fontSize: 15, marginTop: 2 }}>{v != null ? `${v} ms` : "—"}</div>
            </div>
          );
        })}
      </div>

      {turns.length > 0 && (
        <div className="flex flex-col gap-2" style={{ marginTop: 18 }}>
          <div className="ov-text-muted" style={{ fontSize: 11, fontWeight: 700, letterSpacing: "0.08em", textTransform: "uppercase" }}>Per turn</div>
          {turns.map((t, i) => {
            const tt = totalOf(t);
            return (
              <div key={i} className="flex items-center gap-3" style={{ fontSize: 12 }}>
                <span className="ov-text-muted ov-mono" style={{ width: 28 }}>#{t.turn ?? i + 1}</span>
                <div className="flex flex-1 overflow-hidden" style={{ height: 8, borderRadius: 999, background: "var(--ov-surface-hover)" }}>
                  <div className="flex" style={{ width: `${(tt / maxTurn) * 100}%` }}>
                    {SEGMENTS.map((s) => {
                      const v = val(t, s);
                      return v ? <div key={s.key} style={{ width: `${(v / (tt || 1)) * 100}%`, background: s.color }} /> : null;
                    })}
                  </div>
                </div>
                <span className="ov-mono" style={{ width: 64, textAlign: "right", fontWeight: 600 }}>{tt ? `${Math.round(tt)} ms` : "—"}</span>
              </div>
            );
          })}
        </div>
      )}
    </div>
  );
}

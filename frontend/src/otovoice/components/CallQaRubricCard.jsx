import { CheckCircle2, XCircle, ShieldCheck, Smile, Meh, Frown, Target } from "lucide-react";

const SENTIMENT = {
  Positive: { cls: "ov-badge-live", icon: Smile },
  Neutral: { cls: "ov-badge-neutral", icon: Meh },
  Negative: { cls: "ov-badge-danger", icon: Frown },
};

function ScoreRing({ score }) {
  const r = 30;
  const c = 2 * Math.PI * r;
  const pct = Math.max(0, Math.min(100, Number(score) || 0));
  const color = pct >= 80 ? "#34d399" : pct >= 50 ? "#38bdf8" : "#fbbf24";
  return (
    <div style={{ position: "relative", width: 76, height: 76, flexShrink: 0 }}>
      <svg width="76" height="76" viewBox="0 0 76 76" style={{ transform: "rotate(-90deg)" }}>
        <circle cx="38" cy="38" r={r} fill="none" stroke="var(--ov-surface-hover)" strokeWidth="7" />
        <circle cx="38" cy="38" r={r} fill="none" stroke={color} strokeWidth="7" strokeLinecap="round" strokeDasharray={c} strokeDashoffset={c * (1 - pct / 100)} style={{ transition: "stroke-dashoffset 1s cubic-bezier(.22,1,.36,1)" }} />
      </svg>
      <div className="flex flex-col items-center justify-center" style={{ position: "absolute", inset: 0 }}>
        <span style={{ fontWeight: 800, fontSize: 20, lineHeight: 1 }}>{Math.round(pct)}</span>
        <span className="ov-text-muted" style={{ fontSize: 10 }}>/ 100</span>
      </div>
    </div>
  );
}

export default function CallQaRubricCard({ qaResult }) {
  if (!qaResult || (!qaResult.sentiment && !qaResult.checklist?.length)) {
    return (
      <div className="ov-card-alt flex items-center gap-3" style={{ padding: 16 }}>
        <span className="ov-icon-tile">
          <ShieldCheck />
        </span>
        <div>
          <div style={{ fontWeight: 700, fontSize: 14 }}>AI quality review</div>
          <div className="ov-text-muted" style={{ fontSize: 12.5 }}>Not evaluated yet. Run analysis to score this call.</div>
        </div>
      </div>
    );
  }

  const sentiment = qaResult.sentiment || "Neutral";
  const S = SENTIMENT[sentiment] || SENTIMENT.Neutral;
  const SIcon = S.icon;
  const checklist = qaResult.checklist ?? [];
  const passed = checklist.filter((i) => i.passed).length;

  return (
    <div className="ov-card-alt" style={{ padding: 18 }}>
      <div className="flex items-center gap-4">
        <ScoreRing score={qaResult.score} />
        <div className="flex-1 min-w-0">
          <div className="flex items-center gap-2" style={{ fontWeight: 700, fontSize: 14 }}>
            <ShieldCheck size={16} className="ov-accent" /> AI quality review
          </div>
          <div className="flex flex-wrap gap-2" style={{ marginTop: 8 }}>
            <span className={S.cls}>
              <SIcon size={12} /> {sentiment}
            </span>
            <span className={qaResult.goalAchieved ? "ov-badge-live" : "ov-badge-warn"}>
              <Target size={12} /> Goal {qaResult.goalAchieved ? "achieved" : "not achieved"}
            </span>
            {checklist.length > 0 && (
              <span className="ov-badge-neutral">
                {passed}/{checklist.length} criteria passed
              </span>
            )}
          </div>
        </div>
      </div>

      {checklist.length > 0 && (
        <div className="flex flex-col gap-2 ov-stagger" style={{ marginTop: 14 }}>
          {checklist.map((item, i) => (
            <div key={i} className="flex items-start gap-3" style={{ padding: "10px 12px", borderRadius: 10, background: "var(--ov-surface)", border: "1px solid var(--ov-border)" }}>
              {item.passed ? <CheckCircle2 size={16} style={{ color: "var(--ov-success-text)", marginTop: 1, flexShrink: 0 }} /> : <XCircle size={16} style={{ color: "var(--ov-danger-text)", marginTop: 1, flexShrink: 0 }} />}
              <div className="min-w-0">
                <div style={{ fontSize: 13, fontWeight: 600 }}>{item.criterion}</div>
                {item.reason && <div className="ov-text-muted" style={{ fontSize: 12, marginTop: 2, lineHeight: 1.5 }}>{item.reason}</div>}
              </div>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}

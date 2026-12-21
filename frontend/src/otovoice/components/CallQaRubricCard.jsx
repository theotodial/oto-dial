import { CheckCircle2, XCircle, AlertTriangle } from "lucide-react";

export default function CallQaRubricCard({ qaResult }) {
  if (!qaResult || (!qaResult.sentiment && !qaResult.checklist?.length)) {
    return (
      <div
        style={{
          display: "flex",
          alignItems: "center",
          gap: "8px",
          background: "var(--ov-surface-alt)",
          border: "1px solid var(--ov-border)",
          borderRadius: "6px",
          padding: "10px 14px",
          color: "var(--ov-text-muted)",
          fontSize: "13px",
          fontFamily: "system-ui, sans-serif",
        }}
      >
        <AlertTriangle size={14} strokeWidth={1.5} />
        <span>No AI QA rubric result yet. Click Analyze to evaluate this call.</span>
      </div>
    );
  }

  const sentiment = qaResult.sentiment || "Neutral";
  const sentimentMap = {
    Positive: { bg: "var(--ov-success-bg)", color: "var(--ov-success-text)" },
    Neutral: { bg: "var(--ov-surface-alt)", color: "var(--ov-text-muted)" },
    Negative: { bg: "var(--ov-danger-bg)", color: "var(--ov-danger-text)" },
  };
  const sStyle = sentimentMap[sentiment] || sentimentMap.Neutral;

  const goalAchieved = qaResult.goalAchieved ?? false;
  const score = qaResult.score ?? 0;

  return (
    <section
      style={{
        background: "var(--ov-surface)",
        border: "1px solid var(--ov-border)",
        borderRadius: "8px",
        padding: "16px",
        color: "var(--ov-text)",
        fontFamily: "system-ui, sans-serif",
        fontSize: "14px",
        display: "flex",
        flexDirection: "column",
        gap: "14px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "10px" }}>
        <span style={{ fontWeight: 700, fontSize: "15px" }}>AI Quality Assurance (Nemotron)</span>
      </div>

      <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: sStyle.bg,
            color: sStyle.color,
            borderRadius: "4px",
            padding: "4px 10px",
            fontSize: "12px",
            fontWeight: 600,
            textTransform: "capitalize",
          }}
        >
          {sentiment}
        </span>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: goalAchieved ? "var(--ov-success-bg)" : "var(--ov-warn-bg)",
            color: goalAchieved ? "var(--ov-success-text)" : "var(--ov-warn-text)",
            borderRadius: "4px",
            padding: "4px 10px",
            fontSize: "12px",
            fontWeight: 600,
          }}
        >
          Goal Achieved: {goalAchieved ? "Yes" : "No"}
        </span>
        <span
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "var(--ov-accent-bg)",
            color: "var(--ov-accent)",
            border: "1px solid var(--ov-border)",
            borderRadius: "4px",
            padding: "4px 10px",
            fontSize: "12px",
            fontWeight: 600,
          }}
        >
          {score} / 100
        </span>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        <span style={{ fontWeight: 600, fontSize: "13px", color: "var(--ov-text-soft)" }}>Rubric Checklist</span>
        {(qaResult.checklist ?? []).map((item, index) => {
          const passed = item.passed ?? false;
          return (
            <div
              key={index}
              style={{
                display: "flex",
                alignItems: "center",
                gap: "8px",
                padding: "8px 10px",
                background: "var(--ov-surface-alt)",
                border: "1px solid var(--ov-border)",
                borderRadius: "6px",
              }}
            >
              {passed ? (
                <CheckCircle2 size={14} strokeWidth={1.5} style={{ color: "var(--ov-success-text)" }} />
              ) : (
                <XCircle size={14} strokeWidth={1.5} style={{ color: "var(--ov-danger-text)" }} />
              )}
              <div style={{ flex: 1 }}>
                <span style={{ fontSize: "13px", color: "var(--ov-text)" }}>{item.criterion ?? ""}</span>
                {item.reason && (
                  <span style={{ fontSize: "12px", color: "var(--ov-text-muted)", marginTop: "2px", display: "block" }}>
                    {item.reason}
                  </span>
                )}
              </div>
            </div>
          );
        })}
      </div>
    </section>
  );
}

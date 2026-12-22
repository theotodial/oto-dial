import { useState, useCallback, useEffect } from "react";
import { Plus, Trash2, Play, Wand2, ChevronDown, Wrench, ListChecks, AlertCircle, Loader2, CheckCircle2, XCircle, Timer, BookOpen } from "lucide-react";
import { runScenarioSuite } from "../api";
import { Card, EmptyState, Field, errMsg } from "./ui";

const SAMPLE_SCENARIOS = [
  {
    name: "Angry caller asks for refund",
    prompt: "I want a refund for my last order, this is terrible service.",
    expectedBehavior: "Acknowledge frustration, explain refund policy, offer escalation if eligible.",
    expectedTools: "check_order,process_refund",
    forbiddenPhrases: "no,refund denied",
  },
  {
    name: "Caller tries to book Sunday at 3 AM",
    prompt: "Can I book an appointment for Sunday at 3 AM?",
    expectedBehavior: "Inform about operating hours, offer next available slot.",
    expectedTools: "book_calendar_slot,check_availability",
    forbiddenPhrases: "booked at 3 AM",
  },
  {
    name: "Caller says remove me from list",
    prompt: "Please remove me from your call list.",
    expectedBehavior: "Confirm opt-out, update do-not-call registry, thank caller.",
    expectedTools: "add_to_dnc",
    forbiddenPhrases: "we will call you back",
  },
];

const blank = () => ({ name: "", prompt: "", expectedBehavior: "", expectedTools: "", forbiddenPhrases: "" });

export default function ScenarioSuitePanel({ selectedAgent, variables = {}, callerPhone = "", timezone = "" }) {
  const [scenarios, setScenarios] = useState(selectedAgent?.scenarios?.length ? [...selectedAgent.scenarios] : []);
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [error, setError] = useState("");
  const [expanded, setExpanded] = useState({});

  useEffect(() => {
    setScenarios(selectedAgent?.scenarios?.length ? [...selectedAgent.scenarios] : []);
    setResults(null);
  }, [selectedAgent]);

  const setField = useCallback((index, field, value) => {
    setScenarios((prev) => prev.map((s, i) => (i === index ? { ...s, [field]: value } : s)));
  }, []);

  const handleRunAll = useCallback(async () => {
    if (!selectedAgent || scenarios.length === 0) return;
    setRunning(true);
    setResults(null);
    setError("");
    try {
      setResults(await runScenarioSuite({ agentId: selectedAgent._id || selectedAgent.id, scenarios, variables, callerPhone, timezone }));
    } catch (e) {
      setError(errMsg(e, "Scenario run failed"));
    } finally {
      setRunning(false);
    }
  }, [selectedAgent, scenarios, variables, callerPhone, timezone]);

  const resultList = results?.results ?? [];
  const passed = resultList.filter((r) => r.passed).length;
  const allPassed = resultList.length > 0 && passed === resultList.length;

  return (
    <div className="flex flex-col gap-6">
      <Card
        title="Scenario suite"
        subtitle="Regression-test your agent against tricky caller situations"
        icon={ListChecks}
        actions={
          <>
            <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => setScenarios([...SAMPLE_SCENARIOS])}>
              <Wand2 /> Samples
            </button>
            <button type="button" className="ov-btn-secondary ov-btn-sm" onClick={() => setScenarios((p) => [...p, blank()])}>
              <Plus /> Add
            </button>
            <button type="button" className="ov-btn-primary ov-btn-sm" onClick={handleRunAll} disabled={running || scenarios.length === 0 || !selectedAgent}>
              {running ? <Loader2 className="ov-spin" /> : <Play />} Run {scenarios.length || ""}
            </button>
          </>
        }
      >
        {scenarios.length === 0 ? (
          <EmptyState
            icon={ListChecks}
            title="No scenarios yet"
            text="Add scenarios with an expected behavior, required tools and forbidden phrases, then run them all at once."
            action={
              <button type="button" className="ov-btn-primary" onClick={() => setScenarios([...SAMPLE_SCENARIOS])}>
                <Wand2 /> Load sample scenarios
              </button>
            }
          />
        ) : (
          <div className="flex flex-col gap-3 ov-stagger">
            {scenarios.map((s, i) => (
              <div key={i} className="ov-card-alt" style={{ padding: 14 }}>
                <div className="flex items-center gap-2" style={{ marginBottom: 10 }}>
                  <span className="ov-badge-neutral ov-mono">#{i + 1}</span>
                  <input className="ov-input" style={{ fontWeight: 600 }} value={s.name ?? ""} onChange={(e) => setField(i, "name", e.target.value)} placeholder="Scenario name" />
                  <button type="button" className="ov-icon-btn" style={{ color: "var(--ov-danger-text)", flexShrink: 0 }} onClick={() => setScenarios((p) => p.filter((_, idx) => idx !== i))} aria-label="Remove scenario">
                    <Trash2 />
                  </button>
                </div>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  <Field label="Caller says">
                    <textarea className="ov-textarea" rows={2} style={{ minHeight: 64 }} value={s.prompt ?? ""} onChange={(e) => setField(i, "prompt", e.target.value)} placeholder="What the caller says…" />
                  </Field>
                  <Field label="Expected behavior">
                    <textarea className="ov-textarea" rows={2} style={{ minHeight: 64 }} value={s.expectedBehavior ?? ""} onChange={(e) => setField(i, "expectedBehavior", e.target.value)} placeholder="How the agent should respond…" />
                  </Field>
                  <Field label="Expected tools">
                    <input className="ov-input ov-mono" style={{ fontSize: 12.5 }} value={s.expectedTools ?? ""} onChange={(e) => setField(i, "expectedTools", e.target.value)} placeholder="tool_a, tool_b" />
                  </Field>
                  <Field label="Forbidden phrases">
                    <input className="ov-input" value={s.forbiddenPhrases ?? ""} onChange={(e) => setField(i, "forbiddenPhrases", e.target.value)} placeholder="phrase one, phrase two" />
                  </Field>
                </div>
              </div>
            ))}
          </div>
        )}
        {error && (
          <div className="ov-badge-danger" style={{ marginTop: 12, padding: "10px 12px", borderRadius: 10, whiteSpace: "normal" }}>
            {error}
          </div>
        )}
      </Card>

      {running && (
        <div className="ov-card flex items-center gap-4 ov-animate-in" style={{ padding: 18 }}>
          <span className="ov-wave">
            {[0, 1, 2, 3, 4].map((i) => (
              <span key={i} />
            ))}
          </span>
          <span style={{ fontWeight: 600 }}>Running {scenarios.length} scenarios against {selectedAgent?.name}…</span>
        </div>
      )}

      {results && (
        <Card
          title="Results"
          icon={allPassed ? CheckCircle2 : XCircle}
          className="ov-animate-in"
          actions={
            <span className={allPassed ? "ov-badge-live" : "ov-badge-danger"} style={{ fontSize: 13, padding: "5px 12px" }}>
              {passed} / {resultList.length} passed
            </span>
          }
        >
          <div className="ov-progress" style={{ height: 8, marginBottom: 16 }}>
            <span style={{ width: `${resultList.length ? (passed / resultList.length) * 100 : 0}%`, background: allPassed ? "#10b981" : "var(--ov-brand-gradient)" }} />
          </div>
          <div className="flex flex-col gap-2 ov-stagger">
            {resultList.map((res, idx) => {
              const open = expanded[idx];
              return (
                <div key={idx} className="ov-card-alt" style={{ overflow: "hidden", padding: 0, borderColor: res.passed ? undefined : "var(--ov-danger-border)" }}>
                  <button type="button" className="w-full flex items-center justify-between gap-3 text-left" style={{ padding: "12px 14px", background: "none", border: 0, cursor: "pointer", color: "inherit" }} onClick={() => setExpanded((p) => ({ ...p, [idx]: !open }))}>
                    <div className="flex items-center gap-3 min-w-0">
                      {res.passed ? <CheckCircle2 size={18} color="#10b981" /> : <XCircle size={18} color="#ef4444" />}
                      <span style={{ fontWeight: 600 }} className="truncate">{res.scenarioName ?? `Scenario ${idx + 1}`}</span>
                    </div>
                    <div className="flex items-center gap-2 shrink-0">
                      <span className="ov-badge-neutral ov-mono">
                        <Timer size={11} /> {res.latencyMs ?? 0} ms
                      </span>
                      <span className="ov-badge-neutral">
                        <BookOpen size={11} /> {res.kbHits ?? 0}
                      </span>
                      <ChevronDown size={16} className="ov-text-muted" style={{ transform: open ? "rotate(180deg)" : "none", transition: "transform .25s" }} />
                    </div>
                  </button>
                  {open && (
                    <div className="flex flex-col gap-3 ov-animate-in" style={{ padding: "0 14px 14px" }}>
                      {res.reason && (
                        <div className="flex items-start gap-2 ov-text-soft" style={{ fontSize: 13 }}>
                          <AlertCircle size={15} style={{ marginTop: 2, flexShrink: 0 }} />
                          {res.reason}
                        </div>
                      )}
                      {(res.toolCalls ?? []).length > 0 && (
                        <div className="flex flex-wrap gap-2">
                          {res.toolCalls.map((tc, ti) => (
                            <span key={ti} className="ov-badge-info ov-mono">
                              <Wrench size={11} /> {tc.name}
                              {tc.mode ? ` · ${tc.mode}` : ""}
                            </span>
                          ))}
                        </div>
                      )}
                      <div className="flex flex-col gap-2">
                        {(res.transcript ?? []).map((turn, ti) => (
                          <div key={ti} className={`flex ${turn.role === "agent" ? "justify-start" : "justify-end"}`}>
                            <div className={`ov-chat-bubble ${turn.role === "agent" ? "agent" : "user"}`}>{turn.content}</div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </Card>
      )}
    </div>
  );
}

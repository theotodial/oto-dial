import { useState, useCallback } from "react";
import {
  Plus,
  Trash2,
  Play,
  RefreshCw,
  ChevronDown,
  ChevronUp,
  MessageCircle,
  Wrench,
  ClipboardList,
  AlertCircle,
} from "lucide-react";
import { runScenarioSuite } from "../api";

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

export default function ScenarioSuitePanel({ selectedAgent, variables = {}, callerPhone = "", timezone = "" }) {
  const [scenarios, setScenarios] = useState(
    selectedAgent?.scenarios?.length ? [...selectedAgent.scenarios] : []
  );
  const [running, setRunning] = useState(false);
  const [results, setResults] = useState(null);
  const [expanded, setExpanded] = useState({});

  const addScenario = useCallback(() => {
    setScenarios((prev) => [
      ...prev,
      { name: "", prompt: "", expectedBehavior: "", expectedTools: "", forbiddenPhrases: "" },
    ]);
  }, []);

  const loadSamples = useCallback(() => {
    setScenarios([...SAMPLE_SCENARIOS]);
  }, []);

  const removeScenario = useCallback((index) => {
    setScenarios((prev) => prev.filter((_, i) => i !== index));
  }, []);

  const setField = useCallback((index, field, value) => {
    setScenarios((prev) => {
      const next = [...prev];
      next[index] = { ...next[index], [field]: value };
      return next;
    });
  }, []);

  const handleRunAll = useCallback(async () => {
    if (!selectedAgent || scenarios.length === 0) return;
    setRunning(true);
    setResults(null);
    try {
      const data = await runScenarioSuite({
        agentId: selectedAgent._id || selectedAgent.id,
        scenarios,
        variables,
        callerPhone,
        timezone,
      });
      setResults(data);
    } finally {
      setRunning(false);
    }
  }, [selectedAgent, scenarios, variables, callerPhone, timezone]);

  const resultList = results?.results ?? [];
  const passed = resultList.filter((r) => r.passed).length;

  return (
    <section
      style={{
        display: "flex",
        flexDirection: "column",
        gap: "12px",
        background: "var(--ov-surface)",
        border: "1px solid var(--ov-border)",
        borderRadius: "8px",
        padding: "16px",
        color: "var(--ov-text)",
        fontFamily: "system-ui, sans-serif",
        fontSize: "14px",
      }}
    >
      <div style={{ display: "flex", alignItems: "center", gap: "8px", flexWrap: "wrap" }}>
        <button
          onClick={addScenario}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "var(--ov-accent-bg)",
            color: "var(--ov-accent)",
            border: "1px solid var(--ov-border)",
            borderRadius: "6px",
            padding: "6px 12px",
            cursor: "pointer",
            fontSize: "13px",
          }}
        >
          <Plus size={14} /> Add Scenario
        </button>
        <button
          onClick={loadSamples}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "var(--ov-surface-alt)",
            color: "var(--ov-text)",
            border: "1px solid var(--ov-border)",
            borderRadius: "6px",
            padding: "6px 12px",
            cursor: "pointer",
            fontSize: "13px",
          }}
        >
          <RefreshCw size={14} /> Load Sample Scenarios
        </button>
        <button
          onClick={handleRunAll}
          disabled={running || scenarios.length === 0 || !selectedAgent}
          style={{
            display: "inline-flex",
            alignItems: "center",
            gap: "6px",
            background: "var(--ov-accent)",
            color: "#fff",
            border: "none",
            borderRadius: "6px",
            padding: "8px 14px",
            cursor: running || scenarios.length === 0 || !selectedAgent ? "not-allowed" : "pointer",
            fontSize: "13px",
            fontWeight: 600,
            opacity: running || scenarios.length === 0 || !selectedAgent ? 0.6 : 1,
          }}
        >
          <Play size={14} /> Run All Scenarios
        </button>
      </div>

      <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
        {scenarios.map((scenario, index) => (
          <div
            key={index}
            style={{
              display: "grid",
              gridTemplateColumns: "1fr 1.5fr 1fr 1fr 1fr auto",
              gap: "8px",
              alignItems: "end",
              background: "var(--ov-surface-alt)",
              border: "1px solid var(--ov-border)",
              borderRadius: "6px",
              padding: "10px",
            }}
          >
            <input
              value={scenario.name ?? ""}
              onChange={(e) => setField(index, "name", e.target.value)}
              placeholder="Name"
              style={{
                width: "100%",
                background: "var(--ov-input-bg)",
                border: "1px solid var(--ov-input-border)",
                color: "var(--ov-text)",
                borderRadius: "4px",
                padding: "6px 8px",
                fontSize: "13px",
              }}
            />
            <textarea
              value={scenario.prompt ?? ""}
              onChange={(e) => setField(index, "prompt", e.target.value)}
              placeholder="Caller prompt"
              rows={2}
              style={{
                width: "100%",
                background: "var(--ov-input-bg)",
                border: "1px solid var(--ov-input-border)",
                color: "var(--ov-text)",
                borderRadius: "4px",
                padding: "6px 8px",
                fontSize: "13px",
                resize: "vertical",
              }}
            />
            <input
              value={scenario.expectedBehavior ?? ""}
              onChange={(e) => setField(index, "expectedBehavior", e.target.value)}
              placeholder="Expected behavior"
              style={{
                width: "100%",
                background: "var(--ov-input-bg)",
                border: "1px solid var(--ov-input-border)",
                color: "var(--ov-text)",
                borderRadius: "4px",
                padding: "6px 8px",
                fontSize: "13px",
              }}
            />
            <input
              value={scenario.expectedTools ?? ""}
              onChange={(e) => setField(index, "expectedTools", e.target.value)}
              placeholder="Expected tools (comma-separated)"
              style={{
                width: "100%",
                background: "var(--ov-input-bg)",
                border: "1px solid var(--ov-input-border)",
                color: "var(--ov-text)",
                borderRadius: "4px",
                padding: "6px 8px",
                fontSize: "13px",
              }}
            />
            <input
              value={scenario.forbiddenPhrases ?? ""}
              onChange={(e) => setField(index, "forbiddenPhrases", e.target.value)}
              placeholder="Forbidden phrases (comma-separated)"
              style={{
                width: "100%",
                background: "var(--ov-input-bg)",
                border: "1px solid var(--ov-input-border)",
                color: "var(--ov-text)",
                borderRadius: "4px",
                padding: "6px 8px",
                fontSize: "13px",
              }}
            />
            <button
              onClick={() => removeScenario(index)}
              style={{
                background: "transparent",
                border: "1px solid var(--ov-border)",
                color: "var(--ov-text-muted)",
                borderRadius: "4px",
                padding: "6px",
                cursor: "pointer",
              }}
            >
              <Trash2 size={16} />
            </button>
          </div>
        ))}
      </div>

      {results && (
        <section
          style={{
            display: "flex",
            flexDirection: "column",
            gap: "12px",
            marginTop: "12px",
            paddingTop: "12px",
            borderTop: "1px solid var(--ov-border)",
          }}
        >
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              background:
                passed === resultList.length && resultList.length > 0
                  ? "var(--ov-success-bg)"
                  : "var(--ov-danger-bg)",
              color:
                passed === resultList.length && resultList.length > 0
                  ? "var(--ov-success-text)"
                  : "var(--ov-danger-text)",
              padding: "10px 14px",
              borderRadius: "6px",
              fontWeight: 600,
            }}
          >
            <ClipboardList size={16} />
            <span>{passed} / {resultList.length} Passed</span>
          </div>

          <div style={{ display: "flex", flexDirection: "column", gap: "8px" }}>
            {resultList.map((res, idx) => {
              const isExpanded = expanded[idx];
              return (
                <div
                  key={idx}
                  style={{
                    background: "var(--ov-surface-alt)",
                    border: "1px solid var(--ov-border)",
                    borderRadius: "6px",
                    overflow: "hidden",
                  }}
                >
                  <div
                    style={{
                      display: "flex",
                      alignItems: "center",
                      justifyContent: "space-between",
                      background: "var(--ov-surface)",
                      padding: "10px 14px",
                      borderBottom: "1px solid var(--ov-border)",
                      cursor: "pointer",
                    }}
                    onClick={() => setExpanded((prev) => ({ ...prev, [idx]: !isExpanded }))}
                  >
                    <div style={{ display: "flex", alignItems: "center", gap: "8px" }}>
                      <span style={{ fontWeight: 600 }}>{res.scenarioName ?? `Scenario ${idx + 1}`}</span>
                      <span
                        style={{
                          display: "inline-flex",
                          alignItems: "center",
                          gap: "4px",
                          background: res.passed ? "var(--ov-success-bg)" : "var(--ov-danger-bg)",
                          color: res.passed ? "var(--ov-success-text)" : "var(--ov-danger-text)",
                          borderRadius: "4px",
                          padding: "2px 8px",
                          fontSize: "12px",
                          fontWeight: 600,
                        }}
                      >
                        {res.passed ? "PASS" : "FAIL"}
                      </span>
                    </div>
                    <div style={{ display: "flex", alignItems: "center", gap: "10px", fontSize: "12px", color: "var(--ov-text-soft)" }}>
                      <span>{res.latencyMs ?? 0} ms</span>
                      <span>{(res.kbHits ?? 0)} KB hits</span>
                      <ChevronDown size={14} strokeWidth={1.5} />
                    </div>
                  </div>

                  {isExpanded && (
                    <div style={{ padding: "12px 14px", display: "flex", flexDirection: "column", gap: "10px" }}>
                      {res.reason && (
                        <div style={{ display: "flex", alignItems: "flex-start", gap: "8px" }}>
                          <AlertCircle size={14} strokeWidth={1.5} style={{ color: "var(--ov-text-muted)" }} />
                          <span style={{ color: "var(--ov-text-soft)", fontSize: "13px" }}>{res.reason}</span>
                        </div>
                      )}

                      <div style={{ display: "flex", gap: "8px", flexWrap: "wrap" }}>
                        {(res.toolCalls ?? []).map((tc, ti) => (
                          <span
                            key={ti}
                            style={{
                              display: "inline-flex",
                              alignItems: "center",
                              gap: "6px",
                              background: "var(--ov-accent-bg)",
                              color: "var(--ov-accent)",
                              border: "1px solid var(--ov-border)",
                              borderRadius: "4px",
                              padding: "2px 8px",
                              fontSize: "12px",
                            }}
                          >
                            <Wrench size={12} />
                            <span>{tc.name}</span>
                            <span style={{ opacity: 0.8 }}>{tc.mode ?? ""}</span>
                          </span>
                        ))}
                      </div>

                      <div style={{ display: "flex", flexDirection: "column", gap: "6px" }}>
                        <span style={{ fontWeight: 600, fontSize: "12px", color: "var(--ov-text-soft)" }}>Transcript</span>
                        {(res.transcript ?? []).map((turn, ti) => (
                          <div
                            key={ti}
                            style={{
                              display: "flex",
                              gap: "8px",
                              padding: "8px",
                              borderRadius: "6px",
                              background: turn.role === "agent" ? "var(--ov-accent-bg)" : "var(--ov-surface)",
                              border: "1px solid var(--ov-border)",
                            }}
                          >
                            <MessageCircle size={12} strokeWidth={1.5} />
                            <div style={{ display: "flex", flexDirection: "column" }}>
                              <span style={{ fontSize: "11px", fontWeight: 600, color: "var(--ov-text-muted)" }}>
                                {turn.role === "agent" ? "Agent" : "User"}
                              </span>
                              <span style={{ fontSize: "13px", color: "var(--ov-text)" }}>{turn.content}</span>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  )}
                </div>
              );
            })}
          </div>
        </section>
      )}
    </section>
  );
}

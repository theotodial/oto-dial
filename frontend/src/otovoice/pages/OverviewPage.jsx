import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Phone,
  Users,
  Clock,
  Wallet,
  Play,
  Plus,
} from "lucide-react";
import {
  getOverview,
  getPhoneNumbers,
  assignPhoneNumber,
  listAgents,
} from "../api";

const KPI = ({ title, value, sub, Icon: CIcon }) => (
  <div className="ov-card p-4">
    <div className="flex justify-between items-start">
      <div>
        <p className="ov-text-muted text-xs">{title}</p>
        <p className="text-2xl font-bold" style={{ color: "var(--ov-text)" }}>
          {value}
        </p>
        <p className="ov-text-soft text-xs mt-1">{sub}</p>
      </div>
      <div
        className="w-10 h-10 rounded flex items-center justify-center"
        style={{ backgroundColor: "var(--ov-accent-bg)" }}
      >
        <CIcon
          className="w-5 h-5"
          style={{ color: "var(--ov-accent)" }}
        />
      </div>
    </div>
  </div>
);

const formatDuration = (seconds) => {
  const s = Number(seconds) || 0;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
};

export default function OverviewPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState(null);
  const [phoneNumbers, setPhoneNumbers] = useState([]);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState({});
  const [localDirection, setLocalDirection] = useState({});
  const [localAgentId, setLocalAgentId] = useState({});

  useEffect(() => {
    let cancelled = false;
    setLoading(true);

    Promise.all([
      getOverview().then((data) => {
        if (!cancelled) setOverview(data);
      }),
      getPhoneNumbers().then((data) => {
        if (!cancelled) {
          const nums = Array.isArray(data?.numbers) ? data.numbers : [];
          setPhoneNumbers(nums);
          const dirs = {};
          const ids = {};
          nums.forEach((n) => {
            dirs[n.phoneNumber] = n.direction || "both";
            ids[n.phoneNumber] = n.agentId || "";
          });
          setLocalDirection(dirs);
          setLocalAgentId(ids);
        }
      }),
      listAgents().then((data) => {
        if (!cancelled) {
          const ags = Array.isArray(data)
            ? data
            : Array.isArray(data?.agents)
            ? data.agents
            : [];
          setAgents(ags);
        }
      }),
    ]).catch(() => {
      // fallbacks already initialized as empty
    }).finally(() => {
      if (!cancelled) setLoading(false);
    });

    return () => {
      cancelled = true;
    };
  }, []);

  const handleSave = async (phoneNumber) => {
    const agentId = localAgentId[phoneNumber] || null;
    const direction = localDirection[phoneNumber] || "both";

    setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "pending" }));

    try {
      await assignPhoneNumber({
        phoneNumber,
        agentId,
        direction,
        enabled: true,
      });
      setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "saved" }));
      setTimeout(() => {
        setSaveStatus((prev) => ({ ...prev, [phoneNumber]: null }));
      }, 3000);
    } catch {
      setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "error" }));
      setTimeout(() => {
        setSaveStatus((prev) => ({ ...prev, [phoneNumber]: null }));
      }, 3000);
    }
  };

  const calls = Array.isArray(overview?.recentCalls) ? overview.recentCalls : [];

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center h-full" style={{ backgroundColor: "var(--ov-bg)" }}>
        <div className="flex flex-col items-center gap-3 animate-pulse">
          <div
            className="w-12 h-12 rounded-full"
            style={{ backgroundColor: "var(--ov-surface)" }}
          />
          <h2 className="text-sm ov-text-soft">Loading overview...</h2>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-6" style={{ backgroundColor: "var(--ov-bg)", minHeight: "100vh" }}>
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPI
          title="Total AI Calls"
          value={overview?.totalCalls ?? 0}
          sub="vs last period"
          Icon={Phone}
        />
        <KPI
          title="Minutes Used"
          value={`${overview?.minutesUsedMonth ?? 0} min`}
          sub="Billed per full minute (60/60)"
          Icon={Clock}
        />
        <KPI
          title="Active Agents"
          value={overview?.activeAgents ?? 0}
          sub="Published"
          Icon={Users}
        />
        <KPI
          title="AI Wallet Balance"
          value={`$${Number(overview?.wallet?.balanceUsd ?? 0).toFixed(2)}`}
          sub={
            overview?.testMode
              ? "Test Mode active (no balance required)"
              : "Separate from dialer credits"
          }
          Icon={Wallet}
        />
      </div>

      <div className="ov-card p-5">
        <h2 className="font-semibold mb-4" style={{ color: "var(--ov-text)" }}>
          Quick Actions
        </h2>
        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => navigate("/otovoice/agents")}
            className="ov-btn-primary flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium"
          >
            <Plus className="w-4 h-4" /> Create Agent
          </button>
          <button
            onClick={() => navigate("/otovoice/test-lab")}
            className="ov-btn-secondary flex items-center justify-center gap-2 px-4 py-3 text-sm font-medium"
          >
            <Play className="w-4 h-4" /> Test Agent
          </button>
        </div>
      </div>

      <div className="ov-card p-5">
        <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 mb-4">
          <div>
            <h2 className="font-semibold" style={{ color: "var(--ov-text)" }}>
              Phone Numbers
            </h2>
            <p className="ov-text-soft text-sm">
              Assign your purchased OTO DIAL numbers to AI agents
            </p>
          </div>
          <button
            onClick={() => navigate("/buy-number")}
            className="ov-btn-primary"
          >
            Buy Number
          </button>
        </div>

        {phoneNumbers.length === 0 ? (
          <div className="p-8 text-center">
            <p className="ov-text-muted">No phone numbers purchased yet.</p>
            <button
              onClick={() => navigate("/buy-number")}
              className="ov-btn-primary mt-4"
            >
              Buy Number
            </button>
          </div>
        ) : (
          <div className="space-y-3">
            {phoneNumbers.map((num) => (
              <div
                key={num.phoneNumber}
                className="ov-card-alt p-3 flex flex-col md:flex-row md:items-center gap-3"
              >
                <div className="flex flex-col gap-1">
                  <span
                    className="font-medium"
                    style={{ color: "var(--ov-text)" }}
                  >
                    {num.phoneNumber}
                  </span>
                  {num.country && (
                    <span className="ov-text-soft text-xs">
                      {num.country}
                    </span>
                  )}
                </div>
                <select
                  className="ov-select"
                  value={localDirection[num.phoneNumber] || "both"}
                  onChange={(e) =>
                    setLocalDirection((prev) => ({
                      ...prev,
                      [num.phoneNumber]: e.target.value,
                    }))
                  }
                >
                  <option value="both">Both</option>
                  <option value="inbound">Inbound</option>
                  <option value="outbound">Outbound</option>
                </select>
                <select
                  className="ov-select"
                  value={localAgentId[num.phoneNumber] || ""}
                  onChange={(e) =>
                    setLocalAgentId((prev) => ({
                      ...prev,
                      [num.phoneNumber]: e.target.value,
                    }))
                  }
                >
                  <option value="">Unassigned</option>
                  {agents.map((a) => (
                    <option key={a._id || a.id} value={a._id || a.id}>
                      {a.name || a.username || "Agent"}
                    </option>
                  ))}
                </select>
                <button
                  onClick={() => handleSave(num.phoneNumber)}
                  className="ov-btn-secondary text-xs px-3 py-1.5"
                >
                  Save
                </button>
                {saveStatus[num.phoneNumber] === "saved" && (
                  <span className="ov-badge-info text-xs">Saved</span>
                )}
                {saveStatus[num.phoneNumber] === "error" && (
                  <span className="ov-badge-danger text-xs">Error</span>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <div className="ov-card p-5">
        <h2 className="font-semibold mb-4 flex items-center gap-2" style={{ color: "var(--ov-text)" }}>
          <Phone className="w-5 h-5" /> Recent AI Calls
        </h2>
        <div className="overflow-x-auto">
          <table className="ov-table w-full text-sm">
            <thead>
              <tr>
                <th className="text-left pb-2 ov-text-soft">Agent</th>
                <th className="text-left pb-2 ov-text-soft">Mode</th>
                <th className="text-left pb-2 ov-text-soft">Duration</th>
                <th className="text-left pb-2 ov-text-soft">Outcome</th>
                <th className="text-left pb-2 ov-text-soft">Started</th>
              </tr>
            </thead>
            <tbody>
              {calls.map((call, i) => (
                <tr key={call.id || i}>
                  <td className="py-3">{call.agentName ?? "—"}</td>
                  <td className="py-3">
                    {call.mode === "webrtc_test" ? (
                      <span className="ov-badge-info text-xs">WebRTC Test</span>
                    ) : (
                      <span>{call.mode ?? "—"}</span>
                    )}
                  </td>
                  <td className="py-3">{formatDuration(call.rawDurationSeconds)}</td>
                  <td className="py-3">{call.outcome ?? "—"}</td>
                  <td className="py-3">
                    {call.startedAt
                      ? new Date(call.startedAt).toLocaleString()
                      : "—"}
                  </td>
                </tr>
              ))}
              {calls.length === 0 && (
                <tr>
                  <td
                    colSpan="5"
                    className="py-4 text-center ov-text-muted"
                  >
                    No AI calls yet. Test an agent in Test Lab.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}

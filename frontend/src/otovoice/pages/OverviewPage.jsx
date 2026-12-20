import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  Phone,
  Users,
  Clock,
  Wallet,
  AlertTriangle,
  Play,
  Plus,
  Bot,
  Smartphone,
  Database,
} from "lucide-react";
import { getOverview } from "../api";

const KPI = ({ title, value, sub, Icon: CIcon, color = "text-indigo-400" }) => (
  <div className="bg-slate-900 border border-slate-800 rounded-xl p-4">
    <div className="flex justify-between items-start">
      <div>
        <p className="text-xs text-slate-500">{title}</p>
        <p className="text-2xl font-bold text-slate-100">{value}</p>
        <p className="text-xs text-slate-500 mt-1">{sub}</p>
      </div>
      <div className="w-10 h-10 rounded bg-slate-800 flex items-center justify-center">
        <CIcon className="w-5 h-5" style={{ color: "currentColor" }} />
      </div>
    </div>
  </div>
);

export default function OverviewPage() {
  const navigate = useNavigate();
  const [overview, setOverview] = useState(null);
  const [loading, setLoading] = useState(true);

  useEffect(() => {
    getOverview()
      .then(setOverview)
      .catch(() => setOverview({}))
      .finally(() => setLoading(false));
  }, []);

  if (loading) {
    return (
      <div className="p-6 flex items-center justify-center h-full">
        <div className="flex flex-col items-center gap-3 animate-pulse">
          <div className="w-12 h-12 rounded-full bg-slate-800" />
          <h2 className="text-sm text-slate-500">Loading overview...</h2>
        </div>
      </div>
    );
  }

  const sandbox =
    overview?.sandboxMode ||
    overview?.providers?.some((p) => p.mode === "sandbox") ||
    false;

  return (
    <div className="space-y-6">
      {sandbox && (
        <div className="bg-amber-500/10 border border-amber-500/20 text-amber-200 px-4 py-3 rounded-lg flex items-center gap-3">
          <AlertTriangle className="w-5 h-5" />
          <span className="text-sm">
            Running in Sandbox / Mock mode — no live provider API keys detected.
          </span>
        </div>
      )}

      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPI title="Total AI Calls" value={overview?.totalCalls ?? 0} sub="vs last period" Icon={Phone} />
        <KPI title="Minutes Used" value="60/60" sub="Monthly quota" Icon={Clock} />
        <KPI title="Active Agents" value={overview?.activeAgents ?? 0} sub="Published" Icon={Users} />
        <KPI
          title="AI Wallet Balance"
          value={overview?.walletBalance ?? "$0.00"}
          sub="Separate from dialer credits"
          Icon={Wallet}
          color="text-emerald-400"
        />
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-3 gap-6">
        <div className="lg:col-span-2 space-y-4">
          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
            <h2 className="font-semibold mb-4 flex items-center gap-2">
              <Bot className="w-5 h-5" /> Quick Actions
            </h2>
            <div className="grid grid-cols-2 gap-3">
              <button
                onClick={() => navigate("/otovoice/test-lab")}
                className="px-4 py-3 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-medium text-white transition"
              >
                <Play className="w-4 h-4 mr-2" /> Test Agent
              </button>
              <button
                onClick={() => navigate("/otovoice/agents")}
                className="px-4 py-3 border border-slate-700 hover:bg-slate-800 rounded-lg text-sm font-medium text-slate-300 transition"
              >
                <Plus className="w-4 h-4 mr-2" /> Create Agent
              </button>
            </div>
          </div>

          <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
            <h2 className="font-semibold mb-4 flex items-center gap-2">
              <Smartphone className="w-5 h-5" /> Recent AI Calls
            </h2>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="text-slate-500 border-b border-slate-800">
                    <th className="text-left pb-2">Caller</th>
                    <th className="text-left pb-2">Agent</th>
                    <th className="text-left pb-2">Duration</th>
                    <th className="text-left pb-2">Status</th>
                  </tr>
                </thead>
                <tbody>
                  {(overview?.recentCalls ?? []).map((call, i) => (
                    <tr key={i} className="border-b border-slate-800/50">
                      <td className="py-3 text-slate-300">{call.caller ?? "Unknown"}</td>
                      <td className="py-3 text-slate-300">{call.agent ?? "—"}</td>
                      <td className="py-3 text-slate-300">{call.duration ?? "0:00"}</td>
                      <td className="py-3">
                        <span className={`px-2 py-1 rounded text-xs font-medium ${
                          call.status === "completed"
                            ? "bg-emerald-500/10 text-emerald-300"
                            : "bg-slate-700 text-slate-400"
                        }`}>
                          {call.status ?? "—"}
                        </span>
                      </td>
                    </tr>
                  ))}
                  {(overview?.recentCalls ?? []).length === 0 && (
                    <tr>
                      <td colSpan="4" className="py-4 text-center text-slate-500">
                        No recent AI calls.
                      </td>
                    </tr>
                  )}
                </tbody>
              </table>
            </div>
          </div>
        </div>

        <div className="space-y-4">
          <h2 className="font-semibold flex items-center gap-2">
            <Database className="w-5 h-5" /> Provider Stack
          </h2>
          {(overview?.providers ?? [
            { name: "Live LLM", model: "gpt-4o", mode: "live" },
            { name: "Post-Call LLM", model: "claude-3-haiku", mode: "live" },
            { name: "STT", model: "deepgram-nova-2", mode: "live" },
            { name: "TTS", model: "elevenlabs", mode: "live" },
          ]).map((p) => (
            <div key={p.name} className="bg-slate-900 border border-slate-800 rounded-lg p-4">
              <div className="flex justify-between items-start mb-1">
                <span className="font-medium text-slate-200">{p.name}</span>
                <span className={`text-xs font-medium px-2 py-0.5 rounded ${
                  p.mode === "live"
                    ? "bg-emerald-500/10 text-emerald-300"
                    : "bg-amber-500/10 text-amber-300"
                }`}>
                  {p.mode}
                </span>
              </div>
              <div className="text-xs text-slate-500">{p.model ?? "—"}</div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}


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

const formatDuration = (seconds) => {
  const s = Number(seconds) || 0;
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, "0")}`;
};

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

  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-4 gap-4">
        <KPI title="Total AI Calls" value={overview?.totalCalls ?? 0} sub="vs last period" Icon={Phone} />
        <KPI title="Minutes Used" value={`${overview?.minutesUsedMonth ?? 0} min`} sub="Billed per full minute (60/60)" Icon={Clock} />
        <KPI title="Active Agents" value={overview?.activeAgents ?? 0} sub="Published" Icon={Users} />
        <KPI
          title="AI Wallet Balance"
          value={`$${Number(overview?.wallet?.balanceUsd ?? 0).toFixed(2)}`}
          sub="Separate from dialer credits"
          Icon={Wallet}
          color="text-emerald-400"
        />
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
        <h2 className="font-semibold mb-4">Quick Actions</h2>
        <div className="grid grid-cols-2 gap-3">
          <button
            onClick={() => navigate("/otovoice/agents")}
            className="inline-flex items-center justify-center gap-2 px-4 py-3 bg-indigo-600 hover:bg-indigo-500 rounded-lg text-sm font-medium text-white transition"
          >
            <Plus className="w-4 h-4" /> Create Agent
          </button>
          <button
            onClick={() => navigate("/otovoice/test-lab")}
            className="inline-flex items-center justify-center gap-2 px-4 py-3 border border-slate-700 hover:bg-slate-800 rounded-lg text-sm font-medium text-slate-300 transition"
          >
            <Play className="w-4 h-4" /> Test Agent
          </button>
        </div>
      </div>

      <div className="bg-slate-900 border border-slate-800 rounded-xl p-5">
        <h2 className="font-semibold mb-4 flex items-center gap-2">
          <Phone className="w-5 h-5" /> Recent AI Calls
        </h2>
        <div className="overflow-x-auto">
          <table className="w-full text-sm">
            <thead>
              <tr className="text-slate-500 border-b border-slate-800">
                <th className="text-left pb-2">Agent</th>
                <th className="text-left pb-2">Mode</th>
                <th className="text-left pb-2">Duration</th>
                <th className="text-left pb-2">Outcome</th>
                <th className="text-left pb-2">Started</th>
              </tr>
            </thead>
            <tbody>
              {(Array.isArray(overview?.recentCalls) ? overview.recentCalls : []).map((call, i) => (
                <tr key={i} className="border-b border-slate-800/50">
                  <td className="py-3 text-slate-300">{call.agentName ?? "—"}</td>
                  <td className="py-3 text-slate-300">{call.mode ?? "—"}</td>
                  <td className="py-3 text-slate-300">{formatDuration(call.rawDurationSeconds)}</td>
                  <td className="py-3 text-slate-300">{call.outcome ?? "—"}</td>
                  <td className="py-3 text-slate-300">
                    {call.startedAt ? new Date(call.startedAt).toLocaleString() : "—"}
                  </td>
                </tr>
              ))}
              {(Array.isArray(overview?.recentCalls) ? overview.recentCalls : []).length === 0 && (
                <tr>
                  <td colSpan="5" className="py-4 text-center text-slate-500">
                    No recent AI calls.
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

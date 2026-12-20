import { useState, useEffect } from "react";
import { NavLink } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  Mic,
  Phone,
  Settings,
  CreditCard,
  ArrowLeft,
  ShieldAlert,
} from "lucide-react";
import { getProviderStatus } from "./api";

const navItems = [
  { to: "/otovoice", label: "Overview", icon: LayoutDashboard },
  { to: "/otovoice/agents", label: "Agents Builder", icon: Users },
  { to: "/otovoice/test-lab", label: "Test Lab", icon: Mic },
  { to: "/otovoice/connectors", label: "Connectors & AI", icon: Settings },
  { to: "/otovoice/calls", label: "Call Logs", icon: Phone },
  { to: "/otovoice/billing", label: "Billing & Credits", icon: CreditCard },
];

export default function OtoVoiceLayout({ children }) {
  const [status, setStatus] = useState(null);

  useEffect(() => {
    getProviderStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  return (
    <div className="flex h-screen bg-slate-950 text-slate-200 selection:bg-indigo-500 selection:text-white">
      <aside className="w-64 border-r border-slate-800 bg-slate-900/80 backdrop-blur flex flex-col">
        <div className="p-6 flex items-center gap-2">
          <div className="w-8 h-8 rounded bg-indigo-600 flex items-center justify-center text-white">
            <ShieldAlert className="w-5 h-5" />
          </div>
          <span className="font-bold text-lg tracking-tight">OTO Voice</span>
        </div>
        <nav className="flex-1 px-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.label}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition ${
                    isActive
                      ? "bg-indigo-600/20 text-indigo-300 border-r-2 border-indigo-500"
                      : "text-slate-400 hover:bg-slate-800 hover:text-slate-200"
                  }`
                }
              >
                <Icon className="w-5 h-5" />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div className="p-4 border-t border-slate-800">
          <NavLink
            to="/recents"
            className="flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium text-slate-400 hover:bg-slate-800 hover:text-slate-200 transition"
          >
            <ArrowLeft className="w-5 h-5" />
            Back to OTO DIAL
          </NavLink>
        </div>
      </aside>
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b border-slate-800 bg-slate-900/80 backdrop-blur flex items-center justify-between px-6 shrink-0">
          <div className="flex items-center gap-3">
            <h1 className="font-semibold text-lg">OTO Voice · AI Calling Agents</h1>
            <div className="inline-flex items-center gap-1.5 text-xs">
              <span
                className={`w-1.5 h-1.5 rounded-full ${
                  status?.ready === true ? "bg-emerald-500" : "bg-amber-500"
                }`}
              />
              <span>{status?.ready === true ? "Ready" : "Setup Needed"}</span>
            </div>
          </div>
          <div className="flex items-center gap-4">
            <span className="text-xs text-slate-500">Session: Live</span>
            <div className="w-2 h-2 rounded-full bg-emerald-500 animate-pulse" />
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-6">{children}</main>
      </div>
    </div>
  );
}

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
  Sun,
  Moon,
  Monitor,
  BookOpen,
  Megaphone,
} from "lucide-react";
import "./otovoice.css";
import { getProviderStatus } from "./api";

const navItems = [
  { to: "/otovoice", label: "Overview", icon: LayoutDashboard },
  { to: "/otovoice/agents", label: "Agents Builder", icon: Users },
  { to: "/otovoice/knowledge", label: "Knowledge Base", icon: BookOpen },
  { to: "/otovoice/campaigns", label: "Campaigns", icon: Megaphone },
  { to: "/otovoice/test-lab", label: "Test Lab", icon: Mic },
  { to: "/otovoice/connectors", label: "Connectors & AI", icon: Settings },
  { to: "/otovoice/calls", label: "Call Logs", icon: Phone },
  { to: "/otovoice/billing", label: "Billing & Credits", icon: CreditCard },
];

const themeModes = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "System", icon: Monitor },
];

export default function OtoVoiceLayout({ children }) {
  const [status, setStatus] = useState(null);
  const [theme, setTheme] = useState(() => localStorage.getItem("otovoice_theme") || "dark");
  const [resolvedTheme, setResolvedTheme] = useState(theme);

  useEffect(() => {
    getProviderStatus()
      .then(setStatus)
      .catch(() => setStatus(null));
  }, []);

  useEffect(() => {
    if (theme === "system") {
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      const update = () => setResolvedTheme(media.matches ? "dark" : "light");
      update();
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    setResolvedTheme(theme);
  }, [theme]);

  const persistTheme = (next) => {
    localStorage.setItem("otovoice_theme", next);
    setTheme(next);
  };

  return (
    <div
      className="otovoice-root flex h-screen"
      data-theme={resolvedTheme}
      style={{ backgroundColor: "var(--ov-bg)", color: "var(--ov-text)" }}
    >
      <aside className="w-64 border-r flex flex-col" style={{ backgroundColor: "var(--ov-sidebar)", borderColor: "var(--ov-border)" }}>
        <div className="p-6 flex items-center gap-2">
          <div className="w-8 h-8 rounded flex items-center justify-center" style={{ backgroundColor: "var(--ov-accent-bg)", color: "var(--ov-accent)" }}>
            <ShieldAlert className="w-5 h-5" />
          </div>
          <span className="font-bold text-lg tracking-tight" style={{ color: "var(--ov-text)" }}>
            OTO Voice
          </span>
        </div>
        <nav className="flex-1 px-3 space-y-1">
          {navItems.map((item) => {
            const Icon = item.icon;
            return (
              <NavLink
                key={item.label}
                to={item.to}
                className={({ isActive }) =>
                  `flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition ${isActive ? "border-r-2" : ""}`
                }
                style={({ isActive }) => ({
                  borderColor: "var(--ov-accent)",
                  backgroundColor: isActive ? "var(--ov-accent-bg)" : "var(--ov-surface)",
                  color: isActive ? "var(--ov-accent)" : "var(--ov-text-muted)",
                })}
              >
                <Icon className="w-5 h-5" style={{ color: "inherit" }} />
                {item.label}
              </NavLink>
            );
          })}
        </nav>
        <div className="p-3 border-t" style={{ borderColor: "var(--ov-border)", backgroundColor: "var(--ov-surface)" }}>
          {themeModes.map((mode) => {
            const Icon = mode.icon;
            const active = theme === mode.id;
            return (
              <button
                key={mode.id}
                onClick={() => persistTheme(mode.id)}
                className="ov-btn-ghost w-full flex items-center gap-2 px-3 py-2 rounded text-sm font-medium text-left transition"
                style={{
                  backgroundColor: active ? "var(--ov-accent-bg)" : "var(--ov-surface-alt)",
                  color: active ? "var(--ov-accent)" : "var(--ov-text)",
                  borderColor: "var(--ov-border)",
                }}
              >
                <Icon className="w-4 h-4" />
                {mode.label}
              </button>
            );
          })}
          <NavLink
            to="/recents"
            className="mt-3 flex items-center gap-3 px-4 py-3 rounded-lg text-sm font-medium transition block"
            style={{ color: "var(--ov-text-muted)" }}
          >
            <ArrowLeft className="w-5 h-5" />
            Back to OTO DIAL
          </NavLink>
        </div>
      </aside>
      <div className="flex-1 flex flex-col min-w-0">
        <header className="h-16 border-b flex items-center justify-between px-6 shrink-0" style={{ borderColor: "var(--ov-border)", backgroundColor: "var(--ov-surface)" }}>
          <div className="flex items-center gap-3">
            <h1 className="font-semibold text-lg" style={{ color: "var(--ov-text)" }}>
              OTO Voice · AI Calling Agents
            </h1>
            <div className="inline-flex items-center gap-1.5 text-xs" style={{ color: "var(--ov-text-soft)" }}>
              <span
                className="w-1.5 h-1.5 rounded-full"
                style={{ backgroundColor: status?.ready === true ? "var(--ov-success-bg)" : "var(--ov-warn-bg)" }}
              />
              <span>{status?.ready === true ? "Ready" : "Setup Needed"}</span>
            </div>
            {status?.testMode && <span className="ov-badge-info" style={{ marginLeft: "0.5rem" }}>Test Mode · Free</span>}
          </div>
          <div className="flex items-center gap-4" style={{ color: "var(--ov-text-muted)" }}>
            <span className="text-xs">Session: Live</span>
            <div
              className="w-2 h-2 rounded-full"
              style={{ backgroundColor: "var(--ov-success-bg)", animation: "pulse 2s cubic-bezier(0.4, 0, 0.6, 1) infinite" }}
            />
          </div>
        </header>
        <main className="flex-1 overflow-y-auto p-6" style={{ backgroundColor: "var(--ov-bg)", color: "var(--ov-text)", minHeight: 0 }}>
          {children}
        </main>
      </div>
    </div>
  );
}

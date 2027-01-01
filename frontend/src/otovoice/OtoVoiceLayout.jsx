import { createContext, useCallback, useContext, useEffect, useMemo, useState } from "react";
import { NavLink, useLocation, useNavigate } from "react-router-dom";
import { BarChart3, Code2,
  LogOut,
  LayoutDashboard,
  Bot,
  Mic,
  PhoneCall,
  PlugZap,
  Wallet,
  ArrowLeft,
  Sun,
  Moon,
  Monitor,
  BookOpen,
  Megaphone,
  FlaskConical,
  ClipboardList,
  History,
  Lock,
  Zap,
  PanelLeftClose,
  PanelLeftOpen,
  Menu,
} from "lucide-react";
import "./otovoice.css";
import { reportFirstTestCall } from "../lib/analytics";
import logo from "../assets/otodial-logo.png";
import { getProviderStatus, getRecentsEligibility, setTestMode as apiSetTestMode } from "./api";
import ProductLockCard from "../components/ProductLockCard";
import API from "../api";
import { useAuth } from "../context/AuthContext";

const navGroups = [
  {
    label: "Workspace",
    items: [
      { to: "/otovoice", label: "Overview", icon: LayoutDashboard, end: true, title: "Overview", sub: "Your AI calling command center" },
      { to: "/otovoice/agents", label: "Agents", icon: Bot, title: "Agents Builder", sub: "Design voice agents, prompts and flows" },
      { to: "/otovoice/knowledge", label: "Knowledge Base", icon: BookOpen, title: "Knowledge Base", sub: "Ground answers in your own content" },
      { to: "/otovoice/campaigns", label: "Campaigns", icon: Megaphone, title: "Campaigns", sub: "Outbound calling at scale" },
    ],
  },
  {
    label: "Operate",
    items: [
      { to: "/otovoice/test-lab", label: "Test Lab", icon: Mic, title: "Test Lab", sub: "Talk to your agents in real time" },
      { to: "/otovoice/calls", label: "Call Logs", icon: PhoneCall, title: "Call Logs", sub: "Recordings, transcripts and QA" },
      { to: "/otovoice/followups", label: "Follow-Ups", icon: ClipboardList, title: "Follow-Ups", sub: "Callbacks, SMS, email and bookings" },
      { to: "/otovoice/recents", label: "Recents", icon: History, title: "Recents", sub: "Call history for this OTO Voice account" },
      { to: "/otovoice/analytics", label: "Analytics", icon: BarChart3, title: "Analytics", sub: "Success, latency, cost and outcomes" },
    ],
  },
  {
    label: "Settings",
    items: [
      { to: "/otovoice/connectors", label: "Connectors & AI", icon: PlugZap, title: "Connectors & AI", sub: "Providers, integrations and API keys" },
      { to: "/otovoice/developers", label: "Developers", icon: Code2, title: "Developers", sub: "API, webhooks and keys" },
      { to: "/otovoice/billing", label: "Billing & Plans", icon: Wallet, title: "Billing & Plans", sub: "Plans, wallet top-ups and usage" },
    ],
  },
];

const allItems = navGroups.flatMap((g) => g.items);

const themeModes = [
  { id: "light", label: "Light", icon: Sun },
  { id: "dark", label: "Dark", icon: Moon },
  { id: "system", label: "Auto", icon: Monitor },
];

const OtoVoiceContext = createContext({ status: null, testMode: true, testModeAllowed: true, setTestMode: async () => {}, refreshStatus: () => {} });

export function useOtoVoice() {
  return useContext(OtoVoiceContext);
}

function ModeSwitch({ testMode, allowed, busy, onChange }) {
  const mode = testMode ? "test" : "live";
  return (
    <div className="ov-mode-switch" data-mode={mode} role="group" aria-label="Calling mode" title={allowed ? "Test mode: calls are free and skip wallet checks. Live mode: real billing applies." : "Test mode is disabled on this server"}>
      <span className="ov-mode-thumb" />
      <button type="button" aria-pressed={testMode} disabled={busy || !allowed} onClick={() => !testMode && onChange(true)}>
        <FlaskConical size={13} />
        Test
      </button>
      <button type="button" aria-pressed={!testMode} disabled={busy} onClick={() => testMode && onChange(false)}>
        <Zap size={13} />
        Live
      </button>
    </div>
  );
}

export default function OtoVoiceLayout({ children }) {
  const location = useLocation();
  const navigate = useNavigate();
  const { logout, user } = useAuth();
  const [status, setStatus] = useState(null);
  const [modeBusy, setModeBusy] = useState(false);
  const [theme, setTheme] = useState(() => localStorage.getItem("otovoice_theme") || "dark");
  const [resolvedTheme, setResolvedTheme] = useState(theme === "system" ? "dark" : theme);
  const [collapsed, setCollapsed] = useState(() => localStorage.getItem("otovoice_sidebar") === "collapsed");
  const [mobileOpen, setMobileOpen] = useState(false);
  const [voiceLocked, setVoiceLocked] = useState(false);
  const [recentsLocked, setRecentsLocked] = useState(false);

  const refreshStatus = useCallback(() => {
    getProviderStatus().then(setStatus).catch(() => setStatus(null));
  }, []);

  useEffect(refreshStatus, [refreshStatus]);
  useEffect(() => {
    getRecentsEligibility().then((e) => setRecentsLocked(e?.eligible === false)).catch(() => setRecentsLocked(false));
  }, [location.pathname]);
  useEffect(() => {
    API.get("/api/product-access")
      .then((res) => setVoiceLocked(res?.data?.otovoice?.active !== true))
      .catch(() => setVoiceLocked(false));
  }, [location.pathname]);
  useEffect(() => setMobileOpen(false), [location.pathname]);
  // Funnel: first_test_call for users whose first OTO Voice call was a real phone/widget/campaign call (fires once per user).
  useEffect(() => { reportFirstTestCall('app'); }, []);

  useEffect(() => {
    if (theme === "system") {
      const media = window.matchMedia("(prefers-color-scheme: dark)");
      const update = () => setResolvedTheme(media.matches ? "dark" : "light");
      update();
      media.addEventListener("change", update);
      return () => media.removeEventListener("change", update);
    }
    setResolvedTheme(theme);
    return undefined;
  }, [theme]);

  const persistTheme = (next) => {
    localStorage.setItem("otovoice_theme", next);
    setTheme(next);
  };

  const toggleCollapsed = () => {
    setCollapsed((c) => {
      localStorage.setItem("otovoice_sidebar", c ? "expanded" : "collapsed");
      return !c;
    });
  };

  const handleLogout = async () => {
    await logout();
    navigate("/login?product=otovoice", { replace: true });
  };

  const testMode = status ? status.testMode !== false : true;
  const testModeAllowed = status ? status.testModeAllowed !== false : true;

  const setTestMode = useCallback(async (enabled) => {
    setModeBusy(true);
    setStatus((s) => ({ ...(s || {}), testMode: enabled }));
    try {
      const res = await apiSetTestMode(enabled);
      setStatus((s) => ({ ...(s || {}), ...res }));
    } catch (e) {
      setStatus((s) => ({ ...(s || {}), testMode: !enabled, ...(e?.response?.data || {}) }));
    } finally {
      setModeBusy(false);
    }
  }, []);

  const current = useMemo(() => {
    const path = location.pathname.replace(/\/+$/, "") || "/otovoice";
    return allItems.find((i) => (i.end ? path === i.to : path.startsWith(i.to))) || allItems[0];
  }, [location.pathname]);

  const ctx = useMemo(() => ({ status, testMode, testModeAllowed, setTestMode, refreshStatus }), [status, testMode, testModeAllowed, setTestMode, refreshStatus]);
  const isCollapsed = collapsed && !mobileOpen;
  const ready = status?.ready === true;

  return (
    <OtoVoiceContext.Provider value={ctx}>
      <div className="otovoice-root ov-shell" data-theme={resolvedTheme}>
        {mobileOpen && <div className="ov-scrim" onClick={() => setMobileOpen(false)} />}

        <aside className="ov-sidebar" data-collapsed={isCollapsed} data-open={mobileOpen}>
          <div className="ov-sidebar-brand" style={isCollapsed ? { justifyContent: "center", padding: 0 } : undefined}>
            <NavLink to="/otovoice" className="ov-logo" title="OTODIAL · AI Voice">
              <img src={logo} alt="OTODIAL" />
            </NavLink>
            {!isCollapsed && (
              <button type="button" className="ov-icon-btn ov-desktop-only" style={{ marginLeft: "auto", width: 30, height: 30, border: 0, background: "transparent" }} onClick={toggleCollapsed} aria-label="Collapse sidebar">
                <PanelLeftClose />
              </button>
            )}
          </div>

          <nav className="ov-nav">
            {navGroups.map((group) => (
              <div key={group.label}>
                {isCollapsed ? <div style={{ height: 1, margin: "12px 8px", background: "var(--ov-border)" }} /> : <div className="ov-nav-section">{group.label}</div>}
                {group.items.map((item) => {
                  const Icon = item.icon;
                  return (
                    <NavLink
                      key={item.to}
                      to={item.to}
                      end={item.end}
                      title={isCollapsed ? item.label : undefined}
                      className={({ isActive }) => `ov-nav-link ${isActive ? "active" : ""}`}
                      style={isCollapsed ? { justifyContent: "center", padding: "11px 0" } : undefined}
                    >
                      <Icon />
                      {!isCollapsed && <span>{item.label}</span>}
                      {item.to === "/otovoice/recents" && recentsLocked && <Lock size={12} style={{ marginLeft: "auto" }} />}
                    </NavLink>
                  );
                })}
              </div>
            ))}
          </nav>

          <div className="ov-sidebar-foot">
            {isCollapsed ? (
              <>
                <button type="button" className="ov-icon-btn" style={{ margin: "0 auto" }} onClick={() => persistTheme(resolvedTheme === "dark" ? "light" : "dark")} aria-label="Toggle theme">
                  {resolvedTheme === "dark" ? <Moon /> : <Sun />}
                </button>
                <button type="button" className="ov-icon-btn" style={{ margin: "0 auto" }} onClick={toggleCollapsed} aria-label="Expand sidebar">
                  <PanelLeftOpen />
                </button>
              </>
            ) : (
              <>
                <div className="ov-segmented" style={{ width: "100%" }}>
                  {themeModes.map((mode) => {
                    const Icon = mode.icon;
                    return (
                      <button key={mode.id} type="button" aria-pressed={theme === mode.id} onClick={() => persistTheme(mode.id)}>
                        <Icon />
                        {mode.label}
                      </button>
                    );
                  })}
                </div>
                <NavLink to="/recents" className="ov-nav-link" style={{ margin: 0 }}>
                  <ArrowLeft />
                  <span>Back to OTO DIAL</span>
                </NavLink>
              </>
            )}
            {isCollapsed ? (
              <button type="button" className="ov-icon-btn" style={{ margin: "0 auto" }} onClick={handleLogout} aria-label="Log out" title="Log out">
                <LogOut />
              </button>
            ) : (
              <button type="button" className="ov-nav-link" style={{ margin: 0, width: "100%", border: 0, textAlign: "left", cursor: "pointer" }} onClick={handleLogout} title={user?.email ? `Log out of ${user.email}` : "Log out"}>
                <LogOut />
                <span>Log out</span>
              </button>
            )}
          </div>
        </aside>

        <div className="flex-1 flex flex-col min-w-0">
          <header className="ov-topbar">
            <div className="flex items-center gap-3 min-w-0">
              <button type="button" className="ov-icon-btn ov-mobile-only" onClick={() => setMobileOpen(true)} aria-label="Open menu">
                <Menu />
              </button>
              <div className="min-w-0">
                <div className="flex items-center gap-2">
                  <h1 style={{ fontSize: 17, fontWeight: 700, letterSpacing: "-0.02em", whiteSpace: "nowrap" }}>{current.title}</h1>
                  <span className={ready ? "ov-badge-live" : "ov-badge-warn"} title={ready ? "All providers configured" : "Configure providers in Connectors & AI"}>
                    <span className={`ov-dot ${ready ? "ov-dot-pulse" : ""}`} />
                    {status === null ? "Checking…" : ready ? "Ready" : "Setup needed"}
                  </span>
                </div>
                <div className="ov-text-muted ov-desktop-only" style={{ fontSize: 12.5, marginTop: 1, whiteSpace: "nowrap", overflow: "hidden", textOverflow: "ellipsis" }}>
                  {current.sub}
                </div>
              </div>
            </div>
            <div className="flex items-center gap-3 shrink-0">
              <span className="ov-text-muted ov-desktop-only" style={{ fontSize: 12 }}>
                {testMode ? "Calls are free" : "Billing active"}
              </span>
              <ModeSwitch testMode={testMode} allowed={testModeAllowed} busy={modeBusy} onChange={setTestMode} />
            </div>
          </header>

          <main className="ov-main">
            <div key={location.pathname} className="ov-main-inner ov-page">
              {voiceLocked && !["/otovoice/test-lab", "/otovoice/billing"].includes(location.pathname.replace(/\/+$/, "") || "/otovoice") && location.pathname !== "/otovoice/test-lab" ? (
                <div style={{ marginBottom: 16 }}>
                  <div className="ov-card" style={{ padding: 12, marginBottom: 12, fontSize: 13 }}>
                    <strong>OTO Voice (AI Receptionist)</strong> is billed separately from OTO DIAL (Team Phone System). Test Lab stays free.
                  </div>
                  <ProductLockCard product="otovoice" />
                </div>
              ) : children}
            </div>
          </main>
        </div>
      </div>
    </OtoVoiceContext.Provider>
  );
}

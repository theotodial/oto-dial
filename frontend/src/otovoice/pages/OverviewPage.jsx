import { useEffect, useState } from "react";
import { useNavigate } from "react-router-dom";
import {
  PhoneCall,
  Bot,
  Clock,
  Wallet,
  Play,
  Plus,
  Sparkles,
  Hash,
  ShoppingCart,
  ArrowRight,
  BookOpen,
  Megaphone,
  PlugZap,
  Check,
  Loader2,
  Activity,
  CreditCard } from "lucide-react";
import { getOverview, getPhoneNumbers, assignPhoneNumber, listAgents, releaseOtoVoiceNumber } from "../api";
import NumberTrustBadges from "../components/NumberTrustBadges";
import GetNumberPanel from "../components/GetNumberPanel";
import { PageHero, StatCard, Card, EmptyState, SkeletonRows, StatusBadge } from "../components/ui";
import { useOtoVoice } from "../OtoVoiceLayout";
import ConcurrencyMeter from "../components/ConcurrencyMeter";

const formatDuration = (seconds) => {
  const s = Math.round(Number(seconds) || 0);
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`;
};

const timeAgo = (d) => {
  if (!d) return "—";
  const diff = (Date.now() - new Date(d).getTime()) / 1000;
  if (diff < 60) return "just now";
  if (diff < 3600) return `${Math.floor(diff / 60)}m ago`;
  if (diff < 86400) return `${Math.floor(diff / 3600)}h ago`;
  return new Date(d).toLocaleDateString();
};

const MODE_LABEL = { webrtc_test: "Browser test", phone_outbound: "Outbound", phone_inbound: "Inbound", web_widget: "Website widget" };

const quickActions = [
  { to: "/otovoice/agents", icon: Plus, title: "Create an agent", text: "Start from a pro template or a blank prompt." },
  { to: "/otovoice/test-lab", icon: Play, title: "Talk to an agent", text: "Live voice test right in your browser." },
  { to: "/otovoice/knowledge", icon: BookOpen, title: "Add knowledge", text: "Upload docs, FAQs and URLs for answers." },
  { to: "/otovoice/campaigns", icon: Megaphone, title: "Launch a campaign", text: "Import leads and dial at scale." },
];

export default function OverviewPage() {
  const navigate = useNavigate();
  const { testMode, status } = useOtoVoice();
  const [overview, setOverview] = useState(null);
  const [phoneNumbers, setPhoneNumbers] = useState([]);
  const [agents, setAgents] = useState([]);
  const [loading, setLoading] = useState(true);
  const [saveStatus, setSaveStatus] = useState({});
  const [localDirection, setLocalDirection] = useState({});
  const [localAgentId, setLocalAgentId] = useState({});

  const [reloadKey, setReloadKey] = useState(0);
  const releaseNumber = async (num) => {
    if (!window.confirm(`Release ${num.phoneNumber}? The number goes back to the carrier and any monthly add-on charge stops. This cannot be undone.`)) return;
    try { await releaseOtoVoiceNumber(num.otovoice.id); setReloadKey((k) => k + 1); }
    catch { window.alert("Could not release the number. Try again in a minute."); }
  };
  useEffect(() => {
    let cancelled = false;
    Promise.allSettled([getOverview(), getPhoneNumbers(), listAgents()]).then(([ov, nums, ags]) => {
      if (cancelled) return;
      if (ov.status === "fulfilled") setOverview(ov.value);
      if (nums.status === "fulfilled") {
        const list = Array.isArray(nums.value?.numbers) ? nums.value.numbers : [];
        setPhoneNumbers(list);
        const dirs = {};
        const ids = {};
        list.forEach((n) => {
          dirs[n.phoneNumber] = n.assignment?.direction || "both";
          ids[n.phoneNumber] = n.assignment?.agentId || "";
        });
        setLocalDirection(dirs);
        setLocalAgentId(ids);
      }
      if (ags.status === "fulfilled") setAgents(Array.isArray(ags.value) ? ags.value : []);
      setLoading(false);
    });
    return () => {
      cancelled = true;
    };
  }, [reloadKey]);

  const handleSave = async (phoneNumber) => {
    setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "pending" }));
    try {
      await assignPhoneNumber({ phoneNumber, agentId: localAgentId[phoneNumber] || null, direction: localDirection[phoneNumber] || "both", enabled: true });
      setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "saved" }));
    } catch {
      setSaveStatus((prev) => ({ ...prev, [phoneNumber]: "error" }));
    }
    setTimeout(() => setSaveStatus((prev) => ({ ...prev, [phoneNumber]: null })), 2500);
  };

  const calls = Array.isArray(overview?.recentCalls) ? overview.recentCalls : [];
  const providers = Array.isArray(status?.providers) ? status.providers : [];
  const hour = new Date().getHours();
  const greeting = hour < 12 ? "Good morning" : hour < 18 ? "Good afternoon" : "Good evening";

  return (
    <div className="flex flex-col gap-6">
      <PageHero
        art="overview"
        eyebrow="AI Voice Agents"
        eyebrowIcon={Sparkles}
        title={`${greeting}. Your AI agents are standing by.`}
        subtitle="Build human-sounding voice agents, test them live, and put them on your OTO DIAL numbers for inbound and outbound calls."
        actions={
          <>
            <button type="button" className="ov-btn-primary ov-btn-lg" onClick={() => navigate("/otovoice/agents")}>
              <Plus /> New agent
            </button>
            <button type="button" className="ov-btn-secondary ov-btn-lg" onClick={() => navigate("/otovoice/test-lab")}>
              <Play /> Open Test Lab
            </button>
            <button type="button" className="ov-btn-secondary ov-btn-lg" onClick={() => navigate("/otovoice/billing")}>
              <CreditCard /> Plans &amp; Billing
            </button>
          </>
        }
      />

      <ConcurrencyMeter />

      <div className="grid grid-cols-1 sm:grid-cols-2 xl:grid-cols-4 gap-4 ov-stagger">
        <StatCard loading={loading} label="Total AI calls" value={overview?.totalCalls ?? 0} icon={PhoneCall} hint="All time" glow="#38bdf8" />
        <StatCard loading={loading} label="Minutes this month" value={overview?.minutesUsedMonth ?? 0} icon={Clock} hint="Billed per full minute (60/60)" glow="#a78bfa" />
        <StatCard loading={loading} label="Active agents" value={overview?.activeAgents ?? 0} icon={Bot} hint="Published and callable" glow="#34d399" />
        <StatCard
          loading={loading}
          label="AI wallet"
          value={Number(overview?.wallet?.balanceUsd ?? 0)}
          format={(v) => `$${v.toFixed(2)}`}
          icon={Wallet}
          hint={testMode ? "Test mode: no balance required" : "Separate from dialer credits"}
          glow="#fbbf24"
        />
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-3 gap-6">
        <div className="xl:col-span-2 grid grid-cols-1 sm:grid-cols-2 gap-4 ov-stagger">
          {quickActions.map((a) => {
            const Icon = a.icon;
            return (
              <button key={a.to} type="button" onClick={() => navigate(a.to)} className="ov-card ov-card-hover text-left group" style={{ padding: 20 }}>
                <div className="flex items-start gap-4">
                  <span className="ov-icon-tile lg">
                    <Icon />
                  </span>
                  <div className="flex-1 min-w-0">
                    <div className="flex items-center justify-between gap-2">
                      <span style={{ fontWeight: 700, fontSize: 15 }}>{a.title}</span>
                      <ArrowRight size={16} className="ov-text-muted transition-transform group-hover:translate-x-1" />
                    </div>
                    <p className="ov-text-muted" style={{ fontSize: 13, marginTop: 4, lineHeight: 1.5 }}>{a.text}</p>
                  </div>
                </div>
              </button>
            );
          })}
        </div>

        <Card
          title="System status"
          subtitle="Voice pipeline providers"
          icon={Activity}
          actions={
            <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => navigate("/otovoice/connectors")}>
              <PlugZap /> Configure
            </button>
          }
        >
          {status === null ? (
            <SkeletonRows rows={4} height={36} />
          ) : providers.length === 0 ? (
            <p className="ov-text-muted" style={{ fontSize: 13 }}>{status?.ready ? "All systems operational." : "Connect providers to go live."}</p>
          ) : (
            <ul className="flex flex-col gap-2 ov-stagger">
              {providers.slice(0, 6).map((p, i) => {
                const kind = p.status === "live" ? "live" : p.status === "mock" ? "info" : "warn";
                return (
                  <li key={p.role || i} className="ov-card-alt flex items-center justify-between gap-3" style={{ padding: "10px 12px" }}>
                    <div className="min-w-0">
                      <div style={{ fontSize: 13, fontWeight: 600 }}>{p.name || p.role}</div>
                      {p.provider && <div className="ov-text-muted ov-mono" style={{ fontSize: 11 }}>{p.provider}</div>}
                    </div>
                    <span className={`ov-badge-${kind}`}>
                      <span className={`ov-dot ${kind === "live" ? "ov-dot-pulse" : ""}`} />
                      {p.status === "live" ? (p.byok ? "BYOK" : "Live") : p.status === "mock" ? "Sandbox" : "Key missing"}
                    </span>
                  </li>
                );
              })}
            </ul>
          )}
        </Card>
      </div>

      <Card
        title="Phone numbers"
        subtitle="Buy a number for AI calls, or route your OTO DIAL numbers to AI agents"
        icon={Hash}
        actions={
          <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => navigate("/buy-number")}>
            <ShoppingCart /> Use an OTO DIAL number
          </button>
        }
      >
        <div style={{ marginBottom: 12 }}>
          <GetNumberPanel agents={agents} onChanged={() => setReloadKey((k) => k + 1)} />
        </div>
        {loading ? (
          <SkeletonRows rows={2} height={56} />
        ) : phoneNumbers.length === 0 ? (
          <EmptyState
            icon={Hash}
            title="No phone numbers yet"
            text="Buy a number on OTO DIAL and assign it to an agent to start taking AI-powered calls."
            action={
              <button type="button" className="ov-btn-primary" onClick={() => navigate("/buy-number")}>
                <ShoppingCart /> Buy your first number
              </button>
            }
          />
        ) : (
          <div className="flex flex-col gap-3 ov-stagger">
            {phoneNumbers.map((num) => {
              const st = saveStatus[num.phoneNumber];
              return (
                <div key={num.phoneNumber} className="ov-card-alt grid grid-cols-1 md:grid-cols-[1.2fr_1fr_1.4fr_auto] items-center gap-3" style={{ padding: 14 }}>
                  <div className="flex items-center gap-3 min-w-0">
                    <span className="ov-icon-tile">
                      <PhoneCall />
                    </span>
                    <div className="min-w-0">
                      <div className="ov-mono" style={{ fontWeight: 600, fontSize: 14 }}>{num.phoneNumber}</div>
                      <div className="ov-text-muted" style={{ fontSize: 12 }}>
                        {[num.friendlyName, num.region, num.country].filter(Boolean).join(" · ") || "OTO DIAL number"}
                        {num.otovoice ? ` · OTO Voice ${num.otovoice.source === "plan" ? "plan" : "add-on"} number${num.otovoice.status === "past_due" ? " (payment failed)" : ""}` : ""}
                      </div>
                      {num.otovoice && (
                        <button type="button" className="ov-btn-ghost ov-btn-sm" style={{ padding: "2px 6px", fontSize: 12 }} onClick={() => releaseNumber(num)}>Release</button>
                      )}
                      <NumberTrustBadges num={num} onSaved={() => setReloadKey((k) => k + 1)} />
                    </div>
                  </div>
                  <select className="ov-select" value={localDirection[num.phoneNumber] || "both"} onChange={(e) => setLocalDirection((p) => ({ ...p, [num.phoneNumber]: e.target.value }))}>
                    <option value="both">Inbound + outbound</option>
                    <option value="inbound">Inbound only</option>
                    <option value="outbound">Outbound only</option>
                  </select>
                  <select className="ov-select" value={localAgentId[num.phoneNumber] || ""} onChange={(e) => setLocalAgentId((p) => ({ ...p, [num.phoneNumber]: e.target.value }))}>
                    <option value="">Unassigned</option>
                    {agents.map((a) => (
                      <option key={a._id || a.id} value={a._id || a.id}>
                        {a.name || "Agent"}
                      </option>
                    ))}
                  </select>
                  <button type="button" onClick={() => handleSave(num.phoneNumber)} disabled={st === "pending"} className={st === "saved" ? "ov-btn-secondary" : st === "error" ? "ov-btn-danger" : "ov-btn-primary"} style={{ minWidth: 96 }}>
                    {st === "pending" ? <Loader2 className="ov-spin" /> : st === "saved" ? <Check /> : null}
                    {st === "saved" ? "Saved" : st === "error" ? "Retry" : "Save"}
                  </button>
                </div>
              );
            })}
          </div>
        )}
      </Card>

      <Card
        title="Recent AI calls"
        subtitle="Latest conversations handled by your agents"
        icon={PhoneCall}
        actions={
          <button type="button" className="ov-btn-ghost ov-btn-sm" onClick={() => navigate("/otovoice/calls")}>
            View all <ArrowRight />
          </button>
        }
      >
        {loading ? (
          <SkeletonRows rows={4} />
        ) : calls.length === 0 ? (
          <EmptyState
            icon={PhoneCall}
            title="No calls yet"
            text="Run your first conversation in the Test Lab. It takes less than a minute."
            action={
              <button type="button" className="ov-btn-primary" onClick={() => navigate("/otovoice/test-lab")}>
                <Play /> Start a test call
              </button>
            }
          />
        ) : (
          <div className="ov-table-wrap ov-stack-sm">
            <table className="ov-table">
              <thead>
                <tr>
                  <th>Agent</th>
                  <th>Type</th>
                  <th>Duration</th>
                  <th>Outcome</th>
                  <th>Status</th>
                  <th>When</th>
                </tr>
              </thead>
              <tbody>
                {calls.map((call, i) => (
                  <tr key={call._id || i} className="ov-row-click" onClick={() => navigate("/otovoice/calls")}>
                    <td className="ov-stack-wide" data-label="Agent" style={{ fontWeight: 600 }}>{call.agentName || "—"}</td>
                    <td data-label="Type">
                      <span className={call.mode === "webrtc_test" ? "ov-badge-info" : "ov-badge-neutral"}>{MODE_LABEL[call.mode] || call.mode || "—"}</span>
                    </td>
                    <td className="ov-mono" data-label="Duration">{formatDuration(call.rawDurationSeconds)}</td>
                    <td data-label="Outcome" style={{ textTransform: "capitalize" }}>{call.outcome ? String(call.outcome).replace(/_/g, " ") : "—"}</td>
                    <td data-label="Status">
                      <StatusBadge status={call.status} />
                    </td>
                    <td className="ov-text-muted" data-label="When">{timeAgo(call.startedAt || call.createdAt)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
    </div>
  );
}

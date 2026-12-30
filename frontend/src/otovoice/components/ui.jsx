import { useCallback, useEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, CheckCircle2, AlertCircle } from "lucide-react";
import heroOverview from "../../assets/otovoice/ov-hero-overview.jpg";
import heroAgents from "../../assets/otovoice/ov-hero-agents.jpg";
import heroKnowledge from "../../assets/otovoice/ov-hero-knowledge.jpg";
import heroCampaigns from "../../assets/otovoice/ov-hero-campaigns.jpg";
import heroTestLab from "../../assets/otovoice/ov-hero-testlab.jpg";
import heroConnectors from "../../assets/otovoice/ov-hero-connectors.jpg";
import heroCalls from "../../assets/otovoice/ov-hero-calls.jpg";
import heroBilling from "../../assets/otovoice/ov-hero-billing.jpg";

export const HERO_ART = {
  overview: heroOverview,
  agents: heroAgents,
  knowledge: heroKnowledge,
  campaigns: heroCampaigns,
  testLab: heroTestLab,
  connectors: heroConnectors,
  calls: heroCalls,
  billing: heroBilling,
};

export function PageHero({ art, eyebrow, eyebrowIcon: EyebrowIcon, title, subtitle, actions, children }) {
  return (
    <section className="ov-hero">
      {art && <div className="ov-hero-art" style={{ backgroundImage: `url(${HERO_ART[art] || art})` }} aria-hidden />}
      <div style={{ position: "relative", zIndex: 1, minWidth: 0 }}>
        {eyebrow && (
          <span className="ov-hero-eyebrow">
            {EyebrowIcon && <EyebrowIcon size={13} />}
            {eyebrow}
          </span>
        )}
        <h1 className="ov-hero-title">{title}</h1>
        {subtitle && <p className="ov-hero-sub">{subtitle}</p>}
        {children}
      </div>
      {actions && <div className="ov-hero-actions">{actions}</div>}
    </section>
  );
}

function useCountUp(target, duration = 900) {
  const [value, setValue] = useState(0);
  const fromRef = useRef(0);
  useEffect(() => {
    const end = Number(target);
    if (!Number.isFinite(end)) return undefined;
    const start = fromRef.current;
    const t0 = performance.now();
    let raf;
    const tick = (now) => {
      const p = Math.min(1, (now - t0) / duration);
      const eased = 1 - Math.pow(1 - p, 3);
      setValue(start + (end - start) * eased);
      if (p < 1) raf = requestAnimationFrame(tick);
      else fromRef.current = end;
    };
    raf = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(raf);
  }, [target, duration]);
  return value;
}

export function StatCard({ label, value, icon: Icon, hint, glow, format, loading }) {
  const numeric = typeof value === "number" && Number.isFinite(value);
  const animated = useCountUp(numeric ? value : 0);
  const display = numeric ? (format ? format(animated) : Math.round(animated).toLocaleString()) : value;
  return (
    <div className="ov-stat" style={glow ? { "--ov-stat-glow": glow } : undefined}>
      <div className="flex items-center justify-between">
        <span className="ov-stat-label">{label}</span>
        {Icon && (
          <span className="ov-icon-tile" style={glow ? { color: glow } : undefined}>
            <Icon />
          </span>
        )}
      </div>
      {loading ? <div className="ov-skeleton" style={{ height: 30, width: "55%", marginTop: 12 }} /> : <div className="ov-stat-value">{display ?? "—"}</div>}
      {hint && <div className="ov-stat-hint">{hint}</div>}
    </div>
  );
}

export function Card({ title, subtitle, icon: Icon, actions, children, className = "", bodyClassName = "", noBody, style }) {
  return (
    <section className={`ov-card ${className}`} style={style}>
      {(title || actions) && (
        <div className="ov-card-head">
          <div className="flex items-center gap-3 min-w-0">
            {Icon && (
              <span className="ov-icon-tile">
                <Icon />
              </span>
            )}
            <div className="min-w-0">
              {title && <div className="ov-card-title">{title}</div>}
              {subtitle && <div className="ov-card-sub">{subtitle}</div>}
            </div>
          </div>
          {actions && <div className="flex items-center gap-2 shrink-0">{actions}</div>}
        </div>
      )}
      {noBody ? children : <div className={`ov-card-body ${bodyClassName}`}>{children}</div>}
    </section>
  );
}

export function EmptyState({ icon: Icon, title, text, action }) {
  return (
    <div className="ov-empty">
      {Icon && (
        <span className="ov-empty-icon">
          <Icon />
        </span>
      )}
      {title && <div className="ov-empty-title">{title}</div>}
      {text && <div className="ov-empty-text">{text}</div>}
      {action && <div style={{ marginTop: 8 }}>{action}</div>}
    </div>
  );
}

export function Skeleton({ height = 14, width = "100%", style, className = "" }) {
  return <div className={`ov-skeleton ${className}`} style={{ height, width, ...style }} />;
}

export function SkeletonRows({ rows = 4, height = 44 }) {
  return (
    <div className="flex flex-col gap-2">
      {Array.from({ length: rows }).map((_, i) => (
        <Skeleton key={i} height={height} style={{ opacity: 1 - i * 0.15 }} />
      ))}
    </div>
  );
}

export function Field({ label, help, children, className = "", style }) {
  return (
    <label className={`block ${className}`} style={style}>
      {label && <span className="ov-label">{label}</span>}
      {children}
      {help && <span className="ov-help block">{help}</span>}
    </label>
  );
}

export function Switch({ checked, onChange, disabled, label }) {
  return (
    <button
      type="button"
      role="switch"
      aria-checked={Boolean(checked)}
      aria-label={label}
      disabled={disabled}
      className="ov-switch"
      onClick={() => !disabled && onChange?.(!checked)}
      style={disabled ? { opacity: 0.5, cursor: "not-allowed" } : undefined}
    />
  );
}

export function Tabs({ tabs, value, onChange, className = "" }) {
  return (
    <div className={`ov-tabs ${className}`} role="tablist">
      {tabs.map((t) => {
        const Icon = t.icon;
        return (
          <button key={t.id} type="button" role="tab" aria-selected={value === t.id} className={`ov-tab ${value === t.id ? "active" : ""}`} onClick={() => onChange(t.id)}>
            {Icon && <Icon />}
            {t.label}
            {t.count != null && <span className="ov-badge-neutral" style={{ padding: "1px 7px", fontSize: 11 }}>{t.count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * Render overlays (modals, toasts) at the OTO Voice root. Pages animate in with a transform/filter, and an ancestor
 * with an active transform becomes the containing block for position:fixed, so an in-page modal was centred in the
 * middle of the (tall) page instead of the screen: the screen blurred and the dialog was off-screen.
 */
function overlayRoot() {
  if (typeof document === "undefined") return null;
  return document.querySelector(".otovoice-root") || document.body;
}
export function OverlayPortal({ children }) {
  const target = overlayRoot();
  return target ? createPortal(children, target) : children;
}

export function Modal({ open, onClose, title, subtitle, children, actions, maxWidth = 960 }) {
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e) => e.key === "Escape" && onClose?.();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, onClose]);
  if (!open) return null;
  return (
    <OverlayPortal>
    <div className="ov-modal-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose?.()}>
      <div className="ov-modal" style={{ maxWidth }} role="dialog" aria-modal="true">
        <div className="ov-modal-head">
          <div className="min-w-0">
            <div className="ov-card-title">{title}</div>
            {subtitle && <div className="ov-card-sub">{subtitle}</div>}
          </div>
          <div className="flex items-center gap-2">
            {actions}
            <button type="button" className="ov-icon-btn" onClick={onClose} aria-label="Close">
              <X />
            </button>
          </div>
        </div>
        <div className="ov-modal-body">{children}</div>
      </div>
    </div>
    </OverlayPortal>
  );
}

export function useToasts() {
  const [toasts, setToasts] = useState([]);
  const push = useCallback((message, type = "success") => {
    const id = Math.random().toString(36).slice(2);
    setToasts((t) => [...t, { id, message, type }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 3800);
  }, []);
  const node = (
    <OverlayPortal>
    <div className="ov-toast-stack" role="status" aria-live="polite">
      {toasts.map((t) => (
        <div key={t.id} className={`ov-toast ${t.type}`}>
          {t.type === "error" ? <AlertCircle size={18} color="#ef4444" /> : <CheckCircle2 size={18} color="#10b981" />}
          <span>{t.message}</span>
        </div>
      ))}
    </div>
    </OverlayPortal>
  );
  return [push, node];
}

export function StatusBadge({ status }) {
  const s = String(status || "").toLowerCase();
  const map = {
    completed: "live", success: "live", active: "live", running: "live", answered: "live", ready: "live", connected: "live",
    failed: "danger", error: "danger", busy: "danger", "no-answer": "warn", no_answer: "warn", stopped: "danger", dnc: "danger",
    paused: "warn", pending: "warn", queued: "warn", ringing: "info", "in-progress": "info", in_progress: "info", draft: "neutral",
  };
  const kind = map[s] || "neutral";
  return (
    <span className={`ov-badge-${kind}`}>
      <span className="ov-dot" />
      {status ? String(status).replace(/_/g, " ") : "unknown"}
    </span>
  );
}

export function errMsg(e, fallback = "Something went wrong") {
  return e?.response?.data?.error || e?.response?.data?.message || e?.message || fallback;
}

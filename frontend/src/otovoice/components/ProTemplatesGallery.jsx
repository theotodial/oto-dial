import { useState, useEffect } from 'react';
import { Sparkles, ChevronDown, Loader2, Workflow, Mic2, ArrowRight, CalendarCheck, Headphones, PhoneOutgoing, Stethoscope, Home, ShoppingBag, ShieldCheck, Truck, BedDouble, Landmark, Receipt, Split } from 'lucide-react';
import { listProTemplates, cloneProTemplate } from '../api';
import { Skeleton } from './ui';

const CATEGORY_ICONS = [
  [/collect|debt/i, Receipt],
  [/insurance/i, ShieldCheck],
  [/logistic|deliver|shipment/i, Truck],
  [/travel|hotel|hospitality/i, BedDouble],
  [/financ|loan|lend/i, Landmark],
  [/ivr|router/i, Split],
  [/appoint|book|schedul/i, CalendarCheck],
  [/support|service|help/i, Headphones],
  [/sales|outbound|lead/i, PhoneOutgoing],
  [/health|clinic|medical|dental/i, Stethoscope],
  [/real|estate|property/i, Home],
  [/retail|commerce|order|shop/i, ShoppingBag],
];
const GLOWS = ['#17A2B8', '#7C5CFF', '#10b981', '#f59e0b', '#ec4899', '#3b82f6'];

const iconFor = (t) => {
  const hay = `${t.category ?? ''} ${t.name ?? ''}`;
  return CATEGORY_ICONS.find(([re]) => re.test(hay))?.[1] || Sparkles;
};

export default function ProTemplatesGallery({ onCloned, onUseTemplate }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cloning, setCloning] = useState(null);
  const [open, setOpen] = useState(() => localStorage.getItem('otovoice_templates_open') !== '0');

  useEffect(() => {
    listProTemplates()
      .then((t) => setTemplates(Array.isArray(t) ? t : []))
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  useEffect(() => {
    localStorage.setItem('otovoice_templates_open', open ? '1' : '0');
  }, [open]);

  const handleClone = async (t) => {
    if (onUseTemplate) {
      onUseTemplate(t);
      return;
    }
    setCloning(t.id);
    try {
      const createdAgent = await cloneProTemplate(t.id);
      onCloned?.(createdAgent);
    } finally {
      setCloning(null);
    }
  };

  return (
    <section className="ov-card">
      <button
        type="button"
        className="ov-card-head w-full text-left"
        style={{ background: 'none', border: 0, cursor: 'pointer', color: 'inherit', borderBottom: open ? undefined : 0 }}
        onClick={() => setOpen((o) => !o)}
        aria-expanded={open}
      >
        <div className="flex items-center gap-3 min-w-0">
          <span className="ov-icon-tile" style={{ background: 'var(--ov-brand-gradient)', color: '#fff', borderColor: 'transparent' }}>
            <Sparkles />
          </span>
          <div className="min-w-0">
            <div className="ov-card-title">Pro templates</div>
            <div className="ov-card-sub">Production-ready agents you can clone in one click</div>
          </div>
        </div>
        <div className="flex items-center gap-2 shrink-0">
          {!loading && <span className="ov-badge-neutral">{templates.length}</span>}
          <ChevronDown size={18} className="ov-text-muted" style={{ transform: open ? 'rotate(180deg)' : 'none', transition: 'transform .25s' }} />
        </div>
      </button>

      {open && (
        <div className="ov-card-body">
          <div className="grid gap-4 ov-stagger" style={{ gridTemplateColumns: 'repeat(auto-fill, minmax(260px, 1fr))' }}>
            {loading
              ? [0, 1, 2].map((i) => <Skeleton key={i} height={190} style={{ borderRadius: 16 }} />)
              : templates.length === 0
                ? <div className="ov-text-muted" style={{ gridColumn: '1 / -1', fontSize: 14 }}>No templates available.</div>
                : templates.map((t, i) => {
                    const Icon = iconFor(t);
                    const glow = GLOWS[i % GLOWS.length];
                    return (
                      <div key={t.id} className="ov-card-alt ov-card-hover flex flex-col gap-3" style={{ padding: 16, position: 'relative', overflow: 'hidden' }}>
                        <div aria-hidden style={{ position: 'absolute', top: -40, right: -40, width: 120, height: 120, borderRadius: '50%', background: glow, opacity: 0.14, filter: 'blur(24px)' }} />
                        <div className="flex items-center gap-3">
                          <span className="ov-icon-tile" style={{ color: glow, background: `color-mix(in srgb, ${glow} 14%, transparent)`, borderColor: `color-mix(in srgb, ${glow} 30%, transparent)` }}>
                            <Icon />
                          </span>
                          <span style={{ fontSize: 11, textTransform: 'uppercase', letterSpacing: '0.08em', fontWeight: 700, color: glow }}>{t.category ?? 'Template'}</span>
                        </div>
                        <div>
                          <div style={{ fontWeight: 650, fontSize: 15.5 }}>{t.name}</div>
                          <p className="ov-text-muted" style={{ margin: '6px 0 0', fontSize: 13, lineHeight: 1.5 }}>{t.summary ?? ''}</p>
                        </div>
                        <div className="flex flex-wrap gap-2" style={{ marginTop: 'auto' }}>
                          {t.flowSteps?.length > 0 && <span className="ov-badge-neutral"><Workflow size={11} /> {t.flowSteps.length} steps</span>}
                          {t.badge && <span className="ov-badge-info">{t.badge}</span>}
                          <span className="ov-badge-neutral"><Mic2 size={11} /> {t.voiceLabel ?? 'Default voice'}</span>
                          {t.faqs?.length > 0 && <span className="ov-badge-neutral">{t.faqs.length} built-in FAQs</span>}
                          {t.selfLearning?.enabled && <span className="ov-badge-info">Self-learning</span>}
                        </div>
                        <button type="button" className="ov-btn-secondary w-full" onClick={() => handleClone(t)} disabled={cloning === t.id}>
                          {cloning === t.id ? <><Loader2 className="ov-spin" /> Cloning…</> : <>Use This Template <ArrowRight /></>}
                        </button>
                      </div>
                    );
                  })}
          </div>
        </div>
      )}
    </section>
  );
}

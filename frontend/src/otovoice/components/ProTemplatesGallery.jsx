import { useState, useEffect } from 'react';
import { Sparkles, Copy } from 'lucide-react';
import { listProTemplates, cloneProTemplate } from '../api';

export default function ProTemplatesGallery({ onCloned }) {
  const [templates, setTemplates] = useState([]);
  const [loading, setLoading] = useState(true);
  const [cloning, setCloning] = useState(null);
  const [open, setOpen] = useState(true);

  useEffect(() => {
    listProTemplates()
      .then(setTemplates)
      .catch(console.error)
      .finally(() => setLoading(false));
  }, []);

  const handleClone = async (t) => {
    setCloning(t.id);
    try {
      const createdAgent = await cloneProTemplate(t.id);
      onCloned?.(createdAgent);
    } finally {
      setCloning(null);
    }
  };

  return (
    <section className="ov-card" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--ov-space-4)' }}>
      <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ov-space-2)', justifyContent: 'space-between' }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ov-space-2)' }}>
          <Sparkles size={18} />
          <span style={{ fontWeight: 600 }}>Pro Templates Gallery — 1-Click Start</span>
        </div>
        <button type="button" className="ov-btn-ghost" onClick={() => setOpen(!open)} style={{ padding: 'var(--ov-space-1) var(--ov-space-2)', fontSize: '0.875rem' }}>
          {open ? 'Collapse' : 'Expand'}
        </button>
      </div>

      {open && (
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(300px, 1fr))', gap: 'var(--ov-space-4)' }}>
          {loading ? (
            <div style={{ gridColumn: '1 / -1', color: 'var(--ov-text-muted)' }}>Loading templates…</div>
          ) : templates.length === 0 ? (
            <div style={{ gridColumn: '1 / -1', color: 'var(--ov-text-muted)' }}>No templates available.</div>
          ) : (
            templates.map((t) => (
              <div key={t.id} className="ov-card" style={{ display: 'flex', flexDirection: 'column', gap: 'var(--ov-space-2)', padding: 'var(--ov-space-3)' }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 'var(--ov-space-2)' }}>
                  <span style={{ fontSize: '0.75rem', textTransform: 'uppercase', letterSpacing: '0.05em', color: 'var(--ov-primary)', fontWeight: 600 }}>
                    {t.category ?? 'Template'}
                  </span>
                  <span style={{ marginLeft: 'auto', fontSize: '0.75rem', color: 'var(--ov-text-muted)' }}>
                    {t.flowSteps?.length ?? 0} steps
                  </span>
                </div>
                <h3 style={{ margin: 0, fontSize: '1rem', color: 'var(--ov-text)' }}>{t.name}</h3>
                <p style={{ margin: 0, fontSize: '0.875rem', color: 'var(--ov-text-muted)', lineHeight: 1.4 }}>
                  {t.summary ?? ''}
                </p>
                <div style={{ marginTop: 'auto', display: 'flex', alignItems: 'center', gap: 'var(--ov-space-2)', fontSize: '0.8rem', color: 'var(--ov-text-muted)' }}>
                  <span>Voice: {t.voiceLabel ?? 'Default'}</span>
                </div>
                <button
                  type="button"
                  className="ov-btn-primary"
                  onClick={() => handleClone(t)}
                  disabled={cloning === t.id}
                  style={{ marginTop: 'var(--ov-space-2)', width: '100%', padding: 'var(--ov-space-2) var(--ov-space-3)' }}
                >
                  {cloning === t.id ? 'Cloning…' : 'Use This Template'}
                </button>
              </div>
            ))
          )}
        </div>
      )}
    </section>
  );
}

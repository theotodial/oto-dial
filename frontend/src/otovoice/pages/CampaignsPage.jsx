import { useState, useEffect, useCallback, useRef } from 'react';
import {
  Plus, Trash2, Play, Pause, StopCircle, RefreshCw, Download,
  FileText, Upload, Phone, Mail, Clock, User, CheckCircle, XCircle, AlertTriangle,
} from 'lucide-react';
import {
  listAgents, listCampaigns, createCampaign, getCampaign, deleteCampaign,
  importCampaignLeads, startCampaign, pauseCampaign, resumeCampaign, stopCampaign,
  markPhoneDnc, getCampaignExportUrl,
} from '../api';

const STATUS_COLORS = {
  draft: '#6b7280',
  running: '#10b981',
  paused: '#f59e0b',
  stopped: '#ef4444',
  completed: '#6366f1',
};

const STAT_KEYS = {
  Queued: 'queued',
  Calling: 'calling',
  Completed: 'completed',
  Booked: 'booked',
  Voicemail: 'voicemail',
  'No Answer': 'no_answer',
  Failed: 'failed',
  DNC: 'dnc',
};

const S = {
  page: { display: 'flex', gap: '16px', padding: '16px' },
  aside: { width: '320px', flexShrink: 0 },
  card: { padding: '16px', display: 'flex', flexDirection: 'column', gap: '12px' },
  formGroup: { display: 'flex', flexDirection: 'column', gap: '6px' },
  label: { fontSize: '12px', fontWeight: 600, color: '#374151' },
  listItem: { display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 0', borderBottom: '1px solid #e5e7eb' },
  badge: (status) => ({
    background: STATUS_COLORS[status] || '#9ca3af',
    color: '#fff',
    fontSize: '11px',
    fontWeight: 600,
    textTransform: 'uppercase',
    padding: '2px 8px',
    borderRadius: '4px',
  }),
  statPill: { flex: 1, minWidth: '90px', padding: '8px 12px', background: '#f3f4f6', borderRadius: '6px', textAlign: 'center' },
  statLabel: { fontSize: '11px', color: '#6b7280' },
  statValue: { fontWeight: 600, fontSize: '14px' },
  tableCell: { padding: '8px' },
  tableHead: { padding: '8px', fontSize: '11px', color: '#6b7280', textAlign: 'left' },
  dangerText: { color: '#dc2626' },
};

export default function CampaignsPage() {
  const [campaigns, setCampaigns] = useState([]);
  const [agents, setAgents] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [campaign, setCampaign] = useState(null);
  const [leads, setLeads] = useState([]);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState(null);
  const pollRef = useRef(null);

  const [form, setForm] = useState({
    name: '',
    agentId: '',
    startTime: '08:30',
    endTime: '19:30',
    maxConcurrency: '1',
    maxAttempts: '2',
    delayMinutes: '240',
    simulateMode: true,
  });

  const [importFile, setImportFile] = useState(null);
  const [importText, setImportText] = useState('');
  const [mapping, setMapping] = useState({ phone: '', firstName: '', company: '', email: '', timezone: '' });
  const [importResult, setImportResult] = useState(null);
  const [statusFilter, setStatusFilter] = useState('all');

  const loadData = useCallback(async () => {
    try {
      setLoading(true);
      const [camps, ags] = await Promise.all([listCampaigns(), listAgents()]);
      setCampaigns(camps);
      setAgents(ags);
      if (camps.length && !selectedId) setSelectedId(camps[0].id);
    } catch (e) {
      setError(e.message);
    } finally {
      setLoading(false);
    }
  }, [selectedId]);

  useEffect(() => {
    loadData();
  }, [loadData]);

  useEffect(() => {
    if (!selectedId) return;

    const fetchCampaign = async () => {
      const c = await getCampaign(selectedId);
      setCampaign(c);
      setLeads(c.leads || []);
    };

    fetchCampaign();

    if (campaign?.status === 'running') {
      pollRef.current = setInterval(fetchCampaign, 4000);
    } else {
      if (pollRef.current) clearInterval(pollRef.current);
    }

    return () => {
      if (pollRef.current) clearInterval(pollRef.current);
    };
  }, [selectedId, campaign?.status]);

  const handleCreate = async (e) => {
    e.preventDefault();
    try {
      await createCampaign({
        ...form,
        maxConcurrency: Number(form.maxConcurrency),
        maxAttempts: Number(form.maxAttempts),
        delayMinutes: Number(form.delayMinutes),
      });
      setForm({ ...form, name: '' });
      await loadData();
    } catch (e) {
      setError(e.message);
    }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this campaign?')) return;
    try {
      await deleteCampaign(id);
      await loadData();
      if (selectedId === id) setSelectedId(null);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleControl = async (action) => {
    try {
      if (action === 'start') await startCampaign(selectedId);
      else if (action === 'pause') await pauseCampaign(selectedId);
      else if (action === 'resume') await resumeCampaign(selectedId);
      else if (action === 'stop') await stopCampaign(selectedId);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleRefresh = async () => {
    if (!selectedId) return;
    try {
      const c = await getCampaign(selectedId);
      setCampaign(c);
      setLeads(c.leads || []);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleExport = () => {
    const url = getCampaignExportUrl(selectedId);
    window.open(url, '_blank');
  };

  const handleImport = async (e) => {
    e.preventDefault();
    let csvContent = importText;
    if (importFile) {
      csvContent = await new Promise((resolve, reject) => {
        const reader = new FileReader();
        reader.onload = () => resolve(reader.result);
        reader.onerror = reject;
        reader.readAsText(importFile);
      });
    }
    try {
      const result = await importCampaignLeads(selectedId, { csv: csvContent, mapping });
      setImportResult(result);
      const c = await getCampaign(selectedId);
      setCampaign(c);
      setLeads(c.leads || []);
    } catch (e) {
      setError(e.message);
    }
  };

  const handleMarkDnc = async (phone) => {
    if (!window.confirm(`Mark ${phone} as DNC?`)) return;
    try {
      await markPhoneDnc(selectedId, phone);
      const c = await getCampaign(selectedId);
      setCampaign(c);
      setLeads(c.leads || []);
    } catch (e) {
      setError(e.message);
    }
  };

  return (
    <div style={S.page}>
      <aside style={S.aside}>
        <form onSubmit={handleCreate} className="ov-card" style={S.card}>
          <h3 style={{ margin: 0, fontSize: '16px' }}>New Campaign</h3>
          <div style={S.formGroup}>
            <label style={S.label}>Name</label>
            <input
              className="ov-input"
              value={form.name}
              onChange={(e) => setForm({ ...form, name: e.target.value })}
            />
          </div>
          <div style={S.formGroup}>
            <label style={S.label}>Agent</label>
            <select className="ov-select" value={form.agentId} onChange={(e) => setForm({ ...form, agentId: e.target.value })}>
              <option value="">Select agent</option>
              {agents.map((a) => (
                <option key={a.id} value={a.id}>{a.name}</option>
              ))}
            </select>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
            <div style={S.formGroup}>
              <label style={S.label}>Start time</label>
              <input className="ov-input" type="time" value={form.startTime} onChange={(e) => setForm({ ...form, startTime: e.target.value })} />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>End time</label>
              <input className="ov-input" type="time" value={form.endTime} onChange={(e) => setForm({ ...form, endTime: e.target.value })} />
            </div>
          </div>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '12px' }}>
            <div style={S.formGroup}>
              <label style={S.label}>Max concurrency</label>
              <select className="ov-select" value={form.maxConcurrency} onChange={(e) => setForm({ ...form, maxConcurrency: e.target.value })}>
                <option value="1">1</option>
                <option value="2">2</option>
              </select>
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Max attempts</label>
              <input className="ov-input" type="number" value={form.maxAttempts} onChange={(e) => setForm({ ...form, maxAttempts: e.target.value })} />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>Delay (min)</label>
              <input className="ov-input" type="number" value={form.delayMinutes} onChange={(e) => setForm({ ...form, delayMinutes: e.target.value })} />
            </div>
            <div style={S.formGroup}>
              <label style={S.label}>&nbsp;</label>
              <label style={{ display: 'flex', alignItems: 'center', gap: '6px', fontSize: '13px', cursor: 'pointer' }}>
                <input type="checkbox" checked={form.simulateMode} onChange={(e) => setForm({ ...form, simulateMode: e.target.checked })} />
                Simulation / Test Mode
              </label>
            </div>
          </div>
          <button className="ov-btn-primary" type="submit">
            <Plus size={16} /> Create Campaign
          </button>
        </form>

        <div className="ov-card" style={{ marginTop: '16px', ...S.card }}>
          <h3 style={{ margin: 0, fontSize: '16px' }}>Campaigns</h3>
          {campaigns.map((c) => (
            <div key={c.id} style={S.listItem} onClick={() => setSelectedId(c.id)}>
              <div style={{ cursor: 'pointer' }}>
                <div style={{ fontWeight: 600 }}>{c.name}</div>
                <div style={{ fontSize: '12px', color: '#6b7280' }}>{c.totalLeads} leads · {c.completedCount} completed</div>
              </div>
              <span style={S.badge(c.status)} className="ov-badge">{c.status}</span>
              <button className="ov-btn-ghost" onClick={(e) => { e.stopPropagation(); handleDelete(c.id); }}>
                <Trash2 size={16} />
              </button>
            </div>
          ))}
        </div>
      </aside>

      <main style={{ flex: 1, minWidth: 0 }}>
        {!selectedId ? (
          <div className="ov-card" style={{ padding: '24px', textAlign: 'center', color: '#6b7280' }}>
            Select a campaign to manage leads and controls.
          </div>
        ) : (
          <>
            <div className="ov-card" style={{ padding: '16px', display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: '12px', flexWrap: 'wrap' }}>
              <div>
                <h2 style={{ margin: 0, fontSize: '20px' }}>{campaign?.name}</h2>
                <span style={S.badge(campaign.status)} className="ov-badge">{campaign.status}</span>
              </div>
              <div style={{ display: 'flex', gap: '8px' }}>
                {campaign.status === 'draft' && (
                  <button className="ov-btn-primary" onClick={() => handleControl('start')}>
                    <Play size={16} /> Start
                  </button>
                )}
                {campaign.status === 'running' && (
                  <>
                    <button className="ov-btn-ghost" onClick={() => handleControl('pause')}>
                      <Pause size={16} /> Pause
                    </button>
                    <button className="ov-btn-ghost" style={S.dangerText} onClick={() => handleControl('stop')}>
                      <StopCircle size={16} /> Emergency Stop
                    </button>
                  </>
                )}
                {campaign.status === 'paused' && (
                  <>
                    <button className="ov-btn-ghost" onClick={() => handleControl('resume')}>
                      <Play size={16} /> Resume
                    </button>
                    <button className="ov-btn-ghost" style={S.dangerText} onClick={() => handleControl('stop')}>
                      <StopCircle size={16} /> Emergency Stop
                    </button>
                  </>
                )}
                <button className="ov-btn-ghost" onClick={handleRefresh} title="Refresh">
                  <RefreshCw size={16} />
                </button>
                <button className="ov-btn-ghost" onClick={handleExport} title="Export CSV">
                  <Download size={16} />
                </button>
              </div>
            </div>

            <div className="ov-card" style={{ marginTop: '16px', padding: '16px', display: 'flex', gap: '8px', flexWrap: 'wrap' }}>
              {Object.entries(STAT_KEYS).map(([label, key]) => (
                <div key={label} style={S.statPill}>
                  <div style={S.statLabel}>{label}</div>
                  <div style={S.statValue}>{campaign?.stats?.[key] ?? 0}</div>
                </div>
              ))}
            </div>

            <form onSubmit={handleImport} className="ov-card" style={{ marginTop: '16px', ...S.card }}>
              <h3 style={{ margin: 0, fontSize: '16px' }}>Import Leads (CSV)</h3>
              <div style={S.formGroup}>
                <label style={S.label}>Upload CSV file</label>
                <input className="ov-input" type="file" accept=".csv" onChange={(e) => setImportFile(e.target.files?.[0])} />
              </div>
              <div style={S.formGroup}>
                <label style={S.label}>Or paste CSV text</label>
                <textarea className="ov-input" value={importText} onChange={(e) => setImportText(e.target.value)} placeholder="Paste CSV content here..." rows={4} />
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(120px, 1fr))', gap: '8px' }}>
                {['phone', 'firstName', 'company', 'email', 'timezone'].map((field) => (
                  <div key={field} style={S.formGroup}>
                    <label style={S.label}>{field} column</label>
                    <input className="ov-input" value={mapping[field]} onChange={(e) => setMapping({ ...mapping, [field]: e.target.value })} />
                  </div>
                ))}
              </div>
              <button className="ov-btn-primary" type="submit">
                <Upload size={16} /> Import Leads
              </button>
              {importResult && (
                <div style={{ marginTop: '8px', fontSize: '13px', color: '#10b981' }}>
                  Imported: {importResult.imported} &middot; Duplicates removed: {importResult.duplicatesRemoved} &middot; Skipped invalid: {importResult.skippedInvalid} &middot; DNC skipped: {importResult.dncSkipped}
                </div>
              )}
            </form>

            <div className="ov-card" style={{ marginTop: '16px', ...S.card }}>
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '12px' }}>
                <h3 style={{ margin: 0, fontSize: '16px' }}>Leads</h3>
                <select className="ov-select" value={statusFilter} onChange={(e) => setStatusFilter(e.target.value)}>
                  <option value="all">All statuses</option>
                  {['queued', 'calling', 'completed', 'booked', 'voicemail', 'no_answer', 'busy', 'failed', 'dnc'].map((s) => (
                    <option key={s} value={s}>{s}</option>
                  ))}
                </select>
              </div>
              <table style={{ width: '100%', borderCollapse: 'collapse' }}>
                <thead>
                  <tr style={{ textAlign: 'left', borderBottom: '1px solid #e5e7eb' }}>
                    <th style={S.tableHead}>Phone</th>
                    <th style={S.tableHead}>Name</th>
                    <th style={S.tableHead}>Company</th>
                    <th style={S.tableHead}>Timezone</th>
                    <th style={S.tableHead}>Status</th>
                    <th style={S.tableHead}>Attempts</th>
                    <th style={S.tableHead}>Outcome</th>
                    <th style={S.tableHead}>Action</th>
                  </tr>
                </thead>
                <tbody>
                  {leads
                    .filter((l) => statusFilter === 'all' || l.status === statusFilter)
                    .map((l) => (
                      <tr key={l.phone} style={{ borderBottom: '1px solid #f3f4f6' }}>
                        <td style={S.tableCell}>{l.phone}</td>
                        <td style={S.tableCell}>{l.firstName} {l.lastName}</td>
                        <td style={S.tableCell}>{l.company}</td>
                        <td style={S.tableCell}>{l.timezone}</td>
                        <td style={S.tableCell}>
                          <span style={S.badge(l.status)} className="ov-badge">{l.status}</span>
                        </td>
                        <td style={S.tableCell}>{l.attempts}</td>
                        <td style={S.tableCell}>{l.outcome || '-'}</td>
                        <td style={S.tableCell}>
                          <button className="ov-btn-ghost" onClick={() => handleMarkDnc(l.phone)}>
                            <AlertTriangle size={14} /> Mark DNC
                          </button>
                        </td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </>
        )}
      </main>
    </div>
  );
}

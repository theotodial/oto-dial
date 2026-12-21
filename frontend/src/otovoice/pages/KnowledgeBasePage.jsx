import { useState, useEffect } from 'react';
import {
  Plus, Trash2, Upload, Type, MessageCircle, Link, RefreshCw, Search
} from 'lucide-react';
import {
  listKnowledgeBases,
  createKnowledgeBase,
  getKnowledgeBase,
  deleteKnowledgeBase,
  uploadKnowledgeFile,
  addKnowledgeText,
  addKnowledgeUrl,
  syncKnowledgeBase,
  searchKnowledgeBase,
} from '../api';

export default function KnowledgeBasePage() {
  const [kbs, setKbs] = useState([]);
  const [selectedId, setSelectedId] = useState(null);
  const [kb, setKb] = useState(null);
  const [loading, setLoading] = useState(false);

  const [kbName, setKbName] = useState('');
  const [kbDesc, setKbDesc] = useState('');

  const [tab, setTab] = useState('upload');

  const [file, setFile] = useState(null);
  const [uploadTitle, setUploadTitle] = useState('');

  const [textTitle, setTextTitle] = useState('');
  const [textType, setTextType] = useState('txt');
  const [textContent, setTextContent] = useState('');

  const [faqTitle, setFaqTitle] = useState('');
  const [pairs, setPairs] = useState([{ q: '', a: '' }]);

  const [url, setUrl] = useState('');
  const [urlTitle, setUrlTitle] = useState('');

  const [query, setQuery] = useState('');
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const loadKbs = async () => {
    setLoading(true);
    try {
      const data = await listKnowledgeBases();
      setKbs(Array.isArray(data) ? data : data.knowledgeBases ?? []);
    } finally { setLoading(false); }
  };

  useEffect(() => { loadKbs(); }, []);

  useEffect(() => {
    if (!selectedId) return;
    (async () => {
      setLoading(true);
      try { const res = await getKnowledgeBase(selectedId); setKb(res?.kb || res); }
      finally { setLoading(false); }
    })();
  }, [selectedId]);

  const refreshKb = async () => {
    if (!selectedId) return;
    const res = await getKnowledgeBase(selectedId); setKb(res?.kb || res);
  };

  const handleCreate = async (e) => {
    e.preventDefault();
    if (!kbName.trim()) return;
    setLoading(true);
    try {
      await createKnowledgeBase({ name: kbName, description: kbDesc });
      setKbName(''); setKbDesc('');
      await loadKbs();
    } finally { setLoading(false); }
  };

  const handleDelete = async (id) => {
    if (!window.confirm('Delete this knowledge base?')) return;
    setLoading(true);
    try {
      await deleteKnowledgeBase(id);
      if (selectedId === id) setSelectedId(null);
      await loadKbs();
    } finally { setLoading(false); }
  };

  const addPair = () => setPairs([...pairs, { q: '', a: '' }]);
  const removePair = (i) => setPairs(pairs.filter((_, idx) => idx !== i));

  const handleUpload = async (e) => {
    e.preventDefault();
    if (!file || !selectedId) return;
    setLoading(true);
    try {
      const fd = new FormData();
      fd.append('file', file);
      fd.append('title', uploadTitle || file.name);
      await uploadKnowledgeFile(selectedId, fd);
      setFile(null); setUploadTitle('');
      await refreshKb();
    } finally { setLoading(false); }
  };

  const handleAddText = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    setLoading(true);
    try {
      await addKnowledgeText(selectedId, { title: textTitle, type: textType, content: textContent });
      setTextTitle(''); setTextContent('');
      await refreshKb();
    } finally { setLoading(false); }
  };

  const handleSaveFaqs = async (e) => {
    e.preventDefault();
    if (!selectedId) return;
    setLoading(true);
    try {
      await addKnowledgeText(selectedId, {
        title: faqTitle,
        type: 'md',
        content: pairs.map(p => `Q: ${p.q}\nA: ${p.a}`).join('\n\n'),
      });
      setFaqTitle(''); setPairs([{ q: '', a: '' }]);
      await refreshKb();
    } finally { setLoading(false); }
  };

  const handleAddUrl = async (e) => {
    e.preventDefault();
    if (!selectedId || !url) return;
    setLoading(true);
    try {
      await addKnowledgeUrl(selectedId, { url, title: urlTitle });
      setUrl(''); setUrlTitle('');
      await refreshKb();
    } finally { setLoading(false); }
  };

  const handleSync = async () => {
    if (!selectedId) return;
    setLoading(true);
    try { await syncKnowledgeBase(selectedId); await refreshKb(); }
    finally { setLoading(false); }
  };

  const handleSearch = async (e) => {
    e.preventDefault();
    if (!selectedId || !query.trim()) return;
    setSearching(true);
    try {
      const data = await searchKnowledgeBase(selectedId, query);
      setResults(Array.isArray(data) ? data : data.results ?? []);
    } finally { setSearching(false); }
  };

  const sources = kb?.sources ?? [];
  const totalChunks = kb?.chunkCount ?? sources.reduce((s, src) => s + (src.chunkCount ?? 0), 0);

  return (
    <div style={{ display: 'flex', height: '100vh', overflow: 'hidden' }}>
      <div style={{ width: 300, borderRight: '1px solid var(--ov-border)', background: 'var(--ov-surface)', display: 'flex', flexDirection: 'column' }}>
        <div className="ov-card" style={{ padding: 16, margin: 16 }}>
          <h3 style={{ margin: '0 0 12px 0', color: 'var(--ov-text)', fontSize: 14 }}>Create Knowledge Base</h3>
          <form onSubmit={handleCreate} style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
            <input className="ov-input" placeholder="Name" value={kbName} onChange={e => setKbName(e.target.value)} />
            <input className="ov-input" placeholder="Description" value={kbDesc} onChange={e => setKbDesc(e.target.value)} />
            <button className="ov-btn-primary" disabled={loading}>{loading ? 'Creating...' : 'Create'}</button>
          </form>
        </div>
        <div className="ov-card" style={{ padding: 16, margin: 16, flex: 1, overflowY: 'auto' }}>
          <h3 style={{ margin: '0 0 12px 0', color: 'var(--ov-text)', fontSize: 14 }}>Knowledge Bases</h3>
          {loading ? (
            <div style={{ color: 'var(--ov-text-muted)' }}>Loading...</div>
          ) : (
            <ul style={{ listStyle: 'none', padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              {kbs.map(k => (
                <li key={k._id || k.id} style={{ border: '1px solid var(--ov-border)', borderRadius: 6, padding: 10, background: 'var(--ov-surface-alt)', cursor: 'pointer', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }} onClick={() => setSelectedId(k._id || k.id)}>
                  <div>
                    <div style={{ fontWeight: 600, color: 'var(--ov-text)' }}>{k.name}</div>
                    <div style={{ fontSize: 12, color: 'var(--ov-text-soft)' }}>{k.sources?.length ?? 0} sources · {k.chunkCount ?? 0} chunks</div>
                  </div>
                  <button onClick={(e) => { e.stopPropagation(); handleDelete(k._id || k.id); }} className="ov-btn-ghost" style={{ color: 'var(--ov-danger-text)', padding: 4, fontSize: 12 }}>
                    <Trash2 size={14} />
                  </button>
                </li>
              ))}
              {kbs.length === 0 && <div style={{ fontSize: 12, color: 'var(--ov-text-muted)' }}>No knowledge bases</div>}
            </ul>
          )}
        </div>
      </div>

      <div style={{ flex: 1, background: 'var(--ov-surface)', overflowY: 'auto', padding: 24 }}>
        {!selectedId ? (
          <div style={{ color: 'var(--ov-text-soft)', textAlign: 'center', marginTop: 40 }}>Select a knowledge base to manage sources</div>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: 20 }}>
              <div>
                <h1 style={{ margin: 0, color: 'var(--ov-text)', fontSize: 20 }}>{kb?.name}</h1>
                <p style={{ margin: '4px 0 0', color: 'var(--ov-text-soft)', fontSize: 13 }}>{totalChunks} total chunks</p>
              </div>
              <button className="ov-btn-primary" onClick={handleSync} disabled={loading}>
                <RefreshCw size={16} style={{ marginRight: 6 }} /> Re-sync URLs
              </button>
            </div>

            <div style={{ display: 'flex', gap: 8, marginBottom: 16, borderBottom: '1px solid var(--ov-border)', paddingBottom: 10 }}>
              {['upload', 'text', 'faq', 'url'].map(t => (
                <button key={t} onClick={() => setTab(t)} className={tab === t ? 'ov-btn-primary' : 'ov-btn-ghost'} style={{ fontSize: 13, padding: '6px 12px' }}>
                  {t === 'upload' && <><Upload size={14} style={{ marginRight: 6 }} />Upload File</>}
                  {t === 'text' && <><Type size={14} style={{ marginRight: 6 }} />Paste Text/MD</>}
                  {t === 'faq' && <><MessageCircle size={14} style={{ marginRight: 6 }} />FAQ Q&A</>}
                  {t === 'url' && <><Link size={14} style={{ marginRight: 6 }} />Website URL</>}
                </button>
              ))}
            </div>

            <div className="ov-card" style={{ padding: 16, marginBottom: 20 }}>
              {tab === 'upload' && (
                <form onSubmit={handleUpload} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <label style={{ fontSize: 12, color: 'var(--ov-text-soft)' }}>File (.pdf, .txt, .md)</label>
                  <input type="file" onChange={e => setFile(e.target.files?.[0] ?? null)} />
                  <input className="ov-input" placeholder="Title (optional)" value={uploadTitle} onChange={e => setUploadTitle(e.target.value)} />
                  <button className="ov-btn-primary" disabled={loading || !file}>{loading ? 'Uploading...' : 'Upload & Index'}</button>
                </form>
              )}
              {tab === 'text' && (
                <form onSubmit={handleAddText} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <input className="ov-input" placeholder="Title" value={textTitle} onChange={e => setTextTitle(e.target.value)} />
                  <select className="ov-select" value={textType} onChange={e => setTextType(e.target.value)} style={{ padding: 8 }}>
                    <option value="txt">Text</option>
                    <option value="md">Markdown</option>
                  </select>
                  <textarea className="ov-input" placeholder="Paste content..." value={textContent} onChange={e => setTextContent(e.target.value)} rows={6} style={{ fontFamily: 'monospace', fontSize: 13 }} />
                  <button className="ov-btn-primary" disabled={loading}>{loading ? 'Adding...' : 'Add Text'}</button>
                </form>
              )}
              {tab === 'faq' && (
                <form onSubmit={handleSaveFaqs} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <input className="ov-input" placeholder="FAQ Title" value={faqTitle} onChange={e => setFaqTitle(e.target.value)} />
                  {pairs.map((p, i) => (
                    <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                      <input className="ov-input" placeholder="Question" value={p.q} onChange={e => { const np = [...pairs]; np[i].q = e.target.value; setPairs(np); }} />
                      <input className="ov-input" placeholder="Answer" value={p.a} onChange={e => { const np = [...pairs]; np[i].a = e.target.value; setPairs(np); }} />
                      <button type="button" onClick={() => removePair(i)} className="ov-btn-ghost" style={{ color: 'var(--ov-danger-text)', padding: 4 }}>Remove</button>
                    </div>
                  ))}
                  <button type="button" onClick={addPair} className="ov-btn-ghost" style={{ fontSize: 12, alignSelf: 'flex-start' }}>Add Pair</button>
                  <button className="ov-btn-primary" disabled={loading}>{loading ? 'Saving...' : 'Save FAQs'}</button>
                </form>
              )}
              {tab === 'url' && (
                <form onSubmit={handleAddUrl} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                  <input className="ov-input" placeholder="https://example.com" value={url} onChange={e => setUrl(e.target.value)} />
                  <input className="ov-input" placeholder="Title (optional)" value={urlTitle} onChange={e => setUrlTitle(e.target.value)} />
                  <button className="ov-btn-primary" disabled={loading || !url}>{loading ? 'Crawling...' : 'Crawl & Index'}</button>
                </form>
              )}
            </div>

            <div className="ov-card" style={{ padding: 16, marginBottom: 20 }}>
              <h3 style={{ margin: '0 0 10px 0', color: 'var(--ov-text)', fontSize: 14 }}>Sources</h3>
              {sources.length === 0 ? (
                <div style={{ color: 'var(--ov-text-muted)', fontSize: 13 }}>No sources yet.</div>
              ) : (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                  {sources.map(s => (
                    <div key={s.id ?? s.url ?? s.title} style={{ border: '1px solid var(--ov-border)', borderRadius: 6, padding: 10, background: 'var(--ov-surface-alt)' }}>
                      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'start', gap: 8 }}>
                        <div style={{ fontWeight: 600, color: 'var(--ov-text)' }}>{s.title || s.url || 'Untitled'}</div>
                        <span style={{ fontSize: 11, padding: '2px 6px', borderRadius: 4, background: 'var(--ov-accent-bg)', color: 'var(--ov-accent)' }}>{s.type}</span>
                      </div>
                      <div style={{ fontSize: 12, color: 'var(--ov-text-soft)', marginTop: 4 }}>
                        {s.chunkCount ?? 0} chunks · {s.status || ''} · {s.lastSyncedAt ? new Date(s.lastSyncedAt).toLocaleString() : ''}
                      </div>
                    </div>
                  ))}
                </div>
              )}
            </div>

            <div className="ov-card" style={{ padding: 16 }}>
              <h3 style={{ margin: '0 0 10px 0', color: 'var(--ov-text)', fontSize: 14 }}>Test Retrieval</h3>
              <form onSubmit={handleSearch} style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                <input className="ov-input" placeholder="Search query..." value={query} onChange={e => setQuery(e.target.value)} />
                <button className="ov-btn-primary" disabled={searching || !selectedId}>{searching ? 'Searching...' : 'Test Search'}</button>
                {results.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 8, marginTop: 8 }}>
                    {results.map((r, i) => (
                      <div key={i} style={{ border: '1px solid var(--ov-border)', borderRadius: 6, padding: 10, background: 'var(--ov-surface-alt)' }}>
                        <div style={{ fontSize: 12, color: 'var(--ov-text-muted)', marginBottom: 4 }}>{r.sourceTitle || 'Unknown source'}</div>
                        <div style={{ fontSize: 13, color: 'var(--ov-text)', whiteSpace: 'pre-wrap', maxHeight: 120, overflowY: 'auto' }}>{r.content || r.text || ''}</div>
                        <div style={{ fontSize: 11, color: 'var(--ov-text-muted)', marginTop: 4 }}>Score: {r.score?.toFixed?.(3) ?? r.score ?? ''}</div>
                      </div>
                    ))}
                  </div>
                )}
              </form>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

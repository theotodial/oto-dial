import { useState, useEffect, useRef } from "react";
import { Plus, Trash2, Upload, Type, MessageCircleQuestion, Link2, RefreshCw, Search, BookOpen, FileText, Globe, Layers, Loader2, X, Database, Sparkles } from "lucide-react";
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
} from "../api";
import { PageHero, Card, EmptyState, SkeletonRows, Tabs, Field, useToasts, errMsg, StatusBadge } from "../components/ui";

const SOURCE_ICON = { pdf: FileText, url: Globe, md: Type, txt: Type, faq: MessageCircleQuestion };

const TABS = [
  { id: "upload", label: "Upload file", icon: Upload },
  { id: "text", label: "Paste text", icon: Type },
  { id: "faq", label: "FAQ pairs", icon: MessageCircleQuestion },
  { id: "url", label: "Website", icon: Link2 },
];

export default function KnowledgeBasePage() {
  const [kbs, setKbs] = useState([]);
  const [listLoading, setListLoading] = useState(true);
  const [selectedId, setSelectedId] = useState(null);
  const [kb, setKb] = useState(null);
  const [kbLoading, setKbLoading] = useState(false);
  const [busy, setBusy] = useState(false);
  const [toast, toastNode] = useToasts();

  const [showCreate, setShowCreate] = useState(false);
  const [kbName, setKbName] = useState("");
  const [kbDesc, setKbDesc] = useState("");

  const [tab, setTab] = useState("upload");
  const [file, setFile] = useState(null);
  const [dragOver, setDragOver] = useState(false);
  const fileRef = useRef(null);
  const [uploadTitle, setUploadTitle] = useState("");
  const [textTitle, setTextTitle] = useState("");
  const [textType, setTextType] = useState("txt");
  const [textContent, setTextContent] = useState("");
  const [faqTitle, setFaqTitle] = useState("");
  const [pairs, setPairs] = useState([{ q: "", a: "" }]);
  const [url, setUrl] = useState("");
  const [urlTitle, setUrlTitle] = useState("");

  const [query, setQuery] = useState("");
  const [results, setResults] = useState([]);
  const [searching, setSearching] = useState(false);

  const loadKbs = async (selectFirst = false) => {
    try {
      const data = await listKnowledgeBases();
      const list = Array.isArray(data) ? data : [];
      setKbs(list);
      if (selectFirst && list.length && !selectedId) setSelectedId(list[0]._id || list[0].id);
    } catch (e) {
      toast(errMsg(e, "Failed to load knowledge bases"), "error");
    } finally {
      setListLoading(false);
    }
  };

  useEffect(() => {
    loadKbs(true);
  }, []);

  useEffect(() => {
    if (!selectedId) return;
    setKbLoading(true);
    setResults([]);
    getKnowledgeBase(selectedId)
      .then((res) => setKb(res?.kb || res))
      .catch((e) => toast(errMsg(e), "error"))
      .finally(() => setKbLoading(false));
  }, [selectedId, toast]);

  const refreshKb = async () => {
    if (!selectedId) return;
    const res = await getKnowledgeBase(selectedId);
    setKb(res?.kb || res);
    loadKbs();
  };

  const run = async (fn, success) => {
    setBusy(true);
    try {
      await fn();
      if (success) toast(success);
    } catch (e) {
      toast(errMsg(e), "error");
    } finally {
      setBusy(false);
    }
  };

  const handleCreate = (e) => {
    e.preventDefault();
    if (!kbName.trim()) return;
    run(async () => {
      const created = await createKnowledgeBase({ name: kbName.trim(), description: kbDesc.trim() });
      setKbName("");
      setKbDesc("");
      setShowCreate(false);
      await loadKbs();
      const id = created?._id || created?.id || created?.kb?._id;
      if (id) setSelectedId(id);
    }, "Knowledge base created");
  };

  const handleDelete = (id) => {
    if (!window.confirm("Delete this knowledge base and all of its sources?")) return;
    run(async () => {
      await deleteKnowledgeBase(id);
      if (selectedId === id) {
        setSelectedId(null);
        setKb(null);
      }
      await loadKbs();
    }, "Knowledge base deleted");
  };

  const handleUpload = (e) => {
    e.preventDefault();
    if (!file || !selectedId) return;
    run(async () => {
      await uploadKnowledgeFile(selectedId, file, uploadTitle || file.name);
      setFile(null);
      setUploadTitle("");
      await refreshKb();
    }, "File uploaded and indexed");
  };

  const handleAddText = (e) => {
    e.preventDefault();
    if (!selectedId || !textContent.trim()) return;
    run(async () => {
      await addKnowledgeText(selectedId, { title: textTitle, type: textType, content: textContent });
      setTextTitle("");
      setTextContent("");
      await refreshKb();
    }, "Text added");
  };

  const handleSaveFaqs = (e) => {
    e.preventDefault();
    const valid = pairs.filter((p) => p.q.trim() && p.a.trim());
    if (!selectedId || !valid.length) return;
    run(async () => {
      await addKnowledgeText(selectedId, { title: faqTitle || "FAQ", type: "md", content: valid.map((p) => `Q: ${p.q}\nA: ${p.a}`).join("\n\n") });
      setFaqTitle("");
      setPairs([{ q: "", a: "" }]);
      await refreshKb();
    }, `${valid.length} FAQ${valid.length > 1 ? "s" : ""} saved`);
  };

  const handleAddUrl = (e) => {
    e.preventDefault();
    if (!selectedId || !url) return;
    run(async () => {
      await addKnowledgeUrl(selectedId, { url, title: urlTitle });
      setUrl("");
      setUrlTitle("");
      await refreshKb();
    }, "Website crawled and indexed");
  };

  const handleSync = () => run(async () => {
    await syncKnowledgeBase(selectedId);
    await refreshKb();
  }, "URLs re-synced");

  const handleSearch = async (e) => {
    e.preventDefault();
    if (!selectedId || !query.trim()) return;
    setSearching(true);
    try {
      const data = await searchKnowledgeBase(selectedId, query);
      setResults(Array.isArray(data) ? data : data?.results ?? []);
    } catch (err) {
      toast(errMsg(err), "error");
    } finally {
      setSearching(false);
    }
  };

  const onDrop = (e) => {
    e.preventDefault();
    setDragOver(false);
    const f = e.dataTransfer.files?.[0];
    if (f) setFile(f);
  };

  const sources = kb?.sources ?? [];
  const totalChunks = kb?.chunkCount ?? sources.reduce((s, src) => s + (src.chunkCount ?? 0), 0);

  return (
    <div className="flex flex-col gap-6">
      {toastNode}
      <PageHero
        art="knowledge"
        eyebrow="Retrieval augmented"
        eyebrowIcon={Sparkles}
        title="Teach your agents everything you know"
        subtitle="Upload documents, paste FAQs or crawl your website. Agents search this knowledge in real time to answer callers accurately."
        actions={
          <button type="button" className="ov-btn-primary ov-btn-lg" onClick={() => setShowCreate(true)}>
            <Plus /> New knowledge base
          </button>
        }
      />

      <div className="grid grid-cols-1 lg:grid-cols-[320px_1fr] gap-6 items-start">
        <div className="flex flex-col gap-4 lg:sticky lg:top-0">
          {showCreate && (
            <Card title="New knowledge base" icon={Plus} actions={<button type="button" className="ov-icon-btn" style={{ width: 30, height: 30 }} onClick={() => setShowCreate(false)}><X /></button>} className="ov-animate-in">
              <form onSubmit={handleCreate} className="flex flex-col gap-3">
                <Field label="Name">
                  <input className="ov-input" autoFocus placeholder="e.g. Product FAQ" value={kbName} onChange={(e) => setKbName(e.target.value)} />
                </Field>
                <Field label="Description">
                  <input className="ov-input" placeholder="What's inside?" value={kbDesc} onChange={(e) => setKbDesc(e.target.value)} />
                </Field>
                <button className="ov-btn-primary" disabled={busy || !kbName.trim()}>
                  {busy ? <Loader2 className="ov-spin" /> : <Plus />} Create
                </button>
              </form>
            </Card>
          )}

          <Card title="Libraries" subtitle={`${kbs.length} knowledge base${kbs.length === 1 ? "" : "s"}`} icon={Database}>
            {listLoading ? (
              <SkeletonRows rows={3} height={58} />
            ) : kbs.length === 0 ? (
              <EmptyState icon={BookOpen} title="No libraries yet" text="Create your first knowledge base to get started." action={<button type="button" className="ov-btn-primary ov-btn-sm" onClick={() => setShowCreate(true)}><Plus /> Create</button>} />
            ) : (
              <ul className="flex flex-col gap-2 ov-stagger">
                {kbs.map((k) => {
                  const id = k._id || k.id;
                  const active = id === selectedId;
                  return (
                    <li key={id}>
                      <button
                        type="button"
                        onClick={() => setSelectedId(id)}
                        className="ov-card-alt w-full text-left flex items-center gap-3 group"
                        style={{ padding: 12, borderColor: active ? "var(--ov-accent)" : undefined, boxShadow: active ? "var(--ov-glow)" : undefined, transition: "all .2s" }}
                      >
                        <span className="ov-icon-tile">
                          <BookOpen />
                        </span>
                        <div className="flex-1 min-w-0">
                          <div style={{ fontWeight: 600, fontSize: 13.5 }} className="truncate">{k.name}</div>
                          <div className="ov-text-muted" style={{ fontSize: 12 }}>{k.sources?.length ?? 0} sources · {k.chunkCount ?? 0} chunks</div>
                        </div>
                        <span
                          role="button"
                          tabIndex={0}
                          onClick={(e) => {
                            e.stopPropagation();
                            handleDelete(id);
                          }}
                          className="ov-icon-btn opacity-0 group-hover:opacity-100"
                          style={{ width: 28, height: 28, color: "var(--ov-danger-text)" }}
                          aria-label="Delete"
                        >
                          <Trash2 />
                        </span>
                      </button>
                    </li>
                  );
                })}
              </ul>
            )}
          </Card>
        </div>

        <div className="flex flex-col gap-6 min-w-0">
          {!selectedId ? (
            <div className="ov-card">
              <EmptyState icon={Layers} title="Select a knowledge base" text="Choose a library on the left to add sources and test retrieval." />
            </div>
          ) : (
            <>
              <div className="ov-card flex flex-wrap items-center justify-between gap-4" style={{ padding: 20 }}>
                <div className="flex items-center gap-4 min-w-0">
                  <span className="ov-icon-tile lg">
                    <BookOpen />
                  </span>
                  <div className="min-w-0">
                    <div style={{ fontWeight: 800, fontSize: 19, letterSpacing: "-0.02em" }} className="truncate">{kbLoading ? "Loading…" : kb?.name}</div>
                    <div className="flex items-center gap-2 flex-wrap" style={{ marginTop: 4 }}>
                      <span className="ov-badge-info">{sources.length} sources</span>
                      <span className="ov-badge-neutral">{totalChunks} chunks</span>
                      {kb?.description && <span className="ov-text-muted" style={{ fontSize: 12.5 }}>{kb.description}</span>}
                    </div>
                  </div>
                </div>
                <button type="button" className="ov-btn-secondary" onClick={handleSync} disabled={busy}>
                  <RefreshCw className={busy ? "ov-spin" : ""} /> Re-sync URLs
                </button>
              </div>

              <Card title="Add a source" icon={Plus} noBody>
                <div style={{ padding: "8px 20px 0" }}>
                  <Tabs tabs={TABS} value={tab} onChange={setTab} />
                </div>
                <div className="ov-card-body" key={tab}>
                  <div className="ov-animate-in">
                    {tab === "upload" && (
                      <form onSubmit={handleUpload} className="flex flex-col gap-3">
                        <div
                          onDragOver={(e) => {
                            e.preventDefault();
                            setDragOver(true);
                          }}
                          onDragLeave={() => setDragOver(false)}
                          onDrop={onDrop}
                          onClick={() => fileRef.current?.click()}
                          className="flex flex-col items-center justify-center text-center cursor-pointer"
                          style={{
                            padding: 32,
                            borderRadius: 16,
                            border: `2px dashed ${dragOver ? "var(--ov-accent)" : "var(--ov-border-strong)"}`,
                            background: dragOver ? "var(--ov-accent-soft)" : "var(--ov-surface-alt)",
                            transition: "all .2s",
                          }}
                        >
                          <span className="ov-empty-icon" style={{ width: 52, height: 52 }}>
                            <Upload />
                          </span>
                          <div style={{ fontWeight: 700, marginTop: 14 }}>{file ? file.name : "Drop a file here or click to browse"}</div>
                          <div className="ov-text-muted" style={{ fontSize: 12.5, marginTop: 4 }}>
                            {file ? `${(file.size / 1024).toFixed(1)} KB` : "PDF, TXT or Markdown"}
                          </div>
                          <input ref={fileRef} type="file" accept=".pdf,.txt,.md,.markdown" hidden onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
                        </div>
                        <Field label="Title (optional)">
                          <input className="ov-input" placeholder={file?.name || "Document title"} value={uploadTitle} onChange={(e) => setUploadTitle(e.target.value)} />
                        </Field>
                        <div>
                          <button className="ov-btn-primary" disabled={busy || !file}>
                            {busy ? <Loader2 className="ov-spin" /> : <Upload />} Upload & index
                          </button>
                        </div>
                      </form>
                    )}
                    {tab === "text" && (
                      <form onSubmit={handleAddText} className="flex flex-col gap-3">
                        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
                          <Field label="Title" className="md:col-span-2">
                            <input className="ov-input" placeholder="e.g. Pricing policy" value={textTitle} onChange={(e) => setTextTitle(e.target.value)} />
                          </Field>
                          <Field label="Format">
                            <select className="ov-select" value={textType} onChange={(e) => setTextType(e.target.value)}>
                              <option value="txt">Plain text</option>
                              <option value="md">Markdown</option>
                            </select>
                          </Field>
                        </div>
                        <Field label="Content">
                          <textarea className="ov-textarea ov-mono" placeholder="Paste content…" value={textContent} onChange={(e) => setTextContent(e.target.value)} rows={8} style={{ fontSize: 13 }} />
                        </Field>
                        <div>
                          <button className="ov-btn-primary" disabled={busy || !textContent.trim()}>
                            {busy ? <Loader2 className="ov-spin" /> : <Plus />} Add text
                          </button>
                        </div>
                      </form>
                    )}
                    {tab === "faq" && (
                      <form onSubmit={handleSaveFaqs} className="flex flex-col gap-3">
                        <Field label="Collection title">
                          <input className="ov-input" placeholder="e.g. Shipping FAQ" value={faqTitle} onChange={(e) => setFaqTitle(e.target.value)} />
                        </Field>
                        <div className="flex flex-col gap-2 ov-stagger">
                          {pairs.map((p, i) => (
                            <div key={i} className="ov-card-alt grid grid-cols-1 md:grid-cols-[1fr_1fr_auto] gap-2 items-start" style={{ padding: 10 }}>
                              <input className="ov-input" placeholder="Question" value={p.q} onChange={(e) => setPairs(pairs.map((x, idx) => (idx === i ? { ...x, q: e.target.value } : x)))} />
                              <input className="ov-input" placeholder="Answer" value={p.a} onChange={(e) => setPairs(pairs.map((x, idx) => (idx === i ? { ...x, a: e.target.value } : x)))} />
                              <button type="button" onClick={() => setPairs(pairs.filter((_, idx) => idx !== i))} disabled={pairs.length === 1} className="ov-icon-btn" aria-label="Remove pair" style={{ color: "var(--ov-danger-text)" }}>
                                <Trash2 />
                              </button>
                            </div>
                          ))}
                        </div>
                        <div className="flex gap-2">
                          <button type="button" onClick={() => setPairs([...pairs, { q: "", a: "" }])} className="ov-btn-secondary">
                            <Plus /> Add pair
                          </button>
                          <button className="ov-btn-primary" disabled={busy}>
                            {busy ? <Loader2 className="ov-spin" /> : null} Save FAQs
                          </button>
                        </div>
                      </form>
                    )}
                    {tab === "url" && (
                      <form onSubmit={handleAddUrl} className="flex flex-col gap-3">
                        <Field label="Website URL" help="We crawl the page and index its readable content.">
                          <div className="relative">
                            <Globe size={16} className="ov-text-muted" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)" }} />
                            <input className="ov-input" style={{ paddingLeft: 36 }} placeholder="https://example.com/help" value={url} onChange={(e) => setUrl(e.target.value)} />
                          </div>
                        </Field>
                        <Field label="Title (optional)">
                          <input className="ov-input" placeholder="Help center" value={urlTitle} onChange={(e) => setUrlTitle(e.target.value)} />
                        </Field>
                        <div>
                          <button className="ov-btn-primary" disabled={busy || !url}>
                            {busy ? <Loader2 className="ov-spin" /> : <Globe />} Crawl & index
                          </button>
                        </div>
                      </form>
                    )}
                  </div>
                </div>
              </Card>

              <div className="grid grid-cols-1 2xl:grid-cols-2 gap-6">
                <Card title="Sources" subtitle="Indexed content in this library" icon={Layers}>
                  {kbLoading ? (
                    <SkeletonRows rows={3} height={56} />
                  ) : sources.length === 0 ? (
                    <EmptyState icon={FileText} title="No sources yet" text="Add a file, text, FAQ or website above." />
                  ) : (
                    <div className="flex flex-col gap-2 ov-stagger">
                      {sources.map((s, i) => {
                        const Icon = SOURCE_ICON[s.type] || FileText;
                        return (
                          <div key={s._id || s.id || i} className="ov-card-alt flex items-center gap-3" style={{ padding: 12 }}>
                            <span className="ov-icon-tile">
                              <Icon />
                            </span>
                            <div className="flex-1 min-w-0">
                              <div style={{ fontWeight: 600, fontSize: 13.5 }} className="truncate">{s.title || s.url || "Untitled"}</div>
                              <div className="ov-text-muted" style={{ fontSize: 12 }}>
                                {s.chunkCount ?? 0} chunks{s.lastSyncedAt ? ` · synced ${new Date(s.lastSyncedAt).toLocaleDateString()}` : ""}
                              </div>
                            </div>
                            <span className="ov-badge-neutral" style={{ textTransform: "uppercase", fontSize: 10.5 }}>{s.type}</span>
                            {s.status && <StatusBadge status={s.status} />}
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>

                <Card title="Test retrieval" subtitle="See what your agent will find" icon={Search}>
                  <form onSubmit={handleSearch} className="flex gap-2">
                    <div className="relative flex-1">
                      <Search size={16} className="ov-text-muted" style={{ position: "absolute", left: 12, top: "50%", transform: "translateY(-50%)" }} />
                      <input className="ov-input" style={{ paddingLeft: 36 }} placeholder="Ask a question a caller might ask…" value={query} onChange={(e) => setQuery(e.target.value)} />
                    </div>
                    <button className="ov-btn-primary" disabled={searching || !query.trim()}>
                      {searching ? <Loader2 className="ov-spin" /> : <Search />} Search
                    </button>
                  </form>
                  {results.length > 0 && (
                    <div className="flex flex-col gap-2 ov-stagger" style={{ marginTop: 14 }}>
                      {results.map((r, i) => {
                        const score = Number(r.score);
                        return (
                          <div key={i} className="ov-card-alt" style={{ padding: 12 }}>
                            <div className="flex items-center justify-between gap-2" style={{ marginBottom: 6 }}>
                              <span className="ov-text-muted truncate" style={{ fontSize: 12, fontWeight: 600 }}>{r.sourceTitle || "Unknown source"}</span>
                              {Number.isFinite(score) && <span className="ov-badge-info ov-mono">{score.toFixed(3)}</span>}
                            </div>
                            <div style={{ fontSize: 13, whiteSpace: "pre-wrap", maxHeight: 140, overflowY: "auto", lineHeight: 1.55 }} className="ov-scroll">{r.content || r.text || ""}</div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </Card>
              </div>
            </>
          )}
        </div>
      </div>
    </div>
  );
}

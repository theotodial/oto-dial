import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import API from '../api';
import { formatPhonePretty } from '../utils/phoneFormat';
import { useToast } from '../context/ToastContext';

const POLL_MS = 30_000;

function formatDuration(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function formatDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function formatTime(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

export default function Transcripts() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [transcripts, setTranscripts] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [selectedCallId, setSelectedCallId] = useState(null);
  const [detail, setDetail] = useState(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [search, setSearch] = useState(searchParams.get('q') || '');
  const [from, setFrom] = useState(searchParams.get('from') || '');
  const [to, setTo] = useState(searchParams.get('to') || '');
  const pollTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  // Sync URL params on mount
  useEffect(() => {
    const callId = searchParams.get('callId');
    if (callId) setSelectedCallId(callId);
  }, [searchParams]);

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return params.toString();
  }, [search, from, to]);

  const fetchTranscripts = useCallback(async () => {
    try {
      const query = buildQuery();
      const res = await API.get(`/api/transcripts${query ? `?${query}` : ''}`);
      if (res.data?.success && Array.isArray(res.data.transcripts)) {
        setTranscripts(res.data.transcripts);
        setError(null);
      } else {
        setError('Failed to load transcripts');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        setError('Session expired. Please refresh the page.');
      } else {
        setError('Failed to load transcripts');
      }
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [buildQuery]);

  const fetchDetail = useCallback(async (callId) => {
    setDetailLoading(true);
    try {
      const res = await API.get(`/api/transcripts/${encodeURIComponent(callId)}`);
      if (res.data?.success && res.data.transcript) {
        setDetail(res.data.transcript);
      } else {
        setDetail(null);
        toast('Failed to load transcript detail', 'error');
      }
    } catch (err) {
      if (err.response?.status === 404) {
        setDetail(null);
        toast('Transcript not found', 'error');
      } else {
        setDetail(null);
        toast('Failed to load transcript detail', 'error');
      }
    } finally {
      setDetailLoading(false);
    }
  }, [toast]);

  const startPolling = useCallback(() => {
    if (pollTimerRef.current) return;
    pollTimerRef.current = setInterval(() => {
      if (document.visibilityState === 'visible') fetchTranscripts();
    }, POLL_MS);
  }, [fetchTranscripts]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    fetchTranscripts();
    startPolling();
    return () => {
      isMountedRef.current = false;
      stopPolling();
    };
  }, [fetchTranscripts, startPolling, stopPolling]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') fetchTranscripts();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [fetchTranscripts]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    setSearchParams(params, { replace: true });
    fetchTranscripts();
  };

  const handleRefresh = () => {
    fetchTranscripts();
  };

  const handleSelect = (callId) => {
    setSelectedCallId(callId);
    const params = new URLSearchParams(searchParams);
    params.set('callId', callId);
    setSearchParams(params, { replace: true });
    fetchDetail(callId);
  };

  const handleCloseDetail = () => {
    setSelectedCallId(null);
    setDetail(null);
    const params = new URLSearchParams(searchParams);
    params.delete('callId');
    setSearchParams(params, { replace: true });
  };

  const handleCopy = async () => {
    if (!detail?.text) return;
    try {
      await navigator.clipboard.writeText(detail.text);
      toast('Copied to clipboard');
    } catch {
      toast('Failed to copy', 'error');
    }
  };

  const handleDownload = () => {
    if (!detail?.text) return;
    const blob = new Blob([detail.text], { type: 'text/plain;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `otodial-transcript-${detail.callId}.txt`;
    document.body.appendChild(a);
    a.click();
    document.body.removeChild(a);
    URL.revokeObjectURL(url);
    toast('Transcript downloaded');
  };

  const handleDelete = async () => {
    if (!detail?.callId) return;
    if (!window.confirm('Delete this transcript? This cannot be undone.')) return;
    try {
      await API.delete(`/api/transcripts/${encodeURIComponent(detail.callId)}`);
      toast('Transcript deleted');
      setTranscripts((prev) => prev.filter((t) => t.callId !== detail.callId));
      handleCloseDetail();
    } catch {
      toast('Failed to delete', 'error');
    }
  };

  const handlePlayRecording = () => {
    if (detail?.callId) {
      navigate(`/recordings?callId=${detail.callId}`);
    }
  };

  const directionBadge = (dir) => (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${dir === 'outbound' ? 'bg-blue-100 text-blue-700 dark:bg-blue-900/30 dark:text-blue-300' : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300'}`}>
      {dir === 'outbound' ? 'Outbound' : 'Inbound'}
    </span>
  );

  const statusBadge = (status) => (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${status === 'completed' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : status === 'processing' ? 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300' : 'bg-gray-100 text-gray-700 dark:bg-gray-700 dark:text-gray-300'}`}>
      {status}
    </span>
  );

  const isMobile = typeof window !== 'undefined' && window.innerWidth < 1024;

  return (
    <div className="p-4 pt-16 lg:p-6 space-y-6 max-w-7xl mx-auto">
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div className="flex items-center gap-4">
          <h1 className="text-2xl font-semibold text-gray-900 dark:text-white">Transcripts</h1>
          <button
            type="button"
            onClick={() => navigate('/dashboard')}
            className="text-sm font-medium text-indigo-600 dark:text-indigo-300 hover:underline"
          >
            Dashboard
          </button>
        </div>
        <button
          onClick={handleRefresh}
          disabled={loading}
          className="px-4 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors flex items-center gap-2"
        >
          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
          Refresh
        </button>
      </div>

      {/* Filters */}
      <form onSubmit={handleSearchSubmit} className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-200 dark:border-slate-700 p-4 lg:p-5 shadow-sm space-y-4">
        <div className="flex flex-col sm:flex-row gap-4">
          <div className="flex-1">
            <label htmlFor="search" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">Search</label>
            <input
              id="search"
              type="search"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Number, contact, or transcript text…"
              className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-900 dark:text-white placeholder-gray-400 focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
            />
          </div>
          <div className="flex gap-2">
            <div>
              <label htmlFor="from" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">From</label>
              <input
                id="from"
                type="date"
                value={from}
                onChange={(e) => setFrom(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
              />
            </div>
            <div>
              <label htmlFor="to" className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">To</label>
              <input
                id="to"
                type="date"
                value={to}
                onChange={(e) => setTo(e.target.value)}
                className="w-full px-3 py-2 bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-900 dark:text-white focus:outline-none focus:ring-2 focus:ring-indigo-500 focus:border-transparent"
              />
            </div>
          </div>
        </div>
      </form>

      {/* Main Content */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {isMobile ? (
          // Mobile: List with modal detail
          <>
            {loading ? (
              <div className="p-8 text-center text-gray-500 dark:text-gray-400">Loading transcripts…</div>
            ) : error ? (
              <div className="p-8 text-center text-red-600 dark:text-red-400">{error}</div>
            ) : transcripts.length === 0 ? (
              <div className="p-8 text-center text-gray-500 dark:text-gray-400">
                <svg className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                <p>No transcripts found</p>
                <p className="text-xs mt-1">Try adjusting your search or date range.</p>
              </div>
            ) : (
              <div className="divide-y divide-gray-200 dark:divide-slate-700">
                {transcripts.map((t) => (
                  <button
                    key={t.callId}
                    onClick={() => handleSelect(t.callId)}
                    className={`w-full p-4 lg:p-5 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${selectedCallId === t.callId ? 'bg-indigo-50 dark:bg-indigo-900/20' : ''}`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
                      <div className="flex items-center gap-3 min-w-0">
                        <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0 text-indigo-600 dark:text-indigo-400">
                          {t.direction === 'outbound' ? (
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" /></svg>
                          ) : (
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l4 4m0 0l-4 4m4-4h14" /></svg>
                          )}
                        </div>
                        <div className="min-w-0">
                          <p className="font-medium text-gray-900 dark:text-white truncate">{formatPhonePretty(t.number)}</p>
                          <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2 flex-wrap">
                            {directionBadge(t.direction)}
                            <span>·</span>
                            <span>{formatDateTime(t.createdAt)}</span>
                            <span>·</span>
                            <span>{formatDuration(t.durationSec)}</span>
                            {t.hasRecording && <span className="px-1.5 py-0.5 bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 rounded text-xs">🎵 Recording</span>}
                          </p>
                        </div>
                      </div>
                      <div className="flex items-center gap-2">
                        {statusBadge(t.status)}
                        <svg className="w-5 h-5 text-gray-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 5l7 7-7 7" /></svg>
                      </div>
                    </div>
                    {t.excerpt && (
                      <p className="mt-2 text-sm text-gray-500 dark:text-gray-400 line-clamp-2">{t.excerpt}</p>
                    )}
                  </button>
                ))}
              </div>
            )}
          </>
        ) : (
          // Desktop: Split view
          <div className="flex h-[calc(100vh-300px)] min-h-[500px]">
            {/* List Pane */}
            <div className="w-full lg:w-96 border-r border-gray-200 dark:border-slate-700 flex flex-col overflow-hidden">
              <div className="p-4 border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/50">
                <h2 className="font-medium text-gray-900 dark:text-white">Transcripts ({transcripts.length})</h2>
              </div>
              <div className="flex-1 overflow-y-auto">
                {loading ? (
                  <div className="p-8 text-center text-gray-500 dark:text-gray-400">Loading transcripts…</div>
                ) : error ? (
                  <div className="p-8 text-center text-red-600 dark:text-red-400">{error}</div>
                ) : transcripts.length === 0 ? (
                  <div className="p-8 text-center text-gray-500 dark:text-gray-400">
                    <svg className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                    <p>No transcripts found</p>
                    <p className="text-xs mt-1">Try adjusting your search or date range.</p>
                  </div>
                ) : (
                  <div className="divide-y divide-gray-200 dark:divide-slate-700">
                    {transcripts.map((t) => (
                      <button
                        key={t.callId}
                        onClick={() => handleSelect(t.callId)}
                        className={`w-full p-4 text-left hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${selectedCallId === t.callId ? 'bg-indigo-50 dark:bg-indigo-900/20 border-l-2 border-indigo-500' : ''}`}
                      >
                        <div className="flex items-start gap-3 min-w-0">
                          <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0 text-indigo-600 dark:text-indigo-400">
                            {t.direction === 'outbound' ? (
                              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" /></svg>
                            ) : (
                              <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l4 4m0 0l-4 4m4-4h14" /></svg>
                            )}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-medium text-gray-900 dark:text-white truncate">{formatPhonePretty(t.number)}</p>
                            <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2 flex-wrap mt-1">
                              {directionBadge(t.direction)}
                              <span>·</span>
                              <span>{formatDateTime(t.createdAt)}</span>
                              <span>·</span>
                              <span>{formatDuration(t.durationSec)}</span>
                              {t.hasRecording && <span className="px-1.5 py-0.5 bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300 rounded text-xs">🎵 Recording</span>}
                            </p>
                            {t.excerpt && <p className="mt-1 text-sm text-gray-500 dark:text-gray-400 line-clamp-2">{t.excerpt}</p>}
                          </div>
                        </div>
                        <div className="mt-2 flex items-center justify-between">
                          {statusBadge(t.status)}
                        </div>
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Detail Pane */}
            <div className="flex-1 flex flex-col overflow-hidden">
              {selectedCallId && detail ? (
                <>
                  <div className="p-4 lg:p-5 border-b border-gray-200 dark:border-slate-700 bg-gray-50 dark:bg-slate-800/50 flex items-center justify-between">
                    <div className="flex items-center gap-3">
                      <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center text-indigo-600 dark:text-indigo-400">
                        {detail.direction === 'outbound' ? (
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" /></svg>
                        ) : (
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l4 4m0 0l-4 4m4-4h14" /></svg>
                        )}
                      </div>
                      <div>
                        <p className="font-medium text-gray-900 dark:text-white">{formatPhonePretty(detail.number)}</p>
                        <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2">
                          {directionBadge(detail.direction)}
                          <span>·</span>
                          <span>{formatDateTime(detail.createdAt)}</span>
                          <span>·</span>
                          <span>{formatDuration(detail.durationSec)}</span>
                        </p>
                      </div>
                    </div>
                    <button
                      onClick={handleCloseDetail}
                      className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                      aria-label="Close detail"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
                    </button>
                  </div>
                  <div className="flex-1 overflow-y-auto p-4 lg:p-5 space-y-4">
                    <div className="flex flex-wrap items-center gap-3">
                      <button
                        onClick={handleCopy}
                        className="px-3 py-1.5 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors flex items-center gap-1.5"
                        aria-label="Copy full transcript"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M8 5H6a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-1M8 5a2 2 0 012-2h10a2 2 0 012 2v12a2 2 0 01-2 2h-2M8 5a2 2 0 00-2 2v12a2 2 0 002 2h10a2 2 0 002-2v-2" /></svg>
                        Copy
                      </button>
                      <button
                        onClick={handleDownload}
                        className="px-3 py-1.5 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors flex items-center gap-1.5"
                        aria-label="Download .txt"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                        Download .txt
                      </button>
                      {detail.hasRecording && (
                        <button
                          onClick={handlePlayRecording}
                          className="px-3 py-1.5 text-sm bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors flex items-center gap-1.5"
                        >
                          <svg className="w-4 h-4" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                          Play Recording
                        </button>
                      )}
                      <button
                        onClick={handleDelete}
                        className="ml-auto px-3 py-1.5 text-sm bg-gray-100 dark:bg-gray-800 text-red-600 dark:text-red-400 rounded-lg hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors flex items-center gap-1.5"
                      >
                        <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                        Delete
                      </button>
                    </div>

                    {detail.segments && detail.segments.length > 0 ? (
                      <div className="space-y-3">
                        {detail.segments.map((seg, idx) => (
                          <div key={idx} className="flex gap-3 p-3 bg-gray-50 dark:bg-gray-800/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800/50 transition-colors">
                            <span className="text-sm font-mono text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">{formatTime(seg.start)}</span>
                            <span className="text-sm font-mono text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">{formatTime(seg.end)}</span>
                            <p className="flex-1 text-gray-900 dark:text-white text-sm leading-relaxed">{seg.text}</p>
                          </div>
                        ))}
                      </div>
                    ) : detail.text ? (
                      <div className="prose prose-sm dark:prose-invert max-w-none bg-gray-50 dark:bg-gray-800/50 p-4 rounded-lg whitespace-pre-wrap text-gray-900 dark:text-white">
                        {detail.text}
                      </div>
                    ) : (
                      <div className="text-center py-12 text-gray-500 dark:text-gray-400">No transcript content available</div>
                    )}
                  </div>
                </>
              ) : selectedCallId && detailLoading ? (
                <div className="flex-1 flex items-center justify-center">
                  <div className="flex flex-col items-center gap-3">
                    <svg className="w-8 h-8 animate-spin text-blue-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><circle className="opacity-25" cx="12" cy="12" r="10" stroke="currentColor" strokeWidth="4" /><path className="opacity-75" fill="currentColor" d="M4 12a8 8 0 018-8V0C5.373 0 0 5.373 0 12h4zm2 5.291A7.962 7.962 0 014 12H0c0 3.042 1.135 5.824 3 7.938l3-2.647z" /></svg>
                    <span className="text-gray-600 dark:text-gray-400">Loading transcript…</span>
                  </div>
                </div>
              ) : (
                <div className="flex-1 flex items-center justify-center">
                  <div className="text-center text-gray-500 dark:text-gray-400">
                    <svg className="w-16 h-16 mx-auto mb-4 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                    <p className="text-lg">Select a transcript</p>
                    <p className="text-sm mt-1">Choose from the list to view details</p>
                  </div>
                </div>
              )}
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

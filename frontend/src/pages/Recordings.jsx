import { useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import API from '../api';
import { formatPhonePretty } from '../utils/phoneFormat';
import { useToast } from '../context/ToastContext';

const RECORDINGS_POLL_MS = 30_000;
const AUTO_DL_KEY = 'otodial.rec.autodl';

function formatBytes(bytes) {
  if (bytes < 1024) return `${bytes} B`;
  if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
  return `${(bytes / 1024 / 1024).toFixed(2)} MB`;
}

function formatDuration(sec) {
  const m = Math.floor(sec / 60).toString().padStart(2, '0');
  const s = Math.floor(sec % 60).toString().padStart(2, '0');
  return `${m}:${s}`;
}

function formatDateTime(iso) {
  const d = new Date(iso);
  return d.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: '2-digit', minute: '2-digit' });
}

function timeUntil(iso) {
  if (!iso) return null;
  const diff = new Date(iso).getTime() - Date.now();
  if (diff <= 0) return 'Deleting…';
  const h = Math.floor(diff / 3_600_000);
  const m = Math.floor((diff % 3_600_000) / 60_000);
  return `Deletes in ${h}h ${m}m`;
}

export default function Recordings() {
  const { toast } = useToast();
  const navigate = useNavigate();
  const [searchParams, setSearchParams] = useSearchParams();

  const [prefs, setPrefs] = useState({ autoRecord: false, disclosure: 'beep' });
  const [recordings, setRecordings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [savingPref, setSavingPref] = useState(false);
  const [search, setSearch] = useState(searchParams.get('q') || '');
  const [from, setFrom] = useState(searchParams.get('from') || '');
  const [to, setTo] = useState(searchParams.get('to') || '');

  // Audio player state
  const audioElsRef = useRef(new Map()); // callId -> HTMLAudioElement
  const playingIdRef = useRef(null);
  const [progress, setProgress] = useState({}); // callId -> { current, duration }
  const pollTimerRef = useRef(null);
  const isMountedRef = useRef(true);

  // Highlight/auto-select from URL
  const urlCallId = searchParams.get('callId');

  const buildQuery = useCallback(() => {
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    return params.toString();
  }, [search, from, to]);

  const fetchPrefs = useCallback(async () => {
    try {
      const res = await API.get('/api/recordings/preferences');
      if (res.data?.success && res.data.preferences) {
        setPrefs(res.data.preferences);
      }
    } catch {
      // ignore
    }
  }, []);

  const fetchRecordings = useCallback(async () => {
    try {
      const query = buildQuery();
      const res = await API.get(`/api/recordings${query ? `?${query}` : ''}`);
      if (res.data?.success && Array.isArray(res.data.recordings)) {
        setRecordings(res.data.recordings);
        setError(null);
      } else {
        setError('Failed to load recordings');
      }
    } catch (err) {
      if (err.response?.status === 401) {
        setError('Session expired. Please refresh the page.');
      } else {
        setError('Failed to load recordings');
      }
    } finally {
      if (isMountedRef.current) setLoading(false);
    }
  }, [buildQuery]);

  const startPolling = useCallback(() => {
    if (pollTimerRef.current) return;
    pollTimerRef.current = setInterval(() => {
      if (document.visibilityState === 'visible') fetchRecordings();
    }, RECORDINGS_POLL_MS);
  }, [fetchRecordings]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    isMountedRef.current = true;
    fetchPrefs();
    fetchRecordings();
    startPolling();
    return () => {
      isMountedRef.current = false;
      stopPolling();
      audioElsRef.current.forEach((audio) => {
        audio.pause();
        audio.src = '';
        URL.revokeObjectURL(audio.src);
      });
      audioElsRef.current.clear();
    };
  }, [fetchPrefs, fetchRecordings, startPolling, stopPolling]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') fetchRecordings();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [fetchRecordings]);

  // Auto-select recording from URL param
  useEffect(() => {
    if (urlCallId) {
      const rec = recordings.find((r) => r.callId === urlCallId);
      if (rec) {
        // Scroll into view if needed
        const el = document.getElementById(`rec-${urlCallId}`);
        if (el) el.scrollIntoView({ behavior: 'smooth', block: 'center' });
      }
    }
  }, [urlCallId, recordings]);

  const savePref = async (patch) => {
    setSavingPref(true);
    try {
      const res = await API.put('/api/recordings/preferences', patch);
      if (res.data?.success && res.data.preferences) {
        setPrefs(res.data.preferences);
        toast('Settings saved');
      } else {
        toast('Failed to save settings', 'error');
      }
    } catch {
      toast('Failed to save settings', 'error');
    } finally {
      setSavingPref(false);
    }
  };

  const handleAutoRecordToggle = (checked) => savePref({ autoRecord: checked });
  const handleDisclosureToggle = (checked) => savePref({ disclosure: checked ? 'beep' : 'none' });

  const autoDownload = localStorage.getItem(AUTO_DL_KEY) !== '0';
  const handleAutoDownloadToggle = (checked) => {
    localStorage.setItem(AUTO_DL_KEY, checked ? '1' : '0');
    toast(checked ? 'Auto-download enabled' : 'Auto-download disabled');
  };

  // Audio player functions
  const ensureAudioEl = useCallback((callId, url) => {
    let audio = audioElsRef.current.get(callId);
    if (!audio) {
      audio = new Audio(url);
      audio.preload = 'metadata';
      audio.addEventListener('timeupdate', () => {
        setProgress((prev) => ({
          ...prev,
          [callId]: { current: audio.currentTime, duration: audio.duration || 0 }
        }));
      });
      audio.addEventListener('loadedmetadata', () => {
        setProgress((prev) => ({
          ...prev,
          [callId]: { current: 0, duration: audio.duration || 0 }
        }));
      });
      audio.addEventListener('ended', () => {
        if (playingIdRef.current === callId) {
          playingIdRef.current = null;
          setProgress((prev) => ({ ...prev, [callId]: { ...prev[callId], current: 0 } }));
        }
      });
      audio.addEventListener('error', () => {
        toast('Playback error', 'error');
        if (playingIdRef.current === callId) playingIdRef.current = null;
      });
      audioElsRef.current.set(callId, audio);
    }
    return audio;
  }, [toast]);

  const playRecording = useCallback(async (rec) => {
    const existingAudio = audioElsRef.current.get(rec.callId);
    if (existingAudio && playingIdRef.current === rec.callId) {
      // Resume
      existingAudio.play().catch(() => {});
      return;
    }

    // Pause any other playing
    if (playingIdRef.current && playingIdRef.current !== rec.callId) {
      const prevAudio = audioElsRef.current.get(playingIdRef.current);
      if (prevAudio) {
        prevAudio.pause();
      }
    }

    try {
      const res = await API.get(`/api/recordings/${encodeURIComponent(rec.callId)}/audio`, { responseType: 'blob' });
      const blob = res.data;
      const url = URL.createObjectURL(blob);
      const audio = ensureAudioEl(rec.callId, url);
      playingIdRef.current = rec.callId;
      audio.currentTime = progress[rec.callId]?.current || 0;
      await audio.play();
    } catch {
      toast('Failed to play recording', 'error');
    }
  }, [ensureAudioEl, progress, toast]);

  const pauseRecording = useCallback((callId) => {
    const audio = audioElsRef.current.get(callId);
    if (audio) {
      audio.pause();
      if (playingIdRef.current === callId) playingIdRef.current = null;
    }
  }, []);

  const seekRecording = useCallback((callId, time) => {
    const audio = audioElsRef.current.get(callId);
    if (audio) {
      audio.currentTime = time;
      setProgress((prev) => ({ ...prev, [callId]: { ...prev[callId], current: time } }));
    }
  }, []);

  const downloadRecording = useCallback(async (rec) => {
    try {
      const res = await API.get(`/api/recordings/${encodeURIComponent(rec.callId)}/audio`, { responseType: 'blob' });
      const blob = res.data;
      const url = URL.createObjectURL(blob);
      const filename = res.headers?.['content-disposition']?.match(/filename="([^"]+)"/)?.[1] || `otodial-${rec.number.replace(/\D/g, '')}-${new Date(rec.createdAt).toISOString().slice(0, 16).replace(/[-:T]/g, '')}.opus`;
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      await API.post(`/api/recordings/${encodeURIComponent(rec.callId)}/ack`);
      setRecordings((prev) => prev.filter((r) => r.callId !== rec.callId));
      toast('Saved to your Downloads');
    } catch (err) {
      if (err.response?.status === 404) {
        toast('Recording already deleted', 'error');
        setRecordings((prev) => prev.filter((r) => r.callId !== rec.callId));
      } else {
        toast('Download failed', 'error');
      }
    }
  }, [toast]);

  const deleteRecording = useCallback(async (rec) => {
    if (!window.confirm(`Delete recording from ${formatPhonePretty(rec.number)}? This cannot be undone.`)) return;
    try {
      await API.delete(`/api/recordings/${encodeURIComponent(rec.callId)}`);
      // Clean up audio element if exists
      const audio = audioElsRef.current.get(rec.callId);
      if (audio) {
        audio.pause();
        audio.src = '';
        URL.revokeObjectURL(audio.src);
        audioElsRef.current.delete(rec.callId);
      }
      if (playingIdRef.current === rec.callId) playingIdRef.current = null;
      setRecordings((prev) => prev.filter((r) => r.callId !== rec.callId));
      toast('Recording deleted');
    } catch {
      toast('Failed to delete', 'error');
    }
  }, [toast]);

  const handleSearchSubmit = (e) => {
    e.preventDefault();
    const params = new URLSearchParams();
    if (search) params.set('q', search);
    if (from) params.set('from', from);
    if (to) params.set('to', to);
    // Preserve callId if present
    if (urlCallId) params.set('callId', urlCallId);
    setSearchParams(params, { replace: true });
    fetchRecordings();
  };

  const handleRefresh = () => {
    fetchRecordings();
  };

  const statusBadge = (status) => (
    <span className={`inline-flex items-center px-2 py-0.5 rounded-full text-xs font-medium ${status === 'ready' ? 'bg-emerald-100 text-emerald-700 dark:bg-emerald-900/30 dark:text-emerald-300' : 'bg-amber-100 text-amber-700 dark:bg-amber-900/30 dark:text-amber-300'}`}>
      {status === 'ready' ? 'Ready' : 'Processing…'}
    </span>
  );

  const directionIcon = (dir) => dir === 'outbound' ? (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M17 8l4 4m0 0l-4 4m4-4H3" /></svg>
  ) : (
    <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M3 8l4 4m0 0l-4 4m4-4h14" /></svg>
  );

  const formatTime = (sec) => {
    if (!sec || isNaN(sec)) return '0:00';
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  return (
    <div className="p-4 pt-16 lg:p-6 space-y-6 max-w-5xl mx-auto">
      <div className="flex items-center justify-between gap-3">
        <h1 className="text-2xl font-semibold text-gray-900 dark:text-white">Recordings</h1>
        <button
          type="button"
          onClick={() => navigate('/dashboard')}
          className="text-sm font-medium text-indigo-600 dark:text-indigo-300 hover:underline"
        >
          Dashboard
        </button>
      </div>

      {/* Settings Card */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-200 dark:border-slate-700 p-5 lg:p-6 shadow-sm">
        <h2 className="text-lg font-medium text-gray-900 dark:text-white mb-4">Recording settings</h2>
        <div className="space-y-4">
          <label className="flex items-center justify-between">
            <div>
              <p className="font-medium text-gray-900 dark:text-white">Auto-record all calls</p>
              <p className="text-sm text-gray-500 dark:text-gray-400">Automatically start recording when a call connects</p>
            </div>
            <button
              role="switch"
              aria-checked={prefs.autoRecord}
              onClick={() => handleAutoRecordToggle(!prefs.autoRecord)}
              disabled={savingPref}
              className={`relative w-11 h-6 rounded-full transition-colors ${prefs.autoRecord ? 'bg-indigo-600' : 'bg-gray-200 dark:bg-gray-700'}`}
            >
              <span className={`absolute top-0.5 transition-transform ${prefs.autoRecord ? 'translate-x-5' : 'translate-x-0.5'} w-5 h-5 rounded-full bg-white shadow`} />
            </button>
          </label>
          <label className="flex items-center justify-between">
            <div>
              <p className="font-medium text-gray-900 dark:text-white">Recording disclosure beep</p>
              <p className="text-sm text-gray-500 dark:text-gray-400">Play a short beep to both parties when recording starts</p>
            </div>
            <button
              role="switch"
              aria-checked={prefs.disclosure === 'beep'}
              onClick={() => handleDisclosureToggle(prefs.disclosure !== 'beep')}
              disabled={savingPref}
              className={`relative w-11 h-6 rounded-full transition-colors ${prefs.disclosure === 'beep' ? 'bg-indigo-600' : 'bg-gray-200 dark:bg-gray-700'}`}
            >
              <span className={`absolute top-0.5 transition-transform ${prefs.disclosure === 'beep' ? 'translate-x-5' : 'translate-x-0.5'} w-5 h-5 rounded-full bg-white shadow`} />
            </button>
          </label>
          <label className="flex items-center justify-between">
            <div>
              <p className="font-medium text-gray-900 dark:text-white">Auto-download new recordings in this browser</p>
              <p className="text-sm text-gray-500 dark:text-gray-400">Automatically save recordings to your Downloads folder when they're ready</p>
            </div>
            <button
              role="switch"
              aria-checked={autoDownload}
              onClick={() => handleAutoDownloadToggle(!autoDownload)}
              className={`relative w-11 h-6 rounded-full transition-colors ${autoDownload ? 'bg-indigo-600' : 'bg-gray-200 dark:bg-gray-700'}`}
            >
              <span className={`absolute top-0.5 transition-transform ${autoDownload ? 'translate-x-5' : 'translate-x-0.5'} w-5 h-5 rounded-full bg-white shadow`} />
            </button>
          </label>
        </div>
        <p className="mt-4 text-xs text-gray-500 dark:text-gray-400">
          <strong>Legal note:</strong> Some states/countries require all parties to consent to recording. Keep the beep on unless you are sure consent isn't required.
        </p>
      </div>

      {/* Info Banner */}
      <div className="bg-blue-50 dark:bg-blue-900/20 border border-blue-200 dark:border-blue-800 rounded-xl p-4">
        <div className="flex items-start gap-3">
          <svg className="w-5 h-5 mt-0.5 text-blue-600 dark:text-blue-400 flex-shrink-0" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M13 16h-1v-4h-1m1-4h.01M21 12a9 9 0 11-18 0 9 9 0 0118 0z" /></svg>
          <div className="text-sm text-blue-800 dark:text-blue-200 space-y-1">
            <p>Recordings are kept on our servers for <strong>max 12 hours</strong> and deleted right after you download them.</p>
            <p>If your browser asks <strong>"Download multiple files"</strong>, click <strong>Allow</strong> (Chrome: Site settings → Automatic downloads → Allow for otodial.com).</p>
          </div>
        </div>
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
              placeholder="Number or contact name…"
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
          <button
            type="submit"
            className="px-4 py-2 bg-indigo-600 text-white rounded-lg hover:bg-indigo-700 transition-colors self-end"
          >
            Apply
          </button>
          <button
            type="button"
            onClick={handleRefresh}
            disabled={loading}
            className="px-4 py-2 bg-white dark:bg-slate-800 border border-gray-200 dark:border-slate-700 rounded-lg text-gray-700 dark:text-gray-300 hover:bg-gray-50 dark:hover:bg-slate-700 transition-colors self-end flex items-center gap-2"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 4v5h.582m15.356 2A8.001 8.001 0 004.582 9m0 0H9m11 11v-5h-.581m0 0a8.003 8.003 0 01-15.357-2m15.357 2H15" /></svg>
            Refresh
          </button>
        </div>
      </form>

      {/* Recordings List */}
      <div className="bg-white dark:bg-slate-800 rounded-2xl border border-gray-200 dark:border-slate-700 shadow-sm overflow-hidden">
        {loading ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">Loading recordings…</div>
        ) : error ? (
          <div className="p-8 text-center text-red-600 dark:text-red-400">{error}</div>
        ) : recordings.length === 0 ? (
          <div className="p-8 text-center text-gray-500 dark:text-gray-400">
            <svg className="w-12 h-12 mx-auto mb-3 text-gray-300 dark:text-gray-600" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.5} d="M9 19V6l12-3v13M9 19c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zm12-3c0 1.105-1.343 2-3 2s-3-.895-3-2 1.343-2 3-2 3 .895 3 2zM9 10l12-3" /></svg>
            <p>No recordings yet</p>
            <p className="text-xs mt-1">Recordings appear here after a call ends. They're kept for 12 hours.</p>
          </div>
        ) : (
          <div className="divide-y divide-gray-200 dark:divide-slate-700">
            {recordings.map((rec) => (
              <div
                key={rec.callId}
                id={`rec-${rec.callId}`}
                className={`p-4 lg:p-5 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors ${urlCallId === rec.callId ? 'bg-indigo-50 dark:bg-indigo-900/20' : ''}`}
              >
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0 text-indigo-600 dark:text-indigo-400">
                      {directionIcon(rec.direction)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-gray-900 dark:text-white truncate">{formatPhonePretty(rec.number)}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2 flex-wrap">
                        <span className="capitalize">{rec.direction}</span>
                        <span>·</span>
                        <span>{formatDateTime(rec.createdAt)}</span>
                        <span>·</span>
                        <span>{formatDuration(rec.durationSec)}</span>
                        <span>·</span>
                        <span>{formatBytes(rec.sizeBytes)}</span>
                      </p>
                    </div>
                  </div>
                  <div className="flex items-center gap-3 flex-wrap">
                    {statusBadge(rec.status)}
                    <span className="text-xs text-gray-500 dark:text-gray-400 whitespace-nowrap" title={rec.expiresAt}>
                      {timeUntil(rec.expiresAt)}
                    </span>
                    {rec.status === 'ready' && (
                      <>
                        {/* Inline Audio Player */}
                        <div className="flex items-center gap-2">
                          <button
                            onClick={() => playRecording(rec)}
                            disabled={playingIdRef.current === rec.callId}
                            className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
                            aria-label={playingIdRef.current === rec.callId ? 'Playing' : 'Play'}
                            title={playingIdRef.current === rec.callId ? 'Playing' : 'Play'}
                          >
                            {playingIdRef.current === rec.callId ? (
                              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" /></svg>
                            ) : (
                              <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                            )}
                          </button>
                          <button
                            onClick={() => pauseRecording(rec.callId)}
                            disabled={playingIdRef.current !== rec.callId}
                            className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50 hidden"
                            aria-label="Pause"
                            title="Pause"
                          >
                            <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" /></svg>
                          </button>
                          <div className="flex-1 max-w-xs min-w-0">
                            <input
                              type="range"
                              min="0"
                              max={progress[rec.callId]?.duration || 100}
                              value={progress[rec.callId]?.current || 0}
                              onChange={(e) => seekRecording(rec.callId, parseFloat(e.target.value))}
                              className="w-full h-1.5 bg-gray-200 dark:bg-gray-700 rounded-lg appearance-none accent-indigo-600 cursor-pointer"
                              aria-label="Seek"
                            />
                          </div>
                          <span className="text-xs font-mono text-gray-500 dark:text-gray-400 w-20 text-right">
                            {formatTime(progress[rec.callId]?.current)} / {formatTime(progress[rec.callId]?.duration)}
                          </span>
                        </div>
                        <button
                          onClick={() => downloadRecording(rec)}
                          className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                          aria-label="Download"
                          title="Download"
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                        </button>
                        {rec.hasTranscript && (
                          <a
                            href={`/transcripts?callId=${rec.callId}`}
                            className="p-2 rounded-lg text-gray-500 hover:text-indigo-600 dark:text-gray-400 dark:hover:text-indigo-400 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                            aria-label="View Transcript"
                            title="View Transcript"
                          >
                            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" /></svg>
                          </a>
                        )}
                      </>
                    )}
                    <button
                      onClick={() => deleteRecording(rec)}
                      className="p-2 rounded-lg text-gray-400 hover:text-red-500 hover:bg-red-50 dark:hover:bg-red-900/20 transition-colors"
                      aria-label="Delete"
                      title="Delete"
                    >
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 7l-.867 12.142A2 2 0 0116.138 21H7.862a2 2 0 01-1.995-1.858L5 7m5 4v6m4-6v6m1-10V4a1 1 0 00-1-1h-4a1 1 0 00-1 1v3M4 7h16" /></svg>
                    </button>
                  </div>
                </div>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

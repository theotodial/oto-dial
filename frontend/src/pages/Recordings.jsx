import { useCallback, useEffect, useRef, useState } from 'react';
import API from '../api';
import { formatPhonePretty } from '../utils/phoneFormat';
import { useToast } from '../context/ToastContext';

const RECORDINGS_POLL_MS = 30_000;
const AUTO_DL_KEY = 'otodial.rec.autodl';
const DONE_KEY = 'otodial.rec.done';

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
  const [prefs, setPrefs] = useState({ autoRecord: false, disclosure: 'beep' });
  const [recordings, setRecordings] = useState([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(null);
  const [savingPref, setSavingPref] = useState(false);
  const pollTimerRef = useRef(null);
  const isMountedRef = useRef(true);
  const audioRefs = useRef(new Map());
  const playingIdRef = useRef(null);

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
      const res = await API.get('/api/recordings');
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
  }, []);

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
      audioRefs.current.forEach((url) => URL.revokeObjectURL(url));
      audioRefs.current.clear();
    };
  }, [fetchPrefs, fetchRecordings, startPolling, stopPolling]);

  useEffect(() => {
    const onVis = () => {
      if (document.visibilityState === 'visible') fetchRecordings();
    };
    document.addEventListener('visibilitychange', onVis);
    return () => document.removeEventListener('visibilitychange', onVis);
  }, [fetchRecordings]);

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

  const playRecording = async (rec) => {
    const existingUrl = audioRefs.current.get(rec.callId);
    if (existingUrl && playingIdRef.current === rec.callId) {
      const audio = new Audio(existingUrl);
      audio.play().catch(() => {});
      return;
    }
    if (playingIdRef.current && playingIdRef.current !== rec.callId) {
      const prevAudio = new Audio(audioRefs.current.get(playingIdRef.current));
      prevAudio.pause();
    }
    try {
      const res = await API.get(`/api/recordings/${encodeURIComponent(rec.callId)}/audio`, { responseType: 'blob' });
      const blob = res.data;
      const url = URL.createObjectURL(blob);
      audioRefs.current.set(rec.callId, url);
      playingIdRef.current = rec.callId;
      const audio = new Audio(url);
      audio.play().catch(() => {});
      audio.onended = () => {
        if (playingIdRef.current === rec.callId) playingIdRef.current = null;
      };
    } catch {
      toast('Failed to play recording', 'error');
    }
  };

  const pauseRecording = (callId) => {
    const url = audioRefs.current.get(callId);
    if (url) {
      const audio = new Audio(url);
      audio.pause();
      playingIdRef.current = null;
    }
  };

  const downloadRecording = async (rec) => {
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
  };

  const deleteRecording = async (rec) => {
    if (!window.confirm(`Delete recording from ${formatPhonePretty(rec.number)}? This cannot be undone.`)) return;
    try {
      await API.delete(`/api/recordings/${encodeURIComponent(rec.callId)}`);
      setRecordings((prev) => prev.filter((r) => r.callId !== rec.callId));
      toast('Recording deleted');
    } catch {
      toast('Failed to delete', 'error');
    }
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

  return (
    <div className="p-4 lg:p-6 space-y-6 max-w-5xl mx-auto">
      <h1 className="text-2xl font-semibold text-gray-900 dark:text-white">Recordings</h1>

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
              <div key={rec.callId} className="p-4 lg:p-5 hover:bg-gray-50 dark:hover:bg-slate-700/50 transition-colors">
                <div className="flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
                  <div className="flex items-center gap-3 min-w-0">
                    <div className="w-10 h-10 rounded-full bg-indigo-100 dark:bg-indigo-900/30 flex items-center justify-center flex-shrink-0 text-indigo-600 dark:text-indigo-400">
                      {directionIcon(rec.direction)}
                    </div>
                    <div className="min-w-0">
                      <p className="font-medium text-gray-900 dark:text-white truncate">{formatPhonePretty(rec.number)}</p>
                      <p className="text-xs text-gray-500 dark:text-gray-400 flex items-center gap-2">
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
                        <button
                          onClick={() => playRecording(rec)}
                          disabled={playingIdRef.current === rec.callId}
                          className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
                          aria-label="Play"
                          title="Play"
                        >
                          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M8 5v14l11-7z" /></svg>
                        </button>
                        <button
                          onClick={() => pauseRecording(rec.callId)}
                          disabled={playingIdRef.current !== rec.callId}
                          className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors disabled:opacity-50"
                          aria-label="Pause"
                          title="Pause"
                        >
                          <svg className="w-5 h-5" fill="currentColor" viewBox="0 0 24 24"><path d="M6 4h4v16H6V4zm8 0h4v16h-4V4z" /></svg>
                        </button>
                        <button
                          onClick={() => downloadRecording(rec)}
                          className="p-2 rounded-lg text-gray-500 hover:text-gray-700 dark:text-gray-400 dark:hover:text-gray-200 hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
                          aria-label="Download"
                          title="Download"
                        >
                          <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
                        </button>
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

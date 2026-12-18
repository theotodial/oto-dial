import { useEffect, useRef, useState } from 'react';
import API from '../api';
import { useToast } from '../context/ToastContext';

const AUTO_DL_KEY = 'otodial.rec.autodl';
const DONE_KEY = 'otodial.rec.done';
const POLL_MS = 60_000;
const MAX_DONE_ENTRIES = 200;
const DOWNLOAD_GAP_MS = 1_200;

function getDoneSet() {
  try {
    const raw = localStorage.getItem(DONE_KEY);
    return raw ? new Set(JSON.parse(raw)) : new Set();
  } catch {
    return new Set();
  }
}

function saveDoneSet(set) {
  try {
    const arr = Array.from(set).slice(-MAX_DONE_ENTRIES);
    localStorage.setItem(DONE_KEY, JSON.stringify(arr));
  } catch {
    // ignore quota errors
  }
}

export default function RecordingAutoDownloader() {
  const { toast } = useToast();
  const runningRef = useRef(false);
  const backoffRef = useRef(1);
  const [mounted, setMounted] = useState(false);

  useEffect(() => {
    setMounted(true);
    // Gate entire polling effect when auto-download is disabled
    if (localStorage.getItem(AUTO_DL_KEY) === '0') return;

    const runPass = async () => {
      if (runningRef.current) return;
      if (localStorage.getItem(AUTO_DL_KEY) === '0') return;
      runningRef.current = true;

      try {
        const res = await API.get('/api/recordings');
        if (!res.data?.success || !Array.isArray(res.data.recordings)) {
          runningRef.current = false;
          return;
        }

        const done = getDoneSet();
        const readyItems = res.data.recordings.filter(
          (r) => r.status === 'ready' && !done.has(r.callId)
        );

        for (const rec of readyItems) {
          // Check gate before each item
          if (localStorage.getItem(AUTO_DL_KEY) === '0') break;

          let itemBackoff = 1;
          let success = false;

          while (!success && localStorage.getItem(AUTO_DL_KEY) !== '0') {
            try {
              const audioRes = await API.get(`/api/recordings/${encodeURIComponent(rec.callId)}/audio`, { responseType: 'blob' });
              const blob = audioRes.data;

              // Only proceed if blob is valid and has size > 0
              if (!blob || blob.size === 0) {
                throw new Error('Empty blob');
              }

              const url = URL.createObjectURL(blob);
              const filename = audioRes.headers?.['content-disposition']?.match(/filename="([^"]+)"/)?.[1] || `otodial-${rec.number.replace(/\D/g, '')}-${new Date(rec.createdAt).toISOString().slice(0, 16).replace(/[-:T]/g, '')}.opus`;
              const a = document.createElement('a');
              a.href = url;
              a.download = filename;
              document.body.appendChild(a);
              a.click();
              document.body.removeChild(a);
              URL.revokeObjectURL(url);

              // Ack only after blob fully fetched and download triggered
              await API.post(`/api/recordings/${encodeURIComponent(rec.callId)}/ack`);
              done.add(rec.callId);
              saveDoneSet(done);

              success = true;
              itemBackoff = 1;
            } catch (err) {
              if (err.response?.status === 401) {
                localStorage.setItem(AUTO_DL_KEY, '0');
                toast('Auto-download disabled: session expired', 'error');
                break;
              }
              if (err.response?.status === 404) {
                // Recording already gone, mark as done
                done.add(rec.callId);
                saveDoneSet(done);
                success = true;
                break;
              }
              // Per-item backoff, don't stall other recordings
              await new Promise((r) => setTimeout(r, 5_000 * itemBackoff));
              itemBackoff = Math.min(itemBackoff + 1, 5);
            }
          }

          // Gap between downloads
          if (localStorage.getItem(AUTO_DL_KEY) !== '0') {
            await new Promise((r) => setTimeout(r, DOWNLOAD_GAP_MS));
          }
        }
        backoffRef.current = 1;
      } catch (err) {
        if (err.response?.status === 401) {
          localStorage.setItem(AUTO_DL_KEY, '0');
          toast('Auto-download disabled: session expired', 'error');
        }
        // Global backoff on list fetch failure
        await new Promise((r) => setTimeout(r, 5_000 * backoffRef.current));
        backoffRef.current = Math.min(backoffRef.current + 1, 5);
      } finally {
        runningRef.current = false;
      }
    };

    const schedule = () => {
      if (document.visibilityState === 'visible') runPass();
    };

    const timer = setInterval(schedule, POLL_MS);
    window.addEventListener('focus', schedule);
    document.addEventListener('visibilitychange', schedule);
    schedule();

    return () => {
      clearInterval(timer);
      window.removeEventListener('focus', schedule);
      document.removeEventListener('visibilitychange', schedule);
    };
  }, [toast]);

  if (!mounted) return null;

  // Don't render UI when auto-download is disabled
  const autoDownload = localStorage.getItem(AUTO_DL_KEY) !== '0';
  if (!autoDownload) return null;

  return (
    <div
      className="fixed bottom-4 right-4 z-50 animate-slide-up"
      role="status"
      aria-live="polite"
    >
      <div className="bg-slate-800 dark:bg-slate-200 text-white dark:text-slate-800 px-4 py-2.5 rounded-xl shadow-lg flex items-center gap-3 max-w-xs">
        <svg className="w-5 h-5 text-emerald-400" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 16v1a3 3 0 003 3h10a3 3 0 003-3v-1m-4-4l-4 4m0 0l-4-4m4 4V4" /></svg>
        <span className="text-sm font-medium">Auto-downloading recordings…</span>
        <button
          onClick={() => localStorage.setItem(AUTO_DL_KEY, '0')}
          className="ml-auto p-1 text-white/60 hover:text-white dark:text-slate-500 dark:hover:text-slate-800"
          aria-label="Disable auto-download"
        >
          <svg className="w-4 h-4" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M6 18L18 6M6 6l12 12" /></svg>
        </button>
      </div>
    </div>
  );
}

import { useState, useEffect, useRef } from 'react';
import { Play, Pause, Download, Trash2, FileText, X, Loader2, Volume2 } from 'lucide-react';
import API from '../api';

function fmtTime(sec) {
  const s = Math.max(0, Math.floor(Number(sec) || 0));
  const m = Math.floor(s / 60);
  const r = s % 60;
  return `${String(m).padStart(2, '0')}:${String(r).padStart(2, '0')}`;
}

export default function CallHistoryMediaModal({ open, call, title, onClose, onOpenTranscript, onRecordingRemoved }) {
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState('');
  const [blobUrl, setBlobUrl] = useState(null);
  const [playing, setPlaying] = useState(false);
  const [currentTime, setCurrentTime] = useState(0);
  const [duration, setDuration] = useState(0);
  const [busy, setBusy] = useState(false);
  const audioRef = useRef(null);

  const callId = call?._id || call?.id;

  useEffect(() => {
    if (!open || !callId || !call?.hasRecording) return;
    let active = true;
    let createdUrl = null;
    setLoading(true);
    setError('');
    setPlaying(false);
    setCurrentTime(0);

    const token = localStorage.getItem('token') || sessionStorage.getItem('token') || '';
    fetch(`/api/recordings/${encodeURIComponent(callId)}/audio`, {
      headers: token ? { Authorization: `Bearer ${token}` } : {},
    })
      .then(async (res) => {
        if (!res.ok) throw new Error(res.status === 404 ? 'Recording expired or already downloaded' : `HTTP ${res.status}`);
        return res.blob();
      })
      .then((blob) => {
        if (!active) return;
        createdUrl = URL.createObjectURL(blob);
        setBlobUrl(createdUrl);
        const audio = new Audio(createdUrl);
        audioRef.current = audio;
        audio.onloadedmetadata = () => {
          if (active && Number.isFinite(audio.duration)) setDuration(audio.duration);
        };
        audio.ontimeupdate = () => {
          if (active) setCurrentTime(audio.currentTime || 0);
        };
        audio.onended = () => {
          if (active) setPlaying(false);
        };
      })
      .catch((e) => {
        if (active) setError(e?.message || 'Could not load recording');
      })
      .finally(() => {
        if (active) setLoading(false);
      });

    return () => {
      active = false;
      if (audioRef.current) {
        audioRef.current.pause();
        audioRef.current = null;
      }
      if (createdUrl) URL.revokeObjectURL(createdUrl);
    };
  }, [open, callId, call?.hasRecording]);

  if (!open || !call) return null;

  const togglePlay = () => {
    const a = audioRef.current;
    if (!a) return;
    if (playing) {
      a.pause();
      setPlaying(false);
    } else {
      a.play().then(() => setPlaying(true)).catch(() => setError('Playback blocked by browser'));
    }
  };

  const handleSeek = (e) => {
    const val = Number(e.target.value);
    if (audioRef.current && Number.isFinite(val)) {
      audioRef.current.currentTime = val;
      setCurrentTime(val);
    }
  };

  const handleDownload = async () => {
    if (!blobUrl || !callId) return;
    setBusy(true);
    try {
      const a = document.createElement('a');
      a.href = blobUrl;
      const safeNum = String(title || callId).replace(/[^0-9A-Za-z_-]/g, '');
      a.download = `otodial-${safeNum || callId}.opus`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      await API.post(`/recordings/${encodeURIComponent(callId)}/ack`).catch(() => {});
      onRecordingRemoved?.(callId, 'delivered');
    } finally {
      setBusy(false);
    }
  };

  const handleDelete = async () => {
    if (!callId) return;
    setBusy(true);
    try {
      await API.delete(`/recordings/${encodeURIComponent(callId)}`);
      onRecordingRemoved?.(callId, 'discarded');
      onClose?.();
    } catch (e) {
      setError(e?.message || 'Delete failed');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 bg-black/55 z-50 flex items-center justify-center p-4" onClick={onClose}>
      <div
        className="bg-white dark:bg-slate-900 border border-gray-200 dark:border-slate-700 rounded-2xl shadow-2xl max-w-md w-full p-5"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-start justify-between gap-3 mb-4">
          <div className="min-w-0">
            <h3 className="text-base font-semibold text-gray-900 dark:text-white truncate">{title || 'Call recording'}</h3>
            <p className="text-xs text-gray-500 dark:text-slate-400 mt-0.5">
              {call.direction === 'inbound' ? 'Incoming' : 'Outgoing'}
              {call.durationFormatted ? ` · ${call.durationFormatted}` : ''}
            </p>
          </div>
          <button
            type="button"
            onClick={onClose}
            className="p-1.5 rounded-lg text-gray-400 hover:text-gray-700 dark:hover:text-white hover:bg-gray-100 dark:hover:bg-slate-800"
            aria-label="Close"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <div className="rounded-xl bg-gray-50 dark:bg-slate-800/70 border border-gray-200/80 dark:border-slate-700/80 p-4 mb-4">
          <div className="flex items-center gap-2 text-xs font-medium text-gray-600 dark:text-slate-300 mb-3">
            <Volume2 className="w-4 h-4 text-indigo-500" />
            <span>Call Recording (Opus)</span>
          </div>

          {!call.hasRecording ? (
            <p className="text-sm text-gray-500 dark:text-slate-400">
              {call.recordingDelivered
                ? 'This recording was already downloaded to your device and removed from the server.'
                : 'No recording is available on the server for this call.'}
            </p>
          ) : loading ? (
            <div className="flex items-center gap-2 text-sm text-gray-500 dark:text-slate-400 py-2">
              <Loader2 className="w-4 h-4 animate-spin" /> Loading audio…
            </div>
          ) : error ? (
            <p className="text-sm text-red-500">{error}</p>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center gap-3">
                <button
                  type="button"
                  onClick={togglePlay}
                  className="w-10 h-10 rounded-full bg-indigo-600 hover:bg-indigo-700 text-white flex items-center justify-center shrink-0 transition"
                  aria-label={playing ? 'Pause' : 'Play'}
                >
                  {playing ? <Pause className="w-4 h-4" /> : <Play className="w-4 h-4 ml-0.5" />}
                </button>
                <div className="flex-1 min-w-0">
                  <input
                    type="range"
                    min={0}
                    max={duration || call.recordingDurationSec || 1}
                    step={0.1}
                    value={currentTime}
                    onChange={handleSeek}
                    className="w-full accent-indigo-600 cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] text-gray-500 dark:text-slate-400 tabular-nums">
                    <span>{fmtTime(currentTime)}</span>
                    <span>{fmtTime(duration || call.recordingDurationSec || 0)}</span>
                  </div>
                </div>
              </div>

              <div className="flex items-center gap-2 pt-1">
                <button
                  type="button"
                  disabled={busy || !blobUrl}
                  onClick={handleDownload}
                  className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium bg-indigo-600 hover:bg-indigo-700 text-white disabled:opacity-50"
                >
                  <Download className="w-3.5 h-3.5" /> Save to device
                </button>
                <button
                  type="button"
                  disabled={busy}
                  onClick={handleDelete}
                  className="inline-flex items-center justify-center gap-1.5 px-3 py-2 rounded-lg text-xs font-medium border border-red-200 dark:border-red-900/60 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 disabled:opacity-50"
                >
                  <Trash2 className="w-3.5 h-3.5" /> Delete
                </button>
              </div>
            </div>
          )}
        </div>

        <div className="flex items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onClose?.();
              onOpenTranscript?.(call);
            }}
            className="flex-1 inline-flex items-center justify-center gap-1.5 px-3 py-2.5 rounded-xl text-xs font-medium bg-gray-100 dark:bg-slate-800 hover:bg-gray-200 dark:hover:bg-slate-700 text-gray-900 dark:text-white"
          >
            <FileText className="w-3.5 h-3.5" />
            {call.hasTranscript ? 'View Transcript' : 'Transcript'}
          </button>
        </div>
      </div>
    </div>
  );
}

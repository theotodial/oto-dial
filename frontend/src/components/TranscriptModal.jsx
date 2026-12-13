import { useEffect, useState, useRef, useCallback } from 'react';
import { X, Copy, Check, Loader2, FileText, AlertCircle, PlayCircle } from 'lucide-react';
import API from '../api';

export default function TranscriptModal({ callId, open, onClose, title = 'Transcript' }) {
  const [status, setStatus] = useState(null);
  const [transcript, setTranscript] = useState(null);
  const [recordingAvailable, setRecordingAvailable] = useState(false);
  const [loading, setLoading] = useState(false);
  const [generating, setGenerating] = useState(false);
  const [showFullText, setShowFullText] = useState(false);
  const [copyFeedback, setCopyFeedback] = useState(false);
  const [error, setError] = useState(null);

  const pollTimerRef = useRef(null);
  const pollAttemptsRef = useRef(0);
  const isMountedRef = useRef(true);

  const fetchTranscript = useCallback(async () => {
    if (!callId) return;
    setLoading(true);
    setError(null);
    try {
      const res = await API.get(`/api/calls/${encodeURIComponent(callId)}/transcript`);
      const data = res.data;
      setStatus(data.status);
      setTranscript(data.transcript);
      setRecordingAvailable(data.recordingAvailable);
      if (data.status === 'processing') {
        startPolling();
      } else {
        stopPolling();
      }
    } catch (err) {
      if (err.response?.status === 404) {
        setStatus('not_found');
        setRecordingAvailable(false);
      } else {
        setError('Failed to load transcript');
      }
      stopPolling();
    } finally {
      setLoading(false);
    }
  }, [callId]);

  const startPolling = useCallback(() => {
    stopPolling();
    pollAttemptsRef.current = 0;
    const poll = async () => {
      if (!isMountedRef.current || pollAttemptsRef.current >= 60) {
        stopPolling();
        return;
      }
      pollAttemptsRef.current++;
      try {
        const res = await API.get(`/api/calls/${encodeURIComponent(callId)}/transcript`);
        const data = res.data;
        setStatus(data.status);
        setTranscript(data.transcript);
        setRecordingAvailable(data.recordingAvailable);
        if (data.status !== 'processing') {
          stopPolling();
        }
      } catch {
        stopPolling();
      }
    };
    pollTimerRef.current = setInterval(poll, 5000);
  }, [callId]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  const handleGenerate = async () => {
    setGenerating(true);
    setError(null);
    try {
      await API.post(`/api/calls/${encodeURIComponent(callId)}/transcript`);
      setStatus('processing');
      startPolling();
    } catch (err) {
      setError('Failed to generate transcript');
      setStatus('failed');
    } finally {
      setGenerating(false);
    }
  };

  const handleCopy = async () => {
    if (!transcript?.text) return;
    try {
      await navigator.clipboard.writeText(transcript.text);
      setCopyFeedback(true);
      setTimeout(() => setCopyFeedback(false), 2000);
    } catch {
      setError('Failed to copy');
    }
  };

  const formatTime = (sec) => {
    const m = Math.floor(sec / 60).toString().padStart(2, '0');
    const s = Math.floor(sec % 60).toString().padStart(2, '0');
    return `${m}:${s}`;
  };

  useEffect(() => {
    isMountedRef.current = true;
    if (open) {
      fetchTranscript();
    } else {
      stopPolling();
      setStatus(null);
      setTranscript(null);
      setRecordingAvailable(false);
      setError(null);
    }
    return () => {
      isMountedRef.current = false;
      stopPolling();
    };
  }, [open, fetchTranscript, stopPolling]);

  useEffect(() => {
    const handleKeyDown = (e) => {
      if (e.key === 'Escape' && open) onClose();
    };
    if (open) {
      document.addEventListener('keydown', handleKeyDown);
      document.body.style.overflow = 'hidden';
    }
    return () => {
      document.removeEventListener('keydown', handleKeyDown);
      document.body.style.overflow = '';
    };
  }, [open, onClose]);

  if (!open) return null;

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-black/50 dark:bg-black/70"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="transcript-title"
    >
      <div
        className="w-full max-w-3xl max-h-[90vh] bg-white dark:bg-gray-900 rounded-xl shadow-xl overflow-hidden flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-200 dark:border-gray-700">
          <h2 id="transcript-title" className="text-lg font-semibold text-gray-900 dark:text-white">
            {title}
          </h2>
          <button
            onClick={onClose}
            className="p-2 text-gray-400 hover:text-gray-600 dark:hover:text-gray-300 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800 transition-colors"
            aria-label="Close"
          >
            <X size={20} />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto p-6 space-y-4">
          {loading && (
            <div className="flex items-center justify-center py-12">
              <Loader2 className="w-8 h-8 animate-spin text-blue-600" />
              <span className="ml-3 text-gray-600 dark:text-gray-400">Loading transcript...</span>
            </div>
          )}

          {error && !loading && (
            <div className="flex items-center gap-3 p-4 bg-red-50 dark:bg-red-900/30 border border-red-200 dark:border-red-800 rounded-lg text-red-700 dark:text-red-300">
              <AlertCircle size={20} className="flex-shrink-0" />
              <span>{error}</span>
            </div>
          )}

          {status === 'not_found' && !loading && !recordingAvailable && (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <FileText className="w-16 h-16 text-gray-300 dark:text-gray-600 mb-4" />
              <p className="text-gray-600 dark:text-gray-400 text-lg">
                No recording available for this call
              </p>
            </div>
          )}

          {(status === 'not_found' && recordingAvailable) || status === 'failed' ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <AlertCircle className="w-16 h-16 text-amber-500 mb-4" />
              <p className="text-gray-600 dark:text-gray-400 mb-4">
                {status === 'failed' ? 'Transcript generation failed' : 'Transcript not yet generated'}
              </p>
              <button
                onClick={handleGenerate}
                disabled={generating}
                className="px-6 py-3 bg-blue-600 text-white rounded-lg hover:bg-blue-700 disabled:opacity-50 disabled:cursor-not-allowed transition-colors flex items-center gap-2"
              >
                {generating ? (
                  <>
                    <Loader2 className="w-5 h-5 animate-spin" />
                    Generating...
                  </>
                ) : (
                  <>
                    <PlayCircle size={18} />
                    Generate transcript
                  </>
                )}
              </button>
            </div>
          ) : status === 'processing' ? (
            <div className="flex flex-col items-center justify-center py-12 text-center">
              <Loader2 className="w-16 h-16 animate-spin text-blue-600 mb-4" />
              <p className="text-gray-600 dark:text-gray-400">Processing transcript...</p>
              <p className="text-sm text-gray-500 dark:text-gray-500 mt-2">
                Attempt {pollAttemptsRef.current} of 60
              </p>
            </div>
          ) : transcript ? (
            <>
              <div className="flex items-center justify-between">
                <div className="flex items-center gap-4 text-sm text-gray-600 dark:text-gray-400">
                  <span>Duration: {formatTime(transcript.durationSec || 0)}</span>
                  {transcript.language && <span>Language: {transcript.language}</span>}
                </div>
                <div className="flex items-center gap-2">
                  <button
                    onClick={handleCopy}
                    className="px-3 py-1.5 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors flex items-center gap-1.5"
                    aria-label="Copy full transcript"
                  >
                    <Copy size={16} />
                    <span>{copyFeedback ? 'Copied' : 'Copy'}</span>
                  </button>
                  <button
                    onClick={() => setShowFullText(!showFullText)}
                    className="px-3 py-1.5 text-sm bg-gray-100 dark:bg-gray-800 text-gray-700 dark:text-gray-300 rounded-lg hover:bg-gray-200 dark:hover:bg-gray-700 transition-colors"
                  >
                    {showFullText ? 'Show segments' : 'Show full text'}
                  </button>
                </div>
              </div>

              {showFullText ? (
                <div className="prose prose-sm dark:prose-invert max-w-none bg-gray-50 dark:bg-gray-800/50 p-4 rounded-lg whitespace-pre-wrap text-gray-900 dark:text-white">
                  {transcript.text}
                </div>
              ) : (
                <div className="space-y-3 max-h-[60vh] overflow-y-auto">
                  {transcript.segments?.map((seg, idx) => (
                    <div
                      key={idx}
                      className="flex gap-3 p-3 bg-gray-50 dark:bg-gray-800/50 rounded-lg hover:bg-gray-100 dark:hover:bg-gray-800/50 transition-colors"
                    >
                      <span className="text-sm font-mono text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                        {formatTime(seg.start)}
                      </span>
                      <span className="text-sm font-mono text-gray-500 dark:text-gray-400 w-16 flex-shrink-0">
                        {formatTime(seg.end)}
                      </span>
                      <p className="flex-1 text-gray-900 dark:text-white text-sm leading-relaxed">
                        {seg.text}
                      </p>
                    </div>
                  ))}
                </div>
              )}
            </>
          ) : null}
        </div>
      </div>
    </div>
  );
}

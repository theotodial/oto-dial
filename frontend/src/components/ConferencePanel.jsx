import { useCallback, useEffect, useRef, useState } from 'react';
import { useCall } from '../context/CallContext';
import API from '../api';
import { CheckIcon, PhoneGlyph, UserPlusIcon, XIcon, AlertIcon } from './dialer/icons';

function formatPhonePretty(num) {
  const d = String(num || '').replace(/[^\d]/g, '');
  if (d.length === 10) return `(${d.slice(0, 3)}) ${d.slice(3, 6)}-${d.slice(6)}`;
  if (d.length === 11 && d.startsWith('1')) return `+1 (${d.slice(1, 4)}) ${d.slice(4, 7)}-${d.slice(7)}`;
  return num;
}

function normalizeToE164(raw) {
  const d = String(raw || '').replace(/[^\d]/g, '');
  let ten = null;
  if (d.length === 10) ten = d;
  else if (d.length === 11 && d.startsWith('1')) ten = d.slice(1);
  if (!ten || !/^[2-9]\d{2}[2-9]\d{6}$/.test(ten)) return null;
  return `+1${ten}`;
}

export default function ConferencePanel({ onClose }) {
  const {
    activeCallId,
    activeFromNumber,
    isActive,
    supportsConference,
  } = useCall();

  const [conference, setConference] = useState(null);
  const [participants, setParticipants] = useState([]);
  const [status, setStatus] = useState(null);
  const [toNumber, setToNumber] = useState('');
  const [error, setError] = useState(null);
  const [creating, setCreating] = useState(false);
  const [adding, setAdding] = useState(false);
  const [ending, setEnding] = useState(false);
  const [muting, setMuting] = useState({});
  const [kicking, setKicking] = useState({});
  const pollTimerRef = useRef(null);
  const mountedRef = useRef(true);

  const clearError = useCallback(() => setError(null), []);

  const fetchActive = useCallback(async () => {
    try {
      const res = await API.get('/api/conference/active');
      if (res.data?.success && res.data?.conference && (!activeCallId || res.data.conference.callId === activeCallId)) {
        setConference(res.data.conference);
        setStatus(res.data.conference.status);
        if (res.data.conference.participants) {
          setParticipants(res.data.conference.participants);
        }
      }
    } catch (e) {
      // ignore
    }
  }, [activeCallId]);

  const fetchParticipants = useCallback(async (confId) => {
    if (!confId) return;
    try {
      const res = await API.get(`/api/conference/${confId}/participants`);
      if (res.data?.success) {
        setParticipants(res.data.participants || []);
        setStatus(res.data.status);
        if (res.data.status === 'ended') {
          stopPolling();
          setConference(null);
        }
      }
    } catch (e) {
      // ignore
    }
  }, []);

  const startPolling = useCallback((confId) => {
    stopPolling();
    pollTimerRef.current = setInterval(() => {
      if (mountedRef.current) fetchParticipants(confId);
    }, 3000);
  }, [fetchParticipants]);

  const stopPolling = useCallback(() => {
    if (pollTimerRef.current) {
      clearInterval(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchActive();
    return () => {
      mountedRef.current = false;
      stopPolling();
    };
  }, [fetchActive, stopPolling]);

  useEffect(() => {
    if (conference?.id) {
      startPolling(conference.id);
    } else {
      stopPolling();
    }
    return () => stopPolling();
  }, [conference?.id, startPolling, stopPolling]);

  const createConference = useCallback(async () => {
    if (creating) return false;
    setCreating(true);
    clearError();
    try {
      const res = await API.post('/api/conference', activeCallId ? { callId: activeCallId } : {});
      if (res.data?.success && res.data?.conference) {
        setConference(res.data.conference);
        setStatus(res.data.conference.status);
        if (res.data.conference.participants) {
          setParticipants(res.data.conference.participants);
        }
        return true;
      }
      setError(res.data?.error || 'Failed to create conference');
      return false;
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Failed to create conference');
      return false;
    } finally {
      setCreating(false);
    }
  }, [activeCallId, creating, clearError]);

  const addParticipant = useCallback(async () => {
    const to = normalizeToE164(toNumber);
    if (!to || adding) return;
    setAdding(true);
    clearError();
    try {
      let conf = conference;
      if (!conf) {
        const created = await createConference();
        if (!created) return;
        conf = conference;
      }
      if (!conf?.id) return;
      const res = await API.post(`/api/conference/${conf.id}/participants`, {
        to,
        ...(activeFromNumber ? { callerId: activeFromNumber } : {}),
      });
      if (res.data?.success) {
        setToNumber('');
        await fetchParticipants(conf.id);
      } else {
        setError(res.data?.error || 'Failed to add participant');
      }
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Failed to add participant');
    } finally {
      setAdding(false);
    }
  }, [toNumber, activeFromNumber, adding, conference, createConference, fetchParticipants, clearError]);

  const toggleMute = useCallback(async (memberId, currentlyMuted) => {
    setMuting((prev) => ({ ...prev, [memberId]: true }));
    clearError();
    try {
      const action = currentlyMuted ? 'unmute' : 'mute';
      const res = await API.post(`/api/conference/${conference.id}/participants/${memberId}/${action}`);
      if (res.data?.success) {
        await fetchParticipants(conference.id);
      } else {
        setError(res.data?.error || 'Failed to toggle mute');
      }
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Failed to toggle mute');
    } finally {
      setMuting((prev) => ({ ...prev, [memberId]: false }));
    }
  }, [conference?.id, fetchParticipants, clearError]);

  const kickParticipant = useCallback(async (memberId) => {
    setKicking((prev) => ({ ...prev, [memberId]: true }));
    clearError();
    try {
      const res = await API.post(`/api/conference/${conference.id}/participants/${memberId}/kick`);
      if (res.data?.success) {
        await fetchParticipants(conference.id);
      } else {
        setError(res.data?.error || 'Failed to remove participant');
      }
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Failed to remove participant');
    } finally {
      setKicking((prev) => ({ ...prev, [memberId]: false }));
    }
  }, [conference?.id, fetchParticipants, clearError]);

  const endConference = useCallback(async () => {
    if (!conference?.id || ending) return;
    if (!window.confirm('End the conference and disconnect all participants?')) return;
    setEnding(true);
    clearError();
    try {
      const res = await API.delete(`/api/conference/${conference.id}`);
      if (res.data?.success) {
        setConference(null);
        setParticipants([]);
        setStatus(null);
        onClose?.();
      } else {
        setError(res.data?.error || 'Failed to end conference');
      }
    } catch (e) {
      setError(e?.response?.data?.error || e?.message || 'Failed to end conference');
    } finally {
      setEnding(false);
    }
  }, [conference?.id, ending, onClose, clearError]);

  const canAdd = toNumber.trim().length >= 10 && isActive && !adding && !creating;

  return (
    <div className="w-full max-w-sm mx-auto bg-slate-900/95 dark:bg-slate-900/95 backdrop-blur-sm rounded-2xl border border-white/10 shadow-2xl overflow-hidden">
      <div className="flex items-center justify-between px-4 py-3 border-b border-white/10">
        <h3 className="font-semibold text-white flex items-center gap-2">
          <UserPlusIcon className="w-5 h-5 text-indigo-400" />
          Conference
        </h3>
        <button
          type="button"
          onClick={onClose}
          className="p-1.5 rounded-lg text-white/60 hover:text-white hover:bg-white/10 transition-colors"
          aria-label="Close conference panel"
        >
          <XIcon className="w-5 h-5" />
        </button>
      </div>

      <div className="p-4 space-y-4">
        {!conference ? (
          <div className="text-center py-2">
            <p className="text-sm text-white/60 mb-3">No active conference. Add a person to start one.</p>
          </div>
        ) : (
          <div className="flex items-center gap-2 text-xs text-white/50 px-1">
            <span className="flex items-center gap-1">
              <span className={`w-1.5 h-1.5 rounded-full ${status === 'active' ? 'bg-emerald-400' : 'bg-amber-300'}`} />
              {status || 'active'}
            </span>
            <span>·</span>
            <span>{participants.length} participant{participants.length !== 1 ? 's' : ''}</span>
          </div>
        )}

        <div className="flex gap-2">
          <input
            type="tel"
            value={toNumber}
            onChange={(e) => setToNumber(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && canAdd && addParticipant()}
            placeholder="Enter US number (10 digits or +1...)"
            className="flex-1 px-3 py-2.5 rounded-xl bg-slate-800/50 border border-white/10 text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-indigo-500/50 focus:border-transparent text-sm"
            disabled={adding || creating}
            aria-label="Phone number to add"
          />
          <button
            type="button"
            onClick={addParticipant}
            disabled={!canAdd}
            className="px-4 py-2.5 rounded-xl bg-indigo-500 text-white text-sm font-medium hover:bg-indigo-400 active:bg-indigo-600 disabled:opacity-40 disabled:cursor-not-allowed transition-colors flex items-center gap-1.5"
            aria-label="Add to call"
          >
            <UserPlusIcon className="w-4 h-4" />
            <span className="hidden sm:inline">Add</span>
          </button>
        </div>

        {error && (
          <div role="alert" className="text-xs text-rose-200 bg-rose-500/15 border border-rose-400/20 rounded-xl px-3 py-2 flex items-center justify-between">
            <span>{error}</span>
            <button type="button" onClick={clearError} className="text-rose-300 hover:text-white p-0.5" aria-label="Dismiss error">
              <AlertIcon className="w-4 h-4" />
            </button>
          </div>
        )}

        {conference && participants.length > 0 && (
          <div className="max-h-64 overflow-y-auto space-y-2 border-t border-white/10 pt-3">
            {participants.map((p) => (
              <div
                key={p.memberId}
                className="flex items-center justify-between px-2 py-2.5 rounded-xl bg-slate-800/50 border border-white/5"
              >
                <div className="flex items-center gap-3 min-w-0 flex-1">
                  <div className="flex items-center gap-2">
                    <PhoneGlyph className="w-5 h-5 text-white/50 flex-shrink-0" />
                    <div className="min-w-0">
                      <p className="text-sm font-medium text-white truncate">{p.name || formatPhonePretty(p.number)}</p>
                      <p className="text-xs text-white/50 truncate">{formatPhonePretty(p.number)}</p>
                    </div>
                  </div>
                  {p.talking && (
                    <span className="flex items-center gap-1 text-xs text-emerald-300 bg-emerald-500/10 px-2 py-0.5 rounded-full animate-pulse">
                      <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                      Talking
                    </span>
                  )}
                </div>
                <div className="flex items-center gap-1.5 ml-2 flex-shrink-0">
                  <button
                    type="button"
                    onClick={() => toggleMute(p.memberId, p.muted)}
                    disabled={muting[p.memberId]}
                    className="p-2 rounded-lg text-white/70 hover:text-white hover:bg-white/10 transition-colors disabled:opacity-40"
                    aria-label={p.muted ? 'Unmute' : 'Mute'}
                    title={p.muted ? 'Unmute' : 'Mute'}
                  >
                    {p.muted ? (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h15a1 1 0 011 1v4a1 1 0 01-1 1h-1.586l4.707 4.707a1 1 0 01-1.414 1.414l-3.293-3.293a1 1 0 00-1.414 0L9.414 19.707a1 1 0 01-1.414 0l-3.293 3.293a1 1 0 01-1.414-1.414L10.586 15H5.586z" /><line x1="1" y1="1" x2="23" y2="23" stroke="currentColor" strokeWidth={2} /></svg>
                    ) : (
                      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24"><path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" /></svg>
                    )}
                  </button>
                  <button
                    type="button"
                    onClick={() => kickParticipant(p.memberId)}
                    disabled={kicking[p.memberId]}
                    className="p-2 rounded-lg text-white/70 hover:text-rose-300 hover:bg-rose-500/10 transition-colors disabled:opacity-40"
                    aria-label="Remove participant"
                    title="Remove"
                  >
                    <XIcon className="w-5 h-5" />
                  </button>
                </div>
              </div>
            ))}
          </div>
        )}

        {conference && participants.length === 0 && (
          <p className="text-center text-sm text-white/50 py-4">No participants yet. Add someone to join the conference.</p>
        )}

        {conference && (
          <button
            type="button"
            onClick={endConference}
            disabled={ending}
            className="w-full py-2.5 rounded-xl bg-rose-500/20 border border-rose-400/30 text-rose-200 text-sm font-medium hover:bg-rose-500/30 hover:border-rose-400/50 active:bg-rose-500/40 disabled:opacity-40 disabled:cursor-not-allowed transition-all flex items-center justify-center gap-2"
          >
            <AlertIcon className="w-5 h-5" />
            <span>End Conference</span>
          </button>
        )}
      </div>
    </div>
  );
}


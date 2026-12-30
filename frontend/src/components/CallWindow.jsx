import { useCallback, useEffect, useRef, useState } from 'react';
import { useCall, CALL_STATES } from '../context/CallContext';
import InCallKeypad, { dtmfDigitFromKeyboardEvent } from './InCallKeypad';
import CallerAvatar from './dialer/CallerAvatar';
import AudioDeviceMenu from './dialer/AudioDeviceMenu';
import ConferencePanel from './ConferencePanel';
import { useToast } from '../context/ToastContext';
import {
  ChevronDownIcon,
  HangupGlyph,
  HeadsetIcon,
  KeypadIcon,
  MicIcon,
  MicOffIcon,
  PauseIcon,
  PhoneGlyph,
  PlayIcon,
  SpeakerIcon,
  UserPlusIcon,
} from './dialer/icons';
import { useContactName } from '../utils/contactDirectory';
import { formatPhonePretty } from '../utils/phoneFormat';
import API from '../api';

const statusFor = (callState, phaseLabel, durationSec, formatDuration, isOnHold) => {
  if (callState === CALL_STATES.ACTIVE) {
    if (isOnHold) return 'On hold';
    return durationSec > 0 ? formatDuration(durationSec) : 'Connected';
  }
  if (phaseLabel) return phaseLabel;
  switch (callState) {
    case CALL_STATES.RINGING:
      return 'Ringing…';
    case CALL_STATES.HELD:
      return 'On hold';
    case CALL_STATES.ENDING:
      return 'Call ended';
    case CALL_STATES.INCOMING:
      return 'Incoming call';
    default:
      return 'Calling…';
  }
};

const RecordIcon = () => (
  <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M12 2C6.48 2 2 6.48 2 12s4.48 10 10 10 10-4.48 10-10S17.52 2 12 2zm0 18c-4.41 0-8-3.59-8-8s3.59-8 8-8 8 3.59 8 8-3.59 8-8 8z"/></svg>
);

const StopIcon = () => (
  <svg className="w-6 h-6" fill="currentColor" viewBox="0 0 24 24"><path d="M6 6h12v12H6z"/></svg>
);

const TranscriptIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24" strokeWidth={2}>
    <path strokeLinecap="round" strokeLinejoin="round" d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
  </svg>
);

function ControlButton({ label, active = false, tone = 'default', onClick, children, disabled = false, ariaPressed }) {
  const ring =
    tone === 'danger' && active
      ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/30'
      : tone === 'warn' && active
        ? 'bg-amber-400 text-slate-900 shadow-lg shadow-amber-400/30'
        : active
          ? 'bg-white text-slate-900 shadow-lg shadow-white/20'
          : 'bg-white/10 text-white hover:bg-white/20';
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      aria-pressed={ariaPressed}
      aria-label={label}
      title={label}
      className="group flex flex-col items-center gap-2 disabled:opacity-40 disabled:cursor-not-allowed touch-manipulation"
    >
      <span className={`w-14 h-14 rounded-xl flex items-center justify-center transition-all duration-150 active:scale-95 ${ring}`}>
        {children}
      </span>
      <span className="text-xs font-medium text-white/80">{label}</span>
    </button>
  );
}

/** One extra line (held call or call waiting) above the call controls. */
function LineRow({ line, canSwap, formatDuration, onSwap, onEnd, onAnswer, onDecline }) {
  const name = useContactName(line.remoteNumber);
  const pretty = formatPhonePretty(line.remoteNumber) || line.remoteNumber || 'Unknown';
  const waiting = line.status === 'waiting';
  const secs = line.connectedAt ? Math.max(0, Math.floor((Date.now() - line.connectedAt) / 1000)) : 0;
  return (
    <div
      className={`flex items-center gap-2 rounded-2xl border px-3 py-2 backdrop-blur ${
        waiting ? 'bg-sky-500/15 border-sky-300/30' : 'bg-amber-400/10 border-amber-300/25'
      }`}
      data-testid={waiting ? 'call-waiting-row' : 'held-line-row'}
    >
      <span className={`flex-shrink-0 w-2 h-2 rounded-full ${waiting ? 'bg-sky-300 animate-pulse' : 'bg-amber-300'}`} />
      <div className="flex-1 min-w-0 text-left">
        <p className="text-sm font-medium truncate">{name || pretty}</p>
        <p className="text-[11px] text-white/60 truncate">
          {waiting ? 'Call waiting · your call goes on hold' : `On hold · ${formatDuration(secs)}`}
        </p>
      </div>
      {waiting ? (
        <>
          <button type="button" onClick={onDecline} className="flex-shrink-0 px-3 py-1.5 rounded-full bg-rose-500 hover:bg-rose-600 text-xs font-semibold">
            Decline
          </button>
          <button type="button" onClick={onAnswer} className="flex-shrink-0 px-3 py-1.5 rounded-full bg-emerald-500 hover:bg-emerald-600 text-xs font-semibold">
            Answer
          </button>
        </>
      ) : (
        <>
          <button
            type="button"
            onClick={onSwap}
            disabled={!canSwap}
            title={canSwap ? 'Hold the current call and resume this one' : 'Available once the current call connects'}
            className="flex-shrink-0 px-3 py-1.5 rounded-full bg-white/15 hover:bg-white/25 text-xs font-semibold disabled:opacity-40"
          >
            Swap
          </button>
          <button type="button" onClick={onEnd} aria-label="End held call" className="flex-shrink-0 px-3 py-1.5 rounded-full bg-rose-500/85 hover:bg-rose-600 text-xs font-semibold">
            End
          </button>
        </>
      )}
    </div>
  );
}

function NewLineIcon() {
  return (
    <svg className="w-6 h-6" fill="none" stroke="currentColor" strokeWidth={1.8} viewBox="0 0 24 24" aria-hidden="true">
      <path strokeLinecap="round" strokeLinejoin="round" d="M3 5.5A2.5 2.5 0 015.5 3h1.2a1 1 0 01.95.68l1.1 3.3a1 1 0 01-.5 1.2l-1.5.75a11 11 0 005.3 5.3l.75-1.5a1 1 0 011.2-.5l3.3 1.1a1 1 0 01.68.95v1.2A2.5 2.5 0 0115.5 18h-.5C8.6 18 3 12.4 3 6v-.5z" />
      <path strokeLinecap="round" d="M18 3v6M15 6h6" />
    </svg>
  );
}

export default function CallWindow({ contactName, contactAvatar, onCallEnd, onMinimize }) {
  const callContext = useCall();
  const callState = callContext?.callState || CALL_STATES.IDLE;
  const callDuration = callContext?.callDuration || 0;
  const isMuted = callContext?.isMuted || false;
  const isOnHold = callContext?.isOnHold || false;
  const isSpeaker = callContext?.isSpeaker || false;
  const remoteNumber = callContext?.remoteNumber || '';
  const answerCall = callContext?.answerCall || (() => {});
  const rejectCall = callContext?.rejectCall || (() => {});
  const hangUp = callContext?.hangUp || (() => {});
  const toggleMute = callContext?.toggleMute || (() => {});
  const toggleHold = callContext?.toggleHold || (() => {});
  const toggleSpeaker = callContext?.toggleSpeaker || null;
  const sendDTMF = callContext?.sendDTMF || (() => {});
  const minimizeCall = callContext?.minimizeCall || (() => {});
  const callError = callContext?.error || null;
  const callPhaseLabel = callContext?.callPhaseLabel || null;
  const incomingTo = callContext?.incomingCall?.to || null;
  const listAudioDevices = callContext?.listAudioDevices;
  const canPickAudio = typeof listAudioDevices === 'function';
  const formatDuration =
    callContext?.formatDuration ||
    ((s) => `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`);
  const supportsConference = callContext?.supportsConference || false;
  const isActive = callContext?.isActive || false;
  const callId = callContext?.activeCallId || callContext?.callId || callContext?.call?.id || callContext?.call?._id || null;
  // Multi-line (FreeSWITCH engine): held lines, call waiting and "New line" on plans with 2+ lines.
  const supportsLines = Boolean(callContext?.supportsLines);
  const lines = supportsLines ? callContext?.lines || [] : [];
  const maxLines = callContext?.maxLines || 1;
  const canAddLine = Boolean(callContext?.canAddLine);
  const [showNewLine, setShowNewLine] = useState(false);
  const [newLineNumber, setNewLineNumber] = useState('');
  const [newLineBusy, setNewLineBusy] = useState(false);

  const { toast } = useToast();

  const isIncoming = callState === CALL_STATES.INCOMING;
  const isConnected = callState === CALL_STATES.ACTIVE || callState === CALL_STATES.HELD;
  const isRingingOut =
    callState === CALL_STATES.DIALING || callState === CALL_STATES.CONNECTING || callState === CALL_STATES.RINGING;

  const savedName = useContactName(remoteNumber);
  const prettyNumber = formatPhonePretty(remoteNumber) || remoteNumber || 'Unknown';
  const looksLikeNumber = (v) => !v || /^[+\d\s()-]+$/.test(String(v));
  const title = savedName || (!looksLikeNumber(contactName) ? contactName : null) || prettyNumber;
  const subtitle = title === prettyNumber ? null : prettyNumber;
  const statusText = statusFor(callState, callPhaseLabel, callDuration, formatDuration, isOnHold);

  const [showDialpad, setShowDialpad] = useState(false);
  const [dtmfDigits, setDtmfDigits] = useState('');
  const [audioMenuOpen, setAudioMenuOpen] = useState(false);
  const [showConference, setShowConference] = useState(false);
  const [recordingActive, setRecordingActive] = useState(false);
  const [recordingTimer, setRecordingTimer] = useState(0);
  const [recordingError, setRecordingError] = useState(null);
  const timerRef = useRef(null);

  useEffect(() => {
    setDtmfDigits('');
    setShowDialpad(false);
  }, [remoteNumber]);

  useEffect(() => {
    if (callState === CALL_STATES.IDLE || callState === CALL_STATES.INCOMING || callState === CALL_STATES.ENDING) {
      setShowDialpad(false);
      setAudioMenuOpen(false);
      setShowConference(false);
      setShowNewLine(false);
    }
    if (callState === CALL_STATES.IDLE || callState === CALL_STATES.INCOMING) setDtmfDigits('');
  }, [callState]);

  // Recording timer
  useEffect(() => {
    if (recordingActive) {
      timerRef.current = setInterval(() => setRecordingTimer((t) => t + 1), 1000);
    } else {
      if (timerRef.current) clearInterval(timerRef.current);
      timerRef.current = null;
      setRecordingTimer(0);
    }
    return () => {
      if (timerRef.current) clearInterval(timerRef.current);
    };
  }, [recordingActive]);

  // Each line has its own recording state; reset the indicator when the foreground line changes.
  useEffect(() => {
    setRecordingActive(false);
    setRecordingError(null);
  }, [callId]);

  // Fetch recording state on connect & apply pre-call choice
  useEffect(() => {
    if (!callId || !isConnected) return;
    let mounted = true;
    const applyPreCallChoice = async () => {
      try {
        const stateRes = await API.get(`/api/recordings/calls/${encodeURIComponent(callId)}/state`);
        if (!mounted) return;
        if (stateRes.data?.success && typeof stateRes.data.active === 'boolean') {
          setRecordingActive(stateRes.data.active);
        }
        const choice = sessionStorage.getItem('otodial.rec.nextCall');
        if (choice) {
          sessionStorage.removeItem('otodial.rec.nextCall');
          if (choice === 'on' && !stateRes.data?.active) {
            await startRecording();
          } else if (choice === 'off' && stateRes.data?.active) {
            await stopRecording();
          }
        }
      } catch {
        // ignore
      }
    };
    applyPreCallChoice();
    return () => { mounted = false; };
  }, [callId, isConnected]);

  const startRecording = async () => {
    if (!callId) return;
    setRecordingError(null);
    try {
      const res = await API.post(`/api/recordings/calls/${encodeURIComponent(callId)}/start`);
      if (res.data?.success && res.data.active) {
        setRecordingActive(true);
        toast({ type: 'success', message: 'Recording started' });
      } else {
        setRecordingError(res.data?.message || 'Failed to start recording');
        toast({ type: 'error', message: res.data?.message || 'Failed to start recording' });
      }
    } catch (err) {
      const msg = err.response?.data?.message || 'Failed to start recording';
      setRecordingError(msg);
      toast({ type: 'error', message: msg });
    }
  };

  const stopRecording = async () => {
    if (!callId) return;
    setRecordingError(null);
    try {
      const res = await API.post(`/api/recordings/calls/${encodeURIComponent(callId)}/stop`);
      if (res.data?.success && res.data.active === false) {
        setRecordingActive(false);
        toast({ type: 'success', message: 'Recording stopped' });
      } else {
        setRecordingError('Failed to stop recording');
        toast({ type: 'error', message: 'Failed to stop recording' });
      }
    } catch {
      setRecordingError('Failed to stop recording');
      toast({ type: 'error', message: 'Failed to stop recording' });
    }
  };

  const toggleRecording = () => {
    if (recordingActive) stopRecording();
    else startRecording();
  };

  const handleDialpadDigit = useCallback(
    (digit) => {
      sendDTMF(digit);
      setDtmfDigits((prev) => `${prev}${digit}`.slice(-32));
    },
    [sendDTMF]
  );
  const hideDialpad = useCallback(() => setShowDialpad(false), []);

  // Typing 0-9 * # during a connected call opens the keypad and sends DTMF.
  useEffect(() => {
    if (!isConnected || showDialpad) return undefined;
    const onKeyDown = (event) => {
      const tag = event.target?.tagName;
      if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || event.target?.isContentEditable) return;
      const digit = dtmfDigitFromKeyboardEvent(event);
      if (!digit) return;
      event.preventDefault();
      setShowDialpad(true);
      handleDialpadDigit(digit);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [isConnected, handleDialpadDigit, showDialpad]);

  const openNewLine = () => {
    if (!canAddLine) {
      toast({
        type: 'info',
        message:
          maxLines <= 1
            ? 'Your plan allows 1 call at a time. Upgrade to Super ($29.99/mo) for a second line.'
            : lines.some((l) => l.status === 'waiting')
              ? 'Answer or decline the waiting call first.'
              : `All ${maxLines} lines are in use. End a call first, or add an Extra User + Concurrent Line ($12/mo).`,
      });
      return;
    }
    setShowConference(false);
    setShowNewLine((v) => !v);
  };

  const submitNewLine = async (e) => {
    e.preventDefault();
    const number = newLineNumber.trim();
    if (!number || newLineBusy) return;
    setNewLineBusy(true);
    setShowNewLine(false);
    try {
      const ok = await callContext?.makeCall?.(number, callContext?.activeFromNumber || undefined);
      if (ok) setNewLineNumber('');
    } finally {
      setNewLineBusy(false);
    }
  };

  const handleEndCall = () => {
    hangUp();
    onCallEnd?.();
  };
  const handleMinimize = () => {
    minimizeCall();
    onMinimize?.();
  };

  const compact = showDialpad && !isIncoming;

  // Determine status pill variant
  const getStatusVariant = () => {
    if (callState === CALL_STATES.ACTIVE) {
      if (isOnHold) return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
      return 'bg-emerald-500/20 text-emerald-300 border-emerald-500/30';
    }
    if (callState === CALL_STATES.RINGING || callState === CALL_STATES.DIALING || callState === CALL_STATES.CONNECTING) {
      return 'bg-indigo-500/20 text-indigo-300 border-indigo-500/30';
    }
    if (callState === CALL_STATES.INCOMING) {
      return 'bg-blue-500/20 text-blue-300 border-blue-500/30';
    }
    if (callState === CALL_STATES.HELD) {
      return 'bg-amber-500/20 text-amber-300 border-amber-500/30';
    }
    return 'bg-white/10 text-white/70 border-white/20';
  };

  return (
    <div
      data-testid="call-window"
      className="h-full w-full flex flex-col relative overflow-hidden text-white bg-[radial-gradient(120%_80%_at_50%_0%,#312e81_0%,#0f172a_55%,#020617_100%)]"
    >
      {/* Top bar */}
      <div className="flex items-center justify-between px-4 pt-3 pb-1 relative z-20" style={{ paddingTop: 'max(0.75rem, env(safe-area-inset-top))' }}>
        <button
          type="button"
          onClick={handleMinimize}
          className="flex items-center gap-1.5 px-2 py-1.5 -ml-2 rounded-full text-white/70 hover:text-white hover:bg-white/10 transition-colors"
          title="Minimize call"
          aria-label="Minimize call"
        >
          <ChevronDownIcon className="w-5 h-5" />
          <span className="text-sm font-medium">Hide</span>
        </button>
        <div className="flex items-center gap-2">
          {isMuted && isConnected && (
            <span className="px-2 py-0.5 rounded-full bg-rose-500/20 text-rose-200 text-[11px] font-semibold">Muted</span>
          )}
          {isOnHold && (
            <span className="px-2 py-0.5 rounded-full bg-amber-400/20 text-amber-200 text-[11px] font-semibold">On hold</span>
          )}
          <span className="flex items-center gap-1.5 text-[11px] font-medium text-white/50">
            <span className={`w-1.5 h-1.5 rounded-full ${isConnected ? 'bg-emerald-400' : 'bg-amber-300 animate-pulse'}`} />
            Otodial
          </span>
        </div>
      </div>

      {lines.length > 0 && (
        <div className="px-3 pt-1 space-y-1.5 relative z-20" data-testid="call-lines">
          {lines.map((l) => (
            <LineRow
              key={l.key}
              line={l}
              canSwap={isConnected}
              formatDuration={formatDuration}
              onSwap={() => callContext?.swapLine?.(l.key)}
              onEnd={() => callContext?.hangUpLine?.(l.key)}
              onAnswer={() => callContext?.answerWaitingCall?.(l.key)}
              onDecline={() => callContext?.declineWaitingCall?.(l.key)}
            />
          ))}
        </div>
      )}

      {/* Caller Header */}
      <div className={`flex flex-col items-center px-6 relative z-10 text-center ${compact ? 'pt-1 pb-2' : 'flex-1 justify-center pb-4'}`}>
        <div className={`relative ${compact ? 'mb-2' : 'mb-5'}`}>
          {(isRingingOut || isIncoming) && (
            <>
              <span className="absolute inset-0 rounded-full bg-indigo-400/30 animate-ping" />
              <span className="absolute -inset-3 rounded-full border border-white/10" />
            </>
          )}
          {contactAvatar ? (
            <img src={contactAvatar} alt="" className={`relative rounded-full object-cover ${compact ? 'w-12 h-12' : 'w-24 h-24'}`} />
          ) : (
            <CallerAvatar
              name={title}
              number={remoteNumber}
              size={compact ? 'w-12 h-12' : 'w-24 h-24 [@media(max-height:700px)]:w-20 [@media(max-height:700px)]:h-20'}
              textSize={compact ? 'text-base' : 'text-3xl'}
              className="relative ring-4 ring-white/10 shadow-2xl"
            />
          )}
        </div>
        <h2 className={`font-semibold tracking-tight truncate max-w-full ${compact ? 'text-lg' : 'text-[1.75rem] leading-tight'}`} data-testid="call-title">
          {title}
        </h2>
        {subtitle && !compact && <p className="text-sm text-white/60 mt-1 tabular-nums">{subtitle}</p>}
        
        {/* Status pill with live timer */}
        <div className="mt-2 flex items-center justify-center gap-2">
          <span
            className={`px-3 py-1 rounded-full text-xs font-medium border ${getStatusVariant()}`}
            data-testid="call-status"
          >
            {statusText}
          </span>
          {recordingActive && (
            <span className="flex items-center gap-1.5 px-3 py-1 rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/30 text-xs font-mono font-semibold animate-pulse" role="status" aria-live="polite">
              <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
              REC {formatDuration(recordingTimer)}
            </span>
          )}
        </div>
        
        {isIncoming && incomingTo && (
          <p className="mt-2 text-xs text-white/50">to your Otodial number {formatPhonePretty(incomingTo)}</p>
        )}
        {callError && (
          <div role="alert" className="mt-3 text-xs text-rose-200 bg-rose-500/15 border border-rose-400/20 rounded-xl px-3 py-2 max-w-xs">
            {callError}
          </div>
        )}
      </div>

      {isIncoming ? (
        <div className="px-8 relative z-10" style={{ paddingBottom: 'max(2.5rem, env(safe-area-inset-bottom))' }}>
          <div className="flex justify-between items-end max-w-xs mx-auto">
            <div className="flex flex-col items-center gap-2.5">
              <button
                type="button"
                onClick={() => {
                  rejectCall();
                  onCallEnd?.();
                }}
                aria-label="Decline"
                className="w-[4.5rem] h-[4.5rem] bg-rose-500 hover:bg-rose-600 rounded-full flex items-center justify-center shadow-lg shadow-rose-900/40 transition-transform active:scale-95"
              >
                <HangupGlyph className="w-8 h-8" />
              </button>
              <span className="text-sm text-white/80">Decline</span>
            </div>
            <div className="flex flex-col items-center gap-2.5">
              <button
                type="button"
                onClick={answerCall}
                aria-label="Accept"
                className="w-[4.5rem] h-[4.5rem] bg-emerald-500 hover:bg-emerald-600 rounded-full flex items-center justify-center shadow-lg shadow-emerald-900/40 transition-transform active:scale-95 animate-[bounce_1.6s_ease-in-out_infinite]"
              >
                <PhoneGlyph className="w-8 h-8" />
              </button>
              <span className="text-sm text-white/80">Accept</span>
            </div>
          </div>
        </div>
      ) : showDialpad ? (
        <>
          <div className="flex-1 flex flex-col justify-center px-4 pt-2 pb-1 relative z-10 min-h-0">
            <InCallKeypad onDigit={handleDialpadDigit} onHide={hideDialpad} digits={dtmfDigits} enableKeyboard className="mt-1" />
          </div>
          <div className="flex justify-center pt-2 relative z-10" style={{ paddingBottom: 'max(1.5rem, env(safe-area-inset-bottom))' }}>
            <button
              type="button"
              onClick={handleEndCall}
              aria-label="End call"
              className="w-16 h-16 bg-rose-500 hover:bg-rose-600 rounded-full flex items-center justify-center shadow-lg shadow-rose-900/40 transition-transform active:scale-95"
            >
              <HangupGlyph />
            </button>
          </div>
        </>
      ) : (
        <div className="px-6 relative z-10" style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
          {/* Primary Control Grid - 3 columns */}
          <div className="grid grid-cols-3 gap-x-4 gap-y-5 max-w-[19rem] mx-auto mb-8 [@media(max-height:700px)]:mb-5">
            {/* Row 1 */}
            <ControlButton label={isMuted ? 'Unmute' : 'Mute'} active={isMuted} tone="danger" onClick={toggleMute} disabled={!isConnected} ariaPressed={isMuted}>
              {isMuted ? <MicOffIcon /> : <MicIcon />}
            </ControlButton>
            <ControlButton label="Keypad" onClick={() => setShowDialpad(true)} disabled={!isConnected}>
              <KeypadIcon />
            </ControlButton>
            <ControlButton label={isOnHold ? 'Resume' : 'Hold'} active={isOnHold} tone="warn" onClick={toggleHold} disabled={!isConnected} ariaPressed={isOnHold}>
              {isOnHold ? <PlayIcon /> : <PauseIcon />}
            </ControlButton>

            {/* Row 2 */}
            {canPickAudio ? (
              <div className="relative col-start-1 flex justify-center">
                <ControlButton label="Audio" active={audioMenuOpen} onClick={() => setAudioMenuOpen((v) => !v)}>
                  <HeadsetIcon />
                </ControlButton>
                <AudioDeviceMenu
                  open={audioMenuOpen}
                  onClose={() => setAudioMenuOpen(false)}
                  listAudioDevices={listAudioDevices}
                  outputId={callContext?.audioOutputId}
                  inputId={callContext?.audioInputId}
                  onPickOutput={async (id) => {
                    await callContext?.setAudioOutput?.(id);
                    setAudioMenuOpen(false);
                  }}
                  onPickInput={async (id) => {
                    await callContext?.setAudioInput?.(id);
                    setAudioMenuOpen(false);
                  }}
                />
              </div>
            ) : (
              toggleSpeaker && (
                <div className="col-start-1 flex justify-center">
                  <ControlButton label="Speaker" active={isSpeaker} onClick={toggleSpeaker}>
                    <SpeakerIcon />
                  </ControlButton>
                </div>
              )
            )}
            <ControlButton
              label={recordingActive ? 'Stop recording' : 'Record'}
              active={recordingActive}
              tone={recordingActive ? 'danger' : 'default'}
              onClick={toggleRecording}
              disabled={!isConnected}
              ariaPressed={recordingActive}
            >
              {recordingActive ? <StopIcon /> : <RecordIcon />}
            </ControlButton>
            {supportsConference && isActive && (
              <div className="col-start-3 flex justify-center">
                <ControlButton
                  label="Add person"
                  active={showConference}
                  onClick={() => setShowConference((v) => !v)}
                  disabled={!isActive}
                >
                  <UserPlusIcon />
                </ControlButton>
              </div>
            )}
            {supportsLines && isActive && (
              <div className="col-start-2 flex justify-center">
                <ControlButton label="New line" active={showNewLine} onClick={openNewLine}>
                  <NewLineIcon />
                </ControlButton>
              </div>
            )}
          </div>

          {/* Recording error toast inline */}
          {recordingError && !recordingActive && (
            <div className="mb-4 text-center text-xs text-rose-200 bg-rose-500/15 border border-rose-400/20 rounded-xl px-3 py-2 max-w-xs mx-auto" role="alert">
              {recordingError}
            </div>
          )}

          {/* End Call Button - centered, prominent */}
          <div className="flex justify-center">
            <button
              type="button"
              onClick={handleEndCall}
              aria-label="End call"
              data-testid="end-call"
              className="w-[4.5rem] h-[4.5rem] bg-rose-500 hover:bg-rose-600 rounded-full flex items-center justify-center shadow-lg shadow-rose-900/40 transition-transform active:scale-95"
            >
              <HangupGlyph className="w-8 h-8" />
            </button>
          </div>

          {/* Expandable Conference Panel */}
          {showConference && supportsConference && isActive && (
            <div className="absolute inset-0 z-20 flex items-end px-4 pb-4" style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
              <div className="w-full max-w-sm mx-auto animate-slide-up">
                <ConferencePanel onClose={() => setShowConference(false)} />
              </div>
            </div>
          )}

          {/* New line: hold this call and dial another number */}
          {showNewLine && supportsLines && isActive && (
            <div className="absolute inset-0 z-20 flex items-end px-4" style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
              <form
                onSubmit={submitNewLine}
                className="w-full max-w-sm mx-auto animate-slide-up rounded-3xl bg-slate-900/95 border border-white/10 p-4 shadow-2xl"
                data-testid="new-line-panel"
              >
                <div className="flex items-center justify-between mb-1">
                  <h3 className="text-sm font-semibold">Call on a new line</h3>
                  <button type="button" onClick={() => setShowNewLine(false)} className="text-sm text-white/60 hover:text-white">
                    Cancel
                  </button>
                </div>
                <p className="text-xs text-white/60 mb-3">{title} goes on hold. Swap between lines any time.</p>
                <input
                  type="tel"
                  inputMode="tel"
                  autoFocus
                  value={newLineNumber}
                  onChange={(e) => setNewLineNumber(e.target.value)}
                  placeholder="(555) 123-4567"
                  aria-label="Number to call on a new line"
                  className="w-full rounded-xl bg-white/10 border border-white/15 px-3 py-2.5 text-base text-white placeholder-white/40 focus:outline-none focus:ring-2 focus:ring-emerald-400"
                />
                <button
                  type="submit"
                  disabled={newLineBusy || !newLineNumber.trim()}
                  className="mt-3 w-full rounded-xl bg-emerald-500 hover:bg-emerald-600 disabled:opacity-50 py-2.5 text-sm font-semibold"
                >
                  {newLineBusy ? 'Calling…' : 'Call'}
                </button>
                <p className="mt-2 text-[11px] text-white/45 text-center">
                  Line {lines.length + 2} of {maxLines}
                </p>
              </form>
            </div>
          )}

          {/* Expandable DTMF Keypad Panel */}
          {showDialpad && (
            <div className="absolute inset-0 z-20 flex flex-col" style={{ paddingBottom: 'max(2rem, env(safe-area-inset-bottom))' }}>
              <div className="flex-1 overflow-hidden" />
              <div className="animate-slide-up">
                <InCallKeypad onDigit={handleDialpadDigit} onHide={hideDialpad} digits={dtmfDigits} enableKeyboard className="mx-4 mb-4" />
              </div>
            </div>
          )}
        </div>
      )}
    </div>
  );
}

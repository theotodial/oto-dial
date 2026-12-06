import { useCallback, useEffect, useState } from 'react';
import { useCall, CALL_STATES } from '../context/CallContext';
import InCallKeypad, { dtmfDigitFromKeyboardEvent } from './InCallKeypad';

// Icons
const MuteIcon = ({ muted }) => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    {muted ? (
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z M17 14l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2" />
    ) : (
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
    )}
  </svg>
);

const HoldIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M10 9v6m4-6v6m7-3a9 9 0 11-18 0 9 9 0 0118 0z" />
  </svg>
);

const DialpadIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <circle cx="5" cy="5" r="1.5" fill="currentColor" />
    <circle cx="12" cy="5" r="1.5" fill="currentColor" />
    <circle cx="19" cy="5" r="1.5" fill="currentColor" />
    <circle cx="5" cy="12" r="1.5" fill="currentColor" />
    <circle cx="12" cy="12" r="1.5" fill="currentColor" />
    <circle cx="19" cy="12" r="1.5" fill="currentColor" />
    <circle cx="5" cy="19" r="1.5" fill="currentColor" />
    <circle cx="12" cy="19" r="1.5" fill="currentColor" />
    <circle cx="19" cy="19" r="1.5" fill="currentColor" />
  </svg>
);

const SpeakerIcon = ({ on }) => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    {on ? (
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15.536 8.464a5 5 0 010 7.072m2.828-9.9a9 9 0 010 12.728M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
    ) : (
      <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M5.586 15H4a1 1 0 01-1-1v-4a1 1 0 011-1h1.586l4.707-4.707C10.923 3.663 12 4.109 12 5v14c0 .891-1.077 1.337-1.707.707L5.586 15z" />
    )}
  </svg>
);

const EndCallIcon = () => (
  <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2M5 3a2 2 0 00-2 2v1c0 8.284 6.716 15 15 15h1a2 2 0 002-2v-3.28a1 1 0 00-.684-.948l-4.493-1.498a1 1 0 00-1.21.502l-1.13 2.257a11.042 11.042 0 01-5.516-5.517l2.257-1.128a1 1 0 00.502-1.21L9.228 3.683A1 1 0 008.279 3H5z" />
  </svg>
);

const BackIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M15 19l-7-7 7-7" />
  </svg>
);

const MinimizeIcon = () => (
  <svg className="w-6 h-6" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
  </svg>
);

// Get call status text (telecom-grade labels)
const getStatusText = (callState, phaseLabel, durationSec, formatDuration) => {
  if (phaseLabel && callState !== CALL_STATES.ACTIVE) {
    return phaseLabel;
  }
  switch (callState) {
    case CALL_STATES.DIALING:
      return 'Connecting...';
    case CALL_STATES.CONNECTING:
      return 'Connecting...';
    case CALL_STATES.RINGING:
      return 'Ringing...';
    case CALL_STATES.ACTIVE:
      return durationSec > 0 ? formatDuration(durationSec) : 'Connected';
    case CALL_STATES.HELD:
      return 'On Hold';
    case CALL_STATES.ENDING:
      return 'Call ended';
    default:
      return 'Connecting...';
  }
};

// Get initials from phone number
const getInitials = (phoneNumber) => {
  if (!phoneNumber) return '?';
  const digits = phoneNumber.replace(/\D/g, '');
  return digits.slice(-2) || '??';
};

// Accept call icon
const AcceptCallIcon = () => (
  <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
    <path d="M20.01 15.38c-1.23 0-2.42-.2-3.53-.56a.977.977 0 00-1.01.24l-1.57 1.97c-2.83-1.35-5.48-3.9-6.89-6.83l1.95-1.66c.27-.28.35-.67.24-1.02-.37-1.11-.56-2.3-.56-3.53 0-.54-.45-.99-.99-.99H4.19C3.65 3 3 3.24 3 3.99 3 13.28 10.73 21 20.01 21c.71 0 .99-.63.99-1.18v-3.45c0-.54-.45-.99-.99-.99z"/>
  </svg>
);

// Reject call icon
const RejectCallIcon = () => (
  <svg className="w-8 h-8" fill="none" stroke="currentColor" viewBox="0 0 24 24">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M16 8l2-2m0 0l2-2m-2 2l-2-2m2 2l2 2M5 3a2 2 0 00-2 2v1c0 8.284 6.716 15 15 15h1a2 2 0 002-2v-3.28a1 1 0 00-.684-.948l-4.493-1.498a1 1 0 00-1.21.502l-1.13 2.257a11.042 11.042 0 01-5.516-5.517l2.257-1.128a1 1 0 00.502-1.21L9.228 3.683A1 1 0 008.279 3H5z" />
  </svg>
);

export default function CallWindow({ contactName, contactAvatar, onCallEnd, onMinimize }) {
  const callContext = useCall();
  
  // Safely destructure with defaults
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
  const toggleSpeaker = callContext?.toggleSpeaker || (() => {});
  const sendDTMF = callContext?.sendDTMF || (() => {});
  const minimizeCall = callContext?.minimizeCall || (() => {});
  const callError = callContext?.error || null;
  const callPhaseLabel = callContext?.callPhaseLabel || null;
  const formatDuration = callContext?.formatDuration || ((s) => {
    const mins = Math.floor(s / 60);
    const secs = s % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  });
  
  const isIncoming = callState === CALL_STATES.INCOMING;

  const statusText = getStatusText(callState, callPhaseLabel, callDuration, formatDuration);
  const displayName = contactName || remoteNumber || 'Unknown';

  const [showDialpad, setShowDialpad] = useState(false);
  const [dtmfDigits, setDtmfDigits] = useState('');

  // Fresh pad state per call (CallWindow stays mounted across back-to-back calls
  // in the same overlay, so we cannot rely on unmount alone).
  useEffect(() => {
    setDtmfDigits('');
    setShowDialpad(false);
  }, [remoteNumber]);

  useEffect(() => {
    if (callState === CALL_STATES.IDLE || callState === CALL_STATES.INCOMING || callState === CALL_STATES.ENDING) {
      setShowDialpad(false);
    }
    if (callState === CALL_STATES.IDLE || callState === CALL_STATES.INCOMING) {
      setDtmfDigits('');
    }
  }, [callState]);

  const handleDialpadDigit = useCallback((digit) => {
    sendDTMF(digit);
    setDtmfDigits((prev) => `${prev}${digit}`.slice(-32));
  }, [sendDTMF]);

  const hideDialpad = useCallback(() => setShowDialpad(false), []);

  // On desktop, typing 0-9 * # during an active call opens the keypad and sends DTMF.
  useEffect(() => {
    if (isIncoming) return undefined;
    const connected =
      callState === CALL_STATES.ACTIVE || callState === CALL_STATES.HELD;
    if (!connected || showDialpad) return undefined;
    const onKeyDown = (event) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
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
  }, [callState, handleDialpadDigit, isIncoming, showDialpad]);

  // Handle end call with callback
  const handleEndCall = () => {
    hangUp();
    if (onCallEnd) {
      onCallEnd();
    }
  };

  // Handle minimize - go back while keeping call active
  const handleMinimize = () => {
    minimizeCall();
    if (onMinimize) {
      onMinimize();
    }
  };

  return (
    <div className="h-full w-full flex flex-col bg-gradient-to-b from-slate-800 via-slate-900 to-slate-950 relative overflow-hidden">
      {/* Header with back/minimize button */}
      <div className="flex items-center justify-between px-4 py-3 relative z-20">
        <button
          type="button"
          onClick={handleMinimize}
          className="flex items-center gap-2 text-white/80 hover:text-white transition-colors"
        >
          <BackIcon />
          <span className="text-sm font-medium">Back</span>
        </button>
        
        <button
          type="button"
          onClick={handleMinimize}
          className="p-2 text-white/80 hover:text-white transition-colors"
          title="Minimize call"
        >
          <MinimizeIcon />
        </button>
      </div>

      {/* Decorative wave — hidden while the keypad is open so keys stay clean */}
      {!showDialpad && (
        <div className="absolute bottom-0 left-0 right-0 h-32 pointer-events-none">
          <svg viewBox="0 0 400 100" className="w-full h-full" preserveAspectRatio="none">
            <path d="M0,100 Q50,60 100,80 T200,70 T300,85 T400,60 L400,100 Z" fill="#16a34a" opacity="0.8" />
            <path d="M0,100 Q80,70 150,85 T300,75 T400,90 L400,100 Z" fill="#22c55e" opacity="0.6" />
          </svg>
        </div>
      )}

      {/* Identity: stays visible when the keypad is open (compact). */}
      <div
        className={`flex flex-col items-center px-6 relative z-10 ${
          showDialpad && !isIncoming ? 'pt-1 pb-3' : 'flex-1 justify-center py-4'
        }`}
      >
        <div className={`relative ${showDialpad && !isIncoming ? 'mb-2' : 'mb-4'}`}>
          {contactAvatar ? (
            <img
              src={contactAvatar}
              alt={displayName}
              className={`rounded-full object-cover border-4 border-white/20 ${
                showDialpad && !isIncoming ? 'w-14 h-14' : 'w-24 h-24'
              }`}
            />
          ) : (
            <div
              className={`rounded-full bg-gradient-to-br from-gray-300 to-gray-400 flex items-center justify-center font-bold text-gray-700 border-4 border-white/20 ${
                showDialpad && !isIncoming ? 'w-14 h-14 text-lg' : 'w-24 h-24 text-3xl'
              }`}
            >
              {getInitials(remoteNumber)}
            </div>
          )}
          {(callState === CALL_STATES.DIALING ||
            callState === CALL_STATES.RINGING ||
            callState === CALL_STATES.CONNECTING ||
            isIncoming) && (
            <div className="absolute inset-0 rounded-full border-4 border-emerald-400 animate-ping opacity-30" />
          )}
        </div>

        <h2
          className={`font-semibold text-white text-center truncate max-w-full ${
            showDialpad && !isIncoming ? 'text-lg mb-0.5' : 'text-2xl mb-2'
          }`}
        >
          {displayName}
        </h2>

        <div
          className={`text-emerald-400 font-medium tracking-wider ${
            showDialpad && !isIncoming ? 'text-base mb-1' : 'text-3xl'
          }`}
        >
          {isIncoming ? 'Incoming Call' : (statusText || formatDuration(callDuration))}
        </div>

        {callError && (
          <div className="mt-3 text-xs text-rose-200/90 text-center max-w-xs">
            {callError}
          </div>
        )}
      </div>

      {/* Incoming Call UI - Accept/Reject Buttons */}
      {isIncoming ? (
        <div className="px-6 pb-8 relative z-10">
          <div className="flex justify-center items-center gap-8">
            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  rejectCall();
                  if (onCallEnd) onCallEnd();
                }}
                className="w-20 h-20 bg-rose-500 hover:bg-rose-600 active:bg-rose-700 rounded-full flex items-center justify-center shadow-lg shadow-rose-500/40 transition-all active:scale-95"
              >
                <RejectCallIcon />
              </button>
              <span className="text-white text-sm font-medium">Decline</span>
            </div>

            <div className="flex flex-col items-center gap-3">
              <button
                type="button"
                onClick={() => {
                  answerCall();
                }}
                className="w-20 h-20 bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 rounded-full flex items-center justify-center shadow-lg shadow-emerald-500/40 transition-all active:scale-95 animate-pulse"
              >
                <AcceptCallIcon />
              </button>
              <span className="text-white text-sm font-medium">Accept</span>
            </div>
          </div>
        </div>
      ) : showDialpad ? (
        <>
          <div className="flex-1 flex flex-col justify-center px-4 pt-3 pb-1 relative z-10 min-h-0">
            <InCallKeypad
              onDigit={handleDialpadDigit}
              onHide={hideDialpad}
              digits={dtmfDigits}
              enableKeyboard
              className="mt-1"
            />
          </div>
          <div className="flex justify-center pt-3 pb-6 relative z-10">
            <button
              type="button"
              onClick={handleEndCall}
              aria-label="End call"
              className="w-16 h-16 bg-rose-500 hover:bg-rose-600 active:bg-rose-700 rounded-full flex items-center justify-center shadow-lg shadow-rose-500/40 transition-all active:scale-95"
            >
              <EndCallIcon />
            </button>
          </div>
        </>
      ) : (
        <>
          <div className="px-6 pb-4 relative z-10">
            <div className="grid grid-cols-3 gap-6 mb-6">
              <button
                type="button"
                onClick={toggleMute}
                className={`flex flex-col items-center gap-2 p-3 rounded-2xl transition-all ${
                  isMuted
                    ? 'bg-red-500/30 text-red-400'
                    : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <MuteIcon muted={isMuted} />
                <span className="text-xs font-medium">{isMuted ? 'Unmute' : 'Mute'}</span>
              </button>

              <button
                type="button"
                onClick={toggleHold}
                className={`flex flex-col items-center gap-2 p-3 rounded-2xl transition-all ${
                  isOnHold
                    ? 'bg-amber-500/30 text-amber-400'
                    : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <HoldIcon />
                <span className="text-xs font-medium">{isOnHold ? 'Resume' : 'Hold'}</span>
              </button>

              <button
                type="button"
                onClick={() => setShowDialpad(true)}
                className="flex flex-col items-center gap-2 p-3 rounded-2xl transition-all bg-white/10 text-white hover:bg-white/20"
              >
                <DialpadIcon />
                <span className="text-xs font-medium">Keypad</span>
              </button>
            </div>

            <div className="grid grid-cols-3 gap-6 mb-8">
              <button
                type="button"
                onClick={toggleSpeaker}
                className={`flex flex-col items-center gap-2 p-3 rounded-2xl transition-all ${
                  isSpeaker
                    ? 'bg-emerald-500/30 text-emerald-400'
                    : 'bg-white/10 text-white hover:bg-white/20'
                }`}
              >
                <SpeakerIcon on={isSpeaker} />
                <span className="text-xs font-medium">Speaker</span>
              </button>
              <div />
              <div />
            </div>
          </div>

          <div className="flex justify-center pb-8 relative z-10">
            <button
              type="button"
              onClick={handleEndCall}
              aria-label="End call"
              className="w-16 h-16 bg-rose-500 hover:bg-rose-600 active:bg-rose-700 rounded-full flex items-center justify-center shadow-lg shadow-rose-500/40 transition-all active:scale-95"
            >
              <EndCallIcon />
            </button>
          </div>
        </>
      )}
    </div>
  );
}

import { useEffect, useMemo, useRef, useState } from 'react';
import soundManager from '../../utils/sounds';
import DialCountryFlags from '../DialCountryFlags';
import CallerAvatar from './CallerAvatar';
import {
  AlertIcon,
  ArrowLeftIcon,
  BackspaceIcon,
  BoltIcon,
  ChevronDownIcon,
  MessageIcon,
  PhoneGlyph,
  UserPlusIcon,
  XIcon,
  RecordIcon,
} from './icons';
import { formatAsYouType, formatPhonePretty, matchDialSuggestions } from '../../utils/phoneFormat';
import API from '../../api';

export const DIAL_KEYS = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL' },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
  { digit: '*', letters: '' },
  { digit: '0', letters: '+' },
  { digit: '#', letters: '' },
];

const LONG_PRESS_MS = 450;

let prefsCache = null;
async function getAutoRecordPref() {
  if (prefsCache !== null) return prefsCache;
  try {
    const res = await API.get('/api/recordings/preferences');
    if (res.data?.success && res.data.preferences) {
      prefsCache = res.data.preferences.autoRecord === true;
      return prefsCache;
    }
  } catch {
    // ignore
  }
  prefsCache = false;
  return false;
}

/** Key with real long-press (0 → +, backspace → clear) that never double-fires the click. */
function useLongPress(onLongPress) {
  const timer = useRef(null);
  const fired = useRef(false);
  const start = () => {
    fired.current = false;
    clearTimeout(timer.current);
    if (!onLongPress) return;
    timer.current = setTimeout(() => {
      fired.current = true;
      onLongPress();
      try {
        navigator.vibrate?.(15);
      } catch {
        /* ignore */
      }
    }, LONG_PRESS_MS);
  };
  const cancel = () => clearTimeout(timer.current);
  useEffect(() => () => clearTimeout(timer.current), []);
  return {
    handlers: {
      onPointerDown: start,
      onPointerUp: cancel,
      onPointerLeave: cancel,
      onPointerCancel: cancel,
      onContextMenu: (e) => onLongPress && e.preventDefault(),
    },
    consumeLongPress: () => {
      const was = fired.current;
      fired.current = false;
      return was;
    },
  };
}

function Key({ digit, letters, onPress, onLongPress, disabled, size }) {
  const lp = useLongPress(onLongPress);
  return (
    <button
      type="button"
      disabled={disabled}
      aria-label={digit === '0' ? '0, hold for +' : digit}
      data-key={digit}
      {...lp.handlers}
      onClick={() => {
        if (lp.consumeLongPress()) return;
        onPress(digit);
      }}
      className={`${size} rounded-full flex flex-col items-center justify-center select-none touch-manipulation transition-all duration-100 active:scale-95
        bg-slate-100 hover:bg-slate-200 active:bg-slate-300 text-slate-900
        dark:bg-white/[0.07] dark:hover:bg-white/[0.12] dark:active:bg-white/20 dark:text-white
        disabled:opacity-40 disabled:cursor-not-allowed`}
    >
      <span className={`leading-none ${digit === '*' ? 'text-[2rem] translate-y-1' : 'text-[1.65rem]'} font-normal`}>{digit}</span>
      <span className="h-3 mt-1 text-[0.6rem] font-semibold tracking-[0.16em] text-slate-500 dark:text-white/45 leading-none">
        {letters}
      </span>
    </button>
  );
}

/**
 * Pre-call dialer used by the Voice page on desktop (right column) and mobile (Keypad tab).
 * All state lives in the parent; this is presentation + input handling.
 */
export default function DialPad({
  variant = 'desktop',
  value,
  onChange,
  countries = [],
  countryCode = '+1',
  onCountryChange,
  callerIds = [],
  callerId = '',
  onCallerIdChange,
  engineReady = true,
  credits = null,
  balanceLabel = null,
  planName = '',
  onOpenCredits,
  blocker = null,
  notice = null,
  onDismissNotice,
  people = [],
  resolveName,
  lastDialed = '',
  onCall,
  onMessage,
  onSaveContact,
  calling = false,
  onBack,
}) {
  const inputRef = useRef(null);
  const [countryOpen, setCountryOpen] = useState(false);
  const [callerOpen, setCallerOpen] = useState(false);
  const [recordNextCall, setRecordNextCall] = useState(null);
  const isMobile = variant === 'mobile';
  const disabled = Boolean(blocker);
  const trimmed = String(value || '').trim();
  const savedName = trimmed && resolveName ? resolveName(trimmed) : null;
  const suggestions = useMemo(
    () => (trimmed && !savedName ? matchDialSuggestions(trimmed, people, isMobile ? 3 : 4) : []),
    [trimmed, savedName, people, isMobile]
  );
  const showCountry = countries.length > 1;
  const country = countries.find((c) => c.code === countryCode) || countries[0];

  useEffect(() => {
    if (!isMobile && !disabled) inputRef.current?.focus({ preventScroll: true });
  }, [isMobile, disabled]);

  useEffect(() => {
    if (recordNextCall === null) {
      getAutoRecordPref().then((v) => setRecordNextCall(v));
    }
  }, []);

  const append = (ch) => {
    if (disabled) return;
    soundManager.playDTMF?.(ch);
    onChange(`${value || ''}${ch}`.slice(0, 32));
  };
  const backspace = () => onChange(String(value || '').slice(0, -1));
  const clear = () => onChange('');
  const backLp = useLongPress(clear);

  const callNow = () => {
    if (disabled || calling) return;
    if (!trimmed) {
      // Google Voice / iPhone behaviour: first press recalls the last number, second press dials.
      if (lastDialed) onChange(lastDialed);
      return;
    }
    onCall?.(trimmed);
  };

  const keySize = isMobile
    ? 'w-[4.6rem] h-[4.6rem] [@media(max-height:740px)]:w-16 [@media(max-height:740px)]:h-16'
    : 'w-[3.9rem] h-[3.9rem] [@media(max-height:820px)]:w-14 [@media(max-height:820px)]:h-14';

  // Fair-use plans (Basic/Super) pass minutes used / cap; the legacy credit meter read "0 credits" there.
  const creditsLabel =
    balanceLabel || (credits == null ? null : `${Math.max(0, Math.floor(Number(credits))).toLocaleString()} credits`);

  return (
    <div className="flex flex-col h-full min-h-0 bg-white dark:bg-slate-900" data-testid={`dialpad-${variant}`}>
      {/* Header: caller ID + balance */}
      <div className={`flex items-center gap-2 ${isMobile ? 'pl-[4.25rem] pr-4 pt-3.5' : 'px-4 pt-4'} pb-2 flex-shrink-0`}>
        {isMobile && onBack && (
          <button type="button" onClick={onBack} aria-label="Back" className="p-2 -ml-2 rounded-full text-slate-500 hover:bg-slate-100 dark:text-white/60 dark:hover:bg-white/10">
            <ArrowLeftIcon className="w-5 h-5" />
          </button>
        )}
        <div className="relative min-w-0">
          <button
            type="button"
            onClick={() => callerIds.length > 1 && setCallerOpen((v) => !v)}
            className={`flex items-center gap-2 min-w-0 rounded-full pl-2.5 pr-3 py-1.5 bg-slate-100 dark:bg-white/[0.06] text-left ${callerIds.length > 1 ? 'hover:bg-slate-200 dark:hover:bg-white/10' : 'cursor-default'}`}
            title={engineReady ? 'Ready to call' : 'Connecting to calling service…'}
            data-testid="caller-id"
          >
            <span className={`w-2 h-2 rounded-full flex-shrink-0 ${engineReady ? 'bg-emerald-500' : 'bg-amber-400 animate-pulse'}`} />
            <span className="min-w-0">
              <span className="block text-[10px] uppercase tracking-wider font-semibold text-slate-500 dark:text-white/45 leading-none">Calling from</span>
              <span className="block text-sm font-semibold text-slate-900 dark:text-white truncate tabular-nums leading-tight mt-0.5">
                {callerId ? formatPhonePretty(callerId) : 'No number'}
              </span>
            </span>
            {callerIds.length > 1 && <ChevronDownIcon className="w-4 h-4 text-slate-400" />}
          </button>
          {callerOpen && (
            <>
              <div className="fixed inset-0 z-30" onClick={() => setCallerOpen(false)} />
              <div className="absolute z-40 mt-2 w-64 rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-white/10 shadow-xl p-1.5">
                {callerIds.map((n) => (
                  <button
                    key={n}
                    type="button"
                    onClick={() => {
                      onCallerIdChange?.(n);
                      setCallerOpen(false);
                    }}
                    className={`w-full text-left px-3 py-2 rounded-xl text-sm tabular-nums ${n === callerId ? 'bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200' : 'text-slate-700 dark:text-white/80 hover:bg-slate-50 dark:hover:bg-white/5'}`}
                  >
                    {formatPhonePretty(n)}
                  </button>
                ))}
              </div>
            </>
          )}
        </div>
        <div className="flex-1" />
        {creditsLabel && (
          <button
            type="button"
            onClick={onOpenCredits}
            className="flex items-center gap-1 rounded-full px-2.5 py-1.5 text-xs font-semibold bg-indigo-50 text-indigo-700 hover:bg-indigo-100 dark:bg-indigo-500/15 dark:text-indigo-200 dark:hover:bg-indigo-500/25 whitespace-nowrap"
            title={planName ? `${planName} plan · view usage` : 'View usage'}
            data-testid="credits-pill"
          >
            <BoltIcon className="w-3.5 h-3.5" />
            {creditsLabel}
          </button>
        )}
        {!disabled && !calling && trimmed && (
          <button
            type="button"
            onClick={() => {
              const next = !recordNextCall;
              setRecordNextCall(next);
              sessionStorage.setItem('otodial.rec.nextCall', next ? 'on' : 'off');
            }}
            className={`flex items-center gap-1.5 rounded-full px-3 py-1.5 text-xs font-medium transition-colors ${
              recordNextCall
                ? 'bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300'
                : 'bg-slate-100 text-slate-700 hover:bg-slate-200 dark:bg-white/5 dark:text-white/80 dark:hover:bg-white/10'
            }`}
            title={recordNextCall ? 'Recording will start when call connects' : 'Call will not be recorded'}
            data-testid="record-toggle"
          >
            <RecordIcon className="w-3.5 h-3.5" />
            <span>{recordNextCall ? 'Record call' : 'Record call'}</span>
            {recordNextCall && <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />}
          </button>
        )}
      </div>

      {blocker && (
        <div className="mx-4 mb-1 flex items-start gap-2.5 rounded-2xl bg-amber-50 dark:bg-amber-400/10 border border-amber-200/70 dark:border-amber-300/20 px-3 py-2.5 flex-shrink-0" data-testid="dial-blocker">
          <AlertIcon className="w-4 h-4 mt-0.5 text-amber-600 dark:text-amber-300 flex-shrink-0" />
          <p className="flex-1 text-xs text-amber-800 dark:text-amber-100 leading-snug">{blocker.message}</p>
          {blocker.actionLabel && (
            <button type="button" onClick={blocker.onAction} className="text-xs font-semibold text-indigo-700 dark:text-indigo-300 hover:underline whitespace-nowrap">
              {blocker.actionLabel}
            </button>
          )}
        </div>
      )}

      {/* Number display */}
      <div className="flex-shrink-0 px-4 pt-3">
        <div className="flex items-center gap-2">
          {showCountry ? (
            <div className="relative">
              <button
                type="button"
                onClick={() => setCountryOpen((v) => !v)}
                className="flex items-center gap-1 rounded-full px-2 py-1 text-xs font-semibold text-slate-600 dark:text-white/70 hover:bg-slate-100 dark:hover:bg-white/10"
                aria-label="Country code"
              >
                <DialCountryFlags flagCodes={country?.flagCodes || ['US']} />
                <span>{countryCode}</span>
                <ChevronDownIcon className="w-3.5 h-3.5" />
              </button>
              {countryOpen && (
                <>
                  <div className="fixed inset-0 z-30" onClick={() => setCountryOpen(false)} />
                  <div className="absolute z-40 mt-2 w-56 max-h-72 overflow-y-auto rounded-2xl bg-white dark:bg-slate-800 border border-slate-200 dark:border-white/10 shadow-xl p-1.5">
                    {countries.map((c) => (
                      <button
                        key={c.code + c.name}
                        type="button"
                        onClick={() => {
                          onCountryChange?.(c.code);
                          setCountryOpen(false);
                        }}
                        className="w-full px-3 py-2 rounded-xl text-left flex items-center gap-2 text-sm text-slate-800 dark:text-white hover:bg-slate-50 dark:hover:bg-white/5"
                      >
                        <DialCountryFlags flagCodes={c.flagCodes} />
                        <span className="truncate">{c.name}</span>
                        <span className="ml-auto text-slate-400">{c.code}</span>
                      </button>
                    ))}
                  </div>
                </>
              )}
            </div>
          ) : (
            <span className="w-9" aria-hidden="true" />
          )}
          <div className="relative flex-1 min-w-0">
            <input
              ref={inputRef}
              type="tel"
              inputMode={isMobile ? 'none' : 'tel'}
              value={formatAsYouType(value, countryCode)}
              onChange={(e) => onChange(e.target.value.replace(/[^\d+*#]/g, '').slice(0, 32))}
              onPaste={(e) => {
                e.preventDefault();
                const t = e.clipboardData.getData('text').replace(/[^\d+*#]/g, '');
                onChange(`${value || ''}${t}`.slice(0, 32));
              }}
              onKeyDown={(e) => {
                if (e.key === 'Enter') {
                  e.preventDefault();
                  callNow();
                  return;
                }
                const el = e.currentTarget;
                const atEnd = el.selectionStart === el.selectionEnd && el.selectionEnd === el.value.length;
                if (e.key === 'Backspace' && atEnd) {
                  // Formatting characters ( ) - are display-only; always remove a real digit.
                  e.preventDefault();
                  backspace();
                }
              }}
              disabled={disabled}
              placeholder="Enter a number"
              aria-label="Phone number"
              data-testid="dial-input"
              className={`w-full bg-transparent text-center font-light tracking-tight text-slate-900 dark:text-white placeholder:text-slate-300 dark:placeholder:text-white/25 outline-none tabular-nums ${
                isMobile ? 'text-[2rem] h-12' : 'text-[1.7rem] h-11'
              } ${String(value || '').length > 14 ? '!text-2xl' : ''}`}
            />
          </div>
          <span className="w-9 flex justify-end">
            {trimmed && (
              <button type="button" onClick={clear} aria-label="Clear number" className="p-1.5 rounded-full text-slate-400 hover:text-slate-600 hover:bg-slate-100 dark:hover:bg-white/10 dark:hover:text-white">
                <XIcon className="w-4 h-4" />
              </button>
            )}
          </span>
        </div>
        <div className="h-6 mt-0.5 flex items-center justify-center gap-2 text-sm">
          {savedName ? (
            <span className="font-medium text-indigo-600 dark:text-indigo-300 truncate" data-testid="dial-matched-name">{savedName}</span>
          ) : trimmed && onSaveContact && !/[*#]/.test(trimmed) && String(trimmed).replace(/\D/g, '').length >= 7 ? (
            <button type="button" onClick={() => onSaveContact(trimmed)} className="flex items-center gap-1 text-xs font-medium text-slate-500 hover:text-indigo-600 dark:text-white/50 dark:hover:text-indigo-300">
              <UserPlusIcon className="w-3.5 h-3.5" /> Add to contacts
            </button>
          ) : null}
        </div>
      </div>

      {/* Suggestions (contacts & recents, number or T9 name match) */}
      <div className={`flex-shrink-0 px-3 ${suggestions.length ? 'pb-1' : ''}`}>
        {suggestions.map((s) => (
          <button
            key={s.phoneNumber}
            type="button"
            onClick={() => onChange(s.phoneNumber)}
            className="w-full flex items-center gap-3 px-2 py-1.5 rounded-xl hover:bg-slate-50 dark:hover:bg-white/5 text-left"
            data-testid="dial-suggestion"
          >
            <CallerAvatar name={s.name} number={s.phoneNumber} size="w-8 h-8" textSize="text-xs" />
            <span className="min-w-0 flex-1">
              <span className="block text-sm font-medium text-slate-900 dark:text-white truncate">{s.name || formatPhonePretty(s.phoneNumber)}</span>
              <span className="block text-xs text-slate-500 dark:text-white/50 tabular-nums truncate">
                {s.name ? formatPhonePretty(s.phoneNumber) : s.source || 'Recent'}
              </span>
            </span>
          </button>
        ))}
      </div>

      {notice && (
        <div role="alert" className="mx-4 mb-2 flex items-start gap-2 rounded-2xl bg-rose-50 dark:bg-rose-500/10 border border-rose-200/70 dark:border-rose-400/20 px-3 py-2 flex-shrink-0" data-testid="dial-notice">
          <AlertIcon className="w-4 h-4 mt-0.5 text-rose-600 dark:text-rose-300 flex-shrink-0" />
          <p className="flex-1 text-xs text-rose-800 dark:text-rose-100 leading-snug">{notice}</p>
          {onDismissNotice && (
            <button type="button" onClick={onDismissNotice} aria-label="Dismiss" className="text-rose-500 hover:text-rose-700 dark:text-rose-300">
              <XIcon className="w-3.5 h-3.5" />
            </button>
          )}
        </div>
      )}

      {/* Keypad */}
      <div className="flex-1 min-h-0 flex flex-col justify-center">
        <div className={`grid grid-cols-3 place-items-center mx-auto ${isMobile ? 'gap-x-6 gap-y-3.5 [@media(max-height:740px)]:gap-y-2' : 'gap-x-4 gap-y-2.5'}`}>
          {DIAL_KEYS.map((k) => (
            <Key
              key={k.digit}
              {...k}
              size={keySize}
              disabled={disabled}
              onPress={append}
              onLongPress={k.digit === '0' ? () => append('+') : null}
            />
          ))}
        </div>

        {/* Actions */}
        <div className={`grid grid-cols-3 place-items-center mx-auto mt-4 ${isMobile ? 'gap-x-6' : 'gap-x-4'}`}>
          <button
            type="button"
            onClick={() => trimmed && onMessage?.(trimmed)}
            disabled={!trimmed || !onMessage}
            aria-label="Send a message"
            title="Send a message"
            className={`${keySize} rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:text-white/60 dark:hover:bg-white/10 disabled:opacity-0 transition-opacity`}
          >
            <MessageIcon className="w-6 h-6" />
          </button>
          <button
            type="button"
            onClick={callNow}
            disabled={disabled || calling || (!trimmed && !lastDialed)}
            aria-label={trimmed ? 'Call' : 'Recall last number'}
            title={trimmed ? 'Call' : 'Recall last number'}
            data-testid="dial-call"
            className={`${keySize} rounded-full flex items-center justify-center text-white bg-emerald-500 hover:bg-emerald-600 active:bg-emerald-700 shadow-lg shadow-emerald-500/30 disabled:opacity-40 disabled:shadow-none disabled:cursor-not-allowed transition-all active:scale-95`}
          >
            {calling ? <span className="w-6 h-6 border-[2.5px] border-white border-t-transparent rounded-full animate-spin" /> : <PhoneGlyph className="w-7 h-7" />}
          </button>
          <button
            type="button"
            {...backLp.handlers}
            onClick={() => {
              if (backLp.consumeLongPress()) return;
              backspace();
            }}
            disabled={!trimmed}
            aria-label="Delete (hold to clear)"
            title="Delete (hold to clear)"
            className={`${keySize} rounded-full flex items-center justify-center text-slate-500 hover:bg-slate-100 dark:text-white/60 dark:hover:bg-white/10 disabled:opacity-0 transition-opacity`}
          >
            <BackspaceIcon className="w-6 h-6" />
          </button>
        </div>
      </div>
      <div className={isMobile ? 'h-28 flex-shrink-0' : 'h-5 flex-shrink-0'} />
    </div>
  );
}

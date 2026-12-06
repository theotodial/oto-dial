import { useCallback, useEffect, useRef, useState } from 'react';

/**
 * In-call DTMF keypad (Google Voice-style).
 *
 * Compact panel intended to sit in the lower portion of an active call screen
 * so the caller name/number and timer stay visible above it. Reusable from the
 * web CallWindow and from a future Capacitor Android shell of the same frontend.
 *
 * DTMF transport is the caller's responsibility: pass `onDigit` that forwards
 * to `useCall().sendDTMF`. On FreeSWITCH that is JsSIP `session.sendDTMF` with
 * RFC2833; on the legacy Telnyx path it is `call.dtmf`.
 */

export const DTMF_DIGITS = [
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

const DTMF_SET = new Set(DTMF_DIGITS.map((d) => d.digit));

/** Map a keyboard event to a DTMF digit, or null. */
export function dtmfDigitFromKeyboardEvent(event) {
  if (!event || event.metaKey || event.ctrlKey || event.altKey) return null;
  const key = event.key;
  if (key && DTMF_SET.has(key)) return key;
  // Numpad * / # and some layouts
  if (event.code === 'NumpadMultiply') return '*';
  return null;
}

function isTypingInField(target) {
  if (!target) return false;
  const tag = target.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return true;
  return Boolean(target.isContentEditable);
}

export default function InCallKeypad({
  onDigit,
  onHide,
  digits = '',
  enableKeyboard = true,
  className = '',
  hideLabel = 'Hide',
}) {
  const [pressed, setPressed] = useState(null);
  const flashTimerRef = useRef(null);

  const flash = useCallback((digit) => {
    setPressed(digit);
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => setPressed(null), 150);
  }, []);

  useEffect(() => () => {
    if (flashTimerRef.current) clearTimeout(flashTimerRef.current);
  }, []);

  const handleDigit = useCallback(
    (digit) => {
      if (!DTMF_SET.has(digit)) return;
      flash(digit);
      if (typeof onDigit === 'function') onDigit(digit);
    },
    [flash, onDigit]
  );

  useEffect(() => {
    if (!enableKeyboard) return undefined;
    const onKeyDown = (event) => {
      if (isTypingInField(event.target)) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        if (typeof onHide === 'function') onHide();
        return;
      }
      const digit = dtmfDigitFromKeyboardEvent(event);
      if (!digit) return;
      event.preventDefault();
      handleDigit(digit);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [enableKeyboard, handleDigit, onHide]);

  return (
    <div
      className={`flex flex-col w-full max-w-[340px] mx-auto ${className}`}
      role="group"
      aria-label="In-call keypad"
    >
      <div
        className="min-h-[2.75rem] mb-4 px-2 pt-1 flex items-center justify-center"
        aria-live="polite"
        aria-atomic="true"
        data-testid="incall-dtmf-display"
      >
        {digits ? (
          <p className="text-2xl sm:text-[1.75rem] font-light text-white tracking-[0.22em] tabular-nums text-center break-all leading-tight">
            {digits}
          </p>
        ) : (
          <p className="text-sm text-white/40 tracking-wide text-center">Enter extension</p>
        )}
      </div>

      <div className="grid grid-cols-3 gap-x-5 gap-y-3 [@media(max-height:700px)]:gap-y-2 place-items-center">
        {DTMF_DIGITS.map(({ digit, letters }) => {
          const isPressed = pressed === digit;
          return (
            <button
              key={digit}
              type="button"
              aria-label={`Send ${digit}`}
              onPointerDown={(e) => {
                // Immediate visual feedback on touch; click still fires onDigit.
                if (e.pointerType === 'touch') flash(digit);
              }}
              onClick={() => handleDigit(digit)}
              className={`w-[4.25rem] h-[4.25rem] sm:w-[4.5rem] sm:h-[4.5rem] [@media(max-height:700px)]:w-14 [@media(max-height:700px)]:h-14 rounded-full flex flex-col items-center justify-center select-none touch-manipulation transition-all duration-100 ease-out ${
                isPressed
                  ? 'bg-white text-slate-900 scale-95 shadow-inner'
                  : 'bg-white/15 text-white hover:bg-white/25 active:bg-white active:text-slate-900 active:scale-95'
              }`}
            >
              <span
                className={`leading-none font-normal ${
                  digit === '*' || digit === '#' ? 'text-[1.85rem]' : 'text-[1.7rem]'
                }`}
              >
                {digit}
              </span>
              {letters ? (
                <span className="text-[0.62rem] font-semibold tracking-[0.18em] text-current/60 mt-0.5 leading-none">
                  {letters}
                </span>
              ) : (
                <span className="h-[0.7rem] mt-0.5" />
              )}
            </button>
          );
        })}
      </div>

      {typeof onHide === 'function' && (
        <div className="mt-4 flex justify-center">
          <button
            type="button"
            onClick={onHide}
            aria-label="Hide keypad"
            className="flex items-center gap-2 px-4 py-2 rounded-full text-sm font-medium text-white/80 hover:text-white hover:bg-white/10 active:bg-white/20 transition-colors touch-manipulation"
          >
            <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
            {hideLabel}
          </button>
        </div>
      )}
    </div>
  );
}

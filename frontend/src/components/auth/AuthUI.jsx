import { useId, useState } from 'react';

/**
 * Shared auth UI (Login / Signup) — Otodial v3 look, same tokens as the Android app:
 * soft indigo-tinted canvas, white / night cards, 12px radius controls, 2px indigo focus ring.
 */

export const GoogleIcon = () => (
  <svg className="w-5 h-5" viewBox="0 0 24 24" fill="none" aria-hidden="true">
    <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92c-.26 1.37-1.04 2.53-2.21 3.31v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.09z" fill="#4285F4" />
    <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
    <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
    <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
  </svg>
);

const EyeIcon = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M15 12a3 3 0 11-6 0 3 3 0 016 0z" />
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M2.458 12C3.732 7.943 7.523 5 12 5c4.478 0 8.268 2.943 9.542 7-1.274 4.057-5.064 7-9.542 7-4.477 0-8.268-2.943-9.542-7z" />
  </svg>
);

const EyeOffIcon = () => (
  <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={1.8} d="M13.875 18.825A10.05 10.05 0 0112 19c-4.478 0-8.268-2.943-9.543-7a9.97 9.97 0 011.563-3.029m5.858.908a3 3 0 114.243 4.243M9.878 9.878l4.242 4.242M9.88 9.88l-3.29-3.29m7.532 7.532l3.29 3.29M3 3l3.59 3.59m0 0A9.953 9.953 0 0112 5c4.478 0 8.268 2.943 9.543 7a10.025 10.025 0 01-4.132 5.411m0 0L21 21" />
  </svg>
);

const AlertIcon = () => (
  <svg className="w-4 h-4 shrink-0 mt-0.5" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M12 9v4m0 4h.01M10.29 3.86L1.82 18a2 2 0 001.71 3h16.94a2 2 0 001.71-3L13.71 3.86a2 2 0 00-3.42 0z" />
  </svg>
);

export const INPUT_BASE =
  'w-full h-12 px-3.5 rounded-xl border bg-white dark:bg-oto-night-card-alt text-[15px] ' +
  'text-oto-ink dark:text-oto-night-ink placeholder-oto-muted dark:placeholder-oto-night-muted ' +
  'outline-none transition-colors focus:ring-2 focus:ring-oto-brand/40 dark:focus:ring-oto-night-brand/40 ' +
  'focus:border-oto-brand dark:focus:border-oto-night-brand';
const INPUT_OK = 'border-oto-stroke dark:border-oto-night-stroke';
const INPUT_ERR = 'border-red-500 dark:border-red-400 focus:border-red-500 focus:ring-red-500/30';

/** Page canvas + centered card with the logo mark and a heading. */
export function AuthShell({ title, subtitle, children, footer, wide = false, toolbar = null }) {
  return (
    <div className="min-h-screen overflow-x-hidden pt-20 pb-10 px-4 flex items-start sm:items-center justify-center bg-[#FFFFFF] dark:bg-[#09090B]">
      <div className={`w-full min-w-0 ${wide ? 'max-w-3xl' : 'max-w-[26rem]'}`}>
        {toolbar ? <div className="mb-3 flex justify-end">{toolbar}</div> : null}
        <div className="rounded-3xl border border-[#E2E8F0] dark:border-[#27272A] bg-[#FFFFFF] dark:bg-[#111114] shadow-[0_10px_40px_-12px_rgba(15,23,42,0.12)] dark:shadow-none px-4 py-6 sm:px-8 sm:py-8">
          <div className="flex flex-col items-center text-center mb-6">
            <h1 className="text-[22px] font-bold tracking-tight text-[#0F172A] dark:text-[#FAFAFA]">{title}</h1>
            {subtitle ? (
              <p className="mt-1 text-sm text-slate-600 dark:text-zinc-300">{subtitle}</p>
            ) : null}
          </div>
          {children}
        </div>
        {footer ? (
          <p className="mt-5 text-center text-sm text-slate-600 dark:text-zinc-300">{footer}</p>
        ) : null}
      </div>
    </div>
  );
}

export function AuthAlert({ tone = 'error', children }) {
  if (!children) return null;
  const tones = {
    error: 'bg-red-50 dark:bg-red-500/10 border-red-200 dark:border-red-500/30 text-red-700 dark:text-red-300',
    success: 'bg-emerald-50 dark:bg-emerald-500/10 border-emerald-200 dark:border-emerald-500/30 text-emerald-800 dark:text-emerald-300',
    info: 'bg-oto-brand-soft dark:bg-oto-night-brand-soft border-indigo-200 dark:border-indigo-400/30 text-indigo-800 dark:text-indigo-200',
  };
  return (
    <div role={tone === 'error' ? 'alert' : 'status'} className={`mb-4 flex gap-2 rounded-xl border px-3 py-2.5 text-sm whitespace-pre-line ${tones[tone]}`}>
      {tone === 'error' ? <AlertIcon /> : null}
      <div className="min-w-0 break-words">{children}</div>
    </div>
  );
}

export function GoogleButton({ onClick, disabled, label = 'Continue with Google' }) {
  return (
    <button
      type="button"
      onClick={onClick}
      disabled={disabled}
      className="w-full h-12 rounded-xl border border-oto-stroke dark:border-oto-night-stroke bg-white dark:bg-oto-night-card-alt
        text-[15px] font-semibold text-oto-ink dark:text-oto-night-ink flex items-center justify-center gap-3
        hover:bg-oto-card-alt dark:hover:bg-oto-night-bg-alt active:scale-[0.99] transition
        focus:outline-none focus-visible:ring-2 focus-visible:ring-oto-brand/40 disabled:opacity-60"
    >
      <GoogleIcon />
      <span>{label}</span>
    </button>
  );
}

export function AuthDivider({ children = 'or' }) {
  return (
    <div className="flex items-center gap-3 my-5" role="separator">
      <div className="h-px flex-1 bg-oto-stroke dark:bg-oto-night-stroke" />
      <span className="text-xs font-medium uppercase tracking-wider text-oto-muted dark:text-oto-night-muted">{children}</span>
      <div className="h-px flex-1 bg-oto-stroke dark:bg-oto-night-stroke" />
    </div>
  );
}

export function FieldLabel({ htmlFor, children, required }) {
  return (
    <label htmlFor={htmlFor} className="block text-[13px] font-semibold text-oto-soft dark:text-oto-night-soft mb-1.5">
      {children}
      {required ? <span className="text-oto-muted dark:text-oto-night-muted font-normal"> *</span> : null}
    </label>
  );
}

export function AuthField({ label, error, hint, required, className = '', ...inputProps }) {
  const id = useId();
  return (
    <div className={className}>
      {label ? <FieldLabel htmlFor={id}>{label}</FieldLabel> : null}
      <input
        id={id}
        required={required}
        aria-invalid={error ? 'true' : undefined}
        className={`${INPUT_BASE} ${error ? INPUT_ERR : INPUT_OK}`}
        {...inputProps}
      />
      {error ? <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p> : hint ? <p className="mt-1 text-xs text-oto-muted dark:text-oto-night-muted">{hint}</p> : null}
    </div>
  );
}

export function PasswordField({ label, error, hint, required, className = '', labelAside, ...inputProps }) {
  const id = useId();
  const [show, setShow] = useState(false);
  return (
    <div className={className}>
      {label ? (
        <div className="flex items-baseline justify-between">
          <FieldLabel htmlFor={id}>{label}</FieldLabel>
          {labelAside}
        </div>
      ) : null}
      <div className="relative">
        <input
          id={id}
          type={show ? 'text' : 'password'}
          required={required}
          aria-invalid={error ? 'true' : undefined}
          className={`${INPUT_BASE} pr-12 ${error ? INPUT_ERR : INPUT_OK}`}
          {...inputProps}
        />
        <button
          type="button"
          onClick={() => setShow((v) => !v)}
          aria-label={show ? 'Hide password' : 'Show password'}
          aria-pressed={show}
          className="absolute right-1.5 top-1/2 -translate-y-1/2 w-9 h-9 rounded-lg flex items-center justify-center
            text-oto-muted dark:text-oto-night-muted hover:text-oto-ink dark:hover:text-oto-night-ink
            focus:outline-none focus-visible:ring-2 focus-visible:ring-oto-brand/40"
        >
          {show ? <EyeOffIcon /> : <EyeIcon />}
        </button>
      </div>
      {error ? <p className="mt-1 text-xs text-red-600 dark:text-red-400">{error}</p> : hint ? <p className="mt-1 text-xs text-oto-muted dark:text-oto-night-muted">{hint}</p> : null}
    </div>
  );
}

export function PrimaryButton({ loading, loadingLabel, children, ...props }) {
  return (
    <button
      type="submit"
      disabled={loading}
      className="w-full h-12 rounded-xl text-[15px] font-semibold text-white transition active:scale-[0.99]
        bg-oto-brand hover:bg-indigo-700 dark:bg-indigo-500 dark:hover:bg-indigo-400
        shadow-[0_6px_18px_-6px_rgba(79,70,229,0.55)] dark:shadow-none
        focus:outline-none focus-visible:ring-2 focus-visible:ring-offset-2 focus-visible:ring-oto-brand/60 dark:focus-visible:ring-offset-oto-night-card
        disabled:opacity-70 disabled:cursor-not-allowed flex items-center justify-center gap-2"
      {...props}
    >
      {loading ? (
        <>
          <span className="w-4 h-4 rounded-full border-2 border-white/40 border-t-white animate-spin" aria-hidden="true" />
          <span>{loadingLabel}</span>
        </>
      ) : (
        children
      )}
    </button>
  );
}

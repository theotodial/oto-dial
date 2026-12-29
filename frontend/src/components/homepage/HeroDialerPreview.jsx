const DIAL_KEYS = [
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

const TRANSCRIPT = [
  { t: '00:04', text: 'Hi, this is Jordan with OTO Dial. Do you have a minute?' },
  { t: '00:11', text: 'Yes — go ahead. I wanted to confirm the US number and SMS setup.' },
  { t: '00:22', text: 'You are live on +1 (415) 555‑0188. I can add Maya to this call.' },
  { t: '00:31', text: 'Perfect. Send the transcript after we wrap.' },
];

function MicIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <rect x="9" y="2" width="6" height="12" rx="3" />
      <path d="M5 10a7 7 0 0014 0M12 17v4M8 21h8" />
    </svg>
  );
}

function KeypadIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      {[5, 12, 19].flatMap((y) => [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y - 1} r="1.7" />))}
      <circle cx="12" cy="22" r="1.5" />
    </svg>
  );
}

function PauseIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <circle cx="12" cy="12" r="9" />
      <path d="M10 9v6M14 9v6" />
    </svg>
  );
}

function HeadsetIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <path d="M4 14v-2a8 8 0 0116 0v2" />
      <rect x="3" y="14" width="4" height="6" rx="1.5" />
      <rect x="17" y="14" width="4" height="6" rx="1.5" />
    </svg>
  );
}

function UserPlusIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <circle cx="9" cy="8" r="4" />
      <path d="M2 21a7 7 0 0114 0M19 8v6M16 11h6" />
    </svg>
  );
}

function HangupGlyph({ className = 'w-7 h-7' }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 01-.56.9 11.5 11.5 0 00-2.66 1.85 1 1 0 01-1.41-.02L.29 13.07a1 1 0 010-1.41C3.34 8.77 7.46 7 12 7s8.66 1.77 11.71 4.66a1 1 0 010 1.41l-2.48 2.48a1 1 0 01-1.41.02 11.27 11.27 0 00-2.67-1.85 1 1 0 01-.56-.9v-3.1A15 15 0 0012 9z" />
    </svg>
  );
}

function PhoneGlyph({ className = 'w-6 h-6' }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.02-.24 11.4 11.4 0 003.57.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1.02l-2.2 2.2z" />
    </svg>
  );
}

function BoltIcon({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" />
    </svg>
  );
}

function RecordDot({ className = 'w-3.5 h-3.5' }) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor">
      <circle cx="12" cy="12" r="6" />
    </svg>
  );
}

function MessageIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <path d="M21 12a8 8 0 01-11.6 7.14L4 20l1.1-4.4A8 8 0 1121 12z" />
    </svg>
  );
}

function BackspaceIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24">
      <path d="M21 5H9l-6 7 6 7h12a1 1 0 001-1V6a1 1 0 00-1-1z" />
      <path d="M17 9l-5 6M12 9l5 6" />
    </svg>
  );
}

function StopIcon({ className = 'w-5 h-5' }) {
  return (
    <svg className={className} fill="currentColor" viewBox="0 0 24 24">
      <path d="M6 6h12v12H6z" />
    </svg>
  );
}

function Control({ label, active = false, tone = 'default', children }) {
  const ring =
    tone === 'danger' && active
      ? 'bg-rose-500 text-white shadow-lg shadow-rose-500/30'
      : active
        ? 'bg-white text-slate-900 shadow-lg shadow-white/20'
        : 'bg-white/10 text-white';
  return (
    <div className="flex flex-col items-center gap-1.5">
      <span className={`w-10 h-10 rounded-xl flex items-center justify-center ${ring}`}>{children}</span>
      <span className="text-[10px] font-medium text-white/80">{label}</span>
    </div>
  );
}

function DialPadPreview() {
  return (
    <div className="flex flex-col h-full min-h-0 bg-white dark:bg-slate-900" data-preview="dialpad">
      <div className="flex items-center gap-2 px-3 pt-3 pb-1.5">
        <div className="flex items-center gap-2 min-w-0 rounded-full pl-2 pr-2.5 py-1 bg-slate-100 dark:bg-white/[0.06]">
          <span className="w-2 h-2 rounded-full bg-emerald-500 flex-shrink-0" />
          <span className="min-w-0">
            <span className="block text-[9px] uppercase tracking-wider font-semibold text-slate-500 dark:text-white/45 leading-none">
              Calling from
            </span>
            <span className="block text-[11px] font-semibold text-slate-900 dark:text-white truncate tabular-nums leading-tight mt-0.5">
              +1 (415) 555‑0188
            </span>
          </span>
        </div>
        <div className="flex-1" />
        <span className="flex items-center gap-1 rounded-full px-2 py-1 text-[10px] font-semibold bg-indigo-50 text-indigo-700 dark:bg-indigo-500/15 dark:text-indigo-200 whitespace-nowrap">
          <BoltIcon />
          1,894 credits
        </span>
      </div>

      <div className="px-3 pt-1 flex justify-end">
        <span className="inline-flex items-center gap-1 rounded-full px-2.5 py-1 text-[10px] font-medium bg-rose-50 text-rose-700 dark:bg-rose-500/15 dark:text-rose-300">
          <RecordDot className="w-3 h-3" />
          Record call
          <span className="w-1.5 h-1.5 rounded-full bg-rose-500 animate-pulse" />
        </span>
      </div>

      <div className="px-3 pt-2">
        <div className="text-center font-light tracking-tight text-slate-900 dark:text-white tabular-nums text-[1.15rem] leading-none px-1">
          (212) 555‑0142
        </div>
        <div className="h-5 mt-0.5 flex items-center justify-center text-[11px] font-medium text-indigo-600 dark:text-indigo-300">
          Sales prospect
        </div>
      </div>

      <div className="flex-1 min-h-0 flex flex-col justify-center pb-2">
        <div className="grid grid-cols-3 place-items-center mx-auto gap-x-3 gap-y-1.5">
          {DIAL_KEYS.map((k) => (
            <div
              key={k.digit}
              className="w-11 h-11 rounded-full flex flex-col items-center justify-center bg-slate-100 text-slate-900 dark:bg-white/[0.07] dark:text-white"
            >
              <span className={`leading-none ${k.digit === '*' ? 'text-xl translate-y-0.5' : 'text-[1.15rem]'} font-normal`}>
                {k.digit}
              </span>
              <span className="h-2.5 mt-0.5 text-[0.5rem] font-semibold tracking-[0.14em] text-slate-500 dark:text-white/45 leading-none">
                {k.letters}
              </span>
            </div>
          ))}
        </div>
        <div className="grid grid-cols-3 place-items-center mx-auto mt-2.5 gap-x-3">
          <span className="w-11 h-11 rounded-full flex items-center justify-center text-slate-500 dark:text-white/60">
            <MessageIcon />
          </span>
          <span className="w-11 h-11 rounded-full flex items-center justify-center text-white bg-emerald-500 shadow-lg shadow-emerald-500/30">
            <PhoneGlyph className="w-5 h-5" />
          </span>
          <span className="w-11 h-11 rounded-full flex items-center justify-center text-slate-500 dark:text-white/60">
            <BackspaceIcon />
          </span>
        </div>
      </div>
    </div>
  );
}

function CallWindowPreview() {
  return (
    <div className="relative h-full min-h-0 flex flex-col overflow-hidden text-white bg-[radial-gradient(120%_80%_at_50%_0%,#312e81_0%,#0f172a_55%,#020617_100%)]" data-preview="call-window">
      <div className="flex items-center justify-between px-3 pt-2.5 pb-1">
        <span className="text-[11px] font-medium text-white/70">Hide</span>
        <span className="flex items-center gap-1.5 text-[10px] font-medium text-white/50">
          <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
          Otodial
        </span>
      </div>

      <div className="flex flex-col items-center px-4 pt-2 pb-2 text-center">
        <div className="w-12 h-12 rounded-full bg-gradient-to-br from-indigo-500 to-violet-600 flex items-center justify-center text-white text-base font-semibold ring-4 ring-white/10 shadow-2xl">
          SP
        </div>
        <div className="mt-2 text-lg font-semibold tracking-tight leading-tight">Sales prospect</div>
        <div className="text-[11px] text-white/60 mt-0.5 tabular-nums">+1 (212) 555‑0142</div>
        <div className="mt-2 flex items-center justify-center gap-1.5">
          <span className="px-2.5 py-0.5 rounded-full text-[10px] font-medium border bg-emerald-500/20 text-emerald-300 border-emerald-500/30">
            02:47
          </span>
          <span className="flex items-center gap-1 px-2.5 py-0.5 rounded-full bg-rose-500/20 text-rose-200 border border-rose-500/30 text-[10px] font-mono font-semibold">
            <span className="w-1.5 h-1.5 rounded-full bg-rose-400 animate-pulse" />
            REC 02:47
          </span>
        </div>
      </div>

      <div className="px-3 pb-2">
        <div className="rounded-2xl border border-white/10 bg-slate-900/95 shadow-2xl overflow-hidden">
          <div className="flex items-center justify-between px-3 py-1.5 border-b border-white/10">
            <span className="text-[11px] font-semibold text-white flex items-center gap-1.5">
              <UserPlusIcon className="w-3.5 h-3.5 text-indigo-400" />
              Conference
            </span>
            <span className="text-[10px] text-white/50">3 participants</span>
          </div>
          <div className="p-2 space-y-1">
            {[
              { name: 'Maya Chen', number: '+1 (415) 555‑0199', talking: true },
              { name: 'Alex Rivera', number: '+1 (646) 555‑0174', talking: false },
            ].map((p) => (
              <div key={p.number} className="flex items-center justify-between px-2 py-1 rounded-xl bg-slate-800/50 border border-white/5">
                <div className="min-w-0">
                  <div className="text-[11px] font-medium text-white truncate">{p.name}</div>
                  <div className="text-[10px] text-white/50 tabular-nums truncate">{p.number}</div>
                </div>
                {p.talking ? (
                  <span className="flex items-center gap-1 text-[10px] text-emerald-300 bg-emerald-500/10 px-1.5 py-0.5 rounded-full">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-400" />
                    Talking
                  </span>
                ) : (
                  <span className="text-[10px] text-white/40">On call</span>
                )}
              </div>
            ))}
          </div>
        </div>
      </div>

      <div className="px-3 mt-auto pb-3">
        <div className="grid grid-cols-3 gap-x-2 gap-y-2.5 max-w-[15rem] mx-auto mb-3">
          <Control label="Mute">
            <MicIcon />
          </Control>
          <Control label="Keypad">
            <KeypadIcon />
          </Control>
          <Control label="Hold">
            <PauseIcon />
          </Control>
          <Control label="Audio">
            <HeadsetIcon />
          </Control>
          <Control label="Stop recording" active tone="danger">
            <StopIcon />
          </Control>
          <Control label="Add person" active>
            <UserPlusIcon />
          </Control>
        </div>
        <div className="flex justify-center">
          <span className="w-12 h-12 bg-rose-500 rounded-full flex items-center justify-center shadow-lg shadow-rose-900/40">
            <HangupGlyph className="w-6 h-6" />
          </span>
        </div>
      </div>
    </div>
  );
}

function TranscriptPanel() {
  return (
    <div className="h-full min-h-0 bg-white dark:bg-slate-900 px-3 py-2.5 grid sm:grid-cols-[minmax(0,0.9fr)_minmax(0,1.2fr)] gap-3" data-preview="post-call">
      <div className="min-w-0">
        <div className="text-[10px] uppercase tracking-wide font-semibold text-gray-500 dark:text-gray-400">Call recording</div>
        <div className="mt-0.5 text-sm font-semibold text-gray-900 dark:text-white">Sales prospect · 02:47</div>
        <div className="mt-2 flex items-center gap-2">
          <span className="w-8 h-8 rounded-full bg-indigo-600 text-white flex items-center justify-center flex-shrink-0">
            <svg className="w-3.5 h-3.5 ml-0.5" fill="currentColor" viewBox="0 0 24 24">
              <path d="M8 5v14l11-7z" />
            </svg>
          </span>
          <div className="flex-1 min-w-0">
            <div className="h-1.5 rounded-full bg-gray-100 dark:bg-slate-700 overflow-hidden">
              <div className="h-full w-[62%] bg-indigo-500 rounded-full" />
            </div>
            <div className="mt-1 flex justify-between text-[10px] text-gray-500 dark:text-gray-400 tabular-nums">
              <span>01:44</span>
              <span>02:47</span>
            </div>
          </div>
        </div>
        <div className="mt-2 inline-flex items-center gap-1.5 rounded-full bg-blue-50 dark:bg-blue-500/15 px-2 py-0.5 text-[10px] font-medium text-blue-600 dark:text-blue-300">
          View Transcript
        </div>
      </div>
      <div className="min-w-0 min-h-0">
        <div className="text-[10px] uppercase tracking-wide font-semibold text-gray-500 dark:text-gray-400">Post-call transcript</div>
        <div className="mt-1.5 space-y-1 overflow-hidden">
          {TRANSCRIPT.slice(0, 3).map((line) => (
            <div key={line.t} className="flex gap-2">
              <span className="text-[10px] font-mono text-gray-500 dark:text-gray-400 w-8 flex-shrink-0">{line.t}</span>
              <p className="text-[11px] leading-snug text-gray-800 dark:text-gray-100 truncate sm:whitespace-normal sm:line-clamp-2">{line.text}</p>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}

export default function HeroDialerPreview() {
  return (
    <figure className="relative m-0" data-preview="hero-dialer">
      <div
        aria-hidden
        className="absolute -inset-6 bg-gradient-to-tr from-indigo-500/12 via-purple-500/8 to-emerald-400/8 dark:from-indigo-500/22 dark:via-purple-500/12 dark:to-emerald-500/14 rounded-[2rem] blur-2xl"
      />
      <div className="relative rounded-2xl border border-gray-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl shadow-indigo-500/10 overflow-hidden ring-1 ring-black/5 dark:ring-white/5">
        <div className="flex items-center justify-between px-4 py-2.5 border-b border-gray-100 dark:border-slate-800 bg-gray-50/90 dark:bg-slate-800/60">
          <div className="flex items-center gap-2">
            <span className="w-2.5 h-2.5 rounded-full bg-rose-400/90" />
            <span className="w-2.5 h-2.5 rounded-full bg-amber-400/90" />
            <span className="w-2.5 h-2.5 rounded-full bg-emerald-400/90" />
          </div>
          <div className="text-[11px] font-medium text-gray-600 dark:text-gray-300 tracking-wide tabular-nums">
            otodial.com/recents
          </div>
          <div className="flex items-center gap-1.5 text-[11px] font-semibold text-emerald-600 dark:text-emerald-400">
            <span className="w-1.5 h-1.5 rounded-full bg-emerald-500 animate-pulse" />
            Live
          </div>
        </div>

        {/* Desktop / tablet: real DialPad + in-call window, then post-call media */}
        <div className="hidden sm:block">
          <div className="grid sm:grid-cols-2 h-[34rem]">
            <div className="border-r border-gray-100 dark:border-slate-800 min-h-0">
              <DialPadPreview />
            </div>
            <div className="min-h-0">
              <CallWindowPreview />
            </div>
          </div>
          <div className="h-[8.5rem] border-t border-gray-100 dark:border-slate-800">
            <TranscriptPanel />
          </div>
        </div>

        {/* Mobile: in-call first, then transcript */}
        <div className="sm:hidden">
          <div className="h-[34rem]">
            <CallWindowPreview />
          </div>
          <div className="h-56 border-t border-gray-100 dark:border-slate-800">
            <TranscriptPanel />
          </div>
        </div>
      </div>

      <figcaption className="mt-3 flex flex-wrap gap-2 justify-center lg:justify-start">
        {['Call recording', 'Post-call transcript', 'Conference call'].map((label) => (
          <span
            key={label}
            className="inline-flex items-center rounded-full border border-gray-200 dark:border-slate-700 bg-white/80 dark:bg-slate-800/80 px-2.5 py-1 text-[11px] font-medium text-gray-700 dark:text-gray-200"
          >
            {label}
          </span>
        ))}
      </figcaption>
    </figure>
  );
}

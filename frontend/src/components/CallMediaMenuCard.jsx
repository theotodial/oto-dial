import { useState } from 'react';
import { useNavigate } from 'react-router-dom';

const ITEMS = [
  {
    path: '/recordings',
    title: 'Recordings',
    subtitle: 'Play, download, and manage call audio',
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
      </svg>
    ),
  },
  {
    path: '/transcripts',
    title: 'Transcripts',
    subtitle: 'Read and search call transcripts',
    icon: (
      <svg className="w-5 h-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    ),
  },
];

export default function CallMediaMenuCard() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);

  return (
    <section className="dash-card dash-rise dash-rise-3 h-full rounded-[28px] border border-gray-200/80 bg-white shadow-sm dark:border-slate-700 dark:bg-slate-800">
      <button
        type="button"
        onClick={() => setOpen((v) => !v)}
        className="flex w-full items-center justify-between gap-3 px-5 py-5 text-left"
        aria-expanded={open}
        aria-controls="call-media-menu"
      >
        <div className="flex min-w-0 items-center gap-3">
          <div className="flex h-11 w-11 flex-shrink-0 items-center justify-center rounded-2xl bg-violet-50 text-violet-600 dark:bg-violet-500/15 dark:text-violet-300">
            <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M4 6h16M4 12h10M4 18h16" />
            </svg>
          </div>
          <div className="min-w-0">
            <p className="text-[11px] font-semibold uppercase tracking-[0.16em] text-violet-500 dark:text-violet-300">Library</p>
            <p className="text-lg font-semibold text-gray-900 dark:text-white">Call media</p>
            <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">Recordings and transcripts</p>
          </div>
        </div>
        <svg
          className={`h-5 w-5 flex-shrink-0 text-gray-400 transition-transform duration-300 ${open ? 'rotate-180' : ''}`}
          fill="none"
          stroke="currentColor"
          viewBox="0 0 24 24"
        >
          <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
        </svg>
      </button>

      <div id="call-media-menu" className={`dash-expand ${open ? 'is-open' : ''}`} aria-hidden={!open} inert={!open ? true : undefined}>
        <div>
          <div className="border-t border-gray-100 dark:border-slate-700">
            {ITEMS.map((item) => (
              <button
                key={item.path}
                type="button"
                onClick={() => navigate(item.path)}
                className="flex w-full items-center gap-3 px-5 py-4 text-left transition-colors hover:bg-gray-50 dark:hover:bg-slate-700/50"
              >
                <div className="flex h-10 w-10 flex-shrink-0 items-center justify-center rounded-xl bg-gray-50 text-gray-700 dark:bg-slate-900 dark:text-gray-200">
                  {item.icon}
                </div>
                <div className="min-w-0 flex-1">
                  <p className="text-sm font-semibold text-gray-900 dark:text-white">{item.title}</p>
                  <p className="mt-0.5 text-xs text-gray-500 dark:text-gray-400">{item.subtitle}</p>
                </div>
                <span className="flex-shrink-0 text-xs font-medium text-indigo-600 dark:text-indigo-300">Open</span>
              </button>
            ))}
          </div>
        </div>
      </div>
    </section>
  );
}

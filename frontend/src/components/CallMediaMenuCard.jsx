import { useNavigate } from 'react-router-dom';

const ITEMS = [
  {
    path: '/recordings',
    title: 'Recordings',
    subtitle: 'Play, download, and manage call audio',
    icon: (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 11a7 7 0 01-7 7m0 0a7 7 0 01-7-7m7 7v4m0 0H8m4 0h4m-4-8a3 3 0 01-3-3V5a3 3 0 116 0v6a3 3 0 01-3 3z" />
      </svg>
    ),
  },
  {
    path: '/transcripts',
    title: 'Transcripts',
    subtitle: 'Read and search call transcripts',
    icon: (
      <svg className="h-5 w-5" fill="none" stroke="currentColor" viewBox="0 0 24 24">
        <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M9 12h6m-6 4h6m2 5H7a2 2 0 01-2-2V5a2 2 0 012-2h5.586a1 1 0 01.707.293l5.414 5.414a1 1 0 01.293.707V19a2 2 0 01-2 2z" />
      </svg>
    ),
  },
];

export default function CallMediaMenuCard() {
  const navigate = useNavigate();

  return (
    <section className="oto-panel oto-in oto-in-3 flex h-full flex-col p-5">
      <div className="mb-2">
        <p className="oto-kicker">Library</p>
        <h2 className="oto-title mt-1 text-xl font-semibold">Call media</h2>
        <p className="oto-muted mt-1 text-sm">Recordings and transcripts, one tap away.</p>
      </div>
      <div className="mt-2 divide-y divide-black/5 dark:divide-white/10">
        {ITEMS.map((item) => (
          <button
            key={item.path}
            type="button"
            onClick={() => navigate(item.path)}
            className="oto-row"
          >
            <span className="oto-icon">{item.icon}</span>
            <span className="min-w-0 flex-1">
              <span className="oto-title block text-sm font-semibold">{item.title}</span>
              <span className="oto-muted mt-0.5 block text-xs">{item.subtitle}</span>
            </span>
            <span className="oto-soft text-xs font-semibold">Open</span>
          </button>
        ))}
      </div>
    </section>
  );
}

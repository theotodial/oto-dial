import { useNavigate } from 'react-router-dom';

export const PRODUCT_LOCK_COPY =
  'OTO DIAL and OTO Voice are billed separately. Subscribe or top up to activate this product.';

export default function ProductLockCard({
  product = 'otodial',
  title,
  ctaLabel,
  ctaTo,
}) {
  const navigate = useNavigate();
  const isVoice = product === 'otovoice';
  const heading = title || (isVoice ? 'OTO Voice (AI Receptionist)' : 'OTO DIAL (Team Phone System)');
  const href = ctaTo || (isVoice ? '/otovoice/billing' : '/billing');
  const label = ctaLabel || (isVoice ? 'Open OTO Voice billing' : 'Open OTO DIAL billing');

  return (
    <div className="rounded-2xl border border-amber-200 bg-amber-50 p-5 shadow-sm dark:border-amber-800 dark:bg-amber-950/40">
      <p className="text-xs font-semibold uppercase tracking-wider text-amber-700 dark:text-amber-300">
        {heading}
      </p>
      <h2 className="mt-2 text-lg font-semibold text-gray-900 dark:text-white">This product is locked</h2>
      <p className="mt-2 text-sm text-gray-700 dark:text-gray-300">{PRODUCT_LOCK_COPY}</p>
      <button
        type="button"
        onClick={() => navigate(href)}
        className="mt-4 rounded-xl bg-amber-600 px-4 py-2 text-sm font-medium text-white hover:bg-amber-700"
      >
        {label}
      </button>
    </div>
  );
}

export function ProductBadges({ dialerActive, voiceActive }) {
  return (
    <div className="flex flex-wrap gap-2">
      <span className={`rounded-full px-3 py-1 text-xs font-semibold ${dialerActive ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-900/40 dark:text-emerald-200' : 'bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-gray-300'}`}>
        OTO DIAL · Team Phone System {dialerActive ? '· Active' : '· Locked'}
      </span>
      <span className={`rounded-full px-3 py-1 text-xs font-semibold ${voiceActive ? 'bg-sky-100 text-sky-800 dark:bg-sky-900/40 dark:text-sky-200' : 'bg-gray-100 text-gray-600 dark:bg-slate-800 dark:text-gray-300'}`}>
        OTO Voice · AI Receptionist {voiceActive ? '· Active' : '· Locked'}
      </span>
    </div>
  );
}

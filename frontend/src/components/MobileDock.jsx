import { memo } from 'react';

/**
 * Mobile bottom navigation — a flat bar docked edge-to-edge (Google Voice style), matching the
 * Android v3 bottom bar. No floating pill and no raised/popping-out dialer button: every tab is an
 * equal-width item with an icon, a label and a thin top indicator for the active tab.
 *
 * Tabs (same order and names as Android): Activity · People · Dialer · Inbox · Me
 */

const ICONS = {
  activity: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M12 6v6l4 2m6-2a10 10 0 11-20 0 10 10 0 0120 0z" />
  ),
  people: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M17 20h5v-2a3 3 0 00-5.36-1.86M17 20H7m10 0v-2c0-.66-.13-1.28-.36-1.86M7 20H2v-2a3 3 0 015.36-1.86M7 20v-2c0-.66.13-1.28.36-1.86m0 0a5 5 0 019.28 0M15 7a3 3 0 11-6 0 3 3 0 016 0zm6 3a2 2 0 11-4 0 2 2 0 014 0zM7 10a2 2 0 11-4 0 2 2 0 014 0z" />
  ),
  dialer: (
    <>
      {[5, 12, 19].flatMap((cy) => [5, 12, 19].map((cx) => (
        <circle key={`${cx}-${cy}`} cx={cx} cy={cy} r="1.6" fill="currentColor" stroke="none" />
      )))}
    </>
  ),
  inbox: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M8 10h8M8 14h5m-9 6l2.6-3H18a2 2 0 002-2V6a2 2 0 00-2-2H6a2 2 0 00-2 2v14z" />
  ),
  me: (
    <path strokeLinecap="round" strokeLinejoin="round" d="M15.75 7.5a3.75 3.75 0 11-7.5 0 3.75 3.75 0 017.5 0zM4.5 20.25a7.5 7.5 0 0115 0" />
  ),
};

export const DOCK_TABS = [
  { id: 'activity', label: 'Activity' },
  { id: 'people', label: 'People' },
  { id: 'dialer', label: 'Dialer' },
  { id: 'inbox', label: 'Inbox' },
  { id: 'me', label: 'Me' },
];

function MobileDock({ active, onSelect, badges = {}, className = '' }) {
  return (
    <nav
      aria-label="Primary"
      className={`lg:hidden shrink-0 z-40 w-full border-t border-oto-stroke dark:border-oto-night-stroke bg-white dark:bg-oto-night-card pb-[env(safe-area-inset-bottom)] ${className}`}
    >
      <ul className="grid grid-cols-5 h-14">
        {DOCK_TABS.map((t) => {
          const isActive = active === t.id;
          const badge = Number(badges[t.id] || 0);
          return (
            <li key={t.id} className="min-w-0">
              <button
                type="button"
                onClick={() => onSelect(t.id)}
                aria-current={isActive ? 'page' : undefined}
                data-dock-tab={t.id}
                className={`relative w-full h-full flex flex-col items-center justify-center gap-0.5 transition-colors
                  focus:outline-none focus-visible:bg-oto-brand-soft dark:focus-visible:bg-oto-night-brand-soft
                  ${isActive ? 'text-oto-brand dark:text-oto-night-brand' : 'text-oto-muted dark:text-oto-night-muted active:bg-oto-card-alt dark:active:bg-oto-night-card-alt'}`}
              >
                {isActive && <span className="absolute top-0 h-0.5 w-8 rounded-b-full bg-oto-brand dark:bg-oto-night-brand" />}
                <span className="relative">
                  <svg className="w-6 h-6" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={isActive ? 2.1 : 1.8} aria-hidden="true">
                    {ICONS[t.id]}
                  </svg>
                  {badge > 0 && (
                    <span className="absolute -top-1 -right-2 min-w-[16px] h-4 px-1 rounded-full bg-red-500 text-white text-[10px] font-semibold leading-4 text-center">
                      {badge > 99 ? '99+' : badge}
                    </span>
                  )}
                </span>
                <span className={`text-[11px] leading-none ${isActive ? 'font-semibold' : 'font-medium'}`}>{t.label}</span>
              </button>
            </li>
          );
        })}
      </ul>
    </nav>
  );
}

export default memo(MobileDock);

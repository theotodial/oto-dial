import { useState, useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import ActiveCallChrome from './ActiveCallChrome';

/**
 * Full-viewport call UI on routes other than /recents (lg+ / 1024px).
 * On /recents at that width, the dialer column mounts ActiveCallChrome instead so the call UI stays in the dialer strip.
 */
export default function GlobalCallOverlay() {
  const location = useLocation();
  const [isDesktop, setIsDesktop] = useState(() =>
    typeof window !== 'undefined' && window.matchMedia('(min-width: 1024px)').matches
  );

  useEffect(() => {
    const mq = window.matchMedia('(min-width: 1024px)');
    setIsDesktop(mq.matches);
    const fn = () => setIsDesktop(mq.matches);
    mq.addEventListener('change', fn);
    return () => mq.removeEventListener('change', fn);
  }, []);

  // /recents and /voice both render the Voice page, which docks the call UI in its dialer column.
  if ((location.pathname === '/recents' || location.pathname === '/voice') && isDesktop) {
    return null;
  }

  return <ActiveCallChrome isDesktop={isDesktop} dockMode={false} />;
}

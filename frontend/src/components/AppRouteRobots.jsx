import { useEffect } from 'react';
import { useLocation } from 'react-router-dom';

/**
 * Logged-in and app-only routes should not appear in Google results or sitelinks.
 * They get <meta name="robots" content="noindex,follow">. Public marketing pages, /login and /signup stay indexable.
 * Only the robots meta is touched; routing and page behaviour are unchanged.
 */
const APP_PREFIXES = [
  '/recents', '/voice', '/campaign', '/dashboard', '/analytics', '/chat', '/contacts', '/leads', '/billing', '/pricing',
  '/team', '/buy-number', '/subscription-details', '/select-subscription', '/sms-campaign', '/sms', '/profile',
  '/identity-verification', '/support', '/recordings', '/transcripts', '/otovoice', '/adminbobby',
  '/forgot-password', '/reset-password', '/oauth', '/oauth-success',
  '/affiliate/dashboard', '/affiliate/login', '/affiliate/signup', '/affiliate/oauth-success',
];

export function isAppOnlyPath(pathname) {
  const p = (String(pathname || '/').replace(/\/+$/, '') || '/').toLowerCase();
  return APP_PREFIXES.some((prefix) => p === prefix || p.startsWith(prefix + '/'));
}

function apply(pathname) {
  if (typeof document === 'undefined') return;
  const tags = Array.from(document.head.querySelectorAll('meta[name="robots"]'));
  if (isAppOnlyPath(pathname)) {
    if (!tags.length) {
      const m = document.createElement('meta');
      m.setAttribute('name', 'robots');
      document.head.appendChild(m);
      tags.push(m);
    }
    tags.forEach((m) => {
      if (m.getAttribute('content') !== 'noindex,follow') m.setAttribute('content', 'noindex,follow');
    });
  } else {
    tags.forEach((m) => {
      if (m.getAttribute('content') === 'noindex,follow' && m.dataset.otoAppNoindex === '1') m.setAttribute('content', 'index, follow');
    });
  }
  tags.forEach((m) => {
    if (isAppOnlyPath(pathname)) m.dataset.otoAppNoindex = '1';
    else delete m.dataset.otoAppNoindex;
  });
}

export default function AppRouteRobots() {
  const { pathname } = useLocation();
  useEffect(() => {
    apply(pathname);
    // Helmet or CMS SEO may rewrite the robots tag after navigation; keep app routes noindex.
    const observer = new MutationObserver(() => {
      if (!isAppOnlyPath(window.location.pathname)) return;
      document.head.querySelectorAll('meta[name="robots"]').forEach((m) => {
        if (m.getAttribute('content') !== 'noindex,follow') m.setAttribute('content', 'noindex,follow');
      });
    });
    observer.observe(document.head, { childList: true, subtree: true, attributes: true, attributeFilter: ['content'] });
    return () => observer.disconnect();
  }, [pathname]);
  return null;
}

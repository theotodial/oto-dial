/**
 * Picks the dialer engine per user: "freeswitch" (FsCallProvider, JsSIP -> Otodial FreeSWITCH)
 * or "telnyx" (legacy CallProvider, @telnyx/webrtc). The server decides (GET /api/webrtc/engine);
 * the last answer is cached so the right engine mounts immediately on the next page load.
 */
import { useEffect, useState } from 'react';
import API from '../api';
import { CallProvider } from './CallContext';
import { FsCallProvider } from './FsCallContext';

const KEY = 'otodial.telephonyEngine';

function cachedEngine() {
  try {
    const v = localStorage.getItem(KEY);
    return v === 'freeswitch' ? 'freeswitch' : 'telnyx';
  } catch {
    return 'telnyx';
  }
}

export const TelephonyProvider = ({ children }) => {
  const [engine, setEngine] = useState(cachedEngine);

  useEffect(() => {
    let cancelled = false;
    let retry = null;
    const check = async () => {
      if (!localStorage.getItem('token')) {
        // Not logged in yet: look again shortly (login happens in this tab without a storage event).
        if (!retry) retry = setTimeout(() => { retry = null; check(); }, 5000);
        return;
      }
      try {
        const res = await API.get('/api/webrtc/engine', { timeout: 15000 });
        const next = res?.data?.engine === 'freeswitch' ? 'freeswitch' : 'telnyx';
        if (cancelled) return;
        try {
          localStorage.setItem(KEY, next);
        } catch {}
        if (typeof window !== 'undefined' && window.__otodialCallActive) {
          // Engine changed while a call is live: switch only once the call has ended.
          if (!retry) retry = setTimeout(() => { retry = null; check(); }, 15000);
          return;
        }
        setEngine(next);
      } catch {
        /* keep the cached engine on network/auth errors */
      }
    };
    check();
    const onAuth = () => check();
    window.addEventListener('storage', onAuth);
    window.addEventListener('focus', onAuth);
    window.addEventListener('otodial:auth-changed', onAuth);
    const t = setInterval(check, 10 * 60 * 1000);
    return () => {
      cancelled = true;
      clearInterval(t);
      if (retry) clearTimeout(retry);
      window.removeEventListener('storage', onAuth);
      window.removeEventListener('focus', onAuth);
      window.removeEventListener('otodial:auth-changed', onAuth);
    };
  }, []);

  if (engine === 'freeswitch') return <FsCallProvider key="fs">{children}</FsCallProvider>;
  return <CallProvider key="telnyx">{children}</CallProvider>;
};

export default TelephonyProvider;

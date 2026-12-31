import { useRef, useEffect } from 'react';
import { BrowserRouter } from 'react-router-dom';
import { HelmetProvider } from 'react-helmet-async';
import { ThemeProvider } from './context/ThemeContext';
import { AppStateProvider } from './context/AppStateContext';
import { AuthProvider } from './context/AuthContext';
import { SubscriptionProvider } from './context/SubscriptionContext';
import { TelephonyProvider } from './context/TelephonyProvider';
import ErrorBoundary from './components/ErrorBoundary';
import AppShell from './components/AppShell';
import AppRouteRobots from './components/AppRouteRobots';
import { ensureOtodialDebug } from './utils/otodialDebug';
import { runtimeMarkRenderCommitted, runtimeStage } from './utils/otodialRuntime';

function App() {
  const devRenderCountRef = useRef(0);
  if (import.meta.env.DEV) {
    devRenderCountRef.current += 1;
    if (devRenderCountRef.current > 60) {
      console.error(
        '[otodial] App re-render count is very high — possible state loop:',
        devRenderCountRef.current
      );
    }
  }

  useEffect(() => {
    try {
      sessionStorage.removeItem('otodial_chunk_reload_once');
    } catch (_) {
      /* ignore */
    }
    const d = ensureOtodialDebug();
    if (d) {
      d.bootState = 'react_mount';
      d.routerReady = true;
      try {
        d.entryAssetUrls = Array.from(document.querySelectorAll('script[src*="/assets/"],link[href*="/assets/"]'))
          .map((el) => el.src || el.href)
          .filter(Boolean);
      } catch (_) {
        d.entryAssetUrls = [];
      }
    }
    console.log('[REACT MOUNT]');
    console.log('[ROUTER READY]');
    runtimeStage('router_ready');

    let innerRaf = 0;
    const outerRaf = requestAnimationFrame(() => {
      innerRaf = requestAnimationFrame(() => {
        runtimeMarkRenderCommitted();
      });
    });
    return () => {
      cancelAnimationFrame(outerRaf);
      if (innerRaf) cancelAnimationFrame(innerRaf);
    };
  }, []);

  return (
    <ErrorBoundary>
      <HelmetProvider>
      <ThemeProvider>
        <BrowserRouter>
          <AppRouteRobots />
          <AppStateProvider>
            <AuthProvider>
              <SubscriptionProvider>
                <TelephonyProvider>
                  <AppShell />
                </TelephonyProvider>
              </SubscriptionProvider>
            </AuthProvider>
          </AppStateProvider>
        </BrowserRouter>
      </ThemeProvider>
      </HelmetProvider>
    </ErrorBoundary>
  );
}

export default App;

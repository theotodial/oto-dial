// Minimal provider-less toast used by the Recordings feature.
import { useCallback } from 'react';

function showToast(message, type = 'info') {
  if (typeof document === 'undefined' || !message) return;
  let host = document.getElementById('oto-toast-host');
  if (!host) {
    host = document.createElement('div');
    host.id = 'oto-toast-host';
    host.setAttribute('aria-live', 'polite');
    host.style.cssText = 'position:fixed;z-index:9999;left:50%;bottom:24px;transform:translateX(-50%);display:flex;flex-direction:column;gap:8px;align-items:center;pointer-events:none';
    document.body.appendChild(host);
  }
  const el = document.createElement('div');
  el.textContent = String(message);
  el.style.cssText = 'pointer-events:auto;padding:10px 16px;border-radius:12px;font-size:14px;color:#fff;box-shadow:0 6px 24px rgba(0,0,0,.25);max-width:90vw;transition:opacity .3s;background:' + (type === 'error' ? '#dc2626' : type === 'success' ? '#16a34a' : '#111827');
  host.appendChild(el);
  setTimeout(() => { el.style.opacity = '0'; }, 3200);
  setTimeout(() => { el.remove(); }, 3600);
}

export function useToast() {
  // Accepts toast('text', 'error') and toast({ message, type }) (the object form used to render "[object Object]").
  const toast = useCallback((message, type) => {
    if (message && typeof message === 'object') return showToast(message.message, message.type || type);
    return showToast(message, type);
  }, []);
  return { toast };
}

export default showToast;

/**
 * D56 — Narrow allowlist for blog AdSense HTML snippets.
 * Blocks script/event injection outside Google AdSense hosts.
 */

const ALLOWED_SCRIPT_HOST = 'https://pagead2.googlesyndication.com/';

function isSafeAdSenseScriptSrc(src) {
  const raw = String(src || '').trim().toLowerCase();
  return raw.startsWith(ALLOWED_SCRIPT_HOST);
}

/**
 * @param {string} dirty
 * @returns {string}
 */
export function sanitizeAdSenseHtml(dirty) {
  const input = String(dirty || '');
  if (!input) return '';

  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    // Fail closed outside browser — do not render unsanitized ads HTML on SSR.
    return '';
  }

  try {
    const doc = new DOMParser().parseFromString(
      `<div id="ads-root">${input}</div>`,
      'text/html'
    );
    const root = doc.getElementById('ads-root');
    if (!root) return '';
    const out = document.createElement('div');

    Array.from(root.querySelectorAll('script, ins')).forEach((node) => {
      const tag = node.tagName.toUpperCase();
      if (tag === 'SCRIPT') {
        const src = node.getAttribute('src') || '';
        if (!isSafeAdSenseScriptSrc(src)) return;
        const el = document.createElement('script');
        el.src = src;
        if (node.hasAttribute('async')) el.async = true;
        if (node.hasAttribute('crossorigin')) {
          el.setAttribute('crossorigin', node.getAttribute('crossorigin'));
        }
        out.appendChild(el);
        return;
      }
      if (tag === 'INS') {
        const el = document.createElement('ins');
        Array.from(node.attributes || []).forEach((attr) => {
          const name = attr.name.toLowerCase();
          if (name.startsWith('on')) return;
          if (
            name === 'class' ||
            name === 'style' ||
            name.startsWith('data-ad-') ||
            name === 'data-adclient' ||
            name === 'data-adslot'
          ) {
            el.setAttribute(attr.name, attr.value);
          }
        });
        out.appendChild(el);
      }
    });

    return out.innerHTML;
  } catch {
    return '';
  }
}

export default sanitizeAdSenseHtml;

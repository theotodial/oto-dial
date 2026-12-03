/**
 * D51 — Browser-side CMS/blog HTML sanitizer (allowlist).
 * Does not trust admin-authored HTML; strips scripts/handlers/dangerous URLs.
 */

const ALLOWED_TAGS = new Set([
  'A', 'P', 'BR', 'HR', 'DIV', 'SPAN', 'SECTION',
  'H1', 'H2', 'H3', 'H4', 'H5', 'H6',
  'UL', 'OL', 'LI',
  'STRONG', 'B', 'EM', 'I', 'U', 'S', 'BLOCKQUOTE', 'PRE', 'CODE',
  'IMG', 'FIGURE', 'FIGCAPTION',
  'TABLE', 'THEAD', 'TBODY', 'TR', 'TH', 'TD',
]);

const ALLOWED_ATTRS = new Set([
  'href', 'src', 'alt', 'title', 'class', 'target', 'rel', 'width', 'height',
]);

/** Safe URL allowlist for CMS href/src and site-builder media URLs. */
export function isSafeCmsUrl(value) {
  const raw = String(value || '').trim();
  if (!raw) return false;
  // Reject encoded / nested protocol tricks before allowlisting.
  const lower = raw.toLowerCase().replace(/[\u0000-\u001f\s]+/g, '');
  if (
    lower.startsWith('javascript:') ||
    lower.startsWith('data:') ||
    lower.startsWith('vbscript:') ||
    lower.includes('javascript:')
  ) {
    return false;
  }
  return (
    lower.startsWith('http://') ||
    lower.startsWith('https://') ||
    lower.startsWith('mailto:') ||
    lower.startsWith('/') ||
    lower.startsWith('#')
  );
}

function isSafeUrl(value) {
  return isSafeCmsUrl(value);
}

function sanitizeNode(node) {
  if (node.nodeType === Node.TEXT_NODE) {
    return document.createTextNode(node.textContent || '');
  }
  if (node.nodeType !== Node.ELEMENT_NODE) {
    return null;
  }

  const tag = node.tagName.toUpperCase();
  if (!ALLOWED_TAGS.has(tag)) {
    const frag = document.createDocumentFragment();
    Array.from(node.childNodes).forEach((child) => {
      const clean = sanitizeNode(child);
      if (clean) frag.appendChild(clean);
    });
    return frag;
  }

  const el = document.createElement(tag.toLowerCase());
  Array.from(node.attributes || []).forEach((attr) => {
    const name = attr.name.toLowerCase();
    if (name.startsWith('on')) return;
    if (!ALLOWED_ATTRS.has(name)) return;
    const value = attr.value;
    if ((name === 'href' || name === 'src') && !isSafeUrl(value)) return;
    if (name === 'target' && value !== '_blank') return;
    el.setAttribute(name, value);
  });

  if (tag === 'A') {
    const target = el.getAttribute('target');
    if (target === '_blank') {
      el.setAttribute('rel', 'noopener noreferrer');
    }
  }

  Array.from(node.childNodes).forEach((child) => {
    const clean = sanitizeNode(child);
    if (clean) el.appendChild(clean);
  });
  return el;
}

/**
 * @param {string} dirty
 * @returns {string}
 */
export function sanitizeCmsHtml(dirty) {
  const input = String(dirty || '');
  if (!input) return '';

  if (typeof window === 'undefined' || typeof DOMParser === 'undefined') {
    return input
      .replace(/<script[\s\S]*?>[\s\S]*?<\/script>/gi, '')
      .replace(/<style[\s\S]*?>[\s\S]*?<\/style>/gi, '')
      .replace(/\son\w+\s*=\s*(['"]).*?\1/gi, '')
      .replace(/\son\w+\s*=\s*[^\s>]+/gi, '')
      .replace(/javascript:/gi, '');
  }

  try {
    const doc = new DOMParser().parseFromString(`<div id="cms-root">${input}</div>`, 'text/html');
    const root = doc.getElementById('cms-root');
    if (!root) return '';
    const out = document.createElement('div');
    Array.from(root.childNodes).forEach((child) => {
      const clean = sanitizeNode(child);
      if (clean) out.appendChild(clean);
    });
    return out.innerHTML;
  } catch {
    return '';
  }
}

export default sanitizeCmsHtml;

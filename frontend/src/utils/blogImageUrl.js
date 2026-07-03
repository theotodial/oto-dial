import { viteApiOriginForSockets } from './viteApiBase';

function apiOrigin() {
  return viteApiOriginForSockets(import.meta.env.VITE_API_URL || '');
}

function toUploadPath(pathname = '') {
  if (pathname.startsWith('/api/uploads/')) return pathname;
  if (pathname.startsWith('/uploads/')) return `/api${pathname}`;
  return pathname;
}

function isUploadPath(pathname = '') {
  return pathname.startsWith('/uploads/') || pathname.startsWith('/api/uploads/');
}

/**
 * Resolve blog cover / inline image URLs for the browser.
 * Relative /api/uploads paths are prefixed with the API origin when needed.
 */
export function resolveBlogImageUrl(rawUrl) {
  if (!rawUrl || typeof rawUrl !== 'string') return '';
  const value = rawUrl.trim();
  if (!value) return '';

  if (value.startsWith('data:')) return value;

  const origin = apiOrigin();

  if (value.startsWith('/')) {
    const path = toUploadPath(value);
    if (isUploadPath(path) && origin) {
      return `${origin.replace(/\/$/, '')}${path}`;
    }
    return path;
  }

  try {
    const parsed = new URL(value);
    if (!isUploadPath(parsed.pathname)) {
      return value;
    }

    const path = toUploadPath(parsed.pathname);
    const search = parsed.search || '';

    if (origin) {
      const originHost = new URL(origin).hostname.toLowerCase();
      const host = parsed.hostname.toLowerCase();
      const pageHost = typeof window !== 'undefined' ? window.location.hostname.toLowerCase() : '';
      if (
        host === originHost ||
        host === pageHost ||
        host === 'localhost' ||
        host === '127.0.0.1'
      ) {
        return `${origin.replace(/\/$/, '')}${path}${search}`;
      }
    }

    return value;
  } catch {
    return value;
  }
}

export function extractFirstImageFromHtml(html) {
  if (!html || typeof html !== 'string') return '';
  const match = html.match(/<img[^>]+src=["']([^"']+)["']/i);
  return match?.[1] || '';
}

export function resolveBlogFeaturedImage(blog = {}) {
  const direct = resolveBlogImageUrl(blog.featuredImage);
  if (direct) return direct;
  const og = resolveBlogImageUrl(blog.ogImage);
  if (og) return og;
  return resolveBlogImageUrl(extractFirstImageFromHtml(blog.content));
}

export function buildBlogImageFallbacks(url = '') {
  const value = String(url || '').trim();
  if (!value) return [];

  const fixLegacyName = (input) =>
    String(input || '')
      .replace(/\.{2,}/g, '.')
      .replace(/\.pn(\.[a-z0-9]+)(?=[?#]|$)/i, '$1');

  const candidates = new Set();
  const push = (candidate) => {
    const normalized = String(candidate || '').trim();
    if (normalized) candidates.add(normalized);
  };

  const origin = apiOrigin();

  const addVariants = (input) => {
    push(input);
    if (input.startsWith('/')) {
      push(input.replace('/api/uploads/', '/uploads/'));
      push(input.replace('/uploads/', '/api/uploads/'));
      if (origin) {
        push(`${origin.replace(/\/$/, '')}${input}`);
        push(`${origin.replace(/\/$/, '')}${input.replace('/api/uploads/', '/uploads/')}`);
        push(`${origin.replace(/\/$/, '')}${input.replace('/uploads/', '/api/uploads/')}`);
      }
    } else {
      push(input.replace('/api/uploads/', '/uploads/'));
      push(input.replace('/uploads/', '/api/uploads/'));
    }
  };

  addVariants(value);
  addVariants(fixLegacyName(value));

  try {
    const parsed = new URL(value);
    if (isUploadPath(parsed.pathname)) {
      const relative = toUploadPath(parsed.pathname);
      addVariants(relative);
      addVariants(fixLegacyName(relative));
    }
  } catch {
    /* ignore */
  }

  return Array.from(candidates);
}

export function handleBlogImageError(event) {
  const img = event?.currentTarget;
  if (!img) return;

  let fallbackList = [];
  try {
    fallbackList = JSON.parse(img.dataset.fallbackList || '[]');
  } catch {
    fallbackList = [];
  }

  if (!Array.isArray(fallbackList) || fallbackList.length === 0) {
    fallbackList = buildBlogImageFallbacks(img.dataset.originalSrc || img.currentSrc || img.src);
  }

  let nextIndex = Number(img.dataset.fallbackIndex || 0);
  while (nextIndex < fallbackList.length) {
    const nextCandidate = fallbackList[nextIndex];
    nextIndex += 1;
    if (nextCandidate && nextCandidate !== img.currentSrc && nextCandidate !== img.src) {
      img.dataset.fallbackList = JSON.stringify(fallbackList);
      img.dataset.fallbackIndex = String(nextIndex);
      img.src = nextCandidate;
      return;
    }
  }

  img.style.display = 'none';
}

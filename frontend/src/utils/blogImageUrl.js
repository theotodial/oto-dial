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

/** Repair legacy blog upload filenames (e.g. ".pn.png", "wm..png"). */
export function repairUploadFilename(filename = '') {
  let name = String(filename || '').trim();
  if (!name) return name;

  name = name.replace(/\.{2,}/g, '.');
  name = name.replace(/\.pn\.(png|jpe?g|webp|gif)$/i, '.$1');
  name = name.replace(/\.(png|jpe?g|webp|gif)\.\1$/i, '.$1');
  name = name.replace(/\.p\.(png|jpe?g|webp|gif)$/i, '.$1');

  return name;
}

export function repairBlogMediaUrl(url) {
  if (!url || typeof url !== 'string') return '';
  const value = url.trim();
  if (!value || value.startsWith('data:')) return value;

  if (value.startsWith('/')) {
    const parts = value.split('/');
    const base = parts.pop() || '';
    const fixed = repairUploadFilename(base);
    if (fixed !== base) {
      parts.push(fixed);
      return parts.join('/');
    }
    return value;
  }

  try {
    const parsed = new URL(value);
    const parts = parsed.pathname.split('/');
    const base = parts.pop() || '';
    const fixed = repairUploadFilename(base);
    if (fixed !== base) {
      parts.push(fixed);
      parsed.pathname = parts.join('/');
      return parsed.toString();
    }
    return value;
  } catch {
    const slash = value.lastIndexOf('/');
    if (slash === -1) return repairUploadFilename(value);
    const base = value.slice(slash + 1);
    const fixed = repairUploadFilename(base);
    return fixed !== base ? `${value.slice(0, slash + 1)}${fixed}` : value;
  }
}

/**
 * Resolve blog cover / inline image URLs for the browser.
 */
export function resolveBlogImageUrl(rawUrl) {
  const value = repairBlogMediaUrl(rawUrl);
  if (!value) return '';

  if (value.startsWith('data:')) return value;

  const origin = apiOrigin();
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  if (value.startsWith('/')) {
    const path = toUploadPath(value);
    if (isUploadPath(path)) {
      return `${(origin || pageOrigin).replace(/\/$/, '')}${path}`;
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

    // In dev, always load uploads through the Vite proxy on the page origin.
    if (import.meta.env.DEV && pageOrigin) {
      return `${pageOrigin.replace(/\/$/, '')}${path}${search}`;
    }

    const host = parsed.hostname.toLowerCase();
    const originHost = origin ? new URL(origin).hostname.toLowerCase() : '';
    const pageHost = pageOrigin ? new URL(pageOrigin).hostname.toLowerCase() : '';

    if (
      origin &&
      (host === originHost || host === pageHost || host === 'localhost' || host === '127.0.0.1')
    ) {
      return `${origin.replace(/\/$/, '')}${path}${search}`;
    }

    // Production: same-site proxy when API is served under the page host.
    if (pageOrigin && host === pageHost) {
      return `${pageOrigin.replace(/\/$/, '')}${path}${search}`;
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
  const value = repairBlogMediaUrl(String(url || '').trim());
  if (!value) return [];

  const candidates = new Set();
  const push = (candidate) => {
    const normalized = String(candidate || '').trim();
    if (normalized) candidates.add(normalized);
  };

  const origin = apiOrigin();
  const pageOrigin = typeof window !== 'undefined' ? window.location.origin : '';

  const addVariants = (input) => {
    push(input);
    push(repairBlogMediaUrl(input));

    try {
      const parsed = new URL(input, pageOrigin || 'http://localhost');
      if (isUploadPath(parsed.pathname)) {
        const path = toUploadPath(parsed.pathname);
        push(path);
        push(`${pageOrigin}${path}`);
        if (origin) push(`${origin.replace(/\/$/, '')}${path}`);
        push(parsed.toString());
      }
    } catch {
      if (input.startsWith('/')) {
        const path = toUploadPath(input);
        push(path);
        push(`${pageOrigin}${path}`);
        if (origin) push(`${origin.replace(/\/$/, '')}${path}`);
        push(input.replace('/api/uploads/', '/uploads/'));
        push(input.replace('/uploads/', '/api/uploads/'));
      }
    }

    push(input.replace('/api/uploads/', '/uploads/'));
    push(input.replace('/uploads/', '/api/uploads/'));
  };

  addVariants(value);

  return Array.from(candidates);
}

export function handleBlogImageError(event) {
  const img = event?.currentTarget;
  if (!img) return;

  const fallbacks = buildBlogImageFallbacks(img.dataset.originalSrc || img.src);
  const nextIndex = Number(img.dataset.fallbackIndex || 0);

  if (nextIndex < fallbacks.length) {
    const next = fallbacks[nextIndex];
    img.dataset.fallbackIndex = String(nextIndex + 1);
    if (next && next !== img.src) {
      img.src = next;
      return;
    }
  }

  img.style.display = 'none';
}

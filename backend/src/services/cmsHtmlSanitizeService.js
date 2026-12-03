/**
 * D58 — Server-side CMS HTML sanitization (trust boundary before persistence).
 * Uses sanitize-html (maintained). Client sanitizers remain defense-in-depth only.
 */

import sanitizeHtml from "sanitize-html";

/** Align with frontend sanitizeCmsHtml allowlist (D51/D56). */
export const CMS_ALLOWED_TAGS = [
  "a",
  "p",
  "br",
  "hr",
  "div",
  "span",
  "section",
  "h1",
  "h2",
  "h3",
  "h4",
  "h5",
  "h6",
  "ul",
  "ol",
  "li",
  "strong",
  "b",
  "em",
  "i",
  "u",
  "s",
  "blockquote",
  "pre",
  "code",
  "img",
  "figure",
  "figcaption",
  "table",
  "thead",
  "tbody",
  "tr",
  "th",
  "td",
];

export const CMS_ALLOWED_ATTRIBUTES = {
  a: ["href", "name", "target", "rel", "title", "class"],
  img: ["src", "alt", "title", "width", "height", "class"],
  "*": ["class", "title"],
};

const SAFE_URL_SCHEMES = /^(?:https?|mailto)$/i;

function transformHref(tagName, attribs) {
  const out = { ...attribs };
  if (out.target === "_blank") {
    out.rel = "noopener noreferrer";
  } else if (out.target && out.target !== "_blank") {
    delete out.target;
  }
  return { tagName, attribs: out };
}

/**
 * Sanitize rich CMS / blog HTML for persistence.
 * @param {unknown} dirty
 * @returns {string}
 */
export function sanitizeCmsHtmlServer(dirty) {
  if (dirty == null) return "";
  const input = String(dirty);
  if (!input) return "";

  return sanitizeHtml(input, {
    allowedTags: CMS_ALLOWED_TAGS,
    allowedAttributes: CMS_ALLOWED_ATTRIBUTES,
    allowedSchemes: ["http", "https", "mailto"],
    allowedSchemesByTag: {
      img: ["http", "https"],
      a: ["http", "https", "mailto"],
    },
    allowProtocolRelative: false,
    enforceHtmlBoundary: true,
    disallowedTagsMode: "discard",
    // No inline styles — CSS injection surface.
    allowedStyles: {},
    transformTags: {
      a: transformHref,
    },
    exclusiveFilter(frame) {
      // Drop empty script leftovers / comments already handled by library.
      if (frame.tag === "script" || frame.tag === "style" || frame.tag === "iframe") {
        return true;
      }
      return false;
    },
  });
}

/**
 * Narrow AdSense snippet allowlist (script src googlesyndication + ins).
 * @param {unknown} dirty
 * @returns {string}
 */
export function sanitizeAdSenseHtmlServer(dirty) {
  if (dirty == null) return "";
  const input = String(dirty);
  if (!input) return "";

  return sanitizeHtml(input, {
    // Intentional: AdSense requires a googlesyndication <script src=...>.
    // exclusiveFilter rejects any non-allowlisted script host.
    allowVulnerableTags: true,
    allowedTags: ["script", "ins"],
    allowedAttributes: {
      script: ["src", "async", "crossorigin"],
      ins: [
        "class",
        "style",
        "data-ad-client",
        "data-ad-slot",
        "data-ad-format",
        "data-full-width-responsive",
        "data-adclient",
        "data-adslot",
      ],
    },
    allowedSchemes: ["https"],
    allowProtocolRelative: false,
    allowedStyles: {
      ins: {
        display: [/^block$/i],
        "text-align": [/^center$/i],
        width: [/^\d+(?:px|%)?$/i],
        height: [/^\d+(?:px|%)?$/i],
      },
    },
    exclusiveFilter(frame) {
      if (frame.tag === "script") {
        const src = String(frame.attribs?.src || "").toLowerCase();
        if (!src.startsWith("https://pagead2.googlesyndication.com/")) {
          return true;
        }
      }
      return false;
    },
  });
}

/**
 * Strip all HTML from plain-text CMS fields (titles, meta, excerpts).
 * @param {unknown} dirty
 * @returns {string}
 */
export function sanitizeCmsPlainText(dirty) {
  if (dirty == null) return "";
  return sanitizeHtml(String(dirty), {
    allowedTags: [],
    allowedAttributes: {},
  }).trim();
}

/**
 * Escape `<` in JSON-LD payloads to prevent `</script>` breakout.
 * @param {unknown} value
 * @returns {string}
 */
export function safeJsonLdString(value) {
  return JSON.stringify(value ?? null).replace(/</g, "\\u003c");
}

/**
 * Recursively sanitize SiteBuilder section HTML blobs.
 * Looks for string fields named html / content and settings.html.
 * @param {unknown} sections
 * @returns {unknown[]}
 */
export function sanitizeSiteBuilderSections(sections) {
  if (!Array.isArray(sections)) return [];

  const walk = (node) => {
    if (Array.isArray(node)) return node.map(walk);
    if (!node || typeof node !== "object") return node;
    const out = { ...node };
    if (typeof out.html === "string") {
      out.html = sanitizeCmsHtmlServer(out.html);
    }
    if (typeof out.content === "string" && looksLikeHtml(out.content)) {
      out.content = sanitizeCmsHtmlServer(out.content);
    }
    if (out.settings && typeof out.settings === "object") {
      out.settings = { ...out.settings };
      if (typeof out.settings.html === "string") {
        out.settings.html = sanitizeCmsHtmlServer(out.settings.html);
      }
    }
    if (Array.isArray(out.children)) {
      out.children = out.children.map(walk);
    }
    if (Array.isArray(out.blocks)) {
      out.blocks = out.blocks.map(walk);
    }
    return out;
  };

  return sections.map(walk);
}

function looksLikeHtml(value) {
  return /<\/?[a-z][\s\S]*>/i.test(String(value || ""));
}

export function isSafeCmsUrl(value) {
  const raw = String(value || "").trim();
  if (!raw) return false;
  try {
    if (raw.startsWith("/") || raw.startsWith("#")) return true;
    const u = new URL(raw);
    return SAFE_URL_SCHEMES.test(u.protocol.replace(":", ""));
  } catch {
    return false;
  }
}

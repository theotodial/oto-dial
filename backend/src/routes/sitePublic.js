import express from "express";
import { readFileSync, existsSync } from "fs";
import { join, dirname } from "path";
import { fileURLToPath } from "url";
import crypto from "crypto";

import SiteBuilder from "../models/SiteBuilder.js";
import SeoSettings from "../models/SeoSettings.js";
import Blog from "../models/Blog.js";

const router = express.Router();

const SITE_KEY = "default";

/** URLs prerendered by frontend/scripts/prerender-public.mjs (dist/sitemap-dialer.xml), so new pages are listed automatically. */
function prerenderedSitemapUrls() {
  try {
    const here = dirname(fileURLToPath(import.meta.url));
    const file = join(here, "..", "..", "..", "frontend", "dist", "sitemap-dialer.xml");
    if (!existsSync(file)) return [];
    const xml = readFileSync(file, "utf8");
    return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1].trim()).filter(Boolean);
  } catch {
    return [];
  }
}



function resolveFrontendBaseUrl() {
  const configured = String(process.env.FRONTEND_URL || process.env.APP_URL || "").trim();
  if (!configured) return "";
  return configured.replace(/\/+$/, "");
}

function buildEtag(payload) {
  const json = JSON.stringify(payload || {});
  return crypto.createHash("sha1").update(json).digest("hex");
}

function sendCachedJson(req, res, payload, { cacheSeconds = 60 } = {}) {
  const etag = buildEtag(payload);
  res.setHeader("ETag", etag);
  res.setHeader("Cache-Control", `public, max-age=${cacheSeconds}, stale-while-revalidate=300`);
  if (req.headers["if-none-match"] === etag) {
    return res.status(304).end();
  }
  return res.json(payload);
}

/**
 * GET /api/site/homepage
 * Public homepage structure JSON (rendered client-side by frontend).
 */
router.get("/homepage", async (req, res) => {
  try {
    const builder = await SiteBuilder.findOne({ siteKey: SITE_KEY })
      .select("published sections themeSettings headerConfig updatedAt")
      .lean();

    const payload = {
      success: true,
      homepage: builder
        ? {
            published: builder.published === true,
            sections: Array.isArray(builder.sections) ? builder.sections : [],
            themeSettings: builder.themeSettings || {},
            headerConfig: builder.headerConfig || {},
            updatedAt: builder.updatedAt || null
          }
        : {
            published: false,
            sections: [],
            themeSettings: {},
            headerConfig: {},
            updatedAt: null
          }
    };

    return sendCachedJson(req, res, payload, { cacheSeconds: 30 });
  } catch (err) {
    console.error("Public homepage load error:", err);
    return res.status(500).json({ success: false, error: "Failed to load homepage" });
  }
});

/**
 * GET /api/site/seo
 * Public SEO settings for client-side head injection.
 */
router.get("/seo", async (req, res) => {
  try {
    const seo = await SeoSettings.findOne({ siteKey: SITE_KEY })
      .select("meta keywords hiddenKeywords schema updatedAt")
      .lean();

    const payload = {
      success: true,
      seo: seo
        ? {
            meta: seo.meta || {},
            keywords: Array.isArray(seo.keywords) ? seo.keywords : [],
            hiddenKeywords: Array.isArray(seo.hiddenKeywords) ? seo.hiddenKeywords : [],
            schema: seo.schema || {},
            updatedAt: seo.updatedAt || null
          }
        : {
            meta: {},
            keywords: [],
            hiddenKeywords: [],
            schema: {},
            updatedAt: null
          }
    };

    return sendCachedJson(req, res, payload, { cacheSeconds: 60 });
  } catch (err) {
    console.error("Public SEO load error:", err);
    return res.status(500).json({ success: false, error: "Failed to load SEO settings" });
  }
});

/**
 * GET /api/site/robots.txt
 */
router.get("/robots.txt", async (_req, res) => {
  try {
    const seo = await SeoSettings.findOne({ siteKey: SITE_KEY }).select("robotsTxt").lean();
    const frontendBaseUrl = resolveFrontendBaseUrl();
    const sitemapUrl = frontendBaseUrl ? `${frontendBaseUrl}/sitemap.xml` : "";

    const raw = String(seo?.robotsTxt || "").trim();
    const fallback = [
      "User-agent: *",
      "Allow: /",
      sitemapUrl ? `Sitemap: ${sitemapUrl}` : ""
    ]
      .filter(Boolean)
      .join("\n");

    let body = raw || fallback;
    const dialerSitemap = frontendBaseUrl ? `${frontendBaseUrl}/sitemap-dialer.xml` : "";
    if (dialerSitemap && !body.includes(dialerSitemap)) body = `${body}\nSitemap: ${dialerSitemap}`;
    res.setHeader("Content-Type", "text/plain; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300");
    return res.status(200).send(body);
  } catch (err) {
    console.error("Robots generation error:", err);
    return res.status(500).send("User-agent: *\nAllow: /\n");
  }
});

/**
 * GET /api/site/sitemap.xml
 * Lightweight sitemap generator (homepage + blog index + published posts).
 */
router.get("/sitemap.xml", async (_req, res) => {
  try {
    const baseUrl = resolveFrontendBaseUrl();
    if (!baseUrl) {
      res.setHeader("Content-Type", "application/xml; charset=utf-8");
      return res.status(200).send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`);
    }

    const posts = await Blog.find({ status: "published" }).select("slug updatedAt publishedAt").lean();
    const urls = [
      { loc: `${baseUrl}/`, changefreq: "daily", priority: "1.0" },
      {
        loc: `${baseUrl}/free-us-virtual-number/`,
        changefreq: "weekly",
        priority: "0.9",
        lastmod: new Date().toISOString()
      },
      { loc: `${baseUrl}/blog/`, changefreq: "daily", priority: "0.8" },
      // OTO DIAL marketing pages (prerendered by frontend/scripts/prerender-public.mjs)
      { loc: `${baseUrl}/dialer/`, changefreq: "weekly", priority: "0.9" },
      { loc: `${baseUrl}/compare/`, changefreq: "monthly", priority: "0.8" },
      { loc: `${baseUrl}/compare/openphone/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/ringcentral/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/google-voice/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/numero/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/dialpad/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/grasshopper/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/nextiva/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/aircall/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/vonage/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/8x8/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/zoom-phone/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/justcall/`, changefreq: "monthly", priority: "0.7" },
      { loc: `${baseUrl}/compare/ooma/`, changefreq: "monthly", priority: "0.7" }
    ];
    const seen = new Set(urls.map((u) => u.loc.replace(/\/+$/, "")));
    for (let loc of prerenderedSitemapUrls()) {
      const key = loc.replace(/\/+$/, "");
      if (seen.has(key)) continue;
      seen.add(key);
      loc = key + "/";
      urls.push({ loc, changefreq: "weekly", priority: "0.7" });
    }
    for (const post of posts || []) {
      if (!post?.slug) continue;
      if (seen.has(`${baseUrl}/blog/${encodeURIComponent(post.slug)}`)) continue;
      urls.push({
        loc: `${baseUrl}/blog/${encodeURIComponent(post.slug)}/`,
        changefreq: "weekly",
        priority: "0.6",
        lastmod: (post.updatedAt || post.publishedAt || null)
          ? new Date(post.updatedAt || post.publishedAt).toISOString()
          : null
      });
    }

    const urlXml = urls
      .map((u) => {
        const lastmod = u.lastmod ? `<lastmod>${u.lastmod}</lastmod>` : "";
        const changefreq = u.changefreq ? `<changefreq>${u.changefreq}</changefreq>` : "";
        const priority = u.priority ? `<priority>${u.priority}</priority>` : "";
        return `<url><loc>${u.loc}</loc>${lastmod}${changefreq}${priority}</url>`;
      })
      .join("");

    const xml = `<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${urlXml}</urlset>`;
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    res.setHeader("Cache-Control", "public, max-age=300, stale-while-revalidate=3600");
    return res.status(200).send(xml);
  } catch (err) {
    console.error("Sitemap generation error:", err);
    res.setHeader("Content-Type", "application/xml; charset=utf-8");
    return res.status(500).send(`<?xml version="1.0" encoding="UTF-8"?>\n<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"></urlset>`);
  }
});

export default router;


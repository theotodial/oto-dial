import mongoose from "mongoose";
import dotenv from "dotenv";
import Blog from "../src/models/Blog.js";
import { repairBlogMediaUrl } from "../src/utils/blogImageRepair.js";

dotenv.config();

const MONGODB_URI = process.env.MONGODB_URI || "mongodb://127.0.0.1:27017/oto-dial";

/** Canonical featured image paths shipped in backend/uploads/blog/. */
const CANONICAL_FEATURED_IMAGES = {
  "cold-calling-mastery-in-2026-proven-scripts-psychology-tactics-why-smart-callers-use-otodial":
    "/api/uploads/blog/1771217286567-fbd034135060-chatgpt-image-feb-15-2026-07_59_41-pm.png",
  "best-dialer-for-call-centers-remote-workers":
    "/api/uploads/blog/1771743072180-1bccef108c85-8ce9ab27-2e3e-4ee4-a982-63822f1083c6-wm.png",
  "best-cloud-dialer-for-call-centers-remote-workers":
    "/api/uploads/blog/1771743072180-1bccef108c85-8ce9ab27-2e3e-4ee4-a982-63822f1083c6-wm.png",
  "truck-dispatching-in-2026-complete-guide-to-finding-owner-operators-booking-2-loads-daily-maximizing-rate-per-mile":
    "/api/uploads/blog/1771219578492-deb9703936d9-chatgpt-image-feb-15-2026-09_25_52-pm.png",
  "medical-billing-in-2026-complete-guide-to-insurance-claims-finding-doctors-building-a-profitable-billing-business":
    "/api/uploads/blog/1771220267981-1888a0ab9306-chatgpt-image-feb-15-2026-09_37_03-pm.png",
  "wholesale-real-estate-in-the-usa-the-complete-2026-guide-proven-scripts-lead-generation-tactics-cold-calling-system":
    "/api/uploads/blog/1771218714636-32023b3a7f9f-chatgpt-image-feb-15-2026-09_09_23-pm.png"
};

function repairContentImageUrls(html = "") {
  if (!html || typeof html !== "string") return { next: html, changed: false };

  let changed = false;
  const next = html.replace(/(src|href)=(["'])([^"']+)\2/gi, (full, attr, quote, urlValue) => {
    const repaired = repairBlogMediaUrl(urlValue);
    if (repaired !== urlValue) {
      changed = true;
      return `${attr}=${quote}${repaired}${quote}`;
    }
    return full;
  });

  return { next, changed };
}

async function run() {
  await mongoose.connect(MONGODB_URI);
  console.log("[repairBlogFeaturedImages] connected");

  const blogs = await Blog.find({}).select("_id slug title featuredImage ogImage content");
  let updated = 0;

  for (const blog of blogs) {
    const canonical = CANONICAL_FEATURED_IMAGES[blog.slug];
    const nextFeatured = canonical
      ? canonical
      : blog.featuredImage
        ? repairBlogMediaUrl(blog.featuredImage)
        : blog.featuredImage;
    const nextOg = blog.ogImage ? repairBlogMediaUrl(blog.ogImage) : blog.ogImage;
    const { next: nextContent, changed: contentChanged } = repairContentImageUrls(blog.content);

    const changed =
      (blog.featuredImage && nextFeatured !== blog.featuredImage) ||
      (blog.ogImage && nextOg !== blog.ogImage) ||
      contentChanged;

    if (!changed) continue;

    if (blog.featuredImage && nextFeatured !== blog.featuredImage) {
      blog.featuredImage = nextFeatured;
    }
    if (blog.ogImage && nextOg !== blog.ogImage) {
      blog.ogImage = nextOg;
    }
    if (contentChanged) {
      blog.content = nextContent;
    }

    await blog.save();
    updated += 1;
    console.log("[repairBlogFeaturedImages] repaired", {
      slug: blog.slug,
      featuredImage: blog.featuredImage,
      ogImage: blog.ogImage || null
    });
  }

  console.log("[repairBlogFeaturedImages] done", { scanned: blogs.length, updated });
  await mongoose.disconnect();
}

run().catch(async (err) => {
  console.error("[repairBlogFeaturedImages] failed", err);
  try {
    await mongoose.disconnect();
  } catch {
    // ignore
  }
  process.exit(1);
});

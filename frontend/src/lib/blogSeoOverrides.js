/**
 * SEO overrides for blog posts whose stored title/meta duplicate another post.
 * best-dialer-for-call-centers-remote-workers has the same body, title and meta as
 * best-cloud-dialer-for-call-centers-remote-workers, so it gets its own title/description
 * and points its canonical at the original post so the two do not compete in search.
 */
export const BLOG_SEO_OVERRIDES = {
  'best-dialer-for-call-centers-remote-workers': {
    metaTitle: 'Cloud Dialer for Remote Sales Teams: Virtual Numbers & VoIP Calling',
    metaDescription: 'How a browser-based cloud dialer with dedicated US virtual numbers helps remote sales teams and call centers make outbound calls over VoIP from anywhere.',
    canonicalSlug: 'best-cloud-dialer-for-call-centers-remote-workers',
  },
};

export function applyBlogSeoOverride(blog) {
  if (!blog || !blog.slug) return blog;
  const o = BLOG_SEO_OVERRIDES[blog.slug];
  if (!o) return blog;
  return { ...blog, metaTitle: o.metaTitle || blog.metaTitle, metaDescription: o.metaDescription || blog.metaDescription, seoCanonicalSlug: o.canonicalSlug || blog.slug };
}

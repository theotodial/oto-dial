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
    noindex: true,
    correction: 'This older post is outdated. OTO DIAL currently provides US numbers only, unlimited US/Canada calling on paid plans, and a manual click-and-dial business phone. It does not offer Norway numbers, power dialing or worldwide calling.',
  },
  'best-cloud-dialer-for-call-centers-remote-workers': {
    metaTitle: 'Best Cloud Dialer for Call Centers & Remote Teams | OTO DIAL',
    metaDescription: 'OTO DIAL is a browser-based US business phone for remote teams: a US number, unlimited US/Canada calling, free recordings and free post-call transcripts.',
    noindex: true,
    correction: 'This older post is outdated. OTO DIAL currently provides US numbers only, unlimited US/Canada calling on paid plans, and a manual click-and-dial business phone. It does not offer Norway numbers, power dialing or worldwide calling.',
  },
  'cold-calling-mastery-in-2026-proven-scripts-psychology-tactics-why-smart-callers-use-otodial': {
    metaTitle: 'Cold Calling Mastery in 2026 | Scripts, Tactics and OTO DIAL',
    metaDescription: 'Cold calling scripts and tactics for teams that call US numbers. OTO DIAL is a US business phone with unlimited US/Canada calling, not a global calling service.',
    noindex: true,
    correction: 'This older post is outdated. OTO DIAL calling covers US and Canadian numbers. It is not a global calling service, and it does not offer number rotation or worldwide dialing.',
  },
};

export function applyBlogSeoOverride(blog) {
  if (!blog || !blog.slug) return blog;
  const o = BLOG_SEO_OVERRIDES[blog.slug];
  if (!o) return blog;
  return {
    ...blog,
    metaTitle: o.metaTitle || blog.metaTitle,
    metaDescription: o.metaDescription || blog.metaDescription,
    seoCanonicalSlug: o.canonicalSlug || blog.slug,
    seoNoindex: Boolean(o.noindex),
    seoCorrection: o.correction || '',
  };
}

export function isNoindexBlogSlug(slug) {
  return Boolean(BLOG_SEO_OVERRIDES[slug]?.noindex);
}

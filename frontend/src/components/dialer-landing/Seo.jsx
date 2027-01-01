import { Helmet } from 'react-helmet-async';

/**
 * RouteSeo — per-route <head> tags for the OTO DIAL marketing pages.
 * Works with react-helmet-async on the client and is snapshotted into static HTML
 * by scripts/prerender-public.mjs at build time.
 */
/**
 * nginx serves prerendered directory routes at the trailing-slash URL (/dialer -> 301 /dialer/).
 * Point canonical/og:url at the final 200 URL so sitemap, canonical and served URL agree.
 */
export function finalUrl(url) {
  if (!url || url === SITE + '/' || url === SITE) return url;
  return url.endsWith('/') ? url : url + '/';
}

export function RouteSeo({ title, description, canonical: canonicalProp, keywords = [], jsonLd = [], image = 'https://otodial.com/assets/dialer/web-recents-light.webp', robots = 'index, follow' }) {
  const canonical = finalUrl(canonicalProp);
  const schemas = jsonLd.some((obj) => obj && obj['@type'] === 'Organization')
    ? jsonLd
    : [organizationLd(), ...jsonLd];
  return (
    <Helmet>
      <title>{title}</title>
      <meta name="description" content={description} />
      {keywords.length ? <meta name="keywords" content={keywords.join(', ')} /> : null}
      <meta name="robots" content={robots} />
      <link rel="canonical" href={canonical} />
      <link rel="preconnect" href="https://fonts.googleapis.com" />
      <link rel="preconnect" href="https://fonts.gstatic.com" crossOrigin="anonymous" />
      <link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap" />
      <meta property="og:type" content="website" />
      <meta property="og:site_name" content="OTODIAL" />
      <meta property="og:url" content={canonical} />
      <meta property="og:title" content={title} />
      <meta property="og:description" content={description} />
      <meta property="og:image" content={image} />
      <meta name="twitter:card" content="summary_large_image" />
      <meta name="twitter:url" content={canonical} />
      <meta name="twitter:title" content={title} />
      <meta name="twitter:description" content={description} />
      <meta name="twitter:image" content={image} />
      {schemas.map((obj, i) => (
        <script key={i} type="application/ld+json">{JSON.stringify(obj)}</script>
      ))}
    </Helmet>
  );
}

export const SITE = 'https://otodial.com';

export function organizationLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'Organization',
    name: 'OTODIAL',
    url: SITE + '/',
    logo: SITE + '/logo.svg',
    sameAs: ['https://x.com/otodial'],
  };
}

export function softwareApplicationLd() {
  return {
    '@context': 'https://schema.org',
    '@type': 'SoftwareApplication',
    name: 'OTO DIAL',
    applicationCategory: 'BusinessApplication',
    operatingSystem: 'Web browser, Android',
    url: SITE + '/dialer/',
    description:
      'OTO DIAL is a browser-based US business phone system with US numbers, unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    offers: [
      { '@type': 'Offer', name: 'Basic', price: '19.99', priceCurrency: 'USD', description: 'Unlimited US/Canada calling, 1 user, 1 line, 1 US number' },
      { '@type': 'Offer', name: 'Super', price: '29.99', priceCurrency: 'USD', description: 'Unlimited US/Canada calling, 2 users / 2 concurrent lines, 250 SMS segments per month' },
    ],
  };
}

export function faqLd(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'FAQPage',
    mainEntity: items.map((it) => ({
      '@type': 'Question',
      name: it.q,
      acceptedAnswer: { '@type': 'Answer', text: it.a },
    })),
  };
}

export function breadcrumbLd(items) {
  return {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: items.map((it, i) => ({ '@type': 'ListItem', position: i + 1, name: it.name, item: finalUrl(SITE + it.path) })),
  };
}

export default RouteSeo;

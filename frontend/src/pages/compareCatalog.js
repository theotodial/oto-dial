import { OPENPHONE, RINGCENTRAL } from './compareData';
import { NEW_COMPARISONS } from './compareMore1';
import { NEW_COMPARISONS_2 } from './compareMore2';
import { NEW_COMPARISONS_3 } from './compareMore3';
import { VOICE_COMPARISONS } from './compareVoice';
import { withFaqExtras } from './faqContent';

const OTO_LIMITS = [
  'No iPhone app yet: OTO DIAL runs in the browser on any device, and the Android app is a direct APK download (Google Play and App Store coming soon).',
  'Focused on calling, with SMS on the Super plan: no built-in video meetings or team chat.',
  'Basic does not include SMS; SMS is on Super (250 SMS segments/mo).',
];

const EXISTING_EXTRAS = {
  '/compare/openphone': {
    slug: 'openphone',
    name: 'OpenPhone (Quo)',
    card: 'Quo charges per user, per month. OTO DIAL Super covers 2 users for $29.99/mo.',
    source: { label: 'Quo pricing (quo.com/pricing)', url: 'https://www.quo.com/pricing' },
    whoFor: {
      them: ['Teams that want shared inboxes, iOS and Android apps, and AI answering with Sona.', 'Businesses that want a polished mobile-first business phone.'],
      oto: ['Small teams that want two users on one plan.', 'Teams that want transcripts included on the entry plan.', 'Businesses abroad that want a US number without a VPN.'],
    },
    pros: {
      them: ['Web, iOS and Android apps.', 'Calling US and Canadian numbers from any country with internet.', 'AI summaries and transcripts on Business and Scale.'],
      oto: ['Plan pricing: Super covers 2 users and 2 concurrent lines for $29.99/mo.', 'Free post-call transcripts and recordings on Basic and Super.', 'Extra numbers $3.99/mo vs $5/month on Quo.'],
    },
    cons: {
      them: ['Per-user pricing grows with each teammate.', 'Call recording is manual on Starter; transcripts for all calls are listed on Business and Scale.'],
      oto: OTO_LIMITS,
    },
    useCases: [
      { title: 'Two-person teams', text: 'Super includes 2 users and 2 concurrent lines for $29.99/mo, compared with $38/mo for two Quo Starter users on monthly billing.' },
      { title: 'Reviewing customer calls', text: 'Free post-call transcripts help you follow up accurately.' },
      { title: 'Calling the US from abroad', text: 'Sign up and call from anywhere with internet, no VPN needed.' },
    ],
    migration: [
      'Sign up for OTO DIAL and choose a US number.',
      'Add your teammate on Super.',
      'Update your number on your website, listings and email signature.',
      'Keep Quo active until customers have your new number, or ask about porting.',
    ],
  },
  '/compare/ringcentral': {
    slug: 'ringcentral',
    name: 'RingCentral',
    card: 'RingEX Core is $30 per user/mo billed monthly. See concurrent lines pricing side by side.',
    source: { label: 'RingCentral RingEX plans and pricing (ringcentral.com/office/plansandpricing.html)', url: 'https://www.ringcentral.com/office/plansandpricing.html' },
    whoFor: {
      them: ['Companies that want phone, video meetings, team messaging and file sharing in one suite.', 'Offices that want desk phones.'],
      oto: ['Small teams that mainly need US and Canadian calling.', 'Teams that want recordings and transcripts included.', 'Businesses that do not want hardware.'],
    },
    pros: {
      them: ['Full unified communications suite with meetings and messaging.', 'Mobile apps for iOS and Android.', 'Lower annual per-user price on Core ($20 paid annually).'],
      oto: ['Plan pricing that is lower for small teams on monthly billing.', 'No hardware needed.', 'Free recordings and post-call transcripts.'],
    },
    cons: {
      them: ['Per-user pricing on monthly billing is $30 for Core.', 'More suite than a phone-first small team may need.'],
      oto: OTO_LIMITS,
    },
    useCases: [
      { title: 'Small teams on monthly billing', text: 'Two users on RingEX Core cost $60/mo billed monthly, compared with $29.99/mo for OTO DIAL Super.' },
      { title: 'No desk phones', text: 'OTO DIAL runs in the browser and on Android.' },
      { title: 'Call records', text: 'Free recordings and post-call transcripts on both plans.' },
    ],
    migration: [
      'Sign up for OTO DIAL and choose a US number.',
      'Add teammates with Super and extra seats.',
      'Update your number on customer-facing channels.',
      'Keep RingCentral until the switch is complete if you plan to port later.',
    ],
  },
};

function enrich(d) {
  const slug = d.slug || d.path.replace('/compare/', '');
  const path = d.path || `/compare/${slug}`;
  return { ...d, slug, path, crumb: d.crumb || 'vs ' + d.name, faq: withFaqExtras(path, d.faq) };
}

export const COMPARISONS = [
  enrich({ ...OPENPHONE, ...EXISTING_EXTRAS['/compare/openphone'] }),
  enrich({ ...RINGCENTRAL, ...EXISTING_EXTRAS['/compare/ringcentral'] }),
  ...NEW_COMPARISONS.map(enrich),
  ...NEW_COMPARISONS_2.map(enrich),
  ...NEW_COMPARISONS_3.map(enrich),
  ...VOICE_COMPARISONS.map(enrich),
];

export const COMPARE_CATEGORIES = [
  { id: 'small', label: 'Small business phone' },
  { id: 'contact', label: 'Contact center / sales dialer' },
  { id: 'second', label: 'Second-number apps' },
  { id: 'enterprise', label: 'Enterprise UCaaS' },
  { id: 'voice', label: 'AI voice agents & receptionists' },
];

const CATEGORY_BY_SLUG = {
  openphone: 'small',
  ringcentral: 'enterprise',
  'google-voice': 'small',
  numero: 'second',
  dialpad: 'enterprise',
  grasshopper: 'small',
  nextiva: 'enterprise',
  aircall: 'contact',
  vonage: 'enterprise',
  '8x8': 'enterprise',
  'zoom-phone': 'enterprise',
  justcall: 'contact',
  ooma: 'small',
};

export function comparisonCategory(c) {
  return c.category || CATEGORY_BY_SLUG[c.slug] || 'small';
}


export const COMPARE_PATHS = ['/compare', ...COMPARISONS.map((c) => c.path)];

export function getComparison(slug) {
  return COMPARISONS.find((c) => c.slug === slug) || null;
}

export function comparisonLabel(c) {
  if (c && c.product === 'voice') return c.roundup ? c.name : 'OTO Voice vs ' + c.name;
  return 'OTO DIAL vs ' + (c ? c.name : '');
}

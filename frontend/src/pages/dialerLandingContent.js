/** Shared copy for /dialer and the comparison pages. Never mention internal usage caps. */

export const PLANS = [
  {
    name: 'Basic',
    price: '19.99',
    tagline: 'For a solo caller.',
    features: ['Unlimited US/Canada calling', '1 user · 1 line', '1 US number included', 'Free call recordings', 'Free post-call transcripts', 'Leads import & scheduled callbacks', 'SMS not included'],
  },
  {
    name: 'Super',
    price: '29.99',
    tagline: 'For two people calling side by side.',
    popular: true,
    features: ['Unlimited US/Canada calling', '2 users · 2 concurrent lines', '1 US number included', '250 SMS segments/mo (inbound + outbound)', 'Extra seat $12/mo: +1 user and +1 concurrent line', 'Free call recordings', 'Free post-call transcripts', 'Leads import & scheduled callbacks'],
  },
];

import { DIALER_FAQ_EXTRA, appendExtras } from './faqContent';

const DIALER_FAQ_BASE = [
  {
    q: 'Can I use OTO DIAL from outside the US without a VPN?',
    a: 'Yes. OTO DIAL runs in your web browser and in the Android app, and you can sign up and call US and Canadian numbers from anywhere with an internet connection. No VPN is needed.',
  },
  {
    q: 'Is calling really unlimited?',
    a: 'Yes. Both Basic and Super include unlimited calling to US and Canadian numbers.',
  },
  {
    q: 'Are call recordings and transcripts free?',
    a: 'Yes. Call recordings and post-call transcripts are included on both plans at no extra cost. Recordings are kept on our servers for up to 12 hours, and you can turn on auto-download so every recording is saved to your device.',
  },
  {
    q: 'What is the difference between Basic and Super?',
    a: 'Basic is $19.99/mo for 1 user and 1 line with 1 US number, without SMS. Super is $29.99/mo for 2 users and 2 concurrent lines with 1 US number and 250 SMS segments per month (inbound and outbound). Extra seats on Super are $12/mo each and add 1 user and 1 concurrent line.',
  },
  {
    q: 'Can I add more US numbers?',
    a: 'Yes. Extra US numbers are $3.99/mo each.',
  },
  {
    q: 'Is there an Android app?',
    a: 'Yes. You can download the latest OTO DIAL Android APK directly from this page. Google Play and App Store versions are coming soon.',
  },
  {
    q: 'Does Super support two calls at the same time?',
    a: 'Yes. Super includes 2 users and 2 concurrent lines, with hold, a second line and call waiting in the web dialer. Each extra $12/mo seat adds 1 user and 1 concurrent line.',
  },
];

export const DIALER_FAQ = appendExtras(DIALER_FAQ_BASE, DIALER_FAQ_EXTRA);

/**
 * High-intent SEO landing pages for OTO DIAL (overseas teams, recruiters, online calling).
 * Honest claims only: features listed here are the ones published on /dialer.
 * Never mention internal usage caps.
 */

import { withFaqExtras } from './faqContent';

const SEO_LANDING_PAGES_BASE = [
  {
    path: '/us-number-pakistan',
    navLabel: 'US number in Pakistan',
    title: 'US Virtual Phone Number in Pakistan — Call the US, No VPN | OTO DIAL',
    description: 'Get a US virtual phone number from Pakistan and call US & Canada with unlimited calling. Works in the browser and on Android, no VPN needed. Free recordings and transcripts. From $19.99/mo.',
    keywords: ['US virtual phone number Pakistan', 'US number in Pakistan', 'call USA from Pakistan', 'US business number Pakistan', 'US number without VPN'],
    eyebrow: 'For teams in Pakistan',
    h1: 'A US virtual phone number you can use from Pakistan',
    intro: 'OTO DIAL gives freelancers, agencies, recruiters and sales teams in Pakistan a real US phone number for business calls. Sign up from Pakistan, open the dialer in your browser or the Android app, and call US and Canadian numbers with your US caller ID. No VPN is needed.',
    sections: [
      { h2: 'Why Pakistani teams use a US number', body: 'Clients and candidates in the US are far more likely to answer a local +1 number than an international +92 number. A US number also lets American contacts call you back at domestic rates, so follow-ups do not get lost.' , bullets: ['Show a US caller ID on outbound calls', 'Receive inbound calls on your US number', 'Keep recordings and transcripts of every conversation'] },
      { h2: 'How to get your US number', body: 'Create an account at otodial.com, choose Basic or Super, and pick your US number. Then call from the browser on your laptop or install the Android APK on your phone.', bullets: ['1. Sign up online from Pakistan', '2. Choose Basic ($19.99/mo) or Super ($29.99/mo)', '3. Pick a US number and start calling'] },
      { h2: 'Built for outbound teams', body: 'Recruiting agencies, appointment setters, real estate and dispatch teams in Lahore, Karachi and Islamabad use browser calling to reach US businesses. OTO DIAL keeps call history, contacts and notes together, and every call can be recorded and transcribed at no extra cost.' },
    ],
    faq: [
      { q: 'Can I get a US phone number while living in Pakistan?', a: 'Yes. You can sign up for OTO DIAL from Pakistan and get a US number. No VPN is needed; you only need an internet connection.' },
      { q: 'Can I call US numbers from Pakistan with OTO DIAL?', a: 'Yes. OTO DIAL includes unlimited calling to US and Canadian numbers on both Basic and Super.' },
      { q: 'Do people in the US see a US number when I call?', a: 'Yes. Outbound calls show your OTO DIAL US number as the caller ID.' },
      { q: 'Is there an Android app?', a: 'Yes. You can download the latest OTO DIAL Android APK from otodial.com/dialer. Google Play and App Store versions are coming soon.' },
      { q: 'How much does it cost?', a: 'Basic is $19.99/mo for 1 user and 1 US number. Super is $29.99/mo for 2 users and 2 concurrent lines with 250 SMS segments per month. Extra US numbers are $3.99/mo.' },
    ],
  },
  {
    path: '/us-number-india',
    navLabel: 'US number in India',
    title: 'US Virtual Phone Number in India — Call USA Online, No VPN | OTO DIAL',
    description: 'Get a US virtual phone number from India and call USA & Canada online with unlimited calling. Browser and Android, no VPN needed, free call recordings and transcripts. From $19.99/mo.',
    keywords: ['US virtual phone number India', 'call USA from India online', 'US number in India', 'virtual phone number India for business', 'US number without VPN'],
    eyebrow: 'For teams in India',
    h1: 'Call the USA online from India with your own US number',
    intro: 'OTO DIAL is a US business phone system for Indian freelancers, BPOs, recruiters and sales teams. Get a US number, call US and Canadian numbers from your browser or Android phone, and show a local US caller ID. No VPN is needed.',
    sections: [
      { h2: 'A local US presence for Indian businesses', body: 'If you sell to, recruit for or support US companies from India, a US number makes you easier to reach and more likely to be answered. Your US contacts can call you back on the same number.', bullets: ['US caller ID on every outbound call', 'Receive inbound calls on your US number', 'Call history, contacts and notes in one place'] },
      { h2: 'Browser calling, no hardware', body: 'There is nothing to install on desktop: open otodial.com in Chrome, Edge or Safari and dial. On Android, install the OTO DIAL APK. Recordings and post-call transcripts are included free on both plans.' },
      { h2: 'Simple pricing for small teams', body: 'Basic is $19.99/mo for one user. Super is $29.99/mo for two users and two concurrent lines, with 250 SMS segments per month. Extra seats are $12/mo and extra US numbers are $3.99/mo.' },
    ],
    faq: [
      { q: 'How can I call the USA from India online?', a: 'Sign up for OTO DIAL, get a US number, and dial US numbers from the browser or the Android app over the internet. Calling to US and Canadian numbers is unlimited.' },
      { q: 'Do I need a VPN to use a US number from India?', a: 'No. OTO DIAL works from India without a VPN.' },
      { q: 'Can I send SMS from my US number?', a: 'Super includes 250 SMS segments per month, inbound and outbound. Basic does not include SMS.' },
      { q: 'Are recordings and transcripts included?', a: 'Yes. Call recordings and post-call transcripts are free on both plans.' },
    ],
  },
  {
    path: '/us-number-philippines',
    navLabel: 'US number in the Philippines',
    title: 'US Virtual Phone Number in the Philippines — No VPN | OTO DIAL',
    description: 'Get a US virtual phone number from the Philippines for VA work, recruiting and sales. Call US & Canada with unlimited calling, in the browser or on Android, no VPN. From $19.99/mo.',
    keywords: ['US virtual number Philippines', 'US phone number Philippines', 'call USA from Philippines', 'virtual assistant US number', 'US number without VPN'],
    eyebrow: 'For teams in the Philippines',
    h1: 'A US virtual phone number for teams in the Philippines',
    intro: 'Virtual assistants, recruiters, support and sales teams in the Philippines can get a US number with OTO DIAL and call US and Canadian numbers from the browser or Android. No VPN is needed.',
    sections: [
      { h2: 'Made for remote teams working with US clients', body: 'When you call US clients or candidates from a US number, they see a familiar local caller ID and can call you back easily.', bullets: ['US caller ID', 'Inbound calls on your US number', 'Free call recordings and post-call transcripts'] },
      { h2: 'Two people, two lines', body: 'Super includes 2 users and 2 concurrent lines for $29.99/mo, with hold, a second line and call waiting in the web dialer. Extra seats are $12/mo each.' },
      { h2: 'Get started', body: 'Sign up at otodial.com from the Philippines, choose a plan and pick your US number. Use it in the browser or download the Android APK.' },
    ],
    faq: [
      { q: 'Can I get a US number from the Philippines?', a: 'Yes. You can sign up for OTO DIAL from the Philippines and get a US number without a VPN.' },
      { q: 'Is calling to the US unlimited?', a: 'Yes. Both plans include unlimited calling to US and Canadian numbers.' },
      { q: 'Can my US clients call me back?', a: 'Yes. Your US number receives inbound calls in the browser and the Android app.' },
    ],
  },
  {
    path: '/us-number-turkey',
    navLabel: 'US number in Türkiye',
    title: 'US Virtual Phone Number in Türkiye — Call the US, No VPN | OTO DIAL',
    description: 'Get a US virtual phone number from Türkiye and call US & Canada with unlimited calling. Browser and Android business phone, no VPN needed, free recordings and transcripts. From $19.99/mo.',
    keywords: ['US virtual number Turkey', 'US phone number Türkiye', 'call USA from Turkey', 'US business number Turkey', 'US number without VPN'],
    eyebrow: 'For teams in Türkiye',
    h1: 'A US virtual phone number you can use from Türkiye',
    intro: 'Recruiters, agencies and exporters in Türkiye who work with US companies can get a US number with OTO DIAL and call US and Canadian numbers from the browser or Android. No VPN is needed.',
    sections: [
      { h2: 'Reach US contacts with a local US caller ID', body: 'A US number helps your calls get answered and lets US contacts call you back at domestic rates.', bullets: ['US caller ID on outbound calls', 'Inbound calls on your US number', 'Free recordings and post-call transcripts'] },
      { h2: 'Works in the browser and on Android', body: 'Dial from Chrome, Edge or Safari on your computer, or install the OTO DIAL Android APK. Your call history, contacts and notes stay together.' },
      { h2: 'Pricing', body: 'Basic is $19.99/mo for 1 user and 1 US number. Super is $29.99/mo for 2 users and 2 concurrent lines with 250 SMS segments per month. Extra US numbers are $3.99/mo.' },
    ],
    faq: [
      { q: 'Can I get a US phone number from Türkiye?', a: 'Yes. You can sign up for OTO DIAL from Türkiye and get a US number without a VPN.' },
      { q: 'Is calling to the US unlimited?', a: 'Yes. Both Basic and Super include unlimited calling to US and Canadian numbers.' },
      { q: 'Is there an Android app?', a: 'Yes. Download the latest OTO DIAL Android APK from otodial.com/dialer. Google Play and App Store versions are coming soon.' },
    ],
  },
  {
    path: '/us-number-without-vpn',
    navLabel: 'US number without a VPN',
    title: 'US Phone Number Without a VPN — Sign Up From Anywhere | OTO DIAL',
    description: 'Get a US business phone number without a VPN. OTO DIAL lets you sign up from anywhere and call US & Canada with unlimited calling, in the browser or on Android. From $19.99/mo.',
    keywords: ['US number without VPN', 'US phone number without VPN', 'Google Voice alternative outside US', 'US virtual number from abroad', 'US business number overseas'],
    eyebrow: 'Global signup',
    h1: 'Get a US phone number without a VPN',
    intro: 'Many US phone apps are limited by country. OTO DIAL is built for global signup: create an account from anywhere, get a US number, and call US and Canadian numbers from your browser or Android phone. No VPN is needed.',
    sections: [
      { h2: 'Why teams look for a Google Voice alternative outside the US', body: 'Teams outside the US often find that consumer US number apps are unavailable or restricted in their country. OTO DIAL is a business phone system that you can sign up for from abroad, with team features like a second line, shared contacts and call history.' },
      { h2: 'What you get', body: 'Every plan includes a US number and unlimited US/Canada calling.', bullets: ['US caller ID and inbound calls on your US number', 'Free call recordings and free post-call transcripts', 'Browser calling plus an Android app', 'Extra US numbers for $3.99/mo'] },
      { h2: 'Popular with overseas teams', body: 'Recruiters, agencies and sales teams in Pakistan, India, the Philippines, Türkiye and elsewhere use OTO DIAL to call US businesses with a local US number.' },
    ],
    faq: [
      { q: 'Do I need a VPN to get a US phone number with OTO DIAL?', a: 'No. You can sign up and use OTO DIAL from anywhere with an internet connection, without a VPN.' },
      { q: 'Is OTO DIAL a Google Voice alternative outside the US?', a: 'OTO DIAL is a US business phone system with global signup and no VPN requirement, so teams outside the US use it as a Google Voice alternative for business calling.' },
      { q: 'Can I use it on my phone?', a: 'Yes. Download the OTO DIAL Android APK from otodial.com/dialer. Google Play and App Store versions are coming soon.' },
    ],
  },
  {
    path: '/call-usa-online',
    navLabel: 'Call USA online',
    title: 'Call USA Online From Anywhere — Online Dialer With a US Number | OTO DIAL',
    description: 'Call USA online from your browser or Android phone with your own US number. Unlimited US/Canada calling, free call recordings and post-call transcripts, no VPN. From $19.99/mo.',
    keywords: ['call USA online', 'online dialer USA', 'call US number online', 'browser dialer', 'web based dialer'],
    eyebrow: 'Online calling',
    h1: 'Call USA online with your own US number',
    intro: 'OTO DIAL is an online dialer for calling US and Canadian numbers from anywhere. Open it in your browser or the Android app, dial from the keypad, and your US number shows as the caller ID.',
    sections: [
      { h2: 'A web based dialer for business calls', body: 'No desk phones or downloads on desktop. Sign in, pick your caller ID and start calling. Every call lands in one activity feed with contacts and notes.', bullets: ['Dial from the browser keypad', 'US caller ID', 'Receive inbound calls', 'Free recordings and post-call transcripts'] },
      { h2: 'Unlimited calling to US and Canada', body: 'Both Basic and Super include unlimited calling to US and Canadian numbers, so you can call as much as your work needs.' },
      { h2: 'For cold callers and sales teams', body: 'Cold callers, appointment setters and recruiters use OTO DIAL to make outbound calls to US businesses and review transcripts afterwards.' },
    ],
    faq: [
      { q: 'Can I call US numbers online from outside the US?', a: 'Yes. OTO DIAL works from anywhere with an internet connection, with no VPN needed.' },
      { q: 'Do I need to install software?', a: 'No. OTO DIAL runs in Chrome, Edge or Safari. An Android APK is also available.' },
      { q: 'How much does it cost?', a: 'Basic is $19.99/mo for 1 user. Super is $29.99/mo for 2 users and 2 concurrent lines with 250 SMS segments per month.' },
    ],
  },
  {
    path: '/virtual-us-number',
    navLabel: 'Virtual US number for business',
    title: 'Virtual US Number for Business — US Business Phone System | OTO DIAL',
    description: 'Get a virtual US number for your business with unlimited US/Canada calling, free call recordings and free post-call transcripts. Browser and Android, global signup, no VPN. From $19.99/mo.',
    keywords: ['virtual US number for business', 'virtual US phone number', 'US business phone number', 'business phone system', 'second business number'],
    eyebrow: 'Business phone',
    h1: 'A virtual US number for your business',
    intro: 'OTO DIAL gives your business a US phone number that works in the browser and on Android. Call and receive calls, keep free recordings and transcripts, and add teammates or extra numbers as you grow.',
    sections: [
      { h2: 'Everything a small business phone needs', body: 'One US number is included on every plan.', bullets: ['Unlimited US/Canada calling', 'Free call recordings and free post-call transcripts', 'Hold, second line and call waiting in the web dialer on Super', 'SMS on Super: 250 segments per month, inbound and outbound'] },
      { h2: 'Grow without new hardware', body: 'Add extra US numbers for $3.99/mo each, and extra seats on Super for $12/mo each (each adds 1 user and 1 concurrent line).' },
      { h2: 'Compare with other providers', body: 'See how OTO DIAL compares with OpenPhone, RingCentral, Google Voice and more on the comparison pages.' },
    ],
    faq: [
      { q: 'What is a virtual US number?', a: 'A virtual US number is a US phone number that works over the internet instead of a SIM card or landline. With OTO DIAL it works in your browser and the Android app.' },
      { q: 'Is a US number included?', a: 'Yes. Every plan includes 1 US number. Extra US numbers are $3.99/mo each.' },
      { q: 'Can I sign up from outside the US?', a: 'Yes. OTO DIAL supports global signup with no VPN needed.' },
    ],
  },
  {
    path: '/us-number-for-recruiters',
    navLabel: 'US number for recruiters',
    title: 'US Phone Number for Recruiters — Call US Candidates | OTO DIAL',
    description: 'A US phone number for recruiters and staffing agencies calling US candidates. Unlimited US/Canada calling, free recordings and post-call transcripts, browser and Android, no VPN. From $19.99/mo.',
    keywords: ['US phone number for recruiters', 'recruiter dialer', 'US number for recruiting agency', 'calling candidates US number', 'recruitment calling software'],
    eyebrow: 'For recruiters',
    h1: 'A US phone number for recruiters calling US candidates',
    intro: 'Recruiters and staffing agencies, including overseas teams hiring for US roles, can call US candidates from a US number with OTO DIAL. Review free post-call transcripts after each conversation and keep notes with every contact.',
    sections: [
      { h2: 'Why a US number helps recruiting', body: 'Candidates are more likely to answer a local US number, and they can call you back on it.', bullets: ['US caller ID on outbound calls', 'Inbound callbacks on your US number', 'Free call recordings and post-call transcripts', 'Contacts, notes and call history together'] },
      { h2: 'For recruiting teams', body: 'Super includes 2 users and 2 concurrent lines for $29.99/mo, plus 250 SMS segments per month. Extra seats are $12/mo each.' },
      { h2: 'Works from anywhere', body: 'Recruiting teams in Pakistan, India, the Philippines, Türkiye and elsewhere can sign up without a VPN and call US candidates from the browser or Android.' },
    ],
    faq: [
      { q: 'Can overseas recruiters get a US number?', a: 'Yes. OTO DIAL supports global signup with no VPN needed.' },
      { q: 'Can I read a transcript after a candidate call?', a: 'Yes. Post-call transcripts are free on both plans.' },
      { q: 'Can candidates text my number?', a: 'Super includes 250 SMS segments per month, inbound and outbound.' },
    ],
  },
  {
    path: '/cold-calling-dialer',
    navLabel: 'Cold calling dialer',
    title: 'Cold Calling Dialer With a US Number — Unlimited US Calling | OTO DIAL',
    description: 'A cold calling dialer for small sales teams: US number, unlimited US/Canada calling, free call recordings and post-call transcripts, browser and Android. Basic $19.99/mo, Super $29.99/mo.',
    keywords: ['cold calling dialer', 'cheap cold calling dialer', 'sales dialer', 'outbound calling software', 'cloud dialer'],
    eyebrow: 'For sales teams',
    h1: 'A cold calling dialer with your own US number',
    intro: 'OTO DIAL is a browser and Android dialer for cold callers and small sales teams. Call US and Canadian numbers with unlimited calling, import lead lists, schedule callbacks, record calls for free, and read post-call transcripts to improve your pitch.',
    sections: [
      { h2: 'Built for daily outbound calling', body: 'Dial from the keypad, see your call history, and keep notes on every contact.', bullets: ['US caller ID', 'Unlimited US/Canada calling', 'Free recordings and transcripts', 'Second line, hold and call waiting on Super'] },
      { h2: 'Import lead lists and schedule callbacks', body: 'Upload your prospect list from CSV, Excel or a Google Sheets link, and OTO DIAL matches the columns for you. Assign leads to one caller or split them evenly across the team, then schedule callbacks in each lead’s local time. Overdue, Due today and Upcoming lists and in-app reminders keep follow-ups on track, and a warning appears before you call outside 8am–9pm local time. Included on Basic and Super.', bullets: ['CSV, Excel and Google Sheets import', 'Split leads evenly across the team', 'Callbacks in the lead’s local time', 'One-click call from any lead'] },
      { h2: 'Predictable pricing', body: 'Basic is $19.99/mo for 1 user. Super is $29.99/mo for 2 users and 2 concurrent lines with 250 SMS segments per month. Extra seats are $12/mo.' },
      { h2: 'Compare dialers', body: 'See detailed comparisons with Aircall, JustCall, Kixie, CloudTalk and other dialers on the comparison pages.' },
    ],
    faq: [
      { q: 'Is OTO DIAL good for cold calling?', a: 'OTO DIAL is a business dialer with a US number, unlimited US/Canada calling, free recordings and free post-call transcripts, which suits small teams doing outbound calls.' },
      { q: 'Does it auto-dial lists?', a: 'OTO DIAL is a manual click-and-dial business phone with a keypad, call history and contacts. It is not an automated predictive dialer.' },
      { q: 'Can I use it outside the US?', a: 'Yes. You can sign up from anywhere with no VPN needed.' },
    ],
  },
];

export const SEO_LANDING_PAGES = SEO_LANDING_PAGES_BASE.map((p) => ({ ...p, faq: withFaqExtras(p.path, p.faq) }));

export const getSeoLandingPage = (path) => SEO_LANDING_PAGES.find((p) => p.path === path) || null;

/**
 * GB-50: researched FAQ additions for the public marketing pages.
 * Questions follow searches people actually make (Search Console queries, "People also ask" style questions, competitor FAQ pages).
 * Rules: OTO DIAL plans are "Unlimited calling" (never mention internal caps or fair use); OTO DIAL calling covers US/Canada;
 * claims are limited to features shown in the product and on existing pages. Existing page FAQs are kept; these are appended.
 */

const DIAL_PRICE = 'Basic is $19.99/mo for 1 user, 1 line and 1 US number, without SMS. Super is $29.99/mo for 2 users and 2 concurrent lines with 1 US number and 250 SMS segments per month. Extra seats on Super are $12/mo and extra US numbers are $3.99/mo.';
const VOICE_PRICE = 'OTO Voice pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices, from a prepaid wallet, and the first top-up is $15. Monthly plans are Starter $25/mo with 200 Standard voice minutes, Pro $99.99/mo with 900 minutes and Elite $299/mo with 3,000 minutes, with Cartesia voices included on Pro and Elite.';

export const HOME_FAQ_EXTRA = [
  { q: 'How much does an AI receptionist cost?', a: VOICE_PRICE + ' You only pay for the minutes your agents use on pay as you go.' },
  { q: 'Can an AI receptionist answer calls after hours?', a: 'Yes. OTO Voice agents answer inbound calls 24/7, including evenings and weekends. The agent greets callers in your business name, answers common questions from your knowledge base, books appointments where your template supports it, and can take details for a callback.' },
  { q: 'Can an AI receptionist book appointments?', a: 'Yes. OTO Voice templates such as the dental front desk and the receptionist and scheduler can book on Google Calendar where the template is set up for it. The agent offers available slots during the call, and the booking is recorded with the call details.' },
  { q: 'Can OTO Voice make outbound calls?', a: 'Yes. OTO Voice runs outbound campaigns: upload leads, schedule the campaign and set calling windows. You can also start a single outbound call from your own app through the API, and outbound calls can drop a voicemail when nobody answers.' },
];

export const DIALER_FAQ_EXTRA = [
  { q: 'Can I import leads into OTO DIAL?', a: 'Yes. The Leads page on Basic and Super lets you import leads from a CSV file, an Excel (.xlsx) file or a Google Sheets link. Columns are matched to lead fields automatically, and you can save a mapping to reuse. Duplicates are matched by phone number, and only US and Canada numbers are imported.' },
  { q: 'Can I schedule callbacks with OTO DIAL?', a: 'Yes. You can schedule a callback on any lead in the lead’s own local time, based on the area code. Callbacks are grouped into Overdue, Due today and Upcoming, and an in-app reminder lets you call now or snooze. OTO DIAL also warns you before calling outside 8am–9pm in the lead’s local time.' },
  { q: 'Can I split leads across my team?', a: 'Yes. When you import leads, you can assign them to one person or split them evenly across your team. Each teammate can switch to a "My leads" view, and one click on Call opens the lead in the normal OTO DIAL dialer.' },
  { q: 'What is a virtual phone number?', a: 'A virtual phone number is a real phone number that works over the internet instead of a SIM card or landline. With OTO DIAL, your US number works in the web browser and the Android app, shows as your caller ID on outbound calls, and receives inbound calls and callbacks from your US contacts.' },
  { q: 'Does OTO DIAL include a US phone number?', a: 'Yes. Every OTO DIAL plan includes 1 US number, which you use for outbound calls with a US caller ID and for inbound calls. If you need more numbers, for example for different teams or campaigns, extra US numbers are $3.99/mo each.' },
  { q: 'Can I call US numbers online from my computer?', a: 'Yes. OTO DIAL is a web based dialer: open otodial.com in Chrome, Edge or Safari, allow microphone access and dial from the keypad. There is nothing to install on desktop, and your call history, contacts and notes stay in one place.' },
  { q: 'Does OTO DIAL include SMS?', a: 'SMS is included on Super, which comes with 250 SMS segments per month for inbound and outbound texts. Basic is a calling-only plan and does not include SMS. If texting matters to your team, choose Super. Both plans include unlimited US/Canada calling, free call recordings and free post-call transcripts.' },
  { q: 'Does OTO DIAL work on iPhone?', a: 'Yes, in the browser. There is no iPhone app yet, but you can open otodial.com in Safari on an iPhone and call from there. The Android app is available as an APK download, and Google Play and App Store versions are coming soon.' },
];

export const HUB_FAQ_EXTRA = [
  { q: 'What is the best OpenPhone or RingCentral alternative for a small team?', a: 'It depends on what you need. If your team mainly calls US and Canadian numbers, OTO DIAL offers unlimited US/Canada calling, a US number, free call recordings and free post-call transcripts, with Super covering 2 users and 2 concurrent lines for $29.99/mo. Use the comparison pages on this hub to check each provider side by side.' },
  { q: 'Which business phone system is best for calling the US from abroad?', a: 'Look for a provider that lets you sign up from your country without a VPN. OTO DIAL supports global signup and works in the browser and on Android from anywhere with internet, with a US caller ID on outbound calls. Each comparison page notes how OTO DIAL compares for teams outside the US.' },
  { q: 'How do AI receptionist alternatives compare with OTO Voice?', a: 'The AI voice agents and receptionists category on this page compares OTO Voice with platforms such as Retell AI, Vapi, Bland AI, Smith.ai and Ruby. OTO Voice is a ready-to-use AI receptionist and outbound calling app, with pay as you go from $0.09/min and plans from $25/mo.' },
];

// ---------- OTO DIAL comparison pages ----------
const switchSteps = (name) => `You can move to OTO DIAL by signing up at otodial.com and choosing a US number, then updating that number on your website, listings and email signature. Keep ${name} active until customers have your new number, or ask about porting. You can use OTO DIAL in the browser or install the Android app from the APK download.`;

const dialer = (name, alt, price, extra = []) => [
  { q: `Is OTO DIAL a good ${name} alternative?`, a: alt },
  { q: `Is OTO DIAL cheaper than ${name}?`, a: price },
  { q: `Can I switch from ${name} to OTO DIAL?`, a: switchSteps(name) },
  ...extra,
];

const TWO_USERS = 'For two users, OTO DIAL Super is $29.99/mo and includes 2 users, 2 concurrent lines and 1 US number.';
const QUOTE = (name) => `${name} pricing is not published as a public dollar price, so check the vendor site for a quote. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, extra seats are $12/mo and extra US numbers are $3.99/mo.`;

export const COMPARE_FAQ_EXTRA = {
  '/compare/openphone': [
    { q: 'Is OpenPhone cheaper than OTO DIAL?', a: `It depends on team size. Quo (formerly OpenPhone) lists Starter at $19, Business at $33 and Scale at $47 per user/mo on monthly billing. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Two Quo Starter users cost $38/mo on monthly billing.` },
    { q: 'Can I switch from OpenPhone (Quo) to OTO DIAL?', a: switchSteps('Quo') },
  ],
  '/compare/ringcentral': [
    { q: 'Is RingCentral cheaper than OTO DIAL?', a: `RingCentral RingEX lists Core at $30, Advanced at $35 and Ultra at $45 per user/mo. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Two RingEX Core users cost $60/mo on monthly billing.` },
    { q: 'Can I switch from RingCentral to OTO DIAL?', a: switchSteps('RingCentral') },
  ],
  '/compare/google-voice': dialer('Google Voice',
    'Yes, if you want a standalone US business phone. Google Voice for teams is sold as a Google Workspace add-on, while OTO DIAL needs no Workspace subscription and includes a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts. You can sign up from anywhere, with no VPN needed.',
    `Google Voice lists Starter at $10, Standard at $20 and Premier at $30 per user/mo as a Workspace add-on. OTO DIAL Basic is $19.99/mo for 1 user with no Workspace subscription required, and ${TWO_USERS}`,
    [{ q: 'Can I use Google Voice outside the US?', a: 'Google Voice availability depends on your country and account. OTO DIAL is built for global signup: you can create an account from anywhere with an internet connection, get a US number and call US and Canadian numbers from the browser or Android, with no VPN needed.' }]),
  '/compare/numero': dialer('Numero',
    'Yes, if you need a business phone rather than a travel number. Numero eSIM is a travel eSIM and virtual number app, while OTO DIAL is built for businesses that call the US every day, with unlimited US/Canada calling, a US number, free call recordings and free post-call transcripts on both plans.',
    'Numero lists USA numbers starting from €4/month, and says a USA calling bundle with minutes can be added for local calls. OTO DIAL Basic is $19.99/mo and includes 1 US number and unlimited US/Canada calling, so there is no separate minute bundle to add.'),
  '/compare/dialpad': dialer('Dialpad',
    'Yes, if your team mainly needs US and Canadian calling. Dialpad Connect is an AI-powered platform for calls, messages and meetings priced per user, while OTO DIAL keeps pricing simple by plan: unlimited US/Canada calling, a US number, free call recordings and free post-call transcripts.',
    `Dialpad lists Connect Standard at $15 and Pro at $25 per user/month. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Compare the features you need on each plan before choosing.`),
  '/compare/grasshopper': dialer('Grasshopper',
    'Yes, if you want a browser-first business phone. Grasshopper is a virtual phone system that gives small businesses a dedicated business number, while OTO DIAL adds unlimited US/Canada calling, free call recordings and free post-call transcripts, and works from anywhere without a VPN.',
    'Grasshopper advertises pricing starting at $14/month billed annually, and lists a $19.50 one-time registration fee and a $1.50/month messaging fee. OTO DIAL Basic is $19.99/mo for 1 user, 1 line and 1 US number, and Super is $29.99/mo for 2 users and 2 concurrent lines.'),
  '/compare/nextiva': dialer('Nextiva',
    'Yes, if what you need is a dependable US business line. Nextiva has moved toward an AI-first customer experience platform with voice, texts, video, email and chat, while OTO DIAL focuses on calling, with unlimited US/Canada calling and free recordings and post-call transcripts. SMS is available on the Super plan.',
    `Nextiva lists Go at $10, Business at $25 and CX at $75 per user/mo with annual pricing, and says monthly billing rates are higher. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/aircall': dialer('Aircall',
    'Yes, for small teams and solo callers. Aircall is a cloud phone system for sales and support teams, and its Essentials and Professional plans require a minimum of 3 licenses. OTO DIAL starts with 1 user on Basic, with unlimited US/Canada calling and free recordings and post-call transcripts.',
    `Aircall lists Essentials at $30 and Professional at $50 per license/month billed annually, with a minimum of 3 licenses on those plans. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/vonage': dialer('Vonage',
    'Yes, if you want a focused US business phone. Vonage Business Communications is priced per line and bundles video meetings and team messaging on higher tiers, while OTO DIAL uses plan pricing with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `Vonage lists Mobile at $19.99, Premium at $29.99 and Advanced at $39.99 per month per line. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/8x8': dialer('8x8',
    'Yes, for small teams that mainly call US and Canadian numbers. 8x8 Work is a unified communications product for teams that call, meet and message, often sold to larger organizations, while OTO DIAL publishes simple plan pricing and includes free recordings and post-call transcripts.',
    'The 8x8 pricing page asks visitors to request a quote and does not show public prices, so check the vendor site for 8x8 pricing. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, extra seats are $12/mo and extra US numbers are $3.99/mo.'),
  '/compare/zoom-phone': dialer('Zoom Phone',
    'Yes, if you want a dedicated US business phone rather than an add-on to meetings. Zoom Phone adds cloud calling to the Zoom Workplace experience, while OTO DIAL is built for the browser and Android with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `Zoom lists Zoom Phone US & CA Unlimited at $16/user/month billed annually, and Pro Plus at $20.50/user/month billed annually. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/justcall': dialer('JustCall',
    'Yes, for small teams that want simple plan pricing. JustCall is a sales and support phone system priced per user, and its plans have a minimum of 2 licenses. OTO DIAL starts with 1 user on Basic, and Super covers 2 users and 2 concurrent lines for $29.99/mo.',
    `JustCall lists Team at $29, Pro at $49 and Pro Plus at $89 per user/month billed annually, each with a minimum of 2 licenses. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/ooma': dialer('Ooma Office',
    'Yes, if you do not want phone hardware. Ooma Office is a small-business phone system, while OTO DIAL runs in the browser and on Android with a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts, and you can sign up from anywhere without a VPN.',
    `Ooma lists Office Essentials at $19.95, Pro at $24.95 and Pro Plus at $29.95 per user/month. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/goto-connect': dialer('GoTo Connect',
    'Yes, for small teams that want published pricing. GoTo Connect is a cloud phone and communications product whose plans are listed as Contact Sales, while OTO DIAL shows its prices openly and includes unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    QUOTE('GoTo Connect')),
  '/compare/teams-phone': dialer('Microsoft Teams Phone',
    'Yes, if you want a standalone business phone without a Microsoft 365 setup. Teams Phone adds calling to Microsoft Teams, while OTO DIAL works in the browser and on Android with a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `Microsoft lists Teams Phone Standard at $10.00 per user/month paid yearly, $13.00 with pay-as-you-go calling (US) and $17.00 with a US Calling Plan. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/webex-calling': dialer('Webex Calling',
    'Yes, for small teams that mainly need US and Canadian calling. Webex Calling is part of the Webex collaboration suite, while OTO DIAL is a focused business phone in the browser and on Android, with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    'Dedicated Webex Calling pricing is quote-based on the vendor site, so check with Webex for a quote. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, extra seats are $12/mo and extra US numbers are $3.99/mo.'),
  '/compare/talkdesk': dialer('Talkdesk',
    'Yes, for small teams that do not need a full contact center suite. Talkdesk is a contact center platform priced per user, while OTO DIAL is a simple US business phone with unlimited US/Canada calling, free call recordings and free post-call transcripts, starting with 1 user on Basic.',
    `Talkdesk lists Voice Essentials at $105 per user/month and Digital Essentials at $85 per user/month. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/cloudtalk': dialer('CloudTalk',
    'Yes, for small teams that want two users on one plan. CloudTalk is a cloud call center phone system priced per user, while OTO DIAL uses plan pricing with unlimited US/Canada calling, free call recordings and free post-call transcripts on both plans.',
    `CloudTalk lists Starter at $25 per user/month billed annually ($34 monthly). OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Both plans include free call recordings and free post-call transcripts.`),
  '/compare/callhippo': dialer('CallHippo',
    'Yes, if you want recordings and transcripts included. CallHippo is a virtual phone system priced per user, while OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts on Basic and Super, and works from anywhere without a VPN.',
    `CallHippo lists Starter at $19 and Professional at $30 per user/month. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Both plans include free call recordings and free post-call transcripts.`),
  '/compare/krispcall': dialer('KrispCall',
    'Yes, if you want unlimited US/Canada calling with recordings and transcripts included. KrispCall is a cloud phone system priced per user, while OTO DIAL uses plan pricing, includes a US number, and lets you sign up from anywhere without a VPN.',
    `KrispCall lists Starter at $12 per user/month billed annually for teams up to 5. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS} Compare included features as well as price.`),
  '/compare/mightycall': dialer('MightyCall',
    'Yes, for solo callers and two-person teams. MightyCall is a small-business phone system priced per user with user minimums, while OTO DIAL starts with 1 user on Basic and includes unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `MightyCall lists Core at $16 per user/month billed annually ($25 monthly) with a 3-user minimum. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/phone-com': dialer('Phone.com',
    'Yes, if you want call recording included. Phone.com is a virtual business phone system priced per user, and lists call recording at $8/mo on Basic and Plus. OTO DIAL includes free call recordings and free post-call transcripts on both plans, with unlimited US/Canada calling.',
    `Phone.com lists Basic at $18 per user/month, Plus at $27 and Pro at $40. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/talkroute': dialer('Talkroute',
    'Yes, if you want a browser and Android business phone with transcripts included. Talkroute is a virtual phone system for small businesses, while OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts, and works from anywhere without a VPN.',
    `Talkroute lists $19/month with 1 user included and $5 per additional user, and additional numbers at $5 per number/month. ${TWO_USERS} Extra US numbers on OTO DIAL are $3.99/mo.`),
  '/compare/line2': dialer('Line2',
    'Yes, if you need a business phone for a team. Line2 is a second-number app, while OTO DIAL is built for business calling, with unlimited US/Canada calling, free call recordings, free post-call transcripts and 2 users on Super for $29.99/mo.',
    `Line2 lists Unlimited at $9.99/month billed monthly, or $7.99/month billed yearly, so Line2 has the lower sticker price. OTO DIAL is built for business use: Basic is $19.99/mo for 1 user, and ${TWO_USERS} Both OTO DIAL plans include free recordings and post-call transcripts.`),
  '/compare/sideline': dialer('Sideline',
    'Yes, if you want a business line with recordings and transcripts. Sideline is a second-number app, while OTO DIAL is a US business phone for teams, with unlimited US/Canada calling, free call recordings, free post-call transcripts and team seats on Super.',
    `Sideline lists its monthly plan at $14.49, so Sideline has the lower sticker price. OTO DIAL is a business phone for teams: Basic is $19.99/mo for 1 user, and ${TWO_USERS} Both OTO DIAL plans include free recordings and post-call transcripts.`),
  '/compare/hushed': dialer('Hushed',
    'Yes, if you want a business phone rather than a personal second number. Hushed is a second-number app with numbers for the US, Canada and UK, while OTO DIAL is built for business calling with unlimited US/Canada calling, free recordings and free post-call transcripts.',
    `Hushed lists Unlimited starting at $6.99 USD/month and Prepaid starting at $7.99 USD/month, so Hushed has the lower sticker price. OTO DIAL is a business phone: Basic is $19.99/mo for 1 user, and ${TWO_USERS} Both plans include free recordings and transcripts.`),
  '/compare/ringover': dialer('Ringover',
    'Yes, for small teams that do not meet a user minimum. Ringover is a cloud phone system whose plans have a minimum of 3 users, while OTO DIAL starts with 1 user on Basic and includes unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `Ringover lists TALK from $19 per user/month, with a minimum of 3 users. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/kixie': dialer('Kixie',
    'Yes, if you want a simple business dialer with published pricing. Kixie is a sales dialer with power dialer plans, while OTO DIAL is a manual click-and-dial business phone with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    'Kixie lists Professional, Single-Line PowerDialer and Multi-Line PowerDialer plans but does not publish dollar prices, so check the vendor site. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, and extra seats are $12/mo.'),
  '/compare/freshcaller': dialer('Freshcaller',
    'Yes, for small teams that want simple published pricing. Freshcaller, now Freshdesk Contact Center, is a cloud contact center product, while OTO DIAL is a focused US business phone with unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    'Freshcaller did not show a verifiable public price on the official pricing pages checked, so check the vendor site. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, extra seats are $12/mo and extra US numbers are $3.99/mo.'),
  '/compare/telzio': dialer('Telzio',
    'Yes, if you prefer a flat monthly plan. Telzio is a cloud phone system with usage-based pricing and unlimited users, while OTO DIAL charges by plan with unlimited US/Canada calling, free call recordings and free post-call transcripts on both plans.',
    `Telzio is usage-based and includes unlimited users; its pricing page displayed $198/month for 4,000 minutes and 1,250 outbound SMS. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/evoice': dialer('eVoice',
    'Yes, if you want a browser and Android business phone with transcripts included. eVoice is a virtual phone number service, while OTO DIAL includes unlimited US/Canada calling, free call recordings and free post-call transcripts, and works from anywhere without a VPN.',
    `eVoice lists Elite at $14/month billed monthly ($12 billed annually) and Elite Plus at $21/month billed monthly. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/textnow': dialer('TextNow',
    'Yes, if you want a business line rather than a consumer app. TextNow is a consumer second-number and wireless service supported by ads, while OTO DIAL is a business phone with a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    'TextNow is supported by ads, and a business pricing page was not available, so check the vendor site for business pricing. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user, Super is $29.99/mo for 2 users and 2 concurrent lines, and extra seats are $12/mo.'),
  '/compare/skype-number': dialer('Skype Number',
    'Yes. Microsoft says Skype was retired on May 5, 2025, and Skype Number subscriptions ended in May 2026, so former Skype Number users need a replacement. OTO DIAL gives you a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts in the browser and on Android.',
    'Skype Number is no longer sold, because Microsoft says Skype Number subscriptions ended in May 2026. OTO DIAL publishes its prices: Basic is $19.99/mo for 1 user with 1 US number, Super is $29.99/mo for 2 users and 2 concurrent lines, and extra US numbers are $3.99/mo.'),
  '/compare/zadarma': dialer('Zadarma',
    'Yes, if you want a simple US business phone with transcripts included. Zadarma is a VoIP provider with office plans, while OTO DIAL focuses on US and Canadian calling with a US number, unlimited US/Canada calling, free call recordings and free post-call transcripts.',
    `Zadarma lists Standard at $0/month, Office at $39/month and Corporation at $79/month. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
  '/compare/toky': dialer('Toky',
    'Yes, for small teams that want two users on one plan. Toky is a cloud phone system priced per agent, while OTO DIAL uses plan pricing with unlimited US/Canada calling, free call recordings and free post-call transcripts, and works from anywhere without a VPN.',
    `Toky lists Entrepreneur at US$25 monthly or US$20 per agent billed annually. OTO DIAL Basic is $19.99/mo for 1 user, and ${TWO_USERS}`),
};

// ---------- OTO Voice comparison pages ----------
const voiceSwitch = (name) => `Yes. You can create an OTO Voice agent from a ready-made template, such as dental front desk, receptionist and lead qualifier, real estate follow-up or outbound qualifier, and test it in the browser Test Lab before going live. Then point your calls to your OTO Voice number. If you want to keep ${name} running during the switch, you can test first and move over when you are ready.`;

const voice = (name, article, price) => [
  { q: `Is OTO Voice a good ${name} alternative?`, a: `Yes, if you want a ready-to-use AI receptionist and outbound calling app. OTO Voice answers inbound calls, qualifies leads, books appointments and runs outbound campaigns, with a browser Test Lab, templates, warm transfer and signed webhooks. ${article}` },
  { q: `Is OTO Voice cheaper than ${name}?`, a: price },
  { q: `Can I switch from ${name} to OTO Voice?`, a: voiceSwitch(name) },
  { q: `Does OTO Voice integrate with my CRM like ${name}?`, a: 'OTO Voice sends signed webhooks (HMAC SHA-256) for call events, so your CRM or workflow tools can receive call results, and it includes a HubSpot connector. Developers can also start outbound calls through the OTO Voice API. Check which integrations you rely on today before switching.' },
];

const VOICE_PAYG = 'OTO Voice pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices, and monthly plans start at $25/mo.';

export const VOICE_COMPARE_FAQ_EXTRA = {
  '/compare/retell-ai': voice('Retell AI', 'Retell AI is a developer platform priced by the minute across a range of configurations.',
    `Retell AI lists pay as you go at $0.07–$0.44/min for AI voice agents depending on configuration, with custom Enterprise pricing. ${VOICE_PAYG} Compare the configuration you would use on Retell AI with the OTO Voice voice type you need.`),
  '/compare/vapi': voice('Vapi', 'Vapi is a developer platform for building voice agents.',
    `Vapi charges a usage-based platform fee plus provider costs for the transcriber, model and voice, and lists Success Packages such as Core at $29/month. ${VOICE_PAYG} Add up the platform and provider costs for your Vapi setup before comparing.`),
  '/compare/bland-ai': voice('Bland AI', 'Bland AI is a platform for building AI phone agents.',
    `Bland AI lists Start at $0.14/min with no platform fee, and Build at $0.12/min plus a $299/month platform fee. ${VOICE_PAYG}`),
  '/compare/synthflow': voice('Synthflow', 'Synthflow is a platform for building AI voice agents.',
    `Synthflow lists Enterprise as a custom annual agreement, with no public per-minute pricing, so check the vendor site. ${VOICE_PAYG} OTO Voice publishes its prices, so you can estimate costs before you start.`),
  '/compare/air-ai': voice('Air.ai', 'As of Jan 2027, air.ai shows a defense readiness site rather than AI phone agent pricing.',
    `Air.ai pricing could not be verified, and as of Jan 2027 air.ai shows a defense readiness site rather than AI phone agent pricing. ${VOICE_PAYG}`),
  '/compare/polyai': voice('PolyAI', 'PolyAI builds AI voice assistants for customer service.',
    `PolyAI lists Essentials at $49/month, Plus at $199/month and Scale at $299/month per location, with custom Enterprise pricing. ${VOICE_PAYG} Compare included usage on each PolyAI plan with the minutes you expect to use.`),
  '/compare/smith-ai': voice('Smith.ai', 'Smith.ai offers an AI Receptionist alongside its human receptionist service.',
    `Smith.ai AI Receptionist is priced per call: Basic is $50/mo for 25 calls, Pro from $150/mo for 75 calls and Custom from $500/mo for 300 calls. OTO Voice is priced per minute: ${VOICE_PAYG} Your average call length decides which model costs less.`),
  '/compare/ruby-receptionists': voice('Ruby', 'Ruby is known for live human receptionists.',
    `Ruby offers live receptionist plans, and its receptionist minute prices could not be verified, so check the vendor site. ${VOICE_PAYG} An AI receptionist and a live receptionist also differ in how calls are handled, so compare the experience as well as price.`),
  '/compare/goodcall': voice('Goodcall', 'Goodcall is an AI phone agent for small businesses.',
    `Goodcall lists Starter at $79/month, Growth at $129/month and Scale at $299/month, with no per-minute charges. ${VOICE_PAYG} If you handle a high volume of calls, compare the flat Goodcall plans with your expected OTO Voice minutes.`),
  '/compare/my-ai-front-desk': voice('My AI Front Desk', 'My AI Front Desk is an AI receptionist for small businesses.',
    `My AI Front Desk lists Business-in-a-Box at $99/mo, or $79/mo billed annually. ${VOICE_PAYG} Compare what each plan includes for your expected call volume.`),
  '/compare/dialzara': voice('Dialzara', 'Dialzara is an AI receptionist service.',
    `Dialzara lists Business Lite at $29/month, Business Pro at $99/month and Business Plus at $199/month. ${VOICE_PAYG} Compare what each plan includes for your expected call volume.`),
  '/compare/rosie': voice('Rosie', 'Rosie is an AI answering service for small businesses.',
    `Rosie lists Professional at $49/month, Scale at $149 and Growth at $299. ${VOICE_PAYG} Compare what each plan includes for your expected call volume.`),
  '/compare/voiceflow': voice('Voiceflow', 'Voiceflow is a platform for building conversational AI agents.',
    `Voiceflow lists separate offers for agencies and businesses without public dollar prices, so check the vendor site. ${VOICE_PAYG} OTO Voice publishes its prices, so you can estimate costs before you start.`),
  '/compare/elevenlabs-agents': voice('ElevenLabs Agents', 'ElevenLabs Agents is a platform for building voice agents.',
    `ElevenLabs charges voice calls by call duration from subscription or pay-as-you-go credits, with LLM costs passed through separately; a per-minute dollar rate could not be verified. ${VOICE_PAYG}`),
  '/compare/lindy': voice('Lindy', 'Lindy is an AI assistant platform that includes phone agents.',
    `Lindy lists a free option with $50 in credits for 7 days, Team at $49.99/mo for 5,000 credits per user, and custom Enterprise pricing. ${VOICE_PAYG}`),
  '/compare/sierra': voice('Sierra', 'Sierra builds AI customer service agents for enterprises.',
    `No public Sierra pricing page was found, so check the vendor site. ${VOICE_PAYG} OTO Voice publishes its prices, so you can estimate costs before you start.`),
  '/compare/aircall-ai-voice-agent': voice('Aircall AI Voice Agent', 'Aircall offers an AI voice agent alongside its cloud phone system.',
    `Aircall AI Voice Agent pricing could not be verified, so check the vendor site. ${VOICE_PAYG} OTO Voice publishes its prices, so you can estimate costs before you start.`),
  '/compare/dialpad-ai': voice('Dialpad AI agents', 'Dialpad offers AI agents alongside its communications platform.',
    `Dialpad AI agents pricing could not be verified, so check the vendor site. ${VOICE_PAYG} OTO Voice publishes its prices, so you can estimate costs before you start.`),
  '/compare/bland-vapi-retell': [
    { q: 'What is the best alternative to Bland AI, Vapi and Retell AI?', a: 'It depends on whether you want to build or use a ready app. Bland AI, Vapi and Retell AI are platforms for building AI phone agents, while OTO Voice is a ready-to-use AI receptionist and outbound calling app with templates, a browser Test Lab, warm transfer and signed webhooks.' },
    { q: 'Can I switch to OTO Voice from Bland AI, Vapi or Retell AI?', a: voiceSwitch('your current platform') },
    { q: 'Does OTO Voice support webhooks and API calls like these platforms?', a: 'Yes. OTO Voice sends signed webhooks (HMAC SHA-256) for call events and lets developers start outbound calls through the API. You can also run outbound campaigns with a scheduler and calling windows, without building the voice stack yourself. Call results can be sent to your CRM or workflow tools, and the HubSpot connector is included.' },
    { q: 'How much does OTO Voice cost?', a: VOICE_PRICE },
  ],
  '/compare/ruby-smith-ai': [
    { q: 'What is a good alternative to Ruby or Smith.ai?', a: 'OTO Voice is an AI voice receptionist alternative that answers inbound calls 24/7, qualifies leads, books appointments and can warm transfer callers to your team. It is priced per minute, with pay as you go from $0.09/min and plans from $25/mo.' },
    { q: 'Can I switch from Ruby or Smith.ai to OTO Voice?', a: voiceSwitch('your current receptionist service') },
    { q: 'Can an AI receptionist transfer calls to a live person?', a: 'Yes. OTO Voice agents can warm transfer a caller to a person on your team when a human is needed, for example for urgent calls. You can review call logs with recordings and transcripts afterwards. This lets an AI receptionist handle routine calls while your team takes the ones that need a person.' },
    { q: 'How much does an AI receptionist cost compared with a live answering service?', a: VOICE_PRICE + ' Live receptionist services often price by the minute or by the call, so compare your expected call volume.' },
  ],
};

// ---------- Use-case pages ----------
export const USE_CASE_FAQ_EXTRA = {
  '/ai-receptionist-for-clinics': [
    { q: 'How much does an AI receptionist for a dental office cost?', a: VOICE_PRICE },
    { q: 'Can an AI receptionist answer patient calls after hours?', a: 'Yes. OTO Voice answers patient calls around the clock, including evenings and weekends. After hours, the agent captures the request and books or takes details for a callback, and it can warm transfer urgent callers to your team. The agent greets callers in your practice name and handles routine questions.' },
    { q: 'Can the AI confirm appointments and reduce no-shows?', a: 'Yes. The Appointment Confirmation & No-Show Rescue template confirms upcoming appointments and helps reschedule. You can review each call in the call logs, which include recordings, transcripts and QA review. The OtoDental template can also book appointments using live Google Calendar slots.' },
    { q: 'Is an AI receptionist suitable for handling patient information?', a: 'The Patient Access Line template includes HIPAA-minded guidance: verify identity before sharing details, give no medical advice, and direct emergencies to 911. Review your own privacy and compliance obligations before sharing patient information with any phone service. OTO Voice does not give medical advice.' },
  ],
  '/ai-receptionist-for-hvac': [
    { q: 'How much does an AI receptionist for an HVAC business cost?', a: VOICE_PRICE },
    { q: 'Can an AI answering service take calls while I am on a job?', a: 'Yes. When you are on a roof or under a sink, OTO Voice answers calls for your home service business, finds out what the customer needs, captures urgent issues and books an estimate or takes a callback number. Urgent callers can be warm transferred to you or your on-call tech.' },
    { q: 'Can OTO Voice send maintenance reminders to customers?', a: 'Yes. OTO Voice runs outbound campaigns with a scheduler and calling windows, which you can use for follow-ups such as seasonal maintenance reminders. Only call people who have agreed to be contacted, and follow the consent rules that apply to your business.' },
    { q: 'What happens when an outbound call is not answered?', a: 'OTO Voice can drop a voicemail on outbound calls when nobody answers, so the customer still hears from your business. Call results can be sent to your CRM through signed webhooks. You can review the outcome later in the call logs.' },
  ],
  '/ai-receptionist-for-real-estate': [
    { q: 'How much does an AI receptionist for real estate agents cost?', a: VOICE_PRICE },
    { q: 'Can an AI receptionist answer leads while I am showing a home?', a: 'Yes. When leads call while you are showing a home, the OTO Voice agent answers, captures what the caller is looking for and books a follow-up. It can also capture preferences such as bedrooms, budget and area before handing off.' },
    { q: 'Can OTO Voice qualify new real estate leads quickly?', a: 'Yes. The Speed-to-Lead Outbound Qualifier template calls new leads, confirms the property and need, and books on-site estimates or visits. Outbound campaigns include a scheduler and calling windows. Hot leads can be warm transferred to an agent on your team.' },
    { q: 'Can I review real estate calls afterwards?', a: 'Yes. OTO Voice call logs include recordings, transcripts and QA review, so you can check how leads were qualified. Call results can also be synced to HubSpot through the connector or to other systems through signed webhooks. This helps you see which follow-ups led to a showing or a callback.' },
  ],
};

// ---------- SEO landing pages ----------
const ANDROID = 'Yes. You can download the latest OTO DIAL Android APK from otodial.com/dialer and call from your phone with your US number. Google Play and App Store versions are coming soon. On iPhone, you can use OTO DIAL in the Safari browser.';
const RECORD = 'Yes. Call recordings and post-call transcripts are free on both Basic and Super. Recordings are kept on our servers for up to 12 hours, and you can turn on auto-download so every recording is saved to your device. Transcripts help you follow up accurately after each call.';

export const LANDING_FAQ_EXTRA = {
  '/us-number-pakistan': [
    { q: 'Can I receive calls from the US on my US number?', a: 'Yes. Your OTO DIAL US number receives inbound calls in the browser and the Android app, so US clients and candidates can call you back on the same number. Every call can be recorded and transcribed at no extra cost.' },
    { q: 'Can I send SMS from my US number in Pakistan?', a: 'SMS is included on Super, with 250 SMS segments per month for inbound and outbound texts. Basic does not include SMS. Both plans include unlimited calling to US and Canadian numbers, and your US number shows as the caller ID on outbound calls.' },
    { q: 'Is OTO DIAL good for call centers and agencies in Pakistan?', a: 'OTO DIAL suits small outbound teams such as recruiting agencies, appointment setters, real estate and dispatch teams. It keeps call history, contacts and notes together, and Super includes 2 users and 2 concurrent lines for $29.99/mo, with extra seats at $12/mo.' },
  ],
  '/us-number-india': [
    { q: 'How can I get a US phone number in India?', a: 'Sign up for OTO DIAL online from India, choose Basic ($19.99/mo) or Super ($29.99/mo), and pick your US number. Then call US and Canadian numbers from your browser or Android phone with a local US caller ID. No VPN is needed.' },
    { q: 'Can I get a virtual US number for business in India?', a: 'Yes. OTO DIAL is a US business phone system for Indian freelancers, BPOs, recruiters and sales teams. Every plan includes 1 US number, unlimited US/Canada calling, free call recordings and free post-call transcripts, and extra US numbers are $3.99/mo. Your US contacts can call you back on the same number.' },
    { q: 'Is there an Android app for calling the USA from India?', a: ANDROID },
    { q: 'How much does a US virtual number cost in India?', a: DIAL_PRICE },
  ],
  '/us-number-philippines': [
    { q: 'How can I get a US phone number in the Philippines?', a: 'Sign up for OTO DIAL online from the Philippines, choose a plan and pick your US number. Use it in the browser or download the Android APK. No VPN is needed; you only need an internet connection. Every plan includes 1 US number and unlimited US/Canada calling.' },
    { q: 'Can virtual assistants in the Philippines use a US number?', a: 'Yes. Virtual assistants, recruiters, support and sales teams in the Philippines can call US clients or candidates from a US number, so contacts see a familiar local caller ID and can call you back easily. Recordings and post-call transcripts are free.' },
    { q: 'Can two people use one US number account?', a: 'Yes. Super includes 2 users and 2 concurrent lines for $29.99/mo, with hold, a second line and call waiting in the web dialer. Extra seats are $12/mo each and add 1 user and 1 concurrent line. Call recordings and post-call transcripts are free on both plans.' },
    { q: 'How much does a US virtual number cost in the Philippines?', a: DIAL_PRICE },
  ],
  '/us-number-turkey': [
    { q: 'How can I get a US phone number in Türkiye?', a: 'Sign up for OTO DIAL online from Türkiye, choose Basic ($19.99/mo) or Super ($29.99/mo), and pick your US number. Then call US and Canadian numbers from Chrome, Edge or Safari, or from the Android app. No VPN is needed. Every plan includes 1 US number and unlimited US/Canada calling.' },
    { q: 'Can US contacts call me back on my US number?', a: 'Yes. Your OTO DIAL US number receives inbound calls, so US contacts can call you back at domestic rates. Outbound calls show your US number as the caller ID, which helps your calls get answered. Call recordings and post-call transcripts are free on both plans.' },
    { q: 'Are call recordings and transcripts included?', a: RECORD },
    { q: 'How much does a US virtual number cost in Türkiye?', a: DIAL_PRICE },
  ],
  '/us-number-without-vpn': [
    { q: 'How can I get a US phone number without a VPN?', a: 'Sign up for OTO DIAL from anywhere with an internet connection, choose a plan and pick your US number. OTO DIAL is built for global signup, so no VPN is needed to get or use your US number in the browser or on Android.' },
    { q: 'Why do some US number apps need a VPN?', a: 'Many US phone apps are limited by country, so teams outside the US often find consumer US number apps unavailable or restricted where they live. OTO DIAL is a business phone system you can sign up for from abroad, with a second line, shared contacts and call history.' },
    { q: 'Is a US number included?', a: 'Yes. Every OTO DIAL plan includes a US number and unlimited US/Canada calling, with a US caller ID and inbound calls on your US number. Extra US numbers are $3.99/mo each. Call recordings and post-call transcripts are free on both plans.' },
    { q: 'Which countries can use OTO DIAL without a VPN?', a: 'You can use OTO DIAL from anywhere with an internet connection. Recruiters, agencies and sales teams in Pakistan, India, the Philippines, Türkiye and elsewhere use it to call US businesses with a local US number. You only need an internet connection, in the browser or the Android app.' },
  ],
  '/call-usa-online': [
    { q: 'How can I call a US number online?', a: 'Sign up for OTO DIAL, open it in your browser or the Android app, and dial from the keypad. Your US number shows as the caller ID, and every call lands in one activity feed with contacts and notes. No desk phones or desktop downloads are needed.' },
    { q: 'Can I call US numbers online for free?', a: 'OTO DIAL is a paid business phone service, not a free calling site. Basic is $19.99/mo for 1 user and Super is $29.99/mo for 2 users and 2 concurrent lines, and both include a US number and unlimited calling to US and Canadian numbers.' },
    { q: 'Can I receive calls on my online US number?', a: 'Yes. OTO DIAL lets you receive inbound calls on your US number, so people you call can call you back. Call recordings and post-call transcripts are free on both plans, and calls to US and Canadian numbers are unlimited on both plans.' },
    { q: 'Is an online dialer good for cold calling?', a: 'Yes. Cold callers, appointment setters and recruiters use OTO DIAL to make outbound calls to US businesses and review transcripts afterwards. It is a manual click-and-dial business phone with a keypad, call history and contacts. Your US number shows as the caller ID, which helps US businesses recognize the call.' },
  ],
  '/virtual-us-number': [
    { q: 'How do I get a virtual US number?', a: 'Sign up at otodial.com, choose Basic ($19.99/mo) or Super ($29.99/mo), and pick your US number. You can then call and receive calls in the browser and on Android. You can sign up from outside the US, with no VPN needed.' },
    { q: 'Can I get a virtual US number without a SIM card?', a: 'Yes. A virtual US number works over the internet instead of a SIM card or landline, so you do not need a US SIM. With OTO DIAL it works in your browser and the Android app. Every plan includes 1 US number for outbound and inbound calls.' },
    { q: 'Can I get more than one virtual US number?', a: 'Yes. Every plan includes 1 US number, and extra US numbers are $3.99/mo each. You can also add teammates on Super: extra seats are $12/mo each and add 1 user and 1 concurrent line. This lets a small team use separate numbers for different purposes.' },
    { q: 'Can I text from a virtual US number?', a: 'SMS is included on Super, with 250 SMS segments per month, inbound and outbound. Basic does not include SMS. Both plans include unlimited US/Canada calling, free call recordings and free post-call transcripts. Your US number shows as the caller ID on outbound calls.' },
  ],
  '/us-number-for-recruiters': [
    { q: 'Why do recruiters use a US phone number?', a: 'Candidates are more likely to answer a local US number, and they can call you back on it. OTO DIAL shows your US number as the caller ID on outbound calls, receives inbound callbacks, and keeps contacts, notes and call history together.' },
    { q: 'Can a recruiting team share OTO DIAL?', a: 'Yes. Super includes 2 users and 2 concurrent lines for $29.99/mo, plus 250 SMS segments per month. Extra seats are $12/mo each and add 1 user and 1 concurrent line, so agencies can add recruiters as they grow. Free post-call transcripts help recruiters review candidate conversations afterwards.' },
    { q: 'Can overseas recruiters call US candidates without a VPN?', a: 'Yes. Recruiting teams in Pakistan, India, the Philippines, Türkiye and elsewhere can sign up without a VPN and call US candidates from the browser or Android, with unlimited calling to US and Canadian numbers. Candidates see a US caller ID and can call back on the same US number.' },
    { q: 'How much does a US number for recruiters cost?', a: DIAL_PRICE },
  ],
  '/cold-calling-dialer': [
    { q: 'Can I upload a lead list and schedule callbacks?', a: 'Yes. OTO DIAL has a Leads page on Basic and Super where you can import prospects from CSV, Excel (.xlsx) or a Google Sheets link, split them across your team, and schedule callbacks in each lead’s local time. Callbacks are grouped into Overdue, Due today and Upcoming, with in-app reminders.' },
    { q: 'What is a cold calling dialer?', a: 'A cold calling dialer is software that helps sales teams call prospects, usually from a business number, with call history and notes. OTO DIAL is a browser and Android dialer for cold callers and small sales teams, with your own US number, unlimited US/Canada calling, free recordings and free post-call transcripts.' },
    { q: 'How much does a cold calling dialer cost?', a: DIAL_PRICE + ' Both plans include unlimited US/Canada calling.' },
    { q: 'Can I review cold calls after they end?', a: 'Yes. Call recordings and post-call transcripts are free on both Basic and Super, so you can review conversations and improve your pitch. Recordings are kept on our servers for up to 12 hours, and auto-download saves them to your device.' },
    { q: 'Can I compare OTO DIAL with other sales dialers?', a: 'Yes. The comparison pages show detailed comparisons with Aircall, JustCall, Kixie, CloudTalk and other dialers, including pricing, users, recordings and transcripts. Start at otodial.com/compare. Each page lists pricing, features and sources from the vendor site. Competitor prices are shown as of Dec 2026 where they could be verified.' },
  ],
};

const norm = (s) => String(s || '').toLowerCase().replace(/[^a-z0-9]+/g, ' ').trim();

const GENERIC_Q = [
  /^can i use oto dial (from )?outside the us( without a vpn)?$/,
  /^does oto dial have an iphone app$/,
  /^is oto voice billed together with oto dial$/,
  /^can i test an agent before going live$/,
];
const isAltQ = (q) => /alternative/.test(norm(q)) && /^(is|what)/.test(norm(q));
const isPriceQ = (q) => /cheaper/.test(norm(q));

function merge(existing, extra, opts = {}) {
  let base = (existing || []).map((f) => (Array.isArray(f) ? { q: f[0], a: f[1] } : f));
  let add = [...(extra || [])];
  if (opts.compare) {
    // Drop near-duplicate "alternative" / "cheaper" questions when the page already answers them.
    if (base.some((f) => isAltQ(f.q))) add = add.filter((f) => !/^is oto (dial|voice) a good .* alternative\?$/.test(f.q.toLowerCase()));
    if (base.some((f) => isPriceQ(f.q))) add = add.filter((f) => !isPriceQ(f.q));
    // Keep each comparison page to 6 FAQs by dropping the generic (non page-specific) ones first.
    for (const g of GENERIC_Q) {
      if (base.length + add.length <= 6) break;
      base = base.filter((f) => !g.test(norm(f.q)));
    }
  }
  const seen = new Set(base.map((f) => norm(f.q)));
  const out = [...base];
  for (const f of add) {
    if (seen.has(norm(f.q))) continue;
    seen.add(norm(f.q));
    out.push(f);
  }
  return out;
}

/** Append researched FAQs to a page's existing FAQ list, skipping questions already present. */
export function withFaqExtras(path, existing = []) {
  const key = (path || '').replace(/\/+$/, '') || '/';
  const isCompare = Boolean(COMPARE_FAQ_EXTRA[key] || VOICE_COMPARE_FAQ_EXTRA[key]);
  const extra = COMPARE_FAQ_EXTRA[key] || VOICE_COMPARE_FAQ_EXTRA[key] || USE_CASE_FAQ_EXTRA[key] || LANDING_FAQ_EXTRA[key] || [];
  return merge(existing, extra, { compare: isCompare });
}

/** Append a list of researched FAQs (homepage, /dialer, /compare hub). */
export function appendExtras(existing, extra) {
  return merge(existing, extra);
}

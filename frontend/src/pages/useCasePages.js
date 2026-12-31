// OTO Voice use-case pages. Claims are limited to features that exist in OTO Voice.

import { withFaqExtras } from './faqContent';

const USE_CASES_BASE = [
  {
    path: '/ai-receptionist-for-clinics',
    navLabel: 'Clinics & dental',
    title: 'AI Receptionist for Clinics & Dental Offices | OTO Voice',
    description: 'An AI receptionist for dental and medical clinics: answer patient calls 24/7, book and confirm appointments, and transfer urgent calls to your staff. Start from the OtoDental template.',
    keywords: ['AI receptionist for clinics', 'dental AI receptionist', 'medical office answering service', 'dental appointment booking AI'],
    h1: 'AI receptionist for clinics and dental offices',
    intro: 'Front desks get busy, and calls after hours often go to voicemail. OTO Voice answers patient calls around the clock, handles routine questions, books or confirms appointments and warm transfers urgent callers to your team.',
    shot: 'agents', url: 'otodial.com/otovoice/agents', alt: 'OTO Voice agents builder with templates',
    pains: [
      ['Calls during busy hours', 'When staff are with patients, the agent can answer instead of sending callers to voicemail.'],
      ['After-hours calls', 'The agent answers evenings and weekends, captures the request and books or takes details for a callback.'],
      ['Appointment confirmations', 'The Appointment Confirmation & No-Show Rescue template confirms upcoming appointments and helps reschedule.'],
    ],
    features: [
      'OtoDental template: a dental front desk with dental FAQs, promotions and live Google Calendar slots.',
      'Patient Access Line template with HIPAA-minded guidance: verify identity before details, no medical advice, and direct emergencies to 911.',
      'Warm transfer to a staff member when a caller needs a person.',
      'Call logs with recordings, transcripts and QA review.',
      'Signed webhooks so call results can reach your CRM or workflow tools.',
    ],
    example: [
      ['Caller', 'Hi, I have a toothache and wanted to know if you can see me soon.'],
      ['Agent', 'I am sorry you are in pain. Are you an existing patient with us?'],
      ['Caller', 'Yes, I came in last year.'],
      ['Agent', 'Thank you. I can look for the next available appointment. Would a morning or afternoon visit suit you better?'],
    ],
    note: 'OTO Voice does not give medical advice. Configure your agent to direct emergencies to 911, and review your own privacy and compliance obligations before sharing patient information.',
    faq: [
      ['Can an AI receptionist book dental appointments?', 'Yes. The OtoDental template offers live Google Calendar slots, and the agent can confirm or reschedule appointments.'],
      ['What happens if a patient has an emergency?', 'Templates for healthcare instruct the agent to direct emergencies to 911. You can review and edit your agent\'s instructions.'],
      ['Can calls be transferred to staff?', 'Yes. OTO Voice supports warm transfer to a person on your team.'],
      ['How much does it cost?', 'Pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices. Plans start at $25/mo.'],
    ],
  },
  {
    path: '/ai-receptionist-for-hvac',
    navLabel: 'HVAC & home services',
    title: 'AI Receptionist for HVAC & Home Services | OTO Voice',
    description: 'An AI receptionist for HVAC and home service businesses: answer calls while you are on the job, capture urgent requests, book estimates and follow up with web leads.',
    keywords: ['AI receptionist for HVAC', 'HVAC answering service', 'home services AI receptionist', 'AI answering service for contractors'],
    h1: 'AI receptionist for HVAC and home services',
    intro: 'When you are on a roof or under a sink, you cannot always pick up. OTO Voice answers calls for your home service business, finds out what the customer needs, captures urgent issues and books an estimate or takes a callback number.',
    shot: 'campaigns', url: 'otodial.com/otovoice/campaigns', alt: 'OTO Voice campaigns page',
    pains: [
      ['Missed calls on the job', 'The agent answers when you cannot, and records the caller\'s details and request.'],
      ['Urgent no-heat or no-cool calls', 'The agent can ask about urgency and warm transfer urgent callers to you or your on-call tech.'],
      ['Slow follow-up on web leads', 'The Speed-to-Lead Outbound Qualifier template calls fresh web leads, qualifies timeline and budget, and books on-site estimates.'],
    ],
    features: [
      'Inbound Receptionist & Scheduler template: greeting, FAQ from your knowledge base, urgent warm transfers and Google Calendar booking.',
      'Speed-to-Lead Outbound Qualifier template for calling new web leads.',
      'Outbound campaigns with a scheduler and calling windows, for follow-ups such as seasonal maintenance reminders.',
      'Voicemail drop on outbound calls when nobody answers.',
      'Signed webhooks to send call results to your CRM.',
    ],
    example: [
      ['Caller', 'Hi, my AC stopped blowing cold air this afternoon.'],
      ['Agent', 'Sorry about that. Is the system completely off, or is it running but not cooling?'],
      ['Caller', 'It is running but blowing warm air.'],
      ['Agent', 'Thanks. I can take your address and preferred time so the team can schedule a visit. What is the best number to reach you?'],
    ],
    note: 'Only call people who have agreed to be contacted, and follow the telemarketing and consent rules that apply to your business.',
    faq: [
      ['Can OTO Voice book service visits?', 'Yes. Templates can book on Google Calendar, or the agent can capture the details for your team to schedule.'],
      ['Can urgent calls reach a person?', 'Yes. Agents can warm transfer a caller to you or your team.'],
      ['Can it call back new web leads?', 'Yes. You can start outbound calls from the API, and the Speed-to-Lead template is built for calling fresh web leads.'],
      ['How much does it cost?', 'Pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices. Plans start at $25/mo.'],
    ],
  },
  {
    path: '/ai-receptionist-for-real-estate',
    navLabel: 'Real estate',
    title: 'AI Receptionist for Real Estate Agents & Teams | OTO Voice',
    description: 'An AI receptionist for real estate: answer buyer and seller calls, qualify leads, follow up with older CRM leads and warm transfer hot leads to an agent.',
    keywords: ['AI receptionist for real estate', 'real estate AI answering service', 'real estate lead follow-up AI', 'real estate ISA AI'],
    h1: 'AI receptionist for real estate agents and teams',
    intro: 'Buyer and seller leads go cold quickly. OTO Voice answers incoming calls, qualifies new leads and follows up with older leads, then warm transfers the ones who are ready to talk to an agent.',
    shot: 'calls', url: 'otodial.com/otovoice/calls', alt: 'OTO Voice call logs with transcripts',
    pains: [
      ['Leads calling while you are showing a home', 'The agent answers, captures what the caller is looking for and books a follow-up.'],
      ['Old CRM leads', 'The Real Estate Buyer / Seller Follow-Up template re-engages older leads and checks 3–6 month buy or sell intent.'],
      ['Unqualified inquiries', 'The agent captures preferences such as bedrooms, budget and area before handing off.'],
    ],
    features: [
      'Real Estate Buyer / Seller Follow-Up template with qualification and warm transfer of hot leads.',
      'Speed-to-Lead Outbound Qualifier template that confirms property and need, then books on-site estimates or visits.',
      'Outbound campaigns with a scheduler and calling windows.',
      'HubSpot connector and signed webhooks for syncing call results.',
      'Call logs with recordings, transcripts and QA review.',
    ],
    example: [
      ['Caller', 'Hi, I saw your listing on Oak Street. Is it still available?'],
      ['Agent', 'Thanks for calling. I can help with that. Are you looking to buy in the next few months?'],
      ['Caller', 'Yes, we are hoping to move this spring.'],
      ['Agent', 'Great. Would you like to schedule a showing, or have an agent call you back?'],
    ],
    note: 'Only call people who have agreed to be contacted, and follow the telemarketing, consent and fair housing rules that apply to your business.',
    faq: [
      ['Can OTO Voice follow up with old leads?', 'Yes. The Real Estate Buyer / Seller Follow-Up template is built to re-engage older CRM leads and check buy or sell intent.'],
      ['Can hot leads be transferred to an agent?', 'Yes. OTO Voice supports warm transfer to a person.'],
      ['Does it connect to HubSpot?', 'Yes. OTO Voice includes a HubSpot connector, and can send signed webhooks to other systems.'],
      ['How much does it cost?', 'Pay as you go is $0.09/min for Standard voices and $0.12/min for Cartesia voices. Plans start at $25/mo.'],
    ],
  },
];

export const USE_CASES = USE_CASES_BASE.map((p) => ({ ...p, faq: withFaqExtras(p.path, p.faq) }));

export function getUseCase(pathname) {
  const p = (pathname || '').replace(/\/+$/, '');
  return USE_CASES.find((u) => u.path === p) || null;
}

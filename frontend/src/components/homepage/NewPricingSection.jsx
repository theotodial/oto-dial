import PrefetchLink from '../PrefetchLink';
import { billingPlanUrl } from '../../utils/billingPlanLink';

/** Homepage pricing: exactly Basic and Super, the two add-ons and wallet top-ups (transparent fair use). */
const PLANS = [
  {
    name: 'Basic',
    planName: 'Basic Plan',
    price: '19.99',
    description: 'For a solo caller who dials every day.',
    features: [
      '1 user · 1 active call',
      '1 US local number included',
      'Unlimited US/Canada calling — fair use 1,500 min/mo',
      '150 outbound calls/day · 1 call per second',
      'SMS from your wallet at $0.02/segment',
      'Call recording, transcripts & conference calling',
    ],
    popular: false,
  },
  {
    name: 'Super',
    planName: 'Super Plan',
    price: '29.99',
    description: 'For two callers sharing numbers, wallet and caps.',
    features: [
      '2 users · 2 active calls',
      '1 US local number included',
      'Unlimited US/Canada calling — fair use 2,500 min/mo',
      '300 outbound calls/day · 1 call per second per user',
      '250 SMS segments/mo included, then $0.02/segment',
      'Call recording, transcripts & conference calling',
    ],
    popular: true,
  },
];

const Check = () => (
  <svg className="mt-0.5 h-5 w-5 flex-shrink-0 text-indigo-600 dark:text-indigo-400" fill="none" stroke="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2.5} d="M5 13l4 4L19 7" />
  </svg>
);

function NewPricingSection() {
  return (
    <section id="pricing" className="scroll-mt-24 bg-white px-4 py-20 md:py-24 dark:bg-slate-900">
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto mb-12 max-w-2xl text-center">
          <p className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">Pricing</p>
          <h2 className="mb-4 text-3xl font-bold tracking-tight text-gray-900 md:text-4xl dark:text-white">Two plans. Unlimited calling, fair use.</h2>
          <p className="text-base text-gray-600 md:text-lg dark:text-gray-300">
            Call US and Canada without counting credits. Clear monthly fair-use limits, and a prepaid wallet only for extras.
          </p>
        </div>

        <div className="mx-auto grid max-w-4xl gap-6 md:grid-cols-2">
          {PLANS.map((plan) => (
            <div
              key={plan.name}
              className={`relative flex flex-col rounded-3xl border bg-white p-7 shadow-sm dark:bg-slate-900 ${
                plan.popular ? 'border-indigo-500 shadow-xl shadow-indigo-500/10 ring-1 ring-indigo-500/30' : 'border-gray-200 dark:border-slate-800'
              }`}
            >
              {plan.popular && (
                <span className="absolute -top-3 left-7 rounded-full bg-indigo-600 px-3 py-1 text-xs font-semibold text-white">Most popular</span>
              )}
              <h3 className="text-xl font-semibold text-gray-900 dark:text-white">{plan.name}</h3>
              <p className="mt-1 text-sm text-gray-500 dark:text-gray-400">{plan.description}</p>
              <div className="mb-6 mt-5 border-b border-gray-100 pb-6 dark:border-slate-800">
                <span className="text-5xl font-bold tracking-tight text-gray-900 dark:text-white">${plan.price}</span>
                <span className="ml-2 text-sm text-gray-500 dark:text-gray-400">/month</span>
                <p className="mt-2 text-xs text-gray-500">Billed monthly · cancel anytime</p>
              </div>
              <ul className="mb-8 flex-1 space-y-3.5">
                {plan.features.map((f) => (
                  <li key={f} className="flex gap-3 text-sm text-gray-700 dark:text-gray-300"><Check />{f}</li>
                ))}
              </ul>
              <PrefetchLink
                to={billingPlanUrl(plan.planName)}
                className={`block w-full rounded-xl px-6 py-3 text-center font-semibold transition-all duration-200 ${
                  plan.popular
                    ? 'bg-indigo-600 text-white shadow-lg shadow-indigo-500/20 hover:bg-indigo-700'
                    : 'bg-gray-100 text-gray-900 hover:bg-gray-200 dark:bg-slate-800 dark:text-white dark:hover:bg-slate-700'
                }`}
              >
                Get started with {plan.name}
              </PrefetchLink>
            </div>
          ))}
        </div>

        <div className="mx-auto mt-8 grid max-w-4xl gap-4 sm:grid-cols-3">
          {[
            ['Extra US local number', '$3.99/mo each', 'Billed monthly from your prepaid wallet.'],
            ['Extra team user + line', '$12/mo', 'Super only: +1 user, +1 active call, +1,000 min/mo, +150 calls/day.'],
            ['Prepaid wallet', 'Top up $10–$100', 'Pays for SMS, extra numbers and minutes over fair use ($0.015/min).'],
          ].map(([t, p, d]) => (
            <div key={t} className="rounded-2xl border border-gray-200 bg-gray-50 p-5 dark:border-slate-800 dark:bg-slate-800/50">
              <p className="text-sm font-semibold text-gray-900 dark:text-white">{t}</p>
              <p className="mt-1 text-sm font-semibold text-indigo-600 dark:text-indigo-400">{p}</p>
              <p className="mt-2 text-xs leading-relaxed text-gray-600 dark:text-gray-400">{d}</p>
            </div>
          ))}
        </div>
        <p className="mx-auto mt-6 max-w-3xl text-center text-xs leading-relaxed text-gray-500 dark:text-gray-400">
          Fair use: minutes are rounded up per connected call and reset after each monthly payment. Past the cap, calls continue at $0.015/min from your wallet; with an empty wallet, new outbound calls pause until you top up. Daily call limits reset at 00:00 UTC. Accounts where more than 15% of connected calls last 6 seconds or less may be reviewed.
        </p>
      </div>
    </section>
  );
}

export default NewPricingSection;

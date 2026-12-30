/** Homepage: how fair use, daily limits, SMS segments and the prepaid wallet work. */
const ITEMS = [
  ['Unlimited US/Canada, fair use', 'Basic includes 1,500 min/mo and Super 2,500 min/mo (+1,000 per extra seat). Minutes round up per connected call and reset after each monthly payment.'],
  ['Past the cap? Keep calling.', 'Extra minutes are $0.015/min from your prepaid wallet. We notify you at 80% and 100%. With an empty wallet, new outbound calls pause until you top up.'],
  ['Daily limits & pacing', 'Basic: 150 outbound calls/day, 1 active call. Super: 300/day, 2 active calls. 1 call per second per user. Limits reset at 00:00 UTC.'],
  ['SMS by segment', '160 characters per segment (70 with emoji/Unicode). Super includes 250 segments each cycle; after that, and on Basic, texts are $0.02/segment from the wallet.'],
];

export default function FairUseSection() {
  return (
    <section id="fair-use" className="scroll-mt-24 border-y border-indigo-100 bg-indigo-50/60 px-4 py-20 md:py-24 dark:border-slate-800 dark:bg-slate-950/40">
      <div className="mx-auto max-w-6xl">
        <div className="mx-auto mb-10 max-w-2xl text-center">
          <p className="mb-3 text-xs font-semibold uppercase tracking-[0.2em] text-indigo-600 dark:text-indigo-400">How billing works</p>
          <h2 className="mb-4 text-3xl font-bold tracking-tight text-gray-900 md:text-4xl dark:text-white">No credits to count. No surprise bills.</h2>
          <p className="text-base text-gray-600 md:text-lg dark:text-gray-300">Your plan covers your calling. A prepaid wallet you control covers the extras.</p>
        </div>
        <div className="grid gap-5 sm:grid-cols-2">
          {ITEMS.map(([t, d]) => (
            <div key={t} className="rounded-2xl border border-white bg-white p-6 shadow-sm dark:border-slate-800 dark:bg-slate-900">
              <h3 className="text-base font-semibold text-gray-900 dark:text-white">{t}</h3>
              <p className="mt-2 text-sm leading-relaxed text-gray-600 dark:text-gray-400">{d}</p>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

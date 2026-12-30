/** Homepage: unlimited calling, SMS segments and the prepaid wallet. */
const ITEMS = [
  ['Unlimited US/Canada calling', 'Both Basic and Super include unlimited calling to US and Canada numbers.'],
  ['Simple monthly pricing', 'One flat monthly price per plan. No credits to count and no per-minute charges for your calls.'],
  ['Users & lines', 'Basic: 1 user, 1 active call. Super: 1 US local number · 2 users / 2 concurrent lines. Add more on Super with the Extra Team User + Concurrent Line ($12/mo).'],
  ['SMS by segment', '160 characters per segment (70 with emoji/Unicode). Super includes 250 segments each cycle (sent and received); after that, texts are $0.02/segment from the wallet. SMS is not included on Basic.'],
];

export default function FairUseSection() {
  return (
    <section id="how-billing-works" className="scroll-mt-24 border-y border-indigo-100 bg-indigo-50/60 px-4 py-20 md:py-24 dark:border-slate-800 dark:bg-slate-950/40">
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

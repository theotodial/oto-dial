import { Lock, ChevronLeft, ChevronRight, RotateCw } from 'lucide-react';
import { cn } from '../../lib/utils';

/**
 * BrowserMockup — desktop browser chrome around a REAL screenshot of the OTO DIAL web app.
 * The address bar shows the original URL of the captured page (e.g. otodial.com/recents).
 * Container never uses fixed pixel widths: min-w-0 max-w-full overflow-x-clip.
 */
export function BrowserMockup({ src, srcDark, alt, url = 'otodial.com/recents', className, priority = false, width = 2000, height = 1250 }) {
  return (
    <div
      className={cn(
        'relative min-w-0 max-w-full overflow-x-clip rounded-2xl border shadow-[0_30px_80px_-30px_rgba(15,23,42,0.35)]',
        'border-slate-200/80 bg-white dark:border-white/10 dark:bg-[#111114] dark:shadow-[0_30px_90px_-30px_rgba(0,0,0,0.8)]',
        className
      )}
    >
      <div className="flex min-w-0 items-center gap-2 border-b border-slate-200/80 bg-[#F8FAFC] px-3 py-2 dark:border-white/10 dark:bg-[#0d0d10] sm:gap-3 sm:px-4 sm:py-2.5">
        <div className="flex shrink-0 items-center gap-1.5" aria-hidden>
          <span className="h-2.5 w-2.5 rounded-full bg-[#ff5f57]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#febc2e]" />
          <span className="h-2.5 w-2.5 rounded-full bg-[#28c840]" />
        </div>
        <div className="hidden shrink-0 items-center gap-1 text-slate-400 sm:flex" aria-hidden>
          <ChevronLeft className="h-4 w-4" />
          <ChevronRight className="h-4 w-4 opacity-50" />
          <RotateCw className="ml-1 h-3.5 w-3.5" />
        </div>
        <div className="flex min-w-0 flex-1 items-center justify-center">
          <div className="flex min-w-0 max-w-full items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1 text-[11px] text-slate-600 dark:border-white/10 dark:bg-[#16161a] dark:text-slate-300 sm:min-w-[260px] sm:text-xs">
            <Lock className="h-3 w-3 shrink-0 text-teal-600 dark:text-teal-400" aria-hidden />
            <span className="truncate tabular-nums">{url}</span>
          </div>
        </div>
        <div className="hidden w-[52px] shrink-0 sm:block" aria-hidden />
      </div>
      <div className="relative min-w-0 bg-white dark:bg-[#09090B]">
        <img
          src={src}
          alt={alt}
          width={width}
          height={height}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className={cn('block h-auto w-full max-w-full', srcDark && 'dark:hidden')}
        />
        {srcDark ? (
          <img
            src={srcDark}
            alt={alt}
            width={width}
            height={height}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            className="hidden h-auto w-full max-w-full dark:block"
          />
        ) : null}
      </div>
    </div>
  );
}

/**
 * PhoneMockup — Galaxy S Ultra–style Android frame (CSS only, no logos) around a REAL
 * screenshot of the OTO DIAL Android app (APK).
 *  - Squarish corners (~7% of width), flat titanium-grey frame, thin uniform bezels.
 *  - Small centered punch-hole camera that sits inside the screenshot's status bar.
 *  - Subtle side buttons on the right, soft shading and a glass reflection.
 *  - Screen aspect 19.5:9. The screenshot keeps its native aspect (w-full h-auto, never
 *    object-cover) and is top-aligned, so nothing is cropped; any remaining space at the
 *    bottom is letterboxed by a blurred, scaled copy of the same screenshot.
 *  - Width: w-full up to max-w-[300px], centered. No fixed pixel widths.
 */
export function PhoneMockup({ src, srcDark, alt, className, priority = false }) {
  const img = 'relative block h-auto w-full max-w-full select-none';
  const bg = 'absolute inset-0 h-full w-full scale-110 object-cover object-bottom blur-md';
  const load = priority ? 'eager' : 'lazy';
  return (
    <div className={cn('relative mx-auto w-full min-w-0 max-w-[300px]', className)}>
      {/* side buttons (right edge) */}
      <span aria-hidden className="absolute -right-[2px] top-[17%] h-[5.5%] w-[3px] rounded-r-[2px] bg-gradient-to-r from-[#8b8f98] to-[#c9ccd3] shadow-sm" />
      <span aria-hidden className="absolute -right-[2px] top-[25%] h-[10%] w-[3px] rounded-r-[2px] bg-gradient-to-r from-[#8b8f98] to-[#c9ccd3] shadow-sm" />
      {/* titanium frame */}
      <div
        className={cn(
          'relative w-full min-w-0 rounded-[8.5%/4%] p-[2.4%]',
          'bg-[linear-gradient(145deg,#d4d7dd_0%,#9a9ea7_18%,#e3e5ea_36%,#8d919a_58%,#c4c7ce_80%,#a3a7b0_100%)]',
          'shadow-[0_30px_60px_-24px_rgba(15,23,42,0.55),inset_0_0_0_1px_rgba(255,255,255,0.55),inset_0_0_0_2px_rgba(70,74,84,0.35)]',
          'dark:shadow-[0_34px_70px_-24px_rgba(0,0,0,0.9),inset_0_0_0_1px_rgba(255,255,255,0.35),inset_0_0_0_2px_rgba(40,42,50,0.6)]'
        )}
      >
        {/* black bezel + screen, 19.5:9 */}
        <div className="relative w-full min-w-0 rounded-[6.6%/3.1%] bg-[#050507] p-[1.6%] shadow-[inset_0_0_0_1px_rgba(0,0,0,0.9)]">
          <div className="relative aspect-[9/19.5] w-full min-w-0 overflow-hidden rounded-[5.4%/2.5%] bg-[#f0f1f7] dark:bg-[#0b0d1a]">
            {/* letterbox fill: blurred copy of the same screenshot */}
            <img src={src} alt="" aria-hidden width={645} height={1314} loading={load} decoding="async" className={cn(bg, srcDark && 'dark:hidden')} />
            {srcDark ? <img src={srcDark} alt="" aria-hidden width={645} height={1314} loading={load} decoding="async" className={cn(bg, 'hidden dark:block')} /> : null}
            {/* real screenshot at native aspect, top aligned */}
            <img src={src} alt={alt} width={645} height={1314} loading={load} decoding="async" className={cn(img, srcDark && 'dark:hidden')} />
            {srcDark ? <img src={srcDark} alt={alt} width={645} height={1314} loading={load} decoding="async" className={cn(img, 'hidden dark:block')} /> : null}
            {/* punch-hole camera */}
            <span aria-hidden className="absolute left-1/2 top-[1.15%] z-10 aspect-square w-[3.4%] -translate-x-1/2 rounded-full bg-[#05060a] shadow-[0_0_0_1.5px_rgba(255,255,255,0.10),inset_0_0_2px_rgba(90,120,200,0.55)]" />
            {/* glass reflection */}
            <span aria-hidden className="pointer-events-none absolute inset-0 z-10 bg-[linear-gradient(118deg,rgba(255,255,255,0.16)_0%,rgba(255,255,255,0.05)_22%,rgba(255,255,255,0)_40%,rgba(255,255,255,0)_100%)]" />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * PhoneCarousel — on mobile (<768px) shows ONE phone at a time in a swipeable,
 * scroll-snapping row with dots; from md up it lays the phones out in a grid.
 */
export function PhoneCarousel({ children, className, desktopClassName = 'md:grid-cols-2' }) {
  const items = Array.isArray(children) ? children.filter(Boolean) : [children];
  return (
    <div className={cn('min-w-0', className)}>
      <div
        className={cn(
          'flex w-full min-w-0 snap-x snap-mandatory gap-4 overflow-x-auto overscroll-x-contain pb-2 [-ms-overflow-style:none] [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
          'md:grid md:gap-6 md:overflow-visible md:pb-0',
          desktopClassName
        )}
      >
        {items.map((child, i) => (
          <div key={i} className="flex w-full min-w-0 shrink-0 basis-full snap-center justify-center md:basis-auto md:shrink">
            {child}
          </div>
        ))}
      </div>
      {items.length > 1 ? (
        <div className="mt-3 flex items-center justify-center gap-1.5 md:hidden" aria-hidden>
          {items.map((_, i) => (
            <span key={i} className={cn('h-1.5 rounded-full', i === 0 ? 'w-4 bg-teal-500' : 'w-1.5 bg-slate-300 dark:bg-white/20')} />
          ))}
          <span className="ml-2 text-[11px] font-medium text-slate-400">Swipe</span>
        </div>
      ) : null}
    </div>
  );
}

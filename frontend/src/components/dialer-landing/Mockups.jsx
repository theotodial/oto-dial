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
 * PhoneMockup — phone frame around a REAL screenshot of the OTO DIAL Android app (APK).
 * Stacks vertically below lg; sized w-full max-w-[320px] mx-auto aspect-[9/19].
 */
export function PhoneMockup({ src, srcDark, alt, className, priority = false }) {
  return (
    <div
      className={cn(
        'relative mx-auto aspect-[9/19] w-full min-w-0 max-w-[320px] overflow-x-clip rounded-[2.4rem] border-[6px] p-0',
        'border-slate-900 bg-slate-900 shadow-[0_30px_70px_-25px_rgba(15,23,42,0.55)]',
        'dark:border-[#1f1f24] dark:bg-[#1f1f24] dark:shadow-[0_30px_80px_-25px_rgba(0,0,0,0.9)]',
        className
      )}
    >
      <div className="pointer-events-none absolute left-1/2 top-2 z-10 h-4 w-20 -translate-x-1/2 rounded-full bg-slate-900 dark:bg-[#1f1f24]" aria-hidden />
      <div className="h-full w-full overflow-hidden rounded-[2rem] bg-white dark:bg-[#09090B]">
        <img
          src={src}
          alt={alt}
          width={720}
          height={1447}
          loading={priority ? 'eager' : 'lazy'}
          decoding="async"
          className={cn('block h-full w-full object-cover object-top', srcDark && 'dark:hidden')}
        />
        {srcDark ? (
          <img
            src={srcDark}
            alt={alt}
            width={720}
            height={1447}
            loading={priority ? 'eager' : 'lazy'}
            decoding="async"
            className="hidden h-full w-full object-cover object-top dark:block"
          />
        ) : null}
      </div>
    </div>
  );
}

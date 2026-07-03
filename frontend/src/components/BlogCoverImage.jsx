import { useMemo, useState } from 'react';
import {
  buildBlogImageFallbacks,
  resolveBlogImageUrl,
} from '../utils/blogImageUrl';

export default function BlogCoverImage({
  src,
  alt = '',
  className = 'w-full h-auto object-contain bg-gray-100 dark:bg-slate-900/50',
  category = '',
}) {
  const fallbacks = useMemo(() => {
    const resolved = resolveBlogImageUrl(src);
    const candidates = buildBlogImageFallbacks(resolved || src);
    return Array.from(new Set(candidates.filter(Boolean)));
  }, [src]);

  const [fallbackIndex, setFallbackIndex] = useState(0);
  const [failed, setFailed] = useState(fallbacks.length === 0);
  const currentSrc = fallbacks[fallbackIndex] || '';

  const handleError = () => {
    const nextIndex = fallbackIndex + 1;
    if (nextIndex < fallbacks.length) {
      setFallbackIndex(nextIndex);
      return;
    }
    setFailed(true);
  };

  if (failed || !currentSrc) {
    return (
      <div
        className={`${className} min-h-32 flex items-center justify-center bg-gradient-to-br from-indigo-500/20 via-violet-500/15 to-slate-200 dark:to-slate-800 px-4`}
        aria-hidden="true"
      >
        <div className="text-center">
          {category && (
            <p className="text-[10px] uppercase tracking-wider font-semibold text-indigo-600 dark:text-indigo-300 mb-1">
              {category}
            </p>
          )}
          <p className="text-sm font-medium text-gray-600 dark:text-gray-300 line-clamp-2">{alt}</p>
        </div>
      </div>
    );
  }

  return (
    <img
      src={currentSrc}
      alt={alt}
      className={className}
      loading="lazy"
      onError={handleError}
    />
  );
}

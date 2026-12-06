import { initialsFor } from '../../utils/phoneFormat';
import { UserIcon } from './icons';

const PALETTE = [
  'from-indigo-500 to-violet-600',
  'from-emerald-500 to-teal-600',
  'from-sky-500 to-blue-600',
  'from-rose-500 to-pink-600',
  'from-amber-500 to-orange-600',
  'from-fuchsia-500 to-purple-600',
];

export function avatarGradient(seed) {
  const s = String(seed || '');
  let h = 0;
  for (let i = 0; i < s.length; i += 1) h = (h * 31 + s.charCodeAt(i)) >>> 0;
  return PALETTE[h % PALETTE.length];
}

/** Round avatar: initials for named contacts, person glyph for bare numbers. */
export default function CallerAvatar({ name, number, size = 'w-11 h-11', textSize = 'text-sm', className = '' }) {
  const initials = initialsFor(name);
  return (
    <div
      className={`${size} rounded-full bg-gradient-to-br ${avatarGradient(name || number)} flex items-center justify-center text-white font-semibold ${textSize} flex-shrink-0 select-none ${className}`}
      aria-hidden="true"
    >
      {initials || <UserIcon className="w-1/2 h-1/2 opacity-90" />}
    </div>
  );
}

import { BadgeCheck } from 'lucide-react';

function userInitials(u) {
  if (!u) return 'U';
  const f = u.firstName?.trim()?.[0];
  const l = u.lastName?.trim()?.[0];
  if (f && l) return `${f}${l}`.toUpperCase();
  if (f) return f.toUpperCase();
  const name = u.name?.trim();
  if (name) {
    const parts = name.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) return `${parts[0][0]}${parts[1][0]}`.toUpperCase();
    return parts[0][0].toUpperCase();
  }
  const email = u.email || '';
  return email.charAt(0).toUpperCase() || 'U';
}

export function isUserIdentityVerified(user) {
  if (!user) return false;
  if (user.isIdentityVerified === true) return true;
  const status =
    user.identityVerificationStatus ||
    user.identityVerification?.status ||
    '';
  return status === 'approved';
}

const SIZE_CLASSES = {
  sm: { box: 'h-10 w-10', text: 'text-xs', badge: 'h-4 w-4 -bottom-0.5 -right-0.5', icon: 'w-2.5 h-2.5' },
  md: { box: 'h-16 w-16', text: 'text-lg', badge: 'h-5 w-5 -bottom-0.5 -right-0.5', icon: 'w-3 h-3' },
  lg: { box: 'h-24 w-24', text: 'text-2xl', badge: 'h-6 w-6 bottom-0 right-0', icon: 'w-3.5 h-3.5' },
};

export default function UserAvatar({
  user,
  profilePicture,
  size = 'sm',
  showVerifiedBadge = true,
  variant = 'sidebar',
  ringClassName,
  className = '',
}) {
  const dims = SIZE_CLASSES[size] || SIZE_CLASSES.sm;
  const src = profilePicture || user?.profilePicture || null;
  const verified = showVerifiedBadge && isUserIdentityVerified(user);
  const isProfile = variant === 'profile';
  const boxTone = isProfile
    ? 'bg-indigo-500 text-white'
    : 'bg-white/20 text-white';
  const ring =
    ringClassName ||
    (isProfile ? 'ring-4 ring-indigo-500' : 'ring-1 ring-white/35');
  const verifiedRing = isProfile ? 'ring-white dark:ring-slate-800' : 'ring-indigo-600 dark:ring-slate-900';

  return (
    <div className={`relative inline-flex shrink-0 ${className}`}>
      <div
        className={`${dims.box} overflow-hidden rounded-full shadow-sm ${boxTone} ${ring} flex items-center justify-center`}
      >
        {src ? (
          <img src={src} alt="" className="h-full w-full object-cover object-center" />
        ) : (
          <span className={`font-bold leading-none drop-shadow-sm ${dims.text}`}>
            {userInitials(user)}
          </span>
        )}
      </div>
      {verified && (
        <span
          className={`absolute ${dims.badge} flex items-center justify-center rounded-full bg-sky-500 text-white ring-2 ${verifiedRing}`}
          title="Verified account"
          aria-label="Verified account"
        >
          <BadgeCheck className={dims.icon} strokeWidth={2.5} />
        </span>
      )}
    </div>
  );
}

/** Stroke icons for the dialer / call surfaces (24px grid, currentColor). */
const I = ({ className = 'w-6 h-6', strokeWidth = 2, children, fill = 'none' }) => (
  <svg className={className} fill={fill} stroke="currentColor" strokeWidth={strokeWidth} strokeLinecap="round" strokeLinejoin="round" viewBox="0 0 24 24" aria-hidden="true">
    {children}
  </svg>
);

export const PhoneGlyph = ({ className = 'w-6 h-6' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M6.62 10.79a15.05 15.05 0 006.59 6.59l2.2-2.2a1 1 0 011.02-.24 11.4 11.4 0 003.57.57 1 1 0 011 1V20a1 1 0 01-1 1A17 17 0 013 4a1 1 0 011-1h3.5a1 1 0 011 1c0 1.25.2 2.45.57 3.57a1 1 0 01-.25 1.02l-2.2 2.2z" />
  </svg>
);
export const HangupGlyph = ({ className = 'w-7 h-7' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    <path d="M12 9c-1.6 0-3.15.25-4.6.72v3.1a1 1 0 01-.56.9 11.5 11.5 0 00-2.66 1.85 1 1 0 01-1.41-.02L.29 13.07a1 1 0 010-1.41C3.34 8.77 7.46 7 12 7s8.66 1.77 11.71 4.66a1 1 0 010 1.41l-2.48 2.48a1 1 0 01-1.41.02 11.27 11.27 0 00-2.67-1.85 1 1 0 01-.56-.9v-3.1A15 15 0 0012 9z" />
  </svg>
);
export const MicIcon = (p) => (
  <I {...p}><rect x="9" y="2" width="6" height="12" rx="3" /><path d="M5 10a7 7 0 0014 0M12 17v4M8 21h8" /></I>
);
export const MicOffIcon = (p) => (
  <I {...p}><path d="M3 3l18 18M9 9v1a3 3 0 005.12 2.12M15 9.34V5a3 3 0 00-5.94-.6" /><path d="M17 16.95A7 7 0 015 10M19 10a7 7 0 01-.11 1.23M12 17v4M8 21h8" /></I>
);
export const PauseIcon = (p) => (
  <I {...p}><circle cx="12" cy="12" r="9" /><path d="M10 9v6M14 9v6" /></I>
);
export const PlayIcon = (p) => (
  <I {...p}><circle cx="12" cy="12" r="9" /><path d="M10 8.5l5 3.5-5 3.5z" /></I>
);
export const KeypadIcon = ({ className = 'w-6 h-6' }) => (
  <svg className={className} fill="currentColor" viewBox="0 0 24 24" aria-hidden="true">
    {[5, 12, 19].flatMap((y) => [5, 12, 19].map((x) => <circle key={`${x}-${y}`} cx={x} cy={y - 1} r="1.7" />))}
    <circle cx="12" cy="22" r="1.5" />
  </svg>
);
export const SpeakerIcon = (p) => (
  <I {...p}><path d="M11 5L6 9H3v6h3l5 4V5z" /><path d="M15.5 8.5a5 5 0 010 7M18.5 5.5a9 9 0 010 13" /></I>
);
export const HeadsetIcon = (p) => (
  <I {...p}><path d="M4 14v-2a8 8 0 0116 0v2" /><rect x="3" y="14" width="4" height="6" rx="1.5" /><rect x="17" y="14" width="4" height="6" rx="1.5" /></I>
);
export const ChevronDownIcon = (p) => (<I {...p}><path d="M6 9l6 6 6-6" /></I>);
export const BackspaceIcon = (p) => (
  <I {...p}><path d="M21 5H9l-6 7 6 7h12a1 1 0 001-1V6a1 1 0 00-1-1z" /><path d="M17 9l-5 6M12 9l5 6" /></I>
);
export const MessageIcon = (p) => (
  <I {...p}><path d="M21 12a8 8 0 01-11.6 7.14L4 20l1.1-4.4A8 8 0 1121 12z" /></I>
);
export const UserPlusIcon = (p) => (
  <I {...p}><circle cx="9" cy="8" r="4" /><path d="M2 21a7 7 0 0114 0M19 8v6M16 11h6" /></I>
);
export const UserIcon = (p) => (<I {...p}><circle cx="12" cy="8" r="4" /><path d="M4 21a8 8 0 0116 0" /></I>);
export const CheckIcon = (p) => (<I {...p}><path d="M5 12l5 5 9-10" /></I>);
export const XIcon = (p) => (<I {...p}><path d="M6 6l12 12M18 6L6 18" /></I>);
export const ArrowLeftIcon = (p) => (<I {...p}><path d="M15 18l-6-6 6-6" /></I>);
export const BoltIcon = (p) => (<I {...p}><path d="M13 2L4 14h7l-1 8 9-12h-7l1-8z" /></I>);
export const AlertIcon = (p) => (<I {...p}><path d="M12 9v4M12 17h.01" /><path d="M10.3 3.9L2.4 18a2 2 0 001.7 3h15.8a2 2 0 001.7-3L13.7 3.9a2 2 0 00-3.4 0z" /></I>);
export const ContactsIcon = (p) => (
  <I {...p}><rect x="4" y="3" width="16" height="18" rx="2" /><circle cx="12" cy="10" r="3" /><path d="M8 17a4 4 0 018 0" /></I>
);

export function RecordIcon({ className = 'w-5 h-5' } = {}) {
  return (
    <svg className={className} viewBox="0 0 24 24" fill="currentColor" aria-hidden="true">
      <circle cx="12" cy="12" r="6" />
    </svg>
  );
}

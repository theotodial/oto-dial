/**
 * Internal links to prerendered public pages use the trailing-slash URL that nginx serves
 * (the no-slash form 301-redirects). App routes such as /login or /recents are left unchanged.
 */
const SLASHED = /^\/(dialer|compare|blog|free-us-virtual-number|us-number-[a-z-]+|call-usa-online|virtual-us-number|us-number-for-recruiters|cold-calling-dialer|dialer-for-insurance-agents|ai-receptionist-for-[a-z-]+|us-phone-number-for-freelancers|us-number-for-remote-workers|call-us-clients-from-abroad|us-number-while-traveling|skype-replacement|solutions|about|privacy|terms|contact|signup)(\/[^?#]*)?$/;

export function canonicalPath(to) {
  if (typeof to !== 'string' || !to.startsWith('/')) return to;
  const m = to.match(/^([^?#]*)(.*)$/);
  let path = m[1];
  const rest = m[2] || '';
  if (path.length > 1 && path.endsWith('/')) return to;
  if (!SLASHED.test(path)) return to;
  return path + '/' + rest;
}

export default canonicalPath;

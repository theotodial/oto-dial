/** Tiny className combiner (clsx-style) used by the OTO DIAL marketing pages. */
export function cn(...inputs) {
  const out = [];
  const walk = (v) => {
    if (!v) return;
    if (typeof v === 'string' || typeof v === 'number') out.push(String(v));
    else if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === 'object') Object.keys(v).forEach((k) => v[k] && out.push(k));
  };
  inputs.forEach(walk);
  return out.join(' ');
}

export default cn;

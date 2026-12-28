import dns from "node:dns/promises";
import net from "node:net";

// Outbound-URL guard for anything the server fetches on a user's behalf (KB URLs, webhooks, CSV sheets,
// custom LLM base URLs). Blocks loopback, private, link-local, CGNAT, multicast, metadata and IPv6
// local/mapped ranges after DNS resolution, and re-checks every redirect hop.
const BLOCK = new net.BlockList();
for (const [a, p] of [
  ["0.0.0.0", 8], ["10.0.0.0", 8], ["100.64.0.0", 10], ["127.0.0.0", 8], ["169.254.0.0", 16],
  ["172.16.0.0", 12], ["192.0.0.0", 24], ["192.0.2.0", 24], ["192.168.0.0", 16], ["198.18.0.0", 15],
  ["198.51.100.0", 24], ["203.0.113.0", 24], ["224.0.0.0", 4], ["240.0.0.0", 4],
]) BLOCK.addSubnet(a, p, "ipv4");
for (const [a, p] of [["::", 128], ["::1", 128], ["fc00::", 7], ["fe80::", 10], ["ff00::", 8], ["64:ff9b::", 96], ["2001:db8::", 32]]) {
  BLOCK.addSubnet(a, p, "ipv6");
}

export function isBlockedIp(ip) {
  const s = String(ip || "").replace(/^\[|\]$/g, "");
  const fam = net.isIP(s);
  if (!fam) return true;
  if (fam === 6) {
    const mapped = s.toLowerCase().match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
    if (mapped) return BLOCK.check(mapped[1], "ipv4");
    if (/^::ffff:/i.test(s)) return true; // hex-form mapped addresses
    return BLOCK.check(s, "ipv6");
  }
  return BLOCK.check(s, "ipv4");
}

export class UnsafeUrlError extends Error {
  constructor(msg = "Unsafe or invalid URL") { super(msg); this.code = "unsafe_url"; }
}

// Synchronous shape check (no DNS): protocol, no credentials, no literal private IPs, sane port.
export function checkUrlShape(rawUrl, { allowHttp = true } = {}) {
  let u;
  try { u = new URL(String(rawUrl || "").trim()); } catch { return null; }
  if (u.protocol !== "https:" && !(allowHttp && u.protocol === "http:")) return null;
  if (u.username || u.password) return null;
  const host = u.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (!host || host === "localhost" || host.endsWith(".localhost") || host.endsWith(".local") || host.endsWith(".internal")) return null;
  if (net.isIP(host) && isBlockedIp(host)) return null;
  // Numeric-only hosts (decimal/hex/octal IPv4 forms like 2130706433 or 0x7f.1) are never legitimate here.
  if (!net.isIP(host) && /^(0x[0-9a-f]+|\d+)(\.(0x[0-9a-f]+|\d+)){0,3}$/i.test(host)) return null;
  if (u.port && !["80", "443", "8080", "8443"].includes(u.port) && Number(u.port) < 1024) return null;
  return u;
}

export async function assertPublicUrl(rawUrl, { lookup = dns.lookup, allowHttp = true } = {}) {
  const u = checkUrlShape(rawUrl, { allowHttp });
  if (!u) throw new UnsafeUrlError();
  const host = u.hostname.replace(/^\[|\]$/g, "");
  if (net.isIP(host)) return u;
  let addrs;
  try {
    addrs = await lookup(host, { all: true, verbatim: true });
  } catch {
    throw new UnsafeUrlError("Could not resolve host");
  }
  const list = Array.isArray(addrs) ? addrs : [addrs];
  if (!list.length || list.some((a) => isBlockedIp(a?.address ?? a))) throw new UnsafeUrlError();
  return u;
}

// fetch() that validates the target and every redirect hop (max 3).
export async function safeFetch(rawUrl, init = {}, { fetchImpl = globalThis.fetch, lookup, maxRedirects = 3, allowHttp = true } = {}) {
  let url = String(rawUrl);
  // Injected fetch implementations (tests) get the shape check only; real fetches also resolve DNS.
  const resolveDns = fetchImpl === globalThis.fetch || Boolean(lookup);
  for (let hop = 0; hop <= maxRedirects; hop += 1) {
    if (resolveDns) await assertPublicUrl(url, { lookup, allowHttp });
    else if (!checkUrlShape(url, { allowHttp })) throw new UnsafeUrlError();
    const res = await fetchImpl(url, { ...init, redirect: "manual" });
    if (res.status >= 300 && res.status < 400 && res.headers?.get?.("location")) {
      url = new URL(res.headers.get("location"), url).toString();
      continue;
    }
    return res;
  }
  throw new UnsafeUrlError("Too many redirects");
}

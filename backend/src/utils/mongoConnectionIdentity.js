/**
 * Safe Mongo connection identity for operator diagnostics.
 * Never returns credentials or full connection strings.
 */

/**
 * @param {string} [uri]
 * @returns {{
 *   configured: boolean,
 *   scheme: "mongodb"|"mongodb+srv"|"unknown"|null,
 *   hostRedacted: string|null,
 *   databaseName: string|null,
 *   replicaSet: string|null,
 *   looksLocal: boolean,
 *   sourceHint: string|null,
 * }}
 */
export function describeMongoUriIdentity(uri, sourceHint = null) {
  const raw = String(uri || "").trim();
  if (!raw) {
    return {
      configured: false,
      scheme: null,
      hostRedacted: null,
      databaseName: null,
      replicaSet: null,
      looksLocal: false,
      sourceHint: sourceHint || null,
    };
  }

  let scheme = "unknown";
  if (raw.startsWith("mongodb+srv://")) scheme = "mongodb+srv";
  else if (raw.startsWith("mongodb://")) scheme = "mongodb";

  let host = null;
  let databaseName = null;
  let replicaSet = null;
  try {
    // URL parser needs a dummy protocol it understands; mongodb+srv works in WHATWG URL.
    const normalized = raw.replace(/^mongodb\+srv:\/\//, "https://").replace(
      /^mongodb:\/\//,
      "http://"
    );
    const u = new URL(normalized);
    host = u.hostname || null;
    const pathDb = (u.pathname || "").replace(/^\//, "").split("/")[0];
    databaseName = pathDb ? decodeURIComponent(pathDb) : null;
    replicaSet =
      u.searchParams.get("replicaSet") ||
      u.searchParams.get("replicaset") ||
      null;
  } catch {
    const hostMatch = raw.match(/@([^/?]+)/) || raw.match(/:\/\/([^/?]+)/);
    host = hostMatch ? hostMatch[1].split(",")[0] : null;
    const dbMatch = raw.match(/\/([^/?]+)(\?|$)/);
    databaseName = dbMatch ? dbMatch[1] : null;
    const rsMatch = raw.match(/[?&]replicaSet=([^&]+)/i);
    replicaSet = rsMatch ? decodeURIComponent(rsMatch[1]) : null;
  }

  const looksLocal = Boolean(
    host &&
      (/^localhost$/i.test(host) ||
        /^127\./.test(host) ||
        /^\[::1\]$/.test(host) ||
        host === "::1")
  );

  let hostRedacted = null;
  if (host) {
    // Keep enough for operators to confirm Atlas vs local without leaking internals.
    if (looksLocal) hostRedacted = host;
    else if (host.includes(".")) {
      const parts = host.split(".");
      const tail = parts.slice(-2).join(".");
      hostRedacted = `***.${tail}`;
    } else {
      hostRedacted = host.length <= 4 ? "***" : `${host.slice(0, 2)}…`;
    }
  }

  return {
    configured: true,
    scheme,
    hostRedacted,
    databaseName: databaseName || null,
    replicaSet: replicaSet ? String(replicaSet) : null,
    looksLocal,
    sourceHint: sourceHint || null,
  };
}

/**
 * Compare two URIs by safe identity (not secret equality).
 */
export function mongoIdentitiesMatch(a, b) {
  if (!a?.configured || !b?.configured) return false;
  return (
    a.scheme === b.scheme &&
    a.hostRedacted === b.hostRedacted &&
    a.databaseName === b.databaseName
  );
}

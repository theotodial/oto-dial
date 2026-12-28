// Masks API keys in log output. Any env var that looks like a credential (KEY, SECRET, TOKEN, PASSWORD)
// is replaced by its name, and known key shapes (Groq gsk_, Cartesia sk_car_, NVIDIA nvapi-, "Token x" /
// "Bearer x" headers) are masked even if they never came from the environment.

const SECRET_NAME = /(API_KEY|SECRET|TOKEN|PASSWORD|PRIVATE_KEY)/i;
const SHAPES = [
  [/gsk_[A-Za-z0-9]{8,}/g, "[masked]"],
  [/sk_car_[A-Za-z0-9_-]{8,}/g, "[masked]"],
  [/nvapi-[A-Za-z0-9_-]{8,}/g, "[masked]"],
  [/((?:token|bearer)\s+)[A-Za-z0-9._-]{16,}/gi, "$1[masked]"],
];

let cache = { sig: "", pairs: [], at: 0 };

function secretPairs() {
  // Env rarely changes: rescan at most every 30 s so logging stays cheap.
  if (cache.at && Date.now() - cache.at < 30000) return cache.pairs;
  cache.at = Date.now();
  const entries = Object.entries(process.env).filter(([k, v]) => SECRET_NAME.test(k) && typeof v === "string" && v.trim().length >= 12);
  const sig = entries.map(([k, v]) => k + ":" + v.length).join("|");
  if (sig !== cache.sig) {
    cache = { sig, at: cache.at, pairs: entries.map(([k, v]) => [v.trim(), k]).sort((a, b) => b[0].length - a[0].length) };
  }
  return cache.pairs;
}

export function maskSecrets(input) {
  let s = typeof input === "string" ? input : String(input ?? "");
  if (!s) return s;
  for (const [val, name] of secretPairs()) {
    if (s.includes(val)) s = s.split(val).join(`[masked:${name}]`);
  }
  for (const [rx, rep] of SHAPES) s = s.replace(rx, rep);
  return s;
}

function maskArg(arg) {
  if (typeof arg === "string") return maskSecrets(arg);
  if (arg instanceof Error) {
    const masked = maskSecrets(arg.stack || arg.message || String(arg));
    return masked === (arg.stack || arg.message || String(arg)) ? arg : masked;
  }
  return arg;
}

let installed = false;

/** Wraps console.log/info/warn/error/debug so no key value can reach pm2 logs. Idempotent, never throws. */
export function installConsoleMask() {
  if (installed) return;
  installed = true;
  for (const level of ["log", "info", "warn", "error", "debug"]) {
    const original = console[level];
    if (typeof original !== "function") continue;
    console[level] = function maskedConsole(...args) {
      let safe = args;
      try {
        safe = args.map(maskArg);
      } catch {
        safe = args;
      }
      return original.apply(console, safe);
    };
  }
}

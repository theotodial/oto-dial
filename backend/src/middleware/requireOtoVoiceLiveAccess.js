import OtoVoiceWallet from "../models/otovoice/OtoVoiceWallet.js";
import { hasOtoVoiceLiveAccess, otoVoiceLockPayload } from "../services/productAccessService.js";

const TEST_LAB_PREFIXES = [
  "/test/",
  "/engine/",
  "/voices",
  "/wallet",
  "/overview",
  "/status",
  "/agents",
  "/integrations",
  "/calls",
  "/billing",
];

export function isOtoVoiceTestLabPath(req) {
  const path = String(req.path || "");
  if (path.startsWith("/test/")) return true;
  if (path === "/engine/offer" || path === "/engine/ice" || path === "/engine/status") return true;
  if (path === "/voices/preview") return true;
  return false;
}

export function isOtoVoiceAlwaysOpenPath(req) {
  const path = String(req.path || "");
  if (isOtoVoiceTestLabPath(req)) return true;
  if (path === "/overview" || path === "/status" || path === "/wallet" || path === "/voices") return true;
  if (path.startsWith("/billing")) return true;
  if (req.method === "GET") return true;
  return TEST_LAB_PREFIXES.some((p) => path === p || path.startsWith(p + "/")) && req.method === "GET";
}

/** Live OTO Voice mutations (numbers, campaigns, publish) require a Voice plan or Voice wallet. Test Lab stays free. */
export default async function requireOtoVoiceLiveAccess(req, res, next) {
  try {
    if (isOtoVoiceTestLabPath(req)) return next();
    const wallet = await OtoVoiceWallet.findOne({ userId: req.userId }).lean();
    if (hasOtoVoiceLiveAccess(wallet)) return next();
    return res.status(402).json(otoVoiceLockPayload(wallet));
  } catch (err) {
    return res.status(500).json({ error: "otovoice_access_check_failed" });
  }
}

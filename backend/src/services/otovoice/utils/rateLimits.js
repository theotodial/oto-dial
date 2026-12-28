import { createRateLimiter } from "../../../middleware/simpleRateLimit.js";

// Per-user limits for the expensive OTO Voice endpoints (LLM, TTS, PSTN, KB ingestion).
const perUser = (max, windowMs = 60_000, message = "Too many requests, please slow down.") =>
  createRateLimiter({ windowMs, max, message, keyGenerator: (req) => "ov:" + String(req.userId || req.ip || "anon") });

export const otovoiceLimits = {
  chat: perUser(60),
  preview: perUser(30),
  phone: perUser(6, 60_000, "Too many test calls. Wait a minute and try again."),
  ingest: perUser(20),
  publicApi: createRateLimiter({
    windowMs: 60_000,
    max: 30,
    message: "Rate limit exceeded",
    keyGenerator: (req) => "ovk:" + String(req.headers["x-otovoice-api-key"] || req.headers.authorization || req.ip || "anon").slice(-24),
  }),
};

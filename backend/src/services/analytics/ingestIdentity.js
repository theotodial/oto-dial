/**
 * RT-042 — Analytics ingest identity binding.
 * Never trust client-supplied userId unless it matches a verified Bearer JWT.
 */
import jwt from "jsonwebtoken";
import mongoose from "mongoose";
import {
  ANALYTICS_EVENTS,
  CALL_EVENTS,
  REVENUE_EVENTS,
  SIGNUP_EVENTS,
  SUBSCRIPTION_EVENTS,
} from "../../constants/analyticsEvents.js";

export const CLIENT_CONVERSION_EVENTS = new Set([
  ...SIGNUP_EVENTS,
  ...REVENUE_EVENTS,
  ...SUBSCRIPTION_EVENTS,
  ...CALL_EVENTS,
  ANALYTICS_EVENTS.SMS_SENT,
  ANALYTICS_EVENTS.ADMIN_LOGIN,
  ANALYTICS_EVENTS.PAYMENT_FAILED,
  ANALYTICS_EVENTS.NUMBER_PROVISION_FAILED,
  ANALYTICS_EVENTS.NUMBER_PURCHASED,
]);

function isValidObjectId(value) {
  return value && mongoose.Types.ObjectId.isValid(String(value));
}

/**
 * Resolve authenticated user id from Authorization Bearer (optional).
 * Does not throw — returns null on missing/invalid token.
 */
export function resolveOptionalBearerUserId(req, { jwtSecret = process.env.JWT_SECRET } = {}) {
  const header = req?.headers?.authorization || req?.headers?.Authorization;
  if (!header || typeof header !== "string" || !header.startsWith("Bearer ")) {
    return null;
  }
  const token = header.slice(7).trim();
  if (!token || !jwtSecret) return null;
  try {
    const decoded = jwt.verify(token, jwtSecret);
    if (!decoded?.userId || !isValidObjectId(decoded.userId)) return null;
    return String(decoded.userId);
  } catch {
    return null;
  }
}

/**
 * Trusted ingest user id: JWT only. Client payload.userId is never authoritative.
 * If payload claims a different user than the JWT, ignore (do not attribute).
 */
export function resolveIngestUserId(req, payload = {}) {
  const authed = resolveOptionalBearerUserId(req);
  if (!authed) return null;
  const claimed = isValidObjectId(payload?.userId) ? String(payload.userId) : null;
  if (claimed && claimed !== authed) {
    return null;
  }
  return authed;
}

/**
 * Whether conversion / live privileged side effects may run for this event name.
 * Requires authenticated ingest identity.
 */
export function allowClientConversionSideEffects(eventName, authedUserId) {
  if (!authedUserId) return false;
  const name = String(eventName || "");
  if (!CLIENT_CONVERSION_EVENTS.has(name)) return true;
  // Authenticated clients may emit UX lifecycle events; revenue should still
  // prefer server paths — still require auth so anonymous cannot spoof.
  return true;
}

export function shouldApplyConversionSideEffect(eventName, authedUserId) {
  if (!authedUserId) return false;
  return CLIENT_CONVERSION_EVENTS.has(String(eventName || ""));
}

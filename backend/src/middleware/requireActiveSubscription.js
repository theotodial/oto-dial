import {
  isCallsApiRequest,
  logMiddlewareBlock,
  logMiddlewareEnter,
  logMiddlewarePass,
} from "../utils/callsApiMiddlewareAudit.js";
import { hasPaidDialerAccess } from "../utils/paidEntitlement.js";

function hasSubscriptionRecord(sub) {
  return Boolean(sub && (sub.id != null || sub._id != null));
}

/** Usage is allowed only when the loaded subscription is paid and active. */
export default function requireActiveSubscription(req, res, next) {
  if (isCallsApiRequest(req)) {
    logMiddlewareEnter("requireActiveSubscription", req);
  }
  if (!hasSubscriptionRecord(req.subscription)) {
    console.warn("[CALL FLOW] requireActiveSubscription BLOCK (no subscription row)", {
      path: req.originalUrl || req.path,
      userId: req.userId ? String(req.userId) : null,
    });
    const body = {
      success: false,
      error: "No subscription found",
    };
    logMiddlewareBlock("requireActiveSubscription", req, {
      status: 403,
      reason: "no_subscription_row",
      body,
    });
    return res.status(403).json(body);
  }

  if (!hasPaidDialerAccess(req.subscription)) {
    const body = {
      success: false,
      error: "Payment is required before this account can use the dialer.",
      code: "SUBSCRIPTION_UNPAID",
      status: req.subscription.status || null,
    };
    logMiddlewareBlock("requireActiveSubscription", req, {
      status: 402,
      reason: "subscription_unpaid",
      body,
    });
    return res.status(402).json(body);
  }

  logMiddlewarePass("requireActiveSubscription", req);
  next();
}

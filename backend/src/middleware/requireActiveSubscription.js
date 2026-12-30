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
  if (!hasSubscriptionRecord(req.subscription) || !hasPaidDialerAccess(req.subscription)) {
    const body = {
      success: false,
      error: "OTO DIAL and OTO Voice are billed separately. Subscribe or top up to activate this product.",
      code: "DIALER_PLAN_REQUIRED",
      product: "otodial",
      status: req.subscription?.status || null,
    };
    if (!hasSubscriptionRecord(req.subscription)) {
      console.warn("[CALL FLOW] requireActiveSubscription BLOCK (no paid dialer plan)", {
        path: req.originalUrl || req.path,
        userId: req.userId ? String(req.userId) : null,
      });
    }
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

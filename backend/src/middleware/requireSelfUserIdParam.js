import mongoose from "mongoose";

/**
 * H7: self-only ownership for routes that take `:userId`.
 * Admins do not bypass — debug cross-user access belongs on /api/admin, not here.
 *
 * Must run after authenticateUser (expects req.userId).
 * Rejects before any downstream DB/service work when mounted first on the route.
 */
export function isValidMongoUserId(value) {
  if (value == null) return false;
  const s = String(value).trim();
  if (!s || s.length !== 24) return false;
  if (!mongoose.isValidObjectId(s)) return false;
  // Reject false positives from mongoose's loose isValidObjectId (e.g. 12-char strings).
  try {
    return String(new mongoose.Types.ObjectId(s)) === s;
  } catch {
    return false;
  }
}

export function requireSelfUserIdParam(req, res, next) {
  if (!req.userId) {
    return res.status(401).json({ success: false, error: "Unauthorized" });
  }

  const requested = req.params?.userId;
  if (requested == null || String(requested).trim() === "") {
    return res.status(400).json({ success: false, error: "userId is required" });
  }

  if (!isValidMongoUserId(requested)) {
    return res.status(400).json({ success: false, error: "invalid_user_id" });
  }

  if (String(requested) !== String(req.userId)) {
    return res.status(403).json({
      success: false,
      error: "Forbidden",
    });
  }

  // Defense in depth: handlers must use the authenticated identity, not the path param.
  req.authorizedUserId = String(req.userId);
  return next();
}

export default requireSelfUserIdParam;

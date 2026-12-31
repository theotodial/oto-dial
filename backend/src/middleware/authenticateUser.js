import jwt from "jsonwebtoken";
import User from "../models/User.js";
import {
  cacheKeys,
  getCachedJson,
  setCachedJson,
} from "../services/cache.service.js";
import {
  isCallsApiRequest,
  logMiddlewareBlock,
  logMiddlewareEnter,
  logMiddlewarePass,
} from "../utils/callsApiMiddlewareAudit.js";

const USER_CACHE_TTL_SECONDS = 300;
const USER_SELECT =
  "-password -sessions -__v -subscriptionActive -currentSubscriptionLimits -minutesUsed -smsUsed -plan";

async function fetchFreshUserById(userId) {
  const user = await User.findById(userId)
    .select(USER_SELECT)
    .maxTimeMS(200)
    .lean();
  if (user) {
    await setCachedJson(cacheKeys.userProfile(userId), user, USER_CACHE_TTL_SECONDS);
  }
  return user;
}

async function getCachedUserById(userId) {
  const key = cacheKeys.userProfile(userId);
  const cached = await getCachedJson(key);
  if (cached) {
    if (cached.status) {
      return cached;
    }
    console.warn("[auth] Cached user missing status, reloading from DB:", String(userId));
  }

  return fetchFreshUserById(userId);
}

// OTO DIAL team members: dialer requests act on the account owner's account (numbers, wallet, caps,
// calls, inbox). Profile/auth and every OTO Voice route stay on the member's own user.
const TEAM_SHARED_PREFIXES = [
  "/api/app/",
  "/api/dialer/",
  "/api/dialer-plan/",
  "/api/numbers/",
  "/api/calls/",
  "/api/sms/",
  "/api/messages/",
  "/api/contacts/",
  "/api/leads/",
  "/api/recordings/",
  "/api/webrtc/",
  "/api/conference/",
  "/api/usage/",
  "/api/subscription/",
  "/api/wallet/",
  "/api/stripe/",
];
// Account-level money/plan actions a member may never take (GETs stay readable).
const TEAM_OWNER_ONLY_WRITE_PREFIXES = ["/api/subscription/", "/api/stripe/", "/api/wallet/", "/api/numbers/"];
const TEAM_NUMBER_WRITE_ALLOWED = []; // members can't buy/release/configure numbers

function requestPath(req) {
  const p = String(req.originalUrl || req.url || "").split("?")[0];
  return p.endsWith("/") ? p : p + "/";
}

export function isTeamSharedPath(path) {
  return TEAM_SHARED_PREFIXES.some((pre) => path.startsWith(pre));
}

async function applyTeamMembership(req, res, user) {
  if (!(user && user.teamRole === "member" && user.accountOwnerId)) return true;
  const path = requestPath(req);
  req.actorUserId = String(user._id);
  req.actorUser = user;
  req.teamMember = true;
  if (!isTeamSharedPath(path)) return true;
  const { resolveMemberAccess } = await import("../services/dialerTeamService.js");
  const access = await resolveMemberAccess(user);
  if (!access.ok) {
    // Members keep their own login; only the shared account is closed to them.
    if (path.startsWith("/api/app/")) return true;
    res.status(403).json({ success: false, code: access.code, error: access.error });
    return false;
  }
  const method = String(req.method || "GET").toUpperCase();
  if (method !== "GET" && method !== "HEAD" && TEAM_OWNER_ONLY_WRITE_PREFIXES.some((pre) => path.startsWith(pre)) && !TEAM_NUMBER_WRITE_ALLOWED.some((pre) => path.startsWith(pre))) {
    res.status(403).json({ success: false, code: "OWNER_ONLY", error: "Only the account owner can change the plan, billing or numbers." });
    return false;
  }
  const owner = await getCachedUserById(access.ownerId);
  if (!owner || owner.status !== "active") {
    res.status(403).json({ success: false, code: "TEAM_OWNER_INACTIVE", error: "The team account is not active." });
    return false;
  }
  req.userId = String(owner._id);
  req.user = owner;
  req.teamOwnerId = String(owner._id);
  return true;
}

const authenticateUser = async (req, res, next) => {
  if (isCallsApiRequest(req)) {
    logMiddlewareEnter("authenticateUser", req);
  }

  const authHeader = req.headers.authorization;

  // Fail fast if no auth header
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    const body = { error: "Unauthorized" };
    logMiddlewareBlock("authenticateUser", req, {
      status: 401,
      reason: "missing_or_invalid_authorization_header",
      body,
    });
    return res.status(401).json(body);
  }

  const token = authHeader.split(" ")[1];

  try {
    const decoded = jwt.verify(token, process.env.JWT_SECRET);
    req.userId = decoded.userId;
    const user = await getCachedUserById(req.userId);

    if (!user) {
      console.warn("[auth] User not found for token userId:", String(req.userId));
      const body = { error: "User not found" };
      logMiddlewareBlock("authenticateUser", req, {
        status: 401,
        reason: "user_not_found_for_token",
        body,
      });
      return res.status(401).json(body);
    }

    if (user.status !== "active") {
      console.warn("[auth] User blocked by status check:", {
        userId: String(req.userId),
        status: user.status ?? null,
      });
      const body = { error: "User is suspended or banned" };
      logMiddlewareBlock("authenticateUser", req, {
        status: 403,
        reason: `user_status_${String(user.status || "unknown")}`,
        body,
      });
      return res.status(403).json(body);
    }

    console.log("[auth] AUTH USER:", {
      userId: String(req.userId),
      userStatus: user.status,
      email: user.email,
    });
    req.user = user;

    if (user.teamRole === "member" && user.accountOwnerId) {
      const proceed = await applyTeamMembership(req, res, user);
      if (!proceed) return;
    }

    logMiddlewarePass("authenticateUser", req);
    next();
  } catch (err) {
    // Only log actual errors, not expired tokens (common case)
    if (err.name !== 'TokenExpiredError' && err.name !== 'JsonWebTokenError') {
      console.error("Auth middleware error:", err.message);
    }
    const body = { error: "Unauthorized" };
    logMiddlewareBlock("authenticateUser", req, {
      status: 401,
      reason: err?.name === "TokenExpiredError" ? "token_expired" : err?.name === "JsonWebTokenError" ? "token_invalid" : "jwt_verify_failed",
      body,
    });
    return res.status(401).json(body);
  }
};

export default authenticateUser;

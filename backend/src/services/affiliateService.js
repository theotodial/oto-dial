import crypto from "crypto";
import Affiliate from "../models/Affiliate.js";
import AffiliateReferral from "../models/AffiliateReferral.js";
import Plan from "../models/Plan.js";
import {
  AFFILIATE_UNLIMITED_LIMITS,
  AFFILIATE_UNLIMITED_PLAN_NAME,
  AFFILIATE_UNLIMITED_PLAN_TYPE,
  AFFILIATE_UNLIMITED_STRIPE_PRICE_ID
} from "../constants/affiliatePlan.js";

export function generateAffiliateCode(prefix = "AFF") {
  const raw = crypto.randomBytes(4).toString("hex").toUpperCase();
  return `${prefix}${raw}`;
}

export function resolveFrontendUrl(req) {
  const configuredUrl = (process.env.FRONTEND_URL || process.env.APP_URL || "").trim();
  if (configuredUrl) {
    return configuredUrl.replace(/\/+$/, "");
  }

  const originHeader = req.get("origin");
  if (originHeader && /^https?:\/\//i.test(originHeader)) {
    return originHeader.replace(/\/+$/, "");
  }

  const host = req.get("host");
  if (host) {
    return `${req.protocol}://${host}`;
  }

  return "http://localhost:5173";
}

export function buildOAuthState(payload = {}) {
  try {
    return Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
  } catch {
    return null;
  }
}

export function parseOAuthState(rawState = "") {
  if (!rawState) {
    return {};
  }

  try {
    const decoded = Buffer.from(String(rawState), "base64url").toString("utf8");
    const parsed = JSON.parse(decoded);
    return parsed && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

/**
 * The Affiliate Unlimited plan is retired (OTO DIAL sells Basic and Super only). Returns the
 * existing doc if it is somehow still present, otherwise null; it is never re-created.
 */
export async function ensureAffiliateUnlimitedPlan() {
  return Plan.findOne({
    $or: [
      { type: AFFILIATE_UNLIMITED_PLAN_TYPE },
      { stripePriceId: AFFILIATE_UNLIMITED_STRIPE_PRICE_ID },
      { name: new RegExp(`^${AFFILIATE_UNLIMITED_PLAN_NAME}$`, "i") }
    ]
  });
}

export function buildAffiliateReferralLink(req, affiliateCode) {
  const frontend = resolveFrontendUrl(req);
  return `${frontend}/signup?ref=${encodeURIComponent(affiliateCode)}`;
}

export async function attachAffiliateReferralToUser({
  user,
  affiliateCode,
  source = "register"
}) {
  if (!user || !affiliateCode) {
    return { attached: false, reason: "missing_user_or_code" };
  }

  const normalizedCode = String(affiliateCode).trim().toUpperCase();
  if (!normalizedCode) {
    return { attached: false, reason: "empty_code" };
  }

  const affiliate = await Affiliate.findOne({
    affiliateCode: normalizedCode,
    status: "approved"
  });

  if (!affiliate) {
    return { attached: false, reason: "affiliate_not_found_or_not_approved" };
  }

  // Do not override an existing referral owner.
  if (user.referredByAffiliate && String(user.referredByAffiliate) !== String(affiliate._id)) {
    return { attached: false, reason: "already_referred_by_other_affiliate" };
  }

  user.referredByAffiliate = affiliate._id;
  user.referredByAffiliateCode = normalizedCode;
  user.affiliateReferredAt = user.affiliateReferredAt || new Date();
  await user.save();

  await AffiliateReferral.updateOne(
    { userId: user._id },
    {
      $setOnInsert: {
        affiliateId: affiliate._id,
        userId: user._id,
        userEmail: user.email || null,
        referralCode: normalizedCode,
        source,
        status: "signed_up"
      }
    },
    { upsert: true }
  );

  return {
    attached: true,
    affiliateId: affiliate._id,
    affiliateCode: normalizedCode
  };
}

export async function markAffiliateReferralPaid({
  userId,
  subscriptionId = null
}) {
  if (!userId) {
    return { updated: false };
  }

  const result = await AffiliateReferral.updateOne(
    { userId },
    {
      $set: {
        status: "paid",
        convertedAt: new Date(),
        latestSubscriptionId: subscriptionId || null
      }
    }
  );

  return {
    updated: result.modifiedCount > 0
  };
}

export default {
  attachAffiliateReferralToUser,
  buildAffiliateReferralLink,
  buildOAuthState,
  ensureAffiliateUnlimitedPlan,
  generateAffiliateCode,
  markAffiliateReferralPaid,
  parseOAuthState,
  resolveFrontendUrl
};

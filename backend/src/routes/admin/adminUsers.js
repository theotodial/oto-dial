import express from "express";
import bcrypt from "bcryptjs";
import authenticateUser from "../../middleware/authenticateUser.js";
import User from "../../models/User.js";
import Subscription from "../../models/Subscription.js";
import PhoneNumber from "../../models/PhoneNumber.js";
import Call from "../../models/Call.js";
import SMS from "../../models/SMS.js";
import TelnyxCost from "../../models/TelnyxCost.js";
import CustomPackage from "../../models/CustomPackage.js";
import CreditLedger from "../../models/CreditLedger.js";
import DialerWallet from "../../models/DialerWallet.js";
import OtoVoiceWallet from "../../models/otovoice/OtoVoiceWallet.js";
import { millsToUsd } from "../../config/dialerPlans.js";
import { getActiveAddonAmounts } from "../../services/subscriptionAddonCreditService.js";
import { getLatestSubscriptionCreditSnapshot } from "../../services/creditLedgerService.js";
import {
  clearAdminUsersCache,
  readAdminUsersCache,
  writeAdminUsersCache,
} from "../../services/adminUsersCacheService.js";
import {
  applyCustomPackageToSubscription,
  getActiveCustomPackage,
} from "../../services/customPackageService.js";
import {
  buildPublicSubscriptionState,
  loadUserSubscription,
} from "../../services/subscriptionService.js";
import { normalizeFeatures } from "../../utils/userFeatures.js";

const router = express.Router();

function escapeRegex(value = "") {
  return String(value).replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildAdminUserListQuery(search = "") {
  const trimmed = String(search || "").trim();
  if (!trimmed) return {};
  if (/^[0-9a-fA-F]{24}$/.test(trimmed)) {
    return { _id: trimmed };
  }
  if (/^[0-9a-fA-F]{6,23}$/.test(trimmed)) {
    return { _id: { $regex: new RegExp(`${escapeRegex(trimmed)}$`, "i") } };
  }
  const contains = new RegExp(escapeRegex(trimmed), "i");
  return {
    $or: [
      { email: contains },
      { name: contains },
      { firstName: contains },
      { lastName: contains },
    ],
  };
}

function buildAdminUserSort(sort = "createdAt", order = "desc") {
  const dir = String(order || "desc").toLowerCase() === "asc" ? 1 : -1;
  const key = String(sort || "createdAt").toLowerCase();
  if (key === "email") return { email: dir, createdAt: -1 };
  if (key === "credits") return { "subscription.remainingCredits": dir, createdAt: -1 };
  if (key === "used") return { "subscription.totalCreditsUsed": dir, createdAt: -1 };
  if (key === "status") return { status: dir, createdAt: -1 };
  return { createdAt: dir };
}

function buildAdminUserFilterMatch(filter = "all") {
  const normalized = String(filter || "all").trim().toLowerCase();
  const billingActiveStatuses = [
    "active",
    "trialing",
    "pending_activation",
    "past_due",
  ];

  if (normalized === "active") {
    return {
      $or: [
        {
          subscription: { $ne: null },
          "subscription.status": { $in: billingActiveStatuses },
        },
        { customPackage: { $ne: null } },
      ],
    };
  }

  if (normalized === "paid_stripe") {
    return {
      "latestPaidStripeInvoice.0": { $exists: true },
    };
  }

  if (normalized === "paid_unactivated") {
    return {
      "latestPaidStripeInvoice.0": { $exists: true },
      customPackage: null,
      $nor: [
        {
          subscription: { $ne: null },
          "subscription.status": { $in: billingActiveStatuses },
        },
      ],
    };
  }

  if (normalized === "no_subscription") {
    return {
      subscription: null,
      customPackage: null,
      status: { $nin: ["suspended", "banned"] },
    };
  }

  if (normalized === "blocked") {
    return {
      status: { $in: ["suspended", "banned"] },
    };
  }

  return null;
}

function buildUsageSummary(subscription) {
  if (!subscription) return null;
  const addonCredits = getActiveAddonAmounts(subscription);
  return {
    loadedSmsTotal: addonCredits.smsTotal,
    loadedSmsActive: addonCredits.smsActive,
    loadedSmsExpiry: addonCredits.smsExpiry,
    loadedMinutesTotal: addonCredits.minutesTotal,
    loadedMinutesActive: addonCredits.minutesActive,
    loadedMinutesExpiry: addonCredits.minutesExpiry,
    monthlySmsUsed: Number(subscription.smsUsed ?? subscription.usage?.smsUsed ?? 0),
    monthlyMinutesUsed:
      Number(
        subscription.minutesUsed ??
          Number(subscription.usage?.minutesUsed || 0) / 60
      ),
    dailySmsUsed: Number(subscription.dailySmsUsed || 0),
    dailyMinutesUsed: Number(subscription.dailyMinutesUsed || 0) / 60,
    monthlySmsLimit:
      subscription.monthlySmsLimit ?? subscription.smsLimit ?? subscription.limits?.smsTotal ?? null,
    monthlyMinutesLimit:
      subscription.monthlyMinutesLimit ?? subscription.minutesLimit ?? subscription.limits?.minutesTotal ?? null,
    dailySmsLimit: subscription.dailySmsLimit ?? null,
    dailyMinutesLimit: subscription.dailyMinutesLimit ?? null,
  };
}

function buildSubscriptionFromLookup(subscription, customPackage) {
  if (!subscription && !customPackage) {
    return null;
  }

  return buildPublicSubscriptionState(
    applyCustomPackageToSubscription(
      subscription
        ? {
            _id: subscription._id,
            id: subscription._id,
            active:
              subscription.status === "active" ||
              subscription.status === "trialing" ||
              subscription.status === "pending_activation" ||
              subscription.status === "past_due",
            status: subscription.status,
            planName: subscription.planName || subscription.planKey || "Active Plan",
            planType: subscription.planType || null,
            displayUnlimited: Boolean(subscription.displayUnlimited),
            isUnlimited: Boolean(subscription.displayUnlimited),
            telecomCredits: Number(subscription.telecomCredits || 0),
            remainingCredits: Number(subscription.remainingCredits || 0),
            reservedCredits: Number(subscription.reservedCredits || 0),
            totalCreditsUsed: Number(subscription.totalCreditsUsed || 0),
            lifetimeCreditsPurchased: Number(subscription.lifetimeCreditsPurchased || 0),
            minutesRemaining: Math.max(
              0,
              Number(subscription.limits?.minutesTotal || 0) -
                Number(subscription.usage?.minutesUsed || 0) / 60
            ),
            smsRemaining: Math.max(
              0,
              Number(subscription.limits?.smsTotal || 0) -
                Number(subscription.usage?.smsUsed || 0)
            ),
            usage: subscription.usage,
            limits: subscription.limits,
            periodStart: subscription.periodStart || null,
            periodEnd: subscription.periodEnd || null,
          }
        : null,
      customPackage
    )
  );
}

async function loadEffectiveSubscriptionForAdmin(userId) {
  const [subscriptionDoc, customPackage] = await Promise.all([
    Subscription.findOne({
      userId,
    })
      .sort({ createdAt: -1 })
      .lean(),
    getActiveCustomPackage(userId),
  ]);

  if (!subscriptionDoc && !customPackage) {
    return { subscriptionDoc: null, customPackage: null, effectiveSubscription: null };
  }

  const effectiveSubscription = buildPublicSubscriptionState(
    applyCustomPackageToSubscription(
      subscriptionDoc
        ? {
            _id: subscriptionDoc._id,
            id: subscriptionDoc._id,
            active:
              subscriptionDoc.status === "active" ||
              subscriptionDoc.status === "trialing" ||
              subscriptionDoc.status === "pending_activation" ||
              subscriptionDoc.status === "past_due",
            status: subscriptionDoc.status,
            planName: subscriptionDoc.planName || subscriptionDoc.planKey || "Active Plan",
            planType: subscriptionDoc.planType || null,
            displayUnlimited: Boolean(subscriptionDoc.displayUnlimited),
            isUnlimited: Boolean(subscriptionDoc.displayUnlimited),
            telecomCredits: Number(subscriptionDoc.telecomCredits || 0),
            remainingCredits: Number(subscriptionDoc.remainingCredits || 0),
            reservedCredits: Number(subscriptionDoc.reservedCredits || 0),
            totalCreditsUsed: Number(subscriptionDoc.totalCreditsUsed || 0),
            lifetimeCreditsPurchased: Number(subscriptionDoc.lifetimeCreditsPurchased || 0),
            minutesRemaining: Math.max(
              0,
              Number(subscriptionDoc.limits?.minutesTotal || 0) -
                Number(subscriptionDoc.usage?.minutesUsed || 0) / 60
            ),
            smsRemaining: Math.max(
              0,
              Number(subscriptionDoc.limits?.smsTotal || 0) -
                Number(subscriptionDoc.usage?.smsUsed || 0)
            ),
            usage: subscriptionDoc.usage,
            limits: subscriptionDoc.limits,
            periodStart: subscriptionDoc.periodStart || null,
            periodEnd: subscriptionDoc.periodEnd || null,
          }
        : null,
      customPackage
    )
  );

  return { subscriptionDoc, customPackage, effectiveSubscription };
}

/**
 * GET /api/admin/users
 * Get all users with pagination and search (ADMIN ONLY)
 */
router.get(
  "/",
  authenticateUser,
  async (req, res) => {
    try {
      const page = parseInt(req.query.page, 10) || 1;
      const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 20, 1), 50);
      const search = req.query.search || "";
      const filter = String(req.query.filter || "all").trim().toLowerCase();
      const sort = String(req.query.sort || "createdAt").trim().toLowerCase();
      const order = String(req.query.order || "desc").trim().toLowerCase();
      const skip = (page - 1) * limit;
      const query = buildAdminUserListQuery(search);
      const filterMatch = buildAdminUserFilterMatch(filter);
      const cacheKey = JSON.stringify({
        page,
        limit,
        filter,
        sort,
        order,
        search: String(search || "").trim().toLowerCase(),
      });
      const cached = readAdminUsersCache(cacheKey);
      if (cached) {
        return res.json(cached);
      }

      const basePipeline = [
        { $match: query },
        {
          $lookup: {
            from: "subscriptions",
            let: {
              userId: "$_id",
              activeSubscriptionId: "$activeSubscriptionId",
            },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$userId", "$$userId"] },
                },
              },
              {
                $addFields: {
                  __adminListSortPriority: {
                    $let: {
                      vars: {
                        matchesActiveSubId: {
                          $and: [
                            { $ne: ["$$activeSubscriptionId", null] },
                            { $eq: ["$_id", "$$activeSubscriptionId"] },
                          ],
                        },
                        statusRank: {
                          $switch: {
                            branches: [
                              { case: { $eq: ["$status", "active"] }, then: 5 },
                              { case: { $eq: ["$status", "trialing"] }, then: 4 },
                              { case: { $eq: ["$status", "pending_activation"] }, then: 4 },
                              { case: { $eq: ["$status", "past_due"] }, then: 3 },
                              { case: { $eq: ["$status", "cancelled"] }, then: 1 },
                            ],
                            default: 0,
                          },
                        },
                      },
                      in: {
                        $cond: [
                          "$$matchesActiveSubId",
                          { $add: [10, "$$statusRank"] },
                          "$$statusRank",
                        ],
                      },
                    },
                  },
                },
              },
              { $sort: { __adminListSortPriority: -1, createdAt: -1 } },
              { $limit: 1 },
              {
                $project: {
                  _id: 1,
                  userId: 1,
                  status: 1,
                  planName: 1,
                  planKey: 1,
                  planType: 1,
                  displayUnlimited: 1,
                  telecomCredits: 1,
                  remainingCredits: 1,
                  reservedCredits: 1,
                  totalCreditsUsed: 1,
                  lifetimeCreditsPurchased: 1,
                  limits: 1,
                  usage: 1,
                  periodStart: 1,
                  periodEnd: 1,
                },
              },
            ],
            as: "subscription",
          },
        },
        {
          $lookup: {
            from: "custompackages",
            let: { userId: "$_id" },
            pipeline: [
              {
                $match: {
                  $expr: { $eq: ["$userId", "$$userId"] },
                  active: true,
                  $or: [{ expiresAt: null }, { expiresAt: { $gt: new Date() } }]
                }
              },
              { $sort: { updatedAt: -1, createdAt: -1 } },
              { $limit: 1 },
              {
                $project: {
                  _id: 1,
                  userId: 1,
                  minutesAllowed: 1,
                  smsAllowed: 1,
                  expiresAt: 1,
                  isCallEnabled: 1,
                  isSmsEnabled: 1,
                  allowedCountries: 1,
                  blockedCountries: 1,
                  overridePlan: 1,
                  active: 1
                }
              }
            ],
            as: "customPackage"
          }
        },
        {
          $lookup: {
            from: "stripeinvoices",
            let: { userId: "$_id", stripeCustomerId: "$stripeCustomerId" },
            pipeline: [
              {
                $match: {
                  status: "paid",
                  $expr: {
                    $or: [
                      { $eq: ["$userId", "$$userId"] },
                      {
                        $and: [
                          { $ne: ["$$stripeCustomerId", null] },
                          { $ne: ["$$stripeCustomerId", ""] },
                          { $eq: ["$customerId", "$$stripeCustomerId"] },
                        ],
                      },
                    ],
                  },
                  $or: [
                    { purchaseType: "subscription" },
                    { purchaseType: "unknown", subscriptionId: { $ne: null } },
                  ],
                },
              },
              { $sort: { issuedAt: -1, createdAt: -1 } },
              { $limit: 1 },
              {
                $project: {
                  invoiceId: 1,
                  amountPaid: 1,
                  currency: 1,
                  issuedAt: 1,
                  subscriptionId: 1,
                  purchaseType: 1,
                  customerId: 1,
                },
              },
            ],
            as: "latestPaidStripeInvoice",
          },
        },
        {
          $project: {
            _id: 1,
            email: 1,
            name: 1,
            firstName: 1,
            lastName: 1,
            status: 1,
            isEmailVerified: 1,
            createdAt: 1,
            stripeCustomerId: 1,
            remainingCredits: 1,
            totalCreditsUsed: 1,
            reservedCredits: 1,
            lifetimeCreditsPurchased: 1,
            subscription: { $arrayElemAt: ["$subscription", 0] },
            customPackage: { $arrayElemAt: ["$customPackage", 0] },
            latestPaidStripeInvoice: { $arrayElemAt: ["$latestPaidStripeInvoice", 0] },
          },
        },
      ];

      if (filterMatch) {
        basePipeline.push({ $match: filterMatch });
      }

      const [users, totalRows] = await Promise.all([
        User.aggregate([
          ...basePipeline,
          { $sort: buildAdminUserSort(sort, order) },
          { $skip: skip },
          { $limit: limit },
        ]),
        User.aggregate([
          ...basePipeline,
          { $count: "total" },
        ]),
      ]);

      const total = Number(totalRows[0]?.total || 0);

      const userIds = users.map((user) => user._id);
      const [dialerWallets, voiceWallets] = await Promise.all([
        DialerWallet.find({ userId: { $in: userIds } }).select("userId balanceMills").lean(),
        OtoVoiceWallet.find({ userId: { $in: userIds } }).select("userId balanceUsd plan subscriptionStatus").lean(),
      ]);
      const dialerWalletByUser = new Map(dialerWallets.map((w) => [String(w.userId), millsToUsd(w.balanceMills || 0)]));
      const voiceWalletByUser = new Map(voiceWallets.map((w) => [String(w.userId), w]));

      const usersWithSubs = users.map((user) => {
        const effectiveSubscription = buildSubscriptionFromLookup(
          user.subscription || null,
          user.customPackage || null
        );
        const voiceWallet = voiceWalletByUser.get(String(user._id));
        const paidInvoice = user.latestPaidStripeInvoice || null;
        const billingActive = ["active", "trialing", "pending_activation", "past_due"];
        const hasBillingActiveSub =
          Boolean(effectiveSubscription && billingActive.includes(effectiveSubscription.status)) ||
          Boolean(user.customPackage);

        return {
          _id: user._id,
          id: user._id,
          email: user.email,
          name: user.name || `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email,
          status: user.status || "active",
          isEmailVerified: user.isEmailVerified !== false,
          createdAt: user.createdAt,
          stripeCustomerId: user.stripeCustomerId || null,
          subscription: effectiveSubscription,
          customPackage: user.customPackage || null,
          stripePayment: paidInvoice
            ? {
                invoiceId: paidInvoice.invoiceId,
                amountPaid: Number(paidInvoice.amountPaid || 0),
                currency: paidInvoice.currency || "usd",
                paidAt: paidInvoice.issuedAt || null,
                subscriptionId: paidInvoice.subscriptionId || null,
                purchaseType: paidInvoice.purchaseType || "unknown",
                needsActivation: Boolean(paidInvoice && !hasBillingActiveSub),
              }
            : null,
          usage: {
            minutesUsed: Number(user.subscription?.usage?.minutesUsed || 0) / 60,
            smsUsed: Number(user.subscription?.usage?.smsUsed || 0),
          },
          credits: {
            remainingCredits: Number(user.subscription?.remainingCredits || 0),
            totalCreditsUsed: Number(user.subscription?.totalCreditsUsed || 0),
            reservedCredits: Number(user.subscription?.reservedCredits || 0),
            lifetimeCreditsPurchased: Number(user.subscription?.lifetimeCreditsPurchased || 0),
          },
          wallets: {
            otodialUsd: Number(dialerWalletByUser.get(String(user._id)) || 0),
            otovoiceUsd: Number(voiceWallet?.balanceUsd || 0),
            otovoicePlan: voiceWallet?.plan || "none",
            otovoiceStatus: voiceWallet?.subscriptionStatus || "none",
          },
          subscriptionStatus: effectiveSubscription?.status || "none",
          subscriptionPlan: effectiveSubscription?.planName || "none",
        };
      });

      const payload = {
        success: true,
        users: usersWithSubs,
        total,
        page,
        pages: Math.max(1, Math.ceil(total / limit)),
        pagination: {
          page,
          limit,
          total,
          pages: Math.max(1, Math.ceil(total / limit))
        },
      };
      writeAdminUsersCache(cacheKey, payload);
      res.json(payload);
    } catch (err) {
      console.error("Get users error:", err);
      res.status(500).json({ error: "Failed to fetch users" });
    }
  }
);

router.get(
  "/:id/telecom-credits",
  authenticateUser,
  async (req, res) => {
    try {
      const user = await User.findById(req.params.id).select("_id email");
      if (!user) {
        return res.status(404).json({ success: false, error: "User not found" });
      }
      const credit = await getLatestSubscriptionCreditSnapshot(user._id);
      if (!credit) {
        return res.status(404).json({
          success: false,
          error: "Subscription credit wallet not found",
          code: "SUBSCRIPTION_CREDIT_WALLET_MISSING",
        });
      }
      const startOfDay = new Date();
      startOfDay.setHours(0, 0, 0, 0);
      const [spentTodayAgg, spentTotalAgg, outboundCallCount] = await Promise.all([
        CreditLedger.aggregate([
          {
            $match: {
              user: user._id,
              amount: { $lt: 0 },
              createdAt: { $gte: startOfDay },
            },
          },
          { $group: { _id: null, spent: { $sum: { $abs: "$amount" } } } },
        ]),
        CreditLedger.aggregate([
          { $match: { user: user._id, amount: { $lt: 0 } } },
          { $group: { _id: null, spent: { $sum: { $abs: "$amount" } } } },
        ]),
        Call.countDocuments({ user: user._id, direction: "outbound" }),
      ]);
      return res.json({
        success: true,
        userId: String(user._id),
        email: user.email,
        authority: "subscription",
        todaySpentCredits: Number(spentTodayAgg?.[0]?.spent || 0),
        totalSpentCredits: Number(spentTotalAgg?.[0]?.spent || 0),
        outboundCallCount,
        ...credit,
      });
    } catch (err) {
      console.error("Admin telecom credit snapshot error:", err);
      return res
        .status(500)
        .json({ success: false, error: "Failed to load telecom credit snapshot" });
    }
  }
);

router.get(
  "/:id/details",
  authenticateUser,
  async (req, res) => {
    try {
      const [user, effectiveSubscription, recentCalls, recentMessages] = await Promise.all([
        User.findById(req.params.id)
          .select("_id email name firstName lastName status createdAt isEmailVerified features")
          .lean(),
        loadUserSubscription(req.params.id),
        Call.find({ user: req.params.id })
          .select("phoneNumber fromNumber toNumber direction status createdAt duration")
          .sort({ createdAt: -1 })
          .limit(20)
          .lean(),
        SMS.find({ user: req.params.id })
          .select("to from phoneNumber text body status createdAt")
          .sort({ createdAt: -1 })
          .limit(20)
          .lean()
      ]);

      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const [phoneNumbers, costs, creditCosts] = await Promise.all([
        PhoneNumber.find({ userId: user._id })
          .select("phoneNumber status monthlyCost carrierGroup country regionInformation")
          .lean(),
        TelnyxCost.aggregate([
          { $match: { userId: user._id } },
          {
            $group: {
              _id: "$resourceType",
              totalCost: { $sum: "$totalCostUsd" },
              count: { $sum: 1 },
              totalUnits: { $sum: "$units" }
            }
          }
        ]),
        CreditLedger.aggregate([
          { $match: { user: user._id } },
          {
            $group: {
              _id: "$type",
              totalAmount: { $sum: "$amount" },
              count: { $sum: 1 },
            },
          },
        ]),
      ]);

      const callCostGroup = costs.find((c) => c._id === "call") || {};
      const smsCostGroup = costs.find((c) => c._id === "sms") || {};
      const numberCostGroup = costs.find((c) => c._id === "number") || {};
      const totalCreditsGranted = creditCosts
        .filter((row) => Number(row.totalAmount || 0) > 0)
        .reduce((sum, row) => sum + Number(row.totalAmount || 0), 0);
      const totalCreditsConsumed = Math.abs(
        creditCosts
          .filter((row) => Number(row.totalAmount || 0) < 0)
          .reduce((sum, row) => sum + Number(row.totalAmount || 0), 0)
      );
      const primaryNumber = phoneNumbers[0] || {};
      const usage = buildUsageSummary(effectiveSubscription);

      return res.json({
        success: true,
        user: {
          _id: user._id,
          id: user._id,
          email: user.email,
          status: user.status || "active",
          isEmailVerified: user.isEmailVerified !== false,
          createdAt: user.createdAt,
          features: normalizeFeatures(user),
          identity: {
            id: user._id,
            email: user.email,
            name: user.name || `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email,
            accountStatus: user.status || "active",
            country: primaryNumber.country || primaryNumber.regionInformation?.country || "N/A",
            createdAt: user.createdAt,
            isEmailVerified: user.isEmailVerified !== false,
          },
          phoneNumbers,
        },
        hasSubscriptionDocument: Boolean(effectiveSubscription),
        subscription: effectiveSubscription,
        customPackage: effectiveSubscription?.customPackage || null,
        usage,
        recentCalls,
        recentMessages,
        costs: {
          calls: {
            totalCost: callCostGroup.totalCost || 0,
            count: callCostGroup.count || 0,
            totalMinutes: callCostGroup.totalUnits ? (callCostGroup.totalUnits / 60) : 0
          },
          sms: {
            totalCost: smsCostGroup.totalCost || 0,
            count: smsCostGroup.count || 0
          },
          phoneNumbers: {
            monthlyCost: numberCostGroup.totalCost || 0,
            oneTimeCost: 0
          },
          totalTelnyxCost:
            (callCostGroup.totalCost || 0) +
            (smsCostGroup.totalCost || 0) +
            (numberCostGroup.totalCost || 0),
          credits: {
            totalGranted: Math.round(totalCreditsGranted),
            totalConsumed: Math.round(totalCreditsConsumed),
          },
        },
      });
    } catch (err) {
      console.error("Get user details error:", err);
      return res.status(500).json({ error: "Failed to fetch user details" });
    }
  }
);

/**
 * GET /api/admin/users/:id
 * Get a single user by ID (ADMIN ONLY)
 */
router.get(
  "/:id",
  authenticateUser,
  async (req, res) => {
    try {
      const user = await User.findById(req.params.id).select("-password").lean();
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const subscription = await loadUserSubscription(user._id);

      const phoneNumbers = await PhoneNumber.find({ userId: user._id }).lean();
      const RECENT_ACTIVITY_LIMIT = 100;
      const calls = await Call.find({ user: user._id })
        .sort({ createdAt: -1 })
        .limit(RECENT_ACTIVITY_LIMIT)
        .lean();
      const sms = await SMS.find({ user: user._id })
        .sort({ createdAt: -1 })
        .limit(RECENT_ACTIVITY_LIMIT)
        .lean();

      // Get Telnyx costs with breakdown by resource type
      const costGroups = await TelnyxCost.aggregate([
        { $match: { userId: user._id } },
        {
          $group: {
            _id: "$resourceType",
            totalCost: { $sum: "$totalCostUsd" },
            count: { $sum: 1 },
            totalUnits: { $sum: "$units" }
          }
        }
      ]);

      const callCostGroup = costGroups.find(c => c._id === "call") || {};
      const smsCostGroup = costGroups.find(c => c._id === "sms") || {};
      const numberCostGroup = costGroups.find(c => c._id === "number") || {};

      const callCosts = callCostGroup.totalCost || 0;
      const smsCosts = smsCostGroup.totalCost || 0;
      const numberCosts = numberCostGroup.totalCost || 0;
      const totalCost = callCosts + smsCosts + numberCosts;

      // Derive identity block to match frontend expectations
      const primaryNumber = phoneNumbers[0] || {};
      const identity = {
        id: user._id,
        email: user.email,
        name: user.name || `${user.firstName || ""} ${user.lastName || ""}`.trim() || user.email,
        accountStatus: user.status || "active",
        country: primaryNumber.country || primaryNumber.regionInformation?.country || "N/A",
        createdAt: user.createdAt
      };

      // Derive subscription summary expected by frontend
      const subscriptionSummary = subscription
        ? {
            planName: subscription.planName || subscription.planKey || "No Plan",
            planType: subscription.planType || null,
            displayUnlimited: Boolean(subscription.displayUnlimited),
            status: subscription.status,
            nextBillingDate: subscription.periodEnd || null,
            raw: subscription
          }
        : null;

      const usageSummary = subscription
        ? {
            ...(() => {
              const addonCredits = getActiveAddonAmounts(subscription);
              return {
                loadedSmsTotal: addonCredits.smsTotal,
                loadedSmsActive: addonCredits.smsActive,
                loadedSmsExpiry: addonCredits.smsExpiry,
                loadedMinutesTotal: addonCredits.minutesTotal,
                loadedMinutesActive: addonCredits.minutesActive,
                loadedMinutesExpiry: addonCredits.minutesExpiry
              };
            })(),
            monthlySmsUsed: Number(subscription.usage?.smsUsed || 0),
            monthlyMinutesUsed: Number(subscription.usage?.minutesUsed || 0) / 60,
            dailySmsUsed: Number(subscription.dailySmsUsed || 0),
            dailyMinutesUsed: Number(subscription.dailyMinutesUsed || 0) / 60,
            monthlySmsLimit:
              subscription.monthlySmsLimit ?? subscription.limits?.smsTotal ?? null,
            monthlyMinutesLimit:
              subscription.monthlyMinutesLimit ?? subscription.limits?.minutesTotal ?? null,
            dailySmsLimit: subscription.dailySmsLimit ?? null,
            dailyMinutesLimit: subscription.dailyMinutesLimit ?? null
          }
        : null;

      res.json({
        success: true,
        user: {
          ...user,
          identity,
          subscription: subscriptionSummary,
          phoneNumbers,
          calls,
          sms,
          costs: {
            calls: {
              totalCost: callCosts,
              count: callCostGroup.count || 0,
              // totalUnits may represent seconds; convert to minutes if present
              totalMinutes: callCostGroup.totalUnits ? (callCostGroup.totalUnits / 60) : 0
            },
            sms: {
              totalCost: smsCosts,
              count: smsCostGroup.count || 0
            },
            phoneNumbers: {
              // Treat numberCosts as total number-related cost; we don't yet split monthly vs one-time
              monthlyCost: numberCosts,
              oneTimeCost: 0
            },
            totalTelnyxCost: totalCost
          },
          usage: usageSummary
        }
      });
    } catch (err) {
      console.error("Get user error:", err);
      res.status(500).json({ error: "Failed to fetch user" });
    }
  }
);

/**
 * POST /api/admin/users
 * Create a new user (ADMIN ONLY)
 */
router.post(
  "/",
  authenticateUser,
  async (req, res) => {
    try {
      const { email, password, name, firstName, lastName } = req.body;

      if (!email || !password) {
        return res.status(400).json({ error: "Email and password are required" });
      }

      // Check if user already exists
      const existingUser = await User.findOne({ email });
      if (existingUser) {
        return res.status(400).json({ error: "User with this email already exists" });
      }

      // Hash password
      const hashedPassword = await bcrypt.hash(password, 10);

      // Create user
      const user = await User.create({
        email,
        password: hashedPassword,
        name: name || "",
        firstName: firstName || "",
        lastName: lastName || ""
      });

      clearAdminUsersCache();

      res.json({
        success: true,
        user: {
          _id: user._id,
          email: user.email,
          name: user.name,
          firstName: user.firstName,
          lastName: user.lastName,
          createdAt: user.createdAt
        }
      });
    } catch (err) {
      console.error("Create user error:", err);
      res.status(500).json({ error: "Failed to create user" });
    }
  }
);

/**
 * DELETE /api/admin/users/:id
 * Permanently delete a user and all associated data (ADMIN ONLY)
 */
router.delete(
  "/:id",
  authenticateUser,
  async (req, res) => {
    try {
      // TODO: Add admin permission check
      const userId = req.params.id;

      if (!userId) {
        return res.status(400).json({ error: "User ID required" });
      }

      // Prevent self-deletion
      if (userId === req.user._id.toString()) {
        return res.status(400).json({ error: "Cannot delete your own account" });
      }

      // Find user
      const user = await User.findById(userId);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Delete all associated data
      await Promise.all([
        // Delete subscriptions
        Subscription.deleteMany({ userId }),
        // Delete phone numbers
        PhoneNumber.deleteMany({ userId }),
        // Delete calls
        Call.deleteMany({ user: userId }),
        // Delete SMS
        SMS.deleteMany({ user: userId }),
        // Delete cost records
        TelnyxCost.deleteMany({ userId }),
        // Delete user
        User.findByIdAndDelete(userId)
      ]);

      clearAdminUsersCache();

      console.log(`✅ User ${userId} and all associated data deleted by admin ${req.user._id}`);

      res.json({
        success: true,
        message: "User and all associated data deleted permanently"
      });
    } catch (err) {
      console.error("Delete user error:", err);
      res.status(500).json({ error: "Failed to delete user" });
    }
  }
);

export default router;

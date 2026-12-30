import mongoose from "mongoose";
import { mongoPerformancePlugin } from "../utils/mongoPerformancePlugin.js";

const subscriptionSchema = new mongoose.Schema(
  {
    userId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "User",
      required: true,
      index: true
    },

    planId: {
      type: mongoose.Schema.Types.ObjectId,
      ref: "Plan",
      required: true
    },

    // Stripe integration fields
    stripeSubscriptionId: {
      type: String,
      default: null,
      index: true,
      sparse: true
    },

    stripeCustomerId: {
      type: String,
      default: null,
      index: true
    },

    checkoutSessionId: {
      type: String,
      default: null,
      index: true
    },

    latestInvoiceId: {
      type: String,
      default: null,
      index: true
    },

    stripePriceId: {
      type: String,
      default: null
    },

    planKey: {
      type: String,
      default: null,
      index: true
    },

    planType: {
      type: String,
      default: null,
      index: true
    },

    planName: {
      type: String,
      default: null
    },

    displayUnlimited: {
      type: Boolean,
      default: false
    },

    status: {
      type: String,
      enum: ["active", "suspended", "cancelled", "past_due", "incomplete", "pending_activation"],
      default: "pending_activation",
      index: true
    },

    periodStart: {
      type: Date,
      required: true
    },

    periodEnd: {
      type: Date,
      required: true
    },

    usage: {
      minutesUsed: { type: Number, default: 0 },
      smsUsed: { type: Number, default: 0 },
      creditsUsed: { type: Number, default: 0 },
    },

    /**
     * Authoritative telecom credit ledger anchor for this subscriber.
     * User.* credit fields are cache mirrors only.
     */
    telecomCredits: {
      type: Number,
      default: 0,
    },
    remainingCredits: {
      type: Number,
      default: 0,
      index: true,
    },
    reservedCredits: {
      type: Number,
      default: 0,
    },
    totalCreditsUsed: {
      type: Number,
      default: 0,
    },
    lifetimeCreditsPurchased: {
      type: Number,
      default: 0,
    },
    rolloverCredits: {
      type: Number,
      default: 0,
    },
    trialCreditsGranted: {
      type: Number,
      default: 0,
    },
    trialEndsAt: { type: Date, default: null },
    isAdminTrial: { type: Boolean, default: false },
    autoRenew: { type: Boolean, default: true },
    adminGranted: { type: Boolean, default: false },

    limits: {
      minutesTotal: { type: Number, required: true },
      smsTotal: { type: Number, required: true },
      numbersTotal: { type: Number, required: true },
      creditsTotal: { type: Number, default: 0 },
    },

    addons: {
      minutes: { type: Number, default: 0 },
      sms: { type: Number, default: 0 },
      credits: { type: Number, default: 0 },
    },

    // Optional expiry dates for add-ons (e.g. 30 days after purchase)
    addonsMinutesExpiry: {
      type: Date,
      default: null
    },
    addonsSmsExpiry: {
      type: Date,
      default: null
    },

    hardStop: {
      type: Boolean,
      default: true
    },
    
    ratePerMinute: {
      type: Number,
      required: true,
      default: 0.0065
    },

    monthlySmsLimit: {
      type: Number,
      default: null
    },

    monthlyMinutesLimit: {
      type: Number,
      default: null
    },
    monthlyCreditsLimit: {
      type: Number,
      default: null
    },

    dailySmsLimit: {
      type: Number,
      default: null
    },

    dailyMinutesLimit: {
      type: Number,
      default: null
    },
    dailyCreditsLimit: {
      type: Number,
      default: null
    },

    dailySmsUsed: {
      type: Number,
      default: 0
    },
    
    dailyMinutesUsed: {
      type: Number,
      default: 0
    },
    dailyCreditsUsed: {
      type: Number,
      default: 0
    },

    usageWindowDateKey: {
      type: String,
      default: null
    },
    
    lastUsageReset: {
      type: Date,
      default: Date.now
    },

    // Mirrored from Plan on assign/change; when false, voice APIs reject calls.
    voiceCallsEnabled: {
      type: Boolean,
      default: true
    },

    smsCampaignPlan: {
      type: Boolean,
      default: false
    },

    // OTO DIAL fair-use state (minutes this cycle, daily outbound calls, included SMS segments left,
    // processed renewal invoices). Written only with atomic operators by dialerFairUseService.
    fairUse: {
      type: mongoose.Schema.Types.Mixed,
      default: undefined
    },

    // Super only: paid "Extra Team User + Concurrent Line" seats ($12/mo each).
    extraUserSeats: {
      type: Number,
      default: 0,
      min: 0
    },

    // OTO DIAL extra numbers beyond the 1 included, billed $3.99/mo from the prepaid wallet.
    // [{ phoneNumber, startedAt, paidThrough, pastDue, endedAt }]
    dialerExtraNumbers: {
      type: [mongoose.Schema.Types.Mixed],
      default: undefined
    }
  },
  {
    timestamps: true
  }
);

subscriptionSchema.index({ userId: 1, status: 1 });
subscriptionSchema.index({ userId: 1, createdAt: -1 });
subscriptionSchema.plugin(mongoPerformancePlugin, { label: "subscription" });

const Subscription = mongoose.model("Subscription", subscriptionSchema);

export default Subscription;
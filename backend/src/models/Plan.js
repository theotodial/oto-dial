import mongoose from "mongoose";

const planSchema = new mongoose.Schema(
  {
    type: {
      type: String,
      default: null,
      index: true
    },

    name: {
      type: String,
      required: true,
      unique: true
    },

    planName: {
      type: String,
      default: null
    },

    price: {
      type: Number,
      required: true
    },

    currency: {
      type: String,
      default: "USD"
    },

    // Stripe integration fields
    stripeProductId: {
      type: String,
      default: null
    },

    stripePriceId: {
      type: String,
      default: null
    },

    limits: {
      minutesTotal: {
        type: Number,
        required: true
      },
      creditsTotal: {
        type: Number,
        default: 0
      },
      smsTotal: {
        type: Number,
        required: true
      },
      numbersTotal: {
        type: Number,
        required: true
      }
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

    dedicatedNumbers: {
      type: Number,
      default: null
    },

    displayUnlimited: {
      type: Boolean,
      default: false
    },

    // When true: omitted from public /api/subscription/plans; admin assign/change only (no Stripe checkout).
    adminOnly: {
      type: Boolean,
      default: false,
      index: true
    },

    // When true: shown on pricing/billing as "Coming Soon" with a disabled CTA; no Stripe checkout.
    // Existing subscribers on the plan keep working; only new purchases are blocked.
    comingSoon: {
      type: Boolean,
      default: false,
      index: true
    },

    // When false: block inbound/outbound voice (WebRTC + Telnyx); SMS unaffected.
    voiceCallsEnabled: {
      type: Boolean,
      default: true
    },

    // SMS Campaign product: SMS-only plan, pro campaign UI, no voice; Mongo is source of truth.
    smsCampaignPlan: {
      type: Boolean,
      default: false,
      index: true
    },

    // Use active boolean instead of status enum for consistency
    active: {
      type: Boolean,
      default: true
    },

    // OTO DIAL fair-use terms (config/dialerPlans.js is the source of truth; mirrored for display).
    fairUse: {
      type: mongoose.Schema.Types.Mixed,
      default: undefined
    }
  },
  { timestamps: true }
);

export default mongoose.model("Plan", planSchema);

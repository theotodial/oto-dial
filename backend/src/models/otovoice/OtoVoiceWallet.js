import mongoose from "mongoose";
const { Schema, model, models } = mongoose;

const OtoVoiceWalletSchema = new Schema(
  {
    userId: { type: Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    workspaceId: { type: String, default: "" },
    balanceUsd: { type: Number, default: 0 },
    billingMode: { type: String, enum: ["payg", "subscription"], default: "payg" },
    testMode: { type: Boolean, default: null },
    minBalanceForSipUsd: { type: Number, default: 0.50 },
    ratePerMinuteUsd: { type: Number, default: 0.08 },
    totalMinutesUsed: { type: Number, default: 0 },
    totalSpentUsd: { type: Number, default: 0 },

    // Stripe billing (OTO Voice only; separate Stripe customer from the OTO DIAL dialer).
    stripeCustomerId: { type: String, default: "", index: true },
    stripeSubscriptionId: { type: String, default: "", index: true },
    plan: { type: String, enum: ["none", "starter", "pro", "elite"], default: "none" },
    subscriptionStatus: { type: String, default: "none" },
    completedPaygDeposits: { type: Number, default: 0 },
    totalDepositedUsd: { type: Number, default: 0 },
    includedMinutesRemaining: { type: Number, default: 0 },
    includedMinutesTotal: { type: Number, default: 0 },
    includedNumbersQuota: { type: Number, default: 0 },
    cycleStart: { type: Date, default: null },
    cycleEnd: { type: Date, default: null },
    lastInvoiceId: { type: String, default: "" },
    aiRoutingPaused: { type: Boolean, default: false },
    trialEndsAt: { type: Date, default: null },
    isAdminTrial: { type: Boolean, default: false },
    autoRenew: { type: Boolean, default: true },
    adminGranted: { type: Boolean, default: false },
    adminSuspended: { type: Boolean, default: false },
    blocked: { type: Boolean, default: false },
    // Funnel analytics (additive): set once when the user's first OTO Voice Test Lab or real call is reported.
    firstTestCallAt: { type: Date, default: null },
    numberLimitOverride: { type: Number, default: 0 },
    extraConcurrentLines: { type: Number, default: 0 },
    stripeExtraLineItemId: { type: String, default: "" },
    stripeExtraLineSubscriptionId: { type: String, default: "" },
  },
  { collection: "otovoice_wallets", timestamps: true }
);

export const OtoVoiceWallet = models.OtoVoiceWallet || model("OtoVoiceWallet", OtoVoiceWalletSchema);
export default OtoVoiceWallet;

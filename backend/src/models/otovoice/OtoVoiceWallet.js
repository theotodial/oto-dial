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
  },
  { collection: "otovoice_wallets", timestamps: true }
);

export const OtoVoiceWallet = models.OtoVoiceWallet || model("OtoVoiceWallet", OtoVoiceWalletSchema);
export default OtoVoiceWallet;


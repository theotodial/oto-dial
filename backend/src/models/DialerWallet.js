import mongoose from "mongoose";

/**
 * OTO DIAL prepaid wallet (USD, integer mills = 1/1000 USD). Funds SMS, extra numbers and
 * fair-use voice overage. Separate from the legacy "wallets" collection and from OTO Voice wallets.
 */
const dialerWalletSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
    balanceMills: { type: Number, default: 0, min: 0 },
    lifetimeTopupMills: { type: Number, default: 0 },
    lifetimeSpentMills: { type: Number, default: 0 },
  },
  { timestamps: true, collection: "dialer_wallets" }
);

export default mongoose.models.DialerWallet || mongoose.model("DialerWallet", dialerWalletSchema);

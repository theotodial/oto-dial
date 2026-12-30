import mongoose from "mongoose";

const telnyxReconciliationReportSchema = new mongoose.Schema(
  {
    generatedAt: { type: Date, default: Date.now, index: true },
    source: { type: String, default: "daily_cron" },
    telnyxCount: { type: Number, default: 0 },
    mongoActiveCount: { type: Number, default: 0 },
    orphanCount: { type: Number, default: 0 },
    orphans: { type: [mongoose.Schema.Types.Mixed], default: [] },
    duplicates: { type: [mongoose.Schema.Types.Mixed], default: [] },
    summary: { type: String, default: "" },
  },
  { timestamps: true }
);

export default mongoose.model("TelnyxReconciliationReport", telnyxReconciliationReportSchema);

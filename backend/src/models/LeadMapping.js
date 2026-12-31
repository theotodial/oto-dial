import mongoose from "mongoose";

/** Saved column mapping for OTO DIAL lead imports (per account, reusable by the whole team). */
const leadMappingSchema = new mongoose.Schema(
  {
    userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
    name: { type: String, required: true, trim: true, maxlength: 80 },
    /** lead field -> source column header */
    fields: { type: Map, of: String, default: {} },
    /** extra columns kept as custom fields: [{ column, key }] */
    customFields: { type: [{ column: String, key: String, _id: false }], default: [] },
    createdBy: { type: mongoose.Schema.Types.ObjectId, ref: "User", default: null },
  },
  { timestamps: true, collection: "lead_mappings" }
);
leadMappingSchema.index({ userId: 1, name: 1 }, { unique: true });

export default mongoose.models.LeadMapping || mongoose.model("LeadMapping", leadMappingSchema);

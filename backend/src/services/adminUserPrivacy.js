/**
 * AD-045 — Admin user payload minimization.
 * Prevent JWT/session and KYC document leakage on users-module detail views.
 */

const STRIP_ROOT_FIELDS = [
  "password",
  "sessions",
  "emailVerificationToken",
  "emailVerificationExpires",
  "resetPasswordToken",
  "resetPasswordExpires",
  "__v",
];

/**
 * @param {Record<string, unknown>|null|undefined} user
 * @returns {Record<string, unknown>|null}
 */
export function redactAdminUserRecord(user) {
  if (!user || typeof user !== "object") return null;
  const out = { ...user };
  for (const key of STRIP_ROOT_FIELDS) {
    delete out[key];
  }

  if (out.identityVerification && typeof out.identityVerification === "object") {
    const iv = out.identityVerification;
    out.identityVerification = {
      status: iv.status || "not_submitted",
      submittedAt: iv.submittedAt || null,
      reviewedAt: iv.reviewedAt || null,
      reviewedBy: iv.reviewedBy || null,
      rejectionReason: iv.rejectionReason || null,
      legalName: iv.legalName || null,
      dateOfBirth: iv.dateOfBirth || null,
      documentType: iv.documentType || null,
      documentCountry: iv.documentCountry || null,
      verificationType: iv.verificationType || null,
      addressLine1: iv.addressLine1 || null,
      city: iv.city || null,
      stateRegion: iv.stateRegion || null,
      postalCode: iv.postalCode || null,
      hasIdDocument: Boolean(iv.idDocument),
      hasIdDocumentBack: Boolean(iv.idDocumentBack),
      hasSelfieDocument: Boolean(iv.selfieDocument),
      hasBusinessDocument: Boolean(iv.businessDocument),
      aiDecision: iv.aiVerification?.decision || null,
      aiOverallScore: iv.aiVerification?.overallScore ?? null,
      // Full document blobs belong on support KYC detail only.
    };
  }

  return out;
}

/** Lean select string for admin user detail (excludes secrets). */
export const ADMIN_USER_DETAIL_SELECT =
  "-password -sessions -emailVerificationToken -emailVerificationExpires -resetPasswordToken -resetPasswordExpires -__v";

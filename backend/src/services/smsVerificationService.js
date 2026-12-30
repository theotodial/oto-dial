/**
 * Per-number SMS verification for OTO DIAL.
 * Toll-free numbers stay blocked for outbound until Telnyx verification is Verified.
 * Local 10DLC numbers may send once the Super messaging profile is assigned; carrier
 * errors (10DLC unregistered / 40300 / 40008) are stored and never retried in a loop.
 * +18334932923 is reserved and must never share a verification with customer numbers.
 */
import axios from "axios";
import PhoneNumber from "../models/PhoneNumber.js";
import User from "../models/User.js";
import {
  RESERVED_TOLL_FREE_E164,
  isReservedTollFree,
  isTollFreeNumber,
} from "./dialerSmsCapabilityService.js";

function telnyxKey() {
  return String(process.env.TELNYX_API_KEY || "").trim();
}

export function outboundSmsBlockedByVerification(numberDoc) {
  if (!numberDoc) return { blocked: true, error: "No phone number assigned" };
  if (isReservedTollFree(numberDoc.phoneNumber) && numberDoc.smsVerificationStatus === "verified") {
    return { blocked: false };
  }
  const tollFree = isTollFreeNumber(numberDoc.phoneNumber, numberDoc.numberType);
  if (!tollFree) return { blocked: false };
  const status = String(numberDoc.smsVerificationStatus || "unverified");
  if (status === "verified") return { blocked: false };
  return {
    blocked: true,
    code: "SMS_VERIFICATION_PENDING",
    error: "Verification Pending — submit business details to unlock live SMS",
    status,
  };
}

export async function markNumberTypeAndVerification(phoneNumberDoc, { numberType = null } = {}) {
  if (!phoneNumberDoc) return null;
  const type = isTollFreeNumber(phoneNumberDoc.phoneNumber, numberType || phoneNumberDoc.numberType) ? "toll_free" : "local";
  const reserved = isReservedTollFree(phoneNumberDoc.phoneNumber);
  const set = { numberType: type };
  if (reserved) {
    set.smsVerificationStatus = "verified";
    set.reservedInternal = true;
  } else if (!phoneNumberDoc.smsVerificationStatus || phoneNumberDoc.smsVerificationStatus === "unverified") {
    set.smsVerificationStatus = type === "toll_free" ? "unverified" : "unverified";
  }
  await PhoneNumber.updateOne({ _id: phoneNumberDoc._id }, { $set: set });
  return { ...set, reserved };
}

function mapTelnyxVerificationStatus(raw) {
  const s = String(raw || "").toLowerCase();
  if (s === "verified") return "verified";
  if (s === "rejected") return "rejected";
  if (s.includes("waiting") || s.includes("progress") || s.includes("pending")) return "pending";
  return "pending";
}

export async function submitTollFreeVerification({ userId, phoneNumberId, business }) {
  const number = await PhoneNumber.findOne({ _id: phoneNumberId, userId, status: "active" });
  if (!number) return { ok: false, status: 404, error: "Number not found" };
  if (isReservedTollFree(number.phoneNumber)) {
    return { ok: false, status: 403, error: "The reserved operator toll-free number cannot be re-verified from a customer form." };
  }
  if (!isTollFreeNumber(number.phoneNumber, number.numberType)) {
    return { ok: false, status: 400, error: "Toll-free verification applies only to toll-free numbers. Local 10DLC numbers use the Super messaging profile." };
  }

  const user = await User.findById(userId).lean();
  const payload = {
    businessName: String(business.businessName || user?.company || "").trim(),
    corporateWebsite: String(business.corporateWebsite || "").trim(),
    businessAddr1: String(business.businessAddr1 || "").trim(),
    businessCity: String(business.businessCity || "").trim(),
    businessState: String(business.businessState || "").trim(),
    businessZip: String(business.businessZip || "").trim(),
    businessContactFirstName: String(business.businessContactFirstName || user?.firstName || "").trim(),
    businessContactLastName: String(business.businessContactLastName || user?.lastName || "").trim(),
    businessContactEmail: String(business.businessContactEmail || user?.email || "").trim(),
    businessContactPhone: String(business.businessContactPhone || "").trim(),
    messageVolume: String(business.messageVolume || "10,000"),
    useCase: String(business.useCase || "Mixed"),
    useCaseSummary: String(business.useCaseSummary || "Customer care and conversational SMS for this business.").trim(),
    productionMessageContent: String(business.productionMessageContent || "Hi, this is a follow-up from our team. Reply STOP to opt out.").trim(),
    optInWorkflow: String(business.optInWorkflow || "Customers opt in on our website or by texting START. STOP opts out.").trim(),
    optInWorkflowImageURLs: Array.isArray(business.optInWorkflowImageURLs) ? business.optInWorkflowImageURLs : [{ url: "https://otodial.com" }],
    phoneNumbers: [{ phoneNumber: number.phoneNumber.startsWith("+") ? number.phoneNumber : `+${String(number.phoneNumber).replace(/\D/g, "")}` }],
    webhookUrl: process.env.BACKEND_URL ? `${String(process.env.BACKEND_URL).replace(/\/$/, "")}/api/webhooks/telnyx/sms` : undefined,
    businessRegistrationNumber: business.businessRegistrationNumber || undefined,
    businessRegistrationType: business.businessRegistrationType || undefined,
    businessRegistrationCountry: business.businessRegistrationCountry || "US",
  };

  const missing = ["businessName", "corporateWebsite", "businessAddr1", "businessCity", "businessState", "businessZip", "businessContactEmail", "businessContactPhone"].filter((k) => !payload[k]);
  if (missing.length) {
    return { ok: false, status: 400, error: `Missing business details: ${missing.join(", ")}` };
  }

  const key = telnyxKey();
  if (!key) return { ok: false, status: 503, error: "Telnyx is not configured" };

  try {
    const r = await axios.post("https://api.telnyx.com/v2/messaging_tollfree/verification/requests", payload, {
      headers: { Authorization: `Bearer ${key}`, "Content-Type": "application/json" },
      timeout: 20000,
    });
    const id = r.data?.id || r.data?.data?.id || null;
    await PhoneNumber.updateOne(
      { _id: number._id },
      { $set: { smsVerificationStatus: "pending", tollFreeVerificationId: id, smsVerificationReason: null, numberType: "toll_free" } }
    );
    return { ok: true, verificationId: id, status: "pending" };
  } catch (err) {
    const detail = err?.response?.data?.errors?.[0]?.detail || err.message;
    await PhoneNumber.updateOne(
      { _id: number._id },
      { $set: { lastSmsCarrierError: String(detail).slice(0, 400), lastSmsCarrierErrorAt: new Date() } }
    );
    return { ok: false, status: err?.response?.status || 502, error: detail };
  }
}

export async function applyTollFreeVerificationWebhook(payload = {}) {
  const status = mapTelnyxVerificationStatus(payload.verification_status || payload.verificationStatus);
  const reason = payload.reason || null;
  const numbers = Array.isArray(payload.phone_numbers) ? payload.phone_numbers : payload.phoneNumbers || [];
  const updated = [];
  for (const row of numbers) {
    const phone = String(row.phone_number || row.phoneNumber || "").trim();
    if (!phone) continue;
    if (isReservedTollFree(phone) && status !== "verified") {
      console.warn("[SMS VERIFY] ignoring non-verified status on reserved toll-free", { phone, status });
      continue;
    }
    const digits = phone.replace(/\D/g, "");
    const r = await PhoneNumber.updateMany(
      { phoneNumber: { $in: [phone, digits, `+${digits}`] }, status: "active" },
      {
        $set: {
          smsVerificationStatus: isReservedTollFree(phone) ? "verified" : status,
          smsVerificationReason: reason,
          tollFreeVerificationId: payload.id || null,
          numberType: "toll_free",
        },
      }
    );
    updated.push({ phone, matched: r.matchedCount, status });
  }
  return { ok: true, updated };
}

export async function recordLocalSmsCarrierError(userId, fromNumber, telnyxCode, message) {
  const code = String(telnyxCode || "");
  if (!["40300", "40008", "40010", "40301"].includes(code) && !/10dlc|unregistered/i.test(String(message || ""))) return;
  await PhoneNumber.updateOne(
    { userId, phoneNumber: fromNumber, status: "active" },
    { $set: { lastSmsCarrierError: `${code} ${message || ""}`.trim().slice(0, 400), lastSmsCarrierErrorAt: new Date() } }
  );
}

export default {
  outboundSmsBlockedByVerification,
  submitTollFreeVerification,
  applyTollFreeVerificationWebhook,
  markNumberTypeAndVerification,
  recordLocalSmsCarrierError,
  RESERVED_TOLL_FREE_E164,
};

import express from "express";
import authenticateUser from "../middleware/authenticateUser.js";
import loadSubscription from "../middleware/loadSubscription.js";
import getTelnyxClient from "../services/telnyxService.js";
import PhoneNumber from "../models/PhoneNumber.js";
import User from "../models/User.js";
import {
  isCountrySupported,
  getCountryByCode,
  getSupportedCountries,
  isNumberProvisioningEnabledCountry
} from "../utils/countryUtils.js";
import { isSameCountryOutboundOnlyEnabled } from "../utils/telecomCountryLock.js";
import { extractTelnyxErrorMessage } from "../utils/telnyxErrorMessage.js";
import { createAdminNotification } from "../services/adminNotificationService.js";
import { hasPaidDialerAccess } from "../utils/paidEntitlement.js";
import { createRateLimiter } from "../middleware/simpleRateLimit.js";
import {
  acquireNumberProvisioningLock,
  completeNumberProvisioningLock,
  rollbackFailedNumberPurchase,
  releaseNumberProvisioningLock,
} from "../services/numberProvisioningService.js";

const numberSearchLimit = createRateLimiter({
  windowMs: 60_000,
  max: 20,
  message: "Too many number searches. Please wait a moment.",
  keyGenerator: (req) => `nsearch:${String(req.userId || req.ip || "anon")}`,
});

function rejectUnpaidNumberAccess(req, res) {
  if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
    res.status(403).json({ error: "No subscription found" });
    return true;
  }
  if (!hasPaidDialerAccess(req.subscription)) {
    res.status(402).json({
      error: "Payment is required before buying or searching numbers.",
      code: "SUBSCRIPTION_UNPAID",
    });
    return true;
  }
  return false;
}

/** Basic/Super accounts: { fairUse, isExtra, ... }; null/{fairUse:false} for every other plan. */
async function getFairUseNumberAllowance(userId) {
  try {
    const { getNumberAllowance } = await import("../services/dialerNumberBillingService.js");
    return await getNumberAllowance(userId);
  } catch (err) {
    console.warn("[NUMBERS] fair-use allowance check failed", err?.message || err);
    return { fairUse: false };
  }
}

const router = express.Router();
const MAX_MONTHLY_NUMBER_COST = Number(process.env.TELNYX_MAX_MONTHLY_NUMBER_COST || 3.0);
const MAX_MESSAGING_RATE = Number(process.env.TELNYX_MAX_MESSAGING_RATE || 0.02);
const MAX_MONTHLY_NUMBER_COST_NON_US = Number(
  process.env.TELNYX_MAX_MONTHLY_NUMBER_COST_NON_US || 500.0
);
const MAX_MESSAGING_RATE_NON_US = Number(
  process.env.TELNYX_MAX_MESSAGING_RATE_NON_US || 5.0
);
const ENFORCE_NON_US_COST_CAPS = String(
  process.env.TELNYX_ENFORCE_NON_US_COST_CAPS || "false"
).toLowerCase() === "true";
const REGULATORY_CACHE_TTL_MS = Number(process.env.TELNYX_REGULATORY_CACHE_TTL_MS || 600000);
const REQUIREMENT_GROUP_CACHE_TTL_MS = Number(process.env.TELNYX_REQUIREMENT_GROUP_CACHE_TTL_MS || 600000);
const PURCHASEABLE_CHECK_MAX_CANDIDATES = Number(
  process.env.TELNYX_PURCHASEABLE_CHECK_MAX_CANDIDATES || 300
);
const PURCHASEABLE_CHECK_BATCH_SIZE = Number(
  process.env.TELNYX_PURCHASEABLE_CHECK_BATCH_SIZE || 12
);

const regulatoryProbeCache = new Map();
const requirementGroupCache = new Map();
const purchasableNumberCache = new Map();

function buildComingSoonMessage(countryInfo) {
  const countryName = countryInfo?.name || "This country";
  return `${countryName} numbers are coming soon. Right now, phone number purchase is available for the United States only.`;
}

function getCacheValue(store, key) {
  const hit = store.get(key);
  if (!hit) return undefined;
  if (Date.now() > hit.expiresAt) {
    store.delete(key);
    return undefined;
  }
  return hit.value;
}

function setCacheValue(store, key, value, ttlMs) {
  store.set(key, {
    value,
    expiresAt: Date.now() + Math.max(1000, Number(ttlMs || 1000))
  });
}

function parseBooleanEnv(value, fallback = false) {
  const normalized = String(value ?? "").trim().toLowerCase();
  if (!normalized) return fallback;
  return ["1", "true", "yes", "on"].includes(normalized);
}

/**
 * Inbound routing must use a dedicated inbound connection (typically Call Control / TeXML app).
 * Do not silently reuse outbound WebRTC credential connection unless explicitly opted in.
 */
function getInboundVoiceConnectionId() {
  const explicit = String(process.env.TELNYX_INBOUND_CONNECTION_ID || "").trim();
  if (explicit) return explicit;

  const allowLegacy = parseBooleanEnv(
    process.env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND,
    false
  );
  if (allowLegacy) {
    return String(process.env.TELNYX_CONNECTION_ID || "").trim();
  }
  return "";
}

function getNumberCostLimits(countryCode = "US") {
  const normalized = String(countryCode || "US").toUpperCase();
  if (normalized === "US") {
    return {
      monthlyLimit: MAX_MONTHLY_NUMBER_COST,
      messagingLimit: MAX_MESSAGING_RATE
    };
  }
  return {
    monthlyLimit: MAX_MONTHLY_NUMBER_COST_NON_US,
    messagingLimit: MAX_MESSAGING_RATE_NON_US
  };
}

function normalizeDigits(value) {
  return String(value || "").replace(/\D/g, "");
}

function normalizePhoneNumberForOrder(value) {
  const input = String(value || "").trim();
  if (!input) return "";

  const compact = input.replace(/[^\d+]/g, "");
  if (compact.startsWith("+")) {
    return `+${compact.slice(1).replace(/\D/g, "")}`;
  }
  if (compact.startsWith("00")) {
    return `+${compact.slice(2).replace(/\D/g, "")}`;
  }

  const digits = compact.replace(/\D/g, "");
  return digits ? `+${digits}` : input;
}

function resolveSupportedCountryCode(value) {
  if (!value) return null;
  const normalized = String(value).trim();
  const byCode = getCountryByCode(normalized);
  if (byCode?.code) {
    return byCode.code;
  }
  const byName = getSupportedCountries().find(
    (country) => String(country.name || "").toLowerCase() === normalized.toLowerCase()
  );
  return byName?.code || null;
}

function matchesRequestedCountry(numberData, requestedCountryCode) {
  const requested = resolveSupportedCountryCode(requestedCountryCode);
  if (!requested) return true;

  const rawSignals = [
    numberData?.country_code,
    numberData?.country,
    numberData?.region_information?.country_code,
    numberData?.region_information?.country,
    numberData?.region_information?.country_name,
    numberData?.region_information?.country_iso
  ].filter(Boolean);

  const resolvedSignals = rawSignals
    .map((signal) => resolveSupportedCountryCode(signal))
    .filter(Boolean);

  // If Telnyx does not provide explicit country metadata, trust the country filter.
  if (!resolvedSignals.length) return true;
  return resolvedSignals.includes(requested);
}

function dedupeNumbersByPhone(rawNumbers = []) {
  const map = new Map();
  for (const row of rawNumbers || []) {
    const key = row?.phone_number;
    if (!key || map.has(key)) continue;
    map.set(key, row);
  }
  return Array.from(map.values());
}

async function listAvailableNumbersSafe(telnyx, { filter, size = 200 }) {
  const safeSize = Math.min(Math.max(1, Number(size || 200)), 200);
  const attempts = [
    { filter: filter || {} },
    { filter: { ...(filter || {}), limit: safeSize } },
    { filter: filter || {}, page: { size: safeSize } }
  ];

  let lastError = null;
  for (const payload of attempts) {
    try {
      const response = await telnyx.availablePhoneNumbers.list(payload);
      return response?.data || [];
    } catch (err) {
      lastError = err;
    }
  }

  console.warn("Available number lookup failed:", extractTelnyxErrorMessage(lastError));
  return [];
}

function buildPhoneFilterVariants(requestedDigits = "") {
  const suffixes = Array.from(
    new Set([
      requestedDigits,
      requestedDigits.slice(-10),
      requestedDigits.slice(-8),
      requestedDigits.slice(-6)
    ].filter((value) => value && value.length >= 4))
  );

  return suffixes.map((suffix) => ({
    phone_number: { contains: suffix }
  }));
}

async function listCountryWideCandidates(telnyx, countryCode) {
  const filters = [
    { country_code: countryCode, features: ["voice", "sms"], quickship: true, reservable: true },
    { country_code: countryCode, features: ["voice"], quickship: true, reservable: true },
    { country_code: countryCode, quickship: true },
    { country_code: countryCode, features: ["voice", "sms"] },
    { country_code: countryCode, features: ["voice"] },
    { country_code: countryCode }
  ];

  let rows = [];
  for (const filter of filters) {
    const chunk = await listAvailableNumbersSafe(telnyx, {
      filter,
      size: 500
    });
    if (chunk.length) {
      rows = dedupeNumbersByPhone([...rows, ...chunk]);
    }
    if (rows.length >= 500) {
      break;
    }
  }
  return rows;
}

function hasMeaningfulValue(value) {
  if (value === null || value === undefined) return false;
  if (typeof value === "boolean") return value;
  if (Array.isArray(value)) return value.length > 0;
  if (typeof value === "object") return Object.keys(value).length > 0;
  if (typeof value === "string") return value.trim().length > 0;
  return true;
}

function hasRegulatoryRequirementSignals(numberData = {}) {
  const requirementFields = [
    numberData.requirement_group_id,
    numberData.requirements,
    numberData.regulatory_requirements,
    numberData.regulatory_requirement,
    numberData.requirement_types,
    numberData.regulatory_bundle_requirements,
    numberData.compliance_requirements,
    numberData.number_requirements
  ];

  if (requirementFields.some(hasMeaningfulValue)) {
    return true;
  }

  const nestedRequirementFields = [
    numberData.region_information?.requirements,
    numberData.region_information?.regulatory_requirements,
    numberData.region_information?.regulatory_requirement
  ];

  return nestedRequirementFields.some(hasMeaningfulValue);
}

function isInstantPurchasableNumber(numberData = {}) {
  // Require predictable inventory behavior so users don't click numbers
  // that are likely to fail immediately.
  // Some countries return only best_effort/non-reservable inventory even when
  // those numbers are still purchasable. Keep this check permissive and defer
  // strict gating to purchase-time validations.
  if (numberData.quickship === false && numberData.reservable === false) return false;
  return true;
}

function isAllowedNumberType(numberType, countryCode = "US") {
  if (!numberType) return true;
  const normalizedType = String(numberType).toLowerCase();
  const normalizedCountry = String(countryCode || "US").toUpperCase();

  const commonAllowed = new Set(["local", "geographic"]);
  // Keep US strict. For international markets, Telnyx types vary widely and
  // can still be valid/purchasable, so do not hard-block by type.
  if (normalizedCountry !== "US") {
    return true;
  }
  return commonAllowed.has(normalizedType);
}

function normalizePhoneNumberType(numberType, countryCode = "US") {
  const normalizedCountry = String(countryCode || "US").toUpperCase();
  const normalizedType = String(numberType || "").toLowerCase();

  if (["local", "geographic", "fixed_line", "fixed line", "fixedline"].includes(normalizedType)) {
    return "local";
  }
  if (["mobile"].includes(normalizedType)) {
    return "mobile";
  }
  if (["national"].includes(normalizedType)) {
    return "national";
  }
  if (["shared_cost", "shared cost"].includes(normalizedType)) {
    return "shared_cost";
  }
  if (["toll_free", "toll-free", "toll free"].includes(normalizedType)) {
    return "toll_free";
  }

  // Prefer local as default if type is unknown.
  if (normalizedCountry === "US") return "local";
  return "local";
}

function normalizeRegionInformation(value) {
  if (!value) return null;
  if (Array.isArray(value)) {
    return value[0] || null;
  }
  if (typeof value === "object") {
    return value;
  }
  return null;
}

function extractFeatureNames(numberData = {}) {
  const rawFeatures = numberData.features || numberData.capabilities || [];
  if (!Array.isArray(rawFeatures)) return [];
  return rawFeatures
    .map((item) => {
      if (typeof item === "string") return item.toLowerCase();
      if (item && typeof item === "object") {
        const name = item.name || item.feature || item.type;
        return String(name || "").toLowerCase();
      }
      return "";
    })
    .filter(Boolean);
}

function extractNumberType(numberData = {}) {
  return (
    numberData.number_type ||
    numberData.type ||
    numberData.phone_number_type ||
    null
  );
}

function extractMonthlyCost(numberData = {}) {
  const costInfoMonthly =
    numberData.cost_information?.monthly_cost ||
    numberData.costInformation?.monthly_cost ||
    numberData.cost_information?.monthly ||
    null;
  const val = Number(
    costInfoMonthly ??
      numberData.monthly_cost ??
      numberData.monthly_rate ??
      numberData.cost?.monthly ??
      normalizeRegionInformation(numberData.region_information)?.monthly_cost ??
      numberData.pricing?.monthly ??
      0
  );
  return Number.isFinite(val) ? val : 0;
}

function extractMessagingRate(numberData = {}) {
  const val = Number(
    numberData.messaging_rate ??
      numberData.cost?.messaging ??
      numberData.pricing?.messaging ??
      normalizeRegionInformation(numberData.region_information)?.messaging_rate ??
      0
  );
  return Number.isFinite(val) ? val : 0;
}

function buildPhoneNumberIdentifierCandidates({ phoneNumberId, phoneNumber }) {
  const candidates = [];

  const pushCandidate = (value, type) => {
    const normalized = String(value || "").trim();
    if (!normalized) return;
    if (candidates.some((entry) => entry.value === normalized)) return;
    candidates.push({ value: normalized, type });
  };

  pushCandidate(phoneNumberId, "id");
  pushCandidate(phoneNumber, "number");

  return candidates;
}

async function updateTelnyxPhoneVoiceConnection({
  telnyx,
  phoneNumberId,
  phoneNumber,
  connectionId
}) {
  const candidates = buildPhoneNumberIdentifierCandidates({ phoneNumberId, phoneNumber });
  if (!candidates.length) {
    throw new Error("No Telnyx phone number identifier available");
  }

  let lastError = null;
  const attemptErrors = [];

  for (const candidate of candidates) {
    try {
      const response = await telnyx.phoneNumbers.update(candidate.value, {
        connection_id: connectionId
      });
      return {
        identifierType: candidate.type,
        identifierValue: candidate.value,
        data: response?.data || null
      };
    } catch (err) {
      lastError = err;
      attemptErrors.push(`${candidate.type}:${extractTelnyxErrorMessage(err)}`);
    }
  }

  const failure = new Error(
    `Unable to set voice connection (${attemptErrors.join(" | ")})`
  );
  failure.cause = lastError;
  throw failure;
}

async function retrieveTelnyxPhoneNumberDetails({
  telnyx,
  phoneNumberId,
  phoneNumber
}) {
  const candidates = buildPhoneNumberIdentifierCandidates({ phoneNumberId, phoneNumber });
  if (!candidates.length) {
    throw new Error("No Telnyx phone number identifier available");
  }

  let lastError = null;
  const attemptErrors = [];

  for (const candidate of candidates) {
    try {
      const response = await telnyx.phoneNumbers.retrieve(candidate.value);
      return {
        identifierType: candidate.type,
        identifierValue: candidate.value,
        data: response?.data || null
      };
    } catch (err) {
      lastError = err;
      attemptErrors.push(`${candidate.type}:${extractTelnyxErrorMessage(err)}`);
    }
  }

  const failure = new Error(
    `Unable to retrieve Telnyx number details (${attemptErrors.join(" | ")})`
  );
  failure.cause = lastError;
  throw failure;
}

function resolveOrderedNumberId(orderData, fallbackNumber) {
  const nestedNumber =
    orderData?.phone_numbers?.[0]?.id ||
    orderData?.phone_numbers?.[0]?.phone_number_id ||
    orderData?.phone_numbers?.[0]?.phone_number ||
    orderData?.data?.phone_numbers?.[0]?.id ||
    orderData?.data?.phone_numbers?.[0]?.phone_number_id ||
    orderData?.data?.phone_numbers?.[0]?.phone_number;

  return nestedNumber || fallbackNumber;
}

function buildOrderPhoneNumberPayload(phoneNumber, options = {}) {
  const payload = { phone_number: phoneNumber };
  if (options.requirementGroupId) {
    payload.requirement_group_id = options.requirementGroupId;
  }
  return payload;
}

async function createNumberOrderWithFallback(telnyx, phoneNumber, options = {}) {
  const enrichedPayload = buildOrderPhoneNumberPayload(phoneNumber, options);
  const baseOrderMeta = {};
  if (options.connectionId) {
    baseOrderMeta.connection_id = options.connectionId;
  }
  if (options.messagingProfileId) {
    baseOrderMeta.messaging_profile_id = options.messagingProfileId;
  }
  const attempts = [
    {
      ...baseOrderMeta,
      phone_numbers: [enrichedPayload]
    },
    {
      ...baseOrderMeta,
      phone_numbers: [{ phone_number: phoneNumber }]
    },
    { phone_numbers: [{ phone_number: phoneNumber }] },
    { phone_numbers: [phoneNumber] }
  ];

  let lastError = null;
  for (const payload of attempts) {
    try {
      return await telnyx.numberOrders.create(payload);
    } catch (err) {
      lastError = err;
      console.warn("Number order attempt failed:", extractTelnyxErrorMessage(err));
    }
  }

  throw lastError || new Error("Failed to create Telnyx number order");
}

async function lookupNumberCandidateForPurchase({
  telnyx,
  countryCode,
  phoneNumber
}) {
  const requestedDigits = normalizeDigits(phoneNumber);
  if (!requestedDigits) return null;

  const phoneFilterVariants = buildPhoneFilterVariants(requestedDigits);
  const exactAttempts = [
    ...phoneFilterVariants.map((phoneFilter) => ({
      country_code: countryCode,
      ...phoneFilter
    })),
    ...phoneFilterVariants
  ];

  for (const filter of exactAttempts) {
    const exactRows = await listAvailableNumbersSafe(telnyx, { filter, size: 500 });
    if (!exactRows.length) continue;
    const exactMatch = exactRows.find(
      (item) => normalizeDigits(item?.phone_number) === requestedDigits
    );
    if (exactMatch) {
      return exactMatch;
    }
  }

  const countryRows = await listCountryWideCandidates(telnyx, countryCode);
  const countryMatch = countryRows.find(
    (item) => normalizeDigits(item?.phone_number) === requestedDigits
  );
  if (countryMatch) {
    return countryMatch;
  }

  return null;
}

async function getApprovedRequirementGroupId({
  telnyx,
  countryCode,
  numberType,
  allowCreate = true
}) {
  const normalizedType = normalizePhoneNumberType(numberType, countryCode);
  const cacheKey = `${String(countryCode || "").toUpperCase()}|${normalizedType}`;
  const cached = getCacheValue(requirementGroupCache, cacheKey);
  if (typeof cached !== "undefined") {
    return cached;
  }

  const candidateTypes = Array.from(
    new Set([normalizedType, "local", "mobile", "national", "shared_cost"].filter(Boolean))
  );

  for (const type of candidateTypes) {
    try {
      const groupsResponse = await telnyx.requirementGroups.list({
        filter: {
          action: "ordering",
          country_code: countryCode,
          phone_number_type: type,
          status: "approved"
        }
      });
      const groups = Array.isArray(groupsResponse)
        ? groupsResponse
        : groupsResponse?.data || [];
      if (Array.isArray(groups) && groups.length > 0) {
        const id = groups[0]?.id || null;
        setCacheValue(requirementGroupCache, cacheKey, id, REQUIREMENT_GROUP_CACHE_TTL_MS);
        return id;
      }
    } catch (err) {
      console.warn(
        `Requirement group lookup failed for ${countryCode}/${type}:`,
        extractTelnyxErrorMessage(err)
      );
    }
  }

  try {
    const fallbackResponse = await telnyx.requirementGroups.list({
      filter: {
        action: "ordering",
        country_code: countryCode,
        status: "approved"
      }
    });
    const fallback = Array.isArray(fallbackResponse)
      ? fallbackResponse
      : fallbackResponse?.data || [];
    if (Array.isArray(fallback) && fallback.length > 0) {
      const id = fallback[0]?.id || null;
      setCacheValue(requirementGroupCache, cacheKey, id, REQUIREMENT_GROUP_CACHE_TTL_MS);
      return id;
    }
  } catch (err) {
    console.warn(
      `Requirement group fallback lookup failed for ${countryCode}:`,
      extractTelnyxErrorMessage(err)
    );
  }

  if (allowCreate) {
    // Auto-create requirement group when possible (works in countries
    // where no extra docs are needed and group can be approved instantly).
    for (const type of candidateTypes) {
      try {
        const created = await telnyx.requirementGroups.create({
          action: "ordering",
          country_code: countryCode,
          phone_number_type: type,
          customer_reference: `auto-${countryCode}-${type}-${Date.now()}`
        });
        const createdGroup = created?.data || created;
        if (createdGroup?.id && createdGroup?.status === "approved") {
          setCacheValue(
            requirementGroupCache,
            cacheKey,
            createdGroup.id,
            REQUIREMENT_GROUP_CACHE_TTL_MS
          );
          return createdGroup.id;
        }
      } catch (err) {
        console.warn(
          `Requirement group auto-create failed for ${countryCode}/${type}:`,
          extractTelnyxErrorMessage(err)
        );
      }
    }
  }

  setCacheValue(requirementGroupCache, cacheKey, null, 120000);
  return null;
}

async function getRegulatoryRequirementsForNumber({ telnyx, phoneNumber }) {
  const normalizedPhone = normalizePhoneNumberForOrder(phoneNumber);
  if (!normalizedPhone) {
    return { requirements: [], hasRequirements: false, record: null, lookupUnavailable: false };
  }

  const cached = getCacheValue(regulatoryProbeCache, normalizedPhone);
  if (typeof cached !== "undefined") {
    return cached;
  }

  try {
    const response = await telnyx.phoneNumbersRegulatoryRequirements.retrieve({
      filter: { phone_number: normalizedPhone }
    });
    const rows = response?.data || [];
    const normalizedInput = normalizeDigits(normalizedPhone);
    const selectedRow =
      rows.find((row) => normalizeDigits(row?.phone_number) === normalizedInput) ||
      rows[0] ||
      null;
    const requirements = selectedRow?.regulatory_requirements || [];
    const payload = {
      requirements,
      hasRequirements: requirements.length > 0,
      record: selectedRow,
      lookupUnavailable: false
    };
    setCacheValue(regulatoryProbeCache, normalizedPhone, payload, REGULATORY_CACHE_TTL_MS);
    return payload;
  } catch (err) {
    // Not all accounts/regions expose this endpoint consistently.
    console.warn("Regulatory requirement lookup failed:", extractTelnyxErrorMessage(err));
    const payload = {
      requirements: [],
      hasRequirements: false,
      record: null,
      lookupUnavailable: true
    };
    setCacheValue(regulatoryProbeCache, normalizedPhone, payload, 120000);
    return payload;
  }
}

async function isNumberPurchaseReady({
  telnyx,
  countryCode,
  number,
  allowRequirementGroupCreate = false
}) {
  const normalizedCountry = String(countryCode || "").toUpperCase();
  const phone = normalizePhoneNumberForOrder(number?.phone_number);
  if (!phone) return false;

  const cacheKey = `${normalizedCountry}|${phone}|${allowRequirementGroupCreate ? "create" : "nocreate"}`;
  const cached = getCacheValue(purchasableNumberCache, cacheKey);
  if (typeof cached !== "undefined") {
    return cached;
  }

  // Soft inventory checks first.
  if (normalizedCountry === "US" && !isInstantPurchasableNumber(number)) {
    setCacheValue(purchasableNumberCache, cacheKey, false, 120000);
    return false;
  }

  const numberType = extractNumberType(number);

  if (!isAllowedNumberType(numberType, normalizedCountry)) {
    setCacheValue(purchasableNumberCache, cacheKey, false, 120000);
    return false;
  }

  const regulatoryProbe = await getRegulatoryRequirementsForNumber({
    telnyx,
    phoneNumber: phone
  });

  const requirementSignal = hasRegulatoryRequirementSignals(number);
  const requiresRegulatoryBundle = requirementSignal || regulatoryProbe.hasRequirements;

  // If regulatory endpoint is unavailable and no explicit requirement signal exists,
  // do not block purchase readiness at this stage.
  if (regulatoryProbe.lookupUnavailable && !requiresRegulatoryBundle) {
    setCacheValue(purchasableNumberCache, cacheKey, true, 120000);
    return true;
  }

  if (!requiresRegulatoryBundle) {
    setCacheValue(purchasableNumberCache, cacheKey, true, REGULATORY_CACHE_TTL_MS);
    return true;
  }

  const requirementGroupId =
    number?.requirement_group_id ||
    number?.requirements_group_id ||
    (await getApprovedRequirementGroupId({
      telnyx,
      countryCode: normalizedCountry,
      numberType,
      allowCreate: allowRequirementGroupCreate
    }));

  const ok = Boolean(requirementGroupId);
  setCacheValue(purchasableNumberCache, cacheKey, ok, ok ? REGULATORY_CACHE_TTL_MS : 120000);
  return ok;
}

async function selectPurchaseReadyNumbers({
  telnyx,
  countryCode,
  candidates,
  limit = 50,
  allowRequirementGroupCreate = false
}) {
  const selected = [];
  const safeCandidates = Array.isArray(candidates) ? candidates : [];
  if (!safeCandidates.length) {
    return selected;
  }

  const batchSize = Math.max(1, PURCHASEABLE_CHECK_BATCH_SIZE);
  const maxCandidates = Math.max(limit, PURCHASEABLE_CHECK_MAX_CANDIDATES);

  for (let index = 0; index < safeCandidates.length && index < maxCandidates; index += batchSize) {
    if (selected.length >= limit) {
      break;
    }

    const batch = safeCandidates.slice(index, index + batchSize);
    const checks = await Promise.all(
      batch.map(async (candidate) => {
        try {
          const ready = await isNumberPurchaseReady({
            telnyx,
            countryCode,
            number: candidate,
            allowRequirementGroupCreate
          });
          return { candidate, ready };
        } catch (err) {
          console.warn(
            "Purchase-ready precheck failed:",
            candidate?.phone_number,
            extractTelnyxErrorMessage(err)
          );
          return { candidate, ready: false };
        }
      })
    );

    for (const entry of checks) {
      if (entry.ready) {
        selected.push(entry.candidate);
      }
      if (selected.length >= limit) {
        break;
      }
    }
  }

  return selected;
}

function sanitizeSearchCandidateForPurchase(number, countryCode) {
  const normalizedPhone = normalizePhoneNumberForOrder(number?.phone_number);
  if (!normalizedPhone) return null;

  return {
    ...number,
    phone_number: normalizedPhone,
    monthly_cost: extractMonthlyCost(number),
    messaging_rate: extractMessagingRate(number),
    number_type: extractNumberType(number),
    region_information: normalizeRegionInformation(number?.region_information),
    features: extractFeatureNames(number),
    countryCode: countryCode
  };
}

async function findAlternativePurchaseNumber({
  telnyx,
  countryCode,
  excludePhoneNumber,
  limit = 1
}) {
  const normalizedCountry = String(countryCode || "").toUpperCase();
  const { monthlyLimit, messagingLimit } = getNumberCostLimits(normalizedCountry);
  const enforceCostCaps = normalizedCountry === "US" || ENFORCE_NON_US_COST_CAPS;
  const excludeDigits = normalizeDigits(excludePhoneNumber);

  const rawCandidates = await listCountryWideCandidates(telnyx, normalizedCountry);

  if (!rawCandidates.length) return null;

  const filtered = rawCandidates
    .map((row) => sanitizeSearchCandidateForPurchase(row, normalizedCountry))
    .filter(Boolean)
    .filter((row) => {
      if (normalizeDigits(row.phone_number) === excludeDigits) return false;
      if (!matchesRequestedCountry(row, normalizedCountry)) return false;
      if (!isInstantPurchasableNumber(row)) return false;
      if (!isAllowedNumberType(row.number_type, normalizedCountry)) return false;

      const cleanNumber = normalizeDigits(row.phone_number);
      if (cleanNumber.length < 7) return false;

      const carrierGroup = String(
        row.carrier?.group ||
          row.carrier_group ||
          row.carrier?.carrier_group ||
          normalizeRegionInformation(row.region_information)?.carrier_group ||
          ""
      ).toUpperCase();
      if (["C", "D", "E", "F", "G", "H"].includes(carrierGroup)) return false;

      if (enforceCostCaps && row.monthly_cost > monthlyLimit) return false;
      if (enforceCostCaps && row.messaging_rate > messagingLimit) return false;

      if (row.premium === true || row.is_premium === true) return false;
      if (row.features.some((f) => f === "premium_routing" || f === "toll_free")) return false;

      return true;
    })
    .sort((a, b) => a.monthly_cost - b.monthly_cost)
    .slice(0, Math.max(limit * 10, 20));

  if (!filtered.length) return null;

  const ready = await selectPurchaseReadyNumbers({
    telnyx,
    countryCode: normalizedCountry,
    candidates: filtered,
    limit: Math.max(limit * 3, 3),
    allowRequirementGroupCreate: true
  });

  return ready[0] || filtered[0] || null;
}

function summarizeOrderFailure(orderData) {
  const status = String(orderData?.status || "").toLowerCase();
  const requirementsMet = orderData?.requirements_met;
  const phoneRows = orderData?.phone_numbers || [];
  const failedRow = phoneRows.find((row) => String(row?.status || "").toLowerCase() === "failure");

  if (failedRow?.requirements_status) {
    return `Order failed: requirement status ${failedRow.requirements_status}`;
  }
  if (failedRow?.regulatory_requirements?.length) {
    return "Order failed: regulatory requirements are missing or not approved";
  }
  if (status === "failure") {
    return "Order failed on Telnyx";
  }
  if (requirementsMet === false) {
    return "Order requirements are not met";
  }
  return null;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

async function waitForNumberOrderSettlement(telnyx, orderResponse) {
  let latest = orderResponse?.data || orderResponse || null;
  const orderId = latest?.id || null;
  if (!latest || !orderId) {
    return { order: latest, state: "unknown", failure: null };
  }

  // Short polling window for async settlement.
  for (let attempt = 0; attempt < 7; attempt += 1) {
    const status = String(latest?.status || "").toLowerCase();
    if (status === "success") {
      return { order: latest, state: "success", failure: null };
    }
    if (status === "failure") {
      return { order: latest, state: "failure", failure: summarizeOrderFailure(latest) };
    }

    if (attempt < 6) {
      await sleep(1400);
      try {
        const refreshed = await telnyx.numberOrders.retrieve(orderId);
        latest = refreshed?.data || refreshed || latest;
      } catch (err) {
        console.warn("Could not refresh number order status:", extractTelnyxErrorMessage(err));
        break;
      }
    }
  }

  const finalFailure = summarizeOrderFailure(latest);
  if (finalFailure) {
    return { order: latest, state: "failure", failure: finalFailure };
  }
  return { order: latest, state: "pending", failure: null };
}

function buildWhitelistedDestinations(countryInfo) {
  return Array.from(new Set([countryInfo?.telnyxCode, "US", "CA"].filter(Boolean)));
}

/** Outbound SMS destinations when international mode is on (override narrow US/CA profiles). */
function buildInternationalMessagingWhitelist(countryInfo) {
  const fromEnv = String(process.env.TELNYX_MESSAGING_WHITELIST_DESTINATIONS || "").trim();
  if (fromEnv) {
    return Array.from(
      new Set(
        fromEnv
          .split(/[,;\s]+/)
          .map((c) => c.trim().toUpperCase())
          .filter(Boolean)
      )
    );
  }
  const codes = new Set(
    getSupportedCountries()
      .map((c) => c.iso2 || c.code)
      .filter(Boolean)
  );
  if (countryInfo?.telnyxCode) codes.add(String(countryInfo.telnyxCode).toUpperCase());
  codes.add("US");
  codes.add("CA");
  return Array.from(codes);
}

async function ensureUserMessagingProfile({ telnyx, user, countryInfo, webhookUrl }) {
  const restrictDestinations = isSameCountryOutboundOnlyEnabled();
  const destinations = restrictDestinations ? buildWhitelistedDestinations(countryInfo) : [];
  const internationalDestinations = restrictDestinations
    ? []
    : buildInternationalMessagingWhitelist(countryInfo);
  const updatePayload = {};
  if (webhookUrl) {
    updatePayload.webhook_url = webhookUrl;
    updatePayload.webhook_failover_url = webhookUrl;
    updatePayload.webhook_api_version = "2";
  }
  if (restrictDestinations && destinations.length) {
    updatePayload.whitelisted_destinations = destinations;
  } else if (!restrictDestinations && internationalDestinations.length) {
    updatePayload.whitelisted_destinations = internationalDestinations;
  }

  if (user.messagingProfileId) {
    try {
      if (Object.keys(updatePayload).length > 0) {
        await telnyx.messaging.messagingProfiles.update(user.messagingProfileId, updatePayload);
      }
      return user.messagingProfileId;
    } catch (err) {
      const msg = extractTelnyxErrorMessage(err);
      console.warn(`⚠️ Could not update messaging profile ${user.messagingProfileId}: ${msg}`);
      // If profile still exists but update failed (permissions/validation), keep current ID.
      if (!/not found|does not exist|invalid/i.test(msg)) {
        return user.messagingProfileId;
      }
      user.messagingProfileId = null;
      await user.save();
    }
  }

  const baseCreatePayload = {
    name: `user-${user._id}`
  };
  if (webhookUrl) {
    baseCreatePayload.webhook_url = webhookUrl;
    baseCreatePayload.webhook_failover_url = webhookUrl;
    baseCreatePayload.webhook_api_version = "2";
  }

  const createAttempts = restrictDestinations
    ? [
        {
          ...baseCreatePayload,
          whitelisted_destinations: destinations,
        },
        {
          ...baseCreatePayload,
          whitelisted_destinations: ["US", "CA"],
        },
        baseCreatePayload,
      ]
    : [
        {
          ...baseCreatePayload,
          whitelisted_destinations: internationalDestinations,
        },
        baseCreatePayload,
        {
          ...baseCreatePayload,
          whitelisted_destinations: buildWhitelistedDestinations(countryInfo),
        },
        {
          ...baseCreatePayload,
          whitelisted_destinations: ["US", "CA"],
        },
      ];

  let lastError = null;
  for (const payload of createAttempts) {
    try {
      const profile = await telnyx.messaging.messagingProfiles.create(payload);
      const profileId = profile?.data?.id || null;
      if (profileId) {
        user.messagingProfileId = profileId;
        await user.save();
      }
      return profileId;
    } catch (err) {
      lastError = err;
      console.warn("Messaging profile create attempt failed:", extractTelnyxErrorMessage(err));
    }
  }

  if (lastError) {
    console.warn("⚠️ Could not create messaging profile:", extractTelnyxErrorMessage(lastError));
  }
  return null;
}

async function attachNumberToMessagingProfile({ telnyx, profileId, phoneNumber }) {
  if (!profileId) {
    return {
      attached: false,
      warning: "Messaging profile not configured. Number purchased but SMS profile attach is pending."
    };
  }

  try {
    await telnyx.messaging.messagingProfiles.phoneNumbers.create(profileId, {
      phone_number: phoneNumber
    });
    return { attached: true, warning: null };
  } catch (err) {
    const msg = extractTelnyxErrorMessage(err);
    if (/already|exists|duplicate|associated/i.test(msg)) {
      return { attached: true, warning: null };
    }
    return { attached: false, warning: msg };
  }
}

function normalizePurchaseFailure(err) {
  const raw = extractTelnyxErrorMessage(err);
  const message = raw || "Failed to purchase number";

  if (/regulatory|requirement|bundle|compliance|document/i.test(message)) {
    return {
      status: 409,
      message:
        "This number needs regulatory verification and cannot be instant-purchased. Please choose another available number."
    };
  }
  if (/number limit reached|active subscription required|phone number required|not eligible|not available/i.test(message)) {
    return { status: 400, message };
  }
  if (/already|reserved|inventory|unavailable|taken/i.test(message)) {
    return { status: 409, message };
  }
  if (/insufficient|balance|funds|payment required/i.test(message)) {
    return { status: 402, message };
  }
  if (/forbidden|permission|unauthorized/i.test(message)) {
    return { status: 403, message };
  }

  return { status: 500, message };
}

/**
 * GET /api/numbers/search
 * Search for available numbers with STRICT cost filters
 * Only returns cheapest local numbers (carrier group A or B, no premium features)
 */
router.get(
  "/search",
  authenticateUser,
  loadSubscription,
  numberSearchLimit,
  async (req, res) => {
    try {
      if (rejectUnpaidNumberAccess(req, res)) return;

      // HARD STOP — LIMIT CHECK (Basic/Super: extra numbers allowed at $3.99/mo from the wallet)
      const numberAllowance = await getFairUseNumberAllowance(req.userId);
      const maxNumbers = req.subscription.limits?.numbersTotal || 1;
      if (!numberAllowance?.fairUse && req.subscription.numbers.length >= maxNumbers) {
        return res.status(400).json({ error: "Number limit reached" });
      }

      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const { areaCode, searchPattern, country } = req.query;
      
      // Validate and get country code (default to US for backward compatibility)
      let countryCode = "US";
      let countryInfo = getCountryByCode("US");
      
      if (country) {
        const requestedCountry = getCountryByCode(country);
        if (!requestedCountry || !isCountrySupported(country)) {
          return res.status(400).json({ 
            error: `Country not supported. Supported countries: ${getSupportedCountries().map(c => c.name).join(", ")}` 
          });
        }
        countryCode = requestedCountry.telnyxCode;
        countryInfo = requestedCountry;
      }

      if (!isNumberProvisioningEnabledCountry(countryInfo.code)) {
        return res.json({
          success: true,
          numbers: [],
          count: 0,
          country: countryInfo.name,
          countryCode: countryInfo.code,
          comingSoon: true,
          message: buildComingSoonMessage(countryInfo)
        });
      }
      
      const normalizedCountryCode = String(countryCode).toUpperCase();
      const isUS = normalizedCountryCode === "US";
      const hasUSAreaCode = isUS && areaCode && /^\d{3}$/.test(areaCode);
      const numericSearchPattern = normalizeDigits(searchPattern);
      const { monthlyLimit, messagingLimit } = getNumberCostLimits(countryInfo?.code || "US");
      const enforceCostCaps = isUS || ENFORCE_NON_US_COST_CAPS;

      const pushResults = async (attemptFilter, pageSize = 200) => {
        const rows = await listAvailableNumbersSafe(telnyx, {
          filter: attemptFilter,
          size: pageSize
        });
        return rows;
      };

      let allResults = [];

      if (hasUSAreaCode) {
        const usAreaCodeFilters = [
          { country_code: "US", npa: areaCode, features: ["voice", "sms"], quickship: true },
          { country_code: "US", npa: areaCode, features: ["voice"] },
          { country_code: "US", npa: areaCode }
        ];
        for (const attempt of usAreaCodeFilters) {
          const rows = await pushResults(attempt, 200);
          if (rows.length) {
            allResults = dedupeNumbersByPhone([...allResults, ...rows]);
          }
        }
      } else if (isUS) {
        // US fallback: popular area-codes first, then broad country search.
        const popularAreaCodes = ["212", "310", "415", "646", "213", "323", "424", "818", "347", "929"];
        const usAreaCodeFilters = (npa) => ([
          { country_code: "US", npa, features: ["voice", "sms"], quickship: true },
          { country_code: "US", npa, features: ["voice"] },
          { country_code: "US", npa }
        ]);
        for (const npa of popularAreaCodes.slice(0, 6)) {
          for (const attempt of usAreaCodeFilters(npa)) {
            const rows = await pushResults(attempt, 80);
            if (rows.length) {
              allResults = dedupeNumbersByPhone([...allResults, ...rows]);
            }
          }
          if (allResults.length >= 180) {
            break;
          }
        }

        if (!allResults.length) {
          allResults = await listCountryWideCandidates(telnyx, "US");
        }
      } else {
        // Non-US: always query the selected country directly (no US area-code assumptions).
        allResults = await listCountryWideCandidates(telnyx, normalizedCountryCode);
      }

      if (!allResults || allResults.length === 0) {
        return res.json({ numbers: [] });
      }

      // RELAXED FILTERING - Allow more numbers but still prioritize cheapest
      // This is the cost control layer but less restrictive
      const isNonUSCountry = String(countryInfo.code || "US").toUpperCase() !== "US";
      const candidateNumbers = allResults
        .filter(num => {
          // Must have phone_number
          if (!num.phone_number) {
            return false;
          }

          // Enforce country match with selected country.
          if (!matchesRequestedCountry(num, countryInfo.code)) {
            return false;
          }

          // Hide numbers that are commonly non-instant-buyable
          // (regulatory/manual fulfillment required).
          if (!isNonUSCountry && !isInstantPurchasableNumber(num)) {
            return false;
          }

          // No toll-free numbers (check various field names)
          const numberType = extractNumberType(num);
          const isTollFreeType =
            numberType === "toll-free" ||
            numberType === "toll_free" ||
            numberType === "toll free" ||
            num.toll_free === true ||
            num.is_toll_free === true;
          const allowTollFree = String(countryInfo.code || "US").toUpperCase() !== "US";
          if (!allowTollFree && isTollFreeType) {
            return false;
          }

          // Keep number type consistent with country capabilities.
          if (!isAllowedNumberType(numberType, countryInfo.code)) {
            return false;
          }

          // No short codes (must be 10+ digits)
          const cleanNumber = normalizeDigits(num.phone_number);
          // Keep out short-codes while allowing international local numbers.
          if (cleanNumber.length < 7) {
            return false;
          }

          // RELAXED: Only block carrier groups C, D, E, etc. (allow A, B, or unknown)
          const carrierGroup = num.carrier?.group || 
                              num.carrier_group || 
                              num.carrier?.carrier_group ||
                              num.region_information?.carrier_group;
          if (
            String(countryInfo.code || "US").toUpperCase() === "US" &&
            carrierGroup &&
            !["A", "B", "a", "b"].includes(String(carrierGroup).toUpperCase())
          ) {
            // Only block if explicitly C or higher
            const groupUpper = String(carrierGroup).toUpperCase();
            if (['C', 'D', 'E', 'F', 'G', 'H'].includes(groupUpper)) {
              return false;
            }
          }

          // RELAXED: Only block explicit premium features
          const features = extractFeatureNames(num);
          if (
            !isNonUSCountry &&
            features.some(
              (feature) =>
                feature === "premium_routing" ||
                (!allowTollFree && (feature === "toll_free" || feature === "toll-free"))
            )
          ) {
            return false;
          }
          if (!isNonUSCountry && (num.premium === true || num.is_premium === true)) {
            return false;
          }

          // Allow up to configured monthly cap.
          const monthlyCost = extractMonthlyCost(num);
          if (enforceCostCaps && monthlyCost > monthlyLimit) {
            console.log(`🚫 COST CONTROL: Blocked expensive number ${num.phone_number}: $${monthlyCost.toFixed(2)}/month (limit: $${monthlyLimit.toFixed(2)})`);
            return false;
          }

          // Allow messaging rates up to configured cap.
          const messagingRate = extractMessagingRate(num);
          if (enforceCostCaps && messagingRate > messagingLimit) {
            console.log(`🚫 COST CONTROL: Blocked number with high messaging rate ${num.phone_number}: $${messagingRate.toFixed(4)}/msg (limit: $${messagingLimit.toFixed(4)})`);
            return false;
          }

          // Apply search pattern if provided
          if (numericSearchPattern && !cleanNumber.includes(numericSearchPattern)) {
              return false;
          }

          return true;
        })
        .map(num => ({
          phone_number: normalizePhoneNumberForOrder(num.phone_number),
          monthly_cost: extractMonthlyCost(num),
          messaging_rate: extractMessagingRate(num),
          carrier_group: num.carrier?.group || num.carrier_group || 'Unknown',
          number_type: extractNumberType(num),
          region_information: normalizeRegionInformation(num.region_information),
          features: extractFeatureNames(num),
          quickship: typeof num.quickship === "boolean" ? num.quickship : null,
          reservable: typeof num.reservable === "boolean" ? num.reservable : null,
          best_effort: typeof num.best_effort === "boolean" ? num.best_effort : null,
          requirement_group_id: num.requirement_group_id || num.requirements_group_id || null,
          country: countryInfo.name,
          countryCode: countryInfo.code
        }))
        // Sort by monthly cost (cheapest first)
        .sort((a, b) => a.monthly_cost - b.monthly_cost);

      const unfilteredFallback = allResults
        .filter((num) => !!num?.phone_number)
        .map((num) => ({
          phone_number: normalizePhoneNumberForOrder(num.phone_number),
          monthly_cost: extractMonthlyCost(num),
          messaging_rate: extractMessagingRate(num),
          carrier_group: num.carrier?.group || num.carrier_group || "Unknown",
          number_type: extractNumberType(num),
          region_information: normalizeRegionInformation(num.region_information),
          features: extractFeatureNames(num),
          quickship: typeof num.quickship === "boolean" ? num.quickship : null,
          reservable: typeof num.reservable === "boolean" ? num.reservable : null,
          best_effort: typeof num.best_effort === "boolean" ? num.best_effort : null,
          requirement_group_id: num.requirement_group_id || num.requirements_group_id || null,
          country: countryInfo.name,
          countryCode: countryInfo.code
        }))
        .sort((a, b) => a.monthly_cost - b.monthly_cost);

      const hasStrictCandidates = candidateNumbers.length > 0;
      const filteredNumbers = (hasStrictCandidates ? candidateNumbers : unfilteredFallback).slice(0, 50);

      console.log(
        `📞 Number search ${countryInfo.code}: raw=${allResults.length}, candidates=${candidateNumbers.length}, returned=${filteredNumbers.length}`
      );

      res.json({ 
        success: true,
        numbers: filteredNumbers,
        count: filteredNumbers.length,
        precheckFallback: !hasStrictCandidates && unfilteredFallback.length > 0,
        country: countryInfo.name,
        countryCode: countryInfo.code
      });
    } catch (err) {
      console.error("SEARCH NUMBERS ERROR:", err);
      res.status(500).json({ error: "Failed to search numbers", details: err.message });
    }
  }
);

/**
 * POST /api/numbers/purchase
 * Purchase a SPECIFIC number with RE-VALIDATION
 */
router.post(
  "/purchase",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    let extraNumberCharge = null;
    let purchaseLock = null;
    let telnyxOrdered = false;
    let orderedNumberIdForRollback = null;
    try {
      if (rejectUnpaidNumberAccess(req, res)) return;

      // HARD STOP — LIMIT CHECK (Basic/Super: 1 included, extra numbers $3.99/mo from the prepaid wallet)
      const numberAllowance = await getFairUseNumberAllowance(req.userId);
      const maxNumbers = req.subscription.limits?.numbersTotal || 1;
      if (!numberAllowance?.fairUse && req.subscription.numbers.length >= maxNumbers) {
        return res.status(400).json({ error: "Number limit reached" });
      }
      const isExtraFairUseNumber = Boolean(numberAllowance?.fairUse && numberAllowance.isExtra);
      if (isExtraFairUseNumber) {
        const { hasPastDueExtraNumber } = await import("../services/dialerNumberBillingService.js");
        if (await hasPastDueExtraNumber(numberAllowance.subscriptionId)) {
          return res.status(402).json({
            code: "EXTRA_NUMBER_PAST_DUE",
            error: "An extra number renewal is unpaid. Top up your prepaid wallet before buying more numbers.",
            topUpUrl: "/billing#wallet"
          });
        }
        if (req.body?.confirmExtraNumberCharge !== true) {
          return res.status(402).json({
            code: "EXTRA_NUMBER_CONFIRM",
            priceUsd: numberAllowance.priceUsd,
            included: numberAllowance.included,
            active: numberAllowance.active,
            error: "Your plan includes 1 number. Extra numbers cost $3.99/mo from your prepaid wallet. Confirm to continue."
          });
        }
      }

      const requestedPhoneNumber = String(req.body?.phoneNumber || "").trim();
      if (!requestedPhoneNumber) {
        return res.status(400).json({ error: "Phone number required" });
      }
      let phoneNumber = normalizePhoneNumberForOrder(requestedPhoneNumber);

      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      // RE-VALIDATE NUMBER BEFORE PURCHASE (CRITICAL FOR COST CONTROL)
      // Try to detect country from phone number or use provided country
      let detectedCountryCode = null;
      let countryInfo = null;
      
      // First, try to get country from request body (if provided from frontend)
      if (req.body.countryCode) {
        countryInfo = getCountryByCode(req.body.countryCode);
        if (countryInfo) {
          detectedCountryCode = countryInfo.telnyxCode;
        }
      }
      
      // If not provided, try to detect from number format
      if (!detectedCountryCode) {
        const { detectCountryFromPhoneNumber } = await import("../utils/countryUtils.js");
        const detected = detectCountryFromPhoneNumber(phoneNumber);
        if (detected) {
          countryInfo = getCountryByCode(detected);
          if (countryInfo) {
            detectedCountryCode = countryInfo.telnyxCode;
          }
        }
      }
      
      // Default to US if still not detected (backward compatibility)
      if (!detectedCountryCode) {
        detectedCountryCode = "US";
        countryInfo = getCountryByCode("US");
      }
      
      // Validate country is supported
      if (!countryInfo || !isCountrySupported(countryInfo.code)) {
        return res.status(400).json({ 
          error: `Country ${countryInfo?.name || "Unknown"} is not supported. Supported countries: ${getSupportedCountries().map(c => c.name).join(", ")}` 
        });
      }

      if (!isNumberProvisioningEnabledCountry(countryInfo.code)) {
        return res.status(403).json({
          error: buildComingSoonMessage(countryInfo),
          comingSoon: true
        });
      }
      const { monthlyLimit, messagingLimit } = getNumberCostLimits(countryInfo.code);
      const enforceCostCaps =
        String(countryInfo.code || "US").toUpperCase() === "US" || ENFORCE_NON_US_COST_CAPS;

      let validatedNumber = null;
      let validatedCarrierGroup = null;
      let validatedMonthlyCost = 0;
      let validatedMessagingRate = 0;
      let detectedNumberType = null;
      let selectedRequirementGroupId = null;

      try {
        validatedNumber = await lookupNumberCandidateForPurchase({
          telnyx,
          countryCode: detectedCountryCode,
          phoneNumber,
          maxPages: 10,
          pageSize: 250
        });

        if (!validatedNumber) {
          return res.status(409).json({
            error: "Number is no longer available. Please refresh search and choose another number."
          });
        }

        // If frontend provided selected country, enforce exact country consistency.
        if (req.body.countryCode && !matchesRequestedCountry(validatedNumber, req.body.countryCode)) {
          return res.status(400).json({
            error: "Selected number does not belong to the chosen country. Please refresh search and pick another number."
          });
        }

        if (
          String(countryInfo.code || "US").toUpperCase() === "US" &&
          !isInstantPurchasableNumber(validatedNumber)
        ) {
          return res.status(409).json({
            error: "This number requires manual regulatory setup and cannot be instant-purchased. Please select another number."
          });
        }

        // HARD BLOCK CHECKS - Same logic as search endpoint for consistency
        // Must have phone_number
        if (!validatedNumber.phone_number) {
          return res.status(400).json({ error: "Invalid number data" });
        }

        // No toll-free numbers
        const numberType = extractNumberType(validatedNumber);
        detectedNumberType = numberType;
        const isTollFreeType =
          numberType === "toll-free" ||
          numberType === "toll_free" ||
          numberType === "toll free" ||
          validatedNumber.toll_free === true ||
          validatedNumber.is_toll_free === true;
        const allowTollFree = String(countryInfo.code || "US").toUpperCase() !== "US";
        const isNonUSCountry = String(countryInfo.code || "US").toUpperCase() !== "US";
        if (!allowTollFree && isTollFreeType) {
          return res.status(403).json({ 
            error: "Number not eligible: Toll-free numbers not allowed" 
          });
        }

        // Keep number type consistent with country capabilities.
        if (!isAllowedNumberType(numberType, countryInfo.code)) {
          return res.status(403).json({ 
            error: `Number not eligible: Unsupported number type (${numberType}) for instant purchase` 
          });
        }

        // No short codes
        const cleanNumber = validatedNumber.phone_number.replace(/\D/g, '');
        if (cleanNumber.length < 7) {
          return res.status(403).json({ 
            error: "Number not eligible: Short codes not allowed" 
          });
        }

        // Allow A, B, or unknown. Block explicit C and above.
        validatedCarrierGroup =
          validatedNumber.carrier?.group ||
          validatedNumber.carrier_group ||
          validatedNumber.carrier?.carrier_group ||
          normalizeRegionInformation(validatedNumber.region_information)?.carrier_group ||
          null;
        if (validatedCarrierGroup && !isNonUSCountry) {
          const groupUpper = String(validatedCarrierGroup).toUpperCase();
          if (["C", "D", "E", "F", "G", "H"].includes(groupUpper)) {
            return res.status(403).json({ 
              error: `Number not eligible: Carrier group ${validatedCarrierGroup} not allowed` 
            });
          }
        }

        // No explicit premium features
        const features = extractFeatureNames(validatedNumber);
        if (
          !isNonUSCountry &&
          features.some(
            (feature) =>
              feature === "premium_routing" ||
              (!allowTollFree && (feature === "toll_free" || feature === "toll-free"))
          )
        ) {
          return res.status(403).json({
            error: "Number not eligible: Premium features not allowed"
          });
        }
        if (!isNonUSCountry && (validatedNumber.premium === true || validatedNumber.is_premium === true)) {
          return res.status(403).json({ 
            error: "Number not eligible: Premium number not allowed" 
          });
        }

        // Check monthly cost - CRITICAL
        validatedMonthlyCost = extractMonthlyCost(validatedNumber);
        if (enforceCostCaps && validatedMonthlyCost > monthlyLimit) {
          return res.status(403).json({ 
            error: `Number not eligible: Monthly cost ($${validatedMonthlyCost.toFixed(2)}) exceeds $${monthlyLimit.toFixed(2)} limit` 
          });
        }

        // Check messaging rate - CRITICAL
        validatedMessagingRate = extractMessagingRate(validatedNumber);
        if (enforceCostCaps && validatedMessagingRate > messagingLimit) {
          return res.status(403).json({ 
            error: `Number not eligible: Messaging rate ($${validatedMessagingRate.toFixed(4)}) exceeds $${messagingLimit.toFixed(4)} limit` 
          });
        }

      } catch (validationErr) {
        console.error("Number validation error:", validationErr);
        return res.status(400).json({ 
          error: "Failed to validate number eligibility",
          details: validationErr.message 
        });
      }

      selectedRequirementGroupId =
        validatedNumber?.requirement_group_id ||
        validatedNumber?.requirements_group_id ||
        null;

      let preflightWarning = null;
      try {
        const regulatoryProbe = await getRegulatoryRequirementsForNumber({
          telnyx,
          phoneNumber
        });
        const requiresRegulatoryBundle =
          regulatoryProbe.hasRequirements || hasRegulatoryRequirementSignals(validatedNumber);

        if (requiresRegulatoryBundle && !selectedRequirementGroupId) {
          selectedRequirementGroupId = await getApprovedRequirementGroupId({
            telnyx,
            countryCode: detectedCountryCode,
            numberType: detectedNumberType,
            allowCreate: true
          });
        }

        const purchaseReady = await isNumberPurchaseReady({
          telnyx,
          countryCode: detectedCountryCode,
          number: validatedNumber,
          allowRequirementGroupCreate: true
        });

        if (!purchaseReady) {
          preflightWarning =
            "Could not confirm purchase-ready inventory in preflight; attempting direct provider order.";
        } else if (requiresRegulatoryBundle && !selectedRequirementGroupId) {
          preflightWarning =
            "This number may require regulatory verification; provider may reject purchase. Please choose another available number if it fails.";
        }
      } catch (preflightErr) {
        console.warn(
          "Number preflight warning:",
          extractTelnyxErrorMessage(preflightErr) || preflightErr?.message || preflightErr
        );
        preflightWarning = "Preflight check failed; attempting direct provider order.";
      }

      const user = await User.findById(req.user._id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Idempotency + hard one-number limit check from DB.
      const requestedDigits = normalizeDigits(phoneNumber);
      const existingActiveNumbers = await PhoneNumber.find({
        userId: user._id,
        status: "active"
      }).select("phoneNumber");

      if (existingActiveNumbers.length > 0) {
        const sameNumber = existingActiveNumbers.find(
          (item) => normalizeDigits(item.phoneNumber) === requestedDigits
        );
        if (sameNumber) {
          return res.json({
            success: true,
            phoneNumber: sameNumber.phoneNumber,
            alreadyOwned: true,
            message: "Number is already active on this account."
          });
        }
        if (!isExtraFairUseNumber) {
          return res.status(402).json({ error: "Number limit reached", code: "NUMBER_LIMIT" });
        }
      }

      try {
        const lockResult = await acquireNumberProvisioningLock({
          tenantId: user._id,
          idempotencyKey: req.headers["idempotency-key"] || req.body?.idempotencyKey || null,
          phoneNumber,
          numbersTotal: numberAllowance?.fairUse
            ? numberAllowance.included || 1
            : maxNumbers,
          allowExtra: isExtraFairUseNumber,
        });
        if (lockResult.alreadyCompleted) {
          return res.json({
            success: true,
            phoneNumber: lockResult.lock.phoneNumber,
            alreadyOwned: true,
            message: "Number is already active on this account.",
          });
        }
        purchaseLock = lockResult.lock;
      } catch (lockErr) {
        return res.status(lockErr.status || 409).json({
          error: lockErr.message || "A number purchase is already in progress.",
          code: lockErr.code || "PURCHASE_IN_FLIGHT",
        });
      }

      const webhookUrl = process.env.BACKEND_URL
        ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
        : null;
      const provisioningWarnings = [];
      if (preflightWarning) {
        provisioningWarnings.push(preflightWarning);
      }

      // Extra number on Basic/Super: take $3.99 from the prepaid wallet before ordering.
      // Any response other than success refunds it (res "finish" guard covers every early return).
      if (isExtraFairUseNumber) {
        const { chargeExtraNumberPurchase, refundExtraNumberPurchase } = await import("../services/dialerNumberBillingService.js");
        const charge = await chargeExtraNumberPurchase({ userId: user._id, phoneNumber, actorUserId: req.actorUserId || null });
        if (!charge.ok) {
          if (purchaseLock?._id) {
            await releaseNumberProvisioningLock(purchaseLock._id, "rolled_back", "insufficient_wallet");
          }
          return res.status(402).json({
            code: "INSUFFICIENT_WALLET",
            error: "Extra numbers cost $3.99/mo from your prepaid wallet. Top up your wallet to buy this number.",
            topUpUrl: "/billing#wallet"
          });
        }
        extraNumberCharge = { key: charge.chargeKey, done: false, phoneNumber };
        res.once("finish", () => {
          if (extraNumberCharge && !extraNumberCharge.done) {
            refundExtraNumberPurchase({ userId: user._id, chargeKey: extraNumberCharge.key, phoneNumber: extraNumberCharge.phoneNumber });
          }
        });
      }

      // PURCHASE NUMBER (ONLY AFTER ALL VALIDATIONS PASSED)
      console.log(`✅ COST CONTROL: Number ${phoneNumber} passed all validations, purchasing...`);
      console.log(`   User: ${user._id}`);
      console.log(`   Carrier Group: ${validatedCarrierGroup || 'Unknown'}`);
      console.log(`   Monthly Cost: $${Number(validatedMonthlyCost || 0).toFixed(2)}`);
      console.log(`   Messaging Rate: $${Number(validatedMessagingRate || 0).toFixed(4)}`);

      const orderPhoneNumber = normalizePhoneNumberForOrder(
        validatedNumber?.phone_number || phoneNumber
      );
      phoneNumber = orderPhoneNumber;
      const requiresGroupFromMessage = (message) =>
        /regulatory|requirement|bundle|compliance|document|requirements are not met/i.test(
          String(message || "")
        );

      const placeAndSettleOrder = async () => {
        const orderResponse = await createNumberOrderWithFallback(telnyx, orderPhoneNumber, {
          connectionId: process.env.TELNYX_CONNECTION_ID || null,
          messagingProfileId: user.messagingProfileId || null,
          requirementGroupId: selectedRequirementGroupId
        });
        const settlement = await waitForNumberOrderSettlement(telnyx, orderResponse);
        return { orderResponse, settlement };
      };

      let orderAttempt = null;
      let firstAttemptErrorMessage = "";
      try {
        orderAttempt = await placeAndSettleOrder();
      } catch (orderErr) {
        firstAttemptErrorMessage = extractTelnyxErrorMessage(orderErr);
      }

      const firstAttemptFailed =
        !orderAttempt || orderAttempt.settlement?.state === "failure";
      const firstAttemptFailureMessage =
        firstAttemptErrorMessage || orderAttempt?.settlement?.failure || "";

      if (firstAttemptFailed && requiresGroupFromMessage(firstAttemptFailureMessage)) {
        if (!selectedRequirementGroupId) {
          selectedRequirementGroupId = await getApprovedRequirementGroupId({
            telnyx,
            countryCode: detectedCountryCode,
            numberType: detectedNumberType,
            allowCreate: true
          });
        }
        if (selectedRequirementGroupId) {
          try {
            orderAttempt = await placeAndSettleOrder();
          } catch (retryErr) {
            if (purchaseLock?._id) {
              await releaseNumberProvisioningLock(purchaseLock._id, "rolled_back", "telnyx_order_failed");
            }
            return res.status(409).json({
              error:
                extractTelnyxErrorMessage(retryErr) ||
                "Number order failed on provider side. Please pick another available number."
            });
          }
        }
      }

      if (!orderAttempt) {
        if (purchaseLock?._id) {
          await releaseNumberProvisioningLock(purchaseLock._id, "rolled_back", "telnyx_order_failed");
        }
        return res.status(409).json({
          error:
            firstAttemptFailureMessage ||
            "Number order failed on provider side. Please pick another available number."
        });
      }

      const orderSettlement = orderAttempt.settlement;
      if (orderSettlement.state === "failure") {
        if (purchaseLock?._id) {
          await releaseNumberProvisioningLock(purchaseLock._id, "rolled_back", "telnyx_order_failed");
        }
        return res.status(409).json({
          error:
            orderSettlement.failure ||
            "Number order failed on provider side. Please pick another available number."
        });
      }
      telnyxOrdered = true;
      if (orderSettlement.state === "pending") {
        provisioningWarnings.push(
          "Number order is still processing on provider side. It may take a few moments to fully activate."
        );
      }
      const order =
        orderSettlement.order || orderAttempt.orderResponse?.data || orderAttempt.orderResponse;

      // Get number cost details and region information from Telnyx
      let finalMonthlyCost = validatedMonthlyCost;
      let oneTimeFees = 0;
      let finalCarrierGroup = validatedCarrierGroup;
      let regionInfo = validatedNumber?.region_information || null;
      let country = countryInfo.name;
      let state = null;
      let city = null;
      
      try {
        const numDetails = await telnyx.phoneNumbers.retrieve(orderPhoneNumber);
        finalMonthlyCost = numDetails.data.monthly_cost || numDetails.data.monthly_rate || validatedMonthlyCost;
        oneTimeFees = numDetails.data.one_time_cost || 0;
        finalCarrierGroup = numDetails.data.carrier?.group || numDetails.data.carrier_group || validatedCarrierGroup;
        
        // Extract region information
        regionInfo = numDetails.data.region_information || validatedNumber?.region_information || null;
        if (regionInfo) {
          // Use detected country info, but allow Telnyx to override if it provides more specific data
          const telnyxCountry = regionInfo.country_name || regionInfo.country;
          const telnyxCountryCode = resolveSupportedCountryCode(telnyxCountry);
          if (telnyxCountryCode) {
            const telnyxCountryInfo = getCountryByCode(telnyxCountryCode);
            country = telnyxCountryInfo?.name || country;
            countryInfo = telnyxCountryInfo || countryInfo;
          }
          state = regionInfo.region_name || regionInfo.state || regionInfo.region || null;
          city = regionInfo.locality || regionInfo.city || null;
        }
      } catch (err) {
        console.warn("Could not fetch number details from Telnyx:", err.message);
        // Fallback to data from search
        if (validatedNumber?.region_information) {
          regionInfo = validatedNumber.region_information;
          const telnyxCountry = regionInfo.country_name || regionInfo.country;
          const telnyxCountryCode = resolveSupportedCountryCode(telnyxCountry);
          if (telnyxCountryCode) {
            const telnyxCountryInfo = getCountryByCode(telnyxCountryCode);
            country = telnyxCountryInfo?.name || country;
            countryInfo = telnyxCountryInfo || countryInfo;
          }
          state = regionInfo.region_name || regionInfo.state || regionInfo.region || null;
          city = regionInfo.locality || regionInfo.city || null;
        }
      }

      const resolvedCountryInfo = getCountryByCode(countryInfo?.code) || getCountryByCode("US");
      const existingNumberRecord = await PhoneNumber.findOne({ phoneNumber }).select("userId status");
      if (
        existingNumberRecord &&
        existingNumberRecord.status === "active" &&
        String(existingNumberRecord.userId) !== String(user._id)
      ) {
        await rollbackFailedNumberPurchase({
          lock: purchaseLock,
          phoneNumber,
          telnyxPhoneNumberId: resolveOrderedNumberId(order, orderPhoneNumber),
          reason: "number_owned_by_other_tenant",
          tenantId: user._id,
        });
        telnyxOrdered = false;
        return res.status(409).json({
          error: "Number was just purchased by another account. Please select another number."
        });
      }

      const orderedNumberId = resolveOrderedNumberId(order, orderPhoneNumber);
      orderedNumberIdForRollback = orderedNumberId;

      // Save/rehydrate locally (including previously released records) so order success is never lost.
      const phoneNumberDoc = await PhoneNumber.findOneAndUpdate(
        { phoneNumber },
        {
          $set: {
            userId: user._id,
            telnyxPhoneNumberId: orderedNumberId,
            messagingProfileId: user.messagingProfileId || null,
            status: "active",
            monthlyCost: finalMonthlyCost,
            oneTimeFees: oneTimeFees,
            carrierGroup: finalCarrierGroup,
            country: country || resolvedCountryInfo.name,
            countryCode: resolvedCountryInfo.code,
            countryName: resolvedCountryInfo.name,
            iso2: resolvedCountryInfo.iso2,
            lockedCountry: isSameCountryOutboundOnlyEnabled(),
            state: state,
            city: city,
            regionInformation: regionInfo,
            purchaseDate: new Date()
          },
          $setOnInsert: {
            phoneNumber
          }
        },
        {
          new: true,
          upsert: true,
          runValidators: true,
          setDefaultsOnInsert: true
        }
      );
      
      console.log(`✅ Number ${phoneNumber} purchased successfully for user ${user._id}`);

      await createAdminNotification({
        type: "number_purchase",
        title: "Phone number purchased",
        message: `${user.email || user._id} bought ${phoneNumber}`,
        sourceModel: "PhoneNumber",
        sourceId: phoneNumberDoc._id,
        dedupeKey: `number_purchase:${phoneNumberDoc._id}`,
        data: {
          userId: String(user._id),
          email: user.email || null,
          phoneNumber,
          countryCode: resolvedCountryInfo?.code || null
        }
      }).catch((err) => {
        console.warn("Failed to create number purchase notification:", err.message);
      });

      try {
        const { recordServerEvent } = await import("../services/analytics/serverEventService.js");
        const { ANALYTICS_EVENTS } = await import("../constants/analyticsEvents.js");
        const { sendCustomEvent } = await import("../services/analytics/gaMeasurementProtocolService.js");
        await recordServerEvent({
          name: ANALYTICS_EVENTS.NUMBER_PURCHASED,
          userId: String(user._id),
          value: Number(phoneNumberDoc.oneTimeFees || phoneNumberDoc.monthlyCost || 0),
          props: {
            phoneNumber,
            country: resolvedCountryInfo?.code,
            phoneNumberId: String(phoneNumberDoc._id),
            transactionId: String(phoneNumberDoc._id)
          },
          eventId: `srv:number:${phoneNumberDoc._id}`
        });
        await sendCustomEvent({
          userId: String(user._id),
          name: "number_purchase",
          transactionId: String(phoneNumberDoc._id),
          params: {
            phone_number: phoneNumber,
            country: resolvedCountryInfo?.code,
            value: Number(phoneNumberDoc.oneTimeFees || phoneNumberDoc.monthlyCost || 0)
          }
        });
      } catch (analyticsErr) {
        console.warn("[analytics] number purchase event:", analyticsErr?.message);
      }

      // SYNC REAL COST FROM TELNYX (CRITICAL)
      // This ensures we have the most accurate cost data from Telnyx
      try {
        const { syncNumberCost } = await import("../services/telnyxCostService.js");
        const syncResult = await syncNumberCost(phoneNumberDoc._id.toString(), phoneNumberDoc.telnyxPhoneNumberId);
        if (syncResult.success) {
          console.log(`✅ Synced real Telnyx cost for number ${phoneNumber}: $${phoneNumberDoc.monthlyCost || 0}/month`);
        } else {
          console.warn(`⚠️ Could not sync Telnyx cost for number ${phoneNumber}: ${syncResult.error}`);
        }
      } catch (costSyncErr) {
        console.error(`❌ Error syncing number cost:`, costSyncErr);
        // Don't fail the purchase - mark as pending for later sync
        phoneNumberDoc.costPending = true;
        phoneNumberDoc.costSyncError = costSyncErr.message;
        await phoneNumberDoc.save();
      }

      // Non-critical provisioning steps should never convert a successful purchase into failure.
      // Keep warnings and return success so users are never charged without seeing their number active.
      let activeMessagingProfileId = user.messagingProfileId || null;
      try {
        activeMessagingProfileId = await ensureUserMessagingProfile({
          telnyx,
          user,
          countryInfo: resolvedCountryInfo,
          webhookUrl
        });

        if (activeMessagingProfileId && phoneNumberDoc.messagingProfileId !== activeMessagingProfileId) {
          phoneNumberDoc.messagingProfileId = activeMessagingProfileId;
          await phoneNumberDoc.save();
        }
      } catch (profileErr) {
        const profileMsg = extractTelnyxErrorMessage(profileErr);
        provisioningWarnings.push(`Messaging profile setup pending: ${profileMsg}`);
      }

      try {
        const attachResult = await attachNumberToMessagingProfile({
          telnyx,
          profileId: activeMessagingProfileId,
          phoneNumber
        });
        if (attachResult.warning) {
          provisioningWarnings.push(`Messaging attach pending: ${attachResult.warning}`);
        }
      } catch (attachErr) {
        provisioningWarnings.push(`Messaging attach pending: ${extractTelnyxErrorMessage(attachErr)}`);
      }
      try {
        const { markNumberTypeAndVerification } = await import("../services/smsVerificationService.js");
        await markNumberTypeAndVerification(phoneNumberDoc, { numberType: phoneNumberDoc.numberType });
        const { syncTelnyxMessagingProfile } = await import("../services/dialerSmsCapabilityService.js");
        await syncTelnyxMessagingProfile(user._id);
      } catch (smsSyncErr) {
        await PhoneNumber.updateOne(
          { _id: phoneNumberDoc._id },
          { $set: { status: "released", isActive: false, releasedAt: new Date(), releasedReason: "sms_sync_failed" } }
        ).catch(() => {});
        await rollbackFailedNumberPurchase({
          lock: purchaseLock,
          phoneNumber,
          telnyxPhoneNumberId: orderedNumberIdForRollback,
          reason: "sms_sync_failed",
          tenantId: user._id,
        });
        telnyxOrdered = false;
        return res.status(500).json({
          error: "Number purchase rolled back because SMS setup failed. Please try again.",
        });
      }

      // CONFIGURE VOICE - Set connection ID for incoming calls
      const connectionId = getInboundVoiceConnectionId();
      if (connectionId) {
        try {
          const updateResult = await updateTelnyxPhoneVoiceConnection({
            telnyx,
            phoneNumberId: phoneNumberDoc.telnyxPhoneNumberId,
            phoneNumber,
            connectionId
          });
          console.log(
            `✅ Voice connection ${connectionId} set for ${phoneNumber} using ${updateResult.identifierType}:${updateResult.identifierValue}`
          );

          const resolvedTelnyxPhoneNumberId = updateResult?.data?.id || null;
          if (
            resolvedTelnyxPhoneNumberId &&
            resolvedTelnyxPhoneNumberId !== phoneNumberDoc.telnyxPhoneNumberId
          ) {
            phoneNumberDoc.telnyxPhoneNumberId = resolvedTelnyxPhoneNumberId;
            await phoneNumberDoc.save();
          }
        } catch (voiceErr) {
          const voiceMsg = extractTelnyxErrorMessage(voiceErr);
          console.warn(`⚠️ Could not set voice connection:`, voiceMsg);
          provisioningWarnings.push(`Voice connection setup pending: ${voiceMsg}`);
        }
      }

      if (extraNumberCharge) {
        extraNumberCharge.done = true;
        try {
          const { recordExtraNumber } = await import("../services/dialerNumberBillingService.js");
          await recordExtraNumber({ subscriptionId: numberAllowance.subscriptionId, phoneNumber, chargeKey: extraNumberCharge.key });
        } catch (recErr) {
          await PhoneNumber.updateOne(
            { _id: phoneNumberDoc._id },
            { $set: { status: "released", isActive: false, releasedAt: new Date(), releasedReason: "billing_failed" } }
          ).catch(() => {});
          await rollbackFailedNumberPurchase({
            lock: purchaseLock,
            phoneNumber,
            telnyxPhoneNumberId: orderedNumberIdForRollback,
            reason: "billing_failed",
            tenantId: user._id,
          });
          telnyxOrdered = false;
          extraNumberCharge.done = false;
          return res.status(500).json({
            error: "Number purchase rolled back because billing failed. Please try again.",
          });
        }
      }

      if (purchaseLock?._id) {
        await completeNumberProvisioningLock(purchaseLock._id, orderedNumberIdForRollback);
      }
      telnyxOrdered = false;

      res.json({
        success: true,
        phoneNumber,
        extraNumber: Boolean(extraNumberCharge),
        warnings: provisioningWarnings.length ? provisioningWarnings : undefined
      });
    } catch (err) {
      console.error("PURCHASE NUMBER ERROR:", err);
      if (telnyxOrdered) {
        const rollbackNumber = req.body?.phoneNumber;
        if (rollbackNumber) {
          await PhoneNumber.updateOne(
            { phoneNumber: rollbackNumber, userId: req.userId || req.user?._id },
            { $set: { status: "released", isActive: false, releasedAt: new Date(), releasedReason: "purchase_rollback" } }
          ).catch(() => {});
        }
        await rollbackFailedNumberPurchase({
          lock: purchaseLock,
          phoneNumber: rollbackNumber,
          telnyxPhoneNumberId: orderedNumberIdForRollback,
          reason: err?.message || "purchase_failed_after_telnyx",
          tenantId: req.userId || req.user?._id,
        }).catch(() => {});
      } else if (purchaseLock?._id) {
        await releaseNumberProvisioningLock(purchaseLock._id, "rolled_back", err?.message || "purchase_failed").catch(() => {});
      }
      const normalizedFailure = normalizePurchaseFailure(err);
      res.status(normalizedFailure.status).json({ error: normalizedFailure.message });
    }
  }
);

/**
 * POST /api/numbers/buy
 * DEPRECATED: Use /api/numbers/purchase instead
 * Kept for backward compatibility but disabled auto-assignment
 */
router.post(
  "/buy",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      if (!req.subscription || !(req.subscription.id || req.subscription._id)) {
        return res.status(403).json({ error: "No subscription found" });
      }

      // HARD STOP — LIMIT CHECK
      const maxNumbers = req.subscription.limits?.numbersTotal || 1;
      if (req.subscription.numbers.length >= maxNumbers) {
        return res.status(400).json({ error: "Number limit reached" });
      }

      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const user = await User.findById(req.user._id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      // Ensure messaging profile with webhook URL
      const webhookUrl = process.env.BACKEND_URL 
        ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
        : null;

      if (!user.messagingProfileId) {
        const profileData = {
          name: `user-${user._id}`,
        };
        if (isSameCountryOutboundOnlyEnabled()) {
          profileData.whitelisted_destinations = ["US", "CA"];
        } else {
          profileData.whitelisted_destinations = buildInternationalMessagingWhitelist({
            telnyxCode: "US",
            code: "US",
          });
        }

        // Add webhook URL if backend URL is configured
        if (webhookUrl) {
          profileData.webhook_url = webhookUrl;
          profileData.webhook_failover_url = webhookUrl;
          profileData.webhook_api_version = "2";
        }

        const profile = await telnyx.messaging.messagingProfiles.create(profileData);

        user.messagingProfileId = profile.data.id;
        await user.save();
        
        console.log(`✅ Created messaging profile ${profile.data.id} for user ${user._id}`);
        if (webhookUrl) {
          console.log(`✅ Webhook URL set to: ${webhookUrl}`);
        } else {
          console.warn(`⚠️ No BACKEND_URL set - inbound SMS won't work!`);
        }
      } else {
        // Update existing profile with webhook URL if not set
        if (webhookUrl) {
          try {
            await telnyx.messaging.messagingProfiles.update(user.messagingProfileId, {
              webhook_url: webhookUrl,
              webhook_failover_url: webhookUrl,
              webhook_api_version: "2"
            });
            console.log(`✅ Updated webhook URL for existing profile ${user.messagingProfileId}`);
          } catch (updateErr) {
            console.warn(`⚠️ Could not update messaging profile webhook:`, updateErr.message);
          }
        }
      }

      // AUTO-ASSIGNMENT DISABLED FOR COST CONTROL
      // Users must explicitly select a number via /api/numbers/search and /api/numbers/purchase
      return res.status(400).json({ 
        error: "Auto-assignment disabled. Please use /api/numbers/search to find available numbers and /api/numbers/purchase to buy a specific number."
      });

      // BUY NUMBER (ONLY AFTER ALL CHECKS PASSED)
      const order = await telnyx.numberOrders.create({
        phone_numbers: [{ phone_number: phoneNumber }]
      });

      // SAVE IMMEDIATELY
      await PhoneNumber.create({
        userId: user._id,
        phoneNumber,
        telnyxPhoneNumberId: order.data.id,
        messagingProfileId: user.messagingProfileId,
        status: "active"
      });

      // ATTACH TO MESSAGING PROFILE
      await telnyx.messaging.messagingProfiles.phoneNumbers.create(
        user.messagingProfileId,
        { phone_number: phoneNumber }
      );

      // CONFIGURE VOICE - Set connection ID for incoming calls
      const connectionId = getInboundVoiceConnectionId();
      if (connectionId) {
        try {
          const updateResult = await updateTelnyxPhoneVoiceConnection({
            telnyx,
            phoneNumberId: null,
            phoneNumber,
            connectionId
          });
          console.log(
            `✅ Voice connection ${connectionId} set for ${phoneNumber} using ${updateResult.identifierType}:${updateResult.identifierValue}`
          );
        } catch (voiceErr) {
          console.warn(`⚠️ Could not set voice connection:`, extractTelnyxErrorMessage(voiceErr));
        }
      } else {
        console.warn(
          "⚠️ TELNYX_INBOUND_CONNECTION_ID not set - skipped voice connection update to avoid overwriting inbound routing."
        );
      }

      res.json({ success: true, phoneNumber });
    } catch (err) {
      console.error("BUY NUMBER ERROR:", err);
      res.status(500).json({ error: "Failed to buy number" });
    }
  }
);

/**
 * POST /api/numbers/fix-voice
 * Fix voice connection for existing phone numbers
 */
router.post(
  "/fix-voice",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const connectionId = getInboundVoiceConnectionId();
      if (!connectionId) {
        return res.status(500).json({ 
          error: "TELNYX_INBOUND_CONNECTION_ID not configured",
          hint:
            "Set TELNYX_INBOUND_CONNECTION_ID. To intentionally reuse TELNYX_CONNECTION_ID, set TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND=true."
        });
      }

      // Find user's active phone numbers
      const phoneNumbers = await PhoneNumber.find({ 
        userId: req.user._id, 
        status: "active" 
      });

      if (phoneNumbers.length === 0) {
        return res.status(400).json({ error: "No active phone numbers found" });
      }

      const results = [];
      for (const pn of phoneNumbers) {
        try {
          const updateResult = await updateTelnyxPhoneVoiceConnection({
            telnyx,
            phoneNumberId: pn.telnyxPhoneNumberId,
            phoneNumber: pn.phoneNumber,
            connectionId
          });

          const resolvedTelnyxPhoneNumberId = updateResult?.data?.id || null;
          if (
            resolvedTelnyxPhoneNumberId &&
            resolvedTelnyxPhoneNumberId !== pn.telnyxPhoneNumberId
          ) {
            pn.telnyxPhoneNumberId = resolvedTelnyxPhoneNumberId;
            await pn.save();
          }

          results.push({
            phoneNumber: pn.phoneNumber,
            telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
            status: "updated",
            identifierType: updateResult.identifierType
          });
          console.log(
            `✅ Voice connection set for ${pn.phoneNumber} using ${updateResult.identifierType}:${updateResult.identifierValue}`
          );
        } catch (err) {
          const errorMessage = extractTelnyxErrorMessage(err);
          results.push({
            phoneNumber: pn.phoneNumber,
            telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
            status: "failed",
            error: errorMessage
          });
          console.error(`❌ Failed to update ${pn.phoneNumber}:`, errorMessage);
        }
      }

      res.json({ 
        success: true, 
        message: "Voice connections updated",
        connectionId,
        results
      });
    } catch (err) {
      console.error("FIX VOICE ERROR:", err);
      res.status(500).json({ error: "Failed to fix voice connection", details: err.message });
    }
  }
);

/**
 * POST /api/numbers/fix-messaging
 * Fix messaging profile webhook URL for existing users
 */
router.post(
  "/fix-messaging",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const user = await User.findById(req.user._id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      if (!user.messagingProfileId) {
        return res.status(400).json({ error: "No messaging profile found. Buy a number first." });
      }

      const webhookUrl = process.env.BACKEND_URL 
        ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
        : null;

      if (!webhookUrl) {
        return res.status(500).json({ 
          error: "BACKEND_URL not configured. Cannot set webhook URL.",
          hint: "Set BACKEND_URL environment variable to your public API URL"
        });
      }

      // Update the messaging profile with webhook URL
      const updated = await telnyx.messaging.messagingProfiles.update(user.messagingProfileId, {
        webhook_url: webhookUrl,
        webhook_failover_url: webhookUrl,
        webhook_api_version: "2"
      });

      console.log(`✅ Fixed messaging profile ${user.messagingProfileId} for user ${user._id}`);
      console.log(`✅ Webhook URL: ${webhookUrl}`);

      res.json({ 
        success: true, 
        message: "Messaging profile updated",
        messagingProfileId: user.messagingProfileId,
        webhookUrl: webhookUrl
      });
    } catch (err) {
      console.error("FIX MESSAGING ERROR:", err);
      res.status(500).json({ error: "Failed to fix messaging profile", details: err.message });
    }
  }
);

/**
 * GET /api/numbers/check-messaging
 * Check messaging profile status
 */
router.get(
  "/check-messaging",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const user = await User.findById(req.user._id);
      if (!user || !user.messagingProfileId) {
        return res.json({ 
          success: true,
          hasProfile: false,
          message: "No messaging profile configured"
        });
      }

      // Get the messaging profile details from Telnyx
      const profile = await telnyx.messaging.messagingProfiles.retrieve(user.messagingProfileId);
      
      const phone = await PhoneNumber.findOne({ userId: user._id, status: "active" });

      res.json({ 
        success: true,
        hasProfile: true,
        messagingProfileId: user.messagingProfileId,
        webhookUrl: profile.data.webhook_url || null,
        webhookApiVersion: profile.data.webhook_api_version || null,
        phoneNumber: phone?.phoneNumber || null,
        phoneNumberHasProfile: !!phone?.messagingProfileId,
        expectedWebhookUrl: process.env.BACKEND_URL 
          ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
          : "BACKEND_URL not set"
      });
    } catch (err) {
      console.error("CHECK MESSAGING ERROR:", err);
      res.status(500).json({ error: "Failed to check messaging profile", details: err.message });
    }
  }
);

/**
 * POST /api/numbers/fix-all
 * Fix both voice and messaging for all user's phone numbers
 */
router.post(
  "/fix-all",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const user = await User.findById(req.user._id);
      if (!user) {
        return res.status(404).json({ error: "User not found" });
      }

      const connectionId = getInboundVoiceConnectionId();
      const webhookUrl = process.env.BACKEND_URL 
        ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
        : null;

      const results = {
        voice: { fixed: false, error: null },
        messaging: { fixed: false, error: null },
        numbers: []
      };

      // Fix messaging profile
      if (user.messagingProfileId && webhookUrl) {
        try {
          await telnyx.messaging.messagingProfiles.update(user.messagingProfileId, {
            webhook_url: webhookUrl,
            webhook_failover_url: webhookUrl,
            webhook_api_version: "2"
          });
          results.messaging.fixed = true;
          console.log(`✅ Messaging webhook fixed for user ${user._id}`);
        } catch (err) {
          results.messaging.error = err.message;
        }
      }

      // Fix voice for all numbers
      if (connectionId) {
        const phoneNumbers = await PhoneNumber.find({ 
          userId: req.user._id, 
          status: "active" 
        });

        for (const pn of phoneNumbers) {
          try {
            const updateResult = await updateTelnyxPhoneVoiceConnection({
              telnyx,
              phoneNumberId: pn.telnyxPhoneNumberId,
              phoneNumber: pn.phoneNumber,
              connectionId
            });

            const resolvedTelnyxPhoneNumberId = updateResult?.data?.id || null;
            if (
              resolvedTelnyxPhoneNumberId &&
              resolvedTelnyxPhoneNumberId !== pn.telnyxPhoneNumberId
            ) {
              pn.telnyxPhoneNumberId = resolvedTelnyxPhoneNumberId;
              await pn.save();
            }

            results.numbers.push({
              phoneNumber: pn.phoneNumber,
              telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
              voiceFixed: true,
              identifierType: updateResult.identifierType
            });
            console.log(
              `✅ Voice fixed for ${pn.phoneNumber} using ${updateResult.identifierType}:${updateResult.identifierValue}`
            );
          } catch (err) {
            results.numbers.push({
              phoneNumber: pn.phoneNumber,
              telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
              voiceFixed: false,
              error: extractTelnyxErrorMessage(err)
            });
          }
        }
        results.voice.fixed = results.numbers.some(n => n.voiceFixed);
      }

      res.json({ 
        success: true, 
        message: "Configuration fixed",
        connectionId: connectionId || "NOT SET",
        webhookUrl: webhookUrl || "NOT SET",
        results
      });
    } catch (err) {
      console.error("FIX ALL ERROR:", err);
      res.status(500).json({ error: "Failed to fix configuration", details: err.message });
    }
  }
);

/**
 * GET /api/numbers/check-all
 * Check both voice and messaging configuration
 */
router.get(
  "/check-all",
  authenticateUser,
  loadSubscription,
  async (req, res) => {
    try {
      const telnyx = getTelnyxClient();
      if (!telnyx) {
        return res.status(500).json({ error: "Telnyx not configured" });
      }

      const user = await User.findById(req.user._id);
      const phoneNumbers = await PhoneNumber.find({ 
        userId: req.user._id, 
        status: "active" 
      });

      const config = {
        user: user?._id,
        messagingProfileId: user?.messagingProfileId || null,
        messagingWebhook: null,
        outboundConnectionId: process.env.TELNYX_CONNECTION_ID || "NOT SET",
        inboundConnectionId: process.env.TELNYX_INBOUND_CONNECTION_ID || "NOT SET",
        allowOutboundForInbound:
          parseBooleanEnv(process.env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND, false),
        backendUrl: process.env.BACKEND_URL || "NOT SET",
        expectedWebhookUrl: process.env.BACKEND_URL 
          ? `${process.env.BACKEND_URL}/api/webhooks/telnyx/sms`
          : "BACKEND_URL not set",
        numbers: []
      };

      // Check messaging profile
      if (user?.messagingProfileId) {
        try {
          const profile = await telnyx.messaging.messagingProfiles.retrieve(user.messagingProfileId);
          config.messagingWebhook = profile.data.webhook_url || "NOT SET";
        } catch (e) {
          config.messagingWebhook = "ERROR: " + e.message;
        }
      }

      // Check each phone number's voice configuration
      for (const pn of phoneNumbers) {
        try {
          const details = await retrieveTelnyxPhoneNumberDetails({
            telnyx,
            phoneNumberId: pn.telnyxPhoneNumberId,
            phoneNumber: pn.phoneNumber
          });
          const numDetails = details.data || {};

          config.numbers.push({
            phoneNumber: pn.phoneNumber,
            telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
            checkedBy: details.identifierType,
            connectionId: numDetails.connection_id || "NOT SET",
            voiceEnabled: !!numDetails.connection_id
          });
        } catch (e) {
          config.numbers.push({
            phoneNumber: pn.phoneNumber,
            telnyxPhoneNumberId: pn.telnyxPhoneNumberId || null,
            error: extractTelnyxErrorMessage(e)
          });
        }
      }

      res.json({ success: true, config });
    } catch (err) {
      console.error("CHECK ALL ERROR:", err);
      res.status(500).json({ error: "Failed to check configuration", details: err.message });
    }
  }
);

/**
 * GET /api/numbers/supported-countries
 * Get list of supported countries for number purchasing
 */
router.get("/supported-countries", async (req, res) => {
  try {
    const countries = getSupportedCountries().map(c => ({
      code: c.code,
      name: c.name,
      iso2: c.iso2,
      telnyxCode: c.telnyxCode,
      numberProvisioningEnabled: !!c.numberProvisioningEnabled,
      comingSoon: !c.numberProvisioningEnabled
    }));
    res.json({ success: true, countries });
  } catch (err) {
    console.error("GET SUPPORTED COUNTRIES ERROR:", err);
    res.status(500).json({ error: "Failed to get supported countries", details: err.message });
  }
});

/**
 * GET /api/numbers/webhook-urls
 * Show the expected webhook URLs that should be configured in Telnyx
 */
router.get("/webhook-urls", async (req, res) => {
  const backendUrl = process.env.BACKEND_URL || "YOUR_BACKEND_URL";
  
  res.json({
    success: true,
    info: "Configure these URLs in your Telnyx dashboard",
    webhooks: {
      voiceWebhook: `${backendUrl}/api/webhooks/telnyx/voice`,
      smsWebhook: `${backendUrl}/api/webhooks/telnyx/sms`,
      voiceWebhookDescription: "Set this on your Telnyx Connection (TeXML App or SIP Connection)",
      smsWebhookDescription: "Set this on your Messaging Profile (automatically set when buying numbers)"
    },
    configuration: {
      backendUrl: process.env.BACKEND_URL || "NOT SET",
      outboundConnectionId: process.env.TELNYX_CONNECTION_ID || "NOT SET",
      inboundConnectionId: process.env.TELNYX_INBOUND_CONNECTION_ID || "NOT SET",
      allowOutboundForInbound:
        parseBooleanEnv(process.env.TELNYX_ALLOW_OUTBOUND_CONNECTION_FOR_INBOUND, false),
      sipUsername: process.env.TELNYX_SIP_USERNAME ? "SET" : "NOT SET",
      telnyxApiKey: process.env.TELNYX_API_KEY ? "SET" : "NOT SET"
    }
  });
});

export default router;

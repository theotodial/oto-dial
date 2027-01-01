// Env must load before any route/service reads process.env (see loadEnv.js — dotenv + multi-path .env).
import "./loadEnv.js";
import "./src/services/otovoice/utils/installConsoleMask.js";
import freeswitchInternalRoutes from "./src/routes/freeswitchInternal.js";
import { startFreeswitchEngine } from "./src/services/freeswitch/fsTelephonyService.js";
import { isFreeswitchMasterEnabled } from "./src/services/freeswitch/fsSettings.js";

process.on("uncaughtException", (err) => {
  console.error("[fatal] uncaughtException:", err?.stack || err?.message || err);
  if (String(process.env.EXIT_ON_UNCAUGHT || "").trim() === "1") {
    process.exit(1);
  }
});
process.on("unhandledRejection", (reason) => {
  console.error("[fatal] unhandledRejection:", reason);
  if (String(process.env.EXIT_ON_UNHANDLED_REJECTION || "").trim() === "1") {
    process.exit(1);
  }
});

import express from "express";
import cors from "cors";
import mongoose from "mongoose";
import http from "http";
import passport from "passport";
import path from "path";
import fs from "fs";
import { fileURLToPath } from "url";
import { uploadPathVariants } from "./src/utils/blogImageRepair.js";
import { Server as SocketIOServer } from "socket.io";

import connectDB, { waitForMongooseConnectionLive } from "./config/db.js";
import { getTelnyx } from "./config/telnyx.js";
import { validateEnv } from "./src/utils/envValidator.js";
import { applySafeModeOperationalDefaults, getDeploymentMode } from "./src/services/deploymentModeService.js";
import { runProductionReadinessChecks } from "./src/services/productionReadinessService.js";
import { telecomOperationalLog } from "./src/utils/telecomOperationalLog.js";
import { sendEmailSafe, logResendConfigAtStartup } from "./src/services/email.service.js";
import { configureAdminLiveEvents } from "./src/services/adminLiveEventsService.js";
import { configureAnalyticsLive } from "./src/services/analytics/analyticsLiveService.js";
import { startRollupWorker } from "./src/services/analytics/rollupService.js";
import { startGa4MpWorker } from "./src/services/analytics/gaMeasurementProtocolService.js";
import { logGa4ConfigAtStartup } from "./src/services/analytics/ga4ConfigService.js";
import { startGa4ReconciliationWorker } from "./src/services/analytics/ga4ReconciliationWorker.js";
import { registerUserSmsNamespace } from "./src/events/smsEvents.js";
import {
  registerPerformanceTelemetryIo,
  startPerformanceTelemetryService,
} from "./src/services/performanceTelemetryService.js";
import { flushTelemetryBuffersNow } from "./src/services/telemetryBufferService.js";
import { getRedisClient } from "./src/services/cache.service.js";
import { startWorkerHeartbeatPublisher } from "./src/services/workerHeartbeatService.js";
import {
  registerSmsOutboundProcessor,
  startSmsOutboundQueueWorker,
} from "./src/services/smsQueueService.js";
import { processOutboundQueueJob } from "./src/services/smsOutboundService.js";
import {
  ensureAdminAssignableInternalPlans,
  ensureStripeCatalogConsistency
} from "./src/services/stripeCatalogBootstrapService.js";
import { startSubscriptionReconciliationScheduler } from "./src/services/subscriptionReconciliationScheduler.js";
import { startSystemHealthService } from "./src/services/systemHealthService.js";
import { startCallHeartbeatMonitor } from "./src/services/callHeartbeatMonitor.js";
import { startCallSelfRepairWorker } from "./src/services/callSelfRepairService.js";
import { startCallCreditIntervalWorker } from "./src/services/callCreditIntervalWorker.js";
import { recoverActiveCallEconomics } from "./src/services/economicRecoveryService.js";
import { initCampaignQueue } from "./src/services/campaignQueueService.js";
import { runCampaignJob } from "./src/services/campaignSendWorker.js";
import { startCampaignSchedulePoller } from "./src/services/campaignSchedulePoller.js";
import { startAgentRuntime, stopAgentRuntime } from "./src/agents/agentRuntime.js";
import { startOtoAgentsTaskQueue, stopOtoAgentsTaskQueue } from "./src/modules/otoAgents/scheduler/taskQueue.js";
import Subscription from "./src/models/Subscription.js";
import SMS from "./src/models/SMS.js";
import Contact from "./src/models/Contact.js";
import Call from "./src/models/Call.js";

import authenticateUser from "./src/middleware/authenticateUser.js";
import requireAdmin from "./src/middleware/requireAdmin.js";
import { createTelnyxWebhookVerifier } from "./src/middleware/verifyTelnyxWebhook.js";
import loadSubscription from "./src/middleware/loadSubscription.js";
import {
  requireVoiceEnabled,
  requireCampaignEnabled,
  checkPlanAccess,
} from "./src/middleware/requireUserFeatures.js";

// ========================
// ENV VALIDATION
// ========================
if (!String(process.env.RESEND_API_KEY || "").trim()) {
  console.warn(
    "⚠️ RESEND_API_KEY is not set — email (verification, test-email, etc.) will not work until you add it to backend/.env"
  );
}

validateEnv();
applySafeModeOperationalDefaults();
telecomOperationalLog("[DEPLOYMENT MODE]", {
  deploymentMode: getDeploymentMode(),
  nodeEnv: process.env.NODE_ENV || null,
});

const _resendKey = String(process.env.RESEND_API_KEY || "").trim();
if (_resendKey && !_resendKey.startsWith("re_")) {
  console.warn(
    "⚠️ RESEND_API_KEY should start with re_. Email sending will fail until you set a real key in backend/.env — https://resend.com/api-keys"
  );
}

// ========================
// ROUTES
// ========================
import dialerFunnelRoutes from "./src/routes/dialerFunnelRoutes.js";
import authRoutes from "./src/routes/auth.js";
import affiliateAuthRoutes from "./src/routes/affiliateAuth.js";
import affiliateRoutes from "./src/routes/affiliateRoutes.js";
import callRoutes from "./src/routes/callRoutes.js";

console.log("[CALL ROUTES LOADED] callRoutes module imported");
import dialerRoutes from "./src/routes/dialerRoutes.js";
import numberRoutes from "./src/routes/numberRoutes.js";
import telnyxNumbersRoutes from "./src/routes/telnyxNumbers.js";
import subscriptionCatalogRoutes from "./src/routes/subscriptionCatalog.js";
import subscriptionRoutes from "./src/routes/subscription.js";
import smsRoutes from "./src/routes/smsRoutes.js";
import stripeCheckoutRoutes from "./src/routes/stripeCheckoutRoutes.js";
import stripeWebhookRoutes from "./src/routes/stripeWebhookRoutes.js";
import stripeEmailWebhook from "./src/routes/stripe-email-webhook.js";
import resendWebhook from "./src/routes/resend-webhook.js";
import adminRoutes from "./src/routes/admin/adminRoutes.js";
import adminAuthRoutes from "./src/routes/admin/adminAuth.js";
import contactRoutes from "./src/routes/contactRoutes.js";
import leadRoutes from "./src/routes/leadRoutes.js"; // OTO DIAL leads import + scheduled callbacks
import publicContactRoutes from "./src/routes/publicContactRoutes.js";
import userRoutes from "./src/routes/userRoutes.js";
import messageRoutes from "./src/routes/messageRoutes.js";
import userContactRoutes from "./src/routes/userContactRoutes.js";
import pushRoutes from "./src/routes/pushRoutes.js";
import mobileRoutes from "./src/routes/mobileRoutes.js";
import webrtcRoutes from "./src/routes/webrtcRoutes.js";
import conferenceRoutes from "./src/routes/conferenceRoutes.js";
import transcriptRoutes, { createStandaloneTranscriptRouter } from "./src/routes/transcriptRoutes.js";
import recordingRoutes from "./src/routes/recordingRoutes.js";
import otovoiceRoutes, { googleCalendarCallbackHandler } from "./src/routes/otovoiceRoutes.js";
import createOtoVoiceBillingRouter from "./src/routes/otovoiceBillingRoutes.js";
import { createOtoVoiceStripeWebhookHandler } from "./src/services/otovoice/billing/stripeWebhook.js";
import { triggerOutboundCallHandler } from "./src/routes/otovoiceWebhooksAndTemplatesRoutes.js";
import { startCampaignScheduler } from "./src/services/otovoice/campaigns/runner.js";
import { attachOtoVoiceWsServer } from "./src/services/otovoice/audio/fsBridge.js";
import { registerOtoVoiceNamespace } from "./src/services/otovoice/audio/pipeline.js";
import { handleEngineCallReport, handleEngineAction, ENGINE_REPORT_PATH, ENGINE_ACTION_PATH } from "./src/services/otovoice/engine/engineProxy.js";
import { otovoiceLimits } from "./src/services/otovoice/utils/rateLimits.js";
import { serveVoicemailAudio, VOICEMAIL_PUBLIC_PREFIX } from "./src/services/otovoice/phone/voicemailDrop.js";
import { handleWidgetConfig, handleWidgetIce, handleWidgetOffer, WIDGET_PREFIX } from "./src/services/otovoice/widget/widget.js";
import { createRateLimiter } from "./src/middleware/simpleRateLimit.js";
import { attachFsStreamProxy, startFsPhone } from "./src/services/otovoice/phone/fsPhone.js";
import { attachPhoneStreamProxy, handlePhoneAction, handlePhoneEvent, handlePhoneReport, PHONE_ACTION_PATH, PHONE_EVENTS_PATH, PHONE_REPORT_PATH } from "./src/services/otovoice/phone/telnyxPhone.js";
import { handleTelnyxEmailWebhook } from "./src/routes/otovoiceFollowupsRoutes.js";
import { startCleanupTimer as startRecordingCleanup } from "./src/services/recordingService.js";
import usageStatisticsRoutes from "./src/routes/usageStatistics.js";
import supportRoutes from "./src/routes/supportRoutes.js";
import blogRoutes from "./src/routes/blogRoutes.js";
import analyticsRoutes from "./src/routes/analyticsRoutes.js";
import analyticsV2Routes from "./src/routes/analytics/analyticsV2Routes.js";
import sitePublicRoutes from "./src/routes/sitePublic.js";
import appBootstrapRoutes from "./src/routes/appBootstrap.js";
import campaignRoutes from "./src/routes/campaignRoutes.js";
import debugRoutes from "./src/routes/debugRoutes.js";
import walletRoutes from "./src/routes/walletRoutes.js";
import dialerPlanRoutes from "./src/routes/dialerPlanRoutes.js";
import productAccessRoutes from "./src/routes/productAccessRoutes.js";
import requireActiveSubscription from "./src/middleware/requireActiveSubscription.js";
import dialerTeamPublicRoutes from "./src/routes/dialerTeamPublicRoutes.js";
import { startDialerFairUseWorker } from "./src/services/dialerFairUseWorker.js";
import { ensureDialerWalletIndexes } from "./src/services/dialerWalletService.js";
import NotFoundLog from "./src/models/NotFoundLog.js";

import telnyxVoiceWebhook from "./src/routes/webhooks/telnyxVoice.js";
import telnyxSmsWebhook from "./src/routes/webhooks/telnyxSms.js";

const app = express();
const server = http.createServer(app);
const io = new SocketIOServer(server, {
  cors: { origin: true, credentials: true },
});
configureAdminLiveEvents(io);
configureAnalyticsLive(io);
startRollupWorker();
startGa4MpWorker();
startGa4ReconciliationWorker();
registerUserSmsNamespace(io);
registerOtoVoiceNamespace(io);
attachOtoVoiceWsServer(server);
attachPhoneStreamProxy(server);
attachFsStreamProxy(server);
if (process.env.OTOVOICE_CAMPAIGN_SCHEDULER !== "false") startCampaignScheduler();
if (process.env.OTOVOICE_RETENTION_JOB !== "false") {
  Promise.all([import("./src/services/otovoice/compliance/compliance.js"), import("./src/models/otovoice/OtoVoiceAgent.js"), import("./src/models/otovoice/OtoVoiceCall.js")])
    .then(([c, a, k]) => c.startRetentionJob({ AgentModel: a.default, CallModel: k.default }))
    .catch((err) => console.warn("[OtoVoice Compliance] retention job not started: " + err.message));
}
registerPerformanceTelemetryIo(io);
startPerformanceTelemetryService();
startWorkerHeartbeatPublisher();
registerSmsOutboundProcessor(processOutboundQueueJob);
startSmsOutboundQueueWorker();

function resolveListenPort() {
  const raw = process.env.PORT;
  const n = Number.parseInt(String(raw != null && String(raw).trim() !== "" ? raw : "5000"), 10);
  if (!Number.isFinite(n) || n < 1 || n > 65535) {
    console.warn(`[http] Invalid PORT="${raw}" — falling back to 5000`);
    return 5000;
  }
  return n;
}

const PORT = resolveListenPort();
const HOST = String(process.env.HOST ?? "0.0.0.0").trim() || "0.0.0.0";
const REQUEST_BODY_LIMIT = process.env.REQUEST_BODY_LIMIT || "25mb";
const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendUploadsDir = path.join(__dirname, "uploads");
const cwdUploadsDir = path.resolve(process.cwd(), "uploads");
const projectRootUploadsDir = path.resolve(__dirname, "..", "uploads");
const legacyUploadsDir = path.resolve(process.env.HOME || "/home/ubuntu", "uploads");
const rootUploadsDir = path.resolve("/root/uploads");
const commonUploadsDirs = [
  path.resolve("/var/www/oto-dial/uploads"),
  path.resolve("/var/www/oto-dial/backend/uploads"),
  path.resolve("/var/www/oto-dial/frontend/uploads"),
  path.resolve("/var/www/oto-dial/frontend/dist/uploads"),
  path.resolve("/var/www/oto-dial/shared/uploads"),
  path.resolve("/var/www/uploads")
];
const uploadSearchRoots = Array.from(
  new Set(
    [
      backendUploadsDir,
      cwdUploadsDir,
      projectRootUploadsDir,
      legacyUploadsDir,
      rootUploadsDir,
      ...commonUploadsDirs,
      process.env.UPLOADS_DIR ? path.resolve(process.env.UPLOADS_DIR) : null
    ].filter(Boolean)
  )
);

function sanitizeUploadRequestPath(rawPath = "") {
  const decoded = decodeURIComponent(String(rawPath || "")).replace(/\\/g, "/");
  const normalized = path.posix.normalize(`/${decoded}`).replace(/^\/+/, "");
  const segments = normalized.split("/").filter(Boolean);
  const hasTraversal = segments.some((segment) => segment === "..");
  if (!normalized || hasTraversal) {
    return null;
  }
  return normalized;
}

function isFilePath(filePath) {
  try {
    return fs.statSync(filePath).isFile();
  } catch {
    return false;
  }
}

function findExistingUploadFile(relativePath) {
  const safeRelativePath = sanitizeUploadRequestPath(relativePath);
  if (!safeRelativePath) return null;

  const baseName = path.basename(safeRelativePath);
  const normalizedBaseName = baseName.replace(/\.{2,}/g, ".");
  const normalizedRelativePath = safeRelativePath.replace(/\.{2,}/g, ".");
  const candidateRelativePaths = Array.from(
    new Set(
      uploadPathVariants(safeRelativePath).flatMap((variant) => {
        const baseName = path.basename(variant);
        const normalizedBaseName = baseName.replace(/\.{2,}/g, ".");
        return [
          variant,
          variant.replace(/\.{2,}/g, "."),
          variant.startsWith("blog/") ? baseName : `blog/${baseName}`,
          variant.startsWith("blog/") ? normalizedBaseName : `blog/${normalizedBaseName}`,
          baseName,
          normalizedBaseName,
          `uploads/${variant}`,
          `uploads/blog/${baseName}`,
          `uploads/blog/${normalizedBaseName}`
        ];
      })
    )
  );

  for (const root of uploadSearchRoots) {
    for (const candidate of candidateRelativePaths) {
      const absolute = path.resolve(root, candidate);
      const normalizedRoot = path.resolve(root);
      if (!absolute.startsWith(normalizedRoot + path.sep) && absolute !== normalizedRoot) {
        continue;
      }
      if (isFilePath(absolute)) {
        return absolute;
      }
    }
  }
  return null;
}

// Trust proxy for accurate IP addresses
app.set('trust proxy', true);

// Liveness for reverse proxies (nginx) — no DB/Redis; must stay fast and never throw.
app.get("/api/health", (_req, res) => {
  res.status(200).json({ status: "ok" });
});
app.head("/api/health", (_req, res) => {
  res.status(200).end();
});

// ========================
// BOOT LOGS
// ========================
console.log("ENV CHECK AT BOOT:");
console.log("TELNYX_API_KEY =", process.env.TELNYX_API_KEY ? "✅ set" : "❌ missing");
console.log("STRIPE_SECRET_KEY =", process.env.STRIPE_SECRET_KEY ? "✅ set" : "❌ missing");
console.log("JWT_SECRET =", process.env.JWT_SECRET ? "✅ set" : "❌ missing");
console.log("RESEND_API_KEY =", process.env.RESEND_API_KEY ? "✅ set" : "❌ missing (emails will not send)");
console.log("APP_URL =", process.env.APP_URL ? "✅ set" : "⚠️ unset");
console.log("FRONTEND_URL =", process.env.FRONTEND_URL ? "✅ set" : "⚠️ unset (post-verify redirect defaults to APP_URL / localhost:3000)");
console.log(
  "BACKEND_URL =",
  process.env.BACKEND_URL ? "✅ set (verification email links hit this host)" : "⚠️ unset (links use FRONTEND_URL / APP_URL — set if API is on api.*)"
);
console.log("🌐 APP_URL:", process.env.APP_URL || "(not set)");
logResendConfigAtStartup();
logGa4ConfigAtStartup();
const uri = process.env.MONGODB_URI;
console.log("MONGODB_URI =", uri ? uri.replace(/:[^:@]+@/, ":****@") : "❌ missing");
console.log("[http] configured bind", JSON.stringify({ HOST, PORT, nodeEnv: process.env.NODE_ENV || null }));

// Init Telnyx
getTelnyx();

// ========================
// MIDDLEWARE
// ========================
app.use(cors({ origin: true, credentials: true }));

if (String(process.env.HTTP_REQUEST_LOG || "").trim() === "1") {
  app.use((req, res, next) => {
    const t0 = Date.now();
    res.on("finish", () => {
      const ms = Date.now() - t0;
      console.log(`[http] ${req.method} ${req.originalUrl} ${res.statusCode} ${ms}ms`);
    });
    next();
  });
}

app.use(passport.initialize());

// Stripe webhook must be raw
app.use(
  "/api/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookRoutes
);

// Backward-compatible Stripe webhook aliases to prevent misconfigured endpoint outages.
app.use(
  "/webhooks/stripe",
  express.raw({ type: "application/json" }),
  stripeWebhookRoutes
);
app.use(
  "/api/stripe/webhook",
  express.raw({ type: "application/json" }),
  stripeWebhookRoutes
);
app.use("/api/webhooks", stripeEmailWebhook);
// OTO Voice Stripe webhook: own endpoint + secret (STRIPE_WEBHOOK_SECRET_OTOVOICE), raw body, before JSON parsing.
const otovoiceStripeWebhook = createOtoVoiceStripeWebhookHandler();
app.post("/api/otovoice/webhooks/stripe", express.raw({ type: "application/json" }), (req, res) => otovoiceStripeWebhook(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
app.post("/api/otovoice/webhooks/telnyx-email", express.raw({ type: "*/*", limit: "1mb" }), (req, res) => handleTelnyxEmailWebhook(req, res).catch(() => { if (!res.headersSent) res.status(200).json({ ok: true }); }));

app.use(
  express.json({
    limit: REQUEST_BODY_LIMIT,
    // Keep the exact bytes for Telnyx Ed25519 webhook signature verification.
    verify: (req, _res, buf) => {
      const u = req.originalUrl || req.url || "";
      if (u.includes("/webhooks/telnyx")) req.rawBody = Buffer.from(buf);
    },
  })
);
app.use(express.urlencoded({ extended: true, limit: REQUEST_BODY_LIMIT }));

// Response-time logging (subscription / me are hot paths for perf tuning)
app.use((req, res, next) => {
  const path = req.originalUrl || req.url || "";
  const hot =
    path.startsWith("/api/subscription") ||
    path === "/api/users/me" ||
    path.startsWith("/api/admin/");
  const t0 = Date.now();
  res.on("finish", () => {
    const ms = Date.now() - t0;
    if (hot) {
      console.log(`⏱ ${ms}ms ${req.method} ${path} → ${res.statusCode}`);
    } else if (ms >= 1200) {
      console.log(`⏱ slow ${ms}ms ${req.method} ${path} → ${res.statusCode}`);
    }
  });
  next();
});

// Resend lifecycle webhook (JSON body) — separate from Stripe raw webhooks above
app.use("/api/webhooks/resend", resendWebhook);

/**
 * Debug only (admin-only): confirm RESEND_API_KEY + domain. Set TEST_EMAIL_TO in .env.
 * GET /api/test-email
 */
app.get("/api/test-email", authenticateUser, requireAdmin, async (req, res) => {
  const apiKey = String(process.env.RESEND_API_KEY || "").trim();
  const keyLooksPlaceholder =
    !apiKey ||
    /^REPLACE_WITH/i.test(apiKey) ||
    (apiKey.length > 0 && !apiKey.startsWith("re_"));

  const to = (process.env.TEST_EMAIL_TO || "").trim();
  console.log("📧 [test-email] TEST_EMAIL_TO set:", Boolean(to));
  console.log(
    "Using API key:",
    keyLooksPlaceholder ? "(missing or placeholder)" : `${apiKey.slice(0, 5)}…`
  );

  if (keyLooksPlaceholder) {
    return res.status(503).json({
      success: false,
      error:
        "RESEND_API_KEY is missing or still a placeholder. Set a real key (re_…) in backend/.env, save the file, and restart the server. Values in backend/.env override repo-root .env.",
    });
  }

  if (to && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(to)) {
    console.error("❌ [test-email] TEST_EMAIL_TO is not a valid email:", to);
    return res.status(400).json({
      success: false,
      error:
        "TEST_EMAIL_TO must be a real email address (e.g. you@gmail.com). Fix backend/.env — do not use the env validator description text.",
    });
  }
  if (!to) {
    console.error("❌ [test-email] TEST_EMAIL_TO is not set in environment");
    return res.status(503).json({
      success: false,
      error:
        "TEST_EMAIL_TO is not set. Add TEST_EMAIL_TO=you@example.com to backend/.env, save, and restart. If you use a root .env, ensure backend/.env includes this line (backend/.env wins).",
    });
  }
  console.log("📧 [test-email] recipient:", to);
  const result = await sendEmailSafe(
    {
      to,
      subject: "OTODIAL — test email",
      html: "<p>If you received this, Resend and the OTODIAL email service are working.</p>",
      emailType: "test_email",
      templateUsed: "inline_test_html"
    },
    "test_email"
  );
  if (result == null) {
    return res.status(500).json({
      success: false,
      error: "Email send failed — see server logs (RESEND_API_KEY / domain verification)."
    });
  }
  return res.json({
    success: true,
    message: "Test email dispatched; check Resend dashboard and inbox.",
    to,
    resend: result?.data ?? result ?? null
  });
});

app.use("/uploads", express.static(backendUploadsDir));
app.use("/api/uploads", express.static(backendUploadsDir));

// Support deployments where PM2 cwd differs from backend directory.
if (cwdUploadsDir !== backendUploadsDir) {
  app.use("/uploads", express.static(cwdUploadsDir));
  app.use("/api/uploads", express.static(cwdUploadsDir));
}

// Support legacy/root-level uploads storage used by some VPS deploy setups.
if (
  projectRootUploadsDir !== backendUploadsDir &&
  projectRootUploadsDir !== cwdUploadsDir
) {
  app.use("/uploads", express.static(projectRootUploadsDir));
  app.use("/api/uploads", express.static(projectRootUploadsDir));
}

app.get("/api/uploads", (_req, res) => {
  res.status(200).json({
    success: true,
    message: "Upload root is available. Request a full file path under /api/uploads/<subdir>/<filename>."
  });
});

// Fallback resolver for deployments where upload storage path moved.
const uploadsFallbackHandler = (req, res, next) => {
  const requestedPath = req.params?.[0] || "";
  const filePath = findExistingUploadFile(requestedPath);
  if (!filePath) {
    return next();
  }
  return res.sendFile(filePath, (err) => {
    if (err) return next(err);
    return undefined;
  });
};
app.get("/uploads/*", uploadsFallbackHandler);
app.get("/api/uploads/*", uploadsFallbackHandler);

// ========================
// WEBHOOKS
// ========================
const verifyTelnyxVoiceWebhook = createTelnyxWebhookVerifier({ label: "voice" });
const verifyTelnyxSmsWebhook = createTelnyxWebhookVerifier({ label: "sms" });
app.use(["/api/webhooks/telnyx/voice", "/webhooks/telnyx/voice"], verifyTelnyxVoiceWebhook);
app.use(["/api/webhooks/telnyx/sms", "/webhooks/telnyx/sms", "/webhooks/telnyx"], verifyTelnyxSmsWebhook);
app.use("/api/internal/freeswitch", freeswitchInternalRoutes);
app.use("/api/webhooks/telnyx/voice", telnyxVoiceWebhook);
app.use("/webhooks/telnyx/voice", telnyxVoiceWebhook);
app.use("/api/webhooks/telnyx/sms", telnyxSmsWebhook);
app.use("/webhooks/telnyx", telnyxSmsWebhook);
app.use("/webhooks/telnyx/sms", telnyxSmsWebhook);

// ========================
// PUBLIC
// ========================
// Mount auth at /api/auth and /auth so verification works if a reverse proxy strips the /api prefix.
app.use(["/api/auth", "/auth"], authRoutes);
app.use("/api/affiliate/auth", affiliateAuthRoutes);
// Public marketing contact form -> support ticket (was the CRM contactRoutes -> 400 "Name and phone number are required").
app.use("/api/contact", publicContactRoutes);
app.use("/api/admin/auth", adminAuthRoutes); // Admin auth (no auth middleware needed for login)
app.use("/api/site", sitePublicRoutes);

// ========================
// PROTECTED
// ========================
app.use("/api/users", authenticateUser, loadSubscription, userRoutes);
app.use("/api/app", authenticateUser, appBootstrapRoutes);
app.use("/api/debug", authenticateUser, debugRoutes);
// Public plan & add-on catalog (no auth)
app.use("/api/subscription", subscriptionCatalogRoutes);
// Subscription GET handlers load their own lean doc — skip loadSubscription to avoid duplicate DB + phone scans
app.use("/api/subscription", authenticateUser, subscriptionRoutes);
app.use("/api/stripe", authenticateUser, stripeCheckoutRoutes);
app.use("/api/wallet", authenticateUser, walletRoutes);
app.use("/api/product-access", authenticateUser, productAccessRoutes);
app.use("/api/dialer-plan", authenticateUser, dialerPlanRoutes); // OTO DIAL fair use + prepaid wallet
app.use("/api/team-invite", dialerTeamPublicRoutes); // OTO DIAL team invite accept (public, token-gated)
app.use("/api/dialer", authenticateUser, loadSubscription, requireActiveSubscription, requireVoiceEnabled, dialerRoutes);
app.use("/api/numbers", authenticateUser, loadSubscription, requireActiveSubscription, numberRoutes);
app.use("/api/numbers", authenticateUser, loadSubscription, requireActiveSubscription, telnyxNumbersRoutes);
app.use("/api/calls", authenticateUser, loadSubscription, requireActiveSubscription, requireVoiceEnabled, transcriptRoutes); // post-call transcripts (VPS disk only)
app.use("/api/transcripts", authenticateUser, createStandaloneTranscriptRouter()); // dedicated transcripts list/read/generate/delete (VPS disk only)
app.use("/api/recordings", authenticateUser, recordingRoutes);
app.get("/api/otovoice/connectors/google-calendar/callback", googleCalendarCallbackHandler);
app.post("/api/otovoice/triggers/call", otovoiceLimits.publicApi, triggerOutboundCallHandler);
// Engine -> Node call report (loopback + one-time token; no user auth by design).
app.post(ENGINE_REPORT_PATH, (req, res) => handleEngineCallReport(req, res).catch(() => res.status(500).end()));
app.post(ENGINE_ACTION_PATH, (req, res) => handleEngineAction(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
// Voicemail-drop audio fetched by the carrier (unguessable token, no auth by design).
// OTO Voice website call widget (public, per-agent key + domain allowlist + per-IP / per-agent caps; see widget.js).
const otovoiceWidgetLimit = createRateLimiter({ windowMs: 60_000, max: 30, message: "Rate limit exceeded", keyGenerator: (req) => "ovw:" + String(req.headers["x-real-ip"] || req.socket?.remoteAddress || "anon") });
app.get(WIDGET_PREFIX + ":key/config", otovoiceWidgetLimit, (req, res) => handleWidgetConfig(req, res).catch(() => { if (!res.headersSent) res.status(500).json({ error: "widget_error" }); }));
app.post(WIDGET_PREFIX + ":key/offer", otovoiceWidgetLimit, (req, res) => handleWidgetOffer(req, res).catch((err) => { console.warn("[OtoVoice Widget] offer error: " + err.message); if (!res.headersSent) res.status(500).json({ error: "widget_error" }); }));
app.patch(WIDGET_PREFIX + ":key/offer", otovoiceWidgetLimit, (req, res) => handleWidgetIce(req, res).catch(() => { if (!res.headersSent) res.status(500).json({ error: "widget_error" }); }));
app.get(VOICEMAIL_PUBLIC_PREFIX + ":token", (req, res) => serveVoicemailAudio(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
app.post(PHONE_EVENTS_PATH, (req, res) => handlePhoneEvent(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
app.post(PHONE_ACTION_PATH, (req, res) => handlePhoneAction(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
app.post(PHONE_REPORT_PATH, (req, res) => handlePhoneReport(req, res).catch(() => { if (!res.headersSent) res.status(500).end(); }));
const otovoiceBillingRouter = createOtoVoiceBillingRouter();
app.use("/api/billing", authenticateUser, otovoiceBillingRouter); // OTO Voice Stripe checkout / portal / summary
app.use("/api/dialer/funnel", authenticateUser, dialerFunnelRoutes); // OTO DIAL first_call analytics (additive)
app.use("/api/otovoice/billing", authenticateUser, otovoiceBillingRouter);
app.use("/api/otovoice", authenticateUser, otovoiceRoutes); // user call recordings (Opus, VPS temp <=12h, delivered to device)
startRecordingCleanup();
app.use("/api/calls", authenticateUser, loadSubscription, requireActiveSubscription, requireVoiceEnabled, callRoutes);
console.log("[CALL ROUTES MOUNTED] POST/GET /api/calls → authenticateUser + loadSubscription + callRoutes");
app.use("/api/sms", authenticateUser, loadSubscription, requireActiveSubscription, smsRoutes);
app.use(
  "/api/campaign",
  authenticateUser,
  loadSubscription,
  checkPlanAccess("smsCampaignEnabled"),
  requireCampaignEnabled,
  campaignRoutes
);
app.use("/api/messages", authenticateUser, loadSubscription, messageRoutes);
app.use("/api/contacts", authenticateUser, contactRoutes);
app.use("/api/leads", authenticateUser, loadSubscription, requireActiveSubscription, leadRoutes); // OTO DIAL leads + callbacks (Basic + Super)
app.use("/api/push", pushRoutes);
app.use("/api/mobile", authenticateUser, mobileRoutes); // native Android app: FCM devices + decline
app.use("/api/webrtc", authenticateUser, loadSubscription, requireActiveSubscription, requireVoiceEnabled, webrtcRoutes);
app.use("/api/conference", authenticateUser, loadSubscription, requireActiveSubscription, requireVoiceEnabled, conferenceRoutes);
app.use("/api/usage", authenticateUser, loadSubscription, usageStatisticsRoutes);
app.use("/api/support", supportRoutes); // Support routes (authenticateUser is in the route file)
app.use("/api/blog", blogRoutes); // Blog routes (public and admin routes inside)
app.use("/api/analytics", analyticsV2Routes); // Enterprise analytics: /collect, live, overview, sections, exports
app.use("/api/analytics", analyticsRoutes); // Legacy analytics routes (kept for backward compatibility)
app.use("/api/affiliate", affiliateRoutes);
// Admin routes: Only require authentication, NOT subscription (admins don't need subscriptions)
app.use("/api/admin", authenticateUser, requireAdmin, adminRoutes);

// ========================
// HEALTH (detailed — after Mongo warms up)
// ========================
async function handleApiHealthStatus(req, res) {
  if (req.method === "HEAD") {
    return res.status(200).end();
  }

  const mongoOk = mongoose.connection.readyState === 1;
  let redisOk = false;
  if (String(process.env.REDIS_URL || "").trim()) {
    try {
      const client = await getRedisClient();
      if (client?.isOpen) {
        await Promise.race([
          client.ping(),
          new Promise((_, reject) => setTimeout(() => reject(new Error("redis_ping_timeout")), 1500)),
        ]);
        redisOk = true;
      }
    } catch {
      redisOk = false;
    }
  }

  const payload = {
    status: mongoOk ? "ok" : "degraded",
    redis: redisOk,
    mongodb: mongoOk,
    uptime: process.uptime(),
    time: new Date().toISOString(),
    success: true,
    build: String(process.env.BUILD_VERSION || process.env.GIT_SHA || "").trim() || undefined,
  };
  if (!payload.build) delete payload.build;

  return res.status(200).json(payload);
}

app.get("/api/health/status", handleApiHealthStatus);
app.head("/api/health/status", handleApiHealthStatus);

app.get("/api/debug/voice-hit", (_req, res) => {
  return res.status(200).send("OK");
});

// Webhook info endpoint (admin-only; exposes webhook URLs and env-var presence)
app.get("/api/webhook-info", authenticateUser, requireAdmin, (req, res) => {
  const backendUrl = process.env.BACKEND_URL || "YOUR_BACKEND_URL";
  res.json({
    success: true,
    message: "Webhook Configuration",
    webhooks: {
      voice: `${backendUrl}/api/webhooks/telnyx/voice`,
      sms: `${backendUrl}/api/webhooks/telnyx/sms`,
      telnyxMessaging: `${backendUrl}/webhooks/telnyx`,
      telnyxMessagingAlias: `${backendUrl}/webhooks/telnyx/sms`,
      stripe: `${backendUrl}/api/webhooks/stripe`,
      stripeAliases: [
        `${backendUrl}/webhooks/stripe`,
        `${backendUrl}/api/stripe/webhook`
      ]
    },
    instructions: {
      voice: "Configure this URL on your Telnyx TeXML App or SIP Connection under Call Control settings",
      sms:
        "Inbound + delivery (message.sent / message.delivered / message.failed). Set messaging profile webhook to /api/webhooks/telnyx/sms or /webhooks/telnyx",
      stripe:
        "Configure Stripe to send checkout.session.completed, invoice.payment_succeeded/invoice.paid, and customer.subscription events."
    },
    envStatus: {
      BACKEND_URL: process.env.BACKEND_URL ? "✅ SET" : "❌ NOT SET",
      TELNYX_CONNECTION_ID: process.env.TELNYX_CONNECTION_ID ? "✅ SET" : "❌ NOT SET",
      TELNYX_SIP_USERNAME: process.env.TELNYX_SIP_USERNAME ? "✅ SET" : "❌ NOT SET",
      TELNYX_API_KEY: process.env.TELNYX_API_KEY ? "✅ SET" : "❌ NOT SET",
      STRIPE_WEBHOOK_SECRET: process.env.STRIPE_WEBHOOK_SECRET ? "✅ SET" : "❌ NOT SET"
    }
  });
});

app.get("/", (req, res) => {
  res.json({ success: true, message: "OTO DIAL API" });
});

// ========================
// 404 MONITORING (API ONLY)
// ========================
app.use("/api", async (req, res, next) => {
  try {
    if (res.headersSent) return next();
    const pathname = String(req.originalUrl || "").split("?")[0] || "";
    const method = String(req.method || "GET").toUpperCase();

    // Avoid logging noisy preflight OPTIONS.
    if (method === "OPTIONS") {
      return res.status(404).json({ success: false, error: "Not found" });
    }

    await NotFoundLog.findOneAndUpdate(
      { path: pathname, method },
      {
        $inc: { count: 1 },
        $set: {
          lastSeenAt: new Date(),
          lastIp: String(req.ip || ""),
          lastUserAgent: String(req.get("user-agent") || "")
        }
      },
      { upsert: true }
    );
  } catch (err) {
    // Never crash on 404 logging.
    console.warn("404 log failed:", err?.message || err);
  }
  return res.status(404).json({ success: false, error: "Not found" });
});

// Friendly payload-too-large response for clients (instead of raw HTML 413 pages).
app.use((err, req, res, next) => {
  if (err?.type === "entity.too.large" || err?.status === 413) {
    return res.status(413).json({
      success: false,
      error: "Request payload too large. Please upload smaller images or use image URLs."
    });
  }
  return next(err);
});

// ========================
// START
// ========================
async function ensurePerformanceIndexes() {
  const tasks = [
    () =>
      Subscription.collection.createIndex(
        { userId: 1, createdAt: -1 },
        { name: "userId_1_createdAt_-1", background: true }
      ),
    () =>
      SMS.collection.createIndex(
        { user: 1, createdAt: -1 },
        { name: "user_1_createdAt_-1", background: true }
      ),
    () =>
      SMS.collection.createIndex(
        { user: 1, direction: 1, createdAt: -1 },
        { name: "user_1_direction_1_createdAt_-1", background: true }
      ),
    () =>
      Contact.collection.createIndex(
        { userId: 1, name: 1 },
        { name: "userId_1_name_1", background: true }
      ),
    () =>
      Call.collection.createIndex(
        { user: 1, createdAt: -1 },
        { name: "user_1_createdAt_-1", background: true }
      ),
  ];

  for (const task of tasks) {
    await task();
  }
  console.log("[MongoDB] Performance indexes synced");
}

async function startServer() {
  const bindHttpOnce = () =>
    new Promise((resolve, reject) => {
      const onFail = (err) => {
        server.off("error", onFail);
        reject(err);
      };
      server.once("error", onFail);
      server.listen(PORT, HOST, () => {
        server.off("error", onFail);
        server.on("error", (e) => {
          console.error("[http] server error after bind:", e?.message || e);
        });
        resolve();
      });
    });

  try {
    await bindHttpOnce();
    const addr = server.address();
    console.log(
      `[http] listening ${JSON.stringify({
        host: HOST,
        port: PORT,
        address: addr,
        nodeEnv: process.env.NODE_ENV || null,
        pid: process.pid,
      })}`
    );
  } catch (bindErr) {
    console.error("❌ HTTP bind failed — nginx will return 502 until this is fixed:", bindErr?.message || bindErr);
    process.exit(1);
  }

  const mongoConnectLoop = async () => {
    const pauseMs = Math.max(3000, Number(process.env.MONGO_RETRY_AFTER_FAIL_MS || 15_000));
    for (;;) {
      try {
        await connectDB();
        console.log("✅ Database connected");
        return;
      } catch (e) {
        console.error(
          `[mongo] connect failed (${e?.message || e}) — retrying in ${pauseMs}ms (HTTP already listening; /api/health stays ok)`
        );
        await new Promise((r) => setTimeout(r, pauseMs));
      }
    }
  };

  try {
    await mongoConnectLoop();
    try {
      await ensurePerformanceIndexes();
    } catch (indexErr) {
      console.error("⚠️ Performance index sync failed:", indexErr.message);
    }

    const mongoLive = await waitForMongooseConnectionLive({
      timeoutMs: Math.max(5000, Number(process.env.MONGO_POST_INDEX_READY_MS || 25_000)),
    });
    if (!mongoLive.ok) {
      console.error(
        "⚠️ Mongo not responsive after index sync (pool may be warming). Readiness may be unreliable.",
        mongoLive
      );
    }

    const enforceReadinessExit =
      String(process.env.ENFORCE_STARTUP_READINESS || "").trim() === "1" ||
      String(process.env.NODE_ENV || "").toLowerCase() === "production";

    try {
      const readiness = await runProductionReadinessChecks({ fullIndexAudit: true });
      if (readiness.overall === "critical" && String(process.env.ALLOW_UNSAFE_STARTUP || "").trim() !== "1") {
        const payload = {
          level: "critical",
          message:
            "Production readiness checks reported CRITICAL (HTTP is already listening — exiting only if enforceReadinessExit).",
          hint: "Set ALLOW_UNSAFE_STARTUP=1 only for a controlled emergency run.",
          readiness,
          enforceReadinessExit,
        };
        console.error(JSON.stringify(payload, null, 2));
        telecomOperationalLog("[STARTUP CHECK]", { blocked: true, ...payload });
        if (enforceReadinessExit) {
          process.exit(1);
        } else {
          console.error(
            "⚠️ Startup readiness CRITICAL but NODE_ENV is not production — continuing so local dev does not crash. Set NODE_ENV=production on real deploys or ENFORCE_STARTUP_READINESS=1 to block."
          );
        }
      }
    } catch (readinessErr) {
      console.error("❌ Production readiness checks failed:", readinessErr?.message || readinessErr);
      if (String(process.env.ALLOW_UNSAFE_STARTUP || "").trim() !== "1" && enforceReadinessExit) {
        process.exit(1);
      }
    }

    try {
      const catalogFix = await ensureStripeCatalogConsistency();
      if (catalogFix.plansUpdated || catalogFix.addonsUpdated) {
        console.log(
          `✅ Stripe catalog consistency applied (plans: ${catalogFix.plansUpdated}, addons: ${catalogFix.addonsUpdated})`
        );
      }
    } catch (catalogErr) {
      console.error("⚠️ Stripe catalog consistency check failed:", catalogErr.message);
    }

    try {
      await ensureAdminAssignableInternalPlans();
    } catch (internalPlanErr) {
      console.error("⚠️ Internal admin plan seed failed:", internalPlanErr.message);
    }

    try {
      startSubscriptionReconciliationScheduler();
    } catch (reconciliationErr) {
      console.error("⚠️ Subscription reconciliation scheduler failed to start:", reconciliationErr.message);
    }

    try {
      await ensureDialerWalletIndexes();
      startDialerFairUseWorker();
      const { ensureReservedTollFreeIsolation } = await import("./src/services/dialerSmsCapabilityService.js");
      await ensureReservedTollFreeIsolation();
    } catch (fairUseErr) {
      console.error("⚠️ Dialer fair-use worker failed to start:", fairUseErr.message);
    }

    try {
      startSystemHealthService();
    } catch (healthErr) {
      console.error("⚠️ System health service failed to start:", healthErr.message);
    }

    try {
      if (isFreeswitchMasterEnabled()) startFreeswitchEngine();
    } catch (fsErr) {
      console.error("⚠️ FreeSWITCH engine failed to start:", fsErr.message);
    }
    try {
      // OTO Voice AI calls on FreeSWITCH: its own ESL connection (the dialer's is untouched).
      if (process.env.OTOVOICE_FS_ESL !== "false") startFsPhone();
    } catch (ovFsErr) {
      console.error("⚠️ OTO Voice FreeSWITCH link failed to start:", ovFsErr.message);
    }
    try {
      startCallHeartbeatMonitor();
    } catch (hbErr) {
      console.error("⚠️ Call heartbeat monitor failed to start:", hbErr.message);
    }
    try {
      startCallSelfRepairWorker();
    } catch (repairErr) {
      console.error("⚠️ Call self-repair worker failed to start:", repairErr.message);
    }
    try {
      const startupLimit = Math.min(
        500,
        Math.max(5, Number(process.env.ECONOMIC_RECOVERY_STARTUP_LIMIT || 200))
      );
      const recovery = await recoverActiveCallEconomics({ mode: "startup", limit: startupLimit });
      console.log("[ECONOMIC RECOVERY] startup sweep", { processed: recovery.processed });
    } catch (econRecErr) {
      console.error("⚠️ Economic recovery startup sweep failed:", econRecErr.message);
    }

    try {
      startCallCreditIntervalWorker();
    } catch (creditWorkerErr) {
      console.error("⚠️ Call credit interval worker failed to start:", creditWorkerErr.message);
    }

    try {
      initCampaignQueue(async ({ campaignId, userId }) => {
        await runCampaignJob(campaignId, userId);
      });
      startCampaignSchedulePoller();
    } catch (campaignInfraErr) {
      console.error("⚠️ Campaign scheduler/queue failed to start:", campaignInfraErr.message);
    }

    try {
      startAgentRuntime();
    } catch (agentErr) {
      console.error("⚠️ Production agent runtime failed to start:", agentErr.message);
    }

    try {
      startOtoAgentsTaskQueue();
    } catch (otoAgentErr) {
      console.error("⚠️ OTO Agents task queue failed to start:", otoAgentErr.message);
    }

    console.log("[startup] background services initialized after HTTP bind");
  } catch (err) {
    console.error("❌ Failed to complete post-bind startup:", err);
    if (String(process.env.EXIT_ON_POST_BIND_INIT_FAIL || "").trim() === "1") {
      process.exit(1);
    }
  }
}

startServer();

for (const signal of ["SIGINT", "SIGTERM"]) {
  process.once(signal, () => {
    stopAgentRuntime()
      .catch(() => {})
      .finally(async () => {
        await flushTelemetryBuffersNow().catch(() => {});
        stopOtoAgentsTaskQueue();
        process.exit(0);
      });
  });
}

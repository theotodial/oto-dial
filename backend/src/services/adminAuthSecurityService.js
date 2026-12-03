import crypto from "crypto";
import bcrypt from "bcryptjs";
import {
  PRIMARY_ADMIN_EMAIL,
  getAllAdminRoles
} from "../constants/adminAccess.js";

const MIN_BOOTSTRAP_PASSWORD_LENGTH = 8;

/**
 * Timing-safe string compare. Unequal lengths always fail closed.
 */
export function timingSafeEqualString(a = "", b = "") {
  const left = Buffer.from(String(a), "utf8");
  const right = Buffer.from(String(b), "utf8");
  if (left.length === 0 || right.length === 0 || left.length !== right.length) {
    return false;
  }
  return crypto.timingSafeEqual(left, right);
}

/**
 * Verify a candidate password against a stored bcrypt hash only.
 * Plaintext equality is intentionally not accepted.
 */
export async function verifyStoredAdminPassword(inputPassword, storedPassword) {
  if (!storedPassword || inputPassword == null) return false;
  try {
    return await bcrypt.compare(String(inputPassword), String(storedPassword));
  } catch {
    return false;
  }
}

export function getConfiguredBootstrapSecret() {
  const secret = process.env.ADMIN_BOOTSTRAP_SECRET;
  return typeof secret === "string" ? secret.trim() : "";
}

export function getAllowedBootstrapEmail() {
  const fromEnv = process.env.ADMIN_BOOTSTRAP_EMAIL;
  if (typeof fromEnv === "string" && fromEnv.trim()) {
    return fromEnv.toLowerCase().trim();
  }
  return PRIMARY_ADMIN_EMAIL.toLowerCase().trim();
}

/**
 * Pure bootstrap gate — no DB writes. Callers enforce the decision.
 *
 * @returns {{ ok: true } | { ok: false, status: number, error: string }}
 */
export function evaluateAdminBootstrapRequest({
  configuredSecret,
  providedSecret,
  existingAdminCount,
  existingUser,
  email,
  password
}) {
  if (!configuredSecret) {
    return {
      ok: false,
      status: 503,
      error: "Admin bootstrap is not configured"
    };
  }

  if (!timingSafeEqualString(providedSecret, configuredSecret)) {
    return {
      ok: false,
      status: 401,
      error: "Unauthorized"
    };
  }

  if (Number(existingAdminCount) > 0) {
    return {
      ok: false,
      status: 409,
      error: "Administrator already provisioned"
    };
  }

  const normalizedEmail = String(email || "")
    .toLowerCase()
    .trim();
  const trimmedPassword = String(password || "").trim();

  if (!normalizedEmail || !trimmedPassword) {
    return {
      ok: false,
      status: 400,
      error: "Email and password are required"
    };
  }

  if (trimmedPassword.length < MIN_BOOTSTRAP_PASSWORD_LENGTH) {
    return {
      ok: false,
      status: 400,
      error: `Password must be at least ${MIN_BOOTSTRAP_PASSWORD_LENGTH} characters`
    };
  }

  if (normalizedEmail !== getAllowedBootstrapEmail()) {
    return {
      ok: false,
      status: 400,
      error: "Bootstrap email is not allowed"
    };
  }

  // Never elevate an existing account through bootstrap.
  if (existingUser) {
    return {
      ok: false,
      status: 409,
      error: "A user with this email already exists"
    };
  }

  return { ok: true };
}

export function buildBootstrapAdminFields({ email, passwordHash, name }) {
  return {
    email: String(email).toLowerCase().trim(),
    password: passwordHash,
    role: "admin",
    status: "active",
    name: String(name || "OTO DIAL Admin").trim() || "OTO DIAL Admin",
    adminRoles: getAllAdminRoles()
  };
}

export { MIN_BOOTSTRAP_PASSWORD_LENGTH };

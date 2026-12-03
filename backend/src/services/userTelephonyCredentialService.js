/**
 * M8.1-A: Per-user Telnyx telephony credential provisioning + JWT minting.
 *
 * Ownership is always derived from authenticated userId (never client input).
 * Provider create/createToken are injectable for unit tests (no live Telnyx required).
 */

import UserTelephonyCredential from "../models/UserTelephonyCredential.js";
import axios from "axios";
import getTelnyxClient from "./telnyxService.js";

const TELNYX_API = "https://api.telnyx.com/v2";

const LOCK_MS = Math.max(
  5_000,
  Number(process.env.TELNYX_TELEPHONY_PROVISION_LOCK_MS || 30_000)
);

/** @typedef {{ findOne: Function, findOneAndUpdate: Function, updateOne: Function }} TelephonyCredRepo */

function defaultRepo() {
  return UserTelephonyCredential;
}

export class TelephonyCredentialError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{ httpStatus?: number, cause?: unknown }} [opts]
   */
  constructor(code, message, opts = {}) {
    super(message);
    this.name = "TelephonyCredentialError";
    this.code = code;
    this.httpStatus = opts.httpStatus || 503;
    if (opts.cause !== undefined) this.cause = opts.cause;
  }
}

function cleanEnvStr(value) {
  if (value == null) return "";
  let s = String(value).trim();
  if (
    (s.startsWith('"') && s.endsWith('"')) ||
    (s.startsWith("'") && s.endsWith("'"))
  ) {
    s = s.slice(1, -1).trim();
  }
  return s;
}

/**
 * Credential Connection that per-user telephony credentials are created under.
 * Prefers a dedicated connection (no shared ANI override) over the legacy shared one.
 */
export function getWebRtcCredentialConnectionId(env = process.env) {
  return (
    cleanEnvStr(env.TELNYX_PER_USER_CREDENTIAL_CONNECTION_ID) ||
    cleanEnvStr(env.TELNYX_CONNECTION_ID)
  );
}

/** Per-user WebRTC credentials (isolation) are on when TELNYX_PER_USER_CREDENTIALS=true. */
/**
 * Optional staged rollout: TELNYX_PER_USER_CREDENTIALS_USER_IDS=<id,id> limits per-user mode
 * to those users ("*" or empty = everyone once the main flag is on).
 */
export function isPerUserTelephonyCredentialsEnabled(env = process.env, userId = null) {
  if (!/^(1|true|yes|on)$/i.test(cleanEnvStr(env.TELNYX_PER_USER_CREDENTIALS))) return false;
  const list = cleanEnvStr(env.TELNYX_PER_USER_CREDENTIALS_USER_IDS)
    .split(/[,;\s]+/)
    .map((x) => x.trim())
    .filter(Boolean);
  if (list.length === 0 || list.includes("*")) return true;
  return userId != null && list.includes(String(userId));
}

function extractTelnyxError(err) {
  return (
    err?.response?.data?.errors?.[0]?.detail ||
    err?.response?.data?.errors?.[0]?.title ||
    err?.response?.data?.error ||
    err?.message ||
    "Unknown Telnyx error"
  );
}

function normalizeCreateResponse(raw) {
  const data = raw?.data && typeof raw.data === "object" ? raw.data : raw;
  if (!data || typeof data !== "object") return null;
  const id = data.id != null ? String(data.id).trim() : "";
  if (!id) return null;
  return {
    id,
    sipUsername:
      data.sip_username != null ? String(data.sip_username).trim() : null,
    // Intentionally ignore sip_password — never persist or return to clients.
  };
}

function normalizeTokenResponse(raw) {
  if (typeof raw === "string") return raw.trim() || null;
  if (raw && typeof raw === "object" && "data" in raw) {
    const d = raw.data;
    if (typeof d === "string") return d.trim() || null;
  }
  if (raw != null) {
    const s = String(raw).trim();
    return s || null;
  }
  return null;
}

/**
 * Default Telnyx provider adapter — plain REST (POST /v2/telephony_credentials,
 * POST /v2/telephony_credentials/{id}/token, DELETE /v2/telephony_credentials/{id}).
 * REST is used instead of SDK helpers so behaviour does not depend on SDK version.
 */
export function createDefaultTelnyxTelephonyProvider(_unusedTelnyxClient = null, env = process.env) {
  const apiKey = cleanEnvStr(env.TELNYX_API_KEY);
  const headers = () => {
    if (!apiKey) {
      throw new TelephonyCredentialError("telnyx_unavailable", "Telnyx API key not configured", {
        httpStatus: 503,
      });
    }
    return { Authorization: `Bearer ${apiKey}`, "Content-Type": "application/json" };
  };
  return {
    async createCredential({ connectionId, name, tag }) {
      const body = { connection_id: connectionId, name };
      if (tag) body.tag = tag;
      const resp = await axios.post(`${TELNYX_API}/telephony_credentials`, body, {
        headers: headers(),
        timeout: 15000,
      });
      const normalized = normalizeCreateResponse(resp?.data);
      if (!normalized) {
        throw new TelephonyCredentialError(
          "telnyx_create_invalid",
          "Telnyx create credential returned no id",
          { httpStatus: 502 }
        );
      }
      return normalized;
    },
    async createToken(credentialId) {
      const resp = await axios.post(
        `${TELNYX_API}/telephony_credentials/${encodeURIComponent(String(credentialId))}/token`,
        {},
        { headers: headers(), timeout: 15000, responseType: "text", transformResponse: (x) => x }
      );
      const token = normalizeTokenResponse(resp?.data);
      if (!token) {
        throw new TelephonyCredentialError(
          "telnyx_token_invalid",
          "Telnyx createToken returned empty JWT",
          { httpStatus: 502 }
        );
      }
      return token;
    },
    async deleteCredential(credentialId) {
      await axios.delete(
        `${TELNYX_API}/telephony_credentials/${encodeURIComponent(String(credentialId))}`,
        { headers: headers(), timeout: 15000 }
      );
    },
  };
}

function isLockHeld(doc, now = new Date()) {
  if (!doc?.provisionLockUntil) return false;
  const until = new Date(doc.provisionLockUntil).getTime();
  return Number.isFinite(until) && until > now.getTime();
}

/**
 * Ensure the authenticated user has a ready telephony credential (idempotent).
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {{ provider?: ReturnType<typeof createDefaultTelnyxTelephonyProvider>, connectionId?: string, env?: NodeJS.ProcessEnv, repo?: TelephonyCredRepo }} [opts]
 */
export async function ensureUserTelephonyCredential(userId, opts = {}) {
  if (!userId) {
    throw new TelephonyCredentialError(
      "missing_user",
      "Authenticated user required",
      { httpStatus: 401 }
    );
  }
  const uid = String(userId);
  const env = opts.env || process.env;
  const repo = opts.repo || defaultRepo();
  const connectionId =
    cleanEnvStr(opts.connectionId) || getWebRtcCredentialConnectionId(env);
  if (!connectionId) {
    throw new TelephonyCredentialError(
      "webrtc_not_configured",
      "WebRTC credential connection is not configured",
      { httpStatus: 503 }
    );
  }

  const provider =
    opts.provider || createDefaultTelnyxTelephonyProvider(getTelnyxClient());

  let doc = await repo.findOne({ userId: uid });
  if (doc?.status === "ready" && doc.telnyxCredentialId) {
    if (doc.connectionId && doc.connectionId !== connectionId) {
      // Connection rotated — mark failed so we can reprovision (do not auto-delete at Telnyx here).
      await repo.updateOne(
        { userId: uid },
        {
          $set: {
            status: "failed",
            lastError: "connection_id_changed",
          },
        }
      );
      doc = await repo.findOne({ userId: uid });
    } else {
      return doc;
    }
  }

  if (doc?.status === "pending" && isLockHeld(doc)) {
    throw new TelephonyCredentialError(
      "provisioning_in_progress",
      "Telephony credential provisioning in progress; retry shortly",
      { httpStatus: 503 }
    );
  }

  const lockUntil = new Date(Date.now() + LOCK_MS);
  try {
    doc = await repo.findOneAndUpdate(
      {
        userId: uid,
        $or: [
          { status: { $in: ["failed", "revoked", "pending"] } },
          { status: { $exists: false } },
          {
            status: "ready",
            $or: [
              { telnyxCredentialId: null },
              { telnyxCredentialId: { $exists: false } },
              { telnyxCredentialId: "" },
            ],
          },
        ],
      },
      {
        $set: {
          status: "pending",
          provisionLockUntil: lockUntil,
          lastError: null,
          connectionId,
        },
        $setOnInsert: {
          userId: uid,
        },
      },
      { upsert: true, new: true }
    );
  } catch (err) {
    if (err?.code === 11000) {
      doc = await repo.findOne({ userId: uid });
      if (doc?.status === "ready" && doc.telnyxCredentialId) return doc;
      if (doc?.status === "pending" && isLockHeld(doc)) {
        throw new TelephonyCredentialError(
          "provisioning_in_progress",
          "Telephony credential provisioning in progress; retry shortly",
          { httpStatus: 503 }
        );
      }
      throw new TelephonyCredentialError(
        "provision_conflict",
        "Could not claim telephony credential provision lock",
        { httpStatus: 503, cause: err }
      );
    }
    throw err;
  }

  // Re-check after claim: another worker may have finished as ready.
  const fresh = await repo.findOne({ userId: uid });
  if (fresh?.status === "ready" && fresh.telnyxCredentialId) {
    return fresh;
  }

  try {
    const created = await provider.createCredential({
      connectionId,
      name: `otodial-user-${uid}`,
      tag: "otodial-m81a",
    });

    const updated = await repo.findOneAndUpdate(
      {
        userId: uid,
        status: "pending",
        $or: [
          { telnyxCredentialId: null },
          { telnyxCredentialId: { $exists: false } },
          { telnyxCredentialId: "" },
        ],
      },
      {
        $set: {
          status: "ready",
          telnyxCredentialId: created.id,
          sipUsername: created.sipUsername || null,
          connectionId,
          provisionedAt: new Date(),
          provisionLockUntil: null,
          lastError: null,
        },
      },
      { new: true }
    );

    if (updated?.status === "ready" && updated.telnyxCredentialId) {
      return updated;
    }

    // Race: another request finished first — prefer DB ready row; delete orphan at provider.
    const winner = await repo.findOne({ userId: uid });
    if (
      winner?.status === "ready" &&
      winner.telnyxCredentialId &&
      String(winner.telnyxCredentialId) !== String(created.id)
    ) {
      try {
        await provider.deleteCredential(created.id);
      } catch (delErr) {
        console.warn(
          "[M8.1-A] orphan telephony credential cleanup failed:",
          extractTelnyxError(delErr)
        );
      }
      return winner;
    }

    if (winner?.status === "ready" && winner.telnyxCredentialId) {
      return winner;
    }

    await repo.updateOne(
      { userId: uid },
      {
        $set: {
          status: "failed",
          lastError: "provision_persist_race",
          provisionLockUntil: null,
        },
      }
    );
    throw new TelephonyCredentialError(
      "provision_persist_failed",
      "Failed to persist telephony credential",
      { httpStatus: 503 }
    );
  } catch (err) {
    if (err instanceof TelephonyCredentialError) {
      await repo
        .updateOne(
          { userId: uid, status: "pending" },
          {
            $set: {
              status: "failed",
              lastError: String(err.code || err.message).slice(0, 500),
              provisionLockUntil: null,
            },
          }
        )
        .catch(() => {});
      throw err;
    }
    const detail = extractTelnyxError(err);
    await repo
      .updateOne(
        { userId: uid },
        {
          $set: {
            status: "failed",
            lastError: String(detail).slice(0, 500),
            provisionLockUntil: null,
          },
        }
      )
      .catch(() => {});
    throw new TelephonyCredentialError(
      "telnyx_create_failed",
      "Failed to provision telephony credential",
      { httpStatus: 502, cause: err }
    );
  }
}

/**
 * Mint a JWT for the authenticated user's assigned credential only.
 * Ignores any client-supplied credential id.
 *
 * @param {string|import('mongoose').Types.ObjectId} userId
 * @param {{ provider?: object, connectionId?: string, env?: NodeJS.ProcessEnv, ensure?: boolean, repo?: TelephonyCredRepo }} [opts]
 */
export async function mintLoginTokenForUser(userId, opts = {}) {
  const ensure = opts.ensure !== false;
  const repo = opts.repo || defaultRepo();
  let doc = await repo.findOne({ userId: String(userId) });
  if (!(doc?.status === "ready" && doc.telnyxCredentialId)) {
    if (!ensure) {
      throw new TelephonyCredentialError(
        "credential_not_ready",
        "No ready telephony credential for user",
        { httpStatus: 503 }
      );
    }
    doc = await ensureUserTelephonyCredential(userId, opts);
  }
  if (!doc || doc.status !== "ready" || !doc.telnyxCredentialId) {
    throw new TelephonyCredentialError(
      "credential_not_ready",
      "No ready telephony credential for user",
      { httpStatus: 503 }
    );
  }

  const provider =
    opts.provider || createDefaultTelnyxTelephonyProvider(getTelnyxClient());

  try {
    const loginToken = await provider.createToken(doc.telnyxCredentialId);
    await repo.updateOne(
      { userId: String(userId), telnyxCredentialId: doc.telnyxCredentialId },
      { $set: { lastMintedAt: new Date() } }
    );
    return {
      loginToken,
      sipUsername: doc.sipUsername || null,
      connectionId: doc.connectionId || getWebRtcCredentialConnectionId(opts.env),
      telnyxCredentialId: doc.telnyxCredentialId,
      status: doc.status,
    };
  } catch (err) {
    if (err instanceof TelephonyCredentialError) throw err;
    throw new TelephonyCredentialError(
      "telnyx_token_failed",
      "Failed to mint WebRTC login token",
      { httpStatus: 502, cause: err }
    );
  }
}

/**
 * Revoke local binding and best-effort delete at Telnyx (verified delete API).
 */
export async function revokeUserTelephonyCredential(userId, opts = {}) {
  const uid = String(userId);
  const repo = opts.repo || defaultRepo();
  const doc = await repo.findOne({ userId: uid });
  if (!doc) return { ok: true, reason: "not_found" };

  const provider =
    opts.provider || createDefaultTelnyxTelephonyProvider(getTelnyxClient());
  const credId = doc.telnyxCredentialId;
  if (credId && opts.deleteAtProvider !== false) {
    try {
      await provider.deleteCredential(credId);
    } catch (err) {
      console.warn(
        "[M8.1-A] Telnyx credential delete failed:",
        extractTelnyxError(err)
      );
    }
  }

  await repo.updateOne(
    { userId: uid },
    {
      $set: {
        status: "revoked",
        revokedAt: new Date(),
        telnyxCredentialId: null,
        sipUsername: null,
        provisionLockUntil: null,
        lastError: null,
      },
    }
  );
  return { ok: true, reason: "revoked" };
}

/**
 * Minimal in-memory repo for unit tests (not for production).
 */
export function createMemoryTelephonyCredentialRepo() {
  /** @type {Map<string, object>} */
  const byUser = new Map();

  function clone(doc) {
    return doc ? { ...doc } : null;
  }

  function matchesFilter(doc, filter) {
    if (!doc) return false;
    if (filter.userId != null && String(doc.userId) !== String(filter.userId)) {
      return false;
    }
    if (filter.status != null) {
      if (typeof filter.status === "string") {
        if (doc.status !== filter.status) return false;
      } else if (filter.status.$in) {
        if (!filter.status.$in.includes(doc.status)) return false;
      }
    }
    if (filter.$or) {
      const ok = filter.$or.some((clause) => {
        if (clause.status?.$in) return clause.status.$in.includes(doc.status);
        if (clause.status?.$exists === false) return doc.status == null;
        if (clause.status === "ready" && clause.$or) {
          if (doc.status !== "ready") return false;
          return clause.$or.some((c) => {
            if (c.telnyxCredentialId === null) return !doc.telnyxCredentialId;
            if (c.telnyxCredentialId?.$exists === false)
              return doc.telnyxCredentialId == null;
            if (c.telnyxCredentialId === "") return doc.telnyxCredentialId === "";
            return false;
          });
        }
        if (clause.telnyxCredentialId === null) return !doc.telnyxCredentialId;
        if (clause.telnyxCredentialId?.$exists === false)
          return doc.telnyxCredentialId == null;
        if (clause.telnyxCredentialId === "") return doc.telnyxCredentialId === "";
        if (clause.telnyxCredentialId != null && !clause.telnyxCredentialId.$in)
          return String(doc.telnyxCredentialId) === String(clause.telnyxCredentialId);
        return false;
      });
      if (!ok) return false;
    }
    if (filter.telnyxCredentialId != null && !filter.telnyxCredentialId.$in) {
      if (String(doc.telnyxCredentialId) !== String(filter.telnyxCredentialId))
        return false;
    }
    return true;
  }

  return {
    async findOne(filter) {
      const doc = byUser.get(String(filter.userId));
      if (!doc) return null;
      return matchesFilter(doc, filter) ? clone(doc) : null;
    },
    async findOneAndUpdate(filter, update, options = {}) {
      let doc = byUser.get(String(filter.userId));
      if (!doc) {
        if (!options.upsert) return null;
        doc = {
          userId: String(filter.userId),
          status: "pending",
          telnyxCredentialId: null,
          sipUsername: null,
          connectionId: null,
          provisionLockUntil: null,
          lastError: null,
        };
        if (update.$setOnInsert) Object.assign(doc, update.$setOnInsert);
        byUser.set(String(filter.userId), doc);
      } else if (!matchesFilter(doc, filter)) {
        if (options.upsert && !byUser.has(String(filter.userId))) {
          /* unreachable */
        } else if (!matchesFilter(doc, filter)) {
          return null;
        }
      }
      if (update.$set) Object.assign(doc, update.$set);
      byUser.set(String(doc.userId), doc);
      return options.new === false ? null : clone(doc);
    },
    async updateOne(filter, update) {
      const doc = byUser.get(String(filter.userId));
      if (!doc || !matchesFilter(doc, filter)) return { matchedCount: 0 };
      if (update.$set) Object.assign(doc, update.$set);
      byUser.set(String(doc.userId), doc);
      return { matchedCount: 1 };
    },
    /** @internal test helper */
    _dump() {
      return [...byUser.values()].map(clone);
    },
  };
}

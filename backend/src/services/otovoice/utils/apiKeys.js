import crypto from "node:crypto";
import { OtoVoiceApiKey } from "../../../models/otovoice/index.js";

export function hashApiKey(rawKey) {
  return crypto.createHash("sha256").update(String(rawKey ?? "")).digest("hex");
}

export async function generateWorkspaceApiKey({
  userId,
  workspaceId = "",
  label = "Workspace API Key",
  ApiKeyModel = OtoVoiceApiKey,
} = {}) {
  const rawKey = `ovk_${crypto.randomBytes(24).toString("hex")}`;
  const keyPrefix = rawKey.slice(0, 12);
  const keyHash = hashApiKey(rawKey);

  const record = await ApiKeyModel.create({
    userId,
    workspaceId,
    label,
    keyPrefix,
    keyHash,
    active: true,
    lastUsedAt: null,
  });

  return { rawKey, record };
}

export async function authenticateWorkspaceApiKey(req, ApiKeyModel = OtoVoiceApiKey) {
  let rawKey = req?.headers?.["x-otovoice-api-key"];

  if (!rawKey) {
    const auth = req?.headers?.authorization ?? req?.headers?.["Authorization"];
    if (auth) {
      const match = String(auth).match(/^Bearer\s+(.+)$/i);
      if (match) rawKey = match[1].trim();
    }
  }

  if (!rawKey) return null;

  const keyHash = hashApiKey(rawKey);
  let doc;
  try {
    doc = await ApiKeyModel.findOne({ keyHash, active: true });
  } catch {
    return null;
  }

  if (!doc) return null;

  try {
    doc.lastUsedAt = new Date();
    await doc.save();
  } catch {}

  return {
    userId: String(doc.userId),
    workspaceId: doc.workspaceId || "",
    apiKeyId: String(doc._id),
  };
}

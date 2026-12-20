import crypto from "node:crypto";

const FALLBACK_SECRET = "otovoice-dev-fallback";

function resolveKeyMaterial() {
  const envKey = process.env.OTOVOICE_ENCRYPTION_KEY;
  if (envKey && typeof envKey === "string" && envKey.length > 0) {
    return { key: crypto.createHash("sha256").update(envKey).digest(), fallback: false };
  }
  const jwtSecret = process.env.JWT_SECRET || FALLBACK_SECRET;
  return { key: crypto.createHash("sha256").update(jwtSecret).digest(), fallback: true };
}

const { key, fallback: IS_FALLBACK_KEY } = resolveKeyMaterial();

export function isUsingFallbackKey() {
  return IS_FALLBACK_KEY;
}

export function encryptSecret(plaintext) {
  if (plaintext === null || plaintext === undefined || plaintext === "") return "";
  try {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv("aes-256-gcm", key, iv);
    const ciphertext = Buffer.concat([cipher.update(String(plaintext), "utf8"), cipher.final()]);
    const tag = cipher.getAuthTag();
    return `v1:${iv.toString("base64")}:${tag.toString("base64")}:${ciphertext.toString("base64")}`;
  } catch (err) {
    return "";
  }
}

export function decryptSecret(encoded) {
  if (!encoded || typeof encoded !== "string" || encoded === "") return "";
  try {
    const parts = encoded.split(":");
    if (parts.length !== 4 || parts[0] !== "v1") return "";
    const [, ivB64, tagB64, cipherB64] = parts;
    const iv = Buffer.from(ivB64, "base64");
    const tag = Buffer.from(tagB64, "base64");
    const ciphertext = Buffer.from(cipherB64, "base64");
    const decipher = crypto.createDecipheriv("aes-256-gcm", key, iv);
    decipher.setAuthTag(tag);
    const plaintext = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    return plaintext.toString("utf8");
  } catch (err) {
    return "";
  }
}

export function maskSecret(plaintext) {
  if (!plaintext || typeof plaintext !== "string") return "";
  const s = String(plaintext);
  if (s.length <= 4) return "****";
  if (s.startsWith("sk-")) return `sk-...${s.slice(-4)}`;
  return `${s.slice(0, 2)}...${s.slice(-4)}`;
}


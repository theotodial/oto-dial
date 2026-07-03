/**
 * Repair legacy blog upload filenames (e.g. ".pn.png", "wm..png").
 */
export function repairUploadFilename(filename = "") {
  let name = String(filename || "").trim();
  if (!name) return name;

  name = name.replace(/\.{2,}/g, ".");
  name = name.replace(/\.pn\.(png|jpe?g|webp|gif)$/i, ".$1");
  name = name.replace(/\.(png|jpe?g|webp|gif)\.\1$/i, ".$1");
  name = name.replace(/\.p\.(png|jpe?g|webp|gif)$/i, ".$1");

  return name;
}

export function repairBlogMediaUrl(url) {
  if (!url || typeof url !== "string") return url || "";
  const value = url.trim();
  if (!value || value.startsWith("data:")) return value;

  if (value.startsWith("/")) {
    const parts = value.split("/");
    const base = parts.pop() || "";
    const fixed = repairUploadFilename(base);
    if (fixed !== base) {
      parts.push(fixed);
      return parts.join("/");
    }
    return value;
  }

  try {
    const parsed = new URL(value);
    const parts = parsed.pathname.split("/");
    const base = parts.pop() || "";
    const fixed = repairUploadFilename(base);
    if (fixed !== base) {
      parts.push(fixed);
      parsed.pathname = parts.join("/");
      return parsed.toString();
    }
    return value;
  } catch {
    const slash = value.lastIndexOf("/");
    if (slash === -1) return repairUploadFilename(value);
    const base = value.slice(slash + 1);
    const fixed = repairUploadFilename(base);
    return fixed !== base ? `${value.slice(0, slash + 1)}${fixed}` : value;
  }
}

export function uploadPathVariants(relativePath = "") {
  const normalized = String(relativePath || "").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!normalized) return [];

  const parts = normalized.split("/");
  const base = parts.pop() || "";
  const dir = parts.length ? `${parts.join("/")}/` : "";
  const repaired = repairUploadFilename(base);

  const variants = new Set([
    normalized,
    `${dir}${repaired}`,
    normalized.replace(/\.{2,}/g, "."),
    normalized.replace(/\.pn\.png$/i, ".png"),
    normalized.replace(/\.pn\.jpe?g$/i, ".jpg"),
    `${dir}${base.replace(/\.{2,}/g, ".")}`,
    `${dir}${base.replace(/\.pn\.png$/i, ".png")}`
  ]);

  return Array.from(variants).filter(Boolean);
}

export default {
  repairUploadFilename,
  repairBlogMediaUrl,
  uploadPathVariants
};

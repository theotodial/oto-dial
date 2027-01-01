export function normalizeOAuthProduct(value) {
  const v = String(value || "").trim().toLowerCase();
  return v === "otovoice" || v === "otodial" ? v : "";
}

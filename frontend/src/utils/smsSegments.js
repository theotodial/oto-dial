// SMS segment math (GSM-7 160/153, UCS-2 70/67), mirrors backend smsBillingService.calculateSmsParts.
const GSM_BASIC =
  "@£$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà";
const GSM_EXT = "^{}\\[~]|€\f";
const BASIC = new Set(Array.from(GSM_BASIC));
const EXT = new Set(Array.from(GSM_EXT));

export function smsEncoding(text = "") {
  for (const ch of String(text)) {
    if (!BASIC.has(ch) && !EXT.has(ch)) return "UNICODE";
  }
  return "GSM";
}

/** { encoding, units, segments, perSegment, limit, remainingInSegment } */
export function smsSegmentInfo(text = "") {
  const s = String(text || "");
  const encoding = smsEncoding(s);
  if (encoding === "UNICODE") {
    const units = s.length; // UTF-16 code units (emoji count as 2, as carriers bill them)
    const segments = units <= 70 ? 1 : Math.ceil(units / 67);
    const limit = segments <= 1 ? 70 : segments * 67;
    return { encoding, units, segments: Math.max(1, segments), perSegment: segments <= 1 ? 70 : 67, limit };
  }
  let units = 0;
  for (const ch of s) units += EXT.has(ch) ? 2 : 1;
  const segments = units <= 160 ? 1 : Math.ceil(units / 153);
  const limit = segments <= 1 ? 160 : segments * 153;
  return { encoding, units, segments: Math.max(1, segments), perSegment: segments <= 1 ? 160 : 153, limit };
}

/** "142/160 · 1 segment" or "72/70 · 2 segments (Unicode/emoji)" (single-segment capacity shown). */
export function smsCounterLabel(text = "") {
  const info = smsSegmentInfo(text);
  const cap = info.encoding === "UNICODE" ? 70 : 160;
  const seg = info.segments + " segment" + (info.segments === 1 ? "" : "s");
  return info.units + "/" + cap + " · " + seg + (info.encoding === "UNICODE" ? " (Unicode/emoji)" : "");
}

package com.otodial.admin.data

import java.text.DecimalFormat
import java.text.DecimalFormatSymbols
import java.time.Instant
import java.time.LocalDate
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale
import kotlin.math.abs
import kotlin.math.roundToLong

/** Formatters for KPIs, money, dates and labels. All inputs are NaN/Infinity-safe. */
object Fmt {
    private val sym = DecimalFormatSymbols(Locale.US)
    private fun df(p: String) = DecimalFormat(p, sym).apply { roundingMode = java.math.RoundingMode.HALF_UP }

    fun money(v: Double, decimals: Int = 2): String {
        val x = finite(v)
        val pattern = if (decimals <= 0) "#,##0" else "#,##0." + "0".repeat(decimals)
        val body = df(pattern).format(abs(x))
        return if (x < 0 && body.any { it in '1'..'9' }) "-$$body" else "$$body"
    }

    /** Telecom cost: sub-dollar amounts keep 4 decimals ($0.0062), larger ones 2 ($18.42). */
    fun cost(v: Double): String { val x = finite(v); return if (x != 0.0 && abs(x) < 1) money(x, 4) else money(x) }

    /** $980.40, $12.4K, $1.25M — for tiles. */
    fun moneyCompact(v: Double): String {
        val x = finite(v)
        return if (abs(x) < 10_000) money(x, if (abs(x) >= 1000) 0 else 2) else (if (x < 0) "-$" else "$") + compactAbs(abs(x))
    }

    fun int(v: Number): String = df("#,##0").format(finite(v.toDouble()).roundToLong())

    /** 1,234 · 12.5K · 3.4M */
    fun compact(v: Double): String {
        val x = finite(v)
        return if (abs(x) < 10_000) int(x) else (if (x < 0) "-" else "") + compactAbs(abs(x))
    }

    private fun compactAbs(x: Double): String = when {
        x >= 1_000_000_000 -> df("0.##").format(x / 1_000_000_000) + "B"
        x >= 1_000_000 -> df("0.##").format(x / 1_000_000) + "M"
        else -> df("0.#").format(x / 1_000) + "K"
    }

    fun pct(v: Double, decimals: Int = 1): String {
        val x = finite(v)
        return (if (decimals <= 0) df("0") else df("0." + "0".repeat(decimals))).format(x) + "%"
    }

    /** Fraction 0..1 for progress bars / rings. Zero, negative or NaN totals give 0 (never NaN). */
    fun fraction(part: Double, total: Double): Float {
        val p = finite(part); val t = finite(total)
        if (t <= 0.0) return 0f
        val f = (p / t).toFloat()
        return if (f.isNaN()) 0f else f.coerceIn(0f, 1f)
    }

    /** Percentage of total (0 when total is 0). */
    fun share(part: Double, total: Double): Double = Fmt.fraction(part, total) * 100.0

    fun duration(seconds: Double): String {
        val s = finite(seconds).coerceAtLeast(0.0).roundToLong()
        val h = s / 3600; val m = (s % 3600) / 60; val r = s % 60
        return when {
            h > 0 -> "${h}h ${m}m"
            m > 0 -> "${m}m ${r}s"
            else -> "${r}s"
        }
    }

    fun minutes(v: Double): String = df("#,##0.#").format(finite(v)) + " min"

    /** ISO-8601 (Mongo / JS toISOString) or epoch millis → epoch millis. */
    fun parseTime(s: String?): Long? {
        if (s.isNullOrBlank()) return null
        val t = s.trim()
        t.toLongOrNull()?.let { return if (it < 100_000_000_000L) it * 1000 else it }
        return try { Instant.parse(t).toEpochMilli() } catch (_: Exception) {
            try { OffsetDateTime.parse(t).toInstant().toEpochMilli() } catch (_: Exception) {
                try { LocalDate.parse(t.take(10)).atStartOfDay(ZoneId.systemDefault()).toInstant().toEpochMilli() } catch (_: Exception) { null }
            }
        }
    }

    fun relative(ms: Long?, now: Long = System.currentTimeMillis()): String {
        if (ms == null || ms <= 0) return "—"
        val d = (now - ms) / 1000
        return when {
            d < 0 -> dateShort(ms)
            d < 45 -> "just now"
            d < 3600 -> "${d / 60}m ago"
            d < 86_400 -> "${d / 3600}h ago"
            d < 172_800 -> "Yesterday"
            d < 7 * 86_400 -> "${d / 86_400}d ago"
            else -> dateShort(ms)
        }
    }

    fun dateShort(ms: Long?, zone: ZoneId = ZoneId.systemDefault()): String =
        if (ms == null) "—" else DateTimeFormatter.ofPattern("MMM d", Locale.US).format(Instant.ofEpochMilli(ms).atZone(zone))

    fun dateTime(ms: Long?, zone: ZoneId = ZoneId.systemDefault()): String =
        if (ms == null) "—" else DateTimeFormatter.ofPattern("MMM d, yyyy · h:mm a", Locale.US).format(Instant.ofEpochMilli(ms).atZone(zone))

    /** "2026-12-08" → "Dec 8" for chart axes. */
    fun dayLabel(isoDay: String): String = try {
        DateTimeFormatter.ofPattern("MMM d", Locale.US).format(LocalDate.parse(isoDay.take(10)))
    } catch (_: Exception) { isoDay.take(10) }

    /** monthlyCost → Monthly cost · pending_activation → Pending activation · SMS-ids kept readable. */
    fun humanize(key: String): String {
        if (key.isBlank()) return key
        val spaced = key.replace('_', ' ').replace('-', ' ')
            .replace(Regex("([a-z0-9])([A-Z])"), "$1 $2")
            .replace(Regex("([A-Z]+)([A-Z][a-z])"), "$1 $2")
            .trim().replace(Regex("\\s+"), " ")
        val words = spaced.split(' ')
        return words.mapIndexed { i, w ->
            val up = w.uppercase()
            when {
                up in ACRONYMS -> up
                i == 0 -> w.replaceFirstChar { it.uppercase() }
                w.length > 1 && w.all { it.isUpperCase() } -> w
                else -> w.lowercase()
            }
        }.joinToString(" ")
    }
    private val ACRONYMS = setOf("SMS", "ID", "KYC", "API", "URL", "SEO", "ASR", "SIP", "IP", "USD", "AI", "DID", "MMS", "OTP", "UTC", "ICE", "RTT", "CPU", "TTL", "ARPU")

    /** +14155550100 → +1 (415) 555-0100. Other formats are returned unchanged. */
    fun phone(raw: String?): String {
        if (raw.isNullOrBlank()) return "—"
        val digits = raw.filter { it.isDigit() }
        return when {
            digits.length == 11 && digits.startsWith("1") -> "+1 (${digits.substring(1, 4)}) ${digits.substring(4, 7)}-${digits.substring(7)}"
            digits.length == 10 && !raw.trim().startsWith("+") -> "(${digits.substring(0, 3)}) ${digits.substring(3, 6)}-${digits.substring(6)}"
            else -> raw.trim()
        }
    }

    fun initials(name: String?): String {
        val n = name?.trim().orEmpty()
        if (n.isEmpty()) return "?"
        val base = if ('@' in n && ' ' !in n) n.substringBefore('@') else n
        val parts = base.split(Regex("[\\s._-]+")).filter { it.isNotBlank() }
        return when {
            parts.isEmpty() -> "?"
            parts.size == 1 -> parts[0].take(2).uppercase()
            else -> (parts[0].take(1) + parts[1].take(1)).uppercase()
        }
    }

    /** Server search params are used as Mongo $regex; escape so "(" or "+1" can't 500 the endpoint. */
    fun escapeRegex(s: String): String = s.trim().replace(Regex("[.*+?^${'$'}{}()|\\[\\]\\\\]")) { "\\" + it.value }
}

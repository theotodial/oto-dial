package com.otodial.admin.data

import org.json.JSONArray
import org.json.JSONObject

/**
 * Turns any admin JSON payload into readable rows: money for cost/revenue fields, dates for xxxAt / xxxDate fields,
 * percentages for rate/ratio/margin, masked secrets. Pure (unit tested) — the Explorer UI just renders it.
 */
object ExplorerFormat {
    private val HIDDEN = setOf("success", "__v", "password", "sessions", "generatedAt")
    private val SECRET = Regex("(?i)(secret|token|password|apikey|api_key|private|credential|signing)")
    private val MONEY = Regex("(?i)(cost|revenue|amount|price|fee|fees|usd|profit|margin_?usd|balance_?usd|paid|refund|spend|mrr|arpu|gross|net(?!work))")
    private val PCT = Regex("(?i)(percent|pct|rate|ratio|margin)$")
    private val STATUSY = Regex("(?i)(status|state|health|level|severity|decision|mode)$")
    private val TIME = Regex("(?i)(at|date|time|timestamp|since|until|expires|start|end)$")

    fun hidden(key: String) = key in HIDDEN

    /** Row label: humanized key without the unit suffix the formatted value already shows ("latencyMs" → "Latency"). */
    fun label(key: String): String {
        val h = Fmt.humanize(key)
        val stripped = h.replace(Regex("(?i)\\s+(ms|seconds|secs|sec|percent|pct|usd|in usd)$"), "")
        return stripped.ifBlank { h }
    }

    fun isSecret(key: String) = SECRET.containsMatchIn(key)

    fun value(key: String, v: Any?): String {
        if (v == null || v == JSONObject.NULL) return "—"
        if (isSecret(key) && v !is Boolean && v !is Number) return "••••••"
        return when (v) {
            is Boolean -> if (v) "Yes" else "No"
            is Number -> number(key, v.toDouble())
            is String -> string(key, v)
            is JSONArray -> when {
                v.length() == 0 -> "None"
                (0 until v.length()).all { v.opt(it) is String || v.opt(it) is Number } && v.length() <= 12 -> (0 until v.length()).joinToString(", ") { v.opt(it).toString() }
                else -> "${v.length()} items"
            }
            is JSONObject -> "${v.length()} fields"
            else -> v.toString()
        }
    }

    fun number(key: String, d: Double): String {
        val x = finite(d)
        val k = key.lowercase()
        return when {
            PCT.containsMatchIn(key) -> if (k.contains("ratio") && x <= 1.0) Fmt.pct(x * 100) else Fmt.pct(x)
            MONEY.containsMatchIn(key) && listOf("count", "credits", "referral", "users", "invoices", "events", "seconds", "minutes").none { k.contains(it) } -> if (kotlin.math.abs(x) < 1 && x != 0.0) Fmt.money(x, 4) else Fmt.money(x)
            (k.endsWith("ms") || k.endsWith("latency")) && !k.endsWith("sms") -> Fmt.int(x) + " ms"
            k.endsWith("seconds") || k.endsWith("sec") -> Fmt.duration(x)
            k.endsWith("minutes") -> Fmt.minutes(x)
            x == Math.floor(x) -> Fmt.int(x)
            else -> java.text.DecimalFormat("#,##0.##", java.text.DecimalFormatSymbols(java.util.Locale.US)).format(x)
        }
    }

    fun string(key: String, s: String): String {
        val t = s.trim()
        if (t.isEmpty()) return "—"
        if (TIME.containsMatchIn(key) || Regex("^\\d{4}-\\d{2}-\\d{2}T").containsMatchIn(t)) Fmt.parseTime(t)?.let { return Fmt.dateTime(it) }
        if (STATUSY.containsMatchIn(key) && Regex("^[a-z][a-z0-9_-]{0,40}$").matches(t)) return Fmt.humanize(t)
        if (Regex("^\\+?\\d{10,15}$").matches(t)) return Fmt.phone(t)
        return if (t.length > 240) t.take(240) + "…" else t
    }

    /** Best label for an object in a list. */
    fun title(o: JSONObject): String = o.firstStr("name", "title", "label", "email", "userEmail", "phoneNumber", "number", "subject", "type", "event", "eventType", "status", "id", "_id") ?: "Item"

    fun subtitle(o: JSONObject): String {
        val t = title(o)
        val keys = listOf("email", "userEmail", "description", "message", "reason", "type", "direction", "phoneNumber", "to", "from", "amount", "totalCost", "cost", "createdAt", "timestamp", "updatedAt")
        return keys.asSequence().mapNotNull { k -> if (!o.has2(k)) null else value(k, o.opt(k)).takeIf { it != t && it != "—" } }.take(2).joinToString(" · ")
    }

    fun status(o: JSONObject): String? = o.firstStr("status", "state", "severity", "level", "health", "moderationStatus", "quarantineStatus")

    /** Root-level numeric highlights (also one level deep), most informative first, max [limit]. */
    fun highlights(root: JSONObject?, limit: Int = 6): List<Pair<String, String>> {
        if (root == null) return emptyList()
        val out = ArrayList<Pair<String, String>>()
        fun scan(o: JSONObject, prefix: String?) {
            val it = o.keys()
            while (it.hasNext() && out.size < limit) {
                val k = it.next()
                if (hidden(k)) continue
                val v = o.opt(k)
                if (v is Number && !(v.toDouble().isNaN())) out.add(label(k) to number(k, v.toDouble()))
            }
            if (prefix == null) {
                val it2 = o.keys()
                while (it2.hasNext() && out.size < limit) { val k = it2.next(); (o.opt(k) as? JSONObject)?.let { scan(it, k) } }
            }
        }
        scan(root, null)
        return out.take(limit)
    }
}

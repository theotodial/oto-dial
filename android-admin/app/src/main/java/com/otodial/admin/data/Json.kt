package com.otodial.admin.data

import org.json.JSONArray
import org.json.JSONObject

/*
 * Null-safe, NaN-safe JSON accessors. Every admin endpoint is read through these so a missing field,
 * an explicit null, a "null" string, a numeric string or NaN can never crash a screen.
 */

fun parseJsonOrNull(text: String?): JSONObject? = try {
    if (text.isNullOrBlank()) null else JSONObject(text)
} catch (_: Exception) { null }

fun JSONObject?.has2(key: String): Boolean = this != null && has(key) && !isNull(key)

/** Trimmed string, or null for missing / null / blank / "null" / "undefined". */
fun JSONObject?.str(key: String): String? {
    if (!has2(key)) return null
    val v = this!!.opt(key) ?: return null
    if (v is JSONObject || v is JSONArray) return null
    val t = v.toString().trim()
    return if (t.isEmpty() || t.equals("null", true) || t.equals("undefined", true)) null else t
}

fun JSONObject?.strOr(key: String, fallback: String): String = str(key) ?: fallback

/** First non-null string among keys. */
fun JSONObject?.firstStr(vararg keys: String): String? { for (k in keys) str(k)?.let { return it }; return null }

fun finite(x: Double): Double = if (x.isNaN() || x.isInfinite()) 0.0 else x

/** Number (accepts numeric strings / booleans), 0.0 for missing, malformed, NaN or Infinity. */
fun JSONObject?.num(key: String): Double = numOrNull(key) ?: 0.0

fun JSONObject?.numOrNull(key: String): Double? {
    if (!has2(key)) return null
    val x = when (val v = this!!.opt(key)) {
        is Number -> v.toDouble()
        is String -> v.trim().replace(",", "").toDoubleOrNull()
        is Boolean -> if (v) 1.0 else 0.0
        else -> null
    } ?: return null
    return if (x.isNaN() || x.isInfinite()) null else x
}

fun JSONObject?.int(key: String): Int {
    val d = num(key)
    return when {
        d >= Int.MAX_VALUE -> Int.MAX_VALUE
        d <= Int.MIN_VALUE -> Int.MIN_VALUE
        else -> d.toInt()
    }
}

fun JSONObject?.bool(key: String, fallback: Boolean = false): Boolean {
    if (!has2(key)) return fallback
    return when (val v = this!!.opt(key)) {
        is Boolean -> v
        is Number -> v.toDouble() != 0.0
        is String -> v.trim().lowercase() in setOf("true", "1", "yes", "on")
        else -> fallback
    }
}

fun JSONObject?.obj(key: String): JSONObject? = if (has2(key)) this!!.optJSONObject(key) else null
fun JSONObject?.arr(key: String): JSONArray? = if (has2(key)) this!!.optJSONArray(key) else null

/** Walks nested objects: json.at("report","totals"). */
fun JSONObject?.at(vararg keys: String): JSONObject? {
    var cur: JSONObject? = this
    for (k in keys) cur = cur.obj(k) ?: return null
    return cur
}

fun JSONArray?.objects(): List<JSONObject> {
    if (this == null) return emptyList()
    val out = ArrayList<JSONObject>(length())
    for (i in 0 until length()) optJSONObject(i)?.let { out.add(it) }
    return out
}

fun JSONArray?.strings(): List<String> {
    if (this == null) return emptyList()
    val out = ArrayList<String>(length())
    for (i in 0 until length()) {
        val v = opt(i)
        if (v != null && v != JSONObject.NULL) v.toString().trim().takeIf { it.isNotEmpty() && it != "null" }?.let { out.add(it) }
    }
    return out
}

/** id || _id as string (Mongo payloads use both). */
fun JSONObject?.idOf(): String = firstStr("id", "_id") ?: ""

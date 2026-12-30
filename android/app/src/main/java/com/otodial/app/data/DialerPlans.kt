package com.otodial.app.data

import org.json.JSONObject
import java.net.URI
import java.util.Locale

/** Hides internal calling limits that older server messages, ledger rows or notifications may still carry. */
object BillingPrivacy {
    const val PAUSED = "Calling is temporarily paused on this account. Please contact support."
    private val capCodes = setOf("FAIR_USE_WALLET_EMPTY", "DAILY_CALL_CAP", "DIALER_PAUSED", "FAIR_USE_EXCEEDED", "FAIR_USE_LIMIT")
    private val patterns = listOf(
        Regex("fair[ -]?use", RegexOption.IGNORE_CASE),
        Regex("DAILY_CALL_CAP|FAIR_USE_", RegexOption.IGNORE_CASE),
        Regex("daily (call |outbound )?(limit|cap)", RegexOption.IGNORE_CASE),
        Regex("today'?s limit", RegexOption.IGNORE_CASE),
        Regex("limit of [\\d,]+ (outbound )?calls", RegexOption.IGNORE_CASE),
        Regex("[\\d,]+\\s*(outbound )?calls\\s*(/|per|a)\\s*day", RegexOption.IGNORE_CASE),
        Regex("voice overage", RegexOption.IGNORE_CASE),
        Regex("monthly minutes", RegexOption.IGNORE_CASE),
        Regex("of your monthly", RegexOption.IGNORE_CASE),
        Regex("compliance review", RegexOption.IGNORE_CASE),
        Regex("\\$0\\.015"),
    )
    fun revealsLimit(text: String?): Boolean = !text.isNullOrBlank() && patterns.any { it.containsMatchIn(text) }
    fun clean(text: String?, code: String? = null): String? =
        if ((code != null && code in capCodes) || revealsLimit(text)) PAUSED else text
    fun apiError(json: JSONObject?, fallback: String?): String? {
        val code = json?.str("code")
        if (code != null && code in capCodes) return PAUSED
        return clean(fallback)
    }
}

object PlanKeys {
    fun of(vararg values: String?): String? {
        for (v in values) {
            val k = v.orEmpty().lowercase(Locale.US).trim()
            if (k == "basic" || k == "basic plan") return "basic"
            if (k == "super" || k == "super plan") return "super"
        }
        return null
    }
    fun display(name: String?): String? = when (of(name)) { "basic" -> "Basic"; "super" -> "Super"; else -> name }
}

data class ExtraNumber(val phone: String, val paidThrough: Long, val pastDue: Boolean)

/** GET /api/dialer-plan/usage. Internal caps are only used to decide whether calling is paused; they are never stored for display. */
data class DialerUsage(
    val fairUse: Boolean,
    val planKey: String? = null,
    val planName: String? = null,
    val price: Double = 0.0,
    val periodEnd: Long = 0,
    val maxUsers: Int = 1,
    val maxConcurrent: Int = 1,
    val extraSeats: Int = 0,
    val minutesUsed: Double = 0.0,
    val callsToday: Int = 0,
    val activeCalls: Int = 0,
    val smsIncluded: Int = 0,
    val smsRemaining: Int = 0,
    val smsRate: Double = 0.02,
    val walletUsd: Double = 0.0,
    val paused: Boolean = false,
    val teamMember: Boolean = false,
    val numbersIncluded: Int = 1,
    val numbersActive: Int = 0,
    val extraNumberPrice: Double = 3.99,
    val extraNumbers: List<ExtraNumber> = emptyList(),
) {
    val extraNumberNext get() = fairUse && numbersActive >= numbersIncluded
}

data class WalletEntry(val id: String, val description: String, val amountUsd: Double, val at: Long)
data class WalletInfo(val balanceUsd: Double, val ledger: List<WalletEntry>, val topups: List<Int>)

data class TeamMember(val id: String, val email: String, val name: String, val status: String, val invitedAt: Long, val joinedAt: Long)
data class TeamInfo(
    val planKey: String?, val planName: String?, val maxUsers: Int, val seatsUsed: Int, val extraSeats: Int, val minExtraSeats: Int,
    val canInvite: Boolean, val canBuySeats: Boolean, val seatPriceConfigured: Boolean, val stripeManaged: Boolean,
    val maxConcurrent: Int, val members: List<TeamMember>, val isOwner: Boolean = true, val viewerId: String = "",
)
data class TeamInvite(val url: String, val email: String, val emailSent: Boolean)

object DialerParse {
    private fun JSONObject.d(k: String, def: Double = 0.0) = finiteDouble(k) ?: def
    private fun JSONObject.i(k: String, def: Int = 0) = finiteDouble(k)?.toInt() ?: def
    private fun time(j: JSONObject, k: String) = AppViewModel.parseTime(j.str(k))

    fun usage(j: JSONObject?): DialerUsage? {
        if (j == null || j.optBoolean("success", true).not()) return null
        val wallet = j.optJSONObject("wallet") ?: JSONObject()
        val member = j.optJSONObject("viewer")?.optBoolean("teamMember") == true
        if (!j.optBoolean("fairUse")) return DialerUsage(false, walletUsd = wallet.d("balanceUsd"), teamMember = member)
        val l = j.optJSONObject("limits") ?: JSONObject()
        val v = j.optJSONObject("voice") ?: JSONObject()
        val c = j.optJSONObject("calls") ?: JSONObject()
        val s = j.optJSONObject("sms") ?: JSONObject()
        val n = j.optJSONObject("numbers")
        val cap = v.d("cap")
        val overNoFunds = cap > 0 && v.d("used") >= cap && wallet.d("balanceMills") < 15
        return DialerUsage(
            fairUse = true, planKey = j.str("planKey"), planName = j.str("planName"), price = j.d("price"), periodEnd = time(j, "periodEnd"),
            maxUsers = l.i("maxUsers", 1), maxConcurrent = l.i("maxConcurrentCalls", 1), extraSeats = l.i("extraUserSeats"),
            minutesUsed = v.d("used"), callsToday = c.i("today"), activeCalls = c.i("active"),
            smsIncluded = s.i("included"), smsRemaining = s.i("remaining"), smsRate = s.d("usdPerSegment", 0.02),
            walletUsd = wallet.d("balanceUsd"), paused = j.optJSONObject("guard")?.optBoolean("paused") == true || overNoFunds,
            teamMember = member, numbersIncluded = n?.i("included", 1) ?: 1, numbersActive = n?.i("active", 0) ?: 0,
            extraNumberPrice = n?.d("extraPriceUsd", 3.99) ?: 3.99,
            extraNumbers = n?.optJSONArray("extras").objects().mapNotNull { e -> e.str("phoneNumber")?.let { ExtraNumber(it, time(e, "paidThrough"), e.optBoolean("pastDue")) } },
        )
    }

    fun wallet(j: JSONObject?): WalletInfo? {
        val w = j?.optJSONObject("wallet") ?: return null
        val amounts = j.optJSONArray("topupAmountsUsd")?.let { a -> (0 until a.length()).map { a.optInt(it) }.filter { it > 0 } }.orEmpty()
        val ledger = j.optJSONArray("ledger").objects().map { e ->
            val type = e.txt("type")
            val raw = e.txt("description")
            val desc = when {
                type.contains("voice", true) || raw.contains("overage", true) -> "Calling charge"
                BillingPrivacy.revealsLimit(raw) -> "Account adjustment"
                raw.isNotBlank() -> raw
                type == "topup" -> "Wallet top-up"
                else -> "Wallet transaction"
            }
            WalletEntry(e.txt("id"), desc, e.d("amountUsd"), time(e, "createdAt"))
        }
        return WalletInfo(w.d("balanceUsd"), ledger, amounts.ifEmpty { listOf(10, 25, 50, 100) })
    }

    fun team(j: JSONObject?): TeamInfo? {
        val t = j?.optJSONObject("team") ?: return null
        val viewer = j.optJSONObject("viewer")
        return TeamInfo(
            planKey = t.str("planKey"), planName = t.str("planName"), maxUsers = t.i("maxUsers", 1), seatsUsed = t.i("seatsUsed", 1),
            extraSeats = t.i("extraUserSeats"), minExtraSeats = t.i("minExtraSeats"),
            canInvite = t.optBoolean("canInvite"), canBuySeats = t.optBoolean("canBuySeats"),
            seatPriceConfigured = t.optBoolean("seatPriceConfigured"), stripeManaged = t.optBoolean("stripeManaged"),
            maxConcurrent = t.optJSONObject("limits")?.i("maxConcurrentCalls", 1) ?: 1,
            members = t.optJSONArray("members").objects().mapNotNull { m ->
                TeamMember(m.str("id") ?: return@mapNotNull null, m.txt("email"), m.txt("name"), m.txt("status"), time(m, "invitedAt"), time(m, "joinedAt"))
            },
            isOwner = viewer?.str("role") != "member", viewerId = viewer?.txt("userId").orEmpty(),
        )
    }

    /** The Stripe session id on otodial.com/billing?wallet_topup=success&session_id=… */
    fun topupSession(url: String?): String? = runCatching {
        val u = URI(url.orEmpty())
        if (u.host?.lowercase() !in setOf("otodial.com", "www.otodial.com", "app.otodial.com")) null
        else if (!u.path.orEmpty().startsWith("/billing")) null
        else CheckoutUrls.query(u).let { q -> if (q["wallet_topup"] == "success") q["session_id"]?.takeIf { it.isNotBlank() } else null }
    }.getOrNull()

    fun usd(v: Double): String = String.format(Locale.US, if (v < 0) "-$%,.2f" else "$%,.2f", kotlin.math.abs(if (v.isFinite()) v else 0.0))
}

/** Exact port of web frontend/src/utils/smsSegments.js: GSM-7 160/153, UCS-2 70/67 (UTF-16 units, emoji = 2). */
data class SmsInfo(val encoding: String, val units: Int, val segments: Int, val perSegment: Int, val limit: Int) {
    val unicode get() = encoding == "UNICODE"
    val label: String get() = "$units/" + (if (unicode) 70 else 160) + " · $segments segment" + (if (segments == 1) "" else "s") + (if (unicode) " (Unicode/emoji)" else "")
}

object SmsSegments {
    private val BASIC = "@£\$¥èéùìòÇ\nØø\rÅåΔ_ΦΓΛΩΠΨΣΘΞÆæßÉ !\"#¤%&'()*+,-./0123456789:;<=>?¡ABCDEFGHIJKLMNOPQRSTUVWXYZÄÖÑÜ§¿abcdefghijklmnopqrstuvwxyzäöñüà".toSet()
    private val EXT = "^{}\\[~]|€\u000c".toSet()

    fun info(text: String): SmsInfo {
        val unicode = text.any { it !in BASIC && it !in EXT }
        if (unicode) {
            val units = text.length
            val seg = if (units <= 70) 1 else (units + 66) / 67
            return SmsInfo("UNICODE", units, maxOf(1, seg), if (seg <= 1) 70 else 67, if (seg <= 1) 70 else seg * 67)
        }
        var units = 0
        for (ch in text) units += if (ch in EXT) 2 else 1
        val seg = if (units <= 160) 1 else (units + 152) / 153
        return SmsInfo("GSM", units, maxOf(1, seg), if (seg <= 1) 160 else 153, if (seg <= 1) 160 else seg * 153)
    }

    /** What sending this message costs: Super's included segments first, the rest from the wallet. */
    fun cost(text: String, usage: DialerUsage?): String {
        val n = if (text.isEmpty()) 0 else info(text).segments
        val rate = usage?.smsRate ?: 0.02
        if (usage?.fairUse == true) {
            val included = minOf(n, usage.smsRemaining)
            val paid = n - included
            return when {
                usage.smsIncluded > 0 && paid == 0 -> "Included SMS · " + usage.smsRemaining + " of " + usage.smsIncluded + " segments left"
                usage.smsIncluded > 0 -> DialerParse.usd(paid * rate) + " from wallet · " + included + " included segment" + (if (included == 1) "" else "s")
                else -> DialerParse.usd(paid * rate) + " from wallet · " + DialerParse.usd(rate) + "/segment"
            }
        }
        return DialerParse.usd(n * rate) + " · " + DialerParse.usd(rate) + "/segment"
    }
}

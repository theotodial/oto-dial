package com.otodial.app.data

import org.json.JSONObject
import java.net.URI
import java.util.Locale

/** A self-service plan from GET /api/subscription/plans (public catalog). */
data class Plan(
    val id: String, val name: String, val type: String?, val price: Double, val currency: String,
    val credits: Double, val minutes: Double, val sms: Double, val numbers: Int,
    val unlimited: Boolean, val campaign: Boolean, val comingSoon: Boolean, val unavailable: Boolean, val hasStripePrice: Boolean,
) {
    val purchasable get() = !comingSoon && !unavailable && price > 0 && hasStripePrice
    val priceLabel get() = Money.format(price, currency)
    val key get() = PlanKeys.of(type, name)
    val isSuper get() = key == "super"
    val displayName get() = when (key) { "basic" -> "Basic"; "super" -> "Super"; else -> name }
    /** Both plans are unlimited calling. Internal limits are never shown. */
    val features: List<Pair<String, Boolean>> get() = if (isSuper) listOf(
        "Unlimited US/Canada calling" to true,
        "2 users · 2 active calls at a time" to true,
        "1 US local number included" to true,
        "250 SMS segments/mo included, then $0.02/segment" to true,
        "Add team seats: $12/mo each" to true,
    ) else listOf(
        "Unlimited US/Canada calling" to true,
        "1 user · 1 active call at a time" to true,
        "1 US local number included" to true,
        "SMS from your wallet at $0.02/segment" to true,
    )
    val tagline get() = if (isSuper) "For teams sharing numbers and a wallet." else "For a solo caller who dials every day."
}

data class Addon(val id: String, val name: String, val type: String, val price: Double, val currency: String, val quantity: Int, val unavailable: Boolean) {
    val priceLabel get() = Money.format(price, currency)
    val unitLabel get() = when (type) { "minutes" -> "minutes"; "sms" -> "SMS"; else -> "credits" }
}

/** GET /api/subscription/current. Unlimited values arrive as the string "∞" and become [unlimited] = true. */
data class SubscriptionInfo(
    val planName: String?, val status: String, val active: Boolean, val unlimited: Boolean,
    val periodStart: Long, val periodEnd: Long,
    val creditsRemaining: Double?, val creditsTotal: Double?, val minutesRemaining: Double?, val minutesTotal: Double?,
    val smsRemaining: Double?, val smsTotal: Double?, val numbersTotal: Int,
) {
    val hasPlan get() = status != "inactive" && planName != null && planName != "No Plan"
    val statusLabel get() = when (status.lowercase()) {
        "active" -> "Active"; "cancelled", "canceled" -> "Cancelled"; "past_due" -> "Payment due"; "suspended" -> "Suspended"
        "pending_activation", "pending" -> "Activating"; "inactive" -> "No plan"; "expired" -> "Expired"; else -> status.replaceFirstChar { it.uppercase() }
    }
}

data class Invoice(
    val id: String, val status: String, val amount: Double, val currency: String, val issuedAt: Long,
    val description: String, val hostedUrl: String?, val pdfUrl: String?,
) {
    val amountLabel get() = Money.format(amount, currency)
    val paid get() = status == "paid"
}

enum class PlanCategory { CALLING, CAMPAIGN }

object Money {
    fun format(v: Double, currency: String = "USD"): String {
        val sym = when (currency.uppercase()) { "USD", "CAD", "AUD" -> "$"; "EUR" -> "€"; "GBP" -> "£"; else -> currency.uppercase() + " " }
        if (!v.isFinite()) return sym + "0"
        return if (v == Math.floor(v)) sym + String.format(Locale.US, "%,.0f", v) else sym + String.format(Locale.US, "%,.2f", v)
    }
    fun count(v: Double): String = if (!v.isFinite()) "0" else String.format(Locale.US, "%,d", Math.round(v))
}

object BillingParse {
    private fun JSONObject.num(key: String): Double? {
        if (!has(key) || isNull(key)) return null
        val raw = opt(key)
        if (raw is String) return raw.toDoubleOrNull()?.takeIf { it.isFinite() }
        return optDouble(key).takeIf { it.isFinite() }
    }
    private fun JSONObject.isInfinity(key: String) = (opt(key) as? String)?.trim() == "∞"

    fun isTrial(j: JSONObject): Boolean {
        val t = j.txt("type").lowercase(); val n = j.txt("name").lowercase().trim()
        return t == "trial" || n == "trial" || n.startsWith("trial ")
    }

    /** Only the two current plans, Basic and Super. Legacy plans and "coming soon" items are never offered. */
    fun plans(json: JSONObject?): List<Plan> = json?.optJSONArray("plans").objects()
        .mapNotNull { j ->
            val id = j.str("_id") ?: return@mapNotNull null
            val type = j.str("type")
            val name = j.str("name") ?: j.str("planName") ?: return@mapNotNull null
            val key = PlanKeys.of(j.str("planKey")) ?: PlanKeys.of(type) ?: (if (type == null) PlanKeys.of(name) else null)
            if (key == null || j.optBoolean("comingSoon") || j.optBoolean("smsCampaignPlan") || j.optBoolean("adminOnly")) return@mapNotNull null
            Plan(id, name, key, j.num("price") ?: if (key == "super") 29.99 else 19.99, j.txt("currency", "USD"),
                credits = 0.0, minutes = 0.0, sms = if (key == "super") 250.0 else 0.0, numbers = 1,
                unlimited = true, campaign = false, comingSoon = false,
                unavailable = j.optBoolean("temporarilyUnavailable"), hasStripePrice = j.str("stripePriceId") != null)
        }
        .distinctBy { it.type }
        .sortedBy { it.price }

    fun addons(json: JSONObject?): List<Addon> = json?.optJSONArray("addons").objects().mapNotNull { j ->
        Addon(j.str("_id") ?: return@mapNotNull null, j.txt("name", "Add-on"), j.txt("type", "credits"), j.num("price") ?: 0.0,
            j.txt("currency", "USD"), j.optInt("quantity", 0), j.optBoolean("temporarilyUnavailable"))
    }

    fun subscription(j: JSONObject?): SubscriptionInfo? {
        if (j == null) return null
        val unlimited = j.optBoolean("displayUnlimited") || j.isInfinity("creditsRemaining") || j.isInfinity("minutesRemaining")
        val limits = j.optJSONObject("limits")
        return SubscriptionInfo(
            planName = j.str("planName"), status = j.txt("status", "inactive"), active = j.optBoolean("isActive") || j.str("status") == "active",
            unlimited = unlimited,
            periodStart = AppViewModel.parseTime(j.str("periodStart")), periodEnd = AppViewModel.parseTime(j.str("periodEnd")),
            creditsRemaining = j.num("creditsRemaining"), creditsTotal = j.num("totalCredits"),
            minutesRemaining = j.num("minutesRemaining"), minutesTotal = j.num("totalMinutes"),
            smsRemaining = j.num("smsRemaining"), smsTotal = j.num("totalSMS"),
            numbersTotal = limits?.optInt("numbersTotal", 1) ?: 1,
        )
    }

    /** GET /api/stripe/invoices (additive endpoint, tenant-isolation). */
    fun invoices(json: JSONObject?): List<Invoice> = json?.optJSONArray("invoices").objects().mapNotNull { j ->
        Invoice(j.str("id") ?: j.str("invoiceId") ?: return@mapNotNull null, j.txt("status", "unknown"), j.num("amount") ?: j.num("amountPaid") ?: 0.0,
            j.txt("currency", "usd"), AppViewModel.parseTime(j.str("issuedAt") ?: j.str("createdAt")),
            j.str("description") ?: when (j.str("purchaseType")) { "addon" -> "Add-on purchase"; "subscription" -> "Subscription"; else -> "Payment" },
            j.str("hostedUrl") ?: j.str("hostedInvoiceUrl"), j.str("pdfUrl") ?: j.str("invoicePdf"))
    }.sortedByDescending { it.issuedAt }
}

/**
 * In-app Stripe browser navigation rules. Stripe sends the user back to
 * {FRONTEND_URL}/billing?success=true|addon or ?cancel=true|addon (stripeCheckoutRoutes.js) and the
 * billing portal back to /billing?portal=return. Those URLs are caught and never shown.
 */
object CheckoutUrls {
    enum class Action { STAY, SUCCESS, CANCEL, RETURNED, EXTERNAL_APP, BLOCK }
    private val appHosts = setOf("otodial.com", "www.otodial.com", "app.otodial.com")

    fun classify(url: String?): Action {
        val u = runCatching { URI(url.orEmpty().trim()) }.getOrNull() ?: return Action.BLOCK
        val scheme = u.scheme?.lowercase() ?: return Action.BLOCK
        if (scheme == "about" || scheme == "data" || scheme == "blob") return Action.STAY
        if (scheme != "https" && scheme != "http") return if (scheme == "javascript" || scheme == "file" || scheme == "content") Action.BLOCK else Action.EXTERNAL_APP
        val host = u.host?.lowercase() ?: return Action.BLOCK
        if (host in appHosts) {
            val path = u.path.orEmpty()
            val q = query(u)
            if (path.startsWith("/billing") || path.startsWith("/dashboard") || path.startsWith("/subscription")) {
                return when {
                    q["wallet_topup"] == "success" -> Action.SUCCESS
                    q["wallet_topup"] == "cancel" -> Action.CANCEL
                    q["success"] != null -> Action.SUCCESS
                    q["cancel"] != null || q["canceled"] != null -> Action.CANCEL
                    else -> Action.RETURNED
                }
            }
        }
        return Action.STAY
    }

    /** "addon" for an add-on return (?success=addon), else "plan". */
    fun purchaseKind(url: String?): String = runCatching { query(URI(url.orEmpty())) }.getOrNull()?.let { q ->
        when { q["wallet_topup"] != null -> "wallet"; q["success"] == "addon" -> "addon"; else -> "plan" }
    } ?: "plan"

    fun query(u: URI): Map<String, String> = u.rawQuery.orEmpty().split('&').filter { it.isNotBlank() }.associate {
        val k = it.substringBefore('='); val v = it.substringAfter('=', "")
        java.net.URLDecoder.decode(k, "UTF-8") to java.net.URLDecoder.decode(v, "UTF-8")
    }

    fun host(url: String?): String = runCatching { URI(url.orEmpty()).host }.getOrNull()?.lowercase()?.removePrefix("www.") ?: ""
    fun isSecure(url: String?): Boolean = url.orEmpty().startsWith("https://")
    fun isStripe(url: String?): Boolean = host(url).let { it == "stripe.com" || it.endsWith(".stripe.com") }
}

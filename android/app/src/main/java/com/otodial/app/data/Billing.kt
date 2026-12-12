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
    /** Same copy rules as the web (frontend/src/utils/planDisplay.js getPlanFeatureBullets). */
    val features: List<Pair<String, Boolean>> get() = when {
        unlimited -> listOf("Free virtual number" to true, "Unlimited telecom credits" to true, "SMS not included" to false, "Email support" to true)
        campaign -> listOf("Free virtual number" to true, "${Money.count(sms)} SMS (inbound + outbound)" to true, "No call credits, SMS only" to true,
            "Pro campaigns: templates & analytics" to true, "Email support" to true)
        else -> listOf("Free virtual number" to true, "${Money.count(credits)} telecom credits" to true, "Calls & SMS billed from your credits" to true, "Email support" to true)
    }
    val tagline get() = when {
        unlimited -> "Unlimited outbound calling for power users"
        campaign -> "SMS-first campaigns with templates and analytics"
        name.lowercase().contains("basic") -> "Perfect for individuals and small teams"
        else -> "For growing businesses and power users"
    }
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

    /** Mirrors web Billing.jsx: hide Trial (admin only) and the legacy $119.99 tier; unlimited first, then by price. */
    fun plans(json: JSONObject?): List<Plan> = json?.optJSONArray("plans").objects()
        .filterNot { isTrial(it) }
        .mapNotNull { j ->
            val id = j.str("_id") ?: return@mapNotNull null
            val limits = j.optJSONObject("limits") ?: JSONObject()
            val type = j.str("type")
            val name = j.str("name") ?: j.str("planName") ?: return@mapNotNull null
            val unlimited = j.optBoolean("displayUnlimited") || type.equals("unlimited", true) || name.lowercase().contains("unlimited")
            val campaign = j.optBoolean("smsCampaignPlan") || type.equals("sms_campaign", true) || type.equals("campaign", true)
            val comingSoon = j.optBoolean("comingSoon") || name in setOf("Unlimited Call", "Enterprise") || type.equals("enterprise", true)
            Plan(id, name, type, j.num("price") ?: 0.0, j.txt("currency", "USD"),
                credits = limits.num("creditsTotal") ?: j.num("creditsIncluded") ?: limits.num("minutesTotal") ?: 0.0,
                minutes = limits.num("minutesTotal") ?: 0.0, sms = limits.num("smsTotal") ?: 0.0, numbers = limits.optInt("numbersTotal", 1),
                unlimited = unlimited, campaign = campaign, comingSoon = comingSoon,
                unavailable = j.optBoolean("temporarilyUnavailable"), hasStripePrice = j.str("stripePriceId") != null)
        }
        .filterNot { String.format(Locale.US, "%.2f", it.price) == "119.99" }
        .sortedWith(compareByDescending<Plan> { it.unlimited && !it.comingSoon }.thenBy { it.price })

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
                    q["success"] != null -> Action.SUCCESS
                    q["cancel"] != null || q["canceled"] != null -> Action.CANCEL
                    else -> Action.RETURNED
                }
            }
        }
        return Action.STAY
    }

    /** "addon" for an add-on return (?success=addon), else "plan". */
    fun purchaseKind(url: String?): String = runCatching { query(URI(url.orEmpty()))["success"] }.getOrNull()?.let { if (it == "addon") "addon" else "plan" } ?: "plan"

    fun query(u: URI): Map<String, String> = u.rawQuery.orEmpty().split('&').filter { it.isNotBlank() }.associate {
        val k = it.substringBefore('='); val v = it.substringAfter('=', "")
        java.net.URLDecoder.decode(k, "UTF-8") to java.net.URLDecoder.decode(v, "UTF-8")
    }

    fun host(url: String?): String = runCatching { URI(url.orEmpty()).host }.getOrNull()?.lowercase()?.removePrefix("www.") ?: ""
    fun isSecure(url: String?): Boolean = url.orEmpty().startsWith("https://")
    fun isStripe(url: String?): Boolean = host(url).let { it == "stripe.com" || it.endsWith(".stripe.com") }
}

package com.otodial.admin.data

import com.otodial.admin.BuildConfig
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.SocketTimeoutException
import java.net.URL
import java.net.URLEncoder

class ApiResult(val code: Int, val json: JSONObject?, val error: String?) {
    val ok get() = code in 200..299 && error == null
    val unauthorized get() = code == 401
    val forbidden get() = code == 403
    /** Body when ok, else throws a readable error (used by Loadable loaders). */
    fun body(): JSONObject = if (ok) (json ?: JSONObject()) else throw ApiException(code, error ?: "Request failed")
}

class ApiException(val code: Int, message: String) : Exception(message)

/** Maps a failed HTTP response to a clear admin-facing message. Pure: unit tested. */
fun apiErrorMessage(code: Int, json: JSONObject?): String {
    val server = json.firstStr("error", "message")
    return when {
        code == 0 -> "Can't reach otodial.com. Check your connection."
        code == 401 -> "Your admin session expired. Please sign in again."
        code == 403 && server != null -> server
        code == 403 -> "Your admin role doesn't include this section."
        code == 404 -> server ?: "Not found."
        code == 408 -> "The server took too long. Pull to retry."
        code == 429 -> "Too many requests. Wait a moment and retry."
        code in 500..599 -> server?.takeIf { it.length < 160 } ?: "Otodial had a problem ($code). Try again shortly."
        else -> server ?: "Request failed ($code)"
    }
}

fun q(s: String): String = URLEncoder.encode(s, "UTF-8")

/** Builds "a=1&b=x" skipping null/blank values. */
fun query(vararg pairs: Pair<String, Any?>): String = pairs
    .filter { (_, v) -> v != null && v.toString().isNotBlank() }
    .joinToString("&") { (k, v) -> q(k) + "=" + q(v.toString()) }

/**
 * Otodial Admin REST client. Every path / method / param / body field here is taken from backend/src/routes
 * (mounted in backend/index.js: /api/admin -> authenticateUser + requireAdmin + routes/admin/adminRoutes.js).
 * Auth: Authorization: Bearer <JWT from POST /api/admin/auth/login>.
 */
class AdminApi(
    private val tokenProvider: () -> String?,
    private val onUnauthorized: () -> Unit = {},
    /** Test seam: when set, requests are answered in-process (screenshot tests / previews). Never set in the app. */
    private val transport: (suspend (method: String, path: String, body: JSONObject?) -> ApiResult)? = null,
) {
    private val base = BuildConfig.API_ORIGIN

    suspend fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 25_000, auth: Boolean = true): ApiResult =
        transport?.invoke(method, path, body)?.also { if (it.code == 401 && auth) onUnauthorized() } ?: withContext(Dispatchers.IO) {
            var conn: HttpURLConnection? = null
            try {
                conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    connectTimeout = minOf(timeoutMs, 12_000)
                    readTimeout = timeoutMs
                    useCaches = false
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Cache-Control", "no-store")
                    setRequestProperty("User-Agent", "OtodialAdmin/${BuildConfig.VERSION_NAME} (Android)")
                    if (auth) tokenProvider()?.let { setRequestProperty("Authorization", "Bearer $it") }
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json; charset=utf-8")
                        outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
                    }
                }
                val code = conn.responseCode
                val text = (if (code >= 400) conn.errorStream else conn.inputStream)?.bufferedReader()?.use { it.readText() } ?: ""
                val json = parseJsonOrNull(text)
                if (code == 401 && auth) onUnauthorized()
                ApiResult(code, json, if (code >= 400) apiErrorMessage(code, json) else null)
            } catch (_: SocketTimeoutException) {
                ApiResult(408, null, apiErrorMessage(408, null))
            } catch (_: Exception) {
                ApiResult(0, null, apiErrorMessage(0, null))
            } finally {
                try { conn?.disconnect() } catch (_: Exception) {}
            }
        }

    private suspend fun get(path: String, timeoutMs: Int = 25_000) = request("GET", path, null, timeoutMs)
    private suspend fun post(path: String, body: JSONObject = JSONObject(), timeoutMs: Int = 30_000) = request("POST", path, body, timeoutMs)
    private suspend fun patch(path: String, body: JSONObject = JSONObject()) = request("PATCH", path, body)
    private suspend fun put(path: String, body: JSONObject) = request("PUT", path, body)
    private suspend fun delete(path: String) = request("DELETE", path)

    // ---- Auth (routes/admin/adminAuth.js) ----
    suspend fun login(email: String, password: String) =
        request("POST", "/api/admin/auth/login", JSONObject().put("email", email.trim()).put("password", password), auth = false)
    suspend fun me() = get("/api/admin/auth/me", 15_000)

    // ---- Dashboard / analytics ----
    /** routes/admin/adminAnalyticsEnhanced.js — telnyxSync=0 keeps it Mongo-only (fast); 1 pulls live Telnyx billing. */
    suspend fun enhanced(filter: String, liveTelnyx: Boolean = false) =
        get("/api/admin/analytics/enhanced?" + query("filter" to filter, "telnyxSync" to if (liveTelnyx) "1" else "0"), 90_000)
    suspend fun timeSeries(filter: String, liveTelnyx: Boolean = false) =
        get("/api/admin/analytics/time-series/enhanced?" + query("filter" to filter, "telnyxSync" to if (liveTelnyx) "1" else "0"), 90_000)
    suspend fun navCounts() = get("/api/admin/nav-counts?bellLimit=8", 15_000)
    /** routes/analytics/analyticsV2Routes.js GET /admin/overview (range: 24h|7d|30d|90d…, compare=previous_period). */
    suspend fun webOverview(range: String) = get("/api/analytics/admin/overview?" + query("range" to range, "compare" to "previous_period"), 45_000)
    suspend fun usage() = get("/api/admin/usage")
    suspend fun plans() = get("/api/admin/plans")

    // ---- Support (routes/admin/adminSupport.js) ----
    suspend fun supportStats() = get("/api/admin/support/stats", 15_000)
    suspend fun tickets(f: TicketFilter, page: Int = 1) = get("/api/admin/support?" + f.toQuery(page))
    suspend fun ticket(id: String) = get("/api/admin/support/${q(id)}")
    suspend fun replyTicket(id: String, message: String) = patch("/api/admin/support/${q(id)}", JSONObject().put("reply", message.trim()))
    suspend fun updateTicket(id: String, status: String? = null, priority: String? = null, adminNotes: String? = null): ApiResult {
        val b = JSONObject()
        status?.let { b.put("status", it) }; priority?.let { b.put("priority", it) }; adminNotes?.let { b.put("adminNotes", it) }
        return patch("/api/admin/support/${q(id)}", b)
    }
    suspend fun repairTicketSubscription(id: String) = post("/api/admin/support/${q(id)}/repair-subscription", timeoutMs = 60_000)
    suspend fun kycQueue(status: String?, search: String?, page: Int = 1) =
        get("/api/admin/support/kyc?" + query("status" to status, "search" to search?.let { Fmt.escapeRegex(it) }, "page" to page, "limit" to 30))
    suspend fun kycDetail(userId: String) = get("/api/admin/support/kyc/users/${q(userId)}")
    suspend fun kycDecide(userId: String, status: String, reason: String?) =
        patch("/api/admin/support/kyc/users/${q(userId)}", JSONObject().put("status", status).apply { reason?.takeIf { it.isNotBlank() }?.let { put("rejectionReason", it) } })

    // ---- Users (adminUsers.js / adminUsersUpdate.js / adminActions.js) ----
    suspend fun users(search: String, filter: String, sort: String, order: String, page: Int = 1) =
        get("/api/admin/users?" + query("page" to page, "limit" to 50, "search" to search.trim(), "filter" to filter, "sort" to sort, "order" to order))
    suspend fun userDetails(id: String) = get("/api/admin/users/${q(id)}/details", 30_000)
    suspend fun userCredits(id: String) = get("/api/admin/users/${q(id)}/telecom-credits")
    suspend fun setUserStatus(id: String, status: String) = patch("/api/admin/users/${q(id)}/status", JSONObject().put("status", status))
    suspend fun verifyEmail(id: String) = post("/api/admin/users/${q(id)}/verify-email")
    suspend fun setFeatures(id: String, voice: Boolean, campaign: Boolean) =
        patch("/api/admin/users/${q(id)}/features", JSONObject().put("voiceEnabled", voice).put("campaignEnabled", campaign))
    suspend fun setSmsApprovalFlag(id: String, flagged: Boolean) = patch("/api/admin/users/${q(id)}/sms-approval", JSONObject().put("flagged", flagged))
    suspend fun renameUser(id: String, name: String) = patch("/api/admin/users/${q(id)}/name", JSONObject().put("name", name.trim()))
    suspend fun changeEmail(id: String, email: String) = patch("/api/admin/users/${q(id)}/email", JSONObject().put("email", email.trim()))
    suspend fun deleteUser(id: String) = delete("/api/admin/users/${q(id)}")
    suspend fun generatePassword(userId: String) = post("/api/admin/actions/user/generate-password", JSONObject().put("userId", userId))
    suspend fun assignPlan(userId: String, planId: String) = post("/api/admin/actions/subscription/assign", JSONObject().put("userId", userId).put("planId", planId))
    suspend fun changePlan(userId: String, planId: String) = post("/api/admin/actions/subscription/change-plan", JSONObject().put("userId", userId).put("planId", planId))
    suspend fun cancelSubscription(userId: String) = post("/api/admin/actions/subscription/cancel", JSONObject().put("userId", userId))
    suspend fun resumeSubscription(userId: String) = post("/api/admin/actions/subscription/resume", JSONObject().put("userId", userId))
    suspend fun setTrial(userId: String, days: Int) = post("/api/admin/actions/subscription/set-trial", JSONObject().put("userId", userId).put("trialDays", days))
    /** services/subscriptionAddonCreditService.parseLoadedCreditsInput: loadedSms / loadedMinutes / loadedCreditsExpiry. */
    suspend fun loadCredits(userId: String, sms: Int, minutes: Int, expiryIso: String?) = post("/api/admin/actions/subscription/load-credits",
        JSONObject().put("userId", userId).put("loadedSms", sms).put("loadedMinutes", minutes).apply { expiryIso?.let { put("loadedCreditsExpiry", it) } })
    suspend fun assignNumber(userId: String, phone: String) = post("/api/admin/actions/telnyx/assign-number", JSONObject().put("userId", userId).put("phoneNumber", phone.trim()))
    suspend fun blockCalls(userId: String) = post("/api/admin/actions/telnyx/block-calls", JSONObject().put("userId", userId))
    suspend fun blockSms(userId: String) = post("/api/admin/actions/telnyx/block-sms", JSONObject().put("userId", userId))
    suspend fun releaseNumber(phoneNumberId: String) = post("/api/admin/actions/telnyx/release-number", JSONObject().put("phoneNumberId", phoneNumberId))

    // ---- Communications ----
    suspend fun calls(search: String?, direction: String?, status: String?, page: Int = 1) =
        get("/api/admin/calls?" + query("page" to page, "limit" to 50, "search" to search?.let { Fmt.escapeRegex(it) }, "direction" to direction, "status" to status))
    suspend fun callDetail(id: String) = get("/api/admin/calls/${q(id)}")
    suspend fun liveCalls() = get("/api/admin/calls/debug/live")
    suspend fun sms(search: String?, direction: String?, status: String?, page: Int = 1) =
        get("/api/admin/sms?" + query("page" to page, "limit" to 50, "search" to search?.let { Fmt.escapeRegex(it) }, "direction" to direction, "status" to status))
    suspend fun smsApproval(page: Int = 1, limit: Int = 50) = get("/api/admin/sms/approval?" + query("page" to page, "limit" to limit))
    suspend fun approveSms(id: String) = post("/api/admin/sms/approval/${q(id)}/approve")
    suspend fun rejectSms(id: String, reason: String) = post("/api/admin/sms/approval/${q(id)}/reject", JSONObject().put("reason", reason.trim()))
    suspend fun numbers(search: String?, status: String?, page: Int = 1) =
        get("/api/admin/numbers?" + query("page" to page, "limit" to 50, "search" to search?.let { Fmt.escapeRegex(it) }, "status" to status))

    // ---- Revenue ----
    suspend fun stripeReport(window: String) = get("/api/admin/stripe?" + query("window" to window), 60_000)
    suspend fun stripePayments() = get("/api/admin/stripe/payments", 60_000)
    suspend fun stripePaidUsers() = get("/api/admin/stripe/paid-users", 60_000)
    suspend fun stripeRefund(paymentIntentId: String?, chargeId: String?, amountUsd: Double?, reason: String?) = post("/api/admin/stripe/refund",
        JSONObject().apply { paymentIntentId?.let { put("paymentIntentId", it) }; chargeId?.let { put("chargeId", it) }; amountUsd?.let { put("amountUsd", it) }; reason?.let { put("reason", it) } }, 60_000)
    /** reconcile=false: the GET otherwise runs a Stripe reconciliation + auto-repair as a side effect (see audit). Reconcile is an explicit POST below. */
    suspend fun activationFailures(status: String = "open") = get("/api/admin/subscriptions/activation-failures?" + query("status" to status, "limit" to 50, "reconcile" to "false"))
    suspend fun resolveFailure(id: String) = post("/api/admin/subscriptions/activation-failures/${q(id)}/resolve")
    suspend fun repairFailure(id: String) = post("/api/admin/subscriptions/activation-failures/${q(id)}/repair", timeoutMs = 60_000)
    suspend fun reconcileFailures() = post("/api/admin/subscriptions/activation-failures/reconcile", timeoutMs = 90_000)
    suspend fun billingReconciliation(days: Int) = get("/api/admin/analytics/billing/reconciliation?days=$days", 60_000)
    suspend fun profitabilityCache() = get("/api/admin/analytics/profitability/cache", 60_000)
    suspend fun refreshProfitability() = post("/api/admin/analytics/profitability/cache/refresh", timeoutMs = 120_000)

    // ---- Platform ----
    suspend fun systemHealth() = get("/api/admin/system-health")
    suspend fun launchHealth() = get("/api/admin/analytics/live-billing-health", 45_000)
    suspend fun performanceHealth() = get("/api/admin/analytics/performance-health", 45_000)
    suspend fun runtimeHealth() = get("/api/admin/calls/runtime-health")
    suspend fun liveActivity() = get("/api/admin/live-activity?limit=60", 45_000)
    suspend fun syncLiveActivity() = post("/api/admin/live-activity/sync-telnyx", timeoutMs = 90_000)
    suspend fun telnyx(window: String) = get("/api/admin/telnyx?" + query("window" to window), 60_000)
    suspend fun syncTelnyx(window: String) = post("/api/admin/telnyx/sync?" + query("window" to window), timeoutMs = 120_000)
    suspend fun otoAgents() = get("/api/admin/oto-agents/dashboard", 45_000)
    suspend fun otoAgentAction(agentId: String, action: String) = post("/api/admin/oto-agents/agents/${q(agentId)}/${q(action)}")

    // ---- Growth & team ----
    suspend fun notifications() = get("/api/admin/notifications?limit=100")
    suspend fun markNotificationRead(id: String) = patch("/api/admin/notifications/${q(id)}/read")
    suspend fun markAllNotificationsRead() = patch("/api/admin/notifications/read-all")
    suspend fun affiliates() = get("/api/admin/affiliates")
    suspend fun affiliateUsers(id: String) = get("/api/admin/affiliates/${q(id)}/users")
    suspend fun approveAffiliate(id: String) = post("/api/admin/affiliates/${q(id)}/approve")
    suspend fun rejectAffiliate(id: String) = post("/api/admin/affiliates/${q(id)}/reject")
    suspend fun blogs(status: String?, search: String?) = get("/api/blog/admin/all?" + query("page" to 1, "limit" to 50, "status" to status, "search" to search))
    suspend fun deleteBlog(id: String) = delete("/api/blog/admin/${q(id)}")
    suspend fun team() = get("/api/admin/team")
    suspend fun setTeamActive(id: String, active: Boolean) = put("/api/admin/team/${q(id)}", JSONObject().put("isActive", active))

    // ---- Site ----
    suspend fun siteSeo() = get("/api/admin/site/seo")
    suspend fun site404() = get("/api/admin/site/seo/404-logs?limit=120")
    suspend fun siteBuilder() = get("/api/admin/site/builder")
    suspend fun siteEnvironment() = get("/api/admin/site/environment")

    /** Generic GET for read-only explorer modules (path must be one of the audited routes in [Modules]). */
    suspend fun raw(path: String, timeoutMs: Int = 60_000) = get(path, timeoutMs)
}

/** Support list filter → query string for GET /api/admin/support (status, priority, search, page, limit). */
data class TicketFilter(val status: String? = null, val priority: String? = null, val search: String = "") {
    fun toQuery(page: Int = 1): String = query(
        "page" to page, "limit" to 50,
        "status" to status?.takeIf { it in TICKET_STATUSES },
        "priority" to priority?.takeIf { it in TICKET_PRIORITIES },
        "search" to search.takeIf { it.isNotBlank() }?.let { Fmt.escapeRegex(it) }
    )
    companion object {
        val TICKET_STATUSES = listOf("open", "in_progress", "resolved", "closed")
        val TICKET_PRIORITIES = listOf("low", "medium", "high", "urgent")
    }
}

internal fun JSONArray?.size(): Int = this?.length() ?: 0

package com.otodial.app.data

import android.content.Context
import com.otodial.app.BuildConfig
import com.otodial.app.Prefs
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.HttpURLConnection
import java.net.URL
import java.net.URLEncoder

class ApiResult(val code: Int, val json: JSONObject?, val error: String?) {
    val ok get() = code in 200..299 && error == null
    val offline get() = code == 0
    val unauthorized get() = code == 401
}

/** Otodial REST client (same endpoints as the web app). */
class Api(private val app: Context) {
    /** Expose the context for callers that need it (e.g., RecordingsApi). */
    val context: Context = app
    private val base = BuildConfig.API_ORIGIN

    suspend fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 20_000, auth: Boolean = true,
                        onProgress: ((Float) -> Unit)? = null): ApiResult =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                    // HttpURLConnection rejects PATCH; Express honours X-HTTP-Method-Override only with middleware, so use reflection fallback.
                    try { requestMethod = method } catch (_: java.net.ProtocolException) { setPatch(this) }
                    connectTimeout = minOf(timeoutMs, 12_000)
                    readTimeout = timeoutMs
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Cache-Control", "no-store")
                    setRequestProperty("User-Agent", "OtodialAndroid/${BuildConfig.VERSION_NAME}")
                    if (auth) Prefs.authToken(app)?.let { setRequestProperty("Authorization", "Bearer $it") }
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        val bytes = body.toString().toByteArray()
                        setFixedLengthStreamingMode(bytes.size)
                        outputStream.use { out ->
                            // Chunked write so big uploads (KYC photos) can report progress.
                            var off = 0
                            while (off < bytes.size) {
                                val n = minOf(32 * 1024, bytes.size - off)
                                out.write(bytes, off, n); off += n
                                onProgress?.invoke(off.toFloat() / bytes.size)
                            }
                        }
                    }
                }
                val code = conn.responseCode
                val text = (if (code >= 400) conn.errorStream else conn.inputStream)?.bufferedReader()?.use { it.readText() } ?: ""
                conn.disconnect()
                val json = try { if (text.isNotBlank()) JSONObject(text) else null } catch (_: Exception) { null }
                val err = if (code >= 400) (json?.str("error") ?: json?.str("message") ?: when (code) {
                    401 -> "Please sign in again."; 403 -> "Not allowed."; 404 -> "Not found."; in 500..599 -> "Otodial is having trouble. Try again shortly."
                    else -> "Request failed ($code)" }) else null
                ApiResult(code, json, if (err != null) BillingPrivacy.apiError(json, err) else null)
            } catch (e: Exception) {
                ApiResult(0, null, "Can't reach Otodial. Check your connection.")
            }
        }

    /** URL-encodes a path segment. */
    fun encodePath(s: String) = URLEncoder.encode(s, "UTF-8")

    private fun q(s: String) = encodePath(s)

    /** Sets PATCH on an HttpURLConnection (Android's OkHttp-backed impl accepts it; this covers the JVM one). */
    private fun setPatch(c: HttpURLConnection) {
        try {
            val f = HttpURLConnection::class.java.getDeclaredField("method"); f.isAccessible = true; f.set(c, "PATCH")
        } catch (_: Exception) { c.requestMethod = "POST"; c.setRequestProperty("X-HTTP-Method-Override", "PATCH") }
    }

    suspend fun login(email: String, password: String) =
        request("POST", "/api/auth/login", JSONObject().put("email", email).put("password", password), auth = false)

    /** POST /api/auth/register with the full SignupForm.payload() (email, password, firstName, lastName, name, phone, affiliateCode). */
    suspend fun register(payload: JSONObject) = request("POST", "/api/auth/register", payload, 45_000, auth = false)
    suspend fun resendVerification(email: String) = request("POST", "/api/auth/resend-verification", JSONObject().put("email", email), auth = false)
    suspend fun forgotPassword(email: String) = request("POST", "/api/auth/forgot-password", JSONObject().put("email", email), 30_000, auth = false)
    suspend fun resetPassword(token: String, password: String) =
        request("POST", "/api/auth/reset-password", JSONObject().put("token", token).put("password", password), auth = false)

    // ---- account (userRoutes.js)
    suspend fun userProfile() = request("GET", "/api/users/profile", timeoutMs = 25_000)
    suspend fun patchProfile(body: JSONObject) = request("PATCH", "/api/users/profile", body)
    suspend fun changePassword(current: String, next: String) =
        request("POST", "/api/users/change-password", JSONObject().put("currentPassword", current).put("newPassword", next))
    suspend fun uploadProfilePicture(dataUrl: String) =
        request("POST", "/api/users/upload-profile-picture", JSONObject().put("profilePicture", dataUrl), 60_000)
    suspend fun uploadVerification(body: JSONObject, onProgress: (Float) -> Unit) =
        request("POST", "/api/users/upload-verification", body, 120_000, onProgress = onProgress)

    // ---- plans & billing (subscriptionCatalog.js, subscription.js, stripeCheckoutRoutes.js)
    suspend fun plans() = request("GET", "/api/subscription/plans", auth = false)
    suspend fun addons() = request("GET", "/api/subscription/addons", auth = false)
    suspend fun subscription() = request("GET", "/api/subscription/current")
    suspend fun checkout(planId: String) = request("POST", "/api/stripe/checkout", JSONObject().put("planId", planId), 30_000)
    suspend fun checkoutAddon(addonId: String) = request("POST", "/api/stripe/checkout/addon", JSONObject().put("addonId", addonId), 30_000)
    suspend fun billingPortal() = request("POST", "/api/dialer-plan/portal-session", JSONObject(), 30_000)
    suspend fun dialerUsage() = request("GET", "/api/dialer-plan/usage", timeoutMs = 15_000)
    suspend fun wallet() = request("GET", "/api/dialer-plan/wallet", timeoutMs = 15_000)
    suspend fun walletTopup(amountUsd: Int) = request("POST", "/api/dialer-plan/wallet/topup-session", JSONObject().put("amountUsd", amountUsd), 30_000)
    suspend fun walletConfirm(sessionId: String) = request("POST", "/api/dialer-plan/wallet/topup-confirm", JSONObject().put("sessionId", sessionId), 30_000)
    suspend fun team() = request("GET", "/api/dialer-plan/team", timeoutMs = 15_000)
    suspend fun invoices() = request("GET", "/api/stripe/invoices")

    // ---- numbers (numberRoutes.js + telnyxNumbers.js)
    suspend fun numberCountries() = request("GET", "/api/numbers/supported-countries")
    suspend fun searchNumbers(query: String) = request("GET", "/api/numbers/search?$query", timeoutMs = 30_000)
    suspend fun purchaseNumber(phone: String, country: String, confirmExtra: Boolean = false) =
        request("POST", "/api/numbers/purchase", JSONObject().put("phoneNumber", phone).put("countryCode", country)
            .apply { if (confirmExtra) put("confirmExtraNumberCharge", true) }, 60_000)

    suspend fun googleExchange(code: String, verifier: String) =
        request("POST", "/api/auth/google/mobile/exchange", JSONObject().put("code", code).put("verifier", verifier), auth = false)
    suspend fun refreshToken() = request("POST", "/api/mobile/token/refresh", JSONObject())
    suspend fun profile() = request("GET", "/api/mobile/profile", timeoutMs = 15_000)

    suspend fun bootstrap() = request("GET", "/api/app/bootstrap", timeoutMs = 15_000)
    suspend fun numbers() = request("GET", "/api/numbers", timeoutMs = 15_000)
    suspend fun calls(limit: Int = 200) = request("GET", "/api/calls?limit=$limit")
    suspend fun deleteCall(id: String) = request("DELETE", "/api/calls/${q(id)}")
    suspend fun transcript(id: String) = request("GET", "/api/calls/${q(id)}/transcript")
    suspend fun requestTranscript(id: String) = request("POST", "/api/calls/${q(id)}/transcript", JSONObject())
    suspend fun contacts(page: Int) = request("GET", "/api/contacts?page=$page&limit=100")
    suspend fun addContact(name: String, phone: String) =
        request("POST", "/api/contacts", JSONObject().put("name", name).put("phoneNumber", phone))
    /** POST /api/contacts/import (tenant-isolation 467dd1e+): upsert by last 10 digits, max 2000. */
    suspend fun importContacts(list: List<Pair<String, String>>) = request("POST", "/api/contacts/import",
        JSONObject().put("contacts", org.json.JSONArray(list.take(2000).map { JSONObject().put("name", it.first).put("phoneNumber", it.second) })),
        timeoutMs = 30_000)
    suspend fun threads() = request("GET", "/api/messages/threads?limit=60")
    /** [thread] is the server's threadId ("userId:owned:external") when known, else the other party's number. */
    suspend fun messages(thread: String) = request("GET", "/api/messages?thread=${q(thread)}&limit=100")
    suspend fun markRead(thread: String) = request("POST", "/api/messages/read-state", JSONObject().put("threadId", thread))
    suspend fun unreadCounts() = request("GET", "/api/messages/unread-counts")
    suspend fun supportTickets() = request("GET", "/api/support/tickets", timeoutMs = 15_000)
    suspend fun supportTicket(id: String) = request("GET", "/api/support/tickets/${q(id)}", timeoutMs = 15_000)
    suspend fun createTicket(issueType: String, description: String, priority: String) = request("POST", "/api/support/tickets",
        JSONObject().put("issueType", issueType).put("subject", "").put("description", description).put("priority", priority), 30_000)
    suspend fun replyTicket(id: String, message: String) = request("POST", "/api/support/tickets/${q(id)}/reply", JSONObject().put("message", message), 30_000)
    suspend fun sendSms(to: String, text: String) = request(
        "POST", "/api/sms/send",
        JSONObject().put("to", to).put("text", text).put("idempotencyKey", "android-${System.currentTimeMillis()}-${(1000..9999).random()}"),
        90_000,
    )

    // ---- conference
    suspend fun conferenceActive() = request("GET", "/api/conference/active")
    suspend fun conferenceMerge() = request("POST", "/api/conference", JSONObject())
    suspend fun conferenceAdd(id: String, to: String) = request("POST", "/api/conference/${q(id)}/participants", JSONObject().put("to", to))
    suspend fun conferenceParticipants(id: String) = request("GET", "/api/conference/${q(id)}/participants")
    suspend fun conferenceControl(id: String, memberId: Int, action: String) = request("POST", "/api/conference/${q(id)}/participants/$memberId/$action", JSONObject())
    suspend fun conferenceEnd(id: String) = request("DELETE", "/api/conference/${q(id)}")
}

fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() && it != "null" }
/** Null-safe text: org.json's optString() turns JSON null into the string "null" (showed up as "null" names / numbers). */
fun JSONObject.txt(key: String, fallback: String = ""): String = str(key) ?: fallback
/** Finite number or null (org.json's optDouble returns NaN for JSON null / garbage). */
fun JSONObject.finiteDouble(key: String): Double? = if (!has(key) || isNull(key)) null else optDouble(key).takeIf { it.isFinite() }

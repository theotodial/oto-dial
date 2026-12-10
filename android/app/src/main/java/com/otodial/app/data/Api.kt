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
    private val base = BuildConfig.API_ORIGIN

    suspend fun request(method: String, path: String, body: JSONObject? = null, timeoutMs: Int = 20_000, auth: Boolean = true): ApiResult =
        withContext(Dispatchers.IO) {
            try {
                val conn = (URL(base + path).openConnection() as HttpURLConnection).apply {
                    requestMethod = method
                    connectTimeout = minOf(timeoutMs, 12_000)
                    readTimeout = timeoutMs
                    setRequestProperty("Accept", "application/json")
                    setRequestProperty("Cache-Control", "no-store")
                    setRequestProperty("User-Agent", "OtodialAndroid/${BuildConfig.VERSION_NAME}")
                    if (auth) Prefs.authToken(app)?.let { setRequestProperty("Authorization", "Bearer $it") }
                    if (body != null) {
                        doOutput = true
                        setRequestProperty("Content-Type", "application/json")
                        outputStream.use { it.write(body.toString().toByteArray()) }
                    }
                }
                val code = conn.responseCode
                val text = (if (code >= 400) conn.errorStream else conn.inputStream)?.bufferedReader()?.use { it.readText() } ?: ""
                conn.disconnect()
                val json = try { if (text.isNotBlank()) JSONObject(text) else null } catch (_: Exception) { null }
                val err = if (code >= 400) (json?.str("error") ?: json?.str("message") ?: when (code) {
                    401 -> "Please sign in again."; 403 -> "Not allowed."; 404 -> "Not found."; in 500..599 -> "Otodial is having trouble. Try again shortly."
                    else -> "Request failed ($code)" }) else null
                ApiResult(code, json, err)
            } catch (e: Exception) {
                ApiResult(0, null, "Can't reach Otodial. Check your connection.")
            }
        }

    private fun q(s: String) = URLEncoder.encode(s, "UTF-8")

    suspend fun login(email: String, password: String) =
        request("POST", "/api/auth/login", JSONObject().put("email", email).put("password", password), auth = false)

    suspend fun register(name: String, email: String, password: String) =
        request("POST", "/api/auth/register", JSONObject().put("name", name).put("email", email).put("password", password), 30_000, auth = false)

    suspend fun googleExchange(code: String, verifier: String) =
        request("POST", "/api/auth/google/mobile/exchange", JSONObject().put("code", code).put("verifier", verifier), auth = false)
    suspend fun refreshToken() = request("POST", "/api/mobile/token/refresh", JSONObject())
    suspend fun profile() = request("GET", "/api/mobile/profile", timeoutMs = 15_000)

    suspend fun bootstrap() = request("GET", "/api/app/bootstrap", timeoutMs = 15_000)
    suspend fun numbers() = request("GET", "/api/numbers", timeoutMs = 15_000)
    suspend fun calls(limit: Int = 200) = request("GET", "/api/calls?limit=$limit")
    suspend fun deleteCall(id: String) = request("DELETE", "/api/calls/${q(id)}")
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
}

fun JSONArray?.objects(): List<JSONObject> = if (this == null) emptyList() else (0 until length()).mapNotNull { optJSONObject(it) }
fun JSONObject.str(key: String): String? = if (isNull(key)) null else optString(key).takeIf { it.isNotBlank() && it != "null" }
/** Null-safe text: org.json's optString() turns JSON null into the string "null" (showed up as "null" names / numbers). */
fun JSONObject.txt(key: String, fallback: String = ""): String = str(key) ?: fallback
/** Finite number or null (org.json's optDouble returns NaN for JSON null / garbage). */
fun JSONObject.finiteDouble(key: String): Double? = if (!has(key) || isNull(key)) null else optDouble(key).takeIf { it.isFinite() }

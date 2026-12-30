package com.otodial.app.data

import org.json.JSONObject

/** Parsing of the live /api/messages + /api/sms responses (null-safe: org.json's optString returns "null" for JSON null). */
object SmsParse {
    private fun JSONObject.s(vararg keys: String): String? {
        for (k in keys) if (has(k) && !isNull(k)) optString(k).takeIf { it.isNotBlank() && it != "null" }?.let { return it }
        return null
    }

    fun thread(j: JSONObject, unread: JSONObject?): SmsThread? {
        val phone = j.s("phone", "externalNumber") ?: return null
        val id = j.s("threadId") ?: phone
        return SmsThread(id, phone, j.s("lastMessage").orEmpty(), AppViewModel.parseTime(j.s("updatedAt")), unread?.optInt(id, 0) ?: 0)
    }

    fun message(j: JSONObject): SmsMessage? {
        val id = j.s("id", "_id") ?: return null
        val inbound = j.s("direction") == "inbound" || j.s("sender") == "other"
        return SmsMessage(id, j.s("text", "message", "body").orEmpty(), !inbound, j.s("status") ?: "sent",
            AppViewModel.parseTime(j.s("created_at", "timestamp", "createdAt")), j.s("deliveryError"))
    }

    fun friendlyError(r: ApiResult): String {
        val e = r.error.orEmpty()
        return when {
            r.offline -> "You're offline. Message not sent."
            r.code == 402 || e.contains("credit", true) -> "Not enough wallet balance to send this message. Top up your wallet in Plans & billing."
            r.code == 429 -> "Sending too fast. Wait a moment and try again."
            r.json?.optBoolean("countryLocked") == true -> "Texting this country isn't enabled on your number."
            e.isNotBlank() -> e
            else -> "Message not sent (${r.code})."
        }
    }
}

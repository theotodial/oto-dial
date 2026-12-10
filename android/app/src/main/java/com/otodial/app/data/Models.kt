package com.otodial.app.data

data class User(val id: String, val name: String, val email: String, val verified: Boolean)
data class Account(
    val planName: String?, val active: Boolean, val creditsRemaining: Double?, val creditsLimit: Double?,
    val voiceEnabled: Boolean, val identityStatus: String?,
)
data class CallItem(
    val id: String, val number: String, val direction: String, val status: String,
    val createdAt: Long, val durationSec: Int, val callType: String? = null,
) {
    /** Backend (tenant-isolation 37885d8+) sends callType "missed"; older servers: derive it. */
    val missed get() = callType == "missed" || (callType == null && direction == "inbound" && durationSec == 0 &&
        status.lowercase() !in setOf("ringing", "active", "answered", "in-progress", "initiated"))
    val failed get() = direction == "outbound" && durationSec == 0 && status.lowercase() in setOf("failed", "busy", "no-answer", "canceled", "rejected", "no_answer")
}
data class Contact(
    val key: String, val id: String?, val name: String, val number: String, val label: String?,
    val photo: String?, val starred: Boolean, val source: String, // phone | otodial
)
data class SmsThread(val id: String, val phone: String, val lastMessage: String, val updatedAt: Long, val unread: Int = 0)
data class SmsMessage(val id: String, val text: String, val outbound: Boolean, val status: String, val createdAt: Long, val error: String? = null)
data class Favorite(val number: String, val name: String)

object Phone {
    fun digits(s: String?) = s.orEmpty().filter { it.isDigit() }
    /** Match key across formats: last 10 digits for NANP. */
    /** Same rule as web samePhone(): compare the last 10 digits. */
    fun key(s: String?): String { val d = digits(s); return if (d.length > 10) d.takeLast(10) else d }
    /** Mirrors web toDialE164 for +1 (the only FreeSWITCH destination): "00" -> "+", 11 digits starting 1 -> +1, 10 digits -> +1. */
    fun e164(s: String?): String? {
        val raw = s.orEmpty().trim()
        if (raw.any { it == '*' || it == '#' }) return null
        var d = digits(raw)
        if (!raw.startsWith("+") && d.startsWith("00")) d = d.substring(2)
        return when { d.length == 10 -> "+1$d"; d.length == 11 && d.startsWith("1") -> "+$d"; else -> null }
    }
    fun valid(s: String?): Boolean {
        val k = key(s); return k.length == 10 && k[0] in '2'..'9' && k[3] in '2'..'9'
    }
    fun pretty(s: String?): String {
        val raw = s.orEmpty().trim()
        val d = digits(raw)
        val ten = when { d.length == 11 && d.startsWith("1") -> d.substring(1); d.length == 10 -> d; else -> return raw.ifBlank { "Unknown" } }
        return "(${ten.substring(0, 3)}) ${ten.substring(3, 6)}-${ten.substring(6)}"
    }
    fun asYouType(input: String): String {
        if (input.any { it == '*' || it == '#' || it == '+' }) return input
        var d = input
        var prefix = ""
        if (d.startsWith("1") && d.length > 1) { prefix = "1 "; d = d.substring(1) }
        return when {
            d.length <= 3 -> prefix + d
            d.length <= 6 -> "$prefix(${d.substring(0, 3)}) ${d.substring(3)}"
            d.length <= 10 -> "$prefix(${d.substring(0, 3)}) ${d.substring(3, 6)}-${d.substring(6)}"
            else -> input
        }
    }
}

// ---------------------------------------------------------------- support tickets (/api/support/tickets)
data class TicketReply(val id: String, val message: String, val fromAdmin: Boolean, val fromName: String?, val createdAt: Long)
data class SupportTicket(
    val id: String, val issueType: String, val subject: String, val message: String, val status: String, val priority: String,
    val createdAt: Long, val updatedAt: Long, val replies: List<TicketReply> = emptyList(),
) {
    val open get() = status.lowercase() !in setOf("resolved", "closed")
    val shortId get() = "#" + id.takeLast(6).uppercase()
    val hasStaffReply get() = replies.any { it.fromAdmin }
}

object SupportIssue {
    /** Same four issue types the web Support page offers (the server derives the ticket subject from the type). */
    val types = listOf("general" to "General", "billing_issue" to "Billing", "number_issue" to "Number", "subscription_not_activated" to "Subscription")
    val priorities = listOf("low" to "Low", "medium" to "Medium", "high" to "High", "urgent" to "Urgent")
    fun label(type: String) = types.firstOrNull { it.first == type }?.second ?: "General"
}

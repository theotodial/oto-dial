package com.otodial.app.data

import org.json.JSONObject

/** Null-safe parsing of /api/support/tickets responses. */
object SupportParse {
    fun reply(j: JSONObject): TicketReply? {
        val msg = j.str("message") ?: return null
        return TicketReply(j.txt("id", j.txt("_id", msg.hashCode().toString())), msg, j.str("from") == "admin", j.str("fromName"), AppViewModel.parseTime(j.str("createdAt")))
    }

    fun ticket(j: JSONObject): SupportTicket? {
        val id = j.str("id") ?: j.str("_id") ?: return null
        val created = AppViewModel.parseTime(j.str("createdAt"))
        return SupportTicket(
            id = id, issueType = j.txt("issueType", "general"), subject = j.txt("subject", "Support request"), message = j.txt("message"),
            status = j.txt("status", "open"), priority = j.txt("priority", "medium"), createdAt = created,
            updatedAt = AppViewModel.parseTime(j.str("updatedAt")).takeIf { it > 0 } ?: created,
            replies = j.optJSONArray("replies").objects().mapNotNull { reply(it) },
        )
    }

    fun tickets(json: JSONObject?): List<SupportTicket> = json?.optJSONArray("tickets").objects().mapNotNull { ticket(it) }

    /** Footer appended to every ticket so support sees which line/app it came from (the API has no phone field). */
    fun footer(name: String?, number: String?, version: String): String =
        "\n\n— Sent from the Otodial Android app v$version" + (name?.takeIf { it.isNotBlank() }?.let { " · $it" } ?: "") + (number?.let { " · line ${Phone.pretty(it)}" } ?: "")
}

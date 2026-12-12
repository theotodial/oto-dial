package com.otodial.app.data

import org.json.JSONArray
import org.json.JSONObject

data class ConferenceParticipant(
    val memberId: Int,
    val number: String,
    val name: String?,
    val muted: Boolean,
    val talking: Boolean
)

/** Parses GET /api/conference/{id}/participants response.
 * Returns Pair<status, participants> where status is "active" or "ended". */
fun parseConferenceParticipants(json: JSONObject): Pair<String, List<ConferenceParticipant>> {
    val status = json.txt("status", "active")
    val participants = json.optJSONArray("participants")?.objects()?.mapNotNull { p ->
        val memberId = p.optInt("memberId", -1)
        if (memberId < 0) return@mapNotNull null
        ConferenceParticipant(
            memberId = memberId,
            number = p.txt("number", ""),
            name = p.str("name"),
            muted = p.optBoolean("muted", false),
            talking = p.optBoolean("talking", false)
        )
    } ?: emptyList()
    return status to participants
}

/** Parses conference.id from GET /api/conference/active or POST /api/conference response. */
fun parseConferenceId(json: JSONObject): String? {
    val conf = json.optJSONObject("conference")
    return conf?.str("id")
}

package com.otodial.app.data

import android.content.Context
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.net.URLEncoder

data class TranscriptSegment(
    val start: Double,
    val end: Double,
    val text: String
)

data class TranscriptResult(
    val status: String,
    val text: String,
    val segments: List<TranscriptSegment>,
    val durationSec: Double,
    val recordingAvailable: Boolean,
    val error: String?
)

data class TranscriptListItem(
    val callId: String,
    val number: String?,
    val contactName: String?,
    val direction: String?,
    val createdAt: String?,
    val durationSec: Double,
    val language: String?,
    val text: String,
    val excerpt: String,
    val segmentsCount: Int,
    val segments: List<TranscriptSegment>,
    val hasRecording: Boolean
)

fun parseTranscript(json: JSONObject): TranscriptResult {
    val status = json.optString("status", "unknown")
    val recordingAvailable = json.optBoolean("recordingAvailable", false)
    val error = json.optString("error").takeIf { it.isNotBlank() }

    val transcriptObj = json.optJSONObject("transcript")
    val text = transcriptObj?.optString("text", "") ?: ""
    val durationSec = transcriptObj?.optDouble("durationSec", 0.0) ?: 0.0

    val segments = mutableListOf<TranscriptSegment>()
    val segmentsArray = transcriptObj?.optJSONArray("segments") ?: JSONArray()
    for (i in 0 until segmentsArray.length()) {
        val seg = segmentsArray.optJSONObject(i) ?: continue
        if (!seg.has("start") || !seg.has("end") || seg.isNull("start") || seg.isNull("end")) continue
        val start = seg.optDouble("start", 0.0)
        val end = seg.optDouble("end", 0.0)
        val segText = seg.optString("text", "")
        segments.add(TranscriptSegment(start, end, segText))
    }

    return TranscriptResult(
        status = status,
        text = text,
        segments = segments,
        durationSec = durationSec,
        recordingAvailable = recordingAvailable,
        error = error
    )
}

fun parseTranscriptList(json: JSONObject): List<TranscriptListItem> {
    val arr = json.optJSONArray("transcripts") ?: JSONArray()
    val items = mutableListOf<TranscriptListItem>()
    for (i in 0 until arr.length()) {
        val o = arr.optJSONObject(i) ?: continue
        val callId = o.optString("callId", "")
        if (callId.isBlank()) continue
        val number = o.optString("number").takeIf { it.isNotBlank() }
        val contactName = o.optString("contactName").takeIf { it.isNotBlank() }
        val direction = o.optString("direction").takeIf { it.isNotBlank() }
        val createdAt = o.optString("createdAt").takeIf { it.isNotBlank() }
        val durationSec = o.optDouble("durationSec", 0.0)
        val language = o.optString("language").takeIf { it.isNotBlank() }
        val text = o.optString("text", "")
        val excerpt = o.optString("excerpt", "").takeIf { it.isNotBlank() } ?: text.take(160)
        val segmentsCount = o.optInt("segmentsCount", 0)
        val hasRecording = o.optBoolean("hasRecording", false)
        val segments = mutableListOf<TranscriptSegment>()
        val segmentsArray = o.optJSONArray("segments") ?: JSONArray()
        for (j in 0 until segmentsArray.length()) {
            val seg = segmentsArray.optJSONObject(j) ?: continue
            if (!seg.has("start") || !seg.has("end") || seg.isNull("start") || seg.isNull("end")) continue
            val start = seg.optDouble("start", 0.0)
            val end = seg.optDouble("end", 0.0)
            val segText = seg.optString("text", "")
            segments.add(TranscriptSegment(start, end, segText))
        }
        items.add(TranscriptListItem(
            callId = callId,
            number = number,
            contactName = contactName,
            direction = direction,
            createdAt = createdAt,
            durationSec = durationSec,
            language = language,
            text = text,
            excerpt = excerpt,
            segmentsCount = segmentsCount,
            segments = segments,
            hasRecording = hasRecording
        ))
    }
    return items
}

fun formatTimestamp(sec: Double): String {
    val totalSeconds = if (sec.isNaN() || sec < 0) 0 else sec.toInt()
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "$minutes:" + seconds.toString().padStart(2, '0')
}

// Extension functions on Api for transcript list operations
suspend fun Api.listTranscripts(q: String = "", from: String = "", to: String = ""): List<TranscriptListItem> = withContext(Dispatchers.IO) {
    val params = mutableListOf<String>()
    if (q.isNotBlank()) params.add("q=${encodePath(q)}")
    if (from.isNotBlank()) params.add("from=${encodePath(from)}")
    if (to.isNotBlank()) params.add("to=${encodePath(to)}")
    val query = if (params.isNotEmpty()) "?${params.joinToString("&")}" else ""
    val res = request("GET", "/api/transcripts$query")
    if (res.ok) res.json?.let { parseTranscriptList(it) } ?: emptyList() else emptyList()
}

suspend fun Api.deleteTranscript(callId: String): Boolean = withContext(Dispatchers.IO) {
    val res = request("DELETE", "/api/transcripts/${encodePath(callId)}")
    res.ok
}

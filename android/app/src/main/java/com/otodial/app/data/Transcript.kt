package com.otodial.app.data

import kotlin.math.roundToInt
import org.json.JSONArray
import org.json.JSONObject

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

fun formatTimestamp(sec: Double): String {
    val totalSeconds = if (sec.isNaN() || sec < 0) 0 else sec.toInt()
    val minutes = totalSeconds / 60
    val seconds = totalSeconds % 60
    return "$minutes:" + seconds.toString().padStart(2, '0')
}

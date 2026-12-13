package com.otodial.app

import com.otodial.app.data.TranscriptResult
import com.otodial.app.data.formatTimestamp
import com.otodial.app.data.parseTranscript
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class TranscriptParseTest {

    @Test
    fun parseTranscript_ready_parsesAllFields() {
        val json = JSONObject("""
            {
                "status": "ready",
                "transcript": {
                    "text": "Hello world",
                    "segments": [
                        {"start": 0.0, "end": 1.5, "text": "Hello"},
                        {"start": 1.5, "end": 3.0, "text": "world"}
                    ],
                    "durationSec": 3.0
                },
                "recordingAvailable": true,
                "error": null
            }
        """.trimIndent())

        val result: TranscriptResult = parseTranscript(json)

        assertEquals("ready", result.status)
        assertEquals("Hello world", result.text)
        assertEquals(3.0, result.durationSec, 0.001)
        assertTrue(result.recordingAvailable)
        assertNull(result.error)
        assertEquals(2, result.segments.size)
        assertEquals(0.0, result.segments[0].start, 0.001)
        assertEquals(1.5, result.segments[0].end, 0.001)
        assertEquals("Hello", result.segments[0].text)
        assertEquals(1.5, result.segments[1].start, 0.001)
        assertEquals(3.0, result.segments[1].end, 0.001)
        assertEquals("world", result.segments[1].text)
    }

    @Test
    fun parseTranscript_processing_returnsMinimalResult() {
        val json = JSONObject("""
            {
                "status": "processing",
                "recordingAvailable": false
            }
        """.trimIndent())

        val result = parseTranscript(json)

        assertEquals("processing", result.status)
        assertEquals("", result.text)
        assertTrue(result.segments.isEmpty())
        assertEquals(0.0, result.durationSec, 0.001)
        assertFalse(result.recordingAvailable)
        assertNull(result.error)
    }

    @Test
    fun parseTranscript_notFound_includesError() {
        val json = JSONObject("""
            {
                "status": "not_found",
                "error": "Recording not found",
                "recordingAvailable": false
            }
        """.trimIndent())

        val result = parseTranscript(json)

        assertEquals("not_found", result.status)
        assertEquals("Recording not found", result.error)
        assertFalse(result.recordingAvailable)
    }

    @Test
    fun parseTranscript_malformed_missingFields_defaultsSafely() {
        val json = JSONObject("{}")

        val result = parseTranscript(json)

        assertEquals("unknown", result.status)
        assertEquals("", result.text)
        assertTrue(result.segments.isEmpty())
        assertEquals(0.0, result.durationSec, 0.001)
        assertFalse(result.recordingAvailable)
        assertNull(result.error)
    }

    @Test
    fun parseTranscript_malformedSegments_skipsInvalidEntries() {
        val json = JSONObject("""
            {
                "status": "ready",
                "transcript": {
                    "segments": [
                        {"start": 0.0, "end": 1.0, "text": "valid"},
                        {"text": "missing times"},
                        {"start": 2.0, "end": 3.0}
                    ]
                },
                "recordingAvailable": true
            }
        """.trimIndent())

        val result = parseTranscript(json)

        assertEquals(2, result.segments.size)
        assertEquals("valid", result.segments[0].text)
        assertEquals("", result.segments[1].text)
        assertEquals(2.0, result.segments[1].start, 0.001)
        assertEquals(3.0, result.segments[1].end, 0.001)
    }

    @Test
    fun formatTimestamp_zero() {
        assertEquals("0:00", formatTimestamp(0.0))
    }

    @Test
    fun formatTimestamp_secondsOnly() {
        assertEquals("0:05", formatTimestamp(5.0))
        assertEquals("0:59", formatTimestamp(59.9))
    }

    @Test
    fun formatTimestamp_minutesAndSeconds() {
        assertEquals("1:00", formatTimestamp(60.0))
        assertEquals("1:30", formatTimestamp(90.0))
        assertEquals("5:07", formatTimestamp(307.4))
    }

    @Test
    fun formatTimestamp_largeValues() {
        assertEquals("10:00", formatTimestamp(600.0))
        assertEquals("59:59", formatTimestamp(3599.9))
    }

    @Test
    fun formatTimestamp_negative_clampedToZero() {
        assertEquals("0:00", formatTimestamp(-5.0))
        assertEquals("0:00", formatTimestamp(-0.1))
    }
}

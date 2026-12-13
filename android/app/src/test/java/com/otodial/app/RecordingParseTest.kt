package com.otodial.app

import com.otodial.app.data.RecordingListItem
import com.otodial.app.data.RecordingListResponse
import com.otodial.app.data.RecordingPreferences
import com.otodial.app.data.buildRecordingFileName
import com.otodial.app.data.parsePreferences
import com.otodial.app.data.parseRecordingList
import com.otodial.app.data.parseRecordingState
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class RecordingParseTest {

    @Test
    fun testParsePreferences_defaults() {
        val json = JSONObject("""{"success":true,"preferences":{}}""")
        val prefs = parsePreferences(json)
        assertFalse(prefs.autoRecord)
        assertEquals("beep", prefs.disclosure)
    }

    @Test
    fun testParsePreferences_explicit() {
        val json = JSONObject("""{"success":true,"preferences":{"autoRecord":true,"disclosure":"none"}}""")
        val prefs = parsePreferences(json)
        assertTrue(prefs.autoRecord)
        assertEquals("none", prefs.disclosure)
    }

    @Test
    fun testParseRecordingList_empty() {
        val json = JSONObject("""{"success":true,"retentionHours":12,"recordings":[]}""")
        val list = parseRecordingList(json)
        assertEquals(12, list.retentionHours)
        assertTrue(list.recordings.isEmpty())
    }

    @Test
    fun testParseRecordingList_multiple() {
        val json = JSONObject("""
            {"success":true,"retentionHours":12,"recordings":[
                {"callId":"abc123","number":"+14155550100","direction":"outbound","createdAt":"2024-01-15T14:30:00Z","durationSec":125,"sizeBytes":245760,"status":"ready","expiresAt":"2024-01-16T02:30:00Z"},
                {"callId":"def456","number":"+14155550200","direction":"inbound","createdAt":"2024-01-14T09:15:00Z","durationSec":45,"sizeBytes":81920,"status":"processing","expiresAt":null}
            ]}
        """)
        val list = parseRecordingList(json)
        assertEquals(2, list.recordings.size)
        val r1 = list.recordings[0]
        assertEquals("abc123", r1.callId)
        assertEquals("+14155550100", r1.number)
        assertEquals("outbound", r1.direction)
        assertEquals("2024-01-15T14:30:00Z", r1.createdAt)
        assertEquals(125, r1.durationSec)
        assertEquals(245760L, r1.sizeBytes)
        assertEquals("ready", r1.status)
        assertEquals("2024-01-16T02:30:00Z", r1.expiresAt)
        val r2 = list.recordings[1]
        assertEquals("def456", r2.callId)
        assertEquals("processing", r2.status)
        assertNull(r2.expiresAt)
    }

    @Test
    fun testParseRecordingState() {
        val json = JSONObject("""{"success":true,"active":true,"startedAt":"2024-01-15T14:30:05Z"}""")
        val state = parseRecordingState(json)
        assertTrue(state.active)
        assertEquals("2024-01-15T14:30:05Z", state.startedAt)
    }

    @Test
    fun testBuildRecordingFileName() {
        val name = buildRecordingFileName("+14155550100", "2024-01-15T14:30:00Z")
        assertTrue(name.startsWith("otodial-14155550100-"))
        assertTrue(name.endsWith(".opus"))
        // Verify date format yyyyMMdd-HHmmss
        val datePart = name.substring("otodial-14155550100-".length, name.length - 5)
        assertEquals(15, datePart.length) // "20240115-143000"
        assertTrue(datePart.matches("\\d{8}-\\d{6}".toRegex()))
    }

    @Test
    fun testBuildRecordingFileName_invalidDate_fallsBack() {
        val name = buildRecordingFileName("+14155550100", "not-a-date")
        assertTrue(name.startsWith("otodial-14155550100-"))
        assertTrue(name.endsWith(".opus"))
    }
}

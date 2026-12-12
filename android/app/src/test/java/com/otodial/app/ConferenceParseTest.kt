package com.otodial.app

import com.otodial.app.data.ConferenceParticipant
import com.otodial.app.data.parseConferenceId
import com.otodial.app.data.parseConferenceParticipants
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class ConferenceParseTest {

    @Test
    fun parseConferenceParticipants_active_withParticipants() {
        val json = JSONObject("""{
            "success": true,
            "status": "active",
            "participants": [
                {"memberId": 1, "number": "+14155550100", "name": "Alice", "muted": false, "talking": true},
                {"memberId": 2, "number": "+14155550101", "name": null, "muted": true, "talking": false},
                {"memberId": 3, "number": "+14155550102", "name": "Bob", "muted": false, "talking": false}
            ]
        }""")
        val (status, participants) = parseConferenceParticipants(json)
        assertEquals("active", status)
        assertEquals(3, participants.size)
        assertEquals(1, participants[0].memberId)
        assertEquals("+14155550100", participants[0].number)
        assertEquals("Alice", participants[0].name)
        assertFalse(participants[0].muted)
        assertTrue(participants[0].talking)
        assertEquals(2, participants[1].memberId)
        assertEquals("+14155550101", participants[1].number)
        assertNull(participants[1].name)
        assertTrue(participants[1].muted)
        assertFalse(participants[1].talking)
    }

    @Test
    fun parseConferenceParticipants_ended_empty() {
        val json = JSONObject("""{"success": true, "status": "ended", "participants": []}""")
        val (status, participants) = parseConferenceParticipants(json)
        assertEquals("ended", status)
        assertTrue(participants.isEmpty())
    }

    @Test
    fun parseConferenceParticipants_missingStatus_defaultsToActive() {
        val json = JSONObject("""{"success": true, "participants": [{"memberId": 5, "number": "+15551234", "name": "Test", "muted": false, "talking": false}]}""")
        val (status, participants) = parseConferenceParticipants(json)
        assertEquals("active", status)
        assertEquals(1, participants.size)
    }

    @Test
    fun parseConferenceParticipants_toleratesMissingFields() {
        val json = JSONObject("""{"success": true, "participants": [{"memberId": 7, "number": "+15559999"}]}""")
        val (status, participants) = parseConferenceParticipants(json)
        assertEquals("active", status)
        assertEquals(1, participants.size)
        assertEquals(7, participants[0].memberId)
        assertEquals("+15559999", participants[0].number)
        assertNull(participants[0].name)
        assertFalse(participants[0].muted)
        assertFalse(participants[0].talking)
    }

    @Test
    fun parseConferenceParticipants_skipsInvalidMemberId() {
        val json = JSONObject("""{"success": true, "participants": [
            {"memberId": 1, "number": "+15551111", "name": "Valid"},
            {"number": "+15552222", "name": "NoMemberId"},
            {"memberId": -1, "number": "+15553333", "name": "NegativeId"}
        ]}""")
        val (status, participants) = parseConferenceParticipants(json)
        assertEquals(1, participants.size)
        assertEquals(1, participants[0].memberId)
    }

    @Test
    fun parseConferenceId_fromActiveResponse() {
        val json = JSONObject("""{"success": true, "conference": {"id": "conf_abc123", "status": "active", "participants": []}}""")
        assertEquals("conf_abc123", parseConferenceId(json))
    }

    @Test
    fun parseConferenceId_fromMergeResponse() {
        val json = JSONObject("""{"success": true, "conference": {"id": "conf_xyz789", "status": "active"}}""")
        assertEquals("conf_xyz789", parseConferenceId(json))
    }

    @Test
    fun parseConferenceId_returnsNullWhenMissing() {
        val json = JSONObject("""{"success": true, "conference": null}""")
        assertNull(parseConferenceId(json))
        val json2 = JSONObject("""{"success": true}""")
        assertNull(parseConferenceId(json2))
    }
}

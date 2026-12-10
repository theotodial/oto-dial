package com.otodial.app

import com.otodial.app.data.ApiResult
import com.otodial.app.data.SmsParse
import com.otodial.app.data.str
import com.otodial.app.data.txt
import com.otodial.app.ui.dialMatches
import com.otodial.app.ui.verificationLabel
import com.otodial.app.data.Account
import com.otodial.app.data.Contact
import com.otodial.app.data.User
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** Runs on Robolectric so org.json is the real Android implementation (same quirks as the device). */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class ApiParsingTest {
    @Test fun str_and_txt_never_return_literal_null() {
        val j = JSONObject("""{"a":null,"b":"","c":"null","d":"x"}""")
        assertNull(j.str("a")); assertNull(j.str("b")); assertNull(j.str("c")); assertNull(j.str("missing"))
        assertEquals("x", j.str("d"))
        assertEquals("fallback", j.txt("a", "fallback"))
        assertEquals("", j.txt("missing"))
    }

    /** Shape returned by live GET /api/messages/threads. */
    @Test fun thread_parsing_live_shape() {
        val unread = JSONObject("""{"u1:+14155550142":3}""")
        val t = SmsParse.thread(JSONObject("""{"threadId":"u1:+14155550142","phone":"+14155550142","externalNumber":"+14155550142","ownedNumber":"+14155550100","lastMessage":"hi","updatedAt":"2026-12-09T10:00:00.000Z"}"""), unread)!!
        assertEquals("u1:+14155550142", t.id)
        assertEquals("+14155550142", t.phone)
        assertEquals(3, t.unread)
        assertTrue(t.updatedAt > 0)
    }

    @Test fun thread_parsing_tolerates_nulls() {
        val t = SmsParse.thread(JSONObject("""{"threadId":null,"phone":null,"externalNumber":"+13105550117","lastMessage":null,"updatedAt":null}"""), null)!!
        assertEquals("+13105550117", t.id)
        assertEquals("", t.lastMessage)
        assertNull(SmsParse.thread(JSONObject("""{"phone":null}"""), null))
    }

    /** Shape returned by live GET /api/messages?thread=… */
    @Test fun message_parsing_live_shape() {
        val m = SmsParse.message(JSONObject("""{"id":"m1","text":null,"message":"Hello","direction":"inbound","status":"received","created_at":"2026-12-09T10:00:00Z","deliveryError":null}"""))!!
        assertEquals("Hello", m.text)
        assertFalse(m.outbound)
        assertNull(m.error)
        val out = SmsParse.message(JSONObject("""{"_id":"m2","text":"Yo","direction":"outbound","status":null,"createdAt":"2026-12-09T10:00:00Z"}"""))!!
        assertTrue(out.outbound)
        assertEquals("sent", out.status)
        assertNull(SmsParse.message(JSONObject("""{"text":"no id"}""")))
    }

    @Test fun sms_errors_are_friendly() {
        assertEquals("You're offline. Message not sent.", SmsParse.friendlyError(ApiResult(0, null, "x")))
        assertTrue(SmsParse.friendlyError(ApiResult(402, JSONObject("""{"error":"Insufficient credits"}"""), "Insufficient credits")).contains("credits"))
        assertTrue(SmsParse.friendlyError(ApiResult(403, JSONObject("""{"error":"locked","countryLocked":true}"""), "")).contains("country"))
        assertEquals("Message not sent (500).", SmsParse.friendlyError(ApiResult(500, null, null)))
    }

    @Test fun dialer_t9_matching() {
        val cs = listOf(Contact("1", null, "Ava Thompson", "+14155550142", null, null, false, "phone"),
            Contact("2", null, "Ben Carter", "+12125550199", null, null, false, "phone"))
        assertEquals("Ava Thompson", dialMatches("282", cs).single().name) // A-V-A
        assertEquals("Ben Carter", dialMatches("2125", cs).single().name)  // number
        assertTrue(dialMatches("2", cs).isEmpty())
    }

    @Test fun verification_labels() {
        assertEquals(0, verificationLabel(User("1", "a", "a@b.c", true), Account(null, true, null, null, true, "verified")).second)
        assertEquals(1, verificationLabel(User("1", "a", "a@b.c", true), Account(null, true, null, null, true, "pending")).second)
        assertEquals(2, verificationLabel(User("1", "a", "a@b.c", false), null).second)
    }
}

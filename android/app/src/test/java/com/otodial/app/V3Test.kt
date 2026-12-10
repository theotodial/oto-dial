package com.otodial.app

import com.otodial.app.data.*
import com.otodial.app.ui.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

/** v3: Profile crash (NaN credits), support tickets, inbox filtering/rows, bottom bar destinations. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class V3Test {
    // ---- Profile: usage.creditsRemaining = JSON null made optDouble() return NaN -> fillMaxWidth(NaN) crashed the Profile tab
    @Test fun finiteDouble_rejects_null_and_garbage() {
        val j = JSONObject("""{"a":null,"b":"abc","c":12.5,"d":"7"}""")
        assertNull(j.finiteDouble("a")); assertNull(j.finiteDouble("b")); assertNull(j.finiteDouble("missing"))
        assertEquals(12.5, j.finiteDouble("c")!!, 0.0); assertEquals(7.0, j.finiteDouble("d")!!, 0.0)
    }
    @Test fun safeFraction_never_nan_and_in_range() {
        assertEquals(0.02f, safeFraction(Double.NaN), 0f)
        assertEquals(1f, safeFraction(Double.POSITIVE_INFINITY), 0f)
        assertEquals(0.02f, safeFraction(-3.0), 0f)
        assertEquals(0.5f, safeFraction(0.5), 0f)
        assertEquals(1f, safeFraction(9.0), 0f)
    }
    @Test fun credits_format_is_safe() {
        assertEquals("—", Fmt.credits(null)); assertEquals("—", Fmt.credits(Double.NaN)); assertEquals("—", Fmt.credits(Double.NEGATIVE_INFINITY))
        assertEquals("2,840", Fmt.credits(2840.0)); assertEquals("12", Fmt.credits(12.0)); assertEquals("12.50", Fmt.credits(12.5))
    }
    @Test fun verification_label_with_missing_account_does_not_throw() {
        assertEquals("Not verified", verificationLabel(null, null).first)
    }

    // ---- Support tickets (shape of GET/POST /api/support/tickets)
    @Test fun ticket_list_parsing() {
        val json = JSONObject("""{"success":true,"tickets":[
            {"id":"65f0a1b2c3d4e5f6a7b8c9d0","issueType":"number_issue","subject":"Number issue","message":"No ring","status":"in_progress","priority":"high",
             "createdAt":"2026-12-09T10:00:00.000Z","updatedAt":"2026-12-10T10:00:00.000Z",
             "replies":[{"id":"r1","message":"Fixed, try again","from":"admin","fromName":"Support","createdAt":"2026-12-10T10:00:00.000Z"},{"message":"Thanks","from":"user"}]},
            {"id":"65e0","issueType":null,"subject":null,"message":null,"status":null,"priority":null,"replies":null},
            {"noid":true}]}""")
        val t = SupportParse.tickets(json)
        assertEquals(2, t.size)
        val a = t[0]
        assertEquals("#B8C9D0", a.shortId); assertTrue(a.open); assertTrue(a.hasStaffReply); assertEquals(2, a.replies.size)
        assertTrue(a.replies[0].fromAdmin); assertFalse(a.replies[1].fromAdmin)
        val b = t[1]   // all-null fields must fall back, never "null" strings
        assertEquals("general", b.issueType); assertEquals("Support request", b.subject); assertEquals("", b.message); assertEquals("open", b.status)
    }
    @Test fun resolved_ticket_is_not_open() {
        val t = SupportParse.ticket(JSONObject("""{"_id":"abc123","status":"resolved"}"""))!!
        assertFalse(t.open)
    }
    @Test fun ticket_footer_mentions_app_and_line() {
        val f = SupportParse.footer("Oto Dial", "+14155550100", "1.2.0")
        assertTrue(f.contains("Android app v1.2.0")); assertTrue(f.contains("(415) 555-0100")); assertTrue(f.contains("Oto Dial"))
        assertEquals("\n\n— Sent from the Otodial Android app v1.2.0", SupportParse.footer(null, null, "1.2.0"))
    }
    @Test fun issue_types_match_backend_enum() {
        // backend ISSUE_SUBJECTS keys
        assertEquals(setOf("general", "billing_issue", "number_issue", "subscription_not_activated"), SupportIssue.types.map { it.first }.toSet())
        assertEquals(setOf("low", "medium", "high", "urgent"), SupportIssue.priorities.map { it.first }.toSet())
    }

    // ---- Inbox
    private val threads = listOf(
        SmsThread("t1", "+14155550142", "Perfect, see you at 3 then", 1, 2),
        SmsThread("t2", "+13105550117", "Thanks for the quick call earlier!", 2),
        SmsThread("t3", "+18005550199", "Your appointment is confirmed", 3),
    )
    private val names = mapOf("+14155550142" to "Ava Thompson")
    @Test fun inbox_filter_by_name_number_and_text() {
        val nf = { n: String -> names[n] }
        assertEquals(3, filterThreads(threads, "", nf).size)
        assertEquals(listOf("t1"), filterThreads(threads, "ava", nf).map { it.id })
        assertEquals(listOf("t2"), filterThreads(threads, "310", nf).map { it.id })
        assertEquals(listOf("t3"), filterThreads(threads, "appointment", nf).map { it.id })
        assertTrue(filterThreads(threads, "zzz", nf).isEmpty())
        assertTrue(filterThreads(null, "a", nf).isEmpty())
    }
    @Test fun thread_rows_have_day_headers_and_group_meta() {
        val base = System.currentTimeMillis() - 60_000
        val msgs = listOf(
            SmsMessage("a", "hi", false, "received", base),
            SmsMessage("b", "there", false, "received", base + 10_000),
            SmsMessage("c", "yo", true, "delivered", base + 20_000),
            SmsMessage("d", "oops", true, "failed", base + 25_000),
        )
        val rows = buildThreadRows(msgs)
        assertTrue(rows[0] is ThreadRow2.Day)
        val m = rows.filterIsInstance<ThreadRow2.Msg>()
        assertEquals(4, m.size)
        assertFalse(m[0].showMeta); assertTrue(m[1].showMeta)       // meta only at the end of a run
        assertTrue(m[1].gapAbove)                     // 2nd bubble of a run is "tight"
        assertTrue(m[3].showMeta)                                   // failed always shows its status
        assertEquals(rows.map { it.key }.toSet().size, rows.size)   // unique LazyColumn keys
    }

    // ---- Navigation
    @Test fun bottom_bar_has_five_tabs_with_profile_and_dialer() {
        assertEquals(listOf("Activity", "Inbox", "Dialer", "People", "Profile"), Tab.entries.map { it.label })
    }
    @Test fun round_dialer_keys_cover_phone_pad() {
        assertEquals(12, KEYS.size); assertEquals("1234567890*#".toSet(), KEYS.map { it.first[0] }.toSet())
    }
}

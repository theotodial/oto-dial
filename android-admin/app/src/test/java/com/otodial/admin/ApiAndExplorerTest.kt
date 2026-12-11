package com.otodial.admin

import com.otodial.admin.data.*
import com.otodial.admin.ui.sessionScript
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ApiAndExplorerTest {
    @Test fun errorMessages() {
        assertTrue(apiErrorMessage(0, null).contains("reach"))
        assertTrue(apiErrorMessage(401, JSONObject("""{"error":"jwt expired"}""")).contains("sign in again"))
        assertEquals("Admin area 'users' required", apiErrorMessage(403, JSONObject("""{"error":"Admin area 'users' required"}""")))
        assertTrue(apiErrorMessage(403, null).contains("role"))
        assertEquals("Ticket not found", apiErrorMessage(404, JSONObject("""{"message":"Ticket not found"}""")))
        assertTrue(apiErrorMessage(500, null).contains("500"))
        assertTrue(apiErrorMessage(502, JSONObject().put("error", "x".repeat(400))).contains("502")) // stack traces aren't shown
        assertEquals("Bad input", apiErrorMessage(400, JSONObject("""{"error":"Bad input"}""")))
    }

    @Test fun apiResultBody() {
        assertEquals(1, ApiResult(200, JSONObject("""{"a":1}"""), null).body().getInt("a"))
        assertEquals(0, ApiResult(204, null, null).body().length())
        try { ApiResult(500, null, "boom").body(); fail() } catch (e: ApiException) { assertEquals(500, e.code); assertEquals("boom", e.message) }
        assertTrue(ApiResult(401, null, "x").unauthorized)
    }

    @Test fun queryBuilder() {
        assertEquals("a=1&c=x+y", query("a" to 1, "b" to null, "c" to "x y", "d" to " "))
        assertEquals("q=%2B1+%28415%29", query("q" to "+1 (415)"))
    }

    @Test fun ticketFilterQuery() {
        assertEquals("page=1&limit=50", TicketFilter().toQuery())
        assertEquals("page=2&limit=50&status=open&priority=urgent", TicketFilter("open", "urgent").toQuery(2))
        assertEquals("page=1&limit=50", TicketFilter("hacked", "nope", "  ").toQuery())
        assertEquals("page=1&limit=50&search=%5C%28415%5C%29", TicketFilter(search = "(415)").toQuery())
    }

    @Test fun sessionScriptIsEscaped() {
        val s = sessionScript("tok'en\"x", """{"name":"O'Neil"}""", "/adminbobby/blog")
        assertTrue(s.startsWith("try{localStorage.setItem('adminToken',"))
        assertTrue(s.contains(",\"tok'en\\\"x\");")) // double quotes escaped inside the double-quoted JS literal
        assertTrue(s.contains("adminProfile"))
        assertTrue(s.endsWith("location.replace(\"/adminbobby/blog\");"))
        assertFalse(sessionScript("t", null, "/x").contains("adminProfile"))
    }

    @Test fun explorerFormatsByKey() {
        assertEquals("$12.50", ExplorerFormat.value("totalCost", 12.5))
        assertEquals("$0.0035", ExplorerFormat.value("costPerMinute", 0.0035))
        assertEquals("42", ExplorerFormat.value("paidUsersCount", 42))
        assertEquals("120", ExplorerFormat.value("creditsGranted", 120))
        assertEquals("12.5%", ExplorerFormat.value("profitMargin", 12.5))
        assertEquals("3.0%", ExplorerFormat.value("conversionRate", 3))
        assertEquals("85.0%", ExplorerFormat.value("answerSeizureRatio", 0.85))
        assertEquals("230 ms", ExplorerFormat.value("latencyMs", 230))
        assertEquals("1,200", ExplorerFormat.value("totalSms", 1200))
        assertEquals("5m 12s", ExplorerFormat.value("durationSeconds", 312))
        assertEquals("12.5 min", ExplorerFormat.value("totalMinutes", 12.5))
        assertEquals("Yes", ExplorerFormat.value("enabled", true))
        assertEquals("—", ExplorerFormat.value("x", JSONObject.NULL))
        assertEquals("••••••", ExplorerFormat.value("stripeSecretKey", "sk_live_123"))
        assertEquals("••••••", ExplorerFormat.value("apiToken", "abc"))
        assertEquals("+1 (415) 555-0100", ExplorerFormat.value("to", "+14155550100"))
        assertEquals("None", ExplorerFormat.value("tags", JSONArray()))
        assertEquals("a, b", ExplorerFormat.value("tags", JSONArray().put("a").put("b")))
        assertEquals("2 items", ExplorerFormat.value("rows", JSONArray().put(JSONObject()).put(JSONObject())))
        assertEquals("—", ExplorerFormat.value("note", "   "))
        assertTrue(ExplorerFormat.value("createdAt", "2026-12-08T10:00:00Z").contains("2026"))
        assertEquals("format", ExplorerFormat.value("format", "format")) // "...at" key that isn't a date stays text
        assertTrue(ExplorerFormat.hidden("password"))
        assertEquals("Healthy", ExplorerFormat.value("status", "healthy"))
        assertEquals("Carrier rejected the message", ExplorerFormat.value("status", "Carrier rejected the message"))
        assertEquals("Latency", ExplorerFormat.label("latencyMs"))
        assertEquals("Uptime", ExplorerFormat.label("uptimeSeconds"))
        assertEquals("Memory usage", ExplorerFormat.label("memoryUsagePercent"))
        assertEquals("Total cost", ExplorerFormat.label("totalCost"))
    }

    @Test fun explorerTitlesAndHighlights() {
        val o = JSONObject("""{"email":"a@x.com","status":"active","totalCost":3,"createdAt":"2026-12-08T10:00:00Z"}""")
        assertEquals("a@x.com", ExplorerFormat.title(o))
        assertEquals("active", ExplorerFormat.status(o))
        assertTrue(ExplorerFormat.subtitle(o).startsWith("$3.00"))
        assertEquals("Item", ExplorerFormat.title(JSONObject()))
        val h = ExplorerFormat.highlights(JSONObject("""{"success":true,"totalRevenue":100,"calls":{"total":5,"failed":1},"note":"x"}"""))
        assertEquals(listOf("Total revenue" to "$100.00", "Total" to "5", "Failed" to "1"), h)
        assertTrue(ExplorerFormat.highlights(null).isEmpty())
        assertEquals(2, ExplorerFormat.highlights(JSONObject("""{"a":1,"b":2,"c":3}"""), 2).size)
    }
}

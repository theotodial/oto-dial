package com.otodial.admin

import com.otodial.admin.data.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test

class ModelsTest {
    private fun j(s: String) = JSONObject(s)

    // ---------- Role guard ----------
    private val adminUser = """{"id":"a1","email":"oto@otodial.com","name":"Oto Dial","role":"admin","adminRoles":["dashboard","support"],"isPrimaryAdmin":false}"""

    @Test fun parseProfileAcceptsOnlyAdminsWithAreas() {
        val p = RoleGuard.parseProfile(j(adminUser))!!
        assertEquals(setOf("dashboard", "support"), p.roles)
        assertFalse(p.isPrimary)
        assertEquals("Oto", RoleGuard.parseProfile(j("""{"role":"admin","adminRoles":["users"],"name":"OTO DIAL"}"""))!!.firstName)
        assertNull(RoleGuard.parseProfile(j("""{"role":"user","adminRoles":["dashboard"]}""")))
        assertNull(RoleGuard.parseProfile(j("""{"role":"admin","adminRoles":[]}""")))
        assertNull(RoleGuard.parseProfile(j("""{"role":"admin","adminRoles":["not_a_real_area"]}""")))
        assertNull(RoleGuard.parseProfile(null))
        // allowedModules is the fallback the backend also returns
        assertEquals(setOf("blog"), RoleGuard.parseProfile(j("""{"role":"admin","allowedModules":["BLOG"]}"""))!!.roles)
    }

    @Test fun parseLoginOutcomes() {
        val ok = RoleGuard.parseLogin(200, j("""{"success":true,"token":"t.k.n","user":$adminUser}"""))
        assertTrue(ok is LoginOutcome.Success)
        assertEquals("t.k.n", (ok as LoginOutcome.Success).token)
        assertTrue((RoleGuard.parseLogin(401, j("""{"success":false,"error":"Invalid"}""")) as LoginOutcome.Rejected).message.contains("aren't right"))
        assertTrue((RoleGuard.parseLogin(0, null) as LoginOutcome.Rejected).message.contains("reach"))
        assertEquals("Account disabled", (RoleGuard.parseLogin(403, j("""{"error":"Account disabled"}""")) as LoginOutcome.Rejected).message)
        assertTrue((RoleGuard.parseLogin(429, null) as LoginOutcome.Rejected).message.contains("Too many"))
        // 200 but no token, or a customer account
        assertTrue(RoleGuard.parseLogin(200, j("""{"success":true,"user":$adminUser}""")) is LoginOutcome.Rejected)
        assertTrue(RoleGuard.parseLogin(200, j("""{"success":true,"token":"x","user":{"role":"user"}}""")) is LoginOutcome.Rejected)
        assertTrue(RoleGuard.parseLogin(200, j("""{"success":false,"token":"x","user":$adminUser}""")) is LoginOutcome.Rejected)
    }

    @Test fun canSeeMirrorsBackendAreas() {
        val support = AdminProfile("1", "a@b.c", "A", setOf("support"), false)
        assertTrue(RoleGuard.canSee(support, "support"))
        assertTrue(RoleGuard.canSee(support, "kyc"))
        assertFalse(RoleGuard.canSee(support, "users"))
        assertFalse(RoleGuard.canSee(support, "stripe"))
        val dash = support.copy(roles = setOf("dashboard"))
        assertTrue(RoleGuard.canSee(dash, "stripe"))
        assertTrue(RoleGuard.canSee(dash, "system_health"))
        assertTrue(RoleGuard.canSee(dash, "telnyx"))
        assertFalse(RoleGuard.canSee(dash, "sms_approval"))
        assertTrue(RoleGuard.canSee(support.copy(roles = setOf("sms")), "sms_approval"))
        // site_environment is primary-only, even with the area
        assertFalse(RoleGuard.canSee(support.copy(roles = setOf("site_environment")), "site_environment"))
        assertTrue(RoleGuard.canSee(support.copy(isPrimary = true), "site_environment"))
        assertFalse(RoleGuard.canSee(null, "dashboard"))
    }

    // ---------- KPIs / series ----------
    @Test fun parseKpisEmptyAndPartial() {
        val e = parseKpis(null)
        assertEquals(0.0, e.grossRevenue, 0.0)
        assertEquals(0, e.totalCalls)
        assertEquals(0.0, e.callSuccessRate, 0.0)
        assertEquals(0.0, e.margin, 0.0)
        val k = parseKpis(j("""{"financial":{"grossRevenue":1000,"netRevenue":900,"totalTelnyxCost":300},
            "voice":{"totalOutboundCalls":80,"totalInboundCalls":20,"failedCalls":10},
            "telecomRisk":{"highRiskUsers":[{},{}]},"billingIntegrity":{"negativeBalanceUsers":[{}]},
            "telnyxBreakdown":{"numbers":{"activeCount":7}}}"""))
        assertEquals(600.0, k.netProfit, 1e-9) // derived when netProfit missing
        assertEquals(66.666, k.margin, 1e-2)
        assertEquals(100, k.totalCalls)
        assertEquals(90.0, k.callSuccessRate, 1e-9)
        assertEquals(2, k.highRiskUsers)
        assertEquals(1, k.negativeBalanceUsers)
        assertEquals(7, k.activeNumbers)
    }

    @Test fun parseKpisRejectsGarbageTypes() {
        val k = parseKpis(j("""{"financial":{"grossRevenue":"abc","netRevenue":null,"totalTelnyxCost":"NaN"},"voice":"oops"}"""))
        assertFalse(k.grossRevenue.isNaN()); assertFalse(k.netProfit.isNaN()); assertFalse(k.margin.isNaN())
        assertEquals(0, k.totalCalls)
    }

    @Test fun parseSeriesSortsAndSkipsUndated() {
        val s = parseSeries(j("""{"data":[{"date":"2026-12-03","revenue":5},{"revenue":9},{"date":"2026-12-01","revenue":2,"calls":4}]}"""))
        assertEquals(listOf("2026-12-01", "2026-12-03"), s.map { it.date })
        assertEquals(4, s[0].calls)
        assertTrue(parseSeries(null).isEmpty())
        assertTrue(parseSeries(j("""{"data":"nope"}""")).isEmpty())
        assertEquals(1.0, chartMax(emptyList()), 0.0)
        assertEquals(1.0, chartMax(listOf(0.0, -2.0)), 0.0)
        assertEquals(9.0, chartMax(listOf(Double.NaN, 9.0)), 0.0)
    }

    @Test fun totalsAndCounters() {
        assertEquals(42, parseTotal(j("""{"pagination":{"total":42}}""")))
        assertEquals(7, parseTotal(j("""{"total":7}""")))
        assertEquals(0, parseTotal(null))
        val n = parseNavCounts(j("""{"users":3,"support":5,"pendingKyc":2,"notifications":9}"""))
        assertEquals(3, n.newSignups); assertEquals(5, n.supportActionable); assertEquals(9, n.unreadNotifications)
        val st = parseSupportStats(j("""{"stats":{"open":4,"inProgress":1,"actionable":5,"pendingKyc":2,"total":30,"resolved":25}}"""))
        assertEquals(5, st.actionable); assertEquals(25, st.resolved)
    }

    // ---------- Tickets ----------
    private val ticketsJson = """{"tickets":[
        {"_id":"t1","subject":"Can't call","status":"open","priority":"urgent","userName":"Ava","userEmail":"ava@x.com","createdAt":"2026-12-10T10:00:00Z",
         "replies":[{"_id":"r1","message":"Help","from":"user","createdAt":"2026-12-10T10:00:00Z"}],"adminNotes":[{"note":"called back"},"plain note"]},
        {"_id":"t2","issueType":"billing_issue","status":"resolved","priority":"low","email":"bob@x.com","createdAt":"2026-12-01T10:00:00Z",
         "replies":[{"message":"Fixed","from":"admin","createdAt":"2026-12-02T10:00:00Z"}]},
        {"_id":"t1","subject":"duplicate"},
        {"_id":"t3","subject":"Number port","status":"in_progress","priority":"medium","userName":"Cy","createdAt":"2026-12-11T10:00:00Z",
         "replies":[{"message":"On it","from":"admin","createdAt":"2026-12-11T11:00:00Z"}]}
    ]}"""

    @Test fun parseTicketsDedupesAndDefaults() {
        val t = parseTickets(j(ticketsJson))
        assertEquals(listOf("t1", "t2", "t3"), t.map { it.id })
        assertEquals("Billing issue", t[1].subject)
        assertEquals("bob@x.com", t[1].userName)
        assertEquals("called back\nplain note", t[0].adminNotes)
        assertTrue(t[0].isUrgent)
        assertTrue(t[0].awaitingAdmin)
        assertFalse(t[2].awaitingAdmin)
        assertTrue(t[1].replies.single().fromAdmin)
        val bare = parseTicket(JSONObject())
        assertEquals("open", bare.status); assertEquals("medium", bare.priority); assertEquals("Support request", bare.subject)
        assertTrue(parseTickets(null).isEmpty())
    }

    @Test fun ticketReducers() {
        val t = parseTickets(j(ticketsJson))
        val tri = TicketReducer.triage(t)
        assertEquals("t1", tri.first().id) // open + urgent
        assertEquals("t2", tri.last().id)  // resolved last
        val f = TicketReducer.filter(t, TicketFilter(status = "open"))
        assertEquals(listOf("t1"), f.map { it.id })
        assertEquals(listOf("t3"), TicketReducer.filter(t, TicketFilter(search = "PORT")).map { it.id })
        assertEquals(listOf("t2"), TicketReducer.filter(t, TicketFilter(search = "bob@")).map { it.id })
        val up = TicketReducer.replace(t, t[0].copy(status = "resolved"))
        assertEquals("resolved", up[0].status); assertEquals(3, up.size)
    }

    @Test fun ticketContext() {
        assertNull(parseTicketContext(j("{}")))
        val c = parseTicketContext(j("""{"userContext":{"userId":"u1","email":"a@x.com","subscription":{"planName":"Pro","status":"active"},"phoneNumbers":[{"number":"+14155550100"},{}]}}"""))!!
        assertEquals("Pro", c.plan); assertEquals(listOf("+14155550100"), c.numbers); assertEquals("a@x.com", c.name)
    }

    // ---------- Users ----------
    @Test fun parseUsersAndDetail() {
        val u = parseUsers(j("""{"users":[{"_id":"u1","email":"a@x.com","subscriptionPlan":"none","credits":{"remainingCredits":12.5},"stripePayment":{"needsActivation":true,"amountPaid":29}},{"_id":"u1"}]}"""))
        assertEquals(1, u.size)
        assertEquals("No plan", u[0].plan); assertEquals("a@x.com", u[0].name); assertTrue(u[0].needsActivation); assertEquals(29.0, u[0].lastPaid!!, 0.0)
        val d = parseUserDetail(null)
        assertEquals("User", d.name); assertFalse(d.hasSubscription); assertTrue(d.numbers.isEmpty()); assertTrue(d.voiceEnabled)
        val full = parseUserDetail(j("""{"user":{"_id":"u9","email":"z@x.com","status":"suspended","identity":{"name":"Zed","country":"N/A"},
            "features":{"voiceEnabled":false,"campaignEnabled":true},"phoneNumbers":[{"_id":"n1","phoneNumber":"+14155550100","monthlyCost":1.5}]},
            "subscription":{"planName":"Basic","status":"active","remainingCredits":40},"usage":{"monthlyMinutesUsed":30,"monthlyMinutesLimit":100},
            "costs":{"totalTelnyxCost":2.25,"calls":{"totalCost":2},"credits":{"totalGranted":100}},"recentCalls":[{"toNumber":"+1555","duration":61}]}"""))
        assertEquals("Zed", full.name); assertNull(full.country); assertEquals("suspended", full.status)
        assertFalse(full.voiceEnabled); assertTrue(full.campaignEnabled); assertTrue(full.hasSubscription)
        assertEquals(100.0, full.minutesLimit!!, 0.0); assertNull(full.smsLimit)
        assertEquals(1, full.numbers.size); assertEquals(1, full.calls.size); assertEquals(100.0, full.creditsGranted, 0.0)
    }

    @Test fun userReducers() {
        val d = parseUserDetail(j("""{"user":{"_id":"u1","status":"active","isEmailVerified":false}}"""))
        assertEquals("banned", UserReducer.withStatus(d, "banned").status)
        assertEquals("active", UserReducer.withStatus(d, "weird").status)
        assertTrue(UserReducer.withVerified(d).emailVerified)
        val f = UserReducer.withFeatures(d, voice = false, campaign = true)
        assertFalse(f.voiceEnabled); assertTrue(f.campaignEnabled)
        val rows = parseUsers(j("""{"users":[{"_id":"a"},{"_id":"b"}]}"""))
        assertEquals(listOf("suspended", "active"), UserReducer.withStatus(rows, "a", "suspended").map { it.status })
    }

    // ---------- Module lists ----------
    @Test fun moduleParsersTolerateMissingFields() {
        assertTrue(parseCalls(null).isEmpty() && parseSms(null).isEmpty() && parseNumbers(null).isEmpty() && parseApprovals(null).isEmpty())
        val c = parseCalls(j("""{"calls":[{"_id":"c1","durationSeconds":40,"answeredDuration":0,"totalCost":0.02,"toNumber":"+1"},{"_id":"c2","answeredDuration":12}]}"""))
        assertEquals(40.0, c[0].seconds, 0.0); assertEquals(12.0, c[1].seconds, 0.0); assertEquals("outbound", c[1].direction)
        val s = parseSms(j("""{"sms":[{"_id":"s1","deliveryError":{"detail":"Carrier blocked"}},{"_id":"s2","deliveryError":"40002"}]}"""))
        assertEquals("Carrier blocked", s[0].error); assertEquals("40002", s[1].error)
        assertTrue(parseApprovals(j("""{"items":[{"_id":"x","campaign":{"name":"c"}}]}""")).single().campaign)
        assertEquals("unknown", parseNumbers(j("""{"numbers":[{"_id":"n"}]}""")).single().status)
        val a = parseAffiliates(j("""{"affiliates":[{"_id":"a","firstName":"Ann","lastName":"Lee","stats":{"totalReferrals":3}}]}""")).single()
        assertEquals("Ann Lee", a.name); assertEquals(3, a.referrals)
        assertTrue(parseTeam(j("""{"admins":[{"_id":"t","status":"active"}]}""")).single().active)
        assertEquals("Untitled", parseBlogs(j("""{"blogs":[{"_id":"b"}]}""")).single().title)
        val fl = parseFailures(j("""{"failures":[{"_id":"f","customerEmail":"c@x.com","retryCount":3,"attempts":1}]}""")).single()
        assertEquals("c@x.com", fl.email); assertEquals(3, fl.attempts); assertEquals("Activation failed", fl.reason)
        assertEquals(2, parsePlans(j("""{"plans":[{"_id":"p1","name":"Pro","price":29},{"_id":"p2","planKey":"basic"},{"name":"no id"}]}""")).size)
        assertEquals("Notification", parseNotifications(j("""{"notifications":[{"_id":"n"}]}""")).single().title)
    }

    @Test fun webTrafficReadsOverviewShape() {
        val w = parseWebTraffic(j("""{"success":true,"data":{"overview":{"uniqueVisitors":1200,"sessions":1500,"pageViews":4200,"signUps":36,"signupConversionRate":3}}}"""))!!
        assertEquals(1200.0, w.visitors, 0.0); assertEquals(36.0, w.signups, 0.0); assertEquals(3.0, w.conversion, 0.0)
        assertNull(parseWebTraffic(j("{}")))
        assertNull(parseWebTraffic(null))
    }
}

package com.otodial.admin

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import com.github.takahirom.roborazzi.captureRoboImage
import com.otodial.admin.data.*
import com.otodial.admin.ui.AdminTheme
import com.otodial.admin.ui.AppRoot
import org.json.JSONArray
import org.json.JSONObject
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode
import java.time.Instant
import java.time.LocalDate
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.requiredSize
import androidx.compose.ui.draw.clip
import androidx.compose.ui.unit.dp

/**
 * Drives the real AppRoot + AdminStore against an in-process fake of the audited /api/admin endpoints,
 * then captures every screen in Light and Dark. Output: OTODIAL_ADMIN_SCREENS_DIR (or build/screens).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w400dp-h860dp-xhdpi", application = android.app.Application::class)
class ScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val now = System.currentTimeMillis()
    private fun ago(min: Long) = Instant.ofEpochMilli(now - min * 60_000).toString()
    private val dir = System.getenv("OTODIAL_ADMIN_SCREENS_DIR") ?: "build/screens"

    private val adminUser = JSONObject("""{"id":"a1","email":"oto@otodial.com","name":"Oto Dial","role":"admin","isPrimaryAdmin":true}""")
        .put("adminRoles", JSONArray(RoleGuard.ALL_AREAS))

    private fun series(days: Int): JSONObject {
        val arr = JSONArray()
        val today = LocalDate.now()
        for (i in days - 1 downTo 0) {
            val k = (days - i)
            val rev = 180.0 + (k * 37 % 90) + k * 6
            val cost = 60.0 + (k * 23 % 40)
            arr.put(JSONObject().put("date", today.minusDays(i.toLong()).toString()).put("revenue", rev).put("netRevenue", rev * 0.96)
                .put("totalTelnyxCost", cost).put("profit", rev * 0.96 - cost).put("calls", 140 + (k * 53 % 80)).put("callMinutes", 610 + k * 9)
                .put("sms", 320 + (k * 71 % 150)).put("failedCalls", 4 + k % 5).put("failedSms", 2 + k % 4))
        }
        return JSONObject().put("success", true).put("data", arr)
    }

    private val enhanced = JSONObject("""{"success":true,
        "financial":{"grossRevenue":12840.5,"netRevenue":12212.3,"refunds":118,"stripeProcessingFees":392.4,"stripeInvoiceCount":214,
          "subscriptionRevenue":10980,"addonRevenue":1860.5,"telnyxCallCost":2210.75,"telnyxSmsCost":905.3,"telnyxNumberCost":486,
          "totalTelnyxCost":3602.05,"netProfit":8610.25,"profitMargin":70.5},
        "subscriptions":{"active":386,"total":452,"suspended":11,"cancelled":55},
        "voice":{"totalOutboundCalls":4820,"totalInboundCalls":1310,"totalCallMinutes":18420.5,"failedCalls":212,"answerSeizureRatio":61.4,"averageAnsweredCallDurationSeconds":148},
        "messaging":{"totalSmsSent":9120,"totalSmsReceived":3410,"failedSms":88},
        "credits":{"totalGranted":152000,"totalConsumed":98140},"averages":{"revenuePerUser":31.64,"costPerMinute":0.012},
        "telnyxBreakdown":{"numbers":{"activeCount":402}},"telecomRisk":{"highRiskUsers":[{},{},{}]},"billingIntegrity":{"negativeBalanceUsers":[{}]}}""")

    private fun reply(id: String, msg: String, from: String, at: String) = JSONObject().put("_id", id).put("message", msg).put("from", from).put("fromName", if (from == "admin") "Oto" else null).put("createdAt", at)

    private fun ticket(id: String, subject: String, status: String, priority: String, name: String, email: String, min: Long, lastFromAdmin: Boolean): JSONObject {
        val replies = JSONArray()
        if (id == "t1") replies.put(reply("r0$id", "Every call to a 212 number cuts out at exactly 10 seconds. Inbound is fine.", "user", ago(min + 30)))
        if (lastFromAdmin) replies.put(reply("r2$id", "Thanks, we're on it and will update you shortly.", "admin", ago(min)))
        return JSONObject().put("_id", id).put("subject", subject).put("status", status).put("priority", priority).put("userName", name).put("userEmail", email)
            .put("userId", "u_$id").put("message", "Hi team, $subject. Can you take a look? It started this morning after I topped up.")
            .put("createdAt", ago(min + 90)).put("updatedAt", ago(min)).put("issueType", "technical").put("subscriptionStatus", "active").put("replies", replies)
    }

    private val tickets = JSONArray()
        .put(ticket("t1", "Outbound calls drop after 10 seconds", "open", "urgent", "Ava Thompson", "ava@brightdental.com", 14, false))
        .put(ticket("t2", "Number not receiving SMS", "open", "high", "Liam Patel", "liam@patelrealty.com", 52, false))
        .put(ticket("t3", "Upgrade to Pro billed twice", "in_progress", "medium", "Chloe Martinez", "chloe@martinezlaw.com", 180, true))
        .put(ticket("t4", "How do I port my number?", "open", "low", "Daniel Kim", "daniel@kimcpa.com", 340, false))
        .put(ticket("t5", "Voicemail greeting upload", "resolved", "low", "Grace Lee", "grace@leeclinic.com", 1600, true))

    private fun user(id: String, name: String, email: String, plan: String, status: String, credits: Double, min: Long, paid: Boolean) = JSONObject()
        .put("_id", id).put("name", name).put("email", email).put("status", status).put("isEmailVerified", true).put("createdAt", ago(min))
        .put("subscriptionPlan", plan).put("subscriptionStatus", if (plan == "none") "none" else "active")
        .put("credits", JSONObject().put("remainingCredits", credits).put("totalCreditsUsed", 400 - credits / 10))
        .put("usage", JSONObject().put("minutesUsed", 220).put("smsUsed", 140))
        .put("stripePayment", JSONObject().put("needsActivation", !paid && plan != "none").put("amountPaid", if (paid) 29 else 0))

    private val userRows = JSONArray()
        .put(user("u1", "Ava Thompson", "ava@brightdental.com", "Pro", "active", 2840.0, 40, true))
        .put(user("u2", "Liam Patel", "liam@patelrealty.com", "Business", "active", 9120.0, 300, true))
        .put(user("u3", "Chloe Martinez", "chloe@martinezlaw.com", "Basic", "suspended", 0.0, 2000, true))
        .put(user("u4", "Daniel Kim", "daniel@kimcpa.com", "none", "active", 0.0, 4200, false))
        .put(user("u5", "Grace Lee", "grace@leeclinic.com", "Pro", "active", 1210.0, 9000, true))
        .put(user("u6", "Mehmet Yilmaz", "mehmet@istanbulhr.com.tr", "Business", "banned", 0.0, 12000, true))

    private fun o(vararg kv: Pair<String, Any?>) = JSONObject().apply { kv.forEach { (k, v) -> put(k, v) } }

    private fun userDetailJson() = JSONObject("""{"success":true,"hasSubscriptionDocument":true,
        "user":{"_id":"u1","email":"ava@brightdental.com","status":"active","isEmailVerified":true,
          "identity":{"name":"Ava Thompson","country":"US"},"features":{"voiceEnabled":true,"campaignEnabled":false},
          "phoneNumbers":[{"_id":"n1","phoneNumber":"+14155550100","status":"active","monthlyCost":1.5,"country":"US"},{"_id":"n2","phoneNumber":"+16465550188","status":"active","monthlyCost":1.5,"country":"US"}]},
        "subscription":{"planName":"Pro","status":"active","remainingCredits":2840,"totalCreditsUsed":1160},
        "usage":{"monthlyMinutesUsed":612,"monthlyMinutesLimit":1500,"monthlySmsUsed":340,"monthlySmsLimit":1000},
        "costs":{"totalTelnyxCost":18.42,"calls":{"totalCost":14.1},"sms":{"totalCost":4.32},"credits":{"totalGranted":4000,"totalConsumed":1160}}}""").also {
        it.getJSONObject("user").put("createdAt", ago(90000))
        it.getJSONObject("subscription").put("periodEnd", Instant.ofEpochMilli(now + 12L * 86_400_000).toString())
        it.put("recentCalls", JSONArray().put(o("toNumber" to "+12125550199", "direction" to "outbound", "status" to "completed", "createdAt" to ago(25), "duration" to 312))
            .put(o("fromNumber" to "+13105550117", "direction" to "inbound", "status" to "no-answer", "createdAt" to ago(140), "duration" to 0)))
        it.put("recentMessages", JSONArray().put(o("to" to "+12125550199", "body" to "Your appointment is confirmed for Tuesday at 3pm.", "status" to "delivered", "createdAt" to ago(60))))
    }

    private fun respond(method: String, full: String): ApiResult {
        val path = full.substringBefore('?')
        val j: JSONObject = when {
            method != "GET" -> o("success" to true)
            path == "/api/admin/auth/me" -> o("success" to true, "user" to adminUser)
            path == "/api/admin/nav-counts" -> JSONObject("""{"users":7,"support":4,"openSupport":3,"inProgressSupport":1,"pendingKyc":2,"notifications":5}""")
            path == "/api/admin/analytics/enhanced" -> enhanced
            path == "/api/admin/analytics/time-series/enhanced" -> series(if ("filter=30d" in full) 30 else 7)
            path == "/api/analytics/admin/overview" -> JSONObject("""{"success":true,"data":{"overview":{"uniqueVisitors":8420,"sessions":10980,"pageViews":31240,"signUps":186,"signupConversionRate":2.2}}}""")
            path == "/api/admin/support/stats" -> JSONObject("""{"stats":{"open":3,"inProgress":1,"actionable":4,"pendingKyc":2,"total":148,"resolved":139}}""")
            path == "/api/admin/support" -> {
                val list = (0 until tickets.length()).map { tickets.getJSONObject(it) }.filter { t ->
                    ("priority=urgent" !in full || t.getString("priority") == "urgent") && ("status=open" !in full || t.getString("status") == "open")
                }
                o("tickets" to JSONArray(list), "pagination" to o("total" to list.size))
            }
            path == "/api/admin/support/kyc" -> o("verifications" to JSONArray()
                .put(o("userId" to "u2", "name" to "Liam Patel", "email" to "liam@patelrealty.com", "status" to "pending", "submittedAt" to ago(35), "documentType" to "passport", "documentCountry" to "US", "aiDecision" to "review", "aiOverallScore" to 81, "faceMatchScore" to 93))
                .put(o("userId" to "u6", "name" to "Mehmet Yilmaz", "email" to "mehmet@istanbulhr.com.tr", "status" to "pending", "submittedAt" to ago(200), "documentType" to "national_id", "documentCountry" to "TR", "aiDecision" to "review", "aiOverallScore" to 64)))
            path.startsWith("/api/admin/support/kyc/users/") -> o("verification" to o("userId" to "u2", "name" to "Liam Patel", "email" to "liam@patelrealty.com", "status" to "pending",
                "legalName" to "Liam R. Patel", "documentType" to "passport", "documentCountry" to "US", "aiDecision" to "review", "aiOverallScore" to 81, "faceMatchScore" to 93, "livenessScore" to 97, "submittedAt" to ago(35)))
            path.startsWith("/api/admin/support/") -> o("ticket" to JSONObject(tickets.getJSONObject(0).toString()).put("adminNotes", "Carrier trace requested from Telnyx."),
                "userContext" to o("userId" to "u1", "name" to "Ava Thompson", "email" to "ava@brightdental.com", "phone" to "+14155550142", "accountStatus" to "active", "isEmailVerified" to true,
                    "identityStatus" to "verified", "subscription" to o("planName" to "Pro", "status" to "active"), "phoneNumbers" to JSONArray().put(o("number" to "+14155550100")), "createdAt" to ago(90000)))
            path == "/api/admin/users" -> o("users" to userRows, "pagination" to o("total" to 452))
            path.endsWith("/details") -> userDetailJson()
            path == "/api/admin/sms/approval" -> o("items" to JSONArray()
                .put(o("_id" to "s1", "userName" to "Mehmet Yilmaz", "userEmail" to "mehmet@istanbulhr.com.tr", "from" to "+14155550177", "to" to "+12125550111", "body" to "Hi! We have a remote recruiter role that fits your profile. Reply YES to learn more.", "createdAt" to ago(8)))
                .put(o("_id" to "s2", "userName" to "Liam Patel", "from" to "+16465550188", "to" to "+13475550123", "body" to "Open house this Saturday 11-2 at 42 Elm St. Reply STOP to opt out.", "createdAt" to ago(31), "campaign" to o("name" to "Open house"))),
                "pagination" to o("total" to 2))
            path == "/api/admin/subscriptions/activation-failures" -> o("failures" to JSONArray()
                .put(o("_id" to "f1", "userEmail" to "daniel@kimcpa.com", "reason" to "Checkout paid but webhook arrived before user record", "status" to "open", "attempts" to 2, "createdAt" to ago(95))), "total" to 1)
            path == "/api/admin/system-health" -> JSONObject("""{"success":true,"status":"healthy","calls":{"activeCalls":12,"stuckCalls":0},
                "services":{"mongo":{"status":"up","latencyMs":14},"redis":{"status":"up","latencyMs":2},"telnyx":{"status":"up","latencyMs":188},"stripe":{"status":"up","latencyMs":241}},
                "queues":{"webhooks":{"pending":0,"failed":0},"sms":{"pending":3,"failed":0}},"uptimeSeconds":864000,"memoryUsagePercent":41.2}""")
            path == "/api/admin/numbers" -> o("numbers" to JSONArray()
                .put(o("_id" to "n1", "phoneNumber" to "+14155550100", "userName" to "Ava Thompson", "userEmail" to "ava@brightdental.com", "status" to "active", "monthlyCost" to 1.5, "iso2" to "US", "purchaseDate" to ago(90000)))
                .put(o("_id" to "n2", "phoneNumber" to "+16465550188", "userName" to "Liam Patel", "status" to "active", "monthlyCost" to 1.5, "iso2" to "US", "purchaseDate" to ago(40000)))
                .put(o("_id" to "n3", "phoneNumber" to "+13125550142", "status" to "available", "monthlyCost" to 1.0, "iso2" to "US", "purchaseDate" to ago(9000)))
                .put(o("_id" to "n4", "phoneNumber" to "+12065550135", "userName" to "Grace Lee", "status" to "pending_port", "monthlyCost" to 1.5, "iso2" to "US", "purchaseDate" to ago(600))),
                "pagination" to o("total" to 402))
            path == "/api/admin/calls" -> o("calls" to JSONArray()
                .put(o("_id" to "c1", "userName" to "Ava Thompson", "fromNumber" to "+14155550100", "toNumber" to "+12125550199", "direction" to "outbound", "status" to "completed", "durationSeconds" to 312, "totalCost" to 0.062, "createdAt" to ago(12)))
                .put(o("_id" to "c2", "userName" to "Liam Patel", "fromNumber" to "+16465550188", "toNumber" to "+13475550123", "direction" to "outbound", "status" to "failed", "hangupCause" to "call_rejected", "failReason" to "Destination rejected", "totalCost" to 0.0, "createdAt" to ago(26)))
                .put(o("_id" to "c3", "userName" to "Grace Lee", "fromNumber" to "+13105550117", "toNumber" to "+12065550135", "direction" to "inbound", "status" to "completed", "durationSeconds" to 95, "totalCost" to 0.019, "createdAt" to ago(61))),
                "pagination" to o("total" to 6130), "totals" to o("totalCalls" to 6130, "totalCost" to 412.37, "totalMinutes" to 18420))
            path == "/api/admin/team" -> o("admins" to JSONArray()
                .put(o("_id" to "a1", "name" to "Oto Dial", "email" to "oto@otodial.com", "adminRoles" to JSONArray(RoleGuard.ALL_AREAS), "isActive" to true, "lastLogin" to ago(3)))
                .put(o("_id" to "a2", "name" to "Sara Support", "email" to "sara@otodial.com", "adminRoles" to JSONArray().put("support").put("users"), "isActive" to true, "lastLogin" to ago(400)))
                .put(o("_id" to "a3", "name" to "Contractor", "email" to "blog@otodial.com", "adminRoles" to JSONArray().put("blog"), "isActive" to false, "lastLogin" to ago(40000))))
            path == "/api/admin/notifications" -> o("notifications" to JSONArray()
                .put(o("_id" to "x1", "type" to "new_signup", "title" to "New sign-up", "message" to "daniel@kimcpa.com created an account", "isRead" to false, "createdAt" to ago(20)))
                .put(o("_id" to "x2", "type" to "payment", "title" to "Payment received", "message" to "Liam Patel paid 79.00 USD for Business", "isRead" to false, "createdAt" to ago(70)))
                .put(o("_id" to "x3", "type" to "support", "title" to "Urgent ticket", "message" to "Outbound calls drop after 10 seconds", "isRead" to true, "createdAt" to ago(300))))
            path == "/api/admin/plans" -> JSONObject("""{"plans":[{"_id":"p1","name":"Basic","price":19},{"_id":"p2","name":"Pro","price":29},{"_id":"p3","name":"Business","price":79}]}""")
            else -> o("success" to true)
        }
        return ApiResult(200, j, null)
    }

    private fun shot(name: String, signedIn: Boolean = true, setup: (AdminStore) -> Unit = {}) {
        var dark by mutableStateOf(false)
        rule.setContent {
            val scope = rememberCoroutineScope()
            val store = remember {
                AdminStore(AdminApi({ "test" }, {}, { m, p, _ -> respond(m, p) }), null, scope).also {
                    if (signedIn) { it.profile = RoleGuard.parseProfile(adminUser); it.signedIn = true }
                    setup(it)
                }
            }
            AdminTheme(dark) { AppRoot(store, { "test" }, { adminUser.toString() }) }
        }
        settle()
        rule.onRoot().captureRoboImage("$dir/${name}_light.png")
        dark = true
        settle()
        rule.onRoot().captureRoboImage("$dir/${name}_dark.png")
    }

    private fun settle() {
        repeat(4) { rule.waitForIdle(); rule.mainClock.advanceTimeBy(400) }
        rule.waitForIdle()
    }

    // Full-length captures of the long pages (content below the fold).
    @Test @Config(qualifiers = "w400dp-h2200dp-xhdpi") fun dashboardFull() = shot("20_dashboard_full")
    @Test @Config(qualifiers = "w400dp-h2600dp-xhdpi") fun analyticsFull() = shot("21_analytics_full") { it.selectTab(Tab.Analytics); it.loadAnalytics() }
    @Test @Config(qualifiers = "w400dp-h2400dp-xhdpi") fun userDetailFull() = shot("22_user_detail_full") { it.selectTab(Tab.Users); it.go(Route.UserDetail("u1")) }
    @Test @Config(qualifiers = "w400dp-h1500dp-xhdpi") fun ticketDetailFull() = shot("23_ticket_detail_full") { it.selectTab(Tab.Support); it.go(Route.TicketDetail("t1")) }
    @Test @Config(qualifiers = "w400dp-h1800dp-xhdpi") fun moreFull() = shot("24_more_full") { it.selectTab(Tab.More) }

    /** Launcher icon (adaptive layers composed as the launcher would, circle + rounded-square masks). */
    @Test fun launcherIcon() {
        rule.setContent {
            androidx.compose.foundation.layout.Row(androidx.compose.ui.Modifier.background(androidx.compose.ui.graphics.Color(0xFFE9EBF0)).padding(24.dp)) {
                listOf(androidx.compose.foundation.shape.CircleShape, androidx.compose.foundation.shape.RoundedCornerShape(28.dp)).forEach { shape ->
                    androidx.compose.foundation.layout.Box(androidx.compose.ui.Modifier.padding(12.dp).size(120.dp).clip(shape)) {
                        androidx.compose.foundation.Image(androidx.compose.ui.res.painterResource(R.drawable.ic_launcher_background), null, androidx.compose.ui.Modifier.requiredSize(180.dp).align(androidx.compose.ui.Alignment.Center))
                        androidx.compose.foundation.Image(androidx.compose.ui.res.painterResource(R.drawable.ic_launcher_foreground), null, androidx.compose.ui.Modifier.requiredSize(180.dp).align(androidx.compose.ui.Alignment.Center))
                    }
                }
            }
        }
        rule.waitForIdle()
        rule.onRoot().captureRoboImage("$dir/00_launcher_icon.png")
    }

    @Test fun login() = shot("01_login", signedIn = false)
    @Test fun dashboard() = shot("02_dashboard")
    @Test fun analytics() = shot("03_analytics") { it.selectTab(Tab.Analytics); it.loadAnalytics() }
    @Test fun support() = shot("04_support") { it.ticketFilter = TicketFilter(); it.selectTab(Tab.Support) }
    @Test fun supportKyc() = shot("05_support_kyc") { it.supportMode = "kyc"; it.selectTab(Tab.Support); it.loadKyc() }
    @Test fun ticketDetail() = shot("06_ticket_detail") { it.selectTab(Tab.Support); it.go(Route.TicketDetail("t1")) }
    @Test fun kycDetail() = shot("07_kyc_detail") { it.selectTab(Tab.Support); it.go(Route.KycDetail("u2")) }
    @Test fun users() = shot("08_users") { it.selectTab(Tab.Users) }
    @Test fun userDetail() = shot("09_user_detail") { it.selectTab(Tab.Users); it.go(Route.UserDetail("u1")) }
    @Test fun more() = shot("10_more") { it.selectTab(Tab.More) }
    @Test fun settings() = shot("11_settings") { it.selectTab(Tab.More); it.go(Route.Settings) }
    @Test fun numbers() = shot("12_numbers") { it.selectTab(Tab.More); it.go(Route.Module("numbers")) }
    @Test fun calls() = shot("13_calls") { it.selectTab(Tab.More); it.go(Route.Module("calls")) }
    @Test fun smsApproval() = shot("14_sms_approval") { it.selectTab(Tab.More); it.go(Route.Module("sms_approval")) }
    @Test fun activation() = shot("15_activation") { it.selectTab(Tab.More); it.go(Route.Module("activation")) }
    @Test fun systemHealth() = shot("16_system_health") { it.selectTab(Tab.More); it.go(Route.Module("system_health")) }
    @Test fun team() = shot("17_team") { it.selectTab(Tab.More); it.go(Route.Module("team")) }
    @Test fun notifications() = shot("18_notifications") { it.selectTab(Tab.More); it.go(Route.Module("notifications")) }
}

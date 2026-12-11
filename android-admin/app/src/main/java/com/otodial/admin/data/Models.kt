package com.otodial.admin.data

import org.json.JSONObject

/* ---------------- Admin identity & role guard (routes/admin/adminAuth.js, constants/adminAccess.js) ---------------- */

data class AdminProfile(
    val id: String,
    val email: String,
    val name: String,
    val roles: Set<String>,
    val isPrimary: Boolean,
) {
    val firstName: String get() = name.trim().split(' ').firstOrNull()?.takeIf { it.isNotBlank() && !it.equals("OTO", true) } ?: "Oto"
}

sealed class LoginOutcome {
    data class Success(val token: String, val profile: AdminProfile) : LoginOutcome()
    data class Rejected(val message: String) : LoginOutcome()
}

object RoleGuard {
    /** Mirrors backend ADMIN_ACCESS_AREAS. */
    val ALL_AREAS = listOf("dashboard", "oto_agents", "system_health", "users", "affiliates", "notifications", "calls", "sms",
        "numbers", "support", "team", "blog", "analytics", "site_builder", "site_seo", "site_environment")

    /** Accepts only role == "admin" with at least one admin area — the same rule requireAdmin enforces server-side. */
    fun parseProfile(user: JSONObject?): AdminProfile? {
        if (user == null) return null
        if (user.str("role")?.lowercase() != "admin") return null
        val roles = (user.arr("adminRoles") ?: user.arr("allowedModules")).strings().map { it.lowercase() }.filter { it in ALL_AREAS }.toSet()
        if (roles.isEmpty()) return null
        return AdminProfile(user.idOf(), user.strOr("email", ""), user.str("name") ?: "Admin", roles, user.bool("isPrimaryAdmin"))
    }

    fun parseLogin(code: Int, json: JSONObject?): LoginOutcome {
        if (code !in 200..299 || !json.bool("success", true)) {
            return LoginOutcome.Rejected(when (code) {
                0 -> "Can't reach otodial.com. Check your connection."
                400 -> json.str("error") ?: "Enter your admin email and password."
                401 -> "Those admin credentials aren't right."
                403 -> json.str("error") ?: "This account doesn't have admin access."
                429 -> "Too many attempts. Wait a minute and try again."
                else -> json.str("error") ?: "Sign-in failed ($code). Try again."
            })
        }
        val token = json.str("token") ?: return LoginOutcome.Rejected("Sign-in failed: no session token returned.")
        val profile = parseProfile(json.obj("user"))
            ?: return LoginOutcome.Rejected("This account isn't an Otodial admin. Use the Otodial app for customer accounts.")
        return LoginOutcome.Success(token, profile)
    }

    /** Required areas per API prefix — mirrors getRequiredAdminRolesForPath (any one grants access). */
    fun required(module: String): List<String> = when (module) {
        "dashboard", "telnyx", "live_activity", "launch_health" -> listOf("dashboard")
        "analytics", "billing", "profit", "activation" -> listOf("analytics")
        "stripe" -> listOf("analytics", "dashboard")
        "web_analytics" -> listOf("analytics", "dashboard")
        "system_health" -> listOf("system_health", "dashboard")
        "oto_agents" -> listOf("oto_agents", "dashboard")
        "kyc" -> listOf("support")
        "sms_approval" -> listOf("sms")
        else -> listOf(module)
    }

    fun canSee(profile: AdminProfile?, module: String): Boolean {
        if (profile == null) return false
        if (profile.isPrimary) return true
        if (module == "site_environment" && !profile.isPrimary) return false
        return required(module).any { it in profile.roles }
    }
}

/* ---------------- Dashboard KPIs (GET /api/admin/analytics/enhanced) ---------------- */

data class Kpis(
    val grossRevenue: Double, val netRevenue: Double, val refunds: Double, val stripeFees: Double, val invoices: Int,
    val subscriptionRevenue: Double, val addonRevenue: Double,
    val telnyxCall: Double, val telnyxSms: Double, val telnyxNumbers: Double, val totalCost: Double,
    val netProfit: Double, val margin: Double,
    val subsActive: Int, val subsTotal: Int, val subsSuspended: Int, val subsCancelled: Int,
    val outboundCalls: Int, val inboundCalls: Int, val callMinutes: Double, val failedCalls: Int, val asr: Double, val avgAnsweredSec: Double,
    val smsSent: Int, val smsReceived: Int, val failedSms: Int,
    val activeNumbers: Int, val creditsGranted: Double, val creditsConsumed: Double,
    val revenuePerUser: Double, val costPerMinute: Double,
    val highRiskUsers: Int, val negativeBalanceUsers: Int,
) {
    val totalCalls get() = outboundCalls + inboundCalls
    val totalSms get() = smsSent + smsReceived
    val callSuccessRate: Double get() = if (totalCalls <= 0) 0.0 else ((totalCalls - failedCalls).coerceAtLeast(0) * 100.0 / totalCalls)
}

fun parseKpis(j: JSONObject?): Kpis {
    val f = j.obj("financial"); val s = j.obj("subscriptions"); val v = j.obj("voice"); val m = j.obj("messaging")
    val c = j.obj("credits"); val a = j.obj("averages"); val n = j.at("telnyxBreakdown", "numbers")
    val bi = j.obj("billingIntegrity"); val risk = j.obj("telecomRisk")
    val gross = f.num("grossRevenue")
    val net = f.numOrNull("netRevenue") ?: gross
    val cost = f.num("totalTelnyxCost")
    val profit = f.numOrNull("netProfit") ?: (net - cost)
    val margin = f.numOrNull("profitMargin") ?: if (net > 0) profit / net * 100 else 0.0
    return Kpis(
        gross, net, f.num("refunds"), f.num("stripeProcessingFees"), f.int("stripeInvoiceCount"),
        f.num("subscriptionRevenue"), f.num("addonRevenue"),
        f.num("telnyxCallCost"), f.num("telnyxSmsCost"), f.num("telnyxNumberCost"), cost,
        profit, margin,
        s.int("active"), s.int("total"), s.int("suspended"), s.int("cancelled"),
        v.int("totalOutboundCalls"), v.int("totalInboundCalls"), v.num("totalCallMinutes"), v.int("failedCalls"),
        v.num("answerSeizureRatio"), v.num("averageAnsweredCallDurationSeconds"),
        m.int("totalSmsSent"), m.int("totalSmsReceived"), m.int("failedSms"),
        n.int("activeCount"), c.num("totalGranted"), c.num("totalConsumed"),
        a.num("revenuePerUser"), a.num("costPerMinute"),
        risk.arr("highRiskUsers").size(), bi.arr("negativeBalanceUsers").size(),
    )
}

/* ---------------- Time series (GET /api/admin/analytics/time-series/enhanced → data[]) ---------------- */

data class DayPoint(
    val date: String, val revenue: Double, val netRevenue: Double, val cost: Double, val profit: Double,
    val calls: Int, val minutes: Double, val sms: Int, val failedCalls: Int, val failedSms: Int,
)

fun parseSeries(j: JSONObject?): List<DayPoint> = j.arr("data").objects().mapNotNull { d ->
    val date = d.str("date") ?: return@mapNotNull null
    DayPoint(date, d.num("revenue"), d.num("netRevenue"), d.num("totalTelnyxCost"), d.num("profit"),
        d.int("calls"), d.num("callMinutes"), d.int("sms"), d.int("failedCalls"), d.int("failedSms"))
}.sortedBy { it.date }

/** Chart-safe values: finite, and an all-zero series stays flat (no divide-by-zero). */
fun chartMax(values: List<Double>): Double {
    val m = values.map { finite(it) }.maxOrNull() ?: 0.0
    return if (m <= 0.0) 1.0 else m
}

/* ---------------- Queue counters ---------------- */

data class NavCounts(val newSignups: Int, val supportActionable: Int, val openSupport: Int, val inProgressSupport: Int, val pendingKyc: Int, val unreadNotifications: Int)

fun parseNavCounts(j: JSONObject?) = NavCounts(j.int("users"), j.int("support"), j.int("openSupport"), j.int("inProgressSupport"), j.int("pendingKyc"), j.int("notifications"))

data class SupportStats(val open: Int, val inProgress: Int, val actionable: Int, val pendingKyc: Int, val total: Int, val resolved: Int)

fun parseSupportStats(j: JSONObject?): SupportStats { val s = j.obj("stats"); return SupportStats(s.int("open"), s.int("inProgress"), s.int("actionable"), s.int("pendingKyc"), s.int("total"), s.int("resolved")) }

/** Total from either {pagination:{total}} or {total}. */
fun parseTotal(j: JSONObject?): Int = j.obj("pagination")?.let { if (it.has2("total")) it.int("total") else null } ?: j.int("total")

/* ---------------- Support tickets (routes/admin/adminSupport.js serializeTicket) ---------------- */

data class Reply(val id: String, val message: String, val fromAdmin: Boolean, val fromName: String, val createdAt: Long?, val readAt: Long?)

data class Ticket(
    val id: String, val subject: String, val message: String, val status: String, val priority: String, val issueType: String?,
    val userId: String?, val userName: String, val userEmail: String, val phone: String?,
    val createdAt: Long?, val updatedAt: Long?, val replies: List<Reply>, val adminNotes: String, val isUrgent: Boolean,
    val subscriptionStatus: String, val screenshotUrl: String?, val stripePaymentId: String?, val resolvedByName: String?,
) {
    val lastActivity: Long? get() = replies.mapNotNull { it.createdAt }.maxOrNull() ?: updatedAt ?: createdAt
    val awaitingAdmin: Boolean get() = status in setOf("open", "in_progress") && (replies.lastOrNull()?.fromAdmin != true)
}

fun parseTicket(t: JSONObject): Ticket {
    val customer = t.firstStr("userName", "name", "userEmail", "email") ?: "Unknown customer"
    val replies = t.arr("replies").objects().map { r ->
        Reply(r.idOf(), r.strOr("message", ""), r.str("from") == "admin", r.str("fromName") ?: if (r.str("from") == "admin") "Admin" else customer,
            Fmt.parseTime(r.str("createdAt")), Fmt.parseTime(r.str("readAt")))
    }
    val notes = when (val raw = t.opt("adminNotes")) {
        is org.json.JSONArray -> raw.objects().mapNotNull { it.str("note") }.plus(raw.strings().filter { !it.startsWith("{") }).joinToString("\n")
        else -> t.str("adminNotes") ?: ""
    }
    return Ticket(
        id = t.idOf(),
        subject = t.str("subject") ?: t.str("issueType")?.let { Fmt.humanize(it) } ?: "Support request",
        message = t.strOr("message", ""),
        status = t.str("status") ?: "open",
        priority = t.str("priority") ?: "medium",
        issueType = t.str("issueType"),
        userId = t.str("userId"),
        userName = customer,
        userEmail = t.firstStr("userEmail", "email") ?: "",
        phone = t.str("phone"),
        createdAt = Fmt.parseTime(t.str("createdAt")),
        updatedAt = Fmt.parseTime(t.str("updatedAt")),
        replies = replies,
        adminNotes = notes,
        isUrgent = t.bool("isUrgent") || t.str("priority") == "urgent",
        subscriptionStatus = t.str("subscriptionStatus") ?: "none",
        screenshotUrl = t.str("screenshotUrl"),
        stripePaymentId = t.str("stripePaymentId"),
        resolvedByName = t.str("resolvedByName"),
    )
}

fun parseTickets(j: JSONObject?): List<Ticket> = j.arr("tickets").objects().map { parseTicket(it) }.distinctBy { it.id }

data class TicketUserContext(
    val userId: String, val name: String, val email: String, val phone: String?, val accountStatus: String,
    val emailVerified: Boolean, val identityStatus: String, val plan: String?, val subscriptionStatus: String?,
    val numbers: List<String>, val createdAt: Long?,
)

fun parseTicketContext(j: JSONObject?): TicketUserContext? {
    val u = j.obj("userContext") ?: return null
    val sub = u.obj("subscription")
    return TicketUserContext(u.firstStr("userId", "_id") ?: "", u.str("name") ?: u.strOr("email", "Customer"), u.strOr("email", ""), u.str("phone"),
        u.str("accountStatus") ?: "active", u.bool("isEmailVerified", true), u.str("identityStatus") ?: "not_submitted",
        sub.str("planName"), sub.str("status"), u.arr("phoneNumbers").objects().mapNotNull { it.str("number") }, Fmt.parseTime(u.str("createdAt")))
}

/** Pure reducers used by the Support list after a mutation, so the list updates instantly without a refetch. */
object TicketReducer {
    fun replace(list: List<Ticket>, updated: Ticket): List<Ticket> = list.map { if (it.id == updated.id) updated else it }
    fun filter(list: List<Ticket>, f: TicketFilter): List<Ticket> {
        val q = f.search.trim().lowercase()
        return list.filter { t ->
            (f.status == null || t.status == f.status) && (f.priority == null || t.priority == f.priority) &&
                (q.isEmpty() || listOf(t.subject, t.userName, t.userEmail, t.message).any { it.lowercase().contains(q) })
        }
    }
    /** Admin-facing ordering: urgent and awaiting-admin first, then most recent activity. */
    fun triage(list: List<Ticket>): List<Ticket> = list.sortedWith(
        compareByDescending<Ticket> { it.status in setOf("open", "in_progress") }
            .thenByDescending { it.priority == "urgent" || it.isUrgent }
            .thenByDescending { it.awaitingAdmin }
            .thenByDescending { it.lastActivity ?: 0L })
}

/* ---------------- KYC (GET /api/admin/support/kyc → verifications[]) ---------------- */

data class Kyc(val userId: String, val name: String, val email: String, val status: String, val submittedAt: Long?, val legalName: String?,
               val documentType: String?, val country: String?, val aiDecision: String?, val aiScore: Double?, val faceMatch: Double?, val autoApproved: Boolean)

fun parseKycList(j: JSONObject?): List<Kyc> = j.arr("verifications").objects().map { v ->
    Kyc(v.str("userId") ?: "", v.str("name")?.takeIf { it.isNotBlank() } ?: v.strOr("email", "Customer"), v.strOr("email", ""), v.str("status") ?: "pending",
        Fmt.parseTime(v.str("submittedAt")), v.str("legalName"), v.str("documentType"), v.str("documentCountry"), v.str("aiDecision"),
        v.numOrNull("aiOverallScore"), v.numOrNull("faceMatchScore"), v.bool("autoApproved"))
}

/* ---------------- Users (routes/admin/adminUsers.js) ---------------- */

data class UserRow(
    val id: String, val name: String, val email: String, val status: String, val emailVerified: Boolean, val createdAt: Long?,
    val plan: String, val subscriptionStatus: String, val remainingCredits: Double, val creditsUsed: Double,
    val minutesUsed: Double, val smsUsed: Int, val needsActivation: Boolean, val lastPaid: Double?,
)

fun parseUsers(j: JSONObject?): List<UserRow> = j.arr("users").objects().map { u ->
    val cr = u.obj("credits"); val us = u.obj("usage"); val pay = u.obj("stripePayment")
    UserRow(u.idOf(), u.str("name") ?: u.strOr("email", "User"), u.strOr("email", ""), u.str("status") ?: "active", u.bool("isEmailVerified", true),
        Fmt.parseTime(u.str("createdAt")), u.str("subscriptionPlan")?.takeIf { it != "none" } ?: "No plan", u.str("subscriptionStatus") ?: "none",
        cr.num("remainingCredits"), cr.num("totalCreditsUsed"), us.num("minutesUsed"), us.int("smsUsed"), pay.bool("needsActivation"), pay?.numOrNull("amountPaid"))
}.distinctBy { it.id }

data class MiniCall(val number: String, val direction: String, val status: String, val at: Long?, val seconds: Double)
data class MiniSms(val number: String, val text: String, val status: String, val at: Long?)
data class UserNumber(val id: String, val number: String, val status: String, val monthlyCost: Double, val country: String?)

data class UserDetail(
    val id: String, val name: String, val email: String, val status: String, val emailVerified: Boolean, val createdAt: Long?, val country: String?,
    val voiceEnabled: Boolean, val campaignEnabled: Boolean,
    val hasSubscription: Boolean, val plan: String?, val subscriptionStatus: String?, val remainingCredits: Double, val creditsUsed: Double,
    val minutesUsed: Double, val minutesLimit: Double?, val smsUsed: Double, val smsLimit: Double?, val periodEnd: Long?, val customPackage: Boolean,
    val numbers: List<UserNumber>, val calls: List<MiniCall>, val sms: List<MiniSms>,
    val telnyxCost: Double, val callCost: Double, val smsCost: Double, val creditsGranted: Double, val creditsConsumed: Double,
)

fun parseUserDetail(j: JSONObject?): UserDetail {
    val u = j.obj("user"); val id = u.obj("identity"); val feat = u.obj("features"); val sub = j.obj("subscription"); val usage = j.obj("usage"); val costs = j.obj("costs")
    return UserDetail(
        id = u.idOf(), name = id.str("name") ?: u.strOr("email", "User"), email = u.strOr("email", ""), status = u.str("status") ?: "active",
        emailVerified = u.bool("isEmailVerified", true), createdAt = Fmt.parseTime(u.str("createdAt")), country = id.str("country")?.takeIf { it != "N/A" },
        voiceEnabled = feat.bool("voiceEnabled", true), campaignEnabled = feat.bool("campaignEnabled", false),
        hasSubscription = j.bool("hasSubscriptionDocument") || sub != null, plan = sub.str("planName"), subscriptionStatus = sub.str("status"),
        remainingCredits = sub.num("remainingCredits"), creditsUsed = sub.num("totalCreditsUsed"),
        minutesUsed = usage.num("monthlyMinutesUsed"), minutesLimit = usage.numOrNull("monthlyMinutesLimit"),
        smsUsed = usage.num("monthlySmsUsed"), smsLimit = usage.numOrNull("monthlySmsLimit"),
        periodEnd = Fmt.parseTime(sub.str("periodEnd")), customPackage = j.obj("customPackage") != null,
        numbers = u.arr("phoneNumbers").objects().map { n -> UserNumber(n.idOf(), n.strOr("phoneNumber", "—"), n.str("status") ?: "active", n.num("monthlyCost"), n.str("country")) },
        calls = j.arr("recentCalls").objects().map { c -> MiniCall(c.firstStr("toNumber", "phoneNumber", "fromNumber") ?: "—", c.str("direction") ?: "outbound", c.str("status") ?: "", Fmt.parseTime(c.str("createdAt")), c.num("duration")) },
        sms = j.arr("recentMessages").objects().map { s -> MiniSms(s.firstStr("to", "phoneNumber", "from") ?: "—", s.firstStr("body", "text") ?: "", s.str("status") ?: "", Fmt.parseTime(s.str("createdAt"))) },
        telnyxCost = costs.num("totalTelnyxCost"), callCost = costs.at("calls").num("totalCost"), smsCost = costs.at("sms").num("totalCost"),
        creditsGranted = costs.at("credits").num("totalGranted"), creditsConsumed = costs.at("credits").num("totalConsumed"),
    )
}

object UserReducer {
    fun withStatus(u: UserDetail, status: String) = if (status in setOf("active", "suspended", "banned")) u.copy(status = status) else u
    fun withStatus(list: List<UserRow>, id: String, status: String) = list.map { if (it.id == id && status in setOf("active", "suspended", "banned")) it.copy(status = status) else it }
    fun withVerified(u: UserDetail) = u.copy(emailVerified = true)
    fun withFeatures(u: UserDetail, voice: Boolean, campaign: Boolean) = u.copy(voiceEnabled = voice, campaignEnabled = campaign)
}

data class Plan(val id: String, val name: String, val price: Double)
fun parsePlans(j: JSONObject?): List<Plan> = j.arr("plans").objects().map { p -> Plan(p.idOf(), p.str("name") ?: p.strOr("planKey", "Plan"), p.num("price")) }.filter { it.id.isNotEmpty() }

/* ---------------- Calls / SMS / Numbers / Approval ---------------- */

data class CallRow(val id: String, val userName: String, val userEmail: String, val from: String, val to: String, val direction: String,
                   val status: String, val seconds: Double, val cost: Double, val hangup: String?, val failReason: String?, val at: Long?)
fun parseCalls(j: JSONObject?): List<CallRow> = j.arr("calls").objects().map { c ->
    CallRow(c.idOf(), c.firstStr("userName", "userEmail") ?: "—", c.strOr("userEmail", ""), c.firstStr("fromNumber", "phoneNumber") ?: "—", c.strOr("toNumber", "—"),
        c.str("direction") ?: "outbound", c.str("status") ?: "", c.numOrNull("answeredDuration")?.takeIf { it > 0 } ?: c.num("durationSeconds"), c.num("totalCost"),
        c.str("hangupCause"), c.str("failReason"), Fmt.parseTime(c.firstStr("createdAt", "callInitiatedAt")))
}.distinctBy { it.id }

data class SmsRow(val id: String, val userName: String, val from: String, val to: String, val body: String, val direction: String, val status: String, val cost: Double, val error: String?, val at: Long?)
fun parseSms(j: JSONObject?): List<SmsRow> = j.arr("sms").objects().map { s ->
    SmsRow(s.idOf(), s.firstStr("userName", "userEmail") ?: "—", s.strOr("from", "—"), s.strOr("to", "—"), s.strOr("body", ""), s.str("direction") ?: "outbound",
        s.str("status") ?: "", s.num("totalCost"), s.obj("deliveryError")?.let { it.firstStr("detail", "title", "message", "code") } ?: s.str("deliveryError"), Fmt.parseTime(s.str("createdAt")))
}.distinctBy { it.id }

data class ApprovalRow(val id: String, val userName: String, val userEmail: String, val from: String, val to: String, val body: String, val at: Long?, val campaign: Boolean)
fun parseApprovals(j: JSONObject?): List<ApprovalRow> = j.arr("items").objects().map { s ->
    ApprovalRow(s.idOf(), s.firstStr("userName", "userEmail") ?: "—", s.strOr("userEmail", ""), s.strOr("from", "—"), s.strOr("to", "—"), s.strOr("body", ""),
        Fmt.parseTime(s.str("createdAt")), s.has2("campaign"))
}.distinctBy { it.id }

data class NumberRow(val id: String, val number: String, val userName: String?, val userEmail: String?, val status: String, val monthlyCost: Double, val country: String?, val purchased: Long?)
fun parseNumbers(j: JSONObject?): List<NumberRow> = j.arr("numbers").objects().map { n ->
    NumberRow(n.idOf(), n.strOr("phoneNumber", "—"), n.str("userName"), n.str("userEmail"), n.str("status") ?: "unknown", n.num("monthlyCost"),
        n.firstStr("iso2", "countryCode", "country", "countryName"), Fmt.parseTime(n.firstStr("purchaseDate", "createdAt")))
}.distinctBy { it.id }

/* ---------------- Notifications / affiliates / team / blog / activation failures ---------------- */

data class NotificationRow(val id: String, val type: String, val title: String, val message: String, val read: Boolean, val at: Long?)
fun parseNotifications(j: JSONObject?): List<NotificationRow> = j.arr("notifications").objects().map { n ->
    NotificationRow(n.idOf(), n.str("type") ?: "info", n.str("title") ?: Fmt.humanize(n.str("type") ?: "Notification"), n.strOr("message", ""), n.bool("isRead"), Fmt.parseTime(n.str("createdAt")))
}

data class AffiliateRow(val id: String, val name: String, val email: String, val status: String, val code: String?, val referrals: Int, val paid: Int, val at: Long?)
fun parseAffiliates(j: JSONObject?): List<AffiliateRow> = j.arr("affiliates").objects().map { a ->
    val name = a.str("name") ?: listOfNotNull(a.str("firstName"), a.str("lastName")).joinToString(" ").ifBlank { a.strOr("email", "Affiliate") }
    AffiliateRow(a.idOf(), name, a.strOr("email", ""), a.str("status") ?: "pending", a.str("affiliateCode"), a.obj("stats").int("totalReferrals"), a.obj("stats").int("paidReferrals"), Fmt.parseTime(a.str("createdAt")))
}

data class TeamRow(val id: String, val name: String, val email: String, val roles: List<String>, val active: Boolean, val lastLogin: Long?)
fun parseTeam(j: JSONObject?): List<TeamRow> = j.arr("admins").objects().map { t ->
    TeamRow(t.idOf(), t.str("name") ?: "Admin", t.strOr("email", ""), t.arr("adminRoles").strings(), t.bool("isActive", t.str("status") == "active"), Fmt.parseTime(t.str("lastLogin")))
}

data class BlogRow(val id: String, val title: String, val status: String, val slug: String?, val views: Int, val at: Long?)
fun parseBlogs(j: JSONObject?): List<BlogRow> = j.arr("blogs").objects().map { b ->
    BlogRow(b.idOf(), b.str("title") ?: "Untitled", b.str("status") ?: "draft", b.str("slug"), b.int("views"), Fmt.parseTime(b.firstStr("publishedAt", "updatedAt", "createdAt")))
}

data class FailureRow(val id: String, val email: String, val reason: String, val status: String, val attempts: Int, val at: Long?)
fun parseFailures(j: JSONObject?): List<FailureRow> = j.arr("failures").objects().map { f ->
    FailureRow(f.idOf(), f.firstStr("userEmail", "email", "customerEmail", "userId") ?: "Unknown user", f.firstStr("reason", "error", "failureReason", "message") ?: "Activation failed",
        f.str("status") ?: "open", f.int("attempts").coerceAtLeast(f.int("retryCount")), Fmt.parseTime(f.firstStr("createdAt", "detectedAt", "updatedAt")))
}

/* ---------------- Web traffic (GET /api/analytics/admin/overview) ---------------- */

data class WebTraffic(val visitors: Double, val sessions: Double, val pageviews: Double, val signups: Double, val conversion: Double)

/** aggregationService.getDashboard → { data: { overview: { uniqueVisitors, sessions, pageViews, signUps, signupConversionRate } } }. */
fun parseWebTraffic(j: JSONObject?): WebTraffic? {
    val src = listOfNotNull(j.at("data", "overview"), j.obj("kpis"), j.at("data", "kpis"), j.obj("totals"), j.obj("summary"), j.at("overview", "kpis"), j.obj("overview"), j.obj("data"), j)
    fun pick(vararg keys: String): Double {
        for (o in src) for (k in keys) {
            o.numOrNull(k)?.let { return it }
            o.obj(k)?.let { inner -> inner.firstNum("value", "current", "total")?.let { return it } }
        }
        return 0.0
    }
    val t = WebTraffic(pick("uniqueVisitors", "visitors", "users"), pick("sessions"), pick("pageViews", "pageviews", "views"), pick("signUps", "signups", "registrations"), pick("signupConversionRate", "conversionRate"))
    return if (t.visitors == 0.0 && t.sessions == 0.0 && t.pageviews == 0.0 && t.signups == 0.0) null else t
}

fun JSONObject?.firstNum(vararg keys: String): Double? { for (k in keys) numOrNull(k)?.let { return it }; return null }

package com.otodial.admin.data

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import com.otodial.admin.ui.Loadable
import com.otodial.admin.ui.LocalNotifier
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.async
import kotlinx.coroutines.coroutineScope
import kotlinx.coroutines.launch
import org.json.JSONObject

enum class Tab(val label: String) { Dashboard("Dashboard"), Analytics("Analytics"), Support("Support"), Users("Users"), More("More") }

sealed class Route {
    data class Home(val tab: Tab) : Route()
    data class TicketDetail(val id: String) : Route()
    data class UserDetail(val id: String) : Route()
    data class KycDetail(val userId: String) : Route()
    data class Module(val key: String) : Route()
    data class Web(val title: String, val path: String) : Route()
    data object Settings : Route()
}

data class Attention(val pendingKyc: Int = 0, val supportActionable: Int = 0, val urgentTickets: Int = 0, val smsApproval: Int = 0,
                     val activationFailures: Int = 0, val unreadNotifications: Int = 0, val newSignups: Int = 0, val activeCalls: Int = 0, val totalUsers: Int = 0) {
    val total get() = pendingKyc + supportActionable + smsApproval + activationFailures
}

/** UI state holder for the whole admin app. Survives tab switches; every network call goes through [AdminApi]. */
class AdminStore(val api: AdminApi, private val session: Session?, private val scope: CoroutineScope) {
    var profile by mutableStateOf<AdminProfile?>(session?.profileJson?.let { RoleGuard.parseProfile(parseJsonOrNull(it)) })
    var signedIn by mutableStateOf(session?.token != null && profile != null)
    var themeMode by mutableStateOf(session?.theme ?: "system")

    // navigation
    val stack = mutableStateListOf<Route>(Route.Home(Tab.Dashboard))
    val top: Route get() = stack.last()
    var tab by mutableStateOf(Tab.Dashboard)
    fun go(r: Route) { stack.add(r) }
    fun back(): Boolean = if (stack.size > 1) { stack.removeAt(stack.lastIndex); true } else if (tab != Tab.Dashboard) { selectTab(Tab.Dashboard); true } else false
    fun selectTab(t: Tab) { tab = t; stack.clear(); stack.add(Route.Home(t)) }

    // dashboard
    var dashFilter by mutableStateOf("7d")
    var dashKpis by mutableStateOf<Loadable<Kpis>>(Loadable.Loading)
    var dashSeries by mutableStateOf<Loadable<List<DayPoint>>>(Loadable.Loading)
    var attention by mutableStateOf<Loadable<Attention>>(Loadable.Loading)
    private var dashJob: Job? = null

    // analytics
    var anaFilter by mutableStateOf("30d")
    var anaLiveTelnyx by mutableStateOf(false)
    var anaKpis by mutableStateOf<Loadable<Kpis>>(Loadable.Loading)
    var anaSeries by mutableStateOf<Loadable<List<DayPoint>>>(Loadable.Loading)
    var anaWeb by mutableStateOf<Loadable<WebTraffic?>>(Loadable.Loading)
    private var anaJob: Job? = null

    // support
    var ticketFilter by mutableStateOf(TicketFilter(status = "open"))
    var tickets by mutableStateOf<Loadable<List<Ticket>>>(Loadable.Loading)
    var supportStats by mutableStateOf<SupportStats?>(null)
    var supportMode by mutableStateOf("tickets") // tickets | kyc
    var kycStatus by mutableStateOf<String?>("pending")
    var kyc by mutableStateOf<Loadable<List<Kyc>>>(Loadable.Loading)
    private var ticketJob: Job? = null

    // users
    var userSearch by mutableStateOf("")
    var userFilter by mutableStateOf("all")
    var userSort by mutableStateOf("createdAt")
    var users by mutableStateOf<Loadable<List<UserRow>>>(Loadable.Loading)
    var usersTotal by mutableStateOf(0)
    private var usersJob: Job? = null

    fun setTheme(mode: String) { themeMode = mode; session?.theme = mode }

    fun onLoggedIn(token: String, p: AdminProfile, raw: JSONObject?) {
        session?.token = token
        session?.profileJson = raw?.toString()
        session?.lastEmail = p.email
        profile = p; signedIn = true
        selectTab(Tab.Dashboard)
        refreshAll()
    }

    fun signOut(message: String? = null) {
        session?.clear()
        signedIn = false; profile = null
        dashKpis = Loadable.Loading; dashSeries = Loadable.Loading; attention = Loadable.Loading
        anaKpis = Loadable.Loading; anaSeries = Loadable.Loading; anaWeb = Loadable.Loading
        tickets = Loadable.Loading; users = Loadable.Loading; kyc = Loadable.Loading; supportStats = null
        selectTab(Tab.Dashboard)
        message?.let { LocalNotifier.post(it) }
    }

    fun refreshAll() { loadDashboard(); loadTickets(); loadUsers() }

    private fun <T> keep(prev: Loadable<T>, e: Exception): Loadable<T> =
        if (prev is Loadable.Ready) prev.copy(refreshing = false).also { LocalNotifier.post(e.message ?: "Refresh failed") } else Loadable.Failed(e.message ?: "Something went wrong")

    private fun <T> refreshing(prev: Loadable<T>): Loadable<T> = if (prev is Loadable.Ready) prev.copy(refreshing = true) else Loadable.Loading

    /** Dashboard: every section loads in parallel and renders as soon as it lands. */
    fun loadDashboard() {
        dashJob?.cancel()
        val f = dashFilter
        dashKpis = refreshing(dashKpis); dashSeries = refreshing(dashSeries); attention = refreshing(attention)
        dashJob = scope.launch {
            launch { dashKpis = try { Loadable.Ready(parseKpis(api.enhanced(f).body())) } catch (e: Exception) { keep(dashKpis, e) } }
            launch { dashSeries = try { Loadable.Ready(parseSeries(api.timeSeries(f).body())) } catch (e: Exception) { keep(dashSeries, e) } }
            launch { attention = try { Loadable.Ready(loadAttention()) } catch (e: Exception) { keep(attention, e) } }
        }
    }

    private suspend fun loadAttention(): Attention = coroutineScope {
        val canUsers = RoleGuard.canSee(profile, "users"); val canSms = RoleGuard.canSee(profile, "sms")
        val canSupport = RoleGuard.canSee(profile, "support"); val canAnalytics = RoleGuard.canSee(profile, "analytics")
        val nav = async { api.navCounts() }
        val urgent = async { if (canSupport) api.tickets(TicketFilter(priority = "urgent")) else null }
        val stats = async { if (canSupport) api.supportStats() else null }
        val approval = async { if (canSms) api.smsApproval(1, 1) else null }
        val failures = async { if (canAnalytics || canUsers) api.activationFailures("open") else null }
        val health = async { if (RoleGuard.canSee(profile, "system_health")) api.systemHealth() else null }
        val usersCount = async { if (canUsers) api.users("", "all", "createdAt", "desc", 1) else null }
        val navR = nav.await()
        if (navR.unauthorized) throw ApiException(401, navR.error ?: "Session expired")
        val n = if (navR.ok) parseNavCounts(navR.json) else NavCounts(0, 0, 0, 0, 0, 0)
        val st = stats.await()?.takeIf { it.ok }?.let { parseSupportStats(it.json) }
        st?.let { supportStats = it }
        Attention(
            pendingKyc = st?.pendingKyc ?: n.pendingKyc,
            supportActionable = st?.actionable ?: n.supportActionable,
            urgentTickets = urgent.await()?.takeIf { it.ok }?.let { r -> parseTickets(r.json).count { it.status in setOf("open", "in_progress") } } ?: 0,
            smsApproval = approval.await()?.takeIf { it.ok }?.let { parseTotal(it.json) } ?: 0,
            activationFailures = failures.await()?.takeIf { it.ok }?.let { parseTotal(it.json) } ?: 0,
            unreadNotifications = n.unreadNotifications,
            newSignups = n.newSignups,
            activeCalls = health.await()?.takeIf { it.ok }?.json.at("calls").int("activeCalls"),
            totalUsers = usersCount.await()?.takeIf { it.ok }?.let { parseTotal(it.json) } ?: 0,
        )
    }

    fun loadAnalytics() {
        anaJob?.cancel()
        val f = anaFilter; val live = anaLiveTelnyx
        anaKpis = refreshing(anaKpis); anaSeries = refreshing(anaSeries); anaWeb = refreshing(anaWeb)
        anaJob = scope.launch {
            launch { anaKpis = try { Loadable.Ready(parseKpis(api.enhanced(f, live).body())) } catch (e: Exception) { keep(anaKpis, e) } }
            launch { anaSeries = try { Loadable.Ready(parseSeries(api.timeSeries(f, live).body())) } catch (e: Exception) { keep(anaSeries, e) } }
            launch {
                anaWeb = if (!RoleGuard.canSee(profile, "web_analytics")) Loadable.Ready(null) else try {
                    val range = when (f) { "24h" -> "today"; "7d" -> "7d"; "30d" -> "30d"; "90d" -> "90d"; else -> "all" }
                    Loadable.Ready(parseWebTraffic(api.webOverview(range).body()))
                } catch (e: Exception) { Loadable.Ready(null) }
            }
        }
    }

    fun loadTickets() {
        ticketJob?.cancel()
        val f = ticketFilter
        tickets = refreshing(tickets)
        ticketJob = scope.launch {
            launch { api.supportStats().takeIf { it.ok }?.let { supportStats = parseSupportStats(it.json) } }
            tickets = try { Loadable.Ready(TicketReducer.triage(parseTickets(api.tickets(f).body()))) } catch (e: Exception) { keep(tickets, e) }
        }
    }

    fun loadKyc() {
        val s = kycStatus
        kyc = refreshing(kyc)
        scope.launch { kyc = try { Loadable.Ready(parseKycList(api.kycQueue(s, null).body())) } catch (e: Exception) { keep(kyc, e) } }
    }

    fun updateTicketInList(t: Ticket) { tickets.value?.let { tickets = Loadable.Ready(TicketReducer.replace(it, t)) } }

    fun loadUsers() {
        usersJob?.cancel()
        users = refreshing(users)
        val s = userSearch; val f = userFilter; val so = userSort
        usersJob = scope.launch {
            users = try {
                val j = api.users(s, f, so, if (so == "email") "asc" else "desc").body()
                usersTotal = parseTotal(j)
                Loadable.Ready(parseUsers(j))
            } catch (e: Exception) { keep(users, e) }
        }
    }

    fun patchUserStatus(id: String, status: String) { users.value?.let { users = Loadable.Ready(UserReducer.withStatus(it, id, status)) } }

    /** Runs a mutation with consistent feedback. Returns the body on success. */
    fun act(label: String, call: suspend () -> ApiResult, onDone: (JSONObject) -> Unit = {}, onFinally: () -> Unit = {}) {
        scope.launch {
            val r = call()
            if (r.ok) { LocalNotifier.post(r.json.str("message") ?: label); onDone(r.json ?: JSONObject()) }
            else LocalNotifier.post(r.error ?: "Action failed")
            onFinally()
        }
    }
}

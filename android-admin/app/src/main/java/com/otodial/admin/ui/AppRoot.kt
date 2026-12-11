package com.otodial.admin.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.AnimatedContent
import androidx.compose.animation.core.tween
import androidx.compose.animation.fadeIn
import androidx.compose.animation.fadeOut
import androidx.compose.animation.togetherWith
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.*
import kotlinx.coroutines.launch
import org.json.JSONObject

/** Flat, docked, edge-to-edge bottom navigation. Active tab = indigo top indicator + filled icon (no floating dock, no popping orb). */
@Composable
fun BottomBar(tab: Tab, onSelect: (Tab) -> Unit, supportBadge: Int, usersBadge: Int) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().background(p.surface)) {
        Hairline()
        Row(Modifier.fillMaxWidth().navigationBarsPadding().height(64.dp)) {
            Tab.entries.forEach { t ->
                val on = t == tab
                val (filled, outline) = tabIcons(t)
                Column(
                    Modifier.weight(1f).fillMaxHeight().clickable(remember { MutableInteractionSource() }, null) { onSelect(t) },
                    horizontalAlignment = Alignment.CenterHorizontally,
                ) {
                    Box(Modifier.width(28.dp).height(3.dp).clip(RoundedCornerShape(bottomStart = 3.dp, bottomEnd = 3.dp)).background(if (on) p.accent else androidx.compose.ui.graphics.Color.Transparent))
                    Spacer(Modifier.height(9.dp))
                    Box {
                        Icon(if (on) filled else outline, t.label, tint = if (on) p.accent else p.text3, modifier = Modifier.size(23.dp))
                        val badge = when (t) { Tab.Support -> supportBadge; Tab.Users -> usersBadge; else -> 0 }
                        if (badge > 0) Box(Modifier.align(Alignment.TopEnd).offset(x = 9.dp, y = (-5).dp).clip(CircleShape).background(p.bad).padding(horizontal = 5.dp, vertical = 1.dp)) {
                            Text(if (badge > 99) "99+" else "$badge", style = Type.smallStrong.copy(fontSize = 9.5.sp, lineHeight = 12.sp), color = androidx.compose.ui.graphics.Color.White)
                        }
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(t.label, style = Type.small.copy(fontSize = 11.sp, fontWeight = if (on) FontWeight.SemiBold else FontWeight.Medium), color = if (on) p.text else p.text3)
                }
            }
        }
    }
}

fun tabIcons(t: Tab): Pair<ImageVector, ImageVector> = when (t) {
    Tab.Dashboard -> Icons.Rounded.SpaceDashboard to Icons.Outlined.SpaceDashboard
    Tab.Analytics -> Icons.Rounded.Insights to Icons.Outlined.Insights
    Tab.Support -> Icons.Rounded.SupportAgent to Icons.Outlined.SupportAgent
    Tab.Users -> Icons.Rounded.Group to Icons.Outlined.Group
    Tab.More -> Icons.Rounded.GridView to Icons.Outlined.GridView
}

@Composable
fun AppRoot(store: AdminStore, token: () -> String?, profileJson: () -> String?) {
    val snack = remember { SnackbarHostState() }
    LaunchedEffect(Unit) { LocalNotifier.messages.collect { snack.currentSnackbarData?.dismiss(); snack.showSnackbar(it) } }
    val p = LocalPalette.current
    Box(Modifier.fillMaxSize().background(p.bg)) {
        if (!store.signedIn) LoginRoute(store) else SignedIn(store, token, profileJson)
        SnackbarHost(snack, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = if (store.signedIn) 72.dp else 16.dp)) { d ->
            Snackbar(d, containerColor = p.text, contentColor = p.bg, shape = RoundedCornerShape(12.dp))
        }
    }
}

@Composable
private fun LoginRoute(store: AdminStore) {
    var email by rememberSaveable { mutableStateOf("") }
    var pass by remember { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    LoginScreen(email, { email = it; error = null }, pass, { pass = it; error = null }, busy, error) {
        busy = true; error = null
        scope.launch {
            val r = store.api.login(email, pass)
            when (val o = RoleGuard.parseLogin(r.code, r.json)) {
                is LoginOutcome.Success -> { pass = ""; store.onLoggedIn(o.token, o.profile, r.json.obj("user")) }
                is LoginOutcome.Rejected -> error = o.message
            }
            busy = false
        }
    }
}

@Composable
private fun SignedIn(store: AdminStore, token: () -> String?, profileJson: () -> String?) {
    val p = LocalPalette.current
    LaunchedEffect(Unit) {
        store.refreshAll()
        // Re-validate the stored session against /api/admin/auth/me (role may have been revoked).
        val r = store.api.me()
        if (r.ok) RoleGuard.parseProfile(r.json.obj("user"))?.let { store.profile = it } ?: store.signOut("This account no longer has admin access.")
        else if (r.code == 401 || r.code == 403) store.signOut(r.error)
    }
    BackHandler(enabled = store.stack.size > 1 || store.tab != Tab.Dashboard) { store.back() }
    val top = store.top
    val att = store.attention.value
    Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f)) {
            AnimatedContent(top, transitionSpec = { fadeIn(tween(160)) togetherWith fadeOut(tween(120)) }, label = "route") { r -> RouteContent(r, store, token, profileJson) }
        }
        if (top is Route.Home) BottomBar(store.tab, { store.selectTab(it); onTab(store, it) }, att?.supportActionable ?: store.supportStats?.actionable ?: 0, att?.newSignups ?: 0)
    }
}

private fun onTab(store: AdminStore, t: Tab) {
    when (t) {
        Tab.Analytics -> if (store.anaKpis !is Loadable.Ready) store.loadAnalytics()
        Tab.Support -> if (store.tickets !is Loadable.Ready) store.loadTickets()
        Tab.Users -> if (store.users !is Loadable.Ready) store.loadUsers()
        else -> {}
    }
}

@Composable
private fun RouteContent(r: Route, store: AdminStore, token: () -> String?, profileJson: () -> String?) {
    val openModule = { k: String -> store.go(Route.Module(k)) }
    when (r) {
        is Route.Home -> when (r.tab) {
            Tab.Dashboard -> DashboardScreen(store.profile?.firstName ?: "Oto", store.dashFilter, store.dashKpis, store.dashSeries, store.attention, DashActions(
                onFilter = { store.dashFilter = it; store.loadDashboard() }, onRefresh = { store.loadDashboard() },
                onNotifications = { openModule("notifications") }, onSettings = { store.go(Route.Settings) },
                onUrgent = { store.ticketFilter = TicketFilter(priority = "urgent"); store.supportMode = "tickets"; store.selectTab(Tab.Support); store.loadTickets() },
                onSupport = { store.ticketFilter = TicketFilter(status = "open"); store.supportMode = "tickets"; store.selectTab(Tab.Support); store.loadTickets() },
                onKyc = { store.supportMode = "kyc"; store.kycStatus = "pending"; store.selectTab(Tab.Support); store.loadKyc() },
                onSmsApproval = { openModule("sms_approval") }, onFailures = { openModule("activation") },
                onUsers = { store.selectTab(Tab.Users); if (store.users !is Loadable.Ready) store.loadUsers() },
                onAnalytics = { store.selectTab(Tab.Analytics); if (store.anaKpis !is Loadable.Ready) store.loadAnalytics() },
                onModule = openModule,
            ))
            Tab.Analytics -> {
                LaunchedEffect(Unit) { if (store.anaKpis is Loadable.Loading) store.loadAnalytics() }
                AnalyticsScreen(store.anaFilter, store.anaLiveTelnyx, store.anaKpis, store.anaSeries, store.anaWeb, AnaActions(
                    onFilter = { store.anaFilter = it; store.loadAnalytics() }, onLive = { store.anaLiveTelnyx = it; store.loadAnalytics() },
                    onRefresh = { store.loadAnalytics() }, onModule = openModule))
            }
            Tab.Support -> {
                LaunchedEffect(store.supportMode) { if (store.supportMode == "kyc" && store.kyc is Loadable.Loading) store.loadKyc() }
                SupportScreen(store.supportMode, store.ticketFilter, store.supportStats, store.tickets, store.kycStatus, store.kyc, SupportActions(
                    onMode = { store.supportMode = it; if (it == "kyc") store.loadKyc() },
                    onFilter = { store.ticketFilter = it; store.loadTickets() },
                    onRefresh = { if (store.supportMode == "kyc") store.loadKyc() else store.loadTickets() },
                    onTicket = { store.go(Route.TicketDetail(it)) },
                    onKycStatus = { store.kycStatus = it; store.loadKyc() },
                    onKyc = { store.go(Route.KycDetail(it)) }))
            }
            Tab.Users -> UsersScreen(store.userSearch, store.userFilter, store.userSort, store.usersTotal, store.users, UsersActions(
                onSearch = { store.userSearch = it; store.loadUsers() }, onFilter = { store.userFilter = it; store.loadUsers() },
                onSort = { store.userSort = it; store.loadUsers() }, onRefresh = { store.loadUsers() }, onUser = { store.go(Route.UserDetail(it)) }))
            Tab.More -> MoreScreen(store.profile, mapOf(
                "sms_approval" to (store.attention.value?.smsApproval ?: 0), "activation" to (store.attention.value?.activationFailures ?: 0),
                "notifications" to (store.attention.value?.unreadNotifications ?: 0)),
                openModule, { store.go(Route.Settings) }, { store.go(Route.Web("Web console", "/adminbobby/dashboard")) })
        }
        is Route.TicketDetail -> TicketRoute(r.id, store)
        is Route.UserDetail -> UserRoute(r.id, store)
        is Route.KycDetail -> KycRoute(r.userId, store)
        is Route.Module -> ModuleScreen(r.key, store, { store.back() }, { t, path -> store.go(Route.Web(t, path)) }, { store.go(Route.UserDetail(it)) })
        is Route.Web -> WebConsoleScreen(r.title, r.path, token(), profileJson()) { store.back() }
        Route.Settings -> SettingsScreen(store.profile, store.themeMode, store::setTheme, { store.back() }) { store.signOut("Signed out") }
    }
}

@Composable
private fun TicketRoute(id: String, store: AdminStore) {
    var sending by remember { mutableStateOf(false) }
    var local by remember { mutableStateOf<Pair<Ticket, TicketUserContext?>?>(null) }
    val (state, reload) = rememberLoad("ticket", id) { val j = store.api.ticket(id).body(); local = null; parseTicket(j.obj("ticket") ?: JSONObject()) to parseTicketContext(j) }
    val shown: Loadable<Pair<Ticket, TicketUserContext?>> = local?.let { Loadable.Ready(it) } ?: state
    fun apply(j: JSONObject) {
        val t = parseTicket(j.obj("ticket") ?: return)
        local = t to (shown.value?.second); store.updateTicketInList(t)
    }
    TicketDetailScreen(shown, sending, TicketActions(
        onBack = { store.back() }, onRefresh = reload,
        onReply = { msg -> sending = true; store.act("Reply sent", { store.api.replyTicket(id, msg) }, onDone = ::apply, onFinally = { sending = false }) },
        onStatus = { s -> store.act("Status updated", { store.api.updateTicket(id, status = s) }, onDone = ::apply) },
        onPriority = { pr -> store.act("Priority updated", { store.api.updateTicket(id, priority = pr) }, onDone = ::apply) },
        onNotes = { n -> store.act("Notes saved", { store.api.updateTicket(id, adminNotes = n) }, onDone = ::apply) },
        onRepair = { store.act("Repair finished", { store.api.repairTicketSubscription(id) }, onDone = ::apply) },
        onOpenUser = { store.go(Route.UserDetail(it)) },
    ))
}

@Composable
private fun KycRoute(userId: String, store: AdminStore) {
    var busy by remember { mutableStateOf(false) }
    val (state, reload) = rememberLoad("kyc", userId) { store.api.kycDetail(userId).body().obj("verification") ?: JSONObject() }
    KycDetailScreen(state, busy, { store.back() }, reload, { status, reason ->
        busy = true
        store.act("Verification ${Fmt.humanize(status).lowercase()}", { store.api.kycDecide(userId, status, reason) }, onDone = { reload(); store.loadKyc() }, onFinally = { busy = false })
    }) { store.go(Route.Web("Identity documents", "/adminbobby/support")) }
}

@Composable
private fun UserRoute(id: String, store: AdminStore) {
    var busy by remember { mutableStateOf(false) }
    var local by remember { mutableStateOf<UserDetail?>(null) }
    var plans by remember { mutableStateOf<List<Plan>?>(null) }
    var planPick by remember { mutableStateOf(false) }
    var planConfirm by remember { mutableStateOf<Plan?>(null) }
    var generated by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    val (state, reload) = rememberLoad("user", id) { local = null; parseUserDetail(store.api.userDetails(id).body()) }
    val shown: Loadable<UserDetail> = local?.let { Loadable.Ready(it) } ?: state
    fun run(label: String, call: suspend () -> ApiResult, after: (JSONObject) -> Unit = { reload() }) {
        busy = true; store.act(label, call, onDone = after, onFinally = { busy = false })
    }
    UserDetailScreen(shown, busy, UserActions(
        onBack = { store.back() }, onRefresh = reload,
        onStatus = { s -> run("Account ${Fmt.humanize(s).lowercase()}", { store.api.setUserStatus(id, s) }) { shown.value?.let { local = UserReducer.withStatus(it, s) }; store.patchUserStatus(id, s) } },
        onVerifyEmail = { run("Email marked verified", { store.api.verifyEmail(id) }) { shown.value?.let { local = UserReducer.withVerified(it) } } },
        onGeneratePassword = { run("New password generated", { store.api.generatePassword(id) }) { generated = it.str("newPassword") } },
        onRename = { n -> run("Name updated", { store.api.renameUser(id, n) }) },
        onEmail = { e -> run("Email updated", { store.api.changeEmail(id, e) }) },
        onFeatures = { v, c -> run("Features updated", { store.api.setFeatures(id, v, c) }) { shown.value?.let { local = UserReducer.withFeatures(it, v, c) } } },
        onPlan = { planPick = true; if (plans == null) scope.launch { plans = parsePlans(store.api.plans().json) } },
        onLoadCredits = { s, m -> run("Credits loaded", { store.api.loadCredits(id, s, m, null) }) },
        onTrial = { d -> run("Trial set", { store.api.setTrial(id, d) }) },
        onCancelSub = { run("Subscription cancelled", { store.api.cancelSubscription(id) }) },
        onResumeSub = { run("Subscription resumed", { store.api.resumeSubscription(id) }) },
        onAssignNumber = { n -> run("Number assigned", { store.api.assignNumber(id, n) }) },
        onBlockCalls = { run("Calls blocked", { store.api.blockCalls(id) }) },
        onBlockSms = { run("SMS blocked", { store.api.blockSms(id) }) },
        onSmsFlag = { f -> run(if (f) "SMS now held for approval" else "SMS hold cleared", { store.api.setSmsApprovalFlag(id, f) }) },
        onDelete = { run("User deleted", { store.api.deleteUser(id) }) { store.back(); store.loadUsers() } },
        onCalls = { store.go(Route.Module("calls")) }, onSms = { store.go(Route.Module("sms")) },
    ))
    if (planPick) {
        val list = plans
        if (list == null) AlertDialog(onDismissRequest = { planPick = false }, confirmButton = {}, text = { Row(verticalAlignment = Alignment.CenterVertically) { CircularProgressIndicator(Modifier.size(20.dp), strokeWidth = 2.dp); Spacer(Modifier.width(12.dp)); Text("Loading plans…") } })
        else ChoiceDialog("Choose plan", list.map { it.id to "${it.name} · ${Fmt.money(it.price)}" }, null, { pid -> planPick = false; planConfirm = list.firstOrNull { it.id == pid } }) { planPick = false }
    }
    planConfirm?.let { pl ->
        val has = shown.value?.hasSubscription == true
        ConfirmDialog(if (has) "Change plan to ${pl.name}?" else "Assign ${pl.name}?", "Applies ${pl.name} (${Fmt.money(pl.price)}/mo) to this customer immediately. Stripe is not charged by this action.",
            if (has) "Change plan" else "Assign plan", onConfirm = {
                planConfirm = null
                run("Plan updated", { if (has) store.api.changePlan(id, pl.id) else store.api.assignPlan(id, pl.id) })
            }) { planConfirm = null }
    }
    generated?.let { pw ->
        val clip = androidx.compose.ui.platform.LocalClipboardManager.current
        AlertDialog(onDismissRequest = { generated = null }, containerColor = LocalPalette.current.surface, shape = RoundedCornerShape(22.dp),
            title = { Text("New password", style = Type.section) },
            text = { Column { Text("Shown once. Share it with the customer over a secure channel.", style = Type.small); Spacer(Modifier.height(12.dp)); Text(pw, style = Type.mono.copy(fontSize = 18.sp)) } },
            confirmButton = { TextButton(onClick = { clip.setText(androidx.compose.ui.text.AnnotatedString(pw)); LocalNotifier.post("Copied"); generated = null }) { Text("Copy & close") } },
            dismissButton = { TextButton(onClick = { generated = null }) { Text("Close") } })
    }
}

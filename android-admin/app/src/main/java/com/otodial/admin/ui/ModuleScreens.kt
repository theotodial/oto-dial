package com.otodial.admin.ui

import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.otodial.admin.data.*
import org.json.JSONObject

/** Entry point for every "More" module. Native list screens where the admin acts often; explorer screens for reports. */
@Composable
fun ModuleScreen(key: String, store: AdminStore, onBack: () -> Unit, openWeb: (String, String) -> Unit, openUser: (String) -> Unit) {
    val def = moduleOf(key) ?: return EmptyModule(onBack)
    val web: @Composable RowScope.() -> Unit = { HeaderIcon(Icons.AutoMirrored.Rounded.OpenInNew, "Open full web view", 0) { openWeb(def.title, def.webPath) } }
    val api = store.api
    when (key) {
        "calls" -> CallsModule(def, api, onBack, web, openUser)
        "sms" -> SmsModule(def, api, onBack, web)
        "sms_approval" -> ApprovalModule(def, store, onBack, web)
        "numbers" -> NumbersModule(def, api, onBack, web, openUser)
        "notifications" -> NotificationsModule(def, store, onBack, web)
        "affiliates" -> AffiliatesModule(def, store, onBack, web)
        "team" -> TeamModule(def, store, onBack, web)
        "blog" -> BlogModule(def, store, onBack, web, openWeb)
        "activation" -> ActivationModule(def, store, onBack, web)
        "stripe" -> StripeModule(def, api, onBack, web)
        "telnyx" -> WindowExplorer(def, onBack, web, listOf("24h" to "24h", "7d" to "7D", "30d" to "30D", "90d" to "90D"), "7d", { api.telnyx(it) }, "Sync from Telnyx", { store.act("Telnyx sync started", { api.syncTelnyx(it) }) })
        "live_activity" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.liveActivity() }, "Sync Telnyx events", { store.act("Live activity synced", { api.syncLiveActivity() }) })
        "billing" -> WindowExplorer(def, onBack, web, listOf("7" to "7D", "30" to "30D", "90" to "90D"), "30", { api.billingReconciliation(it.toInt()) })
        "profit" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.profitabilityCache() }, "Recompute margins", { store.act("Profitability cache refreshed", { api.refreshProfitability() }) })
        "system_health" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.systemHealth() })
        "launch_health" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.launchHealth() })
        "oto_agents" -> AgentsModule(def, store, onBack, web)
        "web_analytics" -> WindowExplorer(def, onBack, web, listOf("today" to "Today", "7d" to "7D", "30d" to "30D", "90d" to "90D"), "30d", { api.webOverview(it) })
        "site_seo" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.siteSeo() }, editNote = true, onEdit = { openWeb(def.title, def.webPath) })
        "site_builder" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.siteBuilder() }, editNote = true, onEdit = { openWeb(def.title, def.webPath) })
        "site_environment" -> WindowExplorer(def, onBack, web, emptyList(), "", { api.siteEnvironment() }, editNote = true, onEdit = { openWeb(def.title, def.webPath) })
        else -> EmptyModule(onBack)
    }
}

@Composable
private fun EmptyModule(onBack: () -> Unit) = AdminPage("Module", onBack = onBack) { item { EmptyPanel(Icons.Rounded.Extension, "Not available", "This module isn't available for your role.") } }

/** Explorer-backed module with optional window selector and a primary action. */
@Composable
private fun WindowExplorer(
    def: ModuleDef, onBack: () -> Unit, web: @Composable RowScope.() -> Unit, windows: List<Pair<String, String>>, initial: String,
    load: suspend (String) -> ApiResult, actionLabel: String? = null, onAction: ((String) -> Unit)? = null, editNote: Boolean = false, onEdit: () -> Unit = {},
) {
    var w by remember { mutableStateOf(initial) }
    val (state, reload) = rememberLoad(def.key, w) { load(w).body() }
    AdminPage(def.title, def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        if (windows.isNotEmpty()) item(key = "w") { Segmented(windows, w, { w = it }) }
        if (actionLabel != null && onAction != null) item(key = "act") { GhostButton(actionLabel, { onAction(w); reload() }, Modifier.fillMaxWidth(), Tone.Accent, Icons.Rounded.Sync) }
        if (editNote) item(key = "edit") {
            Panel(onClick = onEdit) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconTile(Icons.Rounded.EditNote, Tone.Accent); Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Edit in full editor", style = Type.bodyStrong, color = LocalPalette.current.text)
                        Text("Opens the signed-in editor inside the app", style = Type.small, color = LocalPalette.current.text3)
                    }
                }
            }
        }
        loadable(state, reload, tiles = true, rows = 3) { j -> explorer(j, prefix = def.key) }
    }
}

/* ------------------------------------------------------------------ Calls */

@Composable
private fun CallsModule(def: ModuleDef, api: AdminApi, onBack: () -> Unit, web: @Composable RowScope.() -> Unit, openUser: (String) -> Unit) {
    val p = LocalPalette.current
    var search by remember { mutableStateOf("") }; var applied by remember { mutableStateOf("") }
    var dir by remember { mutableStateOf<String?>(null) }; var status by remember { mutableStateOf<String?>(null) }
    var open by remember { mutableStateOf<CallRow?>(null) }
    val (state, reload) = rememberLoad(applied, dir, status) { val j = api.calls(applied.ifBlank { null }, dir, status).body(); j to parseCalls(j) }
    AdminPage(def.title, state.value?.first?.let { "${Fmt.int(parseTotal(it))} calls · ${Fmt.money(it.obj("totals").num("totalCost"))} cost" } ?: def.subtitle,
        onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "s") { SearchBox(search, { search = it; if (it.isEmpty()) applied = "" }, "Search number or customer", onSubmit = { applied = search }) }
        item(key = "d") { FilterPills(listOf(null to "All", "outbound" to "Outbound", "inbound" to "Inbound"), dir, { dir = it }) }
        item(key = "st") { FilterPills(listOf(null to "Any status", "completed" to "Completed", "failed" to "Failed", "no-answer" to "No answer", "busy" to "Busy", "rejected" to "Rejected"), status, { status = it }) }
        loadable(state, reload) { (_, list) ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.AutoMirrored.Rounded.PhoneMissed, "No calls", "Nothing matches these filters.") }
            items(list, key = { "c_" + it.id }) { c ->
                Panel(padding = 12.dp, onClick = { open = c }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconTile(if (c.direction == "inbound") Icons.AutoMirrored.Rounded.CallReceived else Icons.AutoMirrored.Rounded.CallMade, if (toneFor(c.status) == Tone.Bad) Tone.Bad else Tone.Info, 34.dp)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            val inbound = c.direction == "inbound"
                            Text(Fmt.phone(if (inbound) c.from else c.to), style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(c.userName + " · " + (if (inbound) "to " + Fmt.phone(c.to) else "from " + Fmt.phone(c.from)), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(Fmt.relative(c.at), style = Type.small, color = p.text3, maxLines = 1)
                        }
                        Column(horizontalAlignment = Alignment.End) {
                            StatusBadge(c.status.ifBlank { "unknown" })
                            Spacer(Modifier.height(3.dp))
                            Text(Fmt.duration(c.seconds) + " · " + Fmt.cost(c.cost), style = Type.small, color = p.text3)
                        }
                    }
                }
            }
        }
    }
    open?.let { c ->
        val (detail, _) = rememberLoad("call", c.id) { api.callDetail(c.id).body().obj("call") ?: JSONObject() }
        androidx.compose.material3.AlertDialog(onDismissRequest = { open = null }, containerColor = p.surface, shape = androidx.compose.foundation.shape.RoundedCornerShape(22.dp),
            title = { Text("Call detail", style = Type.section, color = p.text) },
            text = {
                androidx.compose.foundation.lazy.LazyColumn(Modifier.heightIn(max = 460.dp)) {
                    item {
                        KeyValue("From", Fmt.phone(c.from)); KeyValue("To", Fmt.phone(c.to)); KeyValue("Customer", c.userName)
                        KeyValue("Status", Fmt.humanize(c.status)); KeyValue("Duration", Fmt.duration(c.seconds)); KeyValue("Cost", Fmt.cost(c.cost))
                        c.hangup?.let { KeyValue("Hang-up cause", Fmt.humanize(it)) }; c.failReason?.let { KeyValue("Fail reason", it, p.bad) }
                        KeyValue("Started", Fmt.dateTime(c.at))
                        detail.value?.let { d -> listOf("source", "callAnsweredAt", "callEndedAt", "ringingDuration", "billedMinutes", "creditsCharged", "sipResponseCode").forEach { k -> if (d.has2(k)) KeyValue(Fmt.humanize(k), ExplorerFormat.value(k, d.opt(k))) } }
                    }
                }
            },
            confirmButton = {
                Row {
                    detail.value?.str("userId")?.let { uid -> androidx.compose.material3.TextButton(onClick = { open = null; openUser(uid) }) { Text("Open customer", color = p.accent) } }
                    androidx.compose.material3.TextButton(onClick = { open = null }) { Text("Close", color = p.text2) }
                }
            })
    }
}

/* ------------------------------------------------------------------ SMS */

@Composable
private fun SmsModule(def: ModuleDef, api: AdminApi, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    var search by remember { mutableStateOf("") }; var applied by remember { mutableStateOf("") }
    var dir by remember { mutableStateOf<String?>(null) }; var status by remember { mutableStateOf<String?>(null) }
    val (state, reload) = rememberLoad(applied, dir, status) { val j = api.sms(applied.ifBlank { null }, dir, status).body(); j to parseSms(j) }
    AdminPage(def.title, state.value?.first?.let { "${Fmt.int(parseTotal(it))} messages · ${Fmt.money(it.obj("totals").num("totalCost"))} cost" } ?: def.subtitle,
        onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "s") { SearchBox(search, { search = it; if (it.isEmpty()) applied = "" }, "Search number, text or customer", onSubmit = { applied = search }) }
        item(key = "d") { FilterPills(listOf(null to "All", "outbound" to "Outbound", "inbound" to "Inbound"), dir, { dir = it }) }
        item(key = "st") { FilterPills(listOf(null to "Any status", "delivered" to "Delivered", "sent" to "Sent", "failed" to "Failed", "queued" to "Queued"), status, { status = it }) }
        loadable(state, reload) { (_, list) ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.SpeakerNotesOff, "No messages", "Nothing matches these filters.") }
            items(list, key = { "m_" + it.id }) { s ->
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text(Fmt.phone(s.from) + "  →  " + Fmt.phone(s.to), style = Type.bodyStrong, color = p.text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                        StatusBadge(s.status.ifBlank { "unknown" })
                    }
                    Spacer(Modifier.height(4.dp))
                    Text(s.body.ifBlank { "(empty)" }, style = Type.small, color = p.text2, maxLines = 3, overflow = TextOverflow.Ellipsis)
                    s.error?.let { Spacer(Modifier.height(4.dp)); Text(it, style = Type.small, color = p.bad, maxLines = 2) }
                    Spacer(Modifier.height(6.dp))
                    Text("${s.userName} · ${Fmt.humanize(s.direction)} · ${Fmt.cost(s.cost)} · ${Fmt.relative(s.at)}", style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                }
            }
        }
    }
}

/* ------------------------------------------------------------------ SMS approval */

@Composable
private fun ApprovalModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val (state, reload) = rememberLoad("approval") { parseApprovals(store.api.smsApproval().body()) }
    var hidden by remember { mutableStateOf(setOf<String>()) }
    var confirm by remember { mutableStateOf<Pair<String, ApprovalRow>?>(null) }
    AdminPage(def.title, state.value?.let { "${(it.size - hidden.size).coerceAtLeast(0)} waiting" } ?: def.subtitle, onBack = onBack,
        refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = { hidden = emptySet(); reload() }, actions = web) {
        loadable(state, reload) { all ->
            val list = all.filter { it.id !in hidden }
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.TaskAlt, "Queue is clear", "No messages are waiting for approval.") }
            items(list, key = { "a_" + it.id }) { s ->
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(s.userName, Tone.Warn, 34.dp); Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Text(s.userName, style = Type.bodyStrong, color = p.text, maxLines = 1)
                            Text("${Fmt.phone(s.from)} → ${Fmt.phone(s.to)} · ${Fmt.relative(s.at)}", style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        if (s.campaign) StatusBadge("Campaign", Tone.Info)
                    }
                    Spacer(Modifier.height(10.dp))
                    Text(s.body, style = Type.body, color = p.text)
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        GhostButton("Reject", { confirm = "reject" to s }, Modifier.weight(1f), Tone.Bad, Icons.Rounded.Close)
                        PrimaryButton("Approve", { confirm = "approve" to s }, Modifier.weight(1f), icon = Icons.Rounded.Check)
                    }
                }
            }
        }
    }
    confirm?.let { (kind, s) ->
        if (kind == "approve") ConfirmDialog("Send this message?", "Approves and queues it for delivery to ${Fmt.phone(s.to)}.", "Approve", onConfirm = {
            store.act("SMS approved", { store.api.approveSms(s.id) }, onDone = { hidden = hidden + s.id }); confirm = null }) { confirm = null }
        else InputDialog("Reject message", "Reason (internal)", "", "Reject", "The message won't be delivered.", onConfirm = { r ->
            store.act("SMS rejected", { store.api.rejectSms(s.id, r) }, onDone = { hidden = hidden + s.id }); confirm = null }) { confirm = null }
    }
}

/* ------------------------------------------------------------------ Numbers */

@Composable
private fun NumbersModule(def: ModuleDef, api: AdminApi, onBack: () -> Unit, web: @Composable RowScope.() -> Unit, openUser: (String) -> Unit) {
    val p = LocalPalette.current
    var search by remember { mutableStateOf("") }; var applied by remember { mutableStateOf("") }
    var status by remember { mutableStateOf<String?>(null) }
    val (state, reload) = rememberLoad(applied, status) { val j = api.numbers(applied.ifBlank { null }, status).body(); j to parseNumbers(j) }
    AdminPage(def.title, state.value?.first?.let { "${Fmt.int(parseTotal(it))} numbers" } ?: def.subtitle, onBack = onBack,
        refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "s") { SearchBox(search, { search = it; if (it.isEmpty()) applied = "" }, "Search number", onSubmit = { applied = search }) }
        item(key = "f") { FilterPills(listOf(null to "All", "active" to "Active", "pending" to "Pending", "released" to "Released", "suspended" to "Suspended"), status, { status = it }) }
        loadable(state, reload) { (j, list) ->
            j.obj("totals")?.let { t -> item(key = "tot") { Panel { ExplorerFormat.highlights(t, 4).forEach { (k, v) -> KeyValue(k, v) } } } }
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.Dialpad, "No numbers", "Nothing matches.") }
            items(list, key = { "n_" + it.id }) { n ->
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconTile(Icons.Rounded.Dialpad, Tone.Info, 34.dp); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(Fmt.phone(n.number), style = Type.bodyStrong, color = p.text)
                            Text(listOfNotNull(n.userName ?: n.userEmail ?: "Unassigned", n.country, Fmt.money(n.monthlyCost) + "/mo").joinToString(" · "), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        StatusBadge(n.status)
                    }
                }
            }
        }
    }
}

/* ------------------------------------------------------------------ Notifications */

@Composable
private fun NotificationsModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val (state, reload) = rememberLoad("notifications") { parseNotifications(store.api.notifications().body()) }
    var read by remember { mutableStateOf(setOf<String>()) }
    AdminPage(def.title, state.value?.let { l -> "${l.count { !it.read && it.id !in read }} unread" } ?: def.subtitle, onBack = onBack,
        refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload,
        actions = { HeaderIcon(Icons.Rounded.DoneAll, "Mark all read", 0) { store.act("All notifications marked read", { store.api.markAllNotificationsRead() }, onDone = { read = state.value?.map { it.id }?.toSet() ?: read }) }; web() }) {
        loadable(state, reload) { list ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.NotificationsNone, "No notifications", "You're all caught up.") }
            items(list, key = { "nt_" + it.id }) { n ->
                val unread = !n.read && n.id !in read
                Panel(padding = 12.dp, onClick = { if (unread) store.act("Marked read", { store.api.markNotificationRead(n.id) }, onDone = { read = read + n.id }) }) {
                    Row(verticalAlignment = Alignment.Top) {
                        Box(Modifier.padding(top = 6.dp)) { Dot(if (unread) p.accent else p.surface3) }
                        Spacer(Modifier.width(10.dp))
                        Column(Modifier.weight(1f)) {
                            Row { Text(n.title, style = Type.bodyStrong, color = p.text, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis); Text(Fmt.relative(n.at), style = Type.small, color = p.text3) }
                            if (n.message.isNotBlank()) Text(n.message, style = Type.small, color = p.text2, maxLines = 3, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(4.dp)); StatusBadge(n.type, Tone.Neutral)
                        }
                    }
                }
            }
        }
    }
}

/* ------------------------------------------------------------------ Affiliates */

@Composable
private fun AffiliatesModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val (state, reload) = rememberLoad("affiliates") { parseAffiliates(store.api.affiliates().body()) }
    var confirm by remember { mutableStateOf<Pair<String, AffiliateRow>?>(null) }
    AdminPage(def.title, state.value?.let { l -> "${l.size} partners · ${l.count { it.status == "pending" }} pending" } ?: def.subtitle, onBack = onBack,
        refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        loadable(state, reload) { list ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.Handshake, "No affiliates yet", "Partner applications will show up here.") }
            items(list, key = { "af_" + it.id }) { a ->
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(a.name, Tone.Good, 36.dp); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(a.name, style = Type.bodyStrong, color = p.text, maxLines = 1)
                            Text(listOfNotNull(a.email, a.code?.let { "code $it" }).joinToString(" · "), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        StatusBadge(a.status)
                    }
                    Spacer(Modifier.height(8.dp))
                    Text("${a.referrals} referrals · ${a.paid} paid · applied ${Fmt.dateShort(a.at)}", style = Type.small, color = p.text2)
                    if (a.status == "pending") {
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            GhostButton("Reject", { confirm = "reject" to a }, Modifier.weight(1f), Tone.Bad)
                            PrimaryButton("Approve", { confirm = "approve" to a }, Modifier.weight(1f))
                        }
                    }
                }
            }
        }
    }
    confirm?.let { (k, a) ->
        ConfirmDialog(if (k == "approve") "Approve ${a.name}?" else "Reject ${a.name}?", if (k == "approve") "They get an affiliate code and dashboard access." else "Their application is declined.",
            if (k == "approve") "Approve" else "Reject", destructive = k == "reject", onConfirm = {
                store.act(if (k == "approve") "Affiliate approved" else "Affiliate rejected", { if (k == "approve") store.api.approveAffiliate(a.id) else store.api.rejectAffiliate(a.id) }, onDone = { reload() }); confirm = null
            }) { confirm = null }
    }
}

/* ------------------------------------------------------------------ Team */

@Composable
private fun TeamModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val (state, reload) = rememberLoad("team") { parseTeam(store.api.team().body()) }
    var confirm by remember { mutableStateOf<TeamRow?>(null) }
    AdminPage(def.title, state.value?.let { "${it.size} admins" } ?: def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        loadable(state, reload) { list ->
            items(list, key = { "tm_" + it.id }) { t ->
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(t.name, if (t.active) Tone.Accent else Tone.Neutral, 36.dp); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(t.name, style = Type.bodyStrong, color = p.text, maxLines = 1)
                            Text(t.email, style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        StatusBadge(if (t.active) "active" else "inactive")
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(if (t.roles.size >= RoleGuard.ALL_AREAS.size) "Full access" else t.roles.joinToString(" · ") { Fmt.humanize(it) }, style = Type.small, color = p.text2)
                    Text("Last sign-in " + Fmt.relative(t.lastLogin), style = Type.small, color = p.text3)
                    if (t.email != store.profile?.email) {
                        Spacer(Modifier.height(8.dp))
                        GhostButton(if (t.active) "Deactivate" else "Reactivate", { confirm = t }, tone = if (t.active) Tone.Bad else Tone.Good)
                    }
                }
            }
        }
    }
    confirm?.let { t ->
        ConfirmDialog(if (t.active) "Deactivate ${t.name}?" else "Reactivate ${t.name}?", if (t.active) "They lose admin access immediately." else "Restores their admin access.",
            if (t.active) "Deactivate" else "Reactivate", destructive = t.active, onConfirm = { store.act("Team member updated", { store.api.setTeamActive(t.id, !t.active) }, onDone = { reload() }); confirm = null }) { confirm = null }
    }
}

/* ------------------------------------------------------------------ Blog */

@Composable
private fun BlogModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit, openWeb: (String, String) -> Unit) {
    val p = LocalPalette.current
    var status by remember { mutableStateOf<String?>(null) }
    val (state, reload) = rememberLoad("blog", status) { parseBlogs(store.api.blogs(status, null).body()) }
    var del by remember { mutableStateOf<BlogRow?>(null) }
    AdminPage(def.title, state.value?.let { "${it.size} posts" } ?: def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "new") { PrimaryButton("Write a new post", { openWeb("New post", "/adminbobby/blog/new") }, Modifier.fillMaxWidth(), icon = Icons.Rounded.EditNote) }
        item(key = "f") { FilterPills(listOf(null to "All", "published" to "Published", "draft" to "Drafts", "scheduled" to "Scheduled"), status, { status = it }) }
        loadable(state, reload) { list ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.AutoMirrored.Rounded.Article, "No posts", "Nothing here yet.") }
            items(list, key = { "b_" + it.id }) { b ->
                Panel(padding = 12.dp, onClick = { openWeb(b.title, "/adminbobby/blog/" + b.id) }) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text(b.title, style = Type.bodyStrong, color = p.text, maxLines = 2, overflow = TextOverflow.Ellipsis)
                            Text(listOfNotNull(b.slug?.let { "/blog/$it" }, "${Fmt.int(b.views)} views", Fmt.dateShort(b.at)).joinToString(" · "), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Spacer(Modifier.width(8.dp)); StatusBadge(b.status)
                    }
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        GhostButton("Edit", { openWeb(b.title, "/adminbobby/blog/" + b.id) }, icon = Icons.Rounded.Edit)
                        GhostButton("Delete", { del = b }, tone = Tone.Bad, icon = Icons.Rounded.Delete)
                    }
                }
            }
        }
    }
    del?.let { b -> ConfirmDialog("Delete post?", "\"${b.title}\" is removed from the blog permanently.", "Delete", destructive = true, typeToConfirm = "DELETE",
        onConfirm = { store.act("Post deleted", { store.api.deleteBlog(b.id) }, onDone = { reload() }); del = null }) { del = null } }
}

/* ------------------------------------------------------------------ Activation failures */

@Composable
private fun ActivationModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    var status by remember { mutableStateOf<String?>("open") }
    val (state, reload) = rememberLoad("act", status) { val j = store.api.activationFailures(status ?: "all").body(); j to parseFailures(j) }
    var confirm by remember { mutableStateOf<Pair<String, FailureRow?>?>(null) }
    AdminPage(def.title, def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "f") { FilterPills(listOf("open" to "Open", "resolved" to "Resolved", null to "All"), status, { status = it }) }
        item(key = "rec") { GhostButton("Reconcile with Stripe now", { confirm = "reconcile" to null }, Modifier.fillMaxWidth(), Tone.Accent, Icons.Rounded.Sync) }
        loadable(state, reload) { (j, list) ->
            j.obj("summary")?.let { s -> item(key = "sum") { Panel { ExplorerFormat.highlights(s, 4).forEach { (k, v) -> KeyValue(k, v) } } } }
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.TaskAlt, "No activation failures", "Every paid customer is active.") }
            items(list, key = { "f_" + it.id }) { f ->
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconTile(Icons.Rounded.SyncProblem, Tone.Bad, 34.dp); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(f.email, style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text((if (f.reason.contains(" ")) f.reason else Fmt.humanize(f.reason)) + " · " + Fmt.relative(f.at), style = Type.small, color = p.text3, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        StatusBadge(f.status)
                    }
                    if (f.status == "open") {
                        Spacer(Modifier.height(10.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                            GhostButton("Mark resolved", { confirm = "resolve" to f }, Modifier.weight(1f))
                            PrimaryButton("Repair", { confirm = "repair" to f }, Modifier.weight(1f), icon = Icons.Rounded.Build)
                        }
                    }
                }
            }
        }
    }
    confirm?.let { (k, f) ->
        when (k) {
            "reconcile" -> ConfirmDialog("Reconcile now?", "Scans recent Stripe payments and re-activates plans that didn't activate.", "Reconcile", onConfirm = { store.act("Reconciliation completed", { store.api.reconcileFailures() }, onDone = { reload() }); confirm = null }) { confirm = null }
            "resolve" -> ConfirmDialog("Mark resolved?", "Closes this failure without changing the subscription.", "Resolve", onConfirm = { store.act("Marked resolved", { store.api.resolveFailure(f!!.id) }, onDone = { reload() }); confirm = null }) { confirm = null }
            else -> ConfirmDialog("Repair activation?", "Re-runs activation for ${f?.email} from Stripe.", "Repair", onConfirm = { store.act("Repair finished", { store.api.repairFailure(f!!.id) }, onDone = { reload() }); confirm = null }) { confirm = null }
        }
    }
}

/* ------------------------------------------------------------------ Stripe */

@Composable
private fun StripeModule(def: ModuleDef, api: AdminApi, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    var tab by remember { mutableStateOf("report") }
    var w by remember { mutableStateOf("30d") }
    val (state, reload) = rememberLoad(tab, w) { when (tab) { "payments" -> api.stripePayments(); "paid" -> api.stripePaidUsers(); else -> api.stripeReport(w) }.body() }
    AdminPage(def.title, def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        item(key = "tab") { Segmented(listOf("report" to "Report", "payments" to "Payments", "paid" to "Paid users"), tab, { tab = it }) }
        if (tab == "report") item(key = "w") { Segmented(listOf("24h" to "24h", "7d" to "7D", "30d" to "30D", "90d" to "90D", "all" to "All"), w, { w = it }) }
        item(key = "note") { Text("Refunds, disputes and payment blocks open in the full web view (top-right) so every money movement gets a desktop-grade review.", style = Type.small, color = LocalPalette.current.text3) }
        loadable(state, reload, tiles = true, rows = 3) { j -> explorer(j, skip = setOf("timeframe"), prefix = "st_$tab") }
    }
}

/* ------------------------------------------------------------------ OTO Agents */

@Composable
private fun AgentsModule(def: ModuleDef, store: AdminStore, onBack: () -> Unit, web: @Composable RowScope.() -> Unit) {
    val p = LocalPalette.current
    val (state, reload) = rememberLoad("agents") { store.api.otoAgents().body() }
    var confirm by remember { mutableStateOf<Pair<String, JSONObject>?>(null) }
    AdminPage(def.title, def.subtitle, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = reload, actions = web) {
        loadable(state, reload, tiles = true, rows = 3) { j ->
            val root = j.obj("data") ?: j
            val agents = root.arr("agents").objects()
            item(key = "ag_t") { SectionTitle("Agents · ${agents.size}") }
            if (agents.isEmpty()) item(key = "ag_e") { EmptyPanel(Icons.Rounded.SmartToy, "No agents yet", "Create agents in the full web view.") }
            items(agents, key = { "ag_" + it.idOf() }) { a ->
                val st = a.str("status") ?: "draft"
                Panel(padding = 12.dp) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        IconTile(Icons.Rounded.SmartToy, Tone.Accent, 34.dp); Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(a.str("name") ?: "Agent", style = Type.bodyStrong, color = p.text, maxLines = 1)
                            Text(listOfNotNull(a.str("type")?.let { Fmt.humanize(it) }, a.str("description")).joinToString(" · "), style = Type.small, color = p.text3, maxLines = 2, overflow = TextOverflow.Ellipsis)
                        }
                        StatusBadge(st)
                    }
                    Spacer(Modifier.height(10.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        when (st) {
                            "active" -> GhostButton("Pause", { confirm = "pause" to a }, icon = Icons.Rounded.Pause)
                            "paused" -> GhostButton("Resume", { confirm = "resume" to a }, tone = Tone.Good, icon = Icons.Rounded.PlayArrow)
                            else -> GhostButton("Start", { confirm = "start" to a }, tone = Tone.Good, icon = Icons.Rounded.PlayArrow)
                        }
                        if (st != "stopped" && st != "archived") GhostButton("Stop", { confirm = "stop" to a }, tone = Tone.Bad, icon = Icons.Rounded.Stop)
                    }
                }
            }
            explorer(root, skip = setOf("agents", "agentTypes"), prefix = "agx")
        }
    }
    confirm?.let { (action, a) ->
        ConfirmDialog("${Fmt.humanize(action)} ${a.str("name") ?: "agent"}?", "Changes the agent's state immediately.", Fmt.humanize(action), destructive = action == "stop",
            onConfirm = { store.act("Agent updated", { store.api.otoAgentAction(a.idOf(), action) }, onDone = { reload() }); confirm = null }) { confirm = null }
    }
}

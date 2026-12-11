package com.otodial.admin.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.*

val STATUS_PILLS = listOf<Pair<String?, String>>(null to "All", "open" to "Open", "in_progress" to "In progress", "resolved" to "Resolved", "closed" to "Closed")
val PRIORITY_PILLS = listOf<Pair<String?, String>>(null to "Any priority", "urgent" to "Urgent", "high" to "High", "medium" to "Medium", "low" to "Low")

data class SupportActions(
    val onMode: (String) -> Unit = {}, val onFilter: (TicketFilter) -> Unit = {}, val onSearch: () -> Unit = {}, val onRefresh: () -> Unit = {},
    val onTicket: (String) -> Unit = {}, val onKycStatus: (String?) -> Unit = {}, val onKyc: (String) -> Unit = {},
)

@Composable
fun SupportScreen(mode: String, filter: TicketFilter, stats: SupportStats?, tickets: Loadable<List<Ticket>>, kycStatus: String?, kyc: Loadable<List<Kyc>>, a: SupportActions) {
    val p = LocalPalette.current
    var search by remember(filter.search) { mutableStateOf(filter.search) }
    val refreshing = (if (mode == "kyc") (kyc as? Loadable.Ready)?.refreshing else (tickets as? Loadable.Ready)?.refreshing) == true
    AdminPage(
        title = "Support",
        subtitle = stats?.let { if (it.actionable > 0) "${it.actionable} conversations need you" else "Inbox zero — nice work" } ?: "Customer conversations & identity reviews",
        refreshing = refreshing, onRefresh = a.onRefresh,
    ) {
        item(key = "mode") { Segmented(listOf("tickets" to "Tickets", "kyc" to "Identity reviews" + (stats?.pendingKyc?.takeIf { it > 0 }?.let { " · $it" } ?: "")), mode, a.onMode) }
        if (mode == "tickets") {
            if (stats != null) item(key = "stats") {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    StatChip("Open", stats.open, Tone.Warn, Modifier.weight(1f))
                    StatChip("In progress", stats.inProgress, Tone.Info, Modifier.weight(1f))
                    StatChip("Resolved", stats.resolved, Tone.Good, Modifier.weight(1f))
                }
            }
            item(key = "search") { SearchBox(search, { search = it; if (it.isEmpty()) a.onFilter(filter.copy(search = "")) }, "Search subject, name, email or message", onSubmit = { a.onFilter(filter.copy(search = search)) }) }
            item(key = "status") { FilterPills(STATUS_PILLS, filter.status, { a.onFilter(filter.copy(status = it)) }) }
            item(key = "prio") { FilterPills(PRIORITY_PILLS, filter.priority, { a.onFilter(filter.copy(priority = it)) }) }
            loadable(tickets, a.onRefresh) { list ->
                if (list.isEmpty()) item(key = "empty") { EmptyPanel(Icons.Rounded.Inbox, "No tickets here", "Try another status or clear the search.") }
                items(list, key = { "t_" + it.id }) { t -> TicketCard(t) { a.onTicket(t.id) } }
            }
        } else {
            item(key = "kpills") { FilterPills(listOf<Pair<String?, String>>("pending" to "Pending", "approved" to "Approved", "rejected" to "Rejected", null to "All"), kycStatus, a.onKycStatus) }
            loadable(kyc, a.onRefresh) { list ->
                if (list.isEmpty()) item(key = "kempty") { EmptyPanel(Icons.Rounded.VerifiedUser, "No identity reviews", "New KYC submissions will appear here.") }
                items(list, key = { "k_" + it.userId }) { k ->
                    Panel(padding = 12.dp, onClick = { a.onKyc(k.userId) }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Avatar(k.legalName ?: k.name, Tone.Accent)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(k.legalName ?: k.name, style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                Text(listOfNotNull(k.email, k.documentType?.let { Fmt.humanize(it) }, k.country).joinToString(" · "), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                            Column(horizontalAlignment = Alignment.End) {
                                StatusBadge(k.status)
                                Spacer(Modifier.height(4.dp))
                                Text(k.aiScore?.let { "AI score ${Fmt.int(it)}/100" } ?: Fmt.relative(k.submittedAt), style = Type.small, color = p.text3)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun StatChip(label: String, value: Int, tone: Tone, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val (fg, _) = toneColors(tone)
    Panel(modifier, padding = 12.dp) {
        Row(verticalAlignment = Alignment.CenterVertically) { Dot(fg, 7.dp); Spacer(Modifier.width(6.dp)); Text(label, style = Type.small, color = p.text3, maxLines = 1) }
        Spacer(Modifier.height(4.dp))
        Text(Fmt.compact(value.toDouble()), style = Type.kpi.copy(fontSize = 19.sp), color = p.text)
    }
}

@Composable
fun TicketCard(t: Ticket, onClick: () -> Unit) {
    val p = LocalPalette.current
    val rail = toneColors(toneFor(t.priority)).first
    val shape = RoundedCornerShape(18.dp)
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min).clip(shape).background(p.surface).border(1.dp, p.line, shape).clickable(onClick = onClick)) {
        Box(Modifier.width(4.dp).fillMaxHeight().background(if (t.status in setOf("open", "in_progress")) rail else p.surface3))
        Column(Modifier.weight(1f).padding(start = 12.dp, end = 14.dp, top = 12.dp, bottom = 12.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(t.subject, style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                Spacer(Modifier.width(8.dp))
                Text(Fmt.relative(t.lastActivity), style = Type.small, color = p.text3)
            }
            Spacer(Modifier.height(2.dp))
            Text(t.userName + if (t.userEmail.isNotBlank() && t.userEmail != t.userName) "  ·  " + t.userEmail else "", style = Type.small, color = p.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(6.dp))
            val last = t.replies.lastOrNull()
            Text((if (last?.fromAdmin == true) "You: " else "") + (last?.message ?: t.message), style = Type.small, color = p.text3, maxLines = 2, overflow = TextOverflow.Ellipsis)
            Spacer(Modifier.height(9.dp))
            Row(verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                StatusBadge(t.status)
                StatusBadge(t.priority, toneFor(t.priority))
                Spacer(Modifier.weight(1f))
                if (t.awaitingAdmin) Text("Awaiting reply", style = Type.smallStrong.copy(fontSize = 11.sp), color = p.accent)
                if (t.replies.isNotEmpty()) { Icon(Icons.Rounded.ChatBubbleOutline, null, tint = p.text3, modifier = Modifier.size(13.dp)); Text("${t.replies.size}", style = Type.small, color = p.text3) }
            }
        }
    }
}

/* ------------------------------------------------------------------ Ticket detail */

data class TicketActions(
    val onBack: () -> Unit = {}, val onRefresh: () -> Unit = {}, val onReply: (String) -> Unit = {}, val onStatus: (String) -> Unit = {},
    val onPriority: (String) -> Unit = {}, val onNotes: (String) -> Unit = {}, val onRepair: () -> Unit = {}, val onOpenUser: (String) -> Unit = {},
)

@Composable
fun TicketDetailScreen(state: Loadable<Pair<Ticket, TicketUserContext?>>, sending: Boolean, a: TicketActions) {
    val p = LocalPalette.current
    var dialog by remember { mutableStateOf<String?>(null) }
    var draft by remember { mutableStateOf("") }
    val data = state.value
    Column(Modifier.fillMaxSize().background(p.bg)) {
        PageHeader(data?.first?.subject ?: "Ticket", data?.first?.let { "#" + it.id.takeLast(6) + " · opened " + Fmt.relative(it.createdAt) }, a.onBack) {
            HeaderIcon(Icons.Rounded.Refresh, "Refresh", 0, a.onRefresh)
        }
        val listState = rememberLazyListState()
        LazyColumn(Modifier.weight(1f), state = listState, contentPadding = PaddingValues(16.dp, 4.dp, 16.dp, 16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
            loadable(state, a.onRefresh, rows = 3) { (t, ctx) ->
                item(key = "summary") {
                    Panel {
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.clickable { dialog = "status" }) { StatusBadge(t.status) }
                            Box(Modifier.clickable { dialog = "priority" }) { StatusBadge(t.priority, toneFor(t.priority)) }
                            t.issueType?.let { Text(Fmt.humanize(it), style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                        }
                        Spacer(Modifier.height(12.dp))
                        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            GhostButton("Status", { dialog = "status" }, Modifier.weight(1f), icon = Icons.Rounded.Flag)
                            GhostButton("Priority", { dialog = "priority" }, Modifier.weight(1f), icon = Icons.Rounded.LowPriority)
                            if (t.status !in setOf("resolved", "closed")) GhostButton("Resolve", { dialog = "resolve" }, Modifier.weight(1f), Tone.Good, Icons.Rounded.CheckCircle)
                        }
                    }
                }
                item(key = "customer") {
                    Panel {
                        Overline("Customer")
                        Spacer(Modifier.height(10.dp))
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Avatar(ctx?.name ?: t.userName)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(ctx?.name ?: t.userName, style = Type.bodyStrong, color = p.text)
                                Text(ctx?.email ?: t.userEmail, style = Type.small, color = p.text2)
                            }
                            val uid = ctx?.userId?.takeIf { it.isNotBlank() } ?: t.userId
                            if (uid != null) GhostButton("Profile", { a.onOpenUser(uid) }, tone = Tone.Accent)
                        }
                        Spacer(Modifier.height(8.dp))
                        KeyValue("Plan", ctx?.plan ?: Fmt.humanize(t.subscriptionStatus))
                        ctx?.subscriptionStatus?.let { KeyValue("Subscription", Fmt.humanize(it), toneColors(toneFor(it)).first) }
                        ctx?.let { KeyValue("Account", Fmt.humanize(it.accountStatus), toneColors(toneFor(it.accountStatus)).first) }
                        ctx?.let { KeyValue("Identity", Fmt.humanize(it.identityStatus)) }
                        ctx?.takeIf { it.numbers.isNotEmpty() }?.let { KeyValue("Numbers", it.numbers.joinToString("\n") { n -> Fmt.phone(n) }) }
                        (ctx?.phone ?: t.phone)?.let { KeyValue("Phone", Fmt.phone(it)) }
                        t.stripePaymentId?.let { KeyValue("Stripe payment", it, mono = true) }
                        if (t.issueType == "subscription_not_activated" || t.stripePaymentId != null) {
                            Spacer(Modifier.height(8.dp))
                            GhostButton("Repair subscription from Stripe", { dialog = "repair" }, Modifier.fillMaxWidth(), Tone.Accent, Icons.Rounded.Build)
                        }
                    }
                }
                item(key = "thread_t") { SectionTitle("Conversation") }
                item(key = "first") { Bubble(t.message, t.userName, t.createdAt, fromAdmin = false) }
                items(t.replies, key = { "r_" + it.id + it.createdAt }) { r -> Bubble(r.message, r.fromName, r.createdAt, r.fromAdmin, r.readAt) }
                item(key = "notes") {
                    Panel(onClick = { dialog = "notes" }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.AutoMirrored.Rounded.StickyNote2, null, tint = p.warn, modifier = Modifier.size(18.dp)); Spacer(Modifier.width(8.dp))
                            Text("Internal notes", style = Type.bodyStrong, color = p.text, modifier = Modifier.weight(1f))
                            Text("Edit", style = Type.smallStrong, color = p.accent)
                        }
                        Spacer(Modifier.height(6.dp))
                        Text(t.adminNotes.ifBlank { "Only admins can see notes. Tap to add context for the team." }, style = Type.small, color = if (t.adminNotes.isBlank()) p.text3 else p.text2)
                    }
                }
            }
        }
        if (data != null) Composer(draft, { draft = it }, sending) { a.onReply(draft); draft = "" }
        val t = data?.first
        when (dialog) {
            "status" -> ChoiceDialog("Set status", TicketFilter.TICKET_STATUSES.map { it to Fmt.humanize(it) }, t?.status, { a.onStatus(it); dialog = null }) { dialog = null }
            "priority" -> ChoiceDialog("Set priority", TicketFilter.TICKET_PRIORITIES.map { it to Fmt.humanize(it) }, t?.priority, { a.onPriority(it); dialog = null }) { dialog = null }
            "resolve" -> ConfirmDialog("Resolve ticket?", "Marks this conversation as resolved. The customer can still reply.", "Resolve", onConfirm = { a.onStatus("resolved"); dialog = null }) { dialog = null }
            "repair" -> ConfirmDialog("Repair subscription?", "Re-syncs this customer's subscription from Stripe and resolves the ticket if it succeeds.", "Run repair", onConfirm = { a.onRepair(); dialog = null }) { dialog = null }
            "notes" -> InputDialog("Internal notes", "Notes", t?.adminNotes.orEmpty(), multiline = true, validate = { true }, onConfirm = { a.onNotes(it); dialog = null }) { dialog = null }
        }
    }
}

@Composable
private fun Bubble(text: String, who: String, at: Long?, fromAdmin: Boolean, readAt: Long? = null) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (fromAdmin) Alignment.End else Alignment.Start) {
        val shape = RoundedCornerShape(topStart = 16.dp, topEnd = 16.dp, bottomStart = if (fromAdmin) 16.dp else 4.dp, bottomEnd = if (fromAdmin) 4.dp else 16.dp)
        Column(
            Modifier.widthIn(max = 310.dp).clip(shape).background(if (fromAdmin) p.accent else p.surface)
                .then(if (fromAdmin) Modifier else Modifier.border(1.dp, p.line, shape)).padding(horizontal = 14.dp, vertical = 10.dp),
        ) { Text(text.ifBlank { "(no message)" }, style = Type.body, color = if (fromAdmin) p.onAccent else p.text) }
        Spacer(Modifier.height(4.dp))
        Text(listOfNotNull(who, Fmt.relative(at), if (fromAdmin && readAt != null) "Seen" else null).joinToString(" · "), style = Type.small, color = p.text3, modifier = Modifier.padding(horizontal = 4.dp))
    }
}

@Composable
private fun Composer(value: String, onChange: (String) -> Unit, sending: Boolean, onSend: () -> Unit) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().background(p.surface)) {
        Hairline()
        Row(Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.Bottom) {
            Box(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(p.surface2).padding(horizontal = 14.dp, vertical = 11.dp)) {
                if (value.isEmpty()) Text("Reply to customer (emails them too)", style = Type.body, color = p.text3)
                BasicTextField(value, onChange, textStyle = Type.body.copy(color = p.text), cursorBrush = SolidColor(p.accent), maxLines = 6, modifier = Modifier.fillMaxWidth())
            }
            Spacer(Modifier.width(8.dp))
            val can = value.isNotBlank() && !sending
            Box(Modifier.size(46.dp).clip(CircleShape).background(if (can) p.accent else p.surface3).clickable(enabled = can, onClick = onSend), contentAlignment = Alignment.Center) {
                if (sending) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = p.onAccent)
                else Icon(Icons.AutoMirrored.Rounded.Send, "Send reply", tint = if (can) p.onAccent else p.text3, modifier = Modifier.size(20.dp))
            }
        }
    }
}

/* ------------------------------------------------------------------ KYC detail */

@Composable
fun KycDetailScreen(state: Loadable<org.json.JSONObject>, busy: Boolean, onBack: () -> Unit, onRefresh: () -> Unit, onDecide: (String, String?) -> Unit, onDocs: () -> Unit) {
    val p = LocalPalette.current
    var dialog by remember { mutableStateOf<String?>(null) }
    val v = state.value
    AdminPage("Identity review", v?.let { it.str("legalName") ?: it.str("email") }, onBack = onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = onRefresh) {
        loadable(state, onRefresh, rows = 3) { k ->
            item(key = "head") {
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(k.str("legalName") ?: k.str("name") ?: k.strOr("email", "?"))
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(k.str("legalName") ?: k.str("name") ?: "Customer", style = Type.bodyStrong, color = p.text)
                            Text(k.strOr("email", ""), style = Type.small, color = p.text2)
                        }
                        StatusBadge(k.str("status") ?: "pending")
                    }
                }
            }
            item(key = "ai") {
                Panel {
                    Overline("Automated checks")
                    Spacer(Modifier.height(8.dp))
                    KeyValue("AI decision", Fmt.humanize(k.str("aiDecision") ?: "pending"), toneColors(toneFor(k.str("aiDecision"))).first)
                    k.numOrNull("aiOverallScore")?.let { KeyValue("Overall score", Fmt.int(it) + " / 100") }
                    k.numOrNull("faceMatchScore")?.let { KeyValue("Face match", Fmt.int(it) + "%") }
                    k.numOrNull("livenessScore")?.let { KeyValue("Liveness", Fmt.int(it) + "%") }
                    k.numOrNull("nameMatchScore")?.let { KeyValue("Name match", Fmt.int(it) + "%") }
                    KeyValue("Auto-approved", if (k.bool("autoApproved")) "Yes" else "No")
                }
            }
            item(key = "id") {
                Panel {
                    Overline("Submitted details")
                    Spacer(Modifier.height(8.dp))
                    listOf("legalName" to "Legal name", "dateOfBirth" to "Date of birth", "documentType" to "Document", "documentCountry" to "Country",
                        "verificationType" to "Type", "phone" to "Phone", "company" to "Company", "addressLine1" to "Address", "city" to "City",
                        "stateRegion" to "State / region", "postalCode" to "Postal code", "rejectionReason" to "Rejection reason").forEach { (key, label) ->
                        k.str(key)?.let { KeyValue(label, if (key == "dateOfBirth") Fmt.dateShort(Fmt.parseTime(it)) else if (key == "documentType") Fmt.humanize(it) else it) }
                    }
                    KeyValue("Submitted", Fmt.dateTime(Fmt.parseTime(k.str("submittedAt"))))
                    KeyValue("Documents", listOfNotNull("ID".takeIf { k.bool("hasIdDocument") || k.has2("idDocument") }, "Selfie".takeIf { k.bool("hasSelfie") || k.has2("selfieDocument") }, "Business".takeIf { k.has2("businessDocument") }).joinToString(" · ").ifBlank { "None" })
                    Spacer(Modifier.height(8.dp))
                    GhostButton("View document images", onDocs, Modifier.fillMaxWidth(), icon = Icons.Rounded.Image)
                }
            }
            item(key = "act") {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    GhostButton("Reject", { dialog = "reject" }, Modifier.weight(1f), Tone.Bad, Icons.Rounded.Close, enabled = !busy)
                    PrimaryButton("Approve", { dialog = "approve" }, Modifier.weight(1f), enabled = !busy, loading = busy, icon = Icons.Rounded.Check)
                }
            }
            if (k.str("status") != "pending") item(key = "reopen") { GhostButton("Move back to pending", { dialog = "pending" }, Modifier.fillMaxWidth(), enabled = !busy) }
        }
    }
    when (dialog) {
        "approve" -> ConfirmDialog("Approve identity?", "The customer is verified immediately and receives an approval email.", "Approve", onConfirm = { onDecide("approved", null); dialog = null }) { dialog = null }
        "pending" -> ConfirmDialog("Reopen review?", "Sets this verification back to pending manual review.", "Reopen", onConfirm = { onDecide("pending", null); dialog = null }) { dialog = null }
        "reject" -> InputDialog("Reject identity", "Reason shown to the customer", "", "Reject", "Explain what's wrong so the customer can resubmit.", multiline = true,
            onConfirm = { onDecide("rejected", it); dialog = null }) { dialog = null }
    }
}

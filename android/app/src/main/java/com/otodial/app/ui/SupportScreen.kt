package com.otodial.app.ui

import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.material.icons.automirrored.rounded.Chat
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.Phone
import com.otodial.app.data.SupportIssue
import com.otodial.app.data.SupportTicket
import kotlinx.coroutines.launch

private sealed interface SupportView {
    data object List : SupportView
    data object New : SupportView
    data class Sent(val ticket: SupportTicket?) : SupportView
    data class Detail(val id: String) : SupportView
}

/** Support area wired to the real /api/support/tickets endpoints (create, list, view, reply). */
@Composable
fun SupportTab(vm: AppViewModel, onBack: () -> Unit) {
    val tickets by vm.tickets.collectAsState()
    val error by vm.ticketsError.collectAsState()
    val user by vm.user.collectAsState()
    val numbers by vm.numbers.collectAsState()
    val open by vm.ticket.collectAsState()
    var view by remember { mutableStateOf<SupportView>(SupportView.List) }
    LaunchedEffect(Unit) { vm.loadTickets() }
    BackHandler(view != SupportView.List) { view = SupportView.List }
    when (val v = view) {
        SupportView.List -> SupportListScreen(tickets, error, onBack, { view = SupportView.New }, { view = SupportView.Detail(it) }, onRefresh = { vm.loadTickets() })
        SupportView.New -> NewTicketScreen(user?.name, user?.email, numbers.firstOrNull(), { view = SupportView.List },
            onSubmit = { type, prio, msg -> val (t, err) = vm.submitTicket(type, prio, msg); if (err == null) view = SupportView.Sent(t); err })
        is SupportView.Sent -> TicketSentScreen(v.ticket, onDone = { view = SupportView.List }, onView = { v.ticket?.let { view = SupportView.Detail(it.id) } ?: run { view = SupportView.List } })
        is SupportView.Detail -> {
            LaunchedEffect(v.id) { vm.openTicket(v.id) }
            DisposableEffect(v.id) { onDispose { vm.closeTicket() } }
            val t = open?.takeIf { it.id == v.id } ?: tickets?.firstOrNull { it.id == v.id }
            TicketDetailScreen(t, { view = SupportView.List }, onReply = { vm.replyToTicket(v.id, it) })
        }
    }
}

@Composable
private fun TopBar(title: String, onBack: () -> Unit, trailing: (@Composable () -> Unit)? = null) {
    val o = Oto.c
    Row(Modifier.fillMaxWidth().background(o.bg).statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack, bg = o.card)
        Spacer(Modifier.width(12.dp))
        Text(title, style = MaterialTheme.typography.titleLarge, color = o.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
        trailing?.invoke()
    }
}

@Composable
fun TicketStatusPill(status: String) {
    val o = Oto.c
    val s = status.lowercase()
    val (label, fg, bg) = when {
        s in setOf("resolved", "closed") -> Triple(if (s == "closed") "Closed" else "Resolved", o.success, o.successSoft)
        s in setOf("in_progress", "in-progress", "pending", "waiting") -> Triple("In progress", o.warn, o.warn.copy(alpha = 0.14f))
        else -> Triple("Open", o.brand, o.brandSoft)
    }
    Pill(label, fg, bg)
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun SupportListScreen(tickets: List<SupportTicket>?, error: String?, onBack: () -> Unit, onNew: () -> Unit, onOpen: (String) -> Unit, onRefresh: suspend () -> Unit) {
    val o = Oto.c
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().background(o.bg)) {
        TopBar("Help & support", onBack)
        PullToRefreshBox(refreshing, { scope.launch { refreshing = true; try { onRefresh() } finally { refreshing = false } } }, Modifier.weight(1f).fillMaxWidth()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 6.dp, bottom = 24.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                item(key = "hero") {
                    OtoCard(padding = PaddingValues(18.dp)) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(46.dp).clip(CircleShape).background(o.brandSoft), contentAlignment = Alignment.Center) {
                                Icon(Icons.Rounded.SupportAgent, null, tint = o.brand, modifier = Modifier.size(24.dp))
                            }
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Text("How can we help?", style = MaterialTheme.typography.titleMedium, color = o.ink)
                                Text("Send us a ticket and follow the replies here.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                            }
                        }
                        Spacer(Modifier.height(16.dp))
                        PrimaryButton("New ticket", onNew, icon = Icons.Rounded.Add)
                    }
                }
                item(key = "label") { SectionLabel("Your tickets") }
                when {
                    tickets == null -> item(key = "loading") { Loading() }
                    tickets.isEmpty() -> item(key = "empty") {
                        if (error != null) EmptyState(Icons.Rounded.CloudOff, "Couldn't load tickets", error)
                        else EmptyState(Icons.Rounded.Inbox, "No tickets yet", "When you lodge a ticket it will show up here with its status and any replies.")
                    }
                    else -> {
                        if (error != null) item(key = "err") { Pill(error, o.danger, o.dangerSoft, icon = Icons.Rounded.ErrorOutline) }
                        items(tickets, key = { it.id }) { t -> TicketRow(t) { onOpen(t.id) } }
                    }
                }
            }
        }
    }
}

@Composable
private fun TicketRow(t: SupportTicket, onClick: () -> Unit) {
    val o = Oto.c
    OtoCard(onClick = onClick, padding = PaddingValues(16.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(t.subject, style = MaterialTheme.typography.titleMedium, color = o.ink, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            TicketStatusPill(t.status)
        }
        Spacer(Modifier.height(6.dp))
        Text(t.message, style = MaterialTheme.typography.bodyMedium, color = o.inkSoft, maxLines = 2, overflow = TextOverflow.Ellipsis)
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text("${t.shortId} · ${Fmt.relative(t.updatedAt)}", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.weight(1f))
            if (t.hasStaffReply) Row(verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.AutoMirrored.Rounded.Chat, null, tint = o.brand, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(5.dp))
                Text("${t.replies.size} repl${if (t.replies.size == 1) "y" else "ies"}", style = MaterialTheme.typography.labelMedium, color = o.brand)
            }
        }
    }
}

@OptIn(ExperimentalLayoutApi::class)
@Composable
fun NewTicketScreen(name: String?, email: String?, number: String?, onBack: () -> Unit, onSubmit: suspend (type: String, priority: String, message: String) -> String?) {
    val o = Oto.c
    var type by remember { mutableStateOf("general") }
    var priority by remember { mutableStateOf("medium") }
    var msg by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var attempted by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val short = attempted && msg.trim().length < 10
    Column(Modifier.fillMaxSize().background(o.bg).imePadding()) {
        TopBar("New ticket", onBack)
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 16.dp, vertical = 6.dp)) {
            OtoCard(padding = PaddingValues(14.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(name, email ?: "me", 44.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(name?.ifBlank { null } ?: "Otodial user", style = MaterialTheme.typography.titleMedium, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(email.orEmpty(), style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (number != null) Text("Line ${Phone.pretty(number)}", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    }
                    Icon(Icons.Rounded.Lock, null, tint = o.inkMuted, modifier = Modifier.size(16.dp))
                }
                Text("We'll reply to this account.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(top = 10.dp))
            }
            SectionLabel("What's it about?")
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                SupportIssue.types.forEach { (v, label) -> ChoiceChip(label, type == v) { type = v } }
            }
            SectionLabel("Priority")
            Segmented(SupportIssue.priorities, priority, { priority = it }, Modifier.fillMaxWidth())
            Spacer(Modifier.height(18.dp))
            OtoField(msg, { if (it.length <= 2000) msg = it }, "Describe the problem", placeholder = "What happened, and what did you expect? Include the number or time if it helps.",
                singleLine = false, minLines = 6, error = if (short) "Add a few more details (at least 10 characters)" else null, counter = "${msg.length}/2000",
                keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
            if (error != null) {
                Spacer(Modifier.height(12.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(o.dangerSoft).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.ErrorOutline, null, tint = o.danger, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(error!!, color = o.danger, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Spacer(Modifier.height(16.dp))
        }
        Box(Modifier.fillMaxWidth().background(o.bg).navigationBarsPadding().padding(horizontal = 16.dp, vertical = 10.dp)) {
            PrimaryButton("Submit ticket", {
                attempted = true
                if (msg.trim().length >= 10 && !busy) {
                    busy = true; error = null
                    scope.launch { error = try { onSubmit(type, priority, msg) } catch (e: Exception) { "Couldn't send your ticket. Please try again." }; busy = false }
                }
            }, loading = busy, icon = Icons.AutoMirrored.Rounded.Send)
        }
    }
}

@Composable
private fun ChoiceChip(label: String, selected: Boolean, onClick: () -> Unit) {
    val o = Oto.c
    Row(Modifier.clip(RoundedCornerShape(50)).background(if (selected) o.brandSoft else o.card)
        .border(if (selected) 1.5.dp else 1.dp, if (selected) o.brand else o.stroke, RoundedCornerShape(50)).clickable(onClick = onClick)
        .padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        if (selected) { Icon(Icons.Rounded.Check, null, tint = o.brand, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp)) }
        Text(label, style = MaterialTheme.typography.labelLarge, color = if (selected) o.brand else o.inkSoft)
    }
}

@Composable
fun TicketSentScreen(ticket: SupportTicket?, onDone: () -> Unit, onView: () -> Unit) {
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(o.bg).statusBarsPadding().navigationBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Box(Modifier.size(88.dp).clip(CircleShape).background(o.successSoft), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.Check, null, tint = o.success, modifier = Modifier.size(44.dp))
        }
        Spacer(Modifier.height(24.dp))
        Text("Ticket submitted", style = MaterialTheme.typography.headlineSmall, color = o.ink)
        Spacer(Modifier.height(8.dp))
        Text(buildString {
            append("Thanks, we've got your request")
            ticket?.let { append(" (${it.shortId})") }
            append(". Our team will reply here, and we'll email you too.")
        }, style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
        Spacer(Modifier.height(32.dp))
        if (ticket != null) PrimaryButton("View ticket", onView)
        Spacer(Modifier.height(10.dp))
        SecondaryButton("Back to support", onDone)
    }
}

@Composable
fun TicketDetailScreen(ticket: SupportTicket?, onBack: () -> Unit, onReply: suspend (String) -> String?) {
    val o = Oto.c
    var reply by rememberSaveable { mutableStateOf("") }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Column(Modifier.fillMaxSize().background(o.bg).imePadding()) {
        TopBar(ticket?.subject ?: "Ticket", onBack, trailing = { ticket?.let { TicketStatusPill(it.status) } })
        if (ticket == null) { Loading(Modifier.weight(1f)); return@Column }
        LazyColumn(Modifier.weight(1f).fillMaxWidth(), contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            item(key = "meta") {
                Text("${ticket.shortId} · ${SupportIssue.priorities.firstOrNull { it.first == ticket.priority }?.second ?: "Medium"} priority · ${Fmt.relative(ticket.createdAt)}",
                    style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(start = 4.dp, bottom = 2.dp))
            }
            item(key = "orig") { TicketBubble(ticket.message, "You", ticket.createdAt, mine = true) }
            items(ticket.replies, key = { it.id }) { r -> TicketBubble(r.message, if (r.fromAdmin) (r.fromName ?: "Otodial Support") else "You", r.createdAt, mine = !r.fromAdmin) }
            if (ticket.replies.isEmpty()) item(key = "wait") {
                Text("No reply yet. We'll notify you as soon as someone responds.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, textAlign = TextAlign.Center,
                    modifier = Modifier.fillMaxWidth().padding(vertical = 14.dp))
            }
        }
        if (error != null) Text(error!!, color = o.danger, style = MaterialTheme.typography.bodySmall, modifier = Modifier.padding(horizontal = 20.dp, vertical = 4.dp))
        Row(Modifier.fillMaxWidth().background(o.bg).navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.Bottom) {
            Row(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(26.dp)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(26.dp)).padding(horizontal = 18.dp, vertical = 14.dp)) {
                Box(Modifier.weight(1f)) {
                    if (reply.isEmpty()) Text("Write a reply", color = o.inkMuted, style = MaterialTheme.typography.bodyLarge)
                    androidx.compose.foundation.text.BasicTextField(reply, { if (it.length <= 2000) reply = it }, textStyle = MaterialTheme.typography.bodyLarge.copy(color = o.ink),
                        cursorBrush = androidx.compose.ui.graphics.SolidColor(o.brand), maxLines = 5, modifier = Modifier.fillMaxWidth(),
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences))
                }
            }
            Spacer(Modifier.width(8.dp))
            val can = reply.isNotBlank() && !busy
            Box(Modifier.size(52.dp).clip(CircleShape).background(if (can) Brand.gradient else androidx.compose.ui.graphics.SolidColor(o.cardAlt))
                .clickable(enabled = can) {
                    busy = true; error = null
                    scope.launch { val e = try { onReply(reply) } catch (x: Exception) { "Couldn't send your reply" }; if (e == null) reply = "" else error = e; busy = false }
                }, contentAlignment = Alignment.Center) {
                if (busy) CircularProgressIndicator(Modifier.size(20.dp), color = o.brand, strokeWidth = 2.dp)
                else Icon(Icons.AutoMirrored.Rounded.Send, "Send reply", tint = if (can) Color.White else o.inkMuted)
            }
        }
    }
}

@Composable
private fun TicketBubble(text: String, who: String, at: Long, mine: Boolean) {
    val o = Oto.c
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (mine) Alignment.End else Alignment.Start) {
        val shape = if (mine) RoundedCornerShape(20.dp, 20.dp, 6.dp, 20.dp) else RoundedCornerShape(20.dp, 20.dp, 20.dp, 6.dp)
        Box(Modifier.widthIn(max = 310.dp).clip(shape).background(if (mine) o.brandSoft else o.card).then(if (!mine) Modifier.border(1.dp, o.stroke, shape) else Modifier).padding(horizontal = 15.dp, vertical = 11.dp)) {
            Text(text, color = o.ink, style = MaterialTheme.typography.bodyLarge)
        }
        Text("$who · ${Fmt.relative(at)}", style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.2.sp), color = o.inkMuted, modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp))
    }
}

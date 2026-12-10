package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.Send
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.otodial.app.data.Contact
import com.otodial.app.data.Phone
import com.otodial.app.data.SmsMessage
import com.otodial.app.data.SmsThread
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun InboxScreen(
    threads: List<SmsThread>?, nameFor: (String) -> String?, photoFor: (String) -> String?, onOpen: (SmsThread) -> Unit, onNew: () -> Unit,
    onRefresh: suspend () -> Unit, onProfile: () -> Unit, avatarName: String?, smsEnabled: Boolean, bottomPadding: Dp,
) {
    val o = Oto.c
    var q by remember { mutableStateOf("") }
    var refreshing by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()
    val list = remember(threads, q) {
        threads.orEmpty().filter { q.isBlank() || (nameFor(it.phone) ?: "").contains(q, true) || Phone.digits(it.phone).contains(q.filter { c -> c.isDigit() }.ifEmpty { "\u0000" }) || it.lastMessage.contains(q, true) }
    }
    Column(Modifier.fillMaxSize().background(o.bg)) {
        Column(Modifier.statusBarsPadding()) {
            PageHeader("Inbox", threads?.sumOf { it.unread }?.takeIf { it > 0 }?.let { "$it unread" } ?: "Texts to your Otodial line") {
                IconTile(Icons.Rounded.EditNote, "New message", onNew, bg = o.brandSoft, tint = o.brand)
                Spacer(Modifier.width(8.dp))
                Box(Modifier.clip(Squircle).clickable(onClick = onProfile)) { Avatar(avatarName, avatarName ?: "me", 44.dp) }
            }
            SearchPill(q, { q = it }, "Search conversations", Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
        }
        PullToRefreshBox(refreshing, onRefresh = { scope.launch { refreshing = true; try { onRefresh() } finally { refreshing = false } } }, modifier = Modifier.fillMaxSize()) {
            LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 8.dp, bottom = bottomPadding), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                when {
                    threads == null -> item { Loading() }
                    list.isEmpty() -> item {
                        EmptyState(Icons.Rounded.MarkChatUnread, if (q.isBlank()) "No conversations yet" else "No matches",
                            if (!smsEnabled) "Texting needs an active Otodial number." else if (q.isBlank()) "Texts you send and receive on your Otodial number show up here." else "Try a different search.",
                            action = if (q.isBlank() && smsEnabled) ({ PrimaryButton("New message", onNew, Modifier.widthIn(max = 240.dp), icon = Icons.Rounded.EditNote) }) else null)
                    }
                    else -> items(list, key = { it.id }) { t ->
                        val name = nameFor(t.phone)
                        val unread = t.unread > 0
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(o.card)
                            .border(1.dp, if (unread) o.brand.copy(alpha = 0.35f) else o.stroke, RoundedCornerShape(24.dp))
                            .clickable { onOpen(t) }.padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Avatar(name, t.phone, 48.dp, photoFor(t.phone))
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(name ?: Phone.pretty(t.phone), style = MaterialTheme.typography.titleMedium.copy(fontWeight = if (unread) FontWeight.Bold else FontWeight.SemiBold),
                                        color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                    Text(Fmt.relative(t.updatedAt), style = MaterialTheme.typography.labelSmall, color = if (unread) o.brand else o.inkMuted)
                                }
                                Spacer(Modifier.height(3.dp))
                                Row(verticalAlignment = Alignment.CenterVertically) {
                                    Text(t.lastMessage.ifBlank { "No messages yet" }, style = MaterialTheme.typography.bodyMedium, color = if (unread) o.ink else o.inkMuted,
                                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                    if (unread) Box(Modifier.padding(start = 8.dp).defaultMinSize(minWidth = 20.dp).height(20.dp).clip(RoundedCornerShape(10.dp)).background(o.brand).padding(horizontal = 6.dp),
                                        contentAlignment = Alignment.Center) { Text("${t.unread}", color = o.onBrand, style = MaterialTheme.typography.labelSmall) }
                                }
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ThreadScreen(
    phone: String?, name: String?, photo: String?, messages: List<SmsMessage>?, error: String?, contacts: List<Contact>, fromNumber: String?,
    onPickRecipient: (String) -> Unit, onSend: (String) -> Unit, onBack: () -> Unit, onCall: (String) -> Unit, onOpenContact: (String) -> Unit, onRetry: (SmsMessage) -> Unit,
) {
    val o = Oto.c
    val haptic = rememberHaptic()
    var to by remember(phone) { mutableStateOf(phone.orEmpty()) }
    var text by rememberSaveableText()
    val listState = rememberLazyListState()
    val list = messages.orEmpty()
    LaunchedEffect(list.size) { if (list.isNotEmpty()) listState.animateScrollToItem(list.lastIndex) }
    Column(Modifier.fillMaxSize().background(o.bg).imePadding()) {
        // Header
        Row(Modifier.fillMaxWidth().background(o.bg).statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack, bg = o.card)
            Spacer(Modifier.width(10.dp))
            if (phone != null) {
                Row(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).clickable { onOpenContact(phone) }.padding(4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(name, phone, 40.dp, photo)
                    Spacer(Modifier.width(10.dp))
                    Column {
                        Text(name ?: Phone.pretty(phone), style = MaterialTheme.typography.titleMedium, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (name != null) Phone.pretty(phone) else "Tap for details", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    }
                }
                IconTile(Icons.Rounded.Call, "Call", { onCall(phone) }, bg = o.successSoft, tint = o.success)
            } else Text("New message", style = MaterialTheme.typography.titleLarge, color = o.ink, modifier = Modifier.weight(1f))
        }
        if (phone == null) {
            // Recipient picker
            Column(Modifier.weight(1f)) {
                SearchPill(to, { to = it }, "Name or phone number", Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                val valid = Phone.valid(to)
                LazyColumn(contentPadding = PaddingValues(horizontal = 16.dp, vertical = 8.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
                    if (valid) item {
                        ListRow(Icons.Rounded.Sms, "Text ${Phone.pretty(Phone.e164(to) ?: to)}", "Start a conversation", tint = o.brand, onClick = { onPickRecipient(Phone.e164(to) ?: to) })
                    }
                    val d = to.filter { it.isDigit() }
                    items(contacts.filter { to.isBlank() || it.name.contains(to, true) || (d.length >= 2 && Phone.digits(it.number).contains(d)) }.take(40), key = { it.key }) { c ->
                        Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).clickable { onPickRecipient(Phone.e164(c.number) ?: c.number) }.padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                            Avatar(c.name, c.number, 40.dp, c.photo)
                            Spacer(Modifier.width(12.dp))
                            Column { Text(c.name, color = o.ink, style = MaterialTheme.typography.titleSmall); Text(Phone.pretty(c.number), color = o.inkMuted, style = MaterialTheme.typography.bodySmall) }
                        }
                    }
                }
            }
            return@Column
        }
        // Messages
        Box(Modifier.weight(1f)) {
            when {
                messages == null && error == null -> Loading(Modifier.align(Alignment.Center))
                list.isEmpty() -> EmptyState(Icons.Rounded.WavingHand, if (error != null) "Couldn't load messages" else "Say hello",
                    error ?: "Messages are sent from ${fromNumber?.let { Phone.pretty(it) } ?: "your Otodial number"}.", Modifier.align(Alignment.Center))
                else -> LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp), verticalArrangement = Arrangement.spacedBy(4.dp)) {
                    var lastDay = ""
                    list.forEachIndexed { i, m ->
                        val day = Fmt.dayHeader(m.createdAt)
                        if (day != lastDay) { lastDay = day; item(key = "d$i$day") { Text(day, style = MaterialTheme.typography.labelSmall, color = o.inkMuted, modifier = Modifier.fillMaxWidth().padding(vertical = 10.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center) } }
                        item(key = m.id) { Bubble(m, onRetry) }
                    }
                }
            }
            if (error != null && list.isNotEmpty()) Pill(error, o.danger, o.dangerSoft, Modifier.align(Alignment.TopCenter).padding(top = 6.dp), Icons.Rounded.ErrorOutline)
        }
        // Composer
        Row(Modifier.fillMaxWidth().background(o.bg).navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.Bottom) {
            Row(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(26.dp)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(26.dp)).padding(horizontal = 18.dp, vertical = 14.dp)) {
                Box(Modifier.weight(1f)) {
                    if (text.isEmpty()) Text("Text from ${fromNumber?.let { Phone.pretty(it) } ?: "Otodial"}", color = o.inkMuted, style = MaterialTheme.typography.bodyLarge)
                    BasicTextField(text, { if (it.length <= 1600) text = it }, textStyle = MaterialTheme.typography.bodyLarge.copy(color = o.ink), cursorBrush = SolidColor(o.brand),
                        maxLines = 5, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth())
                }
                if (text.length > 140) Text("${text.length}", style = MaterialTheme.typography.labelSmall, color = o.inkMuted, modifier = Modifier.align(Alignment.Bottom).padding(start = 6.dp))
            }
            Spacer(Modifier.width(8.dp))
            val can = text.isNotBlank()
            Box(Modifier.size(52.dp).clip(Squircle).background(if (can) Brand.gradient else androidx.compose.ui.graphics.SolidColor(o.cardAlt))
                .clickable(enabled = can) { haptic(Haptic.CONFIRM); onSend(text.trim()); text = "" }, contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Rounded.Send, "Send", tint = if (can) Color.White else o.inkMuted)
            }
        }
    }
}

@Composable
private fun rememberSaveableText() = androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf("") }

@Composable
private fun Bubble(m: SmsMessage, onRetry: (SmsMessage) -> Unit) {
    val o = Oto.c
    val out = m.outbound
    val failed = m.status == "failed" || m.status == "undelivered"
    Column(Modifier.fillMaxWidth(), horizontalAlignment = if (out) Alignment.End else Alignment.Start) {
        val shape = if (out) RoundedCornerShape(22.dp, 22.dp, 6.dp, 22.dp) else RoundedCornerShape(22.dp, 22.dp, 22.dp, 6.dp)
        Box(Modifier.widthIn(max = 300.dp).clip(shape)
            .then(if (out && !failed) Modifier.background(Brand.gradient) else if (out) Modifier.background(o.dangerSoft) else Modifier.background(o.bubbleIn).border(1.dp, o.stroke, shape))
            .then(if (failed) Modifier.clickable { onRetry(m) } else Modifier)
            .padding(horizontal = 15.dp, vertical = 10.dp)) {
            Text(m.text, color = if (out && !failed) Color.White else o.ink, style = MaterialTheme.typography.bodyLarge)
        }
        val meta = when {
            failed -> (m.error?.let { "Not sent · $it" } ?: "Not sent") + " · Tap to retry"
            m.status == "sending" -> "Sending…"
            out && m.status == "delivered" -> "Delivered · ${Fmt.clock(m.createdAt)}"
            else -> Fmt.clock(m.createdAt)
        }
        Text(meta, style = MaterialTheme.typography.labelSmall, color = if (failed) o.danger else o.inkMuted, modifier = Modifier.padding(horizontal = 6.dp, vertical = 3.dp))
    }
}

package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.itemsIndexed
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.ui.unit.sp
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

/** Pure filter (unit-tested): matches name, digits of the number, or message preview. */
fun filterThreads(threads: List<SmsThread>?, q: String, nameFor: (String) -> String?): List<SmsThread> {
    val all = threads.orEmpty()
    if (q.isBlank()) return all
    val digits = q.filter { it.isDigit() }
    return all.filter { t ->
        (nameFor(t.phone) ?: "").contains(q, true) || (digits.isNotEmpty() && Phone.digits(t.phone).contains(digits)) || t.lastMessage.contains(q, true)
    }
}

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
    val list = remember(threads, q) { filterThreads(threads, q, nameFor) }
    Box(Modifier.fillMaxSize().background(o.bg)) {
        Column(Modifier.fillMaxSize()) {
            Column(Modifier.statusBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 16.dp, top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text("Inbox", style = MaterialTheme.typography.headlineLarge, color = o.ink)
                        threads?.sumOf { it.unread }?.takeIf { it > 0 }?.let { Text("$it unread", style = MaterialTheme.typography.bodyMedium, color = o.brand) }
                    }
                    Box(Modifier.clip(Squircle).clickable(onClick = onProfile)) { MeAvatar(avatarName, 44.dp) }
                }
                SearchPill(q, { q = it }, "Search messages", Modifier.padding(horizontal = 16.dp, vertical = 8.dp))
                LocalDialerUsage.current?.takeIf { it.fairUse }?.let { u ->
                    val nav = LocalBillingNav.current
                    Text(if (u.smsIncluded > 0) u.smsRemaining.toString() + " of " + u.smsIncluded + " SMS segments left · then " + com.otodial.app.data.DialerParse.usd(u.smsRate) + "/segment"
                        else "SMS " + com.otodial.app.data.DialerParse.usd(u.smsRate) + " per segment · wallet " + com.otodial.app.data.DialerParse.usd(u.walletUsd),
                        style = MaterialTheme.typography.bodySmall, color = o.inkMuted,
                        modifier = Modifier.fillMaxWidth().clickable { nav.openBilling() }.padding(horizontal = 22.dp, vertical = 4.dp))
                }
            }
            PullToRefreshBox(refreshing, onRefresh = { scope.launch { refreshing = true; try { onRefresh() } finally { refreshing = false } } }, modifier = Modifier.weight(1f).fillMaxWidth()) {
                LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(top = 4.dp, bottom = bottomPadding + 76.dp)) {
                    when {
                        threads == null -> item(key = "loading") { Loading() }
                        list.isEmpty() -> item(key = "empty") {
                            EmptyState(Icons.Rounded.MarkChatUnread, if (q.isBlank()) "No conversations yet" else "No matches",
                                if (!smsEnabled) "Texting needs an active Otodial number." else if (q.isBlank()) "Texts you send and receive on your Otodial number show up here." else "Try a different search.")
                        }
                        else -> itemsIndexed(list, key = { _, t -> t.id }, contentType = { _, _ -> "thread" }) { i, t ->
                            ThreadRow(t, nameFor(t.phone), photoFor(t.phone), onOpen)
                            if (i < list.lastIndex) OtoDivider(start = 78.dp)
                        }
                    }
                }
            }
        }
        if (smsEnabled) ExtendedFloatingActionButton(onClick = onNew, containerColor = o.brand, contentColor = o.onBrand, shape = RoundedCornerShape(18.dp),
            modifier = Modifier.align(Alignment.BottomEnd).padding(end = 18.dp, bottom = 18.dp)) {
            Icon(Icons.Rounded.Edit, null, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Text("New message", style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
private fun ThreadRow(t: SmsThread, name: String?, photo: String?, onOpen: (SmsThread) -> Unit) {
    val o = Oto.c
    val unread = t.unread > 0
    Row(Modifier.fillMaxWidth().clickable { onOpen(t) }.padding(start = 16.dp, end = 18.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(name, t.phone, 48.dp, photo)
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(name ?: Phone.pretty(t.phone), style = MaterialTheme.typography.titleMedium.copy(fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium),
                    color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                Spacer(Modifier.width(8.dp))
                Text(Fmt.relative(t.updatedAt), style = MaterialTheme.typography.bodySmall, color = if (unread) o.brand else o.inkMuted)
            }
            Spacer(Modifier.height(2.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(t.lastMessage.ifBlank { "No messages yet" }, style = MaterialTheme.typography.bodyMedium, color = if (unread) o.ink else o.inkMuted,
                    fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                if (unread) Box(Modifier.padding(start = 10.dp).size(10.dp).clip(CircleShape).background(o.brand))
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
    // Rows (day headers + bubbles) are built once per message list, not on every recomposition of the LazyColumn.
    val rows = remember(messages) { buildThreadRows(list) }
    var shownOnce by remember(phone) { mutableStateOf(false) }
    // Scroll to the newest *row* (the old code used the message index, which ignores day headers, so it landed short of the end).
    LaunchedEffect(rows.size) {
        if (rows.isEmpty()) return@LaunchedEffect
        if (!shownOnce) { listState.scrollToItem(rows.lastIndex); shownOnce = true } else listState.animateScrollToItem(rows.lastIndex)
    }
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
                else -> LazyColumn(Modifier.fillMaxSize(), state = listState, contentPadding = PaddingValues(horizontal = 14.dp, vertical = 10.dp)) {
                    items(rows, key = { it.key }, contentType = { if (it is ThreadRow2.Day) "day" else "msg" }) { r ->
                        when (r) {
                            is ThreadRow2.Day -> Text(r.label, style = MaterialTheme.typography.labelMedium, color = o.inkMuted, modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                            is ThreadRow2.Msg -> Bubble(r.m, r.showMeta, r.gapAbove, onRetry)
                        }
                    }
                }
            }
            if (error != null && list.isNotEmpty()) Pill(error, o.danger, o.dangerSoft, Modifier.align(Alignment.TopCenter).padding(top = 6.dp), Icons.Rounded.ErrorOutline)
        }
        // Composer
        Column(Modifier.fillMaxWidth().background(o.bg).navigationBarsPadding().padding(vertical = 4.dp)) {
        if (text.isNotEmpty()) SmsCounter(text.trim())
        Row(Modifier.fillMaxWidth().padding(horizontal = 12.dp, vertical = 4.dp), verticalAlignment = Alignment.Bottom) {
            Row(Modifier.weight(1f).heightIn(min = 52.dp).clip(RoundedCornerShape(26.dp)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(26.dp)).padding(horizontal = 18.dp, vertical = 14.dp)) {
                Box(Modifier.weight(1f)) {
                    if (text.isEmpty()) Text("Text from ${fromNumber?.let { Phone.pretty(it) } ?: "Otodial"}", color = o.inkMuted, style = MaterialTheme.typography.bodyLarge)
                    BasicTextField(text, { if (it.length <= 1600) text = it }, textStyle = MaterialTheme.typography.bodyLarge.copy(color = o.ink), cursorBrush = SolidColor(o.brand),
                        maxLines = 5, keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences), modifier = Modifier.fillMaxWidth())
                }
            }
            Spacer(Modifier.width(8.dp))
            val can = text.isNotBlank()
            Box(Modifier.size(52.dp).clip(CircleShape).background(if (can) o.brand else o.cardAlt)
                .clickable(enabled = can) { haptic(Haptic.CONFIRM); onSend(text.trim()); text = "" }, contentAlignment = Alignment.Center) {
                Icon(Icons.AutoMirrored.Rounded.Send, "Send", tint = if (can) Color.White else o.inkMuted)
            }
        }
        }
    }
}

@Composable
private fun rememberSaveableText() = androidx.compose.runtime.saveable.rememberSaveable { mutableStateOf("") }

sealed class ThreadRow2(val key: String) {
    class Day(val label: String, k: String) : ThreadRow2(k)
    class Msg(val m: SmsMessage, val showMeta: Boolean, val gapAbove: Boolean) : ThreadRow2(m.id)
}

/** Day headers + bubbles; the time/status line shows under the last bubble of a run (or any failed/sending one). */
fun buildThreadRows(list: List<SmsMessage>): List<ThreadRow2> {
    val out = ArrayList<ThreadRow2>(list.size + 8)
    var lastDay = ""
    list.forEachIndexed { i, m ->
        val day = Fmt.dayHeader(m.createdAt)
        if (day != lastDay) { lastDay = day; out.add(ThreadRow2.Day(day, "d$day")) }
        val next = list.getOrNull(i + 1)
        val prev = list.getOrNull(i - 1)
        val endOfRun = next == null || next.outbound != m.outbound || next.createdAt - m.createdAt > 5 * 60_000 || Fmt.dayHeader(next.createdAt) != day
        val newRun = prev == null || prev.outbound != m.outbound || m.createdAt - prev.createdAt > 5 * 60_000
        out.add(ThreadRow2.Msg(m, endOfRun || m.status in setOf("failed", "undelivered", "sending"), !newRun))
    }
    return out
}

@Composable
private fun Bubble(m: SmsMessage, showMeta: Boolean, tight: Boolean, onRetry: (SmsMessage) -> Unit) {
    val o = Oto.c
    val out = m.outbound
    val failed = m.status == "failed" || m.status == "undelivered"
    Column(Modifier.fillMaxWidth().padding(top = if (tight) 2.dp else 8.dp), horizontalAlignment = if (out) Alignment.End else Alignment.Start) {
        val shape = RoundedCornerShape(20.dp)
        Box(Modifier.widthIn(max = 300.dp).clip(shape)
            .background(when { failed -> o.dangerSoft; out -> o.brand; else -> o.key })
            .then(if (failed) Modifier.clickable { onRetry(m) } else Modifier)
            .padding(horizontal = 14.dp, vertical = 9.dp)) {
            Text(m.text, color = when { failed -> o.ink; out -> Color.White; else -> o.ink }, style = MaterialTheme.typography.bodyLarge)
        }
        if (showMeta) {
            val meta = when {
                failed -> (m.error?.let { "Not sent · " + com.otodial.app.data.BillingPrivacy.clean(it) } ?: "Not sent") + " · Tap to retry"
                m.status == "sending" -> "Sending…"
                out && m.status == "delivered" -> "Delivered · ${Fmt.clock(m.createdAt)}" + com.otodial.app.data.SmsSegments.info(m.text).segments.let { n -> if (n > 1) " · $n segments" else "" }
                else -> Fmt.clock(m.createdAt)
            }
            Text(meta, style = MaterialTheme.typography.labelSmall.copy(letterSpacing = 0.2.sp), color = if (failed) o.danger else o.inkMuted,
                textAlign = if (out) androidx.compose.ui.text.style.TextAlign.End else androidx.compose.ui.text.style.TextAlign.Start, modifier = Modifier.widthIn(max = 300.dp).padding(horizontal = 6.dp, vertical = 3.dp))
        }
    }
}

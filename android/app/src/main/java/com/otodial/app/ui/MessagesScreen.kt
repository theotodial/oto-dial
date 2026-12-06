package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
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
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.Phone
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun ThreadsScreen(vm: AppViewModel, onOpen: (String) -> Unit, onNew: () -> Unit) {
    val threads by vm.threads.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            ScreenTitle("Messages")
            PullToRefreshBox(refreshing, onRefresh = { scope.launch { refreshing = true; vm.loadThreads(); refreshing = false } }, modifier = Modifier.fillMaxSize()) {
                when {
                    threads == null -> LoadingList()
                    threads!!.isEmpty() -> LazyColumn(Modifier.fillMaxSize()) { item {
                        EmptyState(Icons.Rounded.Forum, "No conversations yet", "Text anyone in the US & Canada from your Otodial number.",
                            modifier = Modifier.padding(top = 48.dp), action = { GradientButton("New message", onNew, icon = Icons.Rounded.Edit, modifier = Modifier.width(220.dp)) })
                    } }
                    else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 96.dp, top = 4.dp)) {
                        items(threads!!, key = { it.id }) { t ->
                            val name = remember(t.phone, contacts) { vm.nameFor(t.phone) }
                            val photo = remember(t.phone, contacts) { vm.contactFor(t.phone)?.photo }
                            val unread = t.unread > 0
                            Row(Modifier.animateItem().fillMaxWidth().clickable { onOpen(t.phone) }.padding(horizontal = 20.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
                                Avatar(name, t.phone, 50.dp, photo)
                                Spacer(Modifier.width(14.dp))
                                Column(Modifier.weight(1f)) {
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(name ?: Phone.pretty(t.phone), style = MaterialTheme.typography.titleMedium, fontWeight = if (unread) FontWeight.Bold else FontWeight.Medium,
                                            maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
                                        Text(Fmt.relative(t.updatedAt), style = MaterialTheme.typography.labelMedium,
                                            color = if (unread) MaterialTheme.colorScheme.primary else MaterialTheme.colorScheme.onSurfaceVariant)
                                    }
                                    Spacer(Modifier.height(2.dp))
                                    Row(verticalAlignment = Alignment.CenterVertically) {
                                        Text(t.lastMessage.ifBlank { "—" }, style = MaterialTheme.typography.bodyMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                                            color = if (unread) MaterialTheme.colorScheme.onSurface else MaterialTheme.colorScheme.onSurfaceVariant,
                                            fontWeight = if (unread) FontWeight.Medium else FontWeight.Normal, modifier = Modifier.weight(1f))
                                        if (unread) Box(Modifier.padding(start = 8.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary).padding(horizontal = 7.dp, vertical = 1.dp)) {
                                            Text("${t.unread}", color = MaterialTheme.colorScheme.onPrimary, fontSize = 11.sp, fontWeight = FontWeight.Bold)
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        ExtendedFloatingActionButton(onClick = onNew, icon = { Icon(Icons.Rounded.Edit, null) }, text = { Text("New message") },
            containerColor = MaterialTheme.colorScheme.primary, contentColor = MaterialTheme.colorScheme.onPrimary, shape = RoundedCornerShape(20.dp),
            modifier = Modifier.align(Alignment.BottomEnd).padding(20.dp))
    }
}

@Composable
fun ThreadScreen(vm: AppViewModel, phone: String?, onBack: () -> Unit, onCall: (String) -> Unit, onOpenContact: (String) -> Unit) {
    var to by rememberSaveable { mutableStateOf(phone ?: "") }
    val isNew = phone == null
    var started by rememberSaveable { mutableStateOf(!isNew) }
    val messages by vm.messages.collectAsState()
    val contacts by vm.contacts.collectAsState()
    var text by rememberSaveable { mutableStateOf("") }
    val listState = rememberLazyListState()
    val haptic = rememberHaptic()

    LaunchedEffect(phone) { if (phone != null) vm.openThread(phone) }
    DisposableEffect(Unit) { onDispose { vm.closeThread() } }
    LaunchedEffect(messages?.size) { val n = messages?.size ?: 0; if (n > 0) listState.animateScrollToItem(n - 1) }

    val name = remember(to, contacts) { vm.nameFor(to) }
    Column(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background).statusBarsPadding().imePadding()) {
        // Header
        Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") }
            if (started) {
                Row(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).clickable { onOpenContact(to) }.padding(6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(name, to, 38.dp, vm.contactFor(to)?.photo)
                    Spacer(Modifier.width(12.dp))
                    Column {
                        Text(name ?: Phone.pretty(to), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        if (name != null) Text(Phone.pretty(to), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
                IconButton(onClick = { onCall(to) }) { Icon(Icons.Rounded.Call, "Call", tint = MaterialTheme.colorScheme.primary) }
            } else Text("New message", style = MaterialTheme.typography.titleLarge, modifier = Modifier.weight(1f).padding(start = 8.dp))
        }
        if (!started) {
            OutlinedTextField(to, { to = it }, label = { Text("To") }, placeholder = { Text("Name or (555) 123-4567") }, singleLine = true,
                shape = RoundedCornerShape(16.dp), modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Text))
            val sugg = remember(to, contacts) {
                if (to.isBlank()) contacts.orEmpty().take(12) else contacts.orEmpty().filter { it.name.contains(to, true) || Phone.digits(it.number).contains(Phone.digits(to).ifEmpty { "~" }) }.take(12)
            }
            LazyColumn(Modifier.weight(1f)) {
                if (Phone.valid(to)) item {
                    ListItem(headlineContent = { Text("Send to ${Phone.pretty(to)}") }, leadingContent = { Icon(Icons.Rounded.Sms, null, tint = MaterialTheme.colorScheme.primary) },
                        modifier = Modifier.clickable { to = Phone.e164(to) ?: to; started = true; vm.openThread(to) })
                }
                items(sugg, key = { it.key }) { c ->
                    ListItem(headlineContent = { Text(c.name) }, supportingContent = { Text(Phone.pretty(c.number)) }, leadingContent = { Avatar(c.name, c.number, 40.dp, c.photo) },
                        modifier = Modifier.clickable { to = Phone.e164(c.number) ?: c.number; started = true; vm.openThread(to) })
                }
            }
        } else {
            Box(Modifier.weight(1f)) {
                when {
                    messages == null -> Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) { CircularProgressIndicator() }
                    messages!!.isEmpty() -> EmptyState(Icons.Rounded.ChatBubbleOutline, "Say hello", "Messages to ${name ?: Phone.pretty(to)} are sent from your Otodial number.", Modifier.align(Alignment.Center))
                    else -> LazyColumn(state = listState, modifier = Modifier.fillMaxSize(), contentPadding = PaddingValues(horizontal = 12.dp, vertical = 8.dp)) {
                        val list = messages!!
                        list.forEachIndexed { i, m ->
                            val prev = list.getOrNull(i - 1)
                            if (prev == null || Fmt.dayHeader(prev.createdAt) != Fmt.dayHeader(m.createdAt)) item(key = "d${m.id}") {
                                Text(Fmt.dayHeader(m.createdAt), style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant,
                                    modifier = Modifier.fillMaxWidth().padding(vertical = 12.dp), textAlign = androidx.compose.ui.text.style.TextAlign.Center)
                            }
                            item(key = m.id) {
                                val next = list.getOrNull(i + 1)
                                val tail = next == null || next.outbound != m.outbound
                                Bubble(m.text, m.outbound, tail, if (tail) "${Fmt.clock(m.createdAt)}${if (m.outbound) " · " + statusLabel(m.status) else ""}" else null,
                                    failed = m.status == "failed", modifier = Modifier.animateItem())
                            }
                        }
                    }
                }
            }
            // Composer
            Row(Modifier.fillMaxWidth().navigationBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.Bottom) {
                TextField(text, { text = it }, placeholder = { Text("Text message") }, maxLines = 5,
                    shape = RoundedCornerShape(26.dp), modifier = Modifier.weight(1f),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Sentences),
                    colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                        focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh))
                Spacer(Modifier.width(8.dp))
                val can = text.isNotBlank()
                Box(Modifier.size(52.dp).clip(CircleShape).background(if (can) Brand.gradient else androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.surfaceContainerHighest))
                    .clickable(enabled = can) { haptic(Haptic.CONFIRM); vm.sendSms(to, text.trim()); text = "" }, contentAlignment = Alignment.Center) {
                    Icon(Icons.AutoMirrored.Rounded.Send, "Send", tint = if (can) Color.White else MaterialTheme.colorScheme.onSurfaceVariant)
                }
            }
        }
    }
}

private fun statusLabel(s: String) = when (s.lowercase()) {
    "sending", "queued", "accepted" -> "Sending"; "failed", "undelivered" -> "Not delivered"; "delivered" -> "Delivered"; else -> "Sent"
}

@Composable
private fun Bubble(text: String, out: Boolean, tail: Boolean, meta: String?, failed: Boolean, modifier: Modifier = Modifier) {
    val shape = RoundedCornerShape(22.dp, 22.dp, if (out && tail) 6.dp else 22.dp, if (!out && tail) 6.dp else 22.dp)
    Column(modifier.fillMaxWidth().padding(top = 2.dp, bottom = if (tail) 8.dp else 1.dp), horizontalAlignment = if (out) Alignment.End else Alignment.Start) {
        Box(Modifier.widthIn(max = 300.dp).clip(shape)
            .background(if (out) Brand.gradient else androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.surfaceContainerHigh))
            .padding(horizontal = 15.dp, vertical = 10.dp)) {
            Text(text, color = if (out) Color.White else MaterialTheme.colorScheme.onSurface, style = MaterialTheme.typography.bodyLarge)
        }
        if (meta != null) Text(meta, style = MaterialTheme.typography.labelSmall, color = if (failed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurfaceVariant,
            modifier = Modifier.padding(horizontal = 8.dp, vertical = 3.dp))
    }
}

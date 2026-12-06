package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.animation.core.animateFloat
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.CallMade
import androidx.compose.material.icons.automirrored.rounded.CallMissed
import androidx.compose.material.icons.automirrored.rounded.CallReceived
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.CallItem
import com.otodial.app.data.Phone
import kotlinx.coroutines.launch

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun RecentsScreen(vm: AppViewModel, onCall: (String) -> Unit, onMessage: (String) -> Unit, onOpenContact: (String) -> Unit) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    val scope = rememberCoroutineScope()
    val recents by vm.recents.collectAsState()
    val contacts by vm.contacts.collectAsState()
    var filter by rememberSaveable { mutableStateOf("all") }
    var expanded by rememberSaveable { mutableStateOf<String?>(null) }
    var refreshing by remember { mutableStateOf(false) }

    val list = remember(recents, filter) {
        recents.orEmpty().filter {
            when (filter) { "missed" -> it.missed; "in" -> it.direction == "inbound" && !it.missed; "out" -> it.direction == "outbound"; else -> true }
        }
    }

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        ScreenTitle("Recents")
        Row(Modifier.fillMaxWidth().padding(horizontal = 20.dp, vertical = 4.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            listOf("all" to "All", "missed" to "Missed", "in" to "Incoming", "out" to "Outgoing").forEach { (k, l) ->
                FilterChip(selected = filter == k, onClick = { haptic(Haptic.TICK); filter = k }, label = { Text(l) },
                    shape = RoundedCornerShape(50), colors = FilterChipDefaults.filterChipColors(
                        selectedContainerColor = MaterialTheme.colorScheme.primary, selectedLabelColor = MaterialTheme.colorScheme.onPrimary),
                    border = if (filter == k) null else FilterChipDefaults.filterChipBorder(true, false, borderColor = MaterialTheme.colorScheme.outlineVariant))
            }
        }
        PullToRefreshBox(isRefreshing = refreshing, onRefresh = { scope.launch { refreshing = true; vm.loadRecents(); refreshing = false } }, modifier = Modifier.fillMaxSize()) {
            when {
                recents == null -> LoadingList()
                list.isEmpty() -> LazyColumn(Modifier.fillMaxSize()) { item {
                    EmptyState(
                        if (filter == "missed") Icons.Rounded.CheckCircle else Icons.Rounded.History,
                        if (filter == "missed") "No missed calls" else "No calls yet",
                        if (filter == "missed") "You're all caught up. Missed calls will show up here." else "Calls you make and receive with Otodial will appear here.",
                        modifier = Modifier.padding(top = 48.dp),
                    )
                } }
                else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
                    var lastGroup = ""
                    list.forEach { item ->
                        val g = Fmt.group(item.createdAt)
                        if (g != lastGroup) { lastGroup = g; item(key = "h$g") { SectionLabel(g) } }
                        item(key = item.id) {
                            val name = remember(item.number, contacts) { vm.nameFor(item.number) }
                            val c = remember(item.number, contacts) { vm.contactFor(item.number) }
                            RecentRow(item, name, c?.photo, expanded == item.id,
                                onToggle = { haptic(Haptic.TICK); expanded = if (expanded == item.id) null else item.id },
                                onCall = { onCall(item.number) },
                                actions = listOf(
                                    Triple(Icons.Rounded.Call, "Call") { onCall(item.number) },
                                    Triple(Icons.Rounded.Sms, "Message") { onMessage(item.number) },
                                    if (name == null) Triple(Icons.Rounded.PersonAddAlt1, "Save") { ctx.saveToPhoneContacts(item.number) }
                                    else Triple(Icons.Rounded.Person, "Contact") { onOpenContact(item.number) },
                                    Triple(Icons.Rounded.ContentCopy, "Copy") { ctx.copyToClipboard("Number", item.number); vm.emitToast("Number copied") },
                                    Triple(Icons.Rounded.DeleteOutline, "Delete") { vm.deleteCall(item.id); expanded = null },
                                ),
                                modifier = Modifier.animateItem())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun RecentRow(item: CallItem, name: String?, photo: String?, expanded: Boolean, onToggle: () -> Unit, onCall: () -> Unit,
                      actions: List<Triple<ImageVector, String, () -> Unit>>, modifier: Modifier = Modifier) {
    val scheme = MaterialTheme.colorScheme
    val (icon, tint, label) = when {
        item.missed -> Triple(Icons.AutoMirrored.Rounded.CallMissed, scheme.error, "Missed")
        item.direction == "inbound" -> Triple(Icons.AutoMirrored.Rounded.CallReceived, Brand.Emerald500, "Incoming")
        item.failed -> Triple(Icons.AutoMirrored.Rounded.CallMade, scheme.onSurfaceVariant, "Not connected")
        else -> Triple(Icons.AutoMirrored.Rounded.CallMade, scheme.primary, "Outgoing")
    }
    val bg by androidx.compose.animation.animateColorAsState(if (expanded) scheme.surfaceContainerHigh else Color.Transparent, label = "bg")
    Column(modifier.padding(horizontal = 10.dp).clip(RoundedCornerShape(22.dp)).background(bg)) {
        Row(Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(horizontal = 14.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            Avatar(name, item.number, 46.dp, photo)
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(name ?: Phone.pretty(item.number), style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis,
                    color = if (item.missed) scheme.error else scheme.onSurface, fontWeight = if (item.missed) FontWeight.SemiBold else FontWeight.Medium)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(icon, null, tint = tint, modifier = Modifier.size(15.dp))
                    Spacer(Modifier.width(5.dp))
                    val extra = listOfNotNull(label, Fmt.duration(item.durationSec).ifEmpty { null }, Fmt.relative(item.createdAt).ifEmpty { null }).joinToString(" · ")
                    Text(extra, style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, maxLines = 1)
                }
            }
            IconButton(onClick = onCall) { Icon(Icons.Rounded.Call, "Call back", tint = scheme.primary) }
        }
        AnimatedVisibility(expanded, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            Column {
                if (name != null) Text(Phone.pretty(item.number), style = MaterialTheme.typography.bodyMedium, color = scheme.onSurfaceVariant, modifier = Modifier.padding(start = 74.dp, bottom = 6.dp))
                Row(Modifier.fillMaxWidth().padding(start = 8.dp, end = 8.dp, bottom = 12.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                    actions.forEach { (ic, l, f) ->
                        Column(Modifier.clip(RoundedCornerShape(14.dp)).clickable(onClick = f).padding(horizontal = 8.dp, vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                            Box(Modifier.size(42.dp).clip(CircleShape).background(scheme.primary.copy(alpha = 0.10f)), contentAlignment = Alignment.Center) {
                                Icon(ic, l, tint = if (l == "Delete") scheme.error else scheme.primary, modifier = Modifier.size(20.dp))
                            }
                            Spacer(Modifier.height(4.dp)); Text(l, style = MaterialTheme.typography.labelMedium, color = scheme.onSurfaceVariant)
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun LoadingList() {
    val t = androidx.compose.animation.core.rememberInfiniteTransition(label = "sk")
    val a by t.animateFloat(0.35f, 0.75f, androidx.compose.animation.core.infiniteRepeatable(androidx.compose.animation.core.tween(800), androidx.compose.animation.core.RepeatMode.Reverse), label = "a")
    val c = MaterialTheme.colorScheme.onSurface.copy(alpha = 0.08f * a / 0.5f)
    Column(Modifier.fillMaxWidth().padding(top = 12.dp)) {
        repeat(7) {
            Row(Modifier.padding(horizontal = 24.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(46.dp).clip(CircleShape).background(c))
                Spacer(Modifier.width(14.dp))
                Column { Box(Modifier.width(150.dp).height(14.dp).clip(RoundedCornerShape(7.dp)).background(c)); Spacer(Modifier.height(8.dp))
                    Box(Modifier.width(96.dp).height(11.dp).clip(RoundedCornerShape(6.dp)).background(c)) }
            }
        }
    }
}

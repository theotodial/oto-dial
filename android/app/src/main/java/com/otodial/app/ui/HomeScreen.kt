package com.otodial.app.ui

import androidx.compose.material.icons.rounded.Description
import androidx.compose.ui.platform.LocalContext
import com.otodial.app.data.RecordingStore
import com.otodial.app.data.RecordingSync
import kotlinx.coroutines.launch
import androidx.compose.runtime.getValue
import androidx.compose.runtime.setValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.animation.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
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
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.otodial.app.data.Account
import com.otodial.app.data.CallItem
import com.otodial.app.data.Phone

data class LineState(
    val registration: String,
    val callerId: String?,
    val numbers: List<String>,
    val account: Account?,
    val userName: String?,
    val offline: Boolean = false,
) {
    val number get() = callerId ?: numbers.firstOrNull()
    val live get() = registration == "registered"
}

fun lineStatus(reg: String): Pair<String, Int> = when (reg) {
    "registered" -> "Line live" to 0
    "connecting", "idle" -> "Connecting…" to 1
    "signed_out" -> "Signed out" to 2
    else -> "Line offline" to 2
}

/** Otodial's signature object: your number as a living card (status, credits, quick actions). */
@Composable
fun LineCard(line: LineState, onCall: () -> Unit, onText: () -> Unit, onShare: () -> Unit, onReconnect: () -> Unit, onGetNumber: () -> Unit, modifier: Modifier = Modifier) {
    val (label, level) = lineStatus(line.registration)
    val dot = when (level) { 0 -> Color(0xFF7CF5C4); 1 -> Color(0xFFFFD27A); else -> Color(0xFFFF9AA8) }
    Box(modifier.fillMaxWidth().clip(RoundedCornerShape(30.dp)).background(Brand.gradient)) {
        Canvas(Modifier.matchParentSize()) {
            for (i in 0..6) drawCircle(Color.White.copy(alpha = 0.055f), radius = size.height * (0.3f + i * 0.2f), center = Offset(size.width * 0.95f, 0f), style = Stroke(1.3f))
        }
        Column(Modifier.padding(start = 22.dp, end = 22.dp, top = 18.dp, bottom = 16.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Row(Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.14f)).clickable(enabled = level != 0, onClick = onReconnect)
                    .padding(start = 4.dp, end = 12.dp, top = 2.dp, bottom = 2.dp), verticalAlignment = Alignment.CenterVertically) {
                    StatusDot(dot, 6.dp, pulse = level == 0)
                    Text(if (level == 2) "$label · Tap to retry" else label, color = Color.White, style = MaterialTheme.typography.labelMedium)
                }
                Spacer(Modifier.weight(1f))
                val usage = LocalDialerUsage.current
                if (usage?.fairUse == true || line.account?.active == true) {
                    Text("Unlimited calling", color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelMedium)
                }
            }
            Spacer(Modifier.height(18.dp))
            if (line.number != null) {
                Text(Phone.pretty(line.number), color = Color.White, style = MaterialTheme.typography.displaySmall.copy(fontWeight = FontWeight.Light))
                Text((LocalDialerUsage.current?.takeIf { it.fairUse }?.planName ?: line.account?.planName)?.let { com.otodial.app.data.PlanKeys.display(it.removeSuffix(" Plan")) + " plan · your Otodial line" } ?: "Your Otodial line", color = Color.White.copy(alpha = 0.75f), style = MaterialTheme.typography.bodySmall)
            } else {
                Text("No number yet", color = Color.White, style = MaterialTheme.typography.headlineSmall)
                Text("Get an Otodial number to start calling", color = Color.White.copy(alpha = 0.78f), style = MaterialTheme.typography.bodySmall)
            }
            Spacer(Modifier.height(16.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (line.number != null) {
                    CardAction(Icons.Rounded.Call, "Call", onCall, Modifier.weight(1f))
                    CardAction(Icons.AutoMirrored.Rounded.Chat, "Text", onText, Modifier.weight(1f))
                    CardAction(Icons.Rounded.IosShare, "Share", onShare, Modifier.weight(1f))
                } else CardAction(Icons.Rounded.AddCircle, "Get a number", onGetNumber, Modifier.weight(1f))
            }
        }
    }
}

@Composable
private fun CardAction(icon: ImageVector, label: String, onClick: () -> Unit, modifier: Modifier) {
    Row(modifier.height(42.dp).clip(RoundedCornerShape(14.dp)).background(Color.White.copy(alpha = 0.16f)).clickable(onClick = onClick),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = Color.White, modifier = Modifier.size(17.dp))
        Spacer(Modifier.width(7.dp))
        Text(label, color = Color.White, style = MaterialTheme.typography.labelLarge)
    }
}

enum class CallFilter(val label: String) { ALL("All"), MISSED("Missed"), RECORDED("Recorded"), IN("In"), OUT("Out") }

data class RecentActions(
    val onCall: (String) -> Unit, val onMessage: (String) -> Unit, val onSave: (String) -> Unit, val onCopy: (String) -> Unit,
    val onDelete: (String) -> Unit, val onOpen: (String) -> Unit,
    val onOpenRecordings: () -> Unit = {}, val onOpenTranscripts: () -> Unit = {},
)

@Composable
fun HomeScreen(
    line: LineState, recents: List<CallItem>?, nameFor: (String) -> String?, photoFor: (String) -> String?,
    actions: RecentActions, onProfile: () -> Unit, avatarName: String?, onLineCall: () -> Unit, onLineText: () -> Unit,
    onShare: () -> Unit, onReconnect: () -> Unit, onGetNumber: () -> Unit, bottomPadding: androidx.compose.ui.unit.Dp,
) {
    val o = Oto.c
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var filter by remember { mutableStateOf(CallFilter.ALL) }
    var expanded by remember { mutableStateOf<String?>(null) }
    var menuOpen by remember { mutableStateOf(false) }
    var localRecIds by remember { mutableStateOf<Set<String>>(emptySet()) }
    LaunchedEffect(recents?.size) {
        localRecIds = RecordingStore(ctx).loadAll().map { it.callId }.toSet()
    }
    val list = remember(recents, filter, localRecIds) {
        recents.orEmpty().filter {
            when (filter) {
                CallFilter.ALL -> true
                CallFilter.MISSED -> it.missed
                CallFilter.RECORDED -> it.hasRecording || it.recordingDelivered || localRecIds.contains(it.id) || it.hasTranscript
                CallFilter.IN -> it.direction == "inbound" && !it.missed
                CallFilter.OUT -> it.direction == "outbound"
            }
        }
    }
    LazyColumn(Modifier.fillMaxSize().background(o.bg), contentPadding = PaddingValues(bottom = bottomPadding)) {
        item {
            Column(Modifier.statusBarsPadding()) {
                Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 16.dp, top = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(greeting(), style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                        Text(avatarName?.substringBefore(' ')?.takeIf { it.isNotBlank() } ?: "Otodial", style = MaterialTheme.typography.headlineMedium, color = o.ink,
                            maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    Box(Modifier.clip(Squircle).clickable(onClick = onProfile)) { MeAvatar(avatarName, 44.dp) }
                }
                if (line.offline) Pill("You're offline · showing saved data", o.warn, o.warn.copy(alpha = 0.12f), Modifier.padding(start = 22.dp, top = 10.dp), Icons.Rounded.CloudOff)
                LineCard(line, onLineCall, onLineText, onShare, onReconnect, onGetNumber, Modifier.padding(horizontal = 16.dp, vertical = 14.dp))
                LocalDialerUsage.current?.takeIf { it.fairUse }?.let { usage ->
                    val nav = LocalBillingNav.current
                    DialerUsageCard(usage, onTopUp = nav.openWallet, modifier = Modifier.padding(start = 16.dp, end = 16.dp, bottom = 8.dp), onOpen = nav.openBilling)
                }
                Row(Modifier.fillMaxWidth().padding(start = 22.dp, end = 12.dp, top = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Activity", style = MaterialTheme.typography.titleLarge, color = o.ink, modifier = Modifier.weight(1f))
                    val missed = recents.orEmpty().count { it.missed }
                    if (missed > 0) Pill("$missed missed", o.danger, o.dangerSoft)
                    Box {
                        IconButton(onClick = { menuOpen = true }) {
                            Icon(Icons.Rounded.MoreVert, contentDescription = "Call history menu", tint = o.inkSoft)
                        }
                        DropdownMenu(expanded = menuOpen, onDismissRequest = { menuOpen = false }) {
                            DropdownMenuItem(
                                text = { Text("Call recordings") },
                                leadingIcon = { Icon(Icons.Rounded.GraphicEq, null) },
                                onClick = { menuOpen = false; actions.onOpenRecordings() }
                            )
                            DropdownMenuItem(
                                text = { Text("Call transcripts") },
                                leadingIcon = { Icon(Icons.Rounded.Description, null) },
                                onClick = { menuOpen = false; actions.onOpenTranscripts() }
                            )
                            DropdownMenuItem(
                                text = { Text("Sync recordings") },
                                leadingIcon = { Icon(Icons.Rounded.Sync, null) },
                                onClick = {
                                    menuOpen = false
                                    scope.launch {
                                        runCatching { RecordingSync(ctx).syncPending() }
                                        localRecIds = RecordingStore(ctx).loadAll().map { it.callId }.toSet()
                                    }
                                }
                            )
                        }
                    }
                }
                Segmented(CallFilter.entries.map { it to it.label }, filter, { filter = it; expanded = null }, Modifier.padding(horizontal = 16.dp, vertical = 12.dp))
            }
        }
        when {
            recents == null -> item { Loading() }
            list.isEmpty() -> item {
                EmptyState(Icons.Rounded.GraphicEq, if (filter == CallFilter.ALL) "Quiet line, for now" else "Nothing here",
                    if (filter == CallFilter.ALL) "Calls you make and receive will appear here. Open the Dialer tab to place your first call." else "No ${filter.label.lowercase()} calls yet.")
            }
            else -> {
                val groups = list.groupBy { Fmt.group(it.createdAt) }
                groups.forEach { (g, items) ->
                    item(key = "h$g") { SectionLabel(g, Modifier.padding(horizontal = 16.dp)) }
                    item(key = "g$g") {
                        OtoCard(Modifier.padding(horizontal = 16.dp)) {
                            items.forEachIndexed { i, c ->
                                RecentRow(c, nameFor(c.number), photoFor(c.number), localRecIds.contains(c.id), expanded == c.id, { expanded = if (expanded == c.id) null else c.id }, actions)
                                if (i < items.lastIndex) OtoDivider()
                            }
                        }
                    }
                }
            }
        }
    }
}

private fun greeting(): String {
    val h = java.util.Calendar.getInstance().get(java.util.Calendar.HOUR_OF_DAY)
    return when (h) { in 5..11 -> "Good morning"; in 12..16 -> "Good afternoon"; else -> "Good evening" }
}

@Composable
private fun RecentRow(c: CallItem, name: String?, photo: String?, hasLocalRec: Boolean, expanded: Boolean, onToggle: () -> Unit, a: RecentActions) {
    val o = Oto.c
    val hasRec = hasLocalRec || c.hasRecording || c.recordingDelivered
    var showTranscript by remember { mutableStateOf(false) }
    var showRecording by remember { mutableStateOf(false) }
    if (showTranscript) TranscriptSheet(c.id, name ?: Phone.pretty(c.number)) { showTranscript = false }
    if (showRecording) CallRecordingSheet(c, name ?: Phone.pretty(c.number), { showRecording = false }, { showTranscript = true })
    val (icon, tint, what) = when {
        c.missed -> Triple(Icons.AutoMirrored.Rounded.CallMissed, o.danger, "Missed")
        c.direction == "inbound" -> Triple(Icons.AutoMirrored.Rounded.CallReceived, o.success, "Incoming")
        c.failed -> Triple(Icons.AutoMirrored.Rounded.CallMade, o.inkMuted, "Not connected")
        else -> Triple(Icons.AutoMirrored.Rounded.CallMade, o.brand, "Outgoing")
    }
    Column {
        Row(Modifier.fillMaxWidth().clickable(onClick = onToggle).padding(start = 14.dp, end = 10.dp, top = 12.dp, bottom = 12.dp), verticalAlignment = Alignment.CenterVertically) {
            Box {
                Avatar(name, c.number, 46.dp, photo)
                Box(Modifier.align(Alignment.BottomEnd).offset(4.dp, 4.dp).size(20.dp).clip(CircleShape).background(o.card).padding(2.dp)
                    .clip(CircleShape).background(tint.copy(alpha = 0.16f)), contentAlignment = Alignment.Center) {
                    Icon(icon, what, tint = tint, modifier = Modifier.size(12.dp))
                }
            }
            Spacer(Modifier.width(14.dp))
            Column(Modifier.weight(1f)) {
                Text(name ?: Phone.pretty(c.number), style = MaterialTheme.typography.titleMedium, color = if (c.missed) o.danger else o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(listOfNotNull(what, Fmt.relative(c.createdAt).takeIf { it.isNotEmpty() }, Fmt.duration(c.durationSec).takeIf { it.isNotEmpty() }).joinToString(" · "),
                    style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1)
                if (hasRec || c.hasTranscript) {
                    Row(Modifier.padding(top = 4.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        if (hasRec) Pill("Recording", o.brand, o.brand.copy(alpha = 0.12f), icon = Icons.Rounded.GraphicEq)
                        if (c.hasTranscript) Pill("Transcript", o.success, o.successSoft, icon = Icons.Rounded.Description)
                    }
                }
            }
            IconTile(Icons.Rounded.Call, "Call back", { a.onCall(c.number) }, size = 40.dp, tint = o.success, bg = o.successSoft)
        }
        AnimatedVisibility(expanded, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
            Row(Modifier.fillMaxWidth().padding(start = 74.dp, end = 12.dp, bottom = 14.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                MiniAction(Icons.AutoMirrored.Rounded.Chat, "Text") { a.onMessage(c.number) }
                MiniAction(if (name == null) Icons.Rounded.PersonAddAlt1 else Icons.Rounded.Person, if (name == null) "Save" else "Details") { if (name == null) a.onSave(c.number) else a.onOpen(c.number) }
                MiniAction(Icons.Rounded.ContentCopy, "Copy") { a.onCopy(c.number) }
                MiniAction(Icons.Rounded.GraphicEq, "Record", if (hasRec) o.brand else o.ink) { showRecording = true }
                MiniAction(Icons.Rounded.Description, "Transcript", if (c.hasTranscript) o.success else o.ink) { showTranscript = true }
                MiniAction(Icons.Rounded.DeleteOutline, "Delete", o.danger) { a.onDelete(c.id) }
            }
        }
    }
}

@Composable
fun MiniAction(icon: ImageVector, label: String, tint: Color = Oto.c.ink, onClick: () -> Unit) {
    val o = Oto.c
    Column(Modifier.clip(RoundedCornerShape(14.dp)).clickable(onClick = onClick).padding(horizontal = 6.dp, vertical = 4.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(40.dp).clip(Squircle).background(o.cardAlt).border(1.dp, o.stroke, Squircle), contentAlignment = Alignment.Center) {
            Icon(icon, label, tint = tint, modifier = Modifier.size(18.dp))
        }
        Text(label, style = MaterialTheme.typography.labelMedium, color = o.inkSoft, modifier = Modifier.padding(top = 4.dp))
    }
}

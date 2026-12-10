package com.otodial.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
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
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.otodial.app.data.CallItem
import com.otodial.app.data.Contact
import com.otodial.app.data.Favorite
import com.otodial.app.data.Phone

@Composable
fun SearchPill(value: String, onChange: (String) -> Unit, hint: String, modifier: Modifier = Modifier) {
    val o = Oto.c
    Row(modifier.fillMaxWidth().height(50.dp).clip(RoundedCornerShape(25.dp)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(25.dp)).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(Icons.Rounded.Search, null, tint = o.inkMuted, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) Text(hint, color = o.inkMuted, style = MaterialTheme.typography.bodyLarge)
            BasicTextField(value, onChange, singleLine = true, textStyle = MaterialTheme.typography.bodyLarge.copy(color = o.ink), cursorBrush = SolidColor(o.brand), modifier = Modifier.fillMaxWidth())
        }
        if (value.isNotEmpty()) Icon(Icons.Rounded.Close, "Clear", tint = o.inkMuted, modifier = Modifier.size(20.dp).clip(RoundedCornerShape(50)).clickable { onChange("") })
    }
}

@Composable
fun PeopleScreen(
    contacts: List<Contact>?, favorites: List<Favorite>, permissionGranted: Boolean, nameFor: (String) -> String?, photoFor: (String) -> String?,
    onRequestPermission: () -> Unit, onOpen: (String) -> Unit, onCall: (String) -> Unit, onAdd: () -> Unit, onProfile: () -> Unit, avatarName: String?, bottomPadding: Dp,
) {
    val o = Oto.c
    var q by remember { mutableStateOf("") }
    val filtered = remember(contacts, q) {
        val d = q.filter { it.isDigit() }
        contacts.orEmpty().filter { q.isBlank() || it.name.contains(q, true) || (d.length >= 2 && Phone.digits(it.number).contains(d)) }
    }
    LazyColumn(Modifier.fillMaxSize().background(o.bg), contentPadding = PaddingValues(bottom = bottomPadding)) {
        item {
            Column(Modifier.statusBarsPadding()) {
                PageHeader("People", contacts?.let { "${it.size} contacts" }) {
                    IconTile(Icons.Rounded.PersonAddAlt1, "New contact", onAdd, bg = o.card)
                    Spacer(Modifier.width(8.dp))
                    Box(Modifier.clip(Squircle).clickable(onClick = onProfile)) { Avatar(avatarName, avatarName ?: "me", 44.dp) }
                }
                SearchPill(q, { q = it }, "Search names or numbers", Modifier.padding(horizontal = 16.dp, vertical = 6.dp))
            }
        }
        if (!permissionGranted) item {
            OtoCard(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), padding = PaddingValues(16.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(44.dp).clip(Squircle).background(o.brandSoft), contentAlignment = Alignment.Center) { Icon(Icons.Rounded.Contacts, null, tint = o.brand) }
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Bring your phone contacts", style = MaterialTheme.typography.titleSmall, color = o.ink)
                        Text("See names on calls and texts", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    }
                    TextButton(onClick = onRequestPermission) { Text("Allow", color = o.brand) }
                }
            }
        }
        if (favorites.isNotEmpty() && q.isBlank()) item {
            SectionLabel("Favorites", Modifier.padding(horizontal = 16.dp))
            LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                items(favorites, key = { it.number }) { f ->
                    val name = nameFor(f.number) ?: f.name.ifBlank { null }
                    Column(Modifier.width(76.dp).clip(RoundedCornerShape(20.dp)).clickable { onCall(f.number) }.padding(vertical = 6.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                        Box {
                            Avatar(name, f.number, 62.dp, photoFor(f.number))
                            Box(Modifier.align(Alignment.BottomEnd).size(22.dp).clip(Squircle).background(o.success), contentAlignment = Alignment.Center) {
                                Icon(Icons.Rounded.Call, null, tint = Color.White, modifier = Modifier.size(12.dp))
                            }
                        }
                        Text(name?.substringBefore(' ') ?: Phone.pretty(f.number), style = MaterialTheme.typography.labelMedium, color = o.ink, maxLines = 1,
                            overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 6.dp))
                    }
                }
            }
        }
        when {
            contacts == null -> item { Loading() }
            filtered.isEmpty() -> item {
                EmptyState(Icons.Rounded.Diversity3, if (q.isBlank()) "No contacts yet" else "No matches", if (q.isBlank()) "Save people you talk to and they'll show up here." else "Try another name or number.")
            }
            else -> {
                filtered.groupBy { it.name.firstOrNull()?.uppercaseChar()?.takeIf { c -> c.isLetter() } ?: '#' }.toSortedMap().forEach { (letter, list) ->
                    item(key = "h$letter") {
                        Row(Modifier.padding(start = 16.dp, top = 14.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(26.dp).clip(Squircle).background(o.brandSoft), contentAlignment = Alignment.Center) {
                                Text("$letter", style = MaterialTheme.typography.labelMedium, color = o.brand)
                            }
                        }
                    }
                    item(key = "g$letter") {
                        OtoCard(Modifier.padding(horizontal = 16.dp)) {
                            list.forEachIndexed { i, c ->
                                Row(Modifier.fillMaxWidth().clickable { onOpen(c.number) }.padding(horizontal = 14.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Avatar(c.name, c.number, 44.dp, c.photo)
                                    Spacer(Modifier.width(14.dp))
                                    Column(Modifier.weight(1f)) {
                                        Text(c.name, style = MaterialTheme.typography.titleMedium, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                        Text(listOfNotNull(c.label?.takeIf { it.isNotBlank() }, Phone.pretty(c.number)).joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1)
                                    }
                                    if (c.source == "otodial") Pill("Synced", o.brand, o.brandSoft)
                                }
                                if (i < list.lastIndex) OtoDivider(72.dp)
                            }
                        }
                    }
                }
            }
        }
    }
}

@Composable
fun ContactDetailScreen(
    number: String, name: String?, photo: String?, label: String?, favorite: Boolean, synced: Boolean, history: List<CallItem>,
    onBack: () -> Unit, onCall: () -> Unit, onMessage: () -> Unit, onToggleFavorite: () -> Unit, onCopy: () -> Unit, onSavePhone: () -> Unit, onSync: () -> Unit, onShare: () -> Unit,
) {
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(o.bg).verticalScroll(rememberScrollState())) {
        Box(Modifier.fillMaxWidth()) {
            Canvas(Modifier.matchParentSize()) {
                drawCircle(Brush.radialGradient(listOf(o.brand.copy(alpha = if (o.dark) 0.35f else 0.18f), Color.Transparent), center = Offset(size.width / 2, size.height * 0.45f), radius = size.width * 0.7f),
                    radius = size.width * 0.7f, center = Offset(size.width / 2, size.height * 0.45f))
            }
            Column(Modifier.fillMaxWidth().statusBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 8.dp)) {
                    IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack, bg = o.card)
                    Spacer(Modifier.weight(1f))
                    IconTile(if (favorite) Icons.Rounded.Star else Icons.Rounded.StarOutline, if (favorite) "Remove favorite" else "Add favorite", onToggleFavorite, bg = o.card, tint = if (favorite) o.warn else o.ink)
                }
                Avatar(name, number, 112.dp, photo)
                Spacer(Modifier.height(14.dp))
                Text(name ?: Phone.pretty(number), style = MaterialTheme.typography.headlineMedium, color = o.ink, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 24.dp))
                if (name != null) Text(listOfNotNull(label?.takeIf { it.isNotBlank() }, Phone.pretty(number)).joinToString(" · "), style = MaterialTheme.typography.bodyLarge, color = o.inkMuted)
                Spacer(Modifier.height(20.dp))
                Row(Modifier.padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    DetailAction(Icons.Rounded.Call, "Call", o.success, o.successSoft, Modifier.weight(1f), onCall)
                    DetailAction(Icons.AutoMirrored.Rounded.Chat, "Text", o.brand, o.brandSoft, Modifier.weight(1f), onMessage)
                    DetailAction(Icons.Rounded.IosShare, "Share", o.inkSoft, o.cardAlt, Modifier.weight(1f), onShare)
                }
            }
        }
        SectionLabel("Number", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            ListRow(Icons.Rounded.Phone, Phone.pretty(number), label ?: "Mobile", trailing = { IconTile(Icons.Rounded.ContentCopy, "Copy number", onCopy, size = 38.dp) })
            if (name == null) { OtoDivider(64.dp); ListRow(Icons.Rounded.PersonAddAlt1, "Save to phone contacts", null, onClick = onSavePhone) }
            if (!synced) { OtoDivider(64.dp); ListRow(Icons.Rounded.CloudUpload, "Save to Otodial contacts", "Available on the web dialer too", onClick = onSync) }
        }
        if (history.isNotEmpty()) {
            SectionLabel("Recent calls", Modifier.padding(horizontal = 16.dp))
            OtoCard(Modifier.padding(horizontal = 16.dp)) {
                history.take(8).forEachIndexed { i, c ->
                    val (icon, tint, what) = when {
                        c.missed -> Triple(Icons.AutoMirrored.Rounded.CallMissed, o.danger, "Missed")
                        c.direction == "inbound" -> Triple(Icons.AutoMirrored.Rounded.CallReceived, o.success, "Incoming")
                        else -> Triple(Icons.AutoMirrored.Rounded.CallMade, o.brand, "Outgoing")
                    }
                    Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(icon, null, tint = tint, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(14.dp))
                        Text(what, style = MaterialTheme.typography.bodyMedium, color = o.ink, modifier = Modifier.weight(1f))
                        Text(listOf(Fmt.relative(c.createdAt), Fmt.duration(c.durationSec)).filter { it.isNotEmpty() }.joinToString(" · "), style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    }
                    if (i < minOf(history.size, 8) - 1) OtoDivider(48.dp)
                }
            }
        }
        Spacer(Modifier.navigationBarsPadding().height(30.dp))
    }
}

@Composable
private fun DetailAction(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String, tint: Color, bg: Color, modifier: Modifier, onClick: () -> Unit) {
    val o = Oto.c
    Column(modifier.clip(RoundedCornerShape(22.dp)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(22.dp)).clickable(onClick = onClick).padding(vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(42.dp).clip(Squircle).background(bg), contentAlignment = Alignment.Center) { Icon(icon, null, tint = tint, modifier = Modifier.size(20.dp)) }
        Text(label, style = MaterialTheme.typography.labelLarge, color = o.ink, modifier = Modifier.padding(top = 8.dp))
    }
}

@Composable
fun ListRow(icon: androidx.compose.ui.graphics.vector.ImageVector, title: String, sub: String?, tint: Color = Oto.c.ink, onClick: (() -> Unit)? = null,
            trailing: (@Composable () -> Unit)? = null) {
    val o = Oto.c
    Row(Modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(horizontal = 14.dp, vertical = 12.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp).clip(Squircle).background(o.cardAlt), contentAlignment = Alignment.Center) { Icon(icon, null, tint = if (tint == o.ink) o.inkSoft else tint, modifier = Modifier.size(19.dp)) }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = tint, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
        }
        if (trailing != null) trailing() else if (onClick != null) Icon(Icons.Rounded.ChevronRight, null, tint = o.inkMuted)
    }
}

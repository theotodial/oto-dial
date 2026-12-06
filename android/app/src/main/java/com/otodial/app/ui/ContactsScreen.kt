package com.otodial.app.ui

import android.Manifest
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.Contact
import com.otodial.app.data.Phone

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun ContactsScreen(vm: AppViewModel, onCall: (String) -> Unit, onOpen: (String) -> Unit) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    val contacts by vm.contacts.collectAsState()
    val favorites by vm.favorites.collectAsState()
    val perm by vm.contactsPermission.collectAsState()
    var q by rememberSaveable { mutableStateOf("") }
    val focus = LocalFocusManager.current
    val permLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { vm.loadPhoneContacts() }

    val filtered = remember(q, contacts) {
        val d = Phone.digits(q)
        if (q.isBlank()) contacts.orEmpty()
        else contacts.orEmpty().filter { it.name.contains(q.trim(), true) || (d.length >= 2 && (Phone.digits(it.number).contains(d) || t9(it.name).startsWith(d))) }
    }

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        ScreenTitle("Contacts") {
            IconButton(onClick = { ctx.saveToPhoneContacts("") }) { Icon(Icons.Rounded.PersonAddAlt1, "New contact", tint = MaterialTheme.colorScheme.primary) }
        }
        // Search
        TextField(
            value = q, onValueChange = { q = it }, singleLine = true,
            placeholder = { Text("Search name or number") },
            leadingIcon = { Icon(Icons.Rounded.Search, null) },
            trailingIcon = { if (q.isNotEmpty()) IconButton(onClick = { q = "" }) { Icon(Icons.Rounded.Close, "Clear") } },
            shape = RoundedCornerShape(28.dp),
            colors = TextFieldDefaults.colors(focusedIndicatorColor = Color.Transparent, unfocusedIndicatorColor = Color.Transparent,
                focusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh, unfocusedContainerColor = MaterialTheme.colorScheme.surfaceContainerHigh),
            keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
            modifier = Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 6.dp),
        )
        LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(bottom = 24.dp)) {
            if (q.isBlank() && favorites.isNotEmpty()) {
                item { SectionLabel("Favorites") }
                item {
                    LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                        items(favorites, key = { "f" + it.number }) { f ->
                            val name = vm.nameFor(f.number) ?: f.name.ifBlank { null }
                            val c = vm.contactFor(f.number)
                            Column(Modifier.width(78.dp).clip(RoundedCornerShape(18.dp)).clickable { haptic(Haptic.CONFIRM); onCall(f.number) }.padding(vertical = 8.dp),
                                horizontalAlignment = Alignment.CenterHorizontally) {
                                Box {
                                    Avatar(name, f.number, 60.dp, c?.photo)
                                    Box(Modifier.align(Alignment.BottomEnd).size(22.dp).clip(CircleShape).background(Brand.Emerald500), contentAlignment = Alignment.Center) {
                                        Icon(Icons.Rounded.Call, null, tint = Color.White, modifier = Modifier.size(12.dp))
                                    }
                                }
                                Spacer(Modifier.height(6.dp))
                                Text((name ?: Phone.pretty(f.number)).split(" ").first(), style = MaterialTheme.typography.labelMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            }
                        }
                    }
                }
            }
            if (!perm && q.isBlank()) item {
                Card(Modifier.fillMaxWidth().padding(16.dp), shape = RoundedCornerShape(24.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.primaryContainer)) {
                    Row(Modifier.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Contacts, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(32.dp))
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text("Show your phone contacts", style = MaterialTheme.typography.titleSmall)
                            Text("See names on calls and dial anyone in a tap. Contacts stay on your phone.", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onPrimaryContainer.copy(alpha = 0.8f))
                        }
                        Spacer(Modifier.width(8.dp))
                        FilledTonalButton(onClick = { permLauncher.launch(Manifest.permission.READ_CONTACTS) }) { Text("Allow") }
                    }
                }
            }
            when {
                contacts == null -> item { LoadingList() }
                filtered.isEmpty() -> item {
                    EmptyState(Icons.Rounded.PersonSearch, if (q.isBlank()) "No contacts yet" else "No matches",
                        if (q.isBlank()) "Add people to your phone or Otodial contacts and they'll show up here." else "Nobody matches “$q”.",
                        modifier = Modifier.padding(top = 32.dp),
                        action = if (Phone.valid(q)) ({ GradientButton("Call ${Phone.pretty(q)}", { onCall(q) }, icon = Icons.Rounded.Call) }) else null)
                }
                else -> {
                    if (q.isBlank()) item { SectionLabel("All contacts · ${filtered.size}") }
                    var last = ' '
                    filtered.forEach { c ->
                        val letter = c.name.firstOrNull()?.uppercaseChar()?.takeIf { it.isLetter() } ?: '#'
                        if (q.isBlank() && letter != last) { last = letter; stickyHeader(key = "L$letter") {
                            Text(letter.toString(), style = MaterialTheme.typography.titleSmall, color = MaterialTheme.colorScheme.primary,
                                modifier = Modifier.fillMaxWidth().background(MaterialTheme.colorScheme.background).padding(start = 28.dp, top = 8.dp, bottom = 4.dp))
                        } }
                        item(key = c.key) {
                            ContactRow(c, onClick = { focus.clearFocus(); onOpen(c.number) }, onCall = { onCall(c.number) }, modifier = Modifier.animateItem())
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun ContactRow(c: Contact, onClick: () -> Unit, onCall: () -> Unit, modifier: Modifier = Modifier) {
    Row(modifier.fillMaxWidth().clickable(onClick = onClick).padding(horizontal = 24.dp, vertical = 9.dp), verticalAlignment = Alignment.CenterVertically) {
        Avatar(c.name, c.number, 44.dp, c.photo)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(c.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis)
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(Phone.pretty(c.number), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                if (c.source == "otodial") {
                    Spacer(Modifier.width(6.dp))
                    Text("Otodial", style = MaterialTheme.typography.labelSmall, color = MaterialTheme.colorScheme.primary,
                        modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)).padding(horizontal = 6.dp, vertical = 1.dp))
                }
            }
        }
        IconButton(onClick = onCall) { Icon(Icons.Rounded.Call, "Call", tint = MaterialTheme.colorScheme.primary) }
    }
}

// ============================================================================ Contact detail
@Composable
fun ContactDetailScreen(vm: AppViewModel, number: String, onBack: () -> Unit, onCall: (String) -> Unit, onMessage: (String) -> Unit) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    val contacts by vm.contacts.collectAsState()
    val favorites by vm.favorites.collectAsState()
    val recents by vm.recents.collectAsState()
    val c = remember(contacts, number) { vm.contactFor(number) }
    val name = c?.name ?: vm.nameFor(number)
    val fav = remember(favorites, number) { vm.isFavorite(number) }
    val history = remember(recents, number) { recents.orEmpty().filter { Phone.key(it.number) == Phone.key(number) }.take(8) }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState())) {
        Box(Modifier.fillMaxWidth().background(androidx.compose.ui.graphics.Brush.verticalGradient(listOf(MaterialTheme.colorScheme.primary.copy(alpha = 0.18f), Color.Transparent)))) {
            Column(Modifier.fillMaxWidth().statusBarsPadding(), horizontalAlignment = Alignment.CenterHorizontally) {
                Row(Modifier.fillMaxWidth().padding(4.dp)) {
                    IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") }
                    Spacer(Modifier.weight(1f))
                    IconButton(onClick = { haptic(Haptic.CONFIRM); vm.toggleFavorite(number, name) }) {
                        Icon(if (fav) Icons.Rounded.Star else Icons.Rounded.StarOutline, "Favorite", tint = if (fav) Brand.Amber500 else MaterialTheme.colorScheme.onSurface)
                    }
                }
                Avatar(name, number, 112.dp, c?.photo)
                Spacer(Modifier.height(16.dp))
                Text(name ?: Phone.pretty(number), style = MaterialTheme.typography.headlineMedium, textAlign = TextAlign.Center, modifier = Modifier.padding(horizontal = 24.dp))
                if (name != null) Text(Phone.pretty(number), style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
                Spacer(Modifier.height(24.dp))
                Row(Modifier.fillMaxWidth().padding(horizontal = 24.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                    BigAction(Icons.Rounded.Call, "Call", true) { onCall(number) }
                    BigAction(Icons.Rounded.Sms, "Message") { onMessage(number) }
                    BigAction(Icons.Rounded.Share, "Share") { ctx.shareText("Contact", listOfNotNull(name, Phone.pretty(number)).joinToString("\n")) }
                    BigAction(Icons.Rounded.ContentCopy, "Copy") { ctx.copyToClipboard("Number", number); vm.emitToast("Number copied") }
                }
            }
        }
        Spacer(Modifier.height(12.dp))
        Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp), shape = RoundedCornerShape(24.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
            ListItem(headlineContent = { Text(Phone.pretty(number)) }, supportingContent = { Text(c?.label ?: "Mobile") },
                leadingContent = { Icon(Icons.Rounded.Phone, null, tint = MaterialTheme.colorScheme.primary) },
                trailingContent = { IconButton(onClick = { onCall(number) }) { Icon(Icons.Rounded.Call, "Call") } },
                colors = ListItemDefaults.colors(containerColor = Color.Transparent))
            if (c == null || c.source == "otodial") {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))
                ListItem(headlineContent = { Text("Save to phone contacts") }, leadingContent = { Icon(Icons.Rounded.PersonAddAlt1, null, tint = MaterialTheme.colorScheme.primary) },
                    modifier = Modifier.clickable { ctx.saveToPhoneContacts(number, name) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent))
            }
            if (c?.source != "otodial" && !vm.demo) {
                HorizontalDivider(color = MaterialTheme.colorScheme.outlineVariant, modifier = Modifier.padding(horizontal = 16.dp))
                ListItem(headlineContent = { Text("Save to Otodial contacts") }, supportingContent = { Text("Synced with the web dashboard") },
                    leadingContent = { Icon(Icons.Rounded.CloudUpload, null, tint = MaterialTheme.colorScheme.primary) },
                    modifier = Modifier.clickable { vm.saveToOtodial(name ?: Phone.pretty(number), number) }, colors = ListItemDefaults.colors(containerColor = Color.Transparent))
            }
        }
        if (history.isNotEmpty()) {
            SectionLabel("Recent calls")
            Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp), shape = RoundedCornerShape(24.dp), colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLow)) {
                history.forEach { h ->
                    ListItem(
                        headlineContent = { Text(if (h.missed) "Missed call" else if (h.direction == "inbound") "Incoming call" else "Outgoing call", color = if (h.missed) MaterialTheme.colorScheme.error else MaterialTheme.colorScheme.onSurface) },
                        supportingContent = { Text(listOf(Fmt.relative(h.createdAt), Fmt.duration(h.durationSec)).filter { it.isNotEmpty() }.joinToString(" · ")) },
                        colors = ListItemDefaults.colors(containerColor = Color.Transparent))
                }
            }
        }
        Spacer(Modifier.height(40.dp))
    }
}

@Composable
private fun BigAction(icon: ImageVector, label: String, primary: Boolean = false, onClick: () -> Unit) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.clip(RoundedCornerShape(18.dp)).clickable(onClick = onClick).padding(8.dp)) {
        Box(Modifier.size(56.dp).clip(RoundedCornerShape(20.dp))
            .background(if (primary) androidx.compose.ui.graphics.Brush.linearGradient(listOf(Color(0xFF22C55E), Brand.Emerald600)) else androidx.compose.ui.graphics.SolidColor(MaterialTheme.colorScheme.surfaceContainerHighest)),
            contentAlignment = Alignment.Center) { Icon(icon, label, tint = if (primary) Color.White else MaterialTheme.colorScheme.primary) }
        Spacer(Modifier.height(6.dp))
        Text(label, style = MaterialTheme.typography.labelMedium)
    }
}

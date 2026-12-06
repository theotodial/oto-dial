package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.draw.scale
import androidx.compose.foundation.verticalScroll
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.Prefs
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.Contact
import com.otodial.app.data.Phone

private val KEYS = listOf("1" to "", "2" to "ABC", "3" to "DEF", "4" to "GHI", "5" to "JKL", "6" to "MNO", "7" to "PQRS", "8" to "TUV", "9" to "WXYZ", "*" to "", "0" to "+", "#" to "")
private val T9 = mapOf('a' to '2','b' to '2','c' to '2','d' to '3','e' to '3','f' to '3','g' to '4','h' to '4','i' to '4','j' to '5','k' to '5','l' to '5',
    'm' to '6','n' to '6','o' to '6','p' to '7','q' to '7','r' to '7','s' to '7','t' to '8','u' to '8','v' to '8','w' to '9','x' to '9','y' to '9','z' to '9')

fun t9(name: String) = name.lowercase().mapNotNull { T9[it] ?: it.takeIf { c -> c.isDigit() } }.joinToString("")

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun KeypadScreen(vm: AppViewModel, initial: String?, registration: String, callerId: String?, onCall: (String) -> Unit, onMessage: (String) -> Unit, onOpenSettings: () -> Unit) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    val tone = rememberDtmfTone()
    var input by rememberSaveable { mutableStateOf("") }
    LaunchedEffect(initial) { if (!initial.isNullOrBlank()) input = Phone.digits(initial).let { if (initial.trim().startsWith("+")) "+$it" else it } }
    val contacts by vm.contacts.collectAsState()
    val numbers by vm.numbers.collectAsState()
    var speedDialFor by remember { mutableStateOf<Int?>(null) }

    val matches: List<Contact> = remember(input, contacts) {
        val d = Phone.digits(input)
        if (d.length < 2) emptyList() else contacts.orEmpty().filter { Phone.digits(it.number).contains(d) || t9(it.name).startsWith(d) }.take(3)
    }
    val exact = remember(input, contacts) { if (Phone.key(input).length >= 10) vm.contactFor(input) else null }

    fun press(k: String) { haptic(Haptic.TICK); tone(k[0]); if (input.length < 20) input += k }
    fun call() {
        val n = input.ifBlank { Prefs.lastDialed(ctx).orEmpty() }
        if (input.isBlank()) { if (n.isNotBlank()) { input = n; haptic(Haptic.TICK) }; return }
        haptic(Haptic.CONFIRM); Prefs.setLastDialed(ctx, input); onCall(input)
    }

    Column(Modifier.fillMaxSize().statusBarsPadding()) {
        // Line chip: caller ID + registration health.
        Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
            LineChip(registration, callerId ?: numbers.firstOrNull(), onOpenSettings)
            Spacer(Modifier.weight(1f))
        }

        // Number display
        Box(Modifier.fillMaxWidth().weight(1f).padding(horizontal = 24.dp), contentAlignment = Alignment.Center) {
            Column(horizontalAlignment = Alignment.CenterHorizontally) {
                AnimatedContent(input.isEmpty(), label = "ph") { empty ->
                    if (empty) Column(horizontalAlignment = Alignment.CenterHorizontally) {
                        Text("Enter a number", style = MaterialTheme.typography.headlineSmall, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.55f), fontWeight = FontWeight.Normal)
                        Spacer(Modifier.height(6.dp))
                        Text("US & Canada · long-press 2–9 for speed dial", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant.copy(alpha = 0.6f))
                    } else Text(
                        Phone.asYouType(input).let { if (it.length > 22) "…" + it.takeLast(21) else it }, maxLines = 1, overflow = TextOverflow.Clip, textAlign = TextAlign.Center,
                        fontSize = when { input.length > 14 -> 28.sp; input.length > 11 -> 32.sp; else -> 38.sp }, fontWeight = FontWeight.Normal,
                        letterSpacing = 0.5.sp, color = MaterialTheme.colorScheme.onSurface,
                    )
                }
                Spacer(Modifier.height(10.dp))
                Box(Modifier.heightIn(min = 40.dp), contentAlignment = Alignment.Center) {
                    when {
                        exact != null -> Text(exact.name, color = MaterialTheme.colorScheme.primary, style = MaterialTheme.typography.titleMedium)
                        matches.isNotEmpty() -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            matches.forEach { c ->
                                Row(Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceContainerHigh)
                                    .clickable { haptic(Haptic.TICK); input = Phone.digits(c.number) }.padding(start = 4.dp, end = 12.dp, top = 4.dp, bottom = 4.dp),
                                    verticalAlignment = Alignment.CenterVertically) {
                                    Avatar(c.name, c.number, 26.dp, c.photo); Spacer(Modifier.width(6.dp))
                                    Text(c.name.split(" ").first(), style = MaterialTheme.typography.labelMedium, maxLines = 1)
                                }
                            }
                        }
                        Phone.digits(input).length >= 7 -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            AssistChip(onClick = { ctx.saveToPhoneContacts(input) }, label = { Text("Add contact") }, leadingIcon = { Icon(Icons.Rounded.PersonAddAlt1, null, Modifier.size(18.dp)) })
                            AssistChip(onClick = { onMessage(input) }, label = { Text("Message") }, leadingIcon = { Icon(Icons.Rounded.Sms, null, Modifier.size(18.dp)) })
                        }
                    }
                }
            }
        }

        // Keys
        Column(Modifier.fillMaxWidth().padding(horizontal = 32.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            for (row in KEYS.chunked(3)) {
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                    for ((k, letters) in row) DialKey(k, letters,
                        onClick = { press(k) },
                        onLong = {
                            haptic(Haptic.LONG)
                            when {
                                k == "0" -> { if (input.length < 20) input += "+" }
                                k[0] in '2'..'9' -> {
                                    val sd = Prefs.speedDial(ctx, k.toInt())
                                    if (sd != null && input.isEmpty()) { Prefs.setLastDialed(ctx, sd); onCall(sd) } else speedDialFor = k.toInt()
                                }
                                else -> press(k)
                            }
                        })
                }
            }
        }

        // Call row
        Row(Modifier.fillMaxWidth().padding(top = 18.dp, bottom = 22.dp, start = 32.dp, end = 32.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.size(76.dp), contentAlignment = Alignment.Center) {
                androidx.compose.animation.AnimatedVisibility(input.isNotEmpty() && Phone.digits(input).length >= 7, enter = scaleIn() + fadeIn(), exit = scaleOut() + fadeOut()) {
                    IconButton(onClick = { onMessage(input) }) { Icon(Icons.Rounded.ChatBubbleOutline, "Message", tint = MaterialTheme.colorScheme.onSurfaceVariant) }
                }
            }
            Spacer(Modifier.weight(1f))
            val src = remember { MutableInteractionSource() }
            Box(Modifier.pressScale(src, 0.92f).shadow(14.dp, RoundedCornerShape(30.dp), ambientColor = Brand.Emerald500, spotColor = Brand.Emerald500)
                .size(width = 96.dp, height = 64.dp).clip(RoundedCornerShape(30.dp))
                .background(Brush.linearGradient(listOf(Color(0xFF22C55E), Brand.Emerald600)))
                .clickable(interactionSource = src, indication = ripple(color = Color.White)) { call() },
                contentAlignment = Alignment.Center) { Icon(Icons.Rounded.Call, "Call", tint = Color.White, modifier = Modifier.size(30.dp)) }
            Spacer(Modifier.weight(1f))
            Box(Modifier.size(76.dp), contentAlignment = Alignment.Center) {
                androidx.compose.animation.AnimatedVisibility(input.isNotEmpty(), enter = scaleIn() + fadeIn(), exit = scaleOut() + fadeOut()) {
                    Box(Modifier.size(56.dp).clip(CircleShape).combinedClickable(
                        onClick = { haptic(Haptic.TICK); input = input.dropLast(1) },
                        onLongClick = { haptic(Haptic.LONG); input = "" }), contentAlignment = Alignment.Center) {
                        Icon(Icons.Rounded.Backspace, "Delete", tint = MaterialTheme.colorScheme.onSurfaceVariant)
                    }
                }
            }
        }
    }

    speedDialFor?.let { digit ->
        SpeedDialDialog(digit, contacts.orEmpty(), current = Prefs.speedDial(ctx, digit), prefill = input.takeIf { Phone.valid(it) },
            onSet = { Prefs.setSpeedDial(ctx, digit, it); speedDialFor = null; vm.emitToast(if (it == null) "Speed dial $digit cleared" else "Speed dial $digit set") },
            onDismiss = { speedDialFor = null })
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
private fun DialKey(k: String, letters: String, onClick: () -> Unit, onLong: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val s by animateFloatAsState(if (pressed) 0.92f else 1f, label = "s")
    val scheme = MaterialTheme.colorScheme
    Column(
        Modifier.graphicsScale(s).size(76.dp).clip(CircleShape)
            .background(if (pressed) scheme.primary.copy(alpha = 0.16f) else scheme.surfaceContainerHigh.copy(alpha = 0.7f))
            .combinedClickable(interactionSource = src, indication = ripple(color = scheme.primary), onClick = onClick, onLongClick = onLong),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
    ) {
        Text(k, fontSize = if (k == "*" || k == "#") 32.sp else 30.sp, lineHeight = 32.sp, color = scheme.onSurface)
        if (letters.isNotEmpty()) Text(letters, fontSize = 10.sp, letterSpacing = 1.8.sp, fontWeight = FontWeight.SemiBold, color = scheme.onSurfaceVariant, lineHeight = 11.sp)
        else if (k == "1") Spacer(Modifier.height(11.dp))
    }
}

private fun Modifier.graphicsScale(s: Float) = this.then(Modifier.scale(s))

@Composable
fun LineChip(registration: String, callerId: String?, onClick: () -> Unit) {
    val (color, label) = when (registration) {
        "registered" -> Brand.Emerald500 to "Ready"
        "connecting", "idle" -> Brand.Amber500 to "Connecting"
        "signed_out" -> Color.Gray to "Signed out"
        else -> Brand.Red500 to "Offline"
    }
    Row(Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceContainerHigh).clickable(onClick = onClick)
        .padding(horizontal = 14.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        StatusDot(color)
        Spacer(Modifier.width(8.dp))
        Text(label, style = MaterialTheme.typography.labelLarge, color = MaterialTheme.colorScheme.onSurface)
        if (callerId != null) {
            Text("  ·  ", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Text(Phone.pretty(callerId), style = MaterialTheme.typography.labelLarge, fontWeight = FontWeight.Normal, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
}

@Composable
private fun SpeedDialDialog(digit: Int, contacts: List<Contact>, current: String?, prefill: String?, onSet: (String?) -> Unit, onDismiss: () -> Unit) {
    var q by remember { mutableStateOf(prefill ?: "") }
    val list = remember(q, contacts) {
        if (q.isBlank()) contacts.take(30) else contacts.filter { it.name.contains(q, true) || Phone.digits(it.number).contains(Phone.digits(q).ifEmpty { "~" }) }.take(30)
    }
    AlertDialog(
        onDismissRequest = onDismiss,
        icon = { Box(Modifier.size(44.dp).clip(CircleShape).background(Brand.gradient), contentAlignment = Alignment.Center) { Text("$digit", color = Color.White, fontSize = 20.sp, fontWeight = FontWeight.SemiBold) } },
        title = { Text("Speed dial $digit") },
        text = {
            Column {
                if (current != null) Text("Currently ${Phone.pretty(current)}", color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
                OutlinedTextField(q, { q = it }, singleLine = true, placeholder = { Text("Name or number") }, modifier = Modifier.fillMaxWidth(), shape = RoundedCornerShape(14.dp))
                Spacer(Modifier.height(8.dp))
                Column(Modifier.heightIn(max = 260.dp).verticalScrollCompat()) {
                    if (Phone.valid(q)) ListItem(headlineContent = { Text("Use ${Phone.pretty(q)}") }, leadingContent = { Icon(Icons.Rounded.Dialpad, null) },
                        modifier = Modifier.clickable { onSet(Phone.e164(q)) })
                    list.forEach { c ->
                        ListItem(headlineContent = { Text(c.name) }, supportingContent = { Text(Phone.pretty(c.number)) },
                            leadingContent = { Avatar(c.name, c.number, 36.dp, c.photo) }, modifier = Modifier.clickable { onSet(Phone.e164(c.number) ?: c.number) })
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close") } },
        dismissButton = { if (current != null) TextButton(onClick = { onSet(null) }) { Text("Clear") } },
    )
}

@Composable
fun Modifier.verticalScrollCompat(): Modifier = this.then(Modifier.verticalScroll(androidx.compose.foundation.rememberScrollState()))

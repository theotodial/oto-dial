package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyRow
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Backspace
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.Contact
import com.otodial.app.data.Phone
import com.otodial.app.data.RecordingIntent
import com.otodial.app.data.fetchRecordingPreferences
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch

val KEYS = listOf("1" to "", "2" to "ABC", "3" to "DEF", "4" to "GHI", "5" to "JKL", "6" to "MNO", "7" to "PQRS", "8" to "TUV", "9" to "WXYZ", "*" to "", "0" to "+", "#" to "")
private val T9 = mapOf('a' to '2','b' to '2','c' to '2','d' to '3','e' to '3','f' to '3','g' to '4','h' to '4','i' to '4','j' to '5','k' to '5','l' to '5',
    'm' to '6','n' to '6','o' to '6','p' to '7','q' to '7','r' to '7','s' to '7','t' to '8','u' to '8','v' to '8','w' to '9','x' to '9','y' to '9','z' to '9')
fun t9(name: String) = name.lowercase().mapNotNull { T9[it] ?: it.takeIf { c -> c.isDigit() } }.joinToString("")

/** T9 + number matching used by the dialer (pure; unit-tested). */
fun dialMatches(input: String, contacts: List<Contact>, limit: Int = 8): List<Contact> {
    val d = input.filter { it.isDigit() }
    if (d.length < 2) return emptyList()
    return contacts.filter { Phone.digits(it.number).contains(d) || t9(it.name).split(' ').any { w -> w.startsWith(d) } || t9(it.name.replace(" ", "")).startsWith(d) }.take(limit)
}

/**
 * The Dialer tab: round keys (the v1 keypad Oto liked), From-line picker, T9 contact matching.
 * Lives inside the app shell, so the docked bottom bar stays visible and there is nothing to "close".
 */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun DialerScreen(
    initial: String?,
    numbers: List<String>,
    callerId: String?,
    contacts: List<Contact>,
    lastDialed: String?,
    speedDial: (Int) -> String?,
    nameFor: (String) -> String?,
    onPickCallerId: (String) -> Unit,
    onCall: (String) -> Unit,
    onMessage: (String) -> Unit,
    onAddContact: (String) -> Unit,
    onSpeedDialMissing: (Int) -> Unit,
) {
    val o = Oto.c
    var input by remember(initial) { mutableStateOf(initial?.filter { it.isDigit() || it == '+' || it == '*' || it == '#' }.orEmpty()) }
    val haptic = rememberHaptic()
    val tone = rememberDtmfTone()
    var fromMenu by remember { mutableStateOf(false) }
    val matches = remember(input, contacts) { dialMatches(input, contacts) }
    val exact = remember(input, contacts) { nameFor(input) }
    fun press(k: String) { haptic(Haptic.TICK); tone(k[0]); if (input.length < 20) input += k }

    // Pre-call recording toggle
    var recordNextCall by remember { mutableStateOf(false) }
    var prefsLoaded by remember { mutableStateOf(false) }
    val ctx = LocalContext.current
    LaunchedEffect(Unit) {
        if (!prefsLoaded) {
            prefsLoaded = true
            val prefs = fetchRecordingPreferences(ctx.applicationContext)
            if (prefs != null) recordNextCall = prefs.autoRecord
        }
    }
    // Sync back to RecordingIntent when changed
    LaunchedEffect(recordNextCall) {
        RecordingIntent.nextCall = recordNextCall
    }

    BoxWithConstraints(Modifier.fillMaxSize().background(o.bg)) {
        // Keys scale down on short screens so the whole pad + call row always fits.
        val key = minOf(((maxHeight - 56.dp - 110.dp - 30.dp - 40.dp) / 4.85f).coerceIn(44.dp, 76.dp), (maxWidth - 72.dp) / 3f)
        Column(Modifier.fillMaxSize().statusBarsPadding()) {
            // From-line picker + Record toggle
            Box(Modifier.fillMaxWidth().padding(top = 10.dp, bottom = 4.dp), contentAlignment = Alignment.Center) {
                Row(Modifier.fillMaxWidth().padding(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp, Alignment.CenterHorizontally), verticalAlignment = Alignment.CenterVertically) {
                    Row(Modifier.weight(1f).clip(RoundedCornerShape(50)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(50))
                        .clickable(enabled = numbers.size > 1) { fromMenu = true }.padding(horizontal = 12.dp, vertical = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.Call, null, tint = o.success, modifier = Modifier.size(15.dp))
                        Spacer(Modifier.width(8.dp))
                        Text("From ", style = MaterialTheme.typography.labelMedium, color = o.inkMuted)
                        Text(callerId?.let { Phone.pretty(it) } ?: "your Otodial line", style = MaterialTheme.typography.labelLarge, color = o.ink, maxLines = 1, overflow = androidx.compose.ui.text.style.TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                        if (numbers.size > 1) Icon(Icons.Rounded.UnfoldMore, null, tint = o.inkMuted, modifier = Modifier.size(16.dp).padding(start = 2.dp))
                    }
                    // Record toggle chip
                    Row(Modifier.clip(RoundedCornerShape(50)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(50))
                        .clickable { recordNextCall = !recordNextCall }.padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.FiberManualRecord, null, tint = if (recordNextCall) o.danger else o.inkMuted, modifier = Modifier.size(16.dp))
                        Spacer(Modifier.width(6.dp))
                        Text("Record", style = MaterialTheme.typography.labelMedium, color = if (recordNextCall) o.danger else o.ink)
                    }
                }
                DropdownMenu(fromMenu, { fromMenu = false }) {
                    numbers.forEach { n ->
                        DropdownMenuItem(text = { Text(Phone.pretty(n)) }, onClick = { fromMenu = false; onPickCallerId(n) },
                            trailingIcon = { if (Phone.key(n) == Phone.key(callerId)) Icon(Icons.Rounded.Check, null, tint = o.brand) })
                    }
                }
            }
            // Display
            Column(Modifier.fillMaxWidth().weight(1f).padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
                AnimatedContent(input.isEmpty(), label = "disp") { empty ->
                    if (empty) Text("Enter a number", style = MaterialTheme.typography.headlineSmall, color = o.inkMuted.copy(alpha = 0.7f))
                    else {
                        val shown = Phone.asYouType(input)
                        BoxWithConstraints(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                            val measurer = androidx.compose.ui.text.rememberTextMeasurer()
                            val maxPx = constraints.maxWidth
                            val base = MaterialTheme.typography.displayLarge
                            val font = remember(shown, maxPx, base) {
                                val natural = measurer.measure(shown, style = base.copy(fontSize = 42.sp), maxLines = 1, softWrap = false).size.width
                                if (natural <= maxPx || natural == 0) 42f else (42f * maxPx / natural * 0.98f).coerceAtLeast(16f)
                            }
                            Text(shown, style = base.copy(fontSize = font.sp), color = o.ink, maxLines = 1, softWrap = false, textAlign = TextAlign.Center)
                        }
                    }
                }
                Spacer(Modifier.height(6.dp))
                when {
                    exact != null -> Pill(exact, o.brand, o.brandSoft, icon = Icons.Rounded.Person)
                    input.length >= 10 && Phone.valid(input) -> Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        Pill("Add contact", o.inkSoft, o.cardAlt, Modifier.clickable { onAddContact(input) }, Icons.Rounded.PersonAddAlt1)
                        Pill("Text", o.inkSoft, o.cardAlt, Modifier.clickable { onMessage(input) }, Icons.AutoMirrored.Rounded.Chat)
                    }
                    else -> Spacer(Modifier.height(26.dp))
                }
            }
            // T9 / number suggestions
            AnimatedVisibility(matches.isNotEmpty() && exact == null) {
                LazyRow(contentPadding = PaddingValues(horizontal = 16.dp), horizontalArrangement = Arrangement.spacedBy(8.dp), modifier = Modifier.padding(bottom = 8.dp)) {
                    items(matches, key = { it.key }) { c ->
                        Row(Modifier.clip(RoundedCornerShape(50)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(50))
                            .clickable { input = Phone.digits(c.number).let { if (it.length == 11 && it.startsWith("1")) it.substring(1) else it } }
                            .padding(start = 6.dp, end = 14.dp, top = 6.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Avatar(c.name, c.number, 30.dp, c.photo, shape = CircleShape)
                            Spacer(Modifier.width(8.dp))
                            Column {
                                Text(c.name, style = MaterialTheme.typography.labelLarge, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 140.dp))
                                Text(Phone.pretty(c.number), style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                            }
                        }
                    }
                }
            }
            // Keypad: round keys
            Column(Modifier.fillMaxWidth().padding(horizontal = 28.dp), verticalArrangement = Arrangement.spacedBy(if (key < 54.dp) 6.dp else 10.dp)) {
                KEYS.chunked(3).forEach { row ->
                    Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceBetween) {
                        row.forEach { (k, letters) ->
                            RoundKey(k, letters, key, onClick = { press(k) }, onLong = {
                                haptic(Haptic.LONG)
                                when {
                                    k == "0" -> if (input.length < 20) input += "+"
                                    k[0] in '2'..'9' && input.isEmpty() -> speedDial(k.toInt())?.let { onCall(it) } ?: onSpeedDialMissing(k.toInt())
                                    else -> press(k)
                                }
                            })
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            // Action row, aligned to the key grid: [text] [CALL] [backspace]
            Row(Modifier.fillMaxWidth().padding(horizontal = 28.dp).padding(bottom = 14.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(key), contentAlignment = Alignment.Center) {
                    val canText = input.length >= 10
                    Box(Modifier.size(key * 0.72f).clip(CircleShape).clickable(enabled = canText) { onMessage(input) }, contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.Chat, "Send text", tint = if (canText) o.inkSoft else o.inkMuted.copy(alpha = 0.4f))
                    }
                }
                val src = remember { MutableInteractionSource() }
                Box(Modifier.width(key * 1.45f).height(key * 0.92f).pressScale(src, 0.95f).shadow(14.dp, CircleShape, ambientColor = Brand.Green, spotColor = Brand.Green)
                    .clip(CircleShape).background(Brush.horizontalGradient(listOf(Color(0xFF10B981), Color(0xFF0EA5A4))))
                    .clickable(interactionSource = src, indication = ripple(color = Color.White)) {
                        haptic(Haptic.CONFIRM)
                        if (input.isBlank()) lastDialed?.let { input = Phone.digits(it).let { d -> if (d.length == 11 && d.startsWith("1")) d.substring(1) else d } } // first press recalls, second dials
                        else onCall(input)
                    }, contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Call, "Call", tint = Color.White, modifier = Modifier.size(28.dp))
                }
                Box(Modifier.size(key), contentAlignment = Alignment.Center) {
                    Box(Modifier.size(key * 0.72f).clip(CircleShape)
                        .combinedClickable(enabled = input.isNotEmpty(), onClick = { haptic(Haptic.TICK); input = input.dropLast(1) }, onLongClick = { haptic(Haptic.LONG); input = "" }),
                        contentAlignment = Alignment.Center) {
                        Icon(Icons.AutoMirrored.Rounded.Backspace, "Delete", tint = if (input.isNotEmpty()) o.inkSoft else o.inkMuted.copy(alpha = 0.4f))
                    }
                }
            }
        }
    }
}

/** Round dialer key (circle). Number + ABC letters; long-press handled by the caller. */
@OptIn(ExperimentalFoundationApi::class)
@Composable
fun RoundKey(k: String, letters: String, size: Dp, modifier: Modifier = Modifier, onClick: () -> Unit, onLong: () -> Unit = onClick) {
    val o = Oto.c
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    Column(modifier.size(size).pressScale(src, 0.94f).clip(CircleShape).background(if (pressed) o.keyPressed else o.key)
        .combinedClickable(interactionSource = src, indication = null, onClick = onClick, onLongClick = onLong),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(k, color = if (pressed) o.brand else o.ink, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Normal, fontSize = (size.value * 0.37f).sp, lineHeight = (size.value * 0.4f).sp))
        if (letters.isNotEmpty()) Text(letters, color = o.inkMuted, style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.sp, letterSpacing = 1.6.sp, lineHeight = 10.sp))
    }
}

@OptIn(ExperimentalFoundationApi::class)
@Composable
fun KeyTile(k: String, letters: String, modifier: Modifier = Modifier, dark: Boolean = false, tileHeight: androidx.compose.ui.unit.Dp = 62.dp, onClick: () -> Unit, onLong: () -> Unit = onClick) {
    val o = Oto.c
    val src = remember { MutableInteractionSource() }
    val pressed by src.collectIsPressedAsState()
    val bg = if (dark) Color.White.copy(alpha = if (pressed) 0.22f else 0.08f) else if (pressed) o.keyPressed else o.key
    val fg = if (dark) Color.White else o.ink
    Column(modifier.height(tileHeight).pressScale(src, 0.93f).clip(RoundedCornerShape(22.dp)).background(bg)
        .then(if (!dark && !o.dark) Modifier.border(1.dp, o.keyStroke, RoundedCornerShape(22.dp)) else Modifier)
        .combinedClickable(interactionSource = src, indication = null, onClick = onClick, onLongClick = onLong),
        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Text(k, color = if (pressed && !dark) o.brand else fg, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Normal, fontSize = if (tileHeight < 56.dp) 23.sp else 26.sp, lineHeight = if (tileHeight < 56.dp) 25.sp else 30.sp))
        if (letters.isNotEmpty()) Text(letters, color = (if (dark) Color.White else o.inkMuted).copy(alpha = 0.75f), style = MaterialTheme.typography.labelSmall.copy(fontSize = 9.5.sp, letterSpacing = 1.6.sp))
    }
}

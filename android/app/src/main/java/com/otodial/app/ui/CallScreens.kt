package com.otodial.app.ui

import android.os.SystemClock
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectVerticalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.CallAudio
import com.otodial.app.data.Phone
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import com.otodial.app.engine.Quality
import kotlinx.coroutines.delay
import kotlin.math.roundToInt

private val OnCall = Color.White
private val OnCallDim = Color.White.copy(alpha = 0.62f)

/** Slowly drifting aurora behind call screens (brand indigo / violet on deep navy). */
@Composable
fun CallBackdrop(accent: Color = Brand.Indigo500, content: @Composable BoxScope.() -> Unit) {
    val t = rememberInfiniteTransition(label = "aurora")
    val a by t.animateFloat(0f, 1f, infiniteRepeatable(tween(9000, easing = LinearEasing), RepeatMode.Reverse), label = "a")
    val b by t.animateFloat(0f, 1f, infiniteRepeatable(tween(13000, easing = LinearEasing), RepeatMode.Reverse), label = "b")
    Box(Modifier.fillMaxSize().background(Brand.callGradient)) {
        Canvas(Modifier.fillMaxSize().blur(90.dp)) {
            drawCircle(Brush.radialGradient(listOf(accent.copy(alpha = 0.55f), Color.Transparent)),
                radius = size.width * 0.75f, center = Offset(size.width * (0.15f + 0.5f * a), size.height * 0.22f))
            drawCircle(Brush.radialGradient(listOf(Brand.Purple600.copy(alpha = 0.45f), Color.Transparent)),
                radius = size.width * 0.7f, center = Offset(size.width * (0.9f - 0.5f * b), size.height * (0.45f + 0.1f * a)))
        }
        content()
    }
}

/** Expanding rings around the caller's avatar while ringing / dialing. */
@Composable
fun PulsingAvatar(name: String?, seed: String, photo: String?, pulsing: Boolean, size: androidx.compose.ui.unit.Dp = 112.dp) {
    val t = rememberInfiniteTransition(label = "pulse")
    val p by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2200, easing = LinearOutSlowInEasing)), label = "p")
    val p2 by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2200, delayMillis = 1100, easing = LinearOutSlowInEasing)), label = "p2")
    Box(contentAlignment = Alignment.Center, modifier = Modifier.size(size * 2f)) {
        if (pulsing) {
            for (v in listOf(p, p2)) {
                Box(Modifier.size(size).scale(1f + v * 0.9f).alpha((1f - v) * 0.35f).clip(CircleShape)
                    .border(2.dp, Color.White, CircleShape))
            }
        }
        Box(Modifier.size(size + 8.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.12f)), contentAlignment = Alignment.Center) {
            Avatar(name, seed, size, photo)
        }
    }
}

@Composable
fun QualityBadge(q: Quality?) {
    val level = q?.level ?: 0
    val (label, color) = when (level) {
        4 -> "Excellent" to Brand.Emerald500
        3 -> "Good" to Color(0xFF84CC16)
        2 -> "Fair" to Brand.Amber500
        1 -> "Poor" to Brand.Red500
        else -> "HD voice" to Color.White.copy(alpha = 0.7f)
    }
    Row(
        Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.10f)).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            for (i in 1..4) Box(Modifier.width(3.dp).height((4 + i * 3).dp).clip(RoundedCornerShape(1.dp))
                .background(if (level == 0 || i <= level) color else Color.White.copy(alpha = 0.22f)))
        }
        Spacer(Modifier.width(8.dp))
        Text(label, color = OnCall, fontSize = 12.sp, fontWeight = FontWeight.Medium)
        if (q?.rttMs != null && level > 0) Text("  ·  ${q.rttMs} ms", color = OnCallDim, fontSize = 12.sp)
    }
}

// ============================================================================ Incoming
@Composable
fun IncomingCallScreen(call: ActiveCall, displayName: String?, photo: String?, onAnswer: () -> Unit, onDecline: () -> Unit, onQuickReply: (String) -> Unit) {
    val haptic = rememberHaptic()
    var showReplies by remember { mutableStateOf(false) }
    val title = displayName ?: Phone.pretty(call.number)
    CallBackdrop(accent = Brand.Emerald500.copy(alpha = 0.8f)) {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(28.dp))
            Row(
                Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.10f)).padding(horizontal = 14.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Icon(Icons.Rounded.Call, null, tint = Brand.Emerald500, modifier = Modifier.size(14.dp))
                Spacer(Modifier.width(6.dp))
                Text(if (call.did != null) "Otodial call to ${Phone.pretty(call.did)}" else "Incoming Otodial call", color = OnCall, fontSize = 13.sp)
            }
            Spacer(Modifier.weight(0.6f))
            PulsingAvatar(displayName, call.number, photo, pulsing = true, size = 120.dp)
            Spacer(Modifier.height(8.dp))
            Text(title, color = OnCall, fontSize = 34.sp, fontWeight = FontWeight.Normal, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
            if (displayName != null) {
                Spacer(Modifier.height(6.dp))
                Text(Phone.pretty(call.number), color = OnCallDim, fontSize = 17.sp)
            }
            Spacer(Modifier.height(10.dp))
            val connecting = call.fromPush && !call.engineSession
            Text(if (call.answered && connecting) "Connecting…" else "Incoming call", color = OnCallDim, fontSize = 15.sp)
            Spacer(Modifier.weight(1f))

            AnimatedVisibility(showReplies, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
                Column(Modifier.fillMaxWidth().padding(bottom = 20.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("Can't talk now. I'll call you back.", "I'm in a meeting — text me?", "On my way.", "Call me later.").forEach { r ->
                        Text(r, color = OnCall, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp))
                            .background(Color.White.copy(alpha = 0.12f)).clickable { haptic(Haptic.CONFIRM); onQuickReply(r) }
                            .padding(horizontal = 18.dp, vertical = 14.dp))
                    }
                }
            }
            Row(Modifier.fillMaxWidth().padding(bottom = 36.dp), horizontalArrangement = Arrangement.SpaceBetween, verticalAlignment = Alignment.Bottom) {
                CallActionCircle(Icons.Rounded.CallEnd, "Decline", Brand.Red500, size = 76) { haptic(Haptic.REJECT); onDecline() }
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Box(Modifier.size(56.dp).clip(CircleShape).background(Color.White.copy(alpha = if (showReplies) 0.28f else 0.14f))
                        .clickable { haptic(Haptic.TICK); showReplies = !showReplies }, contentAlignment = Alignment.Center) {
                        Icon(Icons.Rounded.Sms, "Reply with message", tint = OnCall)
                    }
                    Spacer(Modifier.height(8.dp)); Text("Message", color = OnCallDim, fontSize = 13.sp)
                }
                SwipeAnswerButton(onAnswer = { haptic(Haptic.CONFIRM); onAnswer() })
            }
        }
    }
}

/** Green answer button that gently bobs; tap or swipe up to answer. */
@Composable
private fun SwipeAnswerButton(onAnswer: () -> Unit) {
    val t = rememberInfiniteTransition(label = "bob")
    val bob by t.animateFloat(0f, -10f, infiniteRepeatable(tween(700, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "bob")
    var drag by remember { mutableFloatStateOf(0f) }
    var done by remember { mutableStateOf(false) }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(Icons.Rounded.KeyboardArrowUp, null, tint = OnCallDim, modifier = Modifier.offset { IntOffset(0, bob.roundToInt()) })
        Box(
            Modifier.offset { IntOffset(0, (if (drag < 0) drag else bob * 0.6f).roundToInt()) }
                .size(76.dp).clip(CircleShape).background(Brand.Emerald500)
                .pointerInput(Unit) {
                    detectVerticalDragGestures(
                        onDragEnd = { if (drag < -140f && !done) { done = true; onAnswer() }; drag = 0f },
                        onDragCancel = { drag = 0f },
                    ) { _, dy -> drag = (drag + dy).coerceIn(-260f, 0f) }
                }
                .clickable { if (!done) { done = true; onAnswer() } },
            contentAlignment = Alignment.Center,
        ) { Icon(Icons.Rounded.Call, "Answer", tint = Color.White, modifier = Modifier.size(32.dp)) }
        Spacer(Modifier.height(8.dp)); Text("Answer", color = OnCallDim, fontSize = 13.sp)
    }
}

@Composable
private fun CallActionCircle(icon: ImageVector, label: String, bg: Color, size: Int = 72, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    Column(horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.pressScale(src, 0.9f).size(size.dp).clip(CircleShape).background(bg)
            .clickable(interactionSource = src, indication = ripple(color = Color.White), onClick = onClick), contentAlignment = Alignment.Center) {
            Icon(icon, label, tint = Color.White, modifier = Modifier.size((size * 0.42f).dp))
        }
        Spacer(Modifier.height(8.dp)); Text(label, color = OnCallDim, fontSize = 13.sp)
    }
}

// ============================================================================ In call
@Composable
fun InCallScreen(
    call: ActiveCall, displayName: String?, photo: String?, quality: Quality?,
    onHangup: () -> Unit, onMute: (Boolean) -> Unit, onHold: (Boolean) -> Unit, onDtmf: (Char) -> Unit,
    onSaveContact: () -> Unit, onMinimize: () -> Unit,
) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    val audio by CallAudio.state.collectAsState()
    var keypad by rememberSaveable(call.id) { mutableStateOf(com.otodial.app.data.DemoData.keypadOpen) }
    var dtmfDigits by rememberSaveable(call.id) { mutableStateOf(if (com.otodial.app.data.DemoData.keypadOpen) "1042#" else "") }
    var routeSheet by remember { mutableStateOf(false) }
    val title = displayName ?: Phone.pretty(call.number)
    val ended = call.state == CallState.ENDED
    val active = call.state == CallState.ACTIVE

    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(active) { while (active) { now = SystemClock.elapsedRealtime(); delay(500) } }
    val status = when {
        ended -> call.error?.let { "Call ended · $it" } ?: if (call.connectedAtElapsed > 0) "Call ended" else "Call ended"
        call.held -> "On hold"
        active && call.connectedAtElapsed > 0 -> Fmt.timer((now - call.connectedAtElapsed) / 1000)
        call.state == CallState.RINGING -> "Ringing…"
        call.state == CallState.INCOMING -> "Connecting…"
        call.state == CallState.CONNECTING -> "Connecting…"
        else -> "Calling…"
    }

    CallBackdrop(accent = if (ended) Brand.Red500.copy(alpha = 0.5f) else Brand.Indigo500) {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            // Top bar
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                IconButton(onClick = onMinimize) { Icon(Icons.Rounded.KeyboardArrowDown, "Minimise", tint = OnCall) }
                Spacer(Modifier.weight(1f))
                AnimatedVisibility(active, enter = fadeIn(), exit = fadeOut()) { QualityBadge(quality) }
                Spacer(Modifier.weight(1f))
                Box(Modifier.size(48.dp))
            }

            // Caller block: shrinks when the keypad is open so name, number and timer stay visible.
            val compact = keypad
            AnimatedContent(compact, transitionSpec = { (fadeIn(tween(220)) togetherWith fadeOut(tween(160))).using(SizeTransform(clip = false)) }, label = "hdr") { c ->
                if (!c) Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.fillMaxWidth()) {
                    Spacer(Modifier.height(24.dp))
                    PulsingAvatar(displayName, call.number, photo, pulsing = !active && !ended, size = 108.dp)
                    Text(title, color = OnCall, fontSize = 32.sp, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (displayName != null) { Spacer(Modifier.height(4.dp)); Text(Phone.pretty(call.number), color = OnCallDim, fontSize = 16.sp) }
                    Spacer(Modifier.height(10.dp))
                    StatusLine(status, active && !call.held, ended)
                } else Row(Modifier.fillMaxWidth().padding(top = 12.dp, bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(displayName, call.number, 52.dp, photo)
                    Spacer(Modifier.width(14.dp))
                    Column(Modifier.weight(1f)) {
                        Text(title, color = OnCall, fontSize = 20.sp, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (displayName != null) "${Phone.pretty(call.number)}  ·  $status" else status, color = OnCallDim, fontSize = 14.sp, maxLines = 1)
                    }
                }
            }

            Spacer(Modifier.weight(1f))

            AnimatedContent(keypad, transitionSpec = {
                (slideInVertically(tween(260, easing = FastOutSlowInEasing)) { it / 3 } + fadeIn(tween(200))) togetherWith
                    (slideOutVertically(tween(200)) { it / 4 } + fadeOut(tween(150)))
            }, label = "body") { k ->
                if (k) InCallKeypad(dtmfDigits) { d -> haptic(Haptic.TICK); dtmfDigits += d; onDtmf(d) }
                else ControlsGrid(
                    call = call, ended = ended, route = audio.route, available = audio.available,
                    onMute = { haptic(Haptic.TICK); onMute(!call.muted) },
                    onKeypad = { haptic(Haptic.TICK); keypad = true },
                    onAudio = {
                        haptic(Haptic.TICK)
                        if (audio.available.size > 2) routeSheet = true
                        else CallAudio.setRoute(ctx, if (audio.route == CallAudio.SPEAKER) CallAudio.EARPIECE else CallAudio.SPEAKER)
                    },
                    onHold = { haptic(Haptic.TICK); onHold(!call.held) },
                    onSave = onSaveContact,
                    onCopy = { ctx.copyToClipboard("Number", call.number); haptic(Haptic.CONFIRM) },
                )
            }

            Spacer(Modifier.height(20.dp))
            Box(Modifier.fillMaxWidth().padding(bottom = 28.dp), contentAlignment = Alignment.Center) {
                val src = remember { MutableInteractionSource() }
                Box(Modifier.pressScale(src, 0.9f).size(width = 92.dp, height = 68.dp).clip(RoundedCornerShape(34.dp))
                    .background(if (ended) Color.White.copy(alpha = 0.15f) else Brand.Red500)
                    .clickable(interactionSource = src, indication = ripple(color = Color.White), enabled = !ended) { haptic(Haptic.REJECT); onHangup() },
                    contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.CallEnd, "End call", tint = Color.White, modifier = Modifier.size(32.dp))
                }
                if (keypad) Text("Hide", color = OnCall, fontWeight = FontWeight.Medium, modifier = Modifier.align(Alignment.CenterEnd)
                    .clip(RoundedCornerShape(50)).clickable { keypad = false }.padding(horizontal = 18.dp, vertical = 12.dp))
            }
        }
    }

    if (routeSheet) AudioRouteSheet(audio.route, audio.available, audio.bluetoothName, onPick = { CallAudio.setRoute(ctx, it); routeSheet = false }, onDismiss = { routeSheet = false })
}

@Composable
private fun StatusLine(text: String, live: Boolean, ended: Boolean) {
    Row(verticalAlignment = Alignment.CenterVertically) {
        if (live) {
            val t = rememberInfiniteTransition(label = "live")
            val a by t.animateFloat(1f, 0.3f, infiniteRepeatable(tween(900), RepeatMode.Reverse), label = "a")
            StatusDot(Brand.Emerald500.copy(alpha = a)); Spacer(Modifier.width(8.dp))
        }
        Text(text, color = if (ended) Color(0xFFFCA5A5) else OnCallDim, fontSize = 17.sp, fontWeight = if (live) FontWeight.Medium else FontWeight.Normal,
            style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"))
    }
}

@Composable
private fun ControlsGrid(
    call: ActiveCall, ended: Boolean, route: String, available: List<String>,
    onMute: () -> Unit, onKeypad: () -> Unit, onAudio: () -> Unit, onHold: () -> Unit, onSave: () -> Unit, onCopy: () -> Unit,
) {
    val canMedia = !ended && call.state in setOf(CallState.ACTIVE, CallState.RINGING, CallState.DIALING, CallState.CONNECTING)
    val audioIcon = when (route) { CallAudio.SPEAKER -> Icons.Rounded.VolumeUp; CallAudio.BLUETOOTH -> Icons.Rounded.BluetoothAudio; CallAudio.HEADSET -> Icons.Rounded.Headset; else -> Icons.Rounded.PhoneInTalk }
    val audioLabel = if (available.size > 2) when (route) { CallAudio.SPEAKER -> "Speaker"; CallAudio.BLUETOOTH -> "Bluetooth"; CallAudio.HEADSET -> "Headset"; else -> "Phone" } else "Speaker"
    Column(verticalArrangement = Arrangement.spacedBy(18.dp), modifier = Modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            ToggleControl(if (call.muted) Icons.Rounded.MicOff else Icons.Rounded.Mic, if (call.muted) "Unmute" else "Mute", call.muted, canMedia, onMute)
            ToggleControl(Icons.Rounded.Dialpad, "Keypad", false, call.state == CallState.ACTIVE, onKeypad)
            ToggleControl(audioIcon, audioLabel, route != CallAudio.EARPIECE, !ended, onAudio)
        }
        Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.SpaceEvenly) {
            ToggleControl(if (call.held) Icons.Rounded.PlayArrow else Icons.Rounded.Pause, if (call.held) "Resume" else "Hold", call.held, call.state == CallState.ACTIVE, onHold)
            ToggleControl(Icons.Rounded.PersonAddAlt1, "Add contact", false, true, onSave)
            ToggleControl(Icons.Rounded.ContentCopy, "Copy number", false, true, onCopy)
        }
    }
}

@Composable
private fun ToggleControl(icon: ImageVector, label: String, on: Boolean, enabled: Boolean, onClick: () -> Unit) {
    val src = remember { MutableInteractionSource() }
    val bg by animateColorAsState(if (on) Color.White else Color.White.copy(alpha = 0.12f), label = "bg")
    val fg by animateColorAsState(if (on) Brand.Indigo950 else Color.White, label = "fg")
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.width(96.dp).alpha(if (enabled) 1f else 0.38f)) {
        Box(Modifier.pressScale(src, 0.9f).size(70.dp).clip(CircleShape).background(bg)
            .clickable(interactionSource = src, indication = ripple(color = if (on) Brand.Indigo500 else Color.White), enabled = enabled, onClick = onClick),
            contentAlignment = Alignment.Center) { Icon(icon, label, tint = fg, modifier = Modifier.size(28.dp)) }
        Spacer(Modifier.height(8.dp))
        Text(label, color = OnCallDim, fontSize = 12.5.sp, maxLines = 1)
    }
}

private val DTMF = listOf("1" to "", "2" to "ABC", "3" to "DEF", "4" to "GHI", "5" to "JKL", "6" to "MNO", "7" to "PQRS", "8" to "TUV", "9" to "WXYZ", "*" to "", "0" to "+", "#" to "")

/** Google Voice-style in-call pad (matches web InCallKeypad, f4f26ca): running digits on top, compact keys, caller stays visible. */
@Composable
fun InCallKeypad(digits: String, onDigit: (Char) -> Unit) {
    val tone = rememberDtmfTone()
    Column(Modifier.fillMaxWidth().widthIn(max = 340.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().heightIn(min = 44.dp).padding(bottom = 14.dp), contentAlignment = Alignment.Center) {
            if (digits.isEmpty()) Text("Enter extension", color = Color.White.copy(alpha = 0.4f), fontSize = 14.sp)
            else Text(digits.takeLast(18), color = OnCall, fontSize = 28.sp, fontWeight = FontWeight.Light, letterSpacing = 5.sp, maxLines = 1)
        }
        for (row in DTMF.chunked(3)) {
            Row(Modifier.fillMaxWidth().padding(vertical = 6.dp), horizontalArrangement = Arrangement.SpaceEvenly) {
                for ((d, letters) in row) {
                    val src = remember { MutableInteractionSource() }
                    val pressed by src.collectIsPressedAsState()
                    val bg by animateColorAsState(if (pressed) Color.White else Color.White.copy(alpha = 0.15f), tween(90), label = "k")
                    val fg = if (pressed) Brand.Slate900 else Color.White
                    Column(
                        Modifier.pressScale(src, 0.93f).size(68.dp).clip(CircleShape).background(bg)
                            .clickable(interactionSource = src, indication = null) { tone(d[0]); onDigit(d[0]) },
                        horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center,
                    ) {
                        Text(d, color = fg, fontSize = if (d == "*" || d == "#") 29.sp else 27.sp, lineHeight = 28.sp)
                        if (letters.isNotEmpty()) Text(letters, color = fg.copy(alpha = 0.6f), fontSize = 9.5.sp, fontWeight = FontWeight.SemiBold, letterSpacing = 1.6.sp, lineHeight = 10.sp)
                    }
                }
            }
        }
    }
}


@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AudioRouteSheet(route: String, available: List<String>, btName: String?, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(onDismissRequest = onDismiss, containerColor = Color(0xFF151A35), contentColor = Color.White) {
        Text("Audio output", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        for (r in available) {
            val (icon, label) = when (r) {
                CallAudio.SPEAKER -> Icons.Rounded.VolumeUp to "Speaker"
                CallAudio.BLUETOOTH -> Icons.Rounded.BluetoothAudio to (btName ?: "Bluetooth")
                CallAudio.HEADSET -> Icons.Rounded.Headset to "Wired headset"
                else -> Icons.Rounded.PhoneInTalk to "Phone"
            }
            Row(Modifier.fillMaxWidth().clickable { onPick(r) }.padding(horizontal = 24.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(icon, null, tint = if (r == route) Brand.Indigo300 else Color.White)
                Spacer(Modifier.width(18.dp))
                Text(label, modifier = Modifier.weight(1f), fontSize = 16.sp)
                if (r == route) Icon(Icons.Rounded.Check, null, tint = Brand.Indigo300)
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

/** Short local DTMF feedback tone (DTMF is actually sent in-band by the engine via RFC 2833). */
@Composable
fun rememberDtmfTone(): (Char) -> Unit {
    val ctx = LocalContext.current
    val gen = remember {
        try { android.media.ToneGenerator(android.media.AudioManager.STREAM_DTMF, 70) } catch (_: Exception) { null }
    }
    DisposableEffect(Unit) { onDispose { gen?.release() } }
    return remember(gen) {
        { c: Char ->
            val sys = android.provider.Settings.System.getInt(ctx.contentResolver, android.provider.Settings.System.DTMF_TONE_WHEN_DIALING, 1) == 1
            val tone = when (c) {
                in '0'..'9' -> android.media.ToneGenerator.TONE_DTMF_0 + (c - '0')
                '*' -> android.media.ToneGenerator.TONE_DTMF_S
                '#' -> android.media.ToneGenerator.TONE_DTMF_P
                else -> -1
            }
            if (sys && tone >= 0) gen?.startTone(tone, 120)
        }
    }
}

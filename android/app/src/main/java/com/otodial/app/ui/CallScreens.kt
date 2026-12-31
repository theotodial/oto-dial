package com.otodial.app.ui

import android.os.SystemClock
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.detectHorizontalDragGestures
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.VolumeUp
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.draw.scale
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.CustomAccessibilityAction
import androidx.compose.ui.semantics.customActions
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.IntOffset
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.CallAudio
import com.otodial.app.data.ConferenceParticipant
import com.otodial.app.data.Phone
import com.otodial.app.data.Api
import com.otodial.app.data.RecordingIntent
import com.otodial.app.data.RecordingSync
import com.otodial.app.data.RecordingStateResponse
import com.otodial.app.data.parseConferenceParticipants
import com.otodial.app.data.parseConferenceId
import com.otodial.app.data.parseRecordingState
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Quality
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlin.math.roundToInt

/** Call surfaces are intentionally always night-styled; these are the only fixed colours and they never depend on the app theme. */
private object CallInk {
    val fg = Color.White
    val dim = Color.White.copy(alpha = 0.64f)
    val glass = Color.White.copy(alpha = 0.10f)
    val glassStroke = Color.White.copy(alpha = 0.10f)
    val on = Color.White
    val onFg = Color(0xFF1B1745)
    val good = Color(0xFF34D399)
    val fair = Color(0xFFFBBF24)
    val bad = Color(0xFFFF6B7D)
    val end = Color(0xFFF0384F)
    val recRed = Color(0xFFFF3B30)
}

@Composable
fun AuroraBackdrop(accent: Color = Brand.Indigo500, animate: Boolean = true, content: @Composable BoxScope.() -> Unit) {
    val t = rememberInfiniteTransition(label = "aurora")
    val a by if (animate) t.animateFloat(0f, 1f, infiniteRepeatable(tween(9000, easing = LinearEasing), RepeatMode.Reverse), label = "a") else remember { mutableFloatStateOf(0.4f) }
    val b by if (animate) t.animateFloat(0f, 1f, infiniteRepeatable(tween(13000, easing = LinearEasing), RepeatMode.Reverse), label = "b") else remember { mutableFloatStateOf(0.6f) }
    Box(Modifier.fillMaxSize().background(Brand.callBg)) {
        Canvas(Modifier.fillMaxSize()) {
            fun orb(c: Color, al: Float, x: Float, y: Float, r: Float) =
                drawCircle(Brush.radialGradient(listOf(c.copy(alpha = al), Color.Transparent), center = Offset(x, y), radius = r), radius = r, center = Offset(x, y))
            orb(accent, 0.50f, size.width * (0.1f + 0.5f * a), size.height * 0.18f, size.width * 0.95f)
            orb(Brand.Purple, 0.40f, size.width * (0.95f - 0.5f * b), size.height * (0.5f + 0.1f * a), size.width * 0.85f)
            orb(Brand.Teal, 0.16f, size.width * 0.5f, size.height * 1.02f, size.width * 0.9f)
        }
        content()
    }
}

/** Single circular caller avatar; only a subtle pulse ring while connecting. */
@Composable
fun OrbitAvatar(name: String?, seed: String, photo: String?, connecting: Boolean, size: Dp = 116.dp, animate: Boolean = true) {
    val pulse = if (connecting && animate) {
        val t = rememberInfiniteTransition(label = "callPulse")
        val v by t.animateFloat(0f, 1f, infiniteRepeatable(tween(2000, easing = LinearOutSlowInEasing)), label = "p")
        v
    } else 0.35f
    Box(Modifier.size(size + 28.dp), contentAlignment = Alignment.Center) {
        if (connecting) Canvas(Modifier.fillMaxSize()) {
            val radius = size.toPx() / 2f + 3.dp.toPx() + pulse * 10.dp.toPx()
            drawCircle(Color.White.copy(alpha = (1f - pulse) * 0.30f), radius = radius, style = Stroke(1.5.dp.toPx()))
        }
        Avatar(name, seed, size, photo, shape = CircleShape)
    }
}

@Composable
fun QualityChip(q: Quality?) {
    val level = q?.level ?: 0
    val color = when (level) { 4, 3 -> CallInk.good; 2 -> CallInk.fair; 1 -> CallInk.bad; else -> CallInk.dim }
    Row(Modifier.clip(RoundedCornerShape(50)).background(CallInk.glass).padding(horizontal = 12.dp, vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Row(verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(2.dp)) {
            for (i in 1..4) Box(Modifier.width(3.dp).height((4 + i * 3).dp).clip(RoundedCornerShape(1.dp)).background(if (level == 0 || i <= level) color else Color.White.copy(alpha = 0.2f)))
        }
        Spacer(Modifier.width(8.dp))
        Text(if (q == null) "HD voice" else q.label, color = CallInk.fg, fontSize = 12.sp, fontWeight = FontWeight.SemiBold)
        if (q?.rttMs != null) Text("  ${q.rttMs} ms", color = CallInk.dim, fontSize = 12.sp, style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"))
        if (q?.path == "relay") Text(" · relay", color = CallInk.dim, fontSize = 12.sp)
    }
}

// ================================================================================== Incoming
@Composable
fun IncomingCallScreen(call: ActiveCall, displayName: String?, photo: String?, onAnswer: () -> Unit, onDecline: () -> Unit, onQuickReply: (String) -> Unit, animate: Boolean = true) {
    val haptic = rememberHaptic()
    var replies by remember { mutableStateOf(false) }
    val title = displayName ?: Phone.pretty(call.number)
    AuroraBackdrop(accent = Color(0xFF10B981), animate = animate) {
      BoxWithConstraints(Modifier.fillMaxSize().systemBarsPadding()) {
        val compact = maxHeight < 720.dp
        val avatarSize = when {
            replies && compact -> 60.dp
            replies -> 88.dp
            compact -> 100.dp
            else -> 136.dp
        }
        Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).height(IntrinsicSize.Min).padding(horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(if (compact) 12.dp else 22.dp))
            Row(Modifier.clip(RoundedCornerShape(50)).background(CallInk.glass).padding(horizontal = 14.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
                LogoMark(18.dp)
                Spacer(Modifier.width(8.dp))
                Text(if (call.did != null) "To your line ${Phone.pretty(call.did)}" else "Incoming Otodial call", color = CallInk.fg, fontSize = 13.sp)
            }
            Spacer(Modifier.weight(0.5f))
            OrbitAvatar(displayName, call.number, photo, connecting = true, size = avatarSize, animate = animate)
            Text(title, color = CallInk.fg, fontSize = if (compact) 28.sp else 34.sp, lineHeight = if (compact) 34.sp else 40.sp, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.padding(top = 4.dp))
            if (displayName != null) Text(Phone.pretty(call.number), color = CallInk.dim, fontSize = 17.sp, modifier = Modifier.padding(top = 4.dp))
            Spacer(Modifier.height(10.dp))
            Text(if (call.answered && call.fromPush && !call.engineSession) "Connecting securely…" else "is calling you", color = CallInk.dim, fontSize = 15.sp)
            Spacer(Modifier.weight(1f))
            AnimatedVisibility(replies, enter = fadeIn() + expandVertically(), exit = fadeOut() + shrinkVertically()) {
                Column(Modifier.fillMaxWidth().padding(bottom = 16.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    listOf("Can't talk now. I'll call you back.", "In a meeting, text me?", "On my way.", "Call me later.").forEach { r ->
                        Text(r, color = CallInk.fg, modifier = Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(CallInk.glass)
                            .clickable { haptic(Haptic.CONFIRM); onQuickReply(r) }.padding(horizontal = 18.dp, vertical = if (compact) 9.dp else 14.dp))
                    }
                }
            }
            TextButton(onClick = { haptic(Haptic.TICK); replies = !replies }) {
                Icon(Icons.Rounded.Sms, null, tint = CallInk.fg, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(8.dp))
                Text(if (replies) "Hide replies" else "Reply with a text", color = CallInk.fg)
            }
            Spacer(Modifier.height(10.dp))
            SlideToAnswer(onAnswer = { haptic(Haptic.CONFIRM); onAnswer() }, onDecline = { haptic(Haptic.REJECT); onDecline() }, animate = animate)
            Spacer(Modifier.height(if (compact) 14.dp else 30.dp))
        }
      }
    }
}

/** Otodial's answer track: drag the orb right to answer, left to decline (tap the ends works too; a11y actions included). */
@Composable
fun SlideToAnswer(onAnswer: () -> Unit, onDecline: () -> Unit, animate: Boolean = true) {
    var width by remember { mutableIntStateOf(0) }
    var drag by remember { mutableFloatStateOf(0f) }
    var done by remember { mutableStateOf(false) }
    val density = LocalDensity.current
    val knob = 60.dp
    val knobPx = with(density) { knob.toPx() }
    val max = ((width - knobPx) / 2f).coerceAtLeast(1f)
    val t = rememberInfiniteTransition(label = "nudge")
    val nudge by if (animate) t.animateFloat(-6f, 6f, infiniteRepeatable(tween(900, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "n") else remember { mutableFloatStateOf(0f) }
    val frac = (drag / max).coerceIn(-1f, 1f)
    fun fire(answer: Boolean) { if (!done) { done = true; if (answer) onAnswer() else onDecline() } }
    Box(Modifier.fillMaxWidth().height(76.dp).clip(RoundedCornerShape(38.dp))
        .background(Brush.horizontalGradient(listOf(CallInk.end.copy(alpha = 0.25f + 0.35f * (-frac).coerceAtLeast(0f)), CallInk.glass, CallInk.good.copy(alpha = 0.25f + 0.35f * frac.coerceAtLeast(0f)))))
        .border(1.dp, CallInk.glassStroke, RoundedCornerShape(38.dp))
        .onSizeChanged { width = it.width }
        .semantics { customActions = listOf(CustomAccessibilityAction("Answer") { fire(true); true }, CustomAccessibilityAction("Decline") { fire(false); true }) },
        contentAlignment = Alignment.Center) {
        Row(Modifier.fillMaxWidth().padding(horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.weight(1f).height(knob).clip(RoundedCornerShape(32.dp)).clickable { fire(false) }, contentAlignment = Alignment.CenterStart) {
                Row(Modifier.padding(start = 12.dp).alpha(1f - kotlin.math.abs(frac)), verticalAlignment = Alignment.CenterVertically) {
                    Icon(painter = androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.ic_call_end), contentDescription = "Decline", tint = CallInk.bad, modifier = Modifier.size(23.dp))
                    Spacer(Modifier.width(5.dp))
                    Text("Decline", color = CallInk.fg, fontSize = 13.sp, maxLines = 1)
                }
            }
            Spacer(Modifier.width(knob))
            Box(Modifier.weight(1f).height(knob).clip(RoundedCornerShape(32.dp)).clickable { fire(true) }, contentAlignment = Alignment.CenterEnd) {
                Row(Modifier.padding(end = 12.dp).alpha(1f - kotlin.math.abs(frac)), verticalAlignment = Alignment.CenterVertically) {
                    Text("Answer", color = CallInk.fg, fontSize = 13.sp, maxLines = 1)
                    Spacer(Modifier.width(5.dp))
                    Icon(Icons.Rounded.Call, "Answer", tint = CallInk.good, modifier = Modifier.size(23.dp))
                }
            }
        }
        Box(Modifier.offset { IntOffset((if (drag == 0f) nudge * density.density else drag).roundToInt(), 0) }.size(knob).clip(CircleShape)
            .background(Brush.linearGradient(listOf(Color(0xFF10B981), Color(0xFF0EA5A4))))
            .pointerInput(max) {
                detectHorizontalDragGestures(
                    onDragEnd = { when { drag > max * 0.7f -> fire(true); drag < -max * 0.7f -> fire(false) }; drag = 0f },
                    onDragCancel = { drag = 0f },
                ) { _, dx -> drag = (drag + dx).coerceIn(-max, max) }
            }, contentAlignment = Alignment.Center) {
            if (frac < -0.3f) Icon(painter = androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.ic_call_end), contentDescription = null, tint = Color.White, modifier = Modifier.size(28.dp))
            else Icon(Icons.Rounded.Call, null, tint = Color.White, modifier = Modifier.size(28.dp))
        }
    }
}

// ================================================================================== In call (ActiveCallScreen)
@Composable
fun InCallScreen(
    call: ActiveCall, displayName: String?, photo: String?, quality: Quality?,
    audioRoute: String, audioAvailable: List<String>, btName: String?,
    onHangup: () -> Unit, onMute: (Boolean) -> Unit, onHold: (Boolean) -> Unit, onDtmf: (Char) -> Unit,
    onAudioRoute: (String) -> Unit, onSaveContact: () -> Unit, onMinimize: () -> Unit,
    keypadInitially: Boolean = false, initialDigits: String = "", animate: Boolean = true,
) {
    val ctx = LocalContext.current
    val haptic = rememberHaptic()
    var keypad by rememberSaveable(call.id) { mutableStateOf(keypadInitially) }
    var digits by rememberSaveable(call.id) { mutableStateOf(initialDigits) }
    var routeSheet by remember { mutableStateOf(false) }
    var conferenceSheet by remember { mutableStateOf(false) }
    val title = displayName ?: Phone.pretty(call.number)
    val ended = call.state == CallState.ENDED
    val active = call.state == CallState.ACTIVE
    var now by remember { mutableLongStateOf(SystemClock.elapsedRealtime()) }
    LaunchedEffect(active) { while (active) { now = SystemClock.elapsedRealtime(); delay(500) } }
    val status = when {
        ended -> call.error?.let { "Call ended · $it" } ?: "Call ended"
        call.held -> "On hold"
        active && call.connectedAtElapsed > 0 -> Fmt.timer(((now - call.connectedAtElapsed) / 1000).coerceAtLeast(0))
        active -> "Connected"
        call.state == CallState.RINGING -> "Ringing…"
        call.state == CallState.INCOMING || call.state == CallState.CONNECTING -> "Connecting…"
        else -> "Calling…"
    }

    // Recording state
    var recordingActive by remember { mutableStateOf(false) }
    var recordingStartedAt by remember { mutableStateOf<String?>(null) }
    var recordingTimer by remember { mutableStateOf(0L) }
    val api = remember { Api(ctx.applicationContext) }
    val scope = rememberCoroutineScope()

    // Fetch recording state when call becomes connected, reset when call.id changes
    LaunchedEffect(key1 = call.id, key2 = active) {
        if (active) {
            val callId = call.id.ifBlank { "active" }
            val res = api.request("GET", "/api/recordings/calls/${api.encodePath(callId)}/state")
            if (res.ok) res.json?.let { state ->
                val parsed = parseRecordingState(state)
                recordingActive = parsed.active
                recordingStartedAt = parsed.startedAt
                if (parsed.active && parsed.startedAt != null) {
                    try {
                        val start = java.time.Instant.parse(parsed.startedAt).toEpochMilli()
                        val elapsed = (System.currentTimeMillis() - start) / 1000
                        recordingTimer = elapsed.coerceAtLeast(0)
                    } catch (_: Exception) { recordingTimer = 0 }
                }
            }
            // Apply pre-call intent
            val intent = RecordingIntent.nextCall
            if (intent != null) {
                RecordingIntent.nextCall = null
                if (intent && !recordingActive) {
                    scope.launch { api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/start") }
                    recordingActive = true
                } else if (!intent && recordingActive) {
                    scope.launch { api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/stop") }
                    recordingActive = false
                }
            }
        } else {
            recordingActive = false
            recordingTimer = 0
            recordingStartedAt = null
        }
    }

    // Recording timer
    LaunchedEffect(recordingActive) {
        if (recordingActive) {
            var elapsed = recordingTimer
            while (recordingActive) {
                delay(1000)
                elapsed++
                recordingTimer = elapsed
            }
        } else {
            recordingTimer = 0
        }
    }

    // Trigger sync after call ends
    LaunchedEffect(ended) {
        if (ended) {
            delay(20_000)
            val sync = RecordingSync(ctx.applicationContext)
            scope.launch { sync.syncPending() }
        }
    }

    AuroraBackdrop(accent = if (ended) CallInk.end.copy(alpha = 0.6f) else Brand.Indigo500, animate = animate) {
      BoxWithConstraints(Modifier.fillMaxSize().systemBarsPadding(), contentAlignment = Alignment.TopCenter) {
        val compact = maxHeight < 720.dp
        Column(Modifier.fillMaxSize().padding(horizontal = 22.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            // Top bar: minimize + quality
            Row(Modifier.fillMaxWidth().padding(top = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                GlassIcon(Icons.Rounded.KeyboardArrowDown, "Minimise call", onMinimize)
                Spacer(Modifier.weight(1f))
                AnimatedVisibility(active, enter = fadeIn(), exit = fadeOut()) { QualityChip(quality) }
                Spacer(Modifier.weight(1f))
                Spacer(Modifier.size(44.dp))
            }

            BoxWithConstraints(Modifier.widthIn(max = 480.dp).fillMaxWidth().weight(1f)) {
            Column(Modifier.fillMaxWidth().verticalScroll(rememberScrollState()).heightIn(min = maxHeight).height(IntrinsicSize.Min),
                horizontalAlignment = Alignment.CenterHorizontally) {
            // Caller header (collapses when keypad open)
            AnimatedContent(keypad, transitionSpec = { (fadeIn(tween(220)) togetherWith fadeOut(tween(160))).using(SizeTransform(clip = false)) }, label = "hdr") { k ->
                if (!k) Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                    Spacer(Modifier.height(if (compact) 8.dp else 32.dp))
                    OrbitAvatar(displayName, call.number, photo, connecting = !active && !ended, size = if (compact) 100.dp else 136.dp, animate = animate && !ended)
                    Spacer(Modifier.height(8.dp))
                    Text(title, color = CallInk.fg, fontSize = if (compact) 28.sp else 34.sp, lineHeight = if (compact) 34.sp else 40.sp, textAlign = TextAlign.Center, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    if (displayName != null) Text(Phone.pretty(call.number), color = CallInk.dim, fontSize = 16.sp, modifier = Modifier.padding(top = 4.dp))
                    Spacer(Modifier.height(12.dp))
                    StatusPill(status, live = active && !call.held, ended = ended, held = call.held, recordingActive = recordingActive, recordingTimer = recordingTimer)
                } else Row(Modifier.fillMaxWidth().padding(top = 14.dp).clip(RoundedCornerShape(24.dp)).background(CallInk.glass).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Avatar(displayName, call.number, 48.dp, photo, shape = CircleShape)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(title, color = CallInk.fg, fontSize = 18.sp, fontWeight = FontWeight.SemiBold, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(if (displayName != null) "${Phone.pretty(call.number)} · $status" else status, color = CallInk.dim, fontSize = 13.sp, maxLines = 1, overflow = TextOverflow.Ellipsis,
                            style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"))
                    }
                }
            }

            Spacer(Modifier.height(if (compact) 12.dp else 24.dp))
            Spacer(Modifier.weight(1f))

            // Primary control grid (2 rows × 3 cols) or keypad
            AnimatedContent(keypad, transitionSpec = {
                (slideInVertically(tween(260, easing = FastOutSlowInEasing)) { it / 3 } + fadeIn(tween(200))) togetherWith (slideOutVertically(tween(200)) { it / 4 } + fadeOut(tween(150)))
            }, label = "body") { k ->
                if (k) {
                    InCallKeypad(digits) { d -> haptic(Haptic.TICK); digits += d; onDtmf(d) }
                } else {
                    val canMedia = !ended && call.state in setOf(CallState.ACTIVE, CallState.RINGING, CallState.DIALING, CallState.CONNECTING)
                    val (aIcon, aLabel) = routeVisual(audioRoute, btName, audioAvailable.size > 2)
                    Column(verticalArrangement = Arrangement.spacedBy(if (compact) 8.dp else 20.dp)) {
                        // Row 1: Mute, Keypad, Speaker
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            GlassControl(
                                icon = if (call.muted) Icons.Rounded.MicOff else Icons.Rounded.Mic,
                                label = if (call.muted) "Muted" else "Mute",
                                on = call.muted,
                                enabled = canMedia,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                onClick = { haptic(Haptic.TICK); onMute(!call.muted) }
                            )
                            GlassControl(
                                icon = Icons.Rounded.Dialpad,
                                label = "Keypad",
                                on = false,
                                enabled = active,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                onClick = { haptic(Haptic.TICK); keypad = true }
                            )
                            GlassControl(
                                icon = aIcon,
                                label = aLabel,
                                on = audioRoute != CallAudio.EARPIECE,
                                enabled = !ended,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                onClick = {
                                    haptic(Haptic.TICK)
                                    if (audioAvailable.size > 2) routeSheet = true else onAudioRoute(if (audioRoute == CallAudio.SPEAKER) CallAudio.EARPIECE else CallAudio.SPEAKER)
                                }
                            )
                        }
                        // Row 2: Hold, Record, Add Call
                        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                            GlassControl(
                                icon = if (call.held) Icons.Rounded.PlayArrow else Icons.Rounded.Pause,
                                label = if (call.held) "Resume" else "Hold",
                                on = call.held,
                                enabled = active,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                onClick = { haptic(Haptic.TICK); onHold(!call.held) }
                            )
                            GlassControl(
                                icon = Icons.Rounded.FiberManualRecord,
                                label = if (recordingActive) "REC ${formatRecTimer(recordingTimer)}" else "Record",
                                on = recordingActive,
                                enabled = active,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                accentColor = if (recordingActive) CallInk.recRed else null,
                                onClick = {
                                    haptic(Haptic.TICK)
                                    scope.launch {
                                        val callId = call.id.ifBlank { "active" }
                                        if (recordingActive) {
                                            val r = api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/stop")
                                            if (r.ok) recordingActive = false
                                        } else {
                                            val r = api.request("POST", "/api/recordings/calls/${api.encodePath(callId)}/start")
                                            if (r.ok) recordingActive = true
                                        }
                                    }
                                }
                            )
                            GlassControl(
                                icon = Icons.Rounded.GroupAdd,
                                label = "Add call",
                                on = conferenceSheet,
                                enabled = active,
                                modifier = Modifier.weight(1f),
                                compact = compact,
                                onClick = { haptic(Haptic.TICK); conferenceSheet = true }
                            )
                        }
                    }
                }
            }

            }
            }
            Spacer(Modifier.height(if (compact) 12.dp else 24.dp))

            // End call button (centered, circular 68dp)
            Box(Modifier.fillMaxWidth().padding(bottom = if (compact) 12.dp else 26.dp), contentAlignment = Alignment.Center) {
                val src = remember { MutableInteractionSource() }
                Box(
                    Modifier
                        .pressScale(src, 0.94f)
                        .size(68.dp)
                        .clip(CircleShape)
                        .background(if (ended) CallInk.glass else CallInk.end)
                        .clickable(interactionSource = src, indication = ripple(color = Color.White), enabled = !ended, role = androidx.compose.ui.semantics.Role.Button) { haptic(Haptic.REJECT); onHangup() },
                    contentAlignment = Alignment.Center
                ) {
                    Icon(painter = androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.ic_call_end), contentDescription = "End call",
                        tint = Color.White, modifier = Modifier.size(32.dp))
                }
                if (keypad) Text("Hide", color = CallInk.fg, fontWeight = FontWeight.Medium, modifier = Modifier.align(Alignment.CenterEnd)
                    .clip(RoundedCornerShape(50)).clickable { keypad = false }.padding(horizontal = 14.dp, vertical = 12.dp))
            }
        }
      }
    }
    if (routeSheet) AudioRouteSheet(audioRoute, audioAvailable, btName, onPick = { onAudioRoute(it); routeSheet = false }, onDismiss = { routeSheet = false })
    if (conferenceSheet) ConferenceSheet(call.id, api = remember { Api(ctx.applicationContext) }, onDismiss = { conferenceSheet = false })
}

private fun formatRecTimer(sec: Long): String {
    val m = sec / 60
    val s = sec % 60
    return "$m:${s.toString().padStart(2, '0')}"
}

private fun routeVisual(route: String, bt: String?, multi: Boolean): Pair<ImageVector, String> = when (route) {
    CallAudio.SPEAKER -> Icons.AutoMirrored.Rounded.VolumeUp to "Speaker"
    CallAudio.BLUETOOTH -> Icons.Rounded.BluetoothAudio to (bt?.take(12) ?: "Bluetooth")
    CallAudio.HEADSET -> Icons.Rounded.Headset to "Headset"
    else -> (if (multi) Icons.Rounded.PhoneInTalk else Icons.AutoMirrored.Rounded.VolumeUp) to (if (multi) "Audio" else "Speaker")
}

@Composable
private fun StatusPill(text: String, live: Boolean, ended: Boolean, held: Boolean, recordingActive: Boolean, recordingTimer: Long) {
    Row(Modifier.clip(RoundedCornerShape(50)).background(CallInk.glass).padding(horizontal = 14.dp, vertical = 7.dp), verticalAlignment = Alignment.CenterVertically) {
        if (live) CallStatusDot(CallInk.good, 7.dp, pulse = true)
        if (held) Icon(Icons.Rounded.Pause, null, tint = CallInk.fair, modifier = Modifier.size(16.dp))
        if (recordingActive) {
            CallStatusDot(CallInk.recRed, 7.dp, pulse = true)
            Spacer(Modifier.width(4.dp))
            Text("REC ${formatRecTimer(recordingTimer)}", color = CallInk.recRed, fontSize = 14.sp, fontWeight = FontWeight.Bold,
                style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"), modifier = Modifier.padding(start = 2.dp))
        } else {
            Text(text, color = if (ended) CallInk.bad else CallInk.fg, fontSize = 16.sp, fontWeight = FontWeight.Medium,
                style = LocalTextStyle.current.copy(fontFeatureSettings = "tnum"), modifier = Modifier.padding(start = 4.dp))
        }
    }
}

@Composable
private fun CallStatusDot(color: Color, size: Dp, pulse: Boolean = false) {
    val alpha by if (pulse) {
        val t = rememberInfiniteTransition(label = "pulse")
        t.animateFloat(0.4f, 1f, infiniteRepeatable(tween(1000, easing = FastOutSlowInEasing), RepeatMode.Reverse), label = "a")
    } else remember { mutableFloatStateOf(1f) }
    Box(Modifier.size(size).clip(CircleShape).background(color.copy(alpha = alpha)))
}

@Composable
private fun GlassIcon(icon: ImageVector, desc: String, onClick: () -> Unit) {
    Box(Modifier.size(44.dp).clip(CircleShape).background(CallInk.glass).clickable(role = androidx.compose.ui.semantics.Role.Button, onClick = onClick), contentAlignment = Alignment.Center) { Icon(icon, desc, tint = CallInk.fg) }
}

@Composable
private fun GlassControl(
    icon: ImageVector,
    label: String,
    on: Boolean,
    enabled: Boolean = true,
    modifier: Modifier = Modifier,
    compact: Boolean = false,
    accentColor: Color? = null,
    onClick: () -> Unit
) {
    val src = remember { MutableInteractionSource() }
    val bg by animateColorAsState(if (on) (accentColor?.copy(alpha = 0.22f) ?: CallInk.on) else CallInk.glass, label = "bg")
    val fg by animateColorAsState(if (on) (accentColor ?: CallInk.onFg) else CallInk.fg, label = "fg")
    Column(
        modifier
            .alpha(if (enabled) 1f else 0.45f)
            .clip(RoundedCornerShape(18.dp))
            .clickable(interactionSource = src, indication = null, enabled = enabled, role = androidx.compose.ui.semantics.Role.Button, onClick = onClick)
            .padding(vertical = 2.dp),
        horizontalAlignment = Alignment.CenterHorizontally,
        verticalArrangement = Arrangement.Center
    ) {
        Box(
            Modifier.pressScale(src, 0.93f).size(if (compact) 54.dp else 64.dp).clip(CircleShape).background(bg)
                .border(1.dp, if (on) Color.Transparent else CallInk.glassStroke, CircleShape),
            contentAlignment = Alignment.Center
        ) {
            Icon(icon, null, tint = fg, modifier = Modifier.size(if (compact) 24.dp else 26.dp))
        }
        Spacer(Modifier.height(5.dp))
        Text(label, color = CallInk.fg.copy(alpha = 0.9f), fontSize = 12.5.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
            maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = TextAlign.Center)
    }
}

/** In-call DTMF pad: digit strip on top; the caller card above stays visible. */
@Composable
fun InCallKeypad(digits: String, onDigit: (Char) -> Unit) {
    val tone = rememberDtmfTone()
    val compact = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 720
    Column(Modifier.fillMaxWidth().widthIn(max = 360.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.fillMaxWidth().heightIn(min = if (compact) 40.dp else 46.dp).padding(bottom = if (compact) 6.dp else 12.dp), contentAlignment = Alignment.Center) {
            if (digits.isEmpty()) Text("Enter extension or menu option", color = CallInk.dim, fontSize = 14.sp)
            else Text(digits.takeLast(if (compact) 12 else 14), color = CallInk.fg, fontSize = 26.sp, fontWeight = FontWeight.Light, letterSpacing = 2.sp, maxLines = 1)
        }
        Column(verticalArrangement = Arrangement.spacedBy(if (compact) 6.dp else 10.dp)) {
            KEYS.chunked(3).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
                    row.forEach { (k, letters) -> KeyTile(k, letters, Modifier.weight(1f), dark = true, tileHeight = if (compact) 50.dp else 62.dp, onClick = { tone(k[0]); onDigit(k[0]) }) }
                }
            }
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AudioRouteSheet(route: String, available: List<String>, btName: String?, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss, containerColor = Color(0xFF14172E), contentColor = Color.White) {
        Text("Play call audio through", style = MaterialTheme.typography.titleMedium, modifier = Modifier.padding(horizontal = 24.dp, vertical = 8.dp))
        for (r in available) {
            val (icon, label) = when (r) {
                CallAudio.SPEAKER -> Icons.AutoMirrored.Rounded.VolumeUp to "Speaker"
                CallAudio.BLUETOOTH -> Icons.Rounded.BluetoothAudio to (btName ?: "Bluetooth")
                CallAudio.HEADSET -> Icons.Rounded.Headset to "Wired headset"
                else -> Icons.Rounded.PhoneInTalk to "Phone earpiece"
            }
            Row(Modifier.fillMaxWidth().clickable { onPick(r) }.padding(horizontal = 24.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(40.dp).clip(Squircle).background(if (r == route) Brand.Indigo500 else CallInk.glass), contentAlignment = Alignment.Center) { Icon(icon, null, tint = Color.White, modifier = Modifier.size(20.dp)) }
                Spacer(Modifier.width(16.dp))
                Text(label, modifier = Modifier.weight(1f), fontSize = 16.sp)
                if (r == route) Icon(Icons.Rounded.Check, null, tint = Brand.Indigo300)
            }
        }
        Spacer(Modifier.height(24.dp))
    }
}

package com.otodial.app.ui

import android.Manifest
import android.app.NotificationManager
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.os.PowerManager
import android.provider.Settings
import android.view.HapticFeedbackConstants
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.*
import androidx.compose.ui.composed
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsFocusedAsState
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.ErrorOutline
import androidx.compose.material.icons.rounded.Person
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.draw.scale
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import coil.compose.AsyncImage
import com.otodial.app.BuildConfig
import com.otodial.app.Prefs
import com.otodial.app.R
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

// ------------------------------------------------------------------ feedback
@Composable
fun rememberHaptic(): (Int) -> Unit {
    val view = LocalView.current
    return remember(view) { { type: Int -> if (!view.isInEditMode && Prefs.haptics(view.context)) view.performHapticFeedback(type) } }
}
object Haptic {
    const val TICK = HapticFeedbackConstants.KEYBOARD_TAP
    const val LONG = HapticFeedbackConstants.LONG_PRESS
    val CONFIRM = if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
    val REJECT = if (Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
}

fun Modifier.pressScale(interaction: MutableInteractionSource, pressed: Float = 0.94f): Modifier = composed {
    val p by interaction.collectIsPressedAsState()
    val s by animateFloatAsState(if (p) pressed else 1f, spring(dampingRatio = 0.55f, stiffness = 700f), label = "press")
    this.scale(s)
}


// ------------------------------------------------------------------ identity
fun initialsOf(name: String?): String {
    val n = name.orEmpty().trim()
    if (n.isEmpty() || n.first().isDigit() || n.first() == '+' || n.first() == '(') return ""
    val parts = n.split(Regex("\\s+")).filter { it.isNotEmpty() }
    return (parts.first().take(1) + (if (parts.size > 1) parts.last().take(1) else "")).uppercase()
}

/** Squircle monogram avatar (photo when the phone contact has one). */
@Composable
fun Avatar(name: String?, seed: String, size: Dp = 46.dp, photo: String? = null, modifier: Modifier = Modifier, shape: Shape = Squircle) {
    val colors = AvatarPalette[(seed.filter { it.isDigit() }.takeLast(4).toIntOrNull() ?: seed.hashCode()).mod(AvatarPalette.size)]
    Box(modifier.size(size).clip(shape).background(Brush.linearGradient(colors)), contentAlignment = Alignment.Center) {
        val ini = initialsOf(name)
        if (ini.isNotEmpty()) Text(ini, color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = (size.value * 0.36f).sp)
        else Icon(Icons.Rounded.Person, null, tint = Color.White.copy(alpha = 0.92f), modifier = Modifier.size(size * 0.5f))
        if (!photo.isNullOrBlank()) {
            if (photo.startsWith("data:")) {
                // Profile pictures are stored as base64 data URLs on the User document; decode once per value.
                val bmp = remember(photo) { com.otodial.app.data.Images.decodeDataUrl(photo, 320)?.asImageBitmap() }
                if (bmp != null) Image(bmp, null, contentScale = ContentScale.Crop, modifier = Modifier.matchParentSize())
            } else AsyncImage(photo, null, contentScale = ContentScale.Crop, modifier = Modifier.matchParentSize())
        }
    }
}

/** The signed-in user's own photo, provided once by MainShell so every header avatar shows the real picture. */
val LocalMyPhoto = androidx.compose.runtime.staticCompositionLocalOf<String?> { null }

/** Header avatar for the signed-in user: real photo when set, initials otherwise. */
@Composable
fun MeAvatar(name: String?, size: Dp = 44.dp, photo: String? = LocalMyPhoto.current) = Avatar(name, name ?: "me", size, photo)

@Composable
fun LogoMark(size: Dp = 64.dp, glow: Boolean = false) {
    Box(Modifier.size(size).then(if (glow) Modifier.shadow(24.dp, Squircle, ambientColor = Brand.Indigo, spotColor = Brand.Purple) else Modifier)
        .clip(Squircle).background(Brand.Ink), contentAlignment = Alignment.Center) {
        Image(painterResource(R.drawable.splash_icon), "Otodial", Modifier.fillMaxSize(0.82f))
    }
}

// ------------------------------------------------------------------ surfaces
@Composable
fun OtoCard(modifier: Modifier = Modifier, padding: PaddingValues = PaddingValues(0.dp), onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val o = Oto.c
    Column(modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(o.card)
        .then(if (!o.dark) Modifier.border(1.dp, o.stroke, RoundedCornerShape(24.dp)) else Modifier)
        .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(padding), content = content)
}

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier, trailing: (@Composable () -> Unit)? = null) {
    Row(modifier.fillMaxWidth().padding(start = 6.dp, end = 6.dp, top = 22.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(text.uppercase(), style = MaterialTheme.typography.labelSmall, color = Oto.c.inkMuted, modifier = Modifier.weight(1f))
        trailing?.invoke()
    }
}

/** Large page header: title, optional subtitle, profile squircle on the right. */
@Composable
fun PageHeader(title: String, subtitle: String? = null, modifier: Modifier = Modifier, actions: @Composable RowScope.() -> Unit = {}) {
    Row(modifier.fillMaxWidth().padding(start = 22.dp, end = 14.dp, top = 12.dp, bottom = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.headlineLarge, color = Oto.c.ink)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodyMedium, color = Oto.c.inkMuted)
        }
        actions()
    }
}

@Composable
fun IconTile(icon: ImageVector, contentDescription: String?, onClick: () -> Unit, modifier: Modifier = Modifier, size: Dp = 44.dp,
             tint: Color = Oto.c.ink, bg: Color = Oto.c.cardAlt, enabled: Boolean = true) {
    val src = remember { MutableInteractionSource() }
    Box(modifier.size(size).pressScale(src, 0.9f).clip(Squircle).background(bg)
        .clickable(interactionSource = src, indication = ripple(), enabled = enabled, onClick = onClick), contentAlignment = Alignment.Center) {
        Icon(icon, contentDescription, tint = if (enabled) tint else tint.copy(alpha = 0.35f), modifier = Modifier.size(size * 0.46f))
    }
}

@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, icon: ImageVector? = null) {
    val src = remember { MutableInteractionSource() }
    Box(modifier.fillMaxWidth().pressScale(src, 0.97f).height(56.dp)
        .shadow(if (enabled) 14.dp else 0.dp, RoundedCornerShape(20.dp), ambientColor = Brand.Indigo, spotColor = Brand.Indigo)
        .clip(RoundedCornerShape(20.dp)).background(Brand.gradient, alpha = if (enabled) 1f else 0.4f)
        .clickable(interactionSource = src, indication = ripple(color = Color.White), enabled = enabled && !loading, onClick = onClick),
        contentAlignment = Alignment.Center) {
        if (loading) CircularProgressIndicator(Modifier.size(22.dp), color = Color.White, strokeWidth = 2.5.dp)
        else Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) { Icon(icon, null, tint = Color.White, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(10.dp)) }
            Text(text, color = Color.White, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun SecondaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, leading: (@Composable () -> Unit)? = null, color: Color = Oto.c.ink) {
    val src = remember { MutableInteractionSource() }
    Row(modifier.fillMaxWidth().pressScale(src, 0.97f).height(56.dp).clip(RoundedCornerShape(20.dp)).background(Oto.c.card)
        .border(1.dp, Oto.c.stroke, RoundedCornerShape(20.dp))
        .clickable(interactionSource = src, indication = ripple(), enabled = enabled, onClick = onClick),
        horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
        leading?.let { it(); Spacer(Modifier.width(12.dp)) }
        Text(text, color = color, style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
fun GoogleButton(onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, text: String = "Continue with Google") {
    SecondaryButton(if (loading) "Opening Google…" else text, onClick, modifier, enabled = enabled && !loading,
        leading = { Image(painterResource(R.drawable.ic_google), null, Modifier.size(20.dp)) })
}

/** Pill segmented control used for filters and the theme switch. */
@Composable
fun <T> Segmented(options: List<Pair<T, String>>, selected: T, onSelect: (T) -> Unit, modifier: Modifier = Modifier) {
    val o = Oto.c
    Row(modifier.clip(RoundedCornerShape(18.dp)).background(o.cardAlt).padding(4.dp)) {
        options.forEach { (v, label) ->
            val on = v == selected
            val bg by animateColorAsState(if (on) o.card else Color.Transparent, label = "seg")
            Box(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(bg)
                .then(if (on && !o.dark) Modifier.border(1.dp, o.stroke, RoundedCornerShape(14.dp)) else Modifier)
                .clickable { onSelect(v) }.padding(vertical = 9.dp), contentAlignment = Alignment.Center) {
                Text(label, style = MaterialTheme.typography.labelMedium, color = if (on) o.ink else o.inkMuted, maxLines = 1)
            }
        }
    }
}

@Composable
fun StatusDot(color: Color, size: Dp = 8.dp, pulse: Boolean = false) {
    val t = rememberInfiniteTransition(label = "dot")
    val a by t.animateFloat(0.15f, 0.6f, infiniteRepeatable(tween(1100), RepeatMode.Reverse), label = "a")
    Box(Modifier.size(size * 2), contentAlignment = Alignment.Center) {
        if (pulse) Box(Modifier.size(size * 2).clip(CircleShape).background(color.copy(alpha = a)))
        Box(Modifier.size(size).clip(CircleShape).background(color))
    }
}

/** Empty state: concentric squircle "signal" rings around an icon (Otodial's own illustration style). */
@Composable
fun EmptyState(icon: ImageVector, title: String, body: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    val o = Oto.c
    Column(modifier.fillMaxWidth().padding(horizontal = 36.dp, vertical = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(Modifier.size(132.dp).drawBehind {
            listOf(1f, 0.74f, 0.5f).forEachIndexed { i, f ->
                val s = size.minDimension * f
                drawRoundRect(o.brand.copy(alpha = 0.10f + i * 0.07f), topLeft = Offset((size.width - s) / 2, (size.height - s) / 2),
                    size = androidx.compose.ui.geometry.Size(s, s), cornerRadius = androidx.compose.ui.geometry.CornerRadius(s * 0.34f), style = Stroke(1.5.dp.toPx()))
            }
        }, contentAlignment = Alignment.Center) {
            Box(Modifier.size(56.dp).clip(Squircle).background(Brand.gradient), contentAlignment = Alignment.Center) {
                Icon(icon, null, tint = Color.White, modifier = Modifier.size(26.dp))
            }
        }
        Spacer(Modifier.height(14.dp))
        Text(title, style = MaterialTheme.typography.titleLarge, color = o.ink, textAlign = TextAlign.Center)
        Spacer(Modifier.height(6.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium, color = o.inkMuted, textAlign = TextAlign.Center)
        if (action != null) { Spacer(Modifier.height(18.dp)); action() }
    }
}

@Composable
fun Loading(modifier: Modifier = Modifier) {
    Box(modifier.fillMaxWidth().padding(48.dp), contentAlignment = Alignment.Center) {
        CircularProgressIndicator(color = Oto.c.brand, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
    }
}

@Composable
fun Pill(text: String, color: Color, bg: Color, modifier: Modifier = Modifier, icon: ImageVector? = null) {
    Row(modifier.clip(RoundedCornerShape(50)).background(bg).padding(horizontal = 10.dp, vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
        if (icon != null) { Icon(icon, null, tint = color, modifier = Modifier.size(13.dp)); Spacer(Modifier.width(5.dp)) }
        Text(text, color = color, style = MaterialTheme.typography.labelMedium, maxLines = 1)
    }
}

@Composable
fun OtoDivider(start: Dp = 76.dp) = HorizontalDivider(Modifier.padding(start = start), thickness = 1.dp, color = Oto.c.stroke.copy(alpha = if (Oto.c.dark) 0.7f else 1f))

/**
 * Polished text input: label above, rounded field, brand focus ring, red error ring + message.
 * One component for Login, Signup and Support so every form in the app feels the same.
 */
@Composable
fun OtoField(
    value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier,
    placeholder: String = "", leading: ImageVector? = null, error: String? = null, helper: String? = null,
    keyboardOptions: androidx.compose.foundation.text.KeyboardOptions = androidx.compose.foundation.text.KeyboardOptions.Default,
    keyboardActions: androidx.compose.foundation.text.KeyboardActions = androidx.compose.foundation.text.KeyboardActions.Default,
    visual: androidx.compose.ui.text.input.VisualTransformation = androidx.compose.ui.text.input.VisualTransformation.None,
    trailing: (@Composable () -> Unit)? = null, singleLine: Boolean = true, minLines: Int = 1, maxLines: Int = if (singleLine) 1 else 8,
    enabled: Boolean = true, readOnly: Boolean = false, counter: String? = null,
) {
    val o = Oto.c
    val src = remember { MutableInteractionSource() }
    val focused by src.collectIsFocusedAsState()
    val ring by animateColorAsState(when { error != null -> o.danger; focused -> o.brand; else -> o.stroke }, label = "ring")
    val ringW by animateDpAsState(if (focused || error != null) 2.dp else 1.dp, label = "ringW")
    Column(modifier.fillMaxWidth()) {
        Row(Modifier.fillMaxWidth().padding(bottom = 7.dp, start = 2.dp)) {
            Text(label, style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.5.sp), color = if (error != null) o.danger else o.inkSoft, modifier = Modifier.weight(1f))
            if (counter != null) Text(counter, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
        }
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).clip(RoundedCornerShape(16.dp)).background(if (readOnly) o.cardAlt else o.card)
            .border(ringW, ring, RoundedCornerShape(16.dp)).padding(horizontal = 14.dp, vertical = if (singleLine) 0.dp else 14.dp),
            verticalAlignment = if (singleLine) Alignment.CenterVertically else Alignment.Top) {
            if (leading != null) {
                Icon(leading, null, tint = if (focused) o.brand else o.inkMuted, modifier = Modifier.size(20.dp))
                Spacer(Modifier.width(12.dp))
            }
            Box(Modifier.weight(1f).padding(vertical = if (singleLine) 14.dp else 0.dp)) {
                if (value.isEmpty() && placeholder.isNotEmpty()) Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = o.inkMuted.copy(alpha = 0.8f))
                androidx.compose.foundation.text.BasicTextField(value, onChange, enabled = enabled, readOnly = readOnly, singleLine = singleLine, minLines = minLines, maxLines = maxLines,
                    textStyle = MaterialTheme.typography.bodyLarge.copy(color = o.ink), cursorBrush = androidx.compose.ui.graphics.SolidColor(o.brand),
                    keyboardOptions = keyboardOptions, keyboardActions = keyboardActions, visualTransformation = visual, interactionSource = src, modifier = Modifier.fillMaxWidth())
            }
            if (trailing != null) { Spacer(Modifier.width(4.dp)); trailing() }
        }
        if (error != null) Row(Modifier.padding(top = 6.dp, start = 2.dp), verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.ErrorOutline, null, tint = o.danger, modifier = Modifier.size(14.dp))
            Spacer(Modifier.width(5.dp))
            Text(error, style = MaterialTheme.typography.bodySmall, color = o.danger)
        } else if (helper != null) Text(helper, style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(top = 6.dp, start = 2.dp))
    }
}

// ------------------------------------------------------------------ formatting
object Fmt {
    fun relative(ms: Long): String {
        if (ms <= 0) return ""
        val now = System.currentTimeMillis()
        val d = now - ms
        if (d < 60_000) return "Just now"
        if (d < 3_600_000) return "${d / 60_000}m ago"
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        val today = Calendar.getInstance()
        if (sameDay(cal, today)) return clock(ms)
        today.add(Calendar.DAY_OF_YEAR, -1)
        if (sameDay(cal, today)) return "Yesterday"
        if (d < 6 * 86_400_000L) return SimpleDateFormat("EEE", Locale.getDefault()).format(Date(ms))
        return SimpleDateFormat("MMM d", Locale.getDefault()).format(Date(ms))
    }
    fun clock(ms: Long): String = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date(ms))
    fun group(ms: Long): String {
        if (ms <= 0) return "Earlier"
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        val today = Calendar.getInstance()
        if (sameDay(cal, today)) return "Today"
        today.add(Calendar.DAY_OF_YEAR, -1)
        if (sameDay(cal, today)) return "Yesterday"
        if (System.currentTimeMillis() - ms < 6 * 86_400_000L) return "This week"
        return SimpleDateFormat("MMMM yyyy", Locale.getDefault()).format(Date(ms))
    }
    fun dayHeader(ms: Long): String {
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        val today = Calendar.getInstance()
        if (sameDay(cal, today)) return "Today"
        today.add(Calendar.DAY_OF_YEAR, -1)
        if (sameDay(cal, today)) return "Yesterday"
        return SimpleDateFormat("EEE, MMM d", Locale.getDefault()).format(Date(ms))
    }
    fun duration(sec: Int): String = when {
        sec <= 0 -> ""
        sec < 60 -> "${sec}s"
        sec < 3600 -> "${sec / 60}m ${sec % 60}s"
        else -> "${sec / 3600}h ${(sec % 3600) / 60}m"
    }
    fun timer(sec: Long): String = if (sec >= 3600) String.format(Locale.US, "%d:%02d:%02d", sec / 3600, (sec % 3600) / 60, sec % 60)
        else String.format(Locale.US, "%02d:%02d", sec / 60, sec % 60)
    fun credits(v: Double?): String = when { v == null || v.isNaN() || v.isInfinite() -> "—"; v >= 1000 -> String.format(Locale.US, "%,.0f", v); v == Math.floor(v) -> v.toLong().toString(); else -> String.format(Locale.US, "%.2f", v) }
    private fun sameDay(a: Calendar, b: Calendar) = a.get(Calendar.YEAR) == b.get(Calendar.YEAR) && a.get(Calendar.DAY_OF_YEAR) == b.get(Calendar.DAY_OF_YEAR)
}

// ------------------------------------------------------------------ platform helpers
fun Context.copyToClipboard(label: String, text: String) {
    getSystemService(android.content.ClipboardManager::class.java)?.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
}

fun Context.shareText(subject: String, text: String) = try {
    val i = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_SUBJECT, subject).putExtra(Intent.EXTRA_TEXT, text)
    startActivity(Intent.createChooser(i, subject).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
} catch (_: Exception) {}

/** Opens the system "new contact" editor pre-filled; works without contacts permission. */
fun Context.saveToPhoneContacts(number: String, name: String? = null) {
    val i = Intent(android.provider.ContactsContract.Intents.Insert.ACTION).apply {
        type = android.provider.ContactsContract.RawContacts.CONTENT_TYPE
        putExtra(android.provider.ContactsContract.Intents.Insert.PHONE, number)
        if (!name.isNullOrBlank()) putExtra(android.provider.ContactsContract.Intents.Insert.NAME, name)
        putExtra("finishActivityOnSaveCompleted", true)
        addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
    }
    try { startActivity(i) } catch (_: Exception) {}
}

data class PermState(val notifications: Boolean, val mic: Boolean, val contacts: Boolean, val fullScreen: Boolean, val battery: Boolean) {
    val allCallCritical get() = notifications && mic && fullScreen
}

fun readPerms(c: Context): PermState {
    fun g(p: String) = ContextCompat.checkSelfPermission(c, p) == PackageManager.PERMISSION_GRANTED
    val nm = c.getSystemService<NotificationManager>()
    return PermState(
        notifications = if (Build.VERSION.SDK_INT >= 33) g(Manifest.permission.POST_NOTIFICATIONS) else nm?.areNotificationsEnabled() != false,
        mic = g(Manifest.permission.RECORD_AUDIO),
        contacts = g(Manifest.permission.READ_CONTACTS),
        fullScreen = if (Build.VERSION.SDK_INT >= 34) nm?.canUseFullScreenIntent() == true else true,
        battery = c.getSystemService<PowerManager>()?.isIgnoringBatteryOptimizations(c.packageName) == true,
    )
}

fun Context.openFullScreenSettings() {
    if (Build.VERSION.SDK_INT >= 34) try {
        startActivity(Intent(Settings.ACTION_MANAGE_APP_USE_FULL_SCREEN_INTENT, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)); return
    } catch (_: Exception) {}
    openAppSettings()
}
fun Context.openAppSettings() = try {
    startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
} catch (_: Exception) {}
@android.annotation.SuppressLint("BatteryLife")
fun Context.requestIgnoreBattery() = try {
    startActivity(Intent(Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, Uri.parse("package:$packageName")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
} catch (_: Exception) { openAppSettings() }
fun Context.openWeb(path: String) = try {
    startActivity(Intent(Intent.ACTION_VIEW, Uri.parse(BuildConfig.API_ORIGIN + path)).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
} catch (_: Exception) {}

/** Short local DTMF feedback tone (the real DTMF goes in-band via RFC 2833 from the engine). */
@Composable
fun rememberDtmfTone(): (Char) -> Unit {
    val ctx = LocalContext.current
    val view = LocalView.current
    val gen = remember { if (view.isInEditMode) null else try { android.media.ToneGenerator(android.media.AudioManager.STREAM_DTMF, 70) } catch (_: Exception) { null } }
    DisposableEffect(Unit) { onDispose { gen?.release() } }
    return remember(gen) {
        { c: Char ->
            val sys = try { Settings.System.getInt(ctx.contentResolver, Settings.System.DTMF_TONE_WHEN_DIALING, 1) == 1 } catch (_: Exception) { false }
            val tone = when (c) { in '0'..'9' -> android.media.ToneGenerator.TONE_DTMF_0 + (c - '0'); '*' -> android.media.ToneGenerator.TONE_DTMF_S; '#' -> android.media.ToneGenerator.TONE_DTMF_P; else -> -1 }
            if (sys && tone >= 0) try { gen?.startTone(tone, 120) } catch (_: Exception) {}
        }
    }
}

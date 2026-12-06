package com.otodial.app.ui

import android.content.Context
import android.view.HapticFeedbackConstants
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.spring
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.interaction.collectIsPressedAsState
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.scale
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalView
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import coil.compose.AsyncImage
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.Person
import com.otodial.app.Prefs
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale

/** Haptic tick that honours the in-app setting. */
@Composable
fun rememberHaptic(): (Int) -> Unit {
    val view = LocalView.current
    return remember(view) {
        { type: Int -> if (Prefs.haptics(view.context)) view.performHapticFeedback(type) }
    }
}
object Haptic {
    const val TICK = HapticFeedbackConstants.KEYBOARD_TAP
    const val LONG = HapticFeedbackConstants.LONG_PRESS
    val CONFIRM = if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.CONFIRM else HapticFeedbackConstants.VIRTUAL_KEY
    val REJECT = if (android.os.Build.VERSION.SDK_INT >= 30) HapticFeedbackConstants.REJECT else HapticFeedbackConstants.LONG_PRESS
}

fun initialsOf(name: String?): String {
    val n = name.orEmpty().trim()
    if (n.isEmpty() || n.first().isDigit() || n.first() == '+' || n.first() == '(') return ""
    val parts = n.split(Regex("\\s+")).filter { it.isNotEmpty() }
    return (parts.first().take(1) + (if (parts.size > 1) parts.last().take(1) else "")).uppercase()
}

@Composable
fun Avatar(name: String?, seed: String, size: Dp = 44.dp, photo: String? = null, modifier: Modifier = Modifier) {
    val colors = AvatarPalette[(seed.hashCode() and 0x7fffffff) % AvatarPalette.size]
    val initials = initialsOf(name)
    Box(
        modifier.size(size).clip(CircleShape).background(Brush.linearGradient(colors)),
        contentAlignment = Alignment.Center,
    ) {
        if (initials.isNotEmpty()) {
            Text(initials, color = Color.White, fontWeight = FontWeight.SemiBold, fontSize = (size.value * 0.38f).sp)
        } else {
            Icon(androidx.compose.material.icons.Icons.Rounded.Person, null, tint = Color.White.copy(alpha = 0.92f), modifier = Modifier.size(size * 0.55f))
        }
        if (photo != null) AsyncImage(model = photo, contentDescription = null, contentScale = ContentScale.Crop, modifier = Modifier.matchParentSize().clip(CircleShape))
    }
}

/** A modifier giving a springy press-scale, used across tappable surfaces. */
@Composable
fun Modifier.pressScale(interaction: MutableInteractionSource, pressed: Float = 0.94f): Modifier {
    val isPressed by interaction.collectIsPressedAsState()
    val s by animateFloatAsState(if (isPressed) pressed else 1f, spring(dampingRatio = 0.55f, stiffness = 700f), label = "press")
    return this.scale(s)
}

@Composable
fun GradientButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, icon: ImageVector? = null) {
    val src = remember { MutableInteractionSource() }
    Box(
        modifier
            .pressScale(src, 0.97f)
            .height(56.dp)
            .clip(RoundedCornerShape(18.dp))
            .background(if (enabled) Brand.gradient else Brush.linearGradient(listOf(Color(0xFF9AA0B5), Color(0xFF9AA0B5))))
            .clickable(interactionSource = src, indication = androidx.compose.material3.ripple(color = Color.White), enabled = enabled && !loading, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        if (loading) CircularProgressIndicator(color = Color.White, strokeWidth = 2.5.dp, modifier = Modifier.size(24.dp))
        else Row(verticalAlignment = Alignment.CenterVertically) {
            if (icon != null) { Icon(icon, null, tint = Color.White, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(8.dp)) }
            Text(text, color = Color.White, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
fun EmptyState(icon: ImageVector, title: String, body: String, modifier: Modifier = Modifier, action: (@Composable () -> Unit)? = null) {
    Column(modifier.fillMaxWidth().padding(horizontal = 40.dp, vertical = 32.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        Box(contentAlignment = Alignment.Center) {
            Box(Modifier.size(132.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.06f)))
            Box(Modifier.size(96.dp).clip(CircleShape).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.10f)))
            Box(Modifier.size(64.dp).clip(CircleShape).background(Brand.gradient), contentAlignment = Alignment.Center) {
                Icon(icon, null, tint = Color.White, modifier = Modifier.size(30.dp))
            }
        }
        Spacer(Modifier.height(22.dp))
        Text(title, style = MaterialTheme.typography.titleLarge, textAlign = TextAlign.Center)
        Spacer(Modifier.height(8.dp))
        Text(body, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
        if (action != null) { Spacer(Modifier.height(20.dp)); action() }
    }
}

@Composable
fun SectionLabel(text: String, modifier: Modifier = Modifier) {
    Text(
        text.uppercase(), modifier = modifier.padding(start = 24.dp, end = 24.dp, top = 20.dp, bottom = 8.dp),
        style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.primary, letterSpacing = 1.2.sp,
    )
}

@Composable
fun ScreenTitle(title: String, modifier: Modifier = Modifier, trailing: @Composable RowScope.() -> Unit = {}) {
    Row(modifier.fillMaxWidth().padding(start = 24.dp, end = 12.dp, top = 12.dp, bottom = 6.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = MaterialTheme.typography.headlineMedium, modifier = Modifier.weight(1f))
        trailing()
    }
}

@Composable
fun StatusDot(color: Color, size: Dp = 8.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

object Fmt {
    fun relative(ms: Long): String {
        if (ms <= 0) return ""
        val now = System.currentTimeMillis()
        val d = now - ms
        if (d < 60_000) return "Just now"
        if (d < 3_600_000) return "${d / 60_000} min ago"
        val cal = Calendar.getInstance().apply { timeInMillis = ms }
        val today = Calendar.getInstance()
        val time = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date(ms))
        if (sameDay(cal, today)) return time
        today.add(Calendar.DAY_OF_YEAR, -1)
        if (sameDay(cal, today)) return "Yesterday"
        if (now - ms < 6 * 86_400_000L) return SimpleDateFormat("EEEE", Locale.getDefault()).format(Date(ms))
        return SimpleDateFormat("MMM d", Locale.getDefault()).format(Date(ms))
    }
    fun clock(ms: Long) = SimpleDateFormat("h:mm a", Locale.getDefault()).format(Date(ms))
    fun group(ms: Long): String {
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
    private fun sameDay(a: Calendar, b: Calendar) = a.get(Calendar.YEAR) == b.get(Calendar.YEAR) && a.get(Calendar.DAY_OF_YEAR) == b.get(Calendar.DAY_OF_YEAR)
}

fun Context.copyToClipboard(label: String, text: String) {
    val cm = getSystemService(android.content.ClipboardManager::class.java)
    cm?.setPrimaryClip(android.content.ClipData.newPlainText(label, text))
}

fun Context.shareText(subject: String, text: String) {
    val i = android.content.Intent(android.content.Intent.ACTION_SEND).setType("text/plain")
        .putExtra(android.content.Intent.EXTRA_SUBJECT, subject).putExtra(android.content.Intent.EXTRA_TEXT, text)
    startActivity(android.content.Intent.createChooser(i, subject).addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
}

/** Opens the system "new contact" editor pre-filled; works without contacts permission. */
fun Context.saveToPhoneContacts(number: String, name: String? = null) {
    val i = android.content.Intent(android.provider.ContactsContract.Intents.Insert.ACTION).apply {
        type = android.provider.ContactsContract.RawContacts.CONTENT_TYPE
        putExtra(android.provider.ContactsContract.Intents.Insert.PHONE, number)
        if (!name.isNullOrBlank()) putExtra(android.provider.ContactsContract.Intents.Insert.NAME, name)
        putExtra("finishActivityOnSaveCompleted", true)
    }
    try { startActivity(i) } catch (_: Exception) {}
}

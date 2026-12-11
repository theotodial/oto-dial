package com.otodial.admin.ui

import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.sp

/**
 * "Otodial Command" — the admin app's own design language.
 * Graphite/slate surfaces, a deep indigo→violet signature accent, and calm emerald / amber / coral semantics.
 * Deliberately different from both the customer app and any marketplace console look.
 */
@Immutable
data class AdminPalette(
    val dark: Boolean,
    val bg: Color, val surface: Color, val surface2: Color, val surface3: Color,
    val line: Color, val lineStrong: Color,
    val text: Color, val text2: Color, val text3: Color,
    val accent: Color, val accentStrong: Color, val accentSoft: Color, val onAccent: Color,
    val violet: Color,
    val good: Color, val goodSoft: Color, val warn: Color, val warnSoft: Color,
    val bad: Color, val badSoft: Color, val info: Color, val infoSoft: Color,
    val heroStart: Color, val heroEnd: Color, val heroText: Color, val heroText2: Color,
    val chart1: Color, val chart2: Color, val chart3: Color, val chart4: Color,
) {
    val hero: Brush get() = Brush.linearGradient(listOf(heroStart, heroEnd))
}

val LightPalette = AdminPalette(
    dark = false,
    bg = Color(0xFFF5F6FA), surface = Color(0xFFFFFFFF), surface2 = Color(0xFFF0F2F7), surface3 = Color(0xFFE7EAF2),
    line = Color(0xFFE6E8EF), lineStrong = Color(0xFFD5D9E4),
    text = Color(0xFF0E1222), text2 = Color(0xFF4A5068), text3 = Color(0xFF8A90A6),
    accent = Color(0xFF4F46E5), accentStrong = Color(0xFF3F37C9), accentSoft = Color(0xFFECEBFF), onAccent = Color.White,
    violet = Color(0xFF7C3AED),
    good = Color(0xFF059669), goodSoft = Color(0xFFE3F6EE), warn = Color(0xFFB45309), warnSoft = Color(0xFFFDF1DE),
    bad = Color(0xFFE11D48), badSoft = Color(0xFFFDE7EC), info = Color(0xFF0369A1), infoSoft = Color(0xFFE2F1FA),
    heroStart = Color(0xFF1E1B4B), heroEnd = Color(0xFF4338CA), heroText = Color.White, heroText2 = Color(0xFFC7C9F9),
    chart1 = Color(0xFF4F46E5), chart2 = Color(0xFFF59E0B), chart3 = Color(0xFF10B981), chart4 = Color(0xFFF43F5E),
)

val DarkPalette = AdminPalette(
    dark = true,
    bg = Color(0xFF0A0C13), surface = Color(0xFF12151F), surface2 = Color(0xFF181C29), surface3 = Color(0xFF212637),
    line = Color(0xFF222738), lineStrong = Color(0xFF2E3448),
    text = Color(0xFFEDEFF7), text2 = Color(0xFFA9AFC4), text3 = Color(0xFF6F7690),
    accent = Color(0xFF8B83FF), accentStrong = Color(0xFFA59EFF), accentSoft = Color(0xFF221F45), onAccent = Color(0xFF0B0A1F),
    violet = Color(0xFFA78BFA),
    good = Color(0xFF34D399), goodSoft = Color(0xFF0F2A22), warn = Color(0xFFFBBF24), warnSoft = Color(0xFF2E2410),
    bad = Color(0xFFFB7185), badSoft = Color(0xFF34141E), info = Color(0xFF38BDF8), infoSoft = Color(0xFF0E2433),
    heroStart = Color(0xFF1A1740), heroEnd = Color(0xFF3B2F8F), heroText = Color.White, heroText2 = Color(0xFFB9B5F2),
    chart1 = Color(0xFF8B83FF), chart2 = Color(0xFFFBBF24), chart3 = Color(0xFF34D399), chart4 = Color(0xFFFB7185),
)

val LocalPalette = staticCompositionLocalOf { LightPalette }

object Type {
    private val f = FontFamily.SansSerif
    val display = TextStyle(fontFamily = f, fontWeight = FontWeight.SemiBold, fontSize = 30.sp, letterSpacing = (-0.6).sp, fontFeatureSettings = "tnum")
    val title = TextStyle(fontFamily = f, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, letterSpacing = (-0.3).sp)
    val section = TextStyle(fontFamily = f, fontWeight = FontWeight.SemiBold, fontSize = 15.sp, letterSpacing = (-0.1).sp)
    val kpi = TextStyle(fontFamily = f, fontWeight = FontWeight.SemiBold, fontSize = 22.sp, letterSpacing = (-0.4).sp, fontFeatureSettings = "tnum")
    val body = TextStyle(fontFamily = f, fontWeight = FontWeight.Normal, fontSize = 14.sp, lineHeight = 20.sp)
    val bodyStrong = TextStyle(fontFamily = f, fontWeight = FontWeight.Medium, fontSize = 14.sp, lineHeight = 20.sp)
    val small = TextStyle(fontFamily = f, fontWeight = FontWeight.Normal, fontSize = 12.sp, lineHeight = 16.sp)
    val smallStrong = TextStyle(fontFamily = f, fontWeight = FontWeight.Medium, fontSize = 12.sp, lineHeight = 16.sp)
    val overline = TextStyle(fontFamily = f, fontWeight = FontWeight.SemiBold, fontSize = 11.sp, letterSpacing = 0.8.sp)
    val mono = TextStyle(fontFamily = FontFamily.Monospace, fontSize = 12.sp, lineHeight = 17.sp)
}

@Composable
fun AdminTheme(dark: Boolean, content: @Composable () -> Unit) {
    val p = if (dark) DarkPalette else LightPalette
    val scheme = if (dark) darkColorScheme(
        primary = p.accent, onPrimary = p.onAccent, secondary = p.violet, background = p.bg, onBackground = p.text,
        surface = p.surface, onSurface = p.text, surfaceVariant = p.surface2, onSurfaceVariant = p.text2, outline = p.lineStrong,
        outlineVariant = p.line, error = p.bad, surfaceContainer = p.surface, surfaceContainerHigh = p.surface2, surfaceContainerHighest = p.surface3,
        surfaceContainerLow = p.surface, surfaceContainerLowest = p.bg,
    ) else lightColorScheme(
        primary = p.accent, onPrimary = p.onAccent, secondary = p.violet, background = p.bg, onBackground = p.text,
        surface = p.surface, onSurface = p.text, surfaceVariant = p.surface2, onSurfaceVariant = p.text2, outline = p.lineStrong,
        outlineVariant = p.line, error = p.bad, surfaceContainer = p.surface, surfaceContainerHigh = p.surface2, surfaceContainerHighest = p.surface3,
        surfaceContainerLow = p.surface, surfaceContainerLowest = p.bg,
    )
    CompositionLocalProvider(LocalPalette provides p) {
        MaterialTheme(colorScheme = scheme, content = content)
    }
}

/** Semantic tone for badges / dots. */
enum class Tone { Neutral, Accent, Good, Warn, Bad, Info }

@Composable
fun toneColors(t: Tone): Pair<Color, Color> {
    val p = LocalPalette.current
    return when (t) {
        Tone.Neutral -> p.text2 to p.surface2
        Tone.Accent -> p.accent to p.accentSoft
        Tone.Good -> p.good to p.goodSoft
        Tone.Warn -> p.warn to p.warnSoft
        Tone.Bad -> p.bad to p.badSoft
        Tone.Info -> p.info to p.infoSoft
    }
}

/** One mapping for every status string the backend emits (tickets, users, subscriptions, calls, SMS, numbers, KYC, affiliates...). */
fun toneFor(status: String?): Tone = when (status?.lowercase()?.trim()) {
    null, "" -> Tone.Neutral
    "active", "approved", "resolved", "completed", "delivered", "sent", "answered", "published", "paid", "succeeded", "healthy", "ok", "verified", "trialing", "running" -> Tone.Good
    "open", "pending", "pending_activation", "in_progress", "queued", "ringing", "initiated", "draft", "past_due", "incomplete", "medium", "warning", "degraded", "paused", "pending_manual", "scheduled" -> Tone.Warn
    "suspended", "banned", "failed", "rejected", "cancelled", "canceled", "busy", "no-answer", "urgent", "high", "error", "critical", "blocked", "undelivered", "disputed", "refunded", "stopped", "down", "expired" -> Tone.Bad
    "closed", "archived", "low", "none", "inactive", "released", "not_submitted" -> Tone.Neutral
    "in-progress", "bridged", "live", "inbound", "outbound" -> Tone.Info
    else -> Tone.Neutral
}

package com.otodial.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.Immutable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Outline
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.Shape
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.pow
import kotlin.math.sin
import kotlin.math.sign

/*
 * "Otodial Pulse" design language.
 *  - Brand: indigo-600 #4F46E5 -> purple-600 #9333EA (web gradient), teal #17A2B8 (logo.svg), ink #111827 logo tile, Roboto.
 *  - Signature shape: the superellipse "squircle" (avatars, keys, controls) taken from the Otodial logo tile.
 *  - Every color comes from [OtoColors] tokens with a light and a dark set, so both themes stay aligned.
 */

object Brand {
    val Indigo = Color(0xFF4F46E5)
    val Indigo500 = Color(0xFF6366F1)
    val Indigo300 = Color(0xFFA5B4FC)
    val Purple = Color(0xFF9333EA)
    val Teal = Color(0xFF17A2B8)
    val Ink = Color(0xFF111827)
    val Green = Color(0xFF12B981)
    val Red = Color(0xFFEF4444)
    val gradient = Brush.linearGradient(listOf(Indigo, Purple))
    val gradientSoft = Brush.linearGradient(listOf(Indigo500, Color(0xFFA855F7)))
    /** Call screens are always night-styled (a phone call is a focused, dark moment in both themes). */
    val callBg = Color(0xFF070816)
}

@Immutable
data class OtoColors(
    val dark: Boolean,
    val bg: Color, val bgAlt: Color, val card: Color, val cardAlt: Color, val stroke: Color,
    val ink: Color, val inkSoft: Color, val inkMuted: Color,
    val brand: Color, val brand2: Color, val brandSoft: Color, val onBrand: Color,
    val teal: Color, val success: Color, val successSoft: Color, val danger: Color, val dangerSoft: Color, val warn: Color,
    val dock: Color, val dockStroke: Color, val key: Color, val keyStroke: Color, val keyPressed: Color,
    val bubbleIn: Color, val shadow: Color,
)

val LightOto = OtoColors(
    dark = false,
    bg = Color(0xFFF4F5FB), bgAlt = Color(0xFFECEEF8), card = Color(0xFFFFFFFF), cardAlt = Color(0xFFF1F2FA), stroke = Color(0xFFE3E6F1),
    ink = Color(0xFF0F1124), inkSoft = Color(0xFF474D66), inkMuted = Color(0xFF8A90A8),
    brand = Brand.Indigo, brand2 = Brand.Purple, brandSoft = Color(0xFFEDECFF), onBrand = Color.White,
    teal = Color(0xFF0E8FA3), success = Color(0xFF0E9F6E), successSoft = Color(0xFFDDF7EC), danger = Color(0xFFDC2F45), dangerSoft = Color(0xFFFDE7EA), warn = Color(0xFFC77700),
    dock = Color(0xFFFFFFFF), dockStroke = Color(0xFFE6E8F3), key = Color(0xFFFFFFFF), keyStroke = Color(0xFFE5E7F2), keyPressed = Color(0xFFE9E8FF),
    bubbleIn = Color(0xFFFFFFFF), shadow = Color(0x1F2A2D6B),
)

val DarkOto = OtoColors(
    dark = true,
    bg = Color(0xFF090B16), bgAlt = Color(0xFF0E1122), card = Color(0xFF12152A), cardAlt = Color(0xFF181C35), stroke = Color(0xFF242945),
    ink = Color(0xFFF1F2FA), inkSoft = Color(0xFFB9BED6), inkMuted = Color(0xFF7D839E),
    brand = Color(0xFF8C86FF), brand2 = Color(0xFFC084FC), brandSoft = Color(0xFF1F1C48), onBrand = Color.White,
    teal = Color(0xFF3CCBE0), success = Color(0xFF34D399), successSoft = Color(0xFF0F2E25), danger = Color(0xFFFF6B7D), dangerSoft = Color(0xFF3A1520), warn = Color(0xFFFFB547),
    dock = Color(0xFF151933), dockStroke = Color(0xFF262B4A), key = Color(0xFF141831), keyStroke = Color(0xFF232847), keyPressed = Color(0xFF26235A),
    bubbleIn = Color(0xFF181C35), shadow = Color(0x66000000),
)

val LocalOto = staticCompositionLocalOf { LightOto }
val LocalDark = staticCompositionLocalOf { false }

object Oto {
    val c: OtoColors @Composable get() = LocalOto.current
}

/** Superellipse (|x|^n + |y|^n = 1): the Otodial squircle. */
class SquircleShape(private val n: Double = 4.2) : Shape {
    override fun createOutline(size: Size, layoutDirection: LayoutDirection, density: Density): Outline {
        val w = size.width / 2f; val h = size.height / 2f
        val p = Path()
        val steps = 96
        for (i in 0..steps) {
            val t = 2 * Math.PI * i / steps
            val c = cos(t); val s = sin(t)
            val x = (abs(c).pow(2.0 / n) * sign(c)).toFloat() * w + w
            val y = (abs(s).pow(2.0 / n) * sign(s)).toFloat() * h + h
            if (i == 0) p.moveTo(x, y) else p.lineTo(x, y)
        }
        p.close()
        return Outline.Generic(p)
    }
}
val Squircle = SquircleShape()

private val Type = Typography(
    displayLarge = TextStyle(fontWeight = FontWeight.Light, fontSize = 44.sp, letterSpacing = 1.sp, fontFeatureSettings = "tnum"),
    displaySmall = TextStyle(fontWeight = FontWeight.Normal, fontSize = 34.sp, letterSpacing = 0.5.sp, fontFeatureSettings = "tnum"),
    headlineLarge = TextStyle(fontWeight = FontWeight.Bold, fontSize = 32.sp, letterSpacing = (-0.8).sp),
    headlineMedium = TextStyle(fontWeight = FontWeight.Bold, fontSize = 27.sp, letterSpacing = (-0.6).sp),
    headlineSmall = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 22.sp, letterSpacing = (-0.3).sp),
    titleLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 19.sp, letterSpacing = (-0.2).sp),
    titleMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 16.sp),
    titleSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 14.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    bodySmall = TextStyle(fontSize = 12.5.sp, lineHeight = 17.sp),
    labelLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 15.sp, letterSpacing = 0.1.sp),
    labelMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 12.sp, letterSpacing = 0.4.sp),
    labelSmall = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 10.5.sp, letterSpacing = 1.2.sp),
)

private val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(10.dp), small = RoundedCornerShape(14.dp), medium = RoundedCornerShape(20.dp),
    large = RoundedCornerShape(26.dp), extraLarge = RoundedCornerShape(34.dp),
)

fun isDarkFor(mode: String, system: Boolean) = when (mode) { "dark" -> true; "light" -> false; else -> system }

@Composable
fun OtodialTheme(mode: String = "system", content: @Composable () -> Unit) {
    val dark = isDarkFor(mode, isSystemInDarkTheme())
    val o = if (dark) DarkOto else LightOto
    // Material components (dialogs, sheets, text fields, switches) draw from the same tokens.
    val scheme = if (dark) darkColorScheme(
        primary = o.brand, onPrimary = o.onBrand, primaryContainer = o.brandSoft, onPrimaryContainer = o.ink,
        secondary = o.brand2, onSecondary = Color.White, secondaryContainer = o.brandSoft, onSecondaryContainer = o.ink,
        tertiary = o.teal, background = o.bg, onBackground = o.ink, surface = o.bg, onSurface = o.ink,
        surfaceVariant = o.cardAlt, onSurfaceVariant = o.inkSoft, surfaceContainerLowest = o.bg, surfaceContainerLow = o.card,
        surfaceContainer = o.card, surfaceContainerHigh = o.cardAlt, surfaceContainerHighest = o.cardAlt,
        outline = o.stroke, outlineVariant = o.stroke, error = o.danger, onError = Color.White,
        inverseSurface = o.ink, inverseOnSurface = o.bg, scrim = Color.Black,
    ) else lightColorScheme(
        primary = o.brand, onPrimary = o.onBrand, primaryContainer = o.brandSoft, onPrimaryContainer = o.ink,
        secondary = o.brand2, onSecondary = Color.White, secondaryContainer = o.brandSoft, onSecondaryContainer = o.ink,
        tertiary = o.teal, background = o.bg, onBackground = o.ink, surface = o.bg, onSurface = o.ink,
        surfaceVariant = o.cardAlt, onSurfaceVariant = o.inkSoft, surfaceContainerLowest = Color.White, surfaceContainerLow = o.card,
        surfaceContainer = o.card, surfaceContainerHigh = o.cardAlt, surfaceContainerHighest = o.bgAlt,
        outline = o.stroke, outlineVariant = o.stroke, error = o.danger, onError = Color.White,
        inverseSurface = o.ink, inverseOnSurface = o.bg, scrim = Color.Black,
    )
    CompositionLocalProvider(LocalOto provides o, LocalDark provides dark) {
        MaterialTheme(colorScheme = scheme, typography = Type, shapes = AppShapes, content = content)
    }
}

/** Monogram gradients for avatars (brand-harmonised, deterministic per contact). */
val AvatarPalette = listOf(
    listOf(Color(0xFF4F46E5), Color(0xFF9333EA)), listOf(Color(0xFF17A2B8), Color(0xFF4F46E5)),
    listOf(Color(0xFF0EA371), Color(0xFF17A2B8)), listOf(Color(0xFFF59E0B), Color(0xFFEC4899)),
    listOf(Color(0xFFEC4899), Color(0xFF9333EA)), listOf(Color(0xFF6366F1), Color(0xFF06B6D4)),
    listOf(Color(0xFF8B5CF6), Color(0xFFD946EF)), listOf(Color(0xFFF97316), Color(0xFFE11D48)),
)

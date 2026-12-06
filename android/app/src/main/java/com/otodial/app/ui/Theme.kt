package com.otodial.app.ui

import androidx.compose.foundation.isSystemInDarkTheme
import androidx.compose.material3.ColorScheme
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Shapes
import androidx.compose.material3.Typography
import androidx.compose.material3.darkColorScheme
import androidx.compose.material3.lightColorScheme
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontFamily
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp

/**
 * Otodial brand, adapted to Material 3. Pulled from the web frontend:
 *  - primary indigo-600 #4F46E5 / indigo-500 #6366F1 (buttons, links, hero), purple-600 #9333EA (brand gradient)
 *  - emerald-500 #10B981 (success / call), slate-900 #0F172A dark surface, gray-50 #F9FAFB light background
 *  - ink #111827 logo tile, Roboto type.
 */
object Brand {
    val Indigo600 = Color(0xFF4F46E5)
    val Indigo500 = Color(0xFF6366F1)
    val Indigo400 = Color(0xFF818CF8)
    val Indigo300 = Color(0xFFA5B4FC)
    val Indigo950 = Color(0xFF1E1B4B)
    val Indigo900 = Color(0xFF312E81)
    val Purple600 = Color(0xFF9333EA)
    val Purple400 = Color(0xFFC084FC)
    val Emerald500 = Color(0xFF10B981)
    val Emerald600 = Color(0xFF059669)
    val Red500 = Color(0xFFEF4444)
    val Red600 = Color(0xFFDC2626)
    val Amber500 = Color(0xFFF59E0B)
    val Ink = Color(0xFF111827)
    val Slate950 = Color(0xFF020617)
    val Slate900 = Color(0xFF0F172A)
    val Slate800 = Color(0xFF1E293B)
    val Slate700 = Color(0xFF334155)
    val Gray50 = Color(0xFFF9FAFB)

    val gradient = Brush.linearGradient(listOf(Indigo500, Purple600))
    val callGradient = Brush.verticalGradient(listOf(Color(0xFF1B1F4B), Color(0xFF111433), Color(0xFF070914)))
}

private val Light = lightColorScheme(
    primary = Brand.Indigo600, onPrimary = Color.White,
    primaryContainer = Color(0xFFE0E7FF), onPrimaryContainer = Color(0xFF1E1B4B),
    secondary = Brand.Purple600, onSecondary = Color.White,
    secondaryContainer = Color(0xFFF3E8FF), onSecondaryContainer = Color(0xFF3B0764),
    tertiary = Brand.Emerald600, onTertiary = Color.White,
    tertiaryContainer = Color(0xFFD1FAE5), onTertiaryContainer = Color(0xFF064E3B),
    background = Color(0xFFF7F8FC), onBackground = Brand.Ink,
    surface = Color(0xFFF7F8FC), onSurface = Brand.Ink,
    surfaceVariant = Color(0xFFEDEFF7), onSurfaceVariant = Color(0xFF5B6275),
    surfaceContainerLowest = Color.White, surfaceContainerLow = Color(0xFFFBFBFE),
    surfaceContainer = Color(0xFFF1F2F9), surfaceContainerHigh = Color(0xFFEAECF5), surfaceContainerHighest = Color(0xFFE3E6F1),
    outline = Color(0xFFD3D7E3), outlineVariant = Color(0xFFE6E8F0),
    error = Brand.Red600, onError = Color.White,
)

private val Dark = darkColorScheme(
    primary = Brand.Indigo400, onPrimary = Color(0xFF14123A),
    primaryContainer = Color(0xFF2E2A7A), onPrimaryContainer = Color(0xFFE0E7FF),
    secondary = Brand.Purple400, onSecondary = Color(0xFF2E0A52),
    secondaryContainer = Color(0xFF4C1D95), onSecondaryContainer = Color(0xFFF3E8FF),
    tertiary = Color(0xFF34D399), onTertiary = Color(0xFF003824),
    tertiaryContainer = Color(0xFF065F46), onTertiaryContainer = Color(0xFFD1FAE5),
    background = Color(0xFF0B1020), onBackground = Color(0xFFE6E9F2),
    surface = Color(0xFF0B1020), onSurface = Color(0xFFE6E9F2),
    surfaceVariant = Color(0xFF1C2338), onSurfaceVariant = Color(0xFFA3AAC0),
    surfaceContainerLowest = Color(0xFF070B17), surfaceContainerLow = Color(0xFF10172A),
    surfaceContainer = Color(0xFF141B30), surfaceContainerHigh = Color(0xFF1A2238), surfaceContainerHighest = Color(0xFF212A42),
    outline = Color(0xFF39425C), outlineVariant = Color(0xFF262E45),
    error = Color(0xFFF87171), onError = Color(0xFF450A0A),
)

private val Type = Typography(
    displaySmall = TextStyle(fontFamily = FontFamily.Default, fontWeight = FontWeight.Normal, fontSize = 38.sp, letterSpacing = 0.sp),
    headlineLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 32.sp, letterSpacing = (-0.5).sp),
    headlineMedium = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 28.sp, letterSpacing = (-0.4).sp),
    headlineSmall = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 24.sp, letterSpacing = (-0.2).sp),
    titleLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 22.sp),
    titleMedium = TextStyle(fontWeight = FontWeight.Medium, fontSize = 16.sp, letterSpacing = 0.1.sp),
    titleSmall = TextStyle(fontWeight = FontWeight.Medium, fontSize = 14.sp),
    bodyLarge = TextStyle(fontSize = 16.sp, lineHeight = 23.sp),
    bodyMedium = TextStyle(fontSize = 14.sp, lineHeight = 20.sp),
    labelLarge = TextStyle(fontWeight = FontWeight.SemiBold, fontSize = 15.sp, letterSpacing = 0.1.sp),
    labelMedium = TextStyle(fontWeight = FontWeight.Medium, fontSize = 12.sp, letterSpacing = 0.3.sp),
)

private val AppShapes = Shapes(
    extraSmall = RoundedCornerShape(8.dp), small = RoundedCornerShape(12.dp), medium = RoundedCornerShape(18.dp),
    large = RoundedCornerShape(24.dp), extraLarge = RoundedCornerShape(32.dp),
)

val LocalDark = staticCompositionLocalOf { false }

@Composable
fun OtodialTheme(mode: String = "system", content: @Composable () -> Unit) {
    val dark = when (mode) { "dark" -> true; "light" -> false; else -> isSystemInDarkTheme() }
    val scheme: ColorScheme = if (dark) Dark else Light
    CompositionLocalProvider(LocalDark provides dark) {
        MaterialTheme(colorScheme = scheme, typography = Type, shapes = AppShapes, content = content)
    }
}

/** Deterministic avatar colors (brand-harmonised). */
val AvatarPalette = listOf(
    listOf(Color(0xFF6366F1), Color(0xFF8B5CF6)), listOf(Color(0xFF0EA5E9), Color(0xFF6366F1)),
    listOf(Color(0xFF10B981), Color(0xFF0EA5E9)), listOf(Color(0xFFF59E0B), Color(0xFFEF4444)),
    listOf(Color(0xFFEC4899), Color(0xFF8B5CF6)), listOf(Color(0xFF14B8A6), Color(0xFF22C55E)),
    listOf(Color(0xFF8B5CF6), Color(0xFFD946EF)), listOf(Color(0xFFF97316), Color(0xFFF43F5E)),
)

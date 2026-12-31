package com.otodial.app.ui

import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import kotlinx.coroutines.launch

/** Soft brand "signal field": slow drifting light orbs. Theme-aware (lavender paper in light, deep ink in dark). */
@Composable
fun SignalBackdrop(modifier: Modifier = Modifier, animate: Boolean = true) {
    val o = Oto.c
    val t = rememberInfiniteTransition(label = "bg")
    val p by if (animate) t.animateFloat(0f, 1f, infiniteRepeatable(tween(14000, easing = LinearEasing), RepeatMode.Reverse), label = "p") else remember { mutableFloatStateOf(0.3f) }
    Canvas(modifier.fillMaxSize().background(o.bg)) {
        val a = if (o.dark) 0.34f else 0.20f
        drawCircle(Brush.radialGradient(listOf(Brand.Indigo.copy(alpha = a), Color.Transparent), center = Offset(size.width * (0.15f + 0.2f * p), size.height * 0.12f), radius = size.width * 0.9f),
            radius = size.width * 0.9f, center = Offset(size.width * (0.15f + 0.2f * p), size.height * 0.12f))
        drawCircle(Brush.radialGradient(listOf(Brand.Purple.copy(alpha = a * 0.85f), Color.Transparent), center = Offset(size.width * (0.95f - 0.15f * p), size.height * 0.38f), radius = size.width * 0.75f),
            radius = size.width * 0.75f, center = Offset(size.width * (0.95f - 0.15f * p), size.height * 0.38f))
        drawCircle(Brush.radialGradient(listOf(Brand.Teal.copy(alpha = a * 0.6f), Color.Transparent), center = Offset(size.width * 0.3f, size.height * (0.92f - 0.08f * p)), radius = size.width * 0.7f),
            radius = size.width * 0.7f, center = Offset(size.width * 0.3f, size.height * (0.92f - 0.08f * p)))
    }
}

@OptIn(androidx.compose.foundation.layout.ExperimentalLayoutApi::class)
@Composable
fun WelcomeScreen(onGoogle: () -> Unit, onLogin: () -> Unit, onSignup: () -> Unit, googleLoading: Boolean = false, animate: Boolean = true) {
    val o = Oto.c
    val ink = if (o.dark) Color.White else Color(0xFF262626)
    Box(Modifier.fillMaxSize(), contentAlignment = Alignment.TopCenter) {
        SignalBackdrop(animate = animate)
        BoxWithConstraints(Modifier.fillMaxSize().systemBarsPadding(), contentAlignment = Alignment.TopCenter) {
            val compact = maxHeight < 720.dp
            val veryShort = maxHeight < 540.dp
            Column(
                Modifier.widthIn(max = 480.dp).fillMaxWidth().verticalScroll(rememberScrollState())
                    .heightIn(min = maxHeight).height(IntrinsicSize.Min).padding(horizontal = if (compact) 22.dp else 26.dp),
                horizontalAlignment = Alignment.CenterHorizontally
            ) {
                Spacer(Modifier.height(if (compact) 12.dp else 24.dp))
                androidx.compose.foundation.Image(
                    painter = androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.otodial_mark),
                    contentDescription = null,
                    colorFilter = androidx.compose.ui.graphics.ColorFilter.tint(ink),
                    modifier = Modifier.size(if (compact) 40.dp else 64.dp)
                )
                Spacer(Modifier.height(if (compact) 6.dp else 10.dp))
                Text("OTO DIAL", color = ink, fontSize = if (compact) 18.sp else 24.sp,
                    lineHeight = if (compact) 22.sp else 28.sp, fontWeight = FontWeight.Bold,
                    letterSpacing = if (compact) 2.sp else 3.sp, maxLines = 1)

                Spacer(Modifier.height(if (compact) 14.dp else 24.dp))
                Spacer(Modifier.weight(1f))
                HeroLineCard(compact)
                Spacer(Modifier.height(if (compact) 10.dp else 14.dp))
                if (!veryShort) {
                    androidx.compose.foundation.layout.FlowRow(
                        modifier = Modifier.fillMaxWidth(),
                        horizontalArrangement = Arrangement.spacedBy(6.dp, Alignment.CenterHorizontally),
                        verticalArrangement = Arrangement.spacedBy(8.dp)
                    ) {
                        listOf("No VPN", "US numbers", "Recordings & transcripts").forEach { label ->
                            Text(label, color = o.inkSoft, fontSize = 11.sp, lineHeight = 16.sp, fontWeight = FontWeight.Medium,
                                maxLines = 1, modifier = Modifier.clip(RoundedCornerShape(50)).background(o.card)
                                    .border(1.dp, o.stroke, RoundedCornerShape(50)).padding(horizontal = 8.dp, vertical = 6.dp))
                        }
                    }
                }
                Spacer(Modifier.height(if (compact) 14.dp else 24.dp))
                Text("Your business line,\nalive in your pocket.",
                    style = MaterialTheme.typography.headlineLarge.copy(fontSize = if (compact) 28.sp else 34.sp, lineHeight = if (compact) 33.sp else 40.sp),
                    color = o.ink, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(if (compact) 6.dp else 10.dp))
                Text("Call and text from your Otodial number anywhere. Calls ring even when the app is closed.",
                    style = if (compact) MaterialTheme.typography.bodyMedium else MaterialTheme.typography.bodyLarge,
                    color = o.inkSoft, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(if (compact) 16.dp else 24.dp))
                Spacer(Modifier.weight(1f))
                GoogleButton(onGoogle, loading = googleLoading)
                Spacer(Modifier.height(if (compact) 8.dp else 12.dp))
                PrimaryButton("Create free account", onSignup)
                Spacer(Modifier.height(4.dp))
                TextButton(onClick = onLogin, modifier = Modifier.fillMaxWidth()) {
                    Text("I already have an account", color = o.brand, style = MaterialTheme.typography.labelLarge)
                }
                Spacer(Modifier.height(if (compact) 4.dp else 12.dp))
            }
        }
    }
}

@Composable
private fun HeroLineCard(compact: Boolean = false) {
    Box(Modifier.fillMaxWidth().clip(RoundedCornerShape(28.dp)).background(Brand.gradient)) {
        Canvas(Modifier.matchParentSize()) {
            for (i in 0..5) drawCircle(Color.White.copy(alpha = 0.08f), radius = size.height * (0.35f + i * 0.22f),
                center = Offset(size.width * 0.92f, size.height * 0.1f), style = androidx.compose.ui.graphics.drawscope.Stroke(1.2f))
        }
        Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp, vertical = if (compact) 14.dp else 22.dp)) {
            Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                Text("UNLIMITED CALLING", color = Color.White.copy(alpha = 0.9f), style = MaterialTheme.typography.labelSmall, modifier = Modifier.weight(1f))
                Box(Modifier.size(if (compact) 30.dp else 38.dp).clip(androidx.compose.foundation.shape.CircleShape)
                    .background(Color.White.copy(alpha = 0.18f)), contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Call, null, tint = Color.White, modifier = Modifier.size(if (compact) 17.dp else 21.dp))
                }
            }
            Spacer(Modifier.height(if (compact) 4.dp else 8.dp))
            Text("Your US business number", color = Color.White,
                style = MaterialTheme.typography.headlineMedium.copy(fontSize = if (compact) 21.sp else 22.sp, lineHeight = if (compact) 26.sp else 28.sp))
            Spacer(Modifier.height(5.dp))
            Text("Calls and texts in one place", color = Color.White.copy(alpha = 0.88f), style = MaterialTheme.typography.bodySmall)
        }
    }
}

/** Quiet backdrop for the forms: flat surface with one soft brand glow at the top. */
@Composable
private fun FormBackdrop() {
    val o = Oto.c
    Canvas(Modifier.fillMaxSize().background(o.bg)) {
        val a = if (o.dark) 0.28f else 0.13f
        drawCircle(Brush.radialGradient(listOf(Brand.Indigo.copy(alpha = a), Color.Transparent), center = Offset(size.width * 0.5f, 0f), radius = size.width * 0.95f),
            radius = size.width * 0.95f, center = Offset(size.width * 0.5f, 0f))
    }
}

@Composable
fun AuthFormScreen(
    signup: Boolean,
    onSubmit: suspend (name: String, email: String, password: String) -> String?,
    onGoogle: () -> Unit,
    googleLoading: Boolean,
    externalError: String?,
    onBack: () -> Unit,
    onSwitch: () -> Unit,
    onForgot: (() -> Unit)? = null,
) {
    val o = Oto.c
    val ctx = androidx.compose.ui.platform.LocalContext.current
    var name by remember { mutableStateOf("") }
    var email by remember { mutableStateOf("") }
    var pw by remember { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var attempted by remember { mutableStateOf(false) }
    var error by remember(externalError) { mutableStateOf(externalError) }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val nameErr = if (attempted && signup && name.isBlank()) "Enter your name" else null
    val emailErr = if (attempted && !(email.contains('@') && email.substringAfter('@').contains('.'))) "Enter a valid email address" else null
    val pwErr = if (attempted && pw.length < (if (signup) 8 else 1)) (if (signup) "Use at least 8 characters" else "Enter your password") else null
    val submit: () -> Unit = {
        attempted = true
        val ok = (!signup || name.isNotBlank()) && email.contains('@') && email.substringAfter('@').contains('.') && pw.length >= (if (signup) 8 else 1)
        if (ok && !busy) {
            busy = true; error = null; focus.clearFocus()
            scope.launch { error = try { onSubmit(name, email, pw) } catch (e: Exception) { "Something went wrong. Please try again." }; busy = false }
        }
    }
    Box(Modifier.fillMaxSize()) {
        FormBackdrop()
        Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp)) {
            Spacer(Modifier.height(8.dp))
            IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack, bg = o.card)
            Spacer(Modifier.height(22.dp))
            LogoMark(52.dp)
            Spacer(Modifier.height(20.dp))
            Text(if (signup) "Create your account" else "Welcome back", style = MaterialTheme.typography.headlineMedium, color = o.ink)
            Spacer(Modifier.height(6.dp))
            Text(if (signup) "Get your Otodial line in a couple of minutes." else "Sign in to call and text from your Otodial number.",
                style = MaterialTheme.typography.bodyLarge, color = o.inkSoft)
            Spacer(Modifier.height(26.dp))
            Column(verticalArrangement = Arrangement.spacedBy(16.dp)) {
                if (signup) OtoField(name, { name = it }, "Full name", placeholder = "Jane Cooper", leading = Icons.Rounded.Person, error = nameErr,
                    keyboardOptions = KeyboardOptions(capitalization = androidx.compose.ui.text.input.KeyboardCapitalization.Words, imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focus.moveFocus(FocusDirection.Down) }))
                OtoField(email, { email = it.trim() }, "Email", placeholder = "you@company.com", leading = Icons.Rounded.AlternateEmail, error = emailErr,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    keyboardActions = KeyboardActions(onNext = { focus.moveFocus(FocusDirection.Down) }))
                Column {
                    OtoField(pw, { pw = it }, "Password", placeholder = if (signup) "At least 8 characters" else "Your password", leading = Icons.Rounded.Lock, error = pwErr,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { submit() }),
                        visual = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                        trailing = {
                            Box(Modifier.size(40.dp).clip(androidx.compose.foundation.shape.CircleShape).clickable { show = !show }, contentAlignment = Alignment.Center) {
                                Icon(if (show) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (show) "Hide password" else "Show password", tint = o.inkMuted, modifier = Modifier.size(20.dp))
                            }
                        })
                    if (!signup) Text("Forgot password?", color = o.brand, style = MaterialTheme.typography.labelLarge.copy(fontSize = 13.5.sp),
                        modifier = Modifier.align(Alignment.End).clip(RoundedCornerShape(8.dp)).clickable { onForgot?.invoke() ?: ctx.openWeb("/forgot-password") }.padding(horizontal = 4.dp, vertical = 8.dp))
                }
            }
            if (error != null) {
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).background(o.dangerSoft).padding(14.dp), verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.ErrorOutline, null, tint = o.danger, modifier = Modifier.size(18.dp))
                    Spacer(Modifier.width(10.dp))
                    Text(error!!, color = o.danger, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Spacer(Modifier.height(if (signup || error != null) 22.dp else 10.dp))
            PrimaryButton(if (signup) "Create account" else "Sign in", submit, loading = busy)
            Row(Modifier.fillMaxWidth().padding(vertical = 22.dp), verticalAlignment = Alignment.CenterVertically) {
                HorizontalDivider(Modifier.weight(1f), color = o.stroke)
                Text("  or  ", style = MaterialTheme.typography.labelMedium, color = o.inkMuted)
                HorizontalDivider(Modifier.weight(1f), color = o.stroke)
            }
            GoogleButton(onGoogle, loading = googleLoading, text = if (signup) "Sign up with Google" else "Continue with Google")
            Spacer(Modifier.height(24.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Text(if (signup) "Already have an account?" else "New to Otodial?", color = o.inkSoft, style = MaterialTheme.typography.bodyMedium)
                Text(if (signup) " Sign in" else " Create an account", color = o.brand, style = MaterialTheme.typography.labelLarge,
                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onSwitch).padding(vertical = 8.dp, horizontal = 2.dp))
            }
            if (signup) {
                Spacer(Modifier.height(4.dp))
                Text("By creating an account you agree to our Terms and Privacy Policy.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted,
                    textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(horizontal = 12.dp))
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

data class OnboardItem(val icon: ImageVector, val title: String, val body: String, val done: Boolean, val onFix: () -> Unit)

@Composable
fun OnboardingScreen(items: List<OnboardItem>, onDone: () -> Unit) {
    val o = Oto.c
    Box(Modifier.fillMaxSize()) {
        SignalBackdrop(animate = false)
        val compact = androidx.compose.ui.platform.LocalConfiguration.current.screenHeightDp < 720
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(horizontal = 22.dp)) {
            Spacer(Modifier.height(if (compact) 16.dp else 34.dp))
            val ink = if (o.dark) Color.White else Color(0xFF262626)
            Row(verticalAlignment = Alignment.CenterVertically) {
                androidx.compose.foundation.Image(
                    painter = androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.otodial_mark),
                    contentDescription = null,
                    colorFilter = androidx.compose.ui.graphics.ColorFilter.tint(ink),
                    modifier = Modifier.size(if (compact) 40.dp else 48.dp))
                Spacer(Modifier.width(12.dp))
                Text("OTO DIAL", color = ink, fontSize = 22.sp, fontWeight = FontWeight.Bold, letterSpacing = 2.sp, maxLines = 1)
            }
            Spacer(Modifier.height(if (compact) 12.dp else 20.dp))
            Text("Let's make your line ring", style = MaterialTheme.typography.headlineMedium, color = o.ink)
            Spacer(Modifier.height(6.dp))
            Text("A few permissions so calls reach you instantly, even when your phone is locked.", style = MaterialTheme.typography.bodyLarge, color = o.inkSoft)
            Spacer(Modifier.height(if (compact) 14.dp else 22.dp))
            Column(Modifier.weight(1f).verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(10.dp)) {
                items.forEach { it ->
                    OtoCard(padding = PaddingValues(if (compact) 12.dp else 16.dp), onClick = if (!it.done) it.onFix else null) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(44.dp).clip(Squircle).background(if (it.done) o.successSoft else o.brandSoft), contentAlignment = Alignment.Center) {
                                Icon(if (it.done) Icons.Rounded.Check else it.icon, null, tint = if (it.done) o.success else o.brand, modifier = Modifier.size(22.dp))
                            }
                            Spacer(Modifier.width(14.dp))
                            Column(Modifier.weight(1f)) {
                                Text(it.title, style = MaterialTheme.typography.titleMedium, color = o.ink)
                                Text(it.body, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                            }
                            if (!it.done) Text("Allow", color = o.brand, style = MaterialTheme.typography.labelLarge, modifier = Modifier.padding(start = 8.dp))
                        }
                    }
                }
            }
            Spacer(Modifier.height(12.dp))
            PrimaryButton(if (items.all { it.done }) "Start calling" else "Continue", onDone)
            Spacer(Modifier.height(18.dp))
        }
    }
}

@Composable
fun LockScreen(onUnlock: () -> Unit) {
    val o = Oto.c
    LaunchedEffect(Unit) { onUnlock() }
    Box(Modifier.fillMaxSize()) {
        SignalBackdrop(animate = false)
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            LogoMark(76.dp, glow = true)
            Spacer(Modifier.height(24.dp))
            Text("Otodial is locked", style = MaterialTheme.typography.headlineSmall, color = o.ink)
            Spacer(Modifier.height(6.dp))
            Text("Calls still ring while locked.", style = MaterialTheme.typography.bodyMedium, color = o.inkMuted, textAlign = TextAlign.Center)
            Spacer(Modifier.height(28.dp))
            PrimaryButton("Unlock", onUnlock, icon = Icons.Rounded.Fingerprint, modifier = Modifier.widthIn(max = 260.dp))
        }
    }
}

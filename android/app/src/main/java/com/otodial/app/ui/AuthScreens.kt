package com.otodial.app.ui

import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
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
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.blur
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.R
import com.otodial.app.data.AppViewModel
import kotlinx.coroutines.launch

@Composable
private fun AuthBackdrop(content: @Composable BoxScope.() -> Unit) {
    val dark = LocalDark.current
    val t = rememberInfiniteTransition(label = "auth")
    val a by t.animateFloat(0f, 1f, infiniteRepeatable(tween(11000, easing = LinearEasing), RepeatMode.Reverse), label = "a")
    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        Canvas(Modifier.fillMaxSize().blur(80.dp)) {
            val alpha = if (dark) 0.45f else 0.28f
            drawCircle(Brush.radialGradient(listOf(Brand.Indigo500.copy(alpha = alpha), Color.Transparent)), radius = size.width * 0.8f,
                center = Offset(size.width * (0.1f + 0.3f * a), size.height * 0.08f))
            drawCircle(Brush.radialGradient(listOf(Brand.Purple600.copy(alpha = alpha * 0.85f), Color.Transparent)), radius = size.width * 0.7f,
                center = Offset(size.width * (1f - 0.25f * a), size.height * 0.32f))
        }
        content()
    }
}

@Composable
fun LogoMark(size: androidx.compose.ui.unit.Dp = 72.dp) {
    Image(painterResource(R.drawable.brand_logo), "Otodial", Modifier.size(size).shadow(18.dp, RoundedCornerShape(size * 0.28f), spotColor = Brand.Indigo600).clip(RoundedCornerShape(size * 0.28f)))
}

@Composable
fun WelcomeScreen(onLogin: () -> Unit, onSignup: () -> Unit) {
    var shown by remember { mutableStateOf(false) }
    LaunchedEffect(Unit) { shown = true }
    AuthBackdrop {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.weight(1f))
            AnimatedVisibility(shown, enter = fadeIn(tween(500)) + scaleIn(tween(600, easing = FastOutSlowInEasing), initialScale = 0.8f)) { LogoMark(88.dp) }
            Spacer(Modifier.height(28.dp))
            AnimatedVisibility(shown, enter = fadeIn(tween(500, 150)) + slideInVertically(tween(500, 150)) { it / 3 }) {
                Column(horizontalAlignment = Alignment.CenterHorizontally) {
                    Text("Otodial", style = MaterialTheme.typography.headlineLarge, fontSize = 40.sp)
                    Spacer(Modifier.height(10.dp))
                    Text("Your US business line, in your pocket.\nCrystal-clear calls and texts from anywhere.", style = MaterialTheme.typography.bodyLarge,
                        color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center)
                }
            }
            Spacer(Modifier.height(28.dp))
            AnimatedVisibility(shown, enter = fadeIn(tween(500, 300))) {
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    Feature(Icons.Rounded.GraphicEq, "HD calls"); Feature(Icons.Rounded.Sms, "Texting"); Feature(Icons.Rounded.Lock, "Private")
                }
            }
            Spacer(Modifier.weight(1.2f))
            AnimatedVisibility(shown, enter = fadeIn(tween(500, 450)) + slideInVertically(tween(500, 450)) { it }) {
                Column {
                    GradientButton("Create free account", onSignup, Modifier.fillMaxWidth())
                    Spacer(Modifier.height(12.dp))
                    OutlinedButton(onLogin, Modifier.fillMaxWidth().height(56.dp), shape = RoundedCornerShape(18.dp)) { Text("I already have an account", style = MaterialTheme.typography.labelLarge) }
                }
            }
        }
    }
}

@Composable private fun Feature(icon: androidx.compose.ui.graphics.vector.ImageVector, label: String) {
    Row(Modifier.clip(RoundedCornerShape(50)).background(MaterialTheme.colorScheme.surfaceContainerHigh.copy(alpha = 0.8f)).padding(horizontal = 12.dp, vertical = 8.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(16.dp)); Spacer(Modifier.width(6.dp))
        Text(label, style = MaterialTheme.typography.labelMedium)
    }
}

@Composable
fun AuthScreen(vm: AppViewModel, signup: Boolean, onBack: () -> Unit, onSwitch: () -> Unit) {
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    var name by rememberSaveable { mutableStateOf("") }
    var email by rememberSaveable { mutableStateOf("") }
    var password by rememberSaveable { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val emailOk = Regex("^[^@\\s]+@[^@\\s]+\\.[^@\\s]+$").matches(email.trim())
    val valid = emailOk && password.length >= (if (signup) 8 else 1) && (!signup || name.isNotBlank())

    fun submit() {
        if (!valid || busy) return
        focus.clearFocus(); busy = true; error = null
        scope.launch {
            error = if (signup) vm.signup(name, email, password) else vm.login(email, password)
            busy = false
        }
    }

    AuthBackdrop {
        Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 24.dp)) {
            IconButton(onClick = onBack, modifier = Modifier.padding(top = 4.dp).offset(x = (-12).dp)) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back") }
            Spacer(Modifier.height(12.dp))
            LogoMark(56.dp)
            Spacer(Modifier.height(24.dp))
            Text(if (signup) "Create your account" else "Welcome back", style = MaterialTheme.typography.headlineLarge)
            Spacer(Modifier.height(6.dp))
            Text(if (signup) "Start calling and texting in minutes." else "Sign in to make and receive calls.", style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(28.dp))
            val fieldShape = RoundedCornerShape(16.dp)
            if (signup) {
                OutlinedTextField(name, { name = it; error = null }, label = { Text("Full name") }, singleLine = true, shape = fieldShape,
                    leadingIcon = { Icon(Icons.Rounded.Person, null) }, modifier = Modifier.fillMaxWidth(),
                    keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next))
                Spacer(Modifier.height(14.dp))
            }
            OutlinedTextField(email, { email = it; error = null }, label = { Text("Email") }, singleLine = true, shape = fieldShape,
                leadingIcon = { Icon(Icons.Rounded.AlternateEmail, null) }, modifier = Modifier.fillMaxWidth(),
                isError = email.isNotBlank() && !emailOk && email.contains("."),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next))
            Spacer(Modifier.height(14.dp))
            OutlinedTextField(password, { password = it; error = null }, label = { Text("Password") }, singleLine = true, shape = fieldShape,
                leadingIcon = { Icon(Icons.Rounded.Lock, null) },
                trailingIcon = { IconButton(onClick = { show = !show }) { Icon(if (show) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (show) "Hide password" else "Show password") } },
                visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                supportingText = if (signup) ({ Text("At least 8 characters") }) else null,
                modifier = Modifier.fillMaxWidth(),
                keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                keyboardActions = KeyboardActions(onDone = { submit() }))
            if (!signup) TextButton(onClick = { ctx.openWeb("/forgot-password") }, modifier = Modifier.align(Alignment.End)) { Text("Forgot password?") }
            AnimatedVisibility(error != null) {
                Row(Modifier.fillMaxWidth().padding(vertical = 8.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.error.copy(alpha = 0.1f)).padding(14.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.ErrorOutline, null, tint = MaterialTheme.colorScheme.error); Spacer(Modifier.width(10.dp))
                    Text(error ?: "", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.bodyMedium)
                }
            }
            Spacer(Modifier.height(16.dp))
            GradientButton(if (signup) "Create account" else "Sign in", ::submit, Modifier.fillMaxWidth(), enabled = valid, loading = busy)
            Spacer(Modifier.height(18.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Text(if (signup) "Already have an account?" else "New to Otodial?", color = MaterialTheme.colorScheme.onSurfaceVariant)
                TextButton(onClick = onSwitch) { Text(if (signup) "Sign in" else "Create account", fontWeight = FontWeight.SemiBold) }
            }
            if (signup) Text("By continuing you agree to the Otodial Terms and Privacy Policy.", style = MaterialTheme.typography.bodySmall,
                color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth().padding(bottom = 24.dp))
        }
    }
}

// ============================================================================ Onboarding (permissions)
@Composable
fun OnboardingScreen(onDone: () -> Unit) {
    val ctx = LocalContext.current
    var perms by remember { mutableStateOf(readPerms(ctx)) }
    androidx.lifecycle.compose.LifecycleResumeEffect(Unit) { perms = readPerms(ctx); onPauseOrDispose { } }
    val multi = androidx.activity.compose.rememberLauncherForActivityResult(androidx.activity.result.contract.ActivityResultContracts.RequestMultiplePermissions()) { perms = readPerms(ctx) }
    fun askBasics() {
        val list = mutableListOf(android.Manifest.permission.RECORD_AUDIO, android.Manifest.permission.READ_CONTACTS)
        if (android.os.Build.VERSION.SDK_INT >= 33) list += android.Manifest.permission.POST_NOTIFICATIONS
        if (android.os.Build.VERSION.SDK_INT >= 31) list += android.Manifest.permission.BLUETOOTH_CONNECT
        multi.launch(list.toTypedArray())
    }
    AuthBackdrop {
        Column(Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(24.dp)) {
            Spacer(Modifier.height(16.dp))
            Box(Modifier.size(64.dp).clip(RoundedCornerShape(22.dp)).background(Brand.gradient), contentAlignment = Alignment.Center) {
                Icon(Icons.Rounded.RingVolume, null, tint = Color.White, modifier = Modifier.size(32.dp)) }
            Spacer(Modifier.height(20.dp))
            Text("Never miss a call", style = MaterialTheme.typography.headlineLarge)
            Spacer(Modifier.height(8.dp))
            Text("Otodial needs a few permissions to ring like a real phone — even when the app is closed or your screen is locked.",
                style = MaterialTheme.typography.bodyLarge, color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(24.dp))
            Group {
                PermRow(Icons.Rounded.Mic, "Microphone", "So people can hear you", perms.mic) { askBasics() }
                HorizontalDivider(Modifier.padding(start = 58.dp), color = MaterialTheme.colorScheme.outlineVariant)
                PermRow(Icons.Rounded.Notifications, "Notifications", "Ring for incoming calls", perms.notifications) { askBasics() }
                HorizontalDivider(Modifier.padding(start = 58.dp), color = MaterialTheme.colorScheme.outlineVariant)
                PermRow(Icons.Rounded.Fullscreen, "Lock-screen calls", "Answer from the lock screen", perms.fullScreen) { ctx.openFullScreenSettings() }
                HorizontalDivider(Modifier.padding(start = 58.dp), color = MaterialTheme.colorScheme.outlineVariant)
                PermRow(Icons.Rounded.BatteryChargingFull, "Unrestricted battery", "Calls arrive instantly", perms.battery) { ctx.requestIgnoreBattery() }
                HorizontalDivider(Modifier.padding(start = 58.dp), color = MaterialTheme.colorScheme.outlineVariant)
                PermRow(Icons.Rounded.Contacts, "Contacts", "Optional — see who's calling", perms.contacts) { askBasics() }
            }
            Spacer(Modifier.height(28.dp))
            val allCore = perms.mic && perms.notifications
            GradientButton(if (allCore) "Continue" else "Allow access", { if (allCore) onDone() else askBasics() }, Modifier.fillMaxWidth())
            TextButton(onClick = onDone, modifier = Modifier.align(Alignment.CenterHorizontally).padding(top = 8.dp)) { Text("Not now") }
        }
    }
}

@Composable
fun LockScreen(onUnlock: () -> Unit) {
    LaunchedEffect(Unit) { onUnlock() }
    AuthBackdrop {
        Column(Modifier.fillMaxSize().systemBarsPadding().padding(32.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            LogoMark(80.dp)
            Spacer(Modifier.height(24.dp))
            Text("Otodial is locked", style = MaterialTheme.typography.headlineSmall)
            Spacer(Modifier.height(8.dp))
            Text("Unlock to see your calls and messages.", color = MaterialTheme.colorScheme.onSurfaceVariant)
            Spacer(Modifier.height(32.dp))
            GradientButton("Unlock", onUnlock, Modifier.width(220.dp), icon = Icons.Rounded.Fingerprint)
        }
    }
}

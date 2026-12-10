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
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.biometric.BiometricManager
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import androidx.core.content.getSystemService
import androidx.lifecycle.compose.LifecycleResumeEffect
import com.otodial.app.BuildConfig
import com.otodial.app.CallService
import com.otodial.app.Prefs
import com.otodial.app.Push
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.Phone
import com.otodial.app.engine.Engine
import com.otodial.app.telecom.TelecomBridge

data class PermState(val notifications: Boolean, val mic: Boolean, val contacts: Boolean, val fullScreen: Boolean, val battery: Boolean)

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

@Composable
fun SettingsScreen(vm: AppViewModel, registration: String, themeMode: String, onThemeMode: (String) -> Unit) {
    val ctx = LocalContext.current
    val user by vm.user.collectAsState()
    val account by vm.account.collectAsState()
    val numbers by vm.numbers.collectAsState()
    val regError by Engine.registrationError.collectAsState()
    var perms by remember { mutableStateOf(readPerms(ctx)) }
    LifecycleResumeEffect(Unit) { perms = readPerms(ctx); onPauseOrDispose { } }
    var keepAlive by remember { mutableStateOf(Prefs.keepAlive(ctx)) }
    var telecom by remember { mutableStateOf(Prefs.useTelecom(ctx)) }
    var vibrate by remember { mutableStateOf(Prefs.vibrateOnRing(ctx)) }
    var haptics by remember { mutableStateOf(Prefs.haptics(ctx)) }
    var lock by remember { mutableStateOf(Prefs.appLock(ctx)) }
    var confirmOut by remember { mutableStateOf(false) }
    val bioOk = remember { BiometricManager.from(ctx).canAuthenticate(BiometricManager.Authenticators.BIOMETRIC_WEAK or BiometricManager.Authenticators.DEVICE_CREDENTIAL) == BiometricManager.BIOMETRIC_SUCCESS }
    val notifLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms = readPerms(ctx) }
    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms = readPerms(ctx) }
    val contactsLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms = readPerms(ctx); vm.loadPhoneContacts() }

    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).statusBarsPadding()) {
        ScreenTitle("Settings")

        // Profile hero
        Box(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 8.dp).clip(RoundedCornerShape(28.dp)).background(Brand.gradient)) {
            Column(Modifier.padding(22.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(58.dp).clip(CircleShape).background(Color.White.copy(alpha = 0.2f)), contentAlignment = Alignment.Center) {
                        Text(initialsOf(user?.name).ifEmpty { user?.email?.take(1)?.uppercase() ?: "O" }, color = Color.White, fontSize = 22.sp, fontWeight = FontWeight.SemiBold)
                    }
                    Spacer(Modifier.width(16.dp))
                    Column(Modifier.weight(1f)) {
                        Text(user?.name?.ifBlank { null } ?: "Your account", color = Color.White, style = MaterialTheme.typography.titleLarge, maxLines = 1)
                        Text(user?.email ?: "", color = Color.White.copy(alpha = 0.8f), style = MaterialTheme.typography.bodyMedium, maxLines = 1)
                    }
                }
                Spacer(Modifier.height(18.dp))
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    HeroStat("Plan", account?.planName ?: if (account?.active == true) "Active" else "No plan", Modifier.weight(1f))
                    HeroStat("Credits", account?.creditsRemaining?.let { String.format(java.util.Locale.US, "%,.0f", it) } ?: "—", Modifier.weight(1f))
                }
                val rem = account?.creditsRemaining; val lim = account?.creditsLimit
                if (rem != null && lim != null && lim > 0) {
                    Spacer(Modifier.height(14.dp))
                    LinearProgressIndicator(progress = { (rem / lim).toFloat().coerceIn(0f, 1f) }, modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)),
                        color = Color.White, trackColor = Color.White.copy(alpha = 0.25f), drawStopIndicator = {})
                }
            }
        }

        // My number
        SectionLabel("My Otodial number")
        Group {
            if (numbers.isEmpty()) Row(Modifier.fillMaxWidth().clickable { ctx.openWeb("/buy-number") }.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.AddIcCall, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) { Text("Get a phone number", style = MaterialTheme.typography.titleMedium); Text("Choose one on otodial.com", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
                Icon(Icons.AutoMirrored.Rounded.OpenInNew, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            numbers.forEachIndexed { i, n ->
                if (i > 0) Divider()
                Row(Modifier.fillMaxWidth().padding(start = 18.dp, end = 6.dp, top = 10.dp, bottom = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(40.dp).clip(RoundedCornerShape(14.dp)).background(MaterialTheme.colorScheme.primary.copy(alpha = 0.1f)), contentAlignment = Alignment.Center) {
                        Icon(Icons.Rounded.Phone, null, tint = MaterialTheme.colorScheme.primary, modifier = Modifier.size(20.dp)) }
                    Spacer(Modifier.width(14.dp))
                    Text(Phone.pretty(n), style = MaterialTheme.typography.titleMedium, modifier = Modifier.weight(1f))
                    IconButton(onClick = { ctx.copyToClipboard("Number", n); vm.emitToast("Number copied") }) { Icon(Icons.Rounded.ContentCopy, "Copy") }
                    IconButton(onClick = { ctx.shareText("My number", "Call or text me at ${Phone.pretty(n)}") }) { Icon(Icons.Rounded.Share, "Share") }
                }
            }
        }

        // Calls
        SectionLabel("Calls")
        Group {
            val (lineColor, lineText) = when (registration) {
                "registered" -> Brand.Emerald500 to "Connected — ready for calls"
                "connecting", "idle" -> Brand.Amber500 to "Connecting…"
                else -> Brand.Red500 to (regError ?: "Not connected")
            }
            Row(Modifier.fillMaxWidth().clickable { Engine.reconnect(ctx) }.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                StatusDot(lineColor, 10.dp); Spacer(Modifier.width(16.dp))
                Column(Modifier.weight(1f)) {
                    Text("Calling line", style = MaterialTheme.typography.titleMedium)
                    Text(lineText, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
                }
                Icon(Icons.Rounded.Refresh, "Reconnect", tint = MaterialTheme.colorScheme.onSurfaceVariant)
            }
            Divider()
            InfoRow(Icons.Rounded.NotificationsActive, "Incoming calls while closed",
                if (Push.available(ctx) && BuildConfig.HAS_FCM) "Push enabled — your phone rings even when Otodial is closed" else "Push unavailable — turn on Always connected below")
            Divider()
            SwitchRow(Icons.Rounded.Bolt, "Always connected", "Keeps a small notification so calls ring instantly. Uses a little more battery.", keepAlive) {
                keepAlive = it; Prefs.setKeepAlive(ctx, it); CallService.sync(ctx)
            }
            Divider()
            SwitchRow(Icons.Rounded.PhoneAndroid, "Phone system integration", "Show Otodial calls to Android (car, watch, Bluetooth buttons).", telecom) {
                telecom = it; Prefs.setUseTelecom(ctx, it); if (it) TelecomBridge.register(ctx)
            }
            Divider()
            SwitchRow(Icons.Rounded.Vibration, "Vibrate when ringing", null, vibrate) { vibrate = it; Prefs.setVibrateOnRing(ctx, it) }
            Divider()
            NavRow(Icons.Rounded.MusicNote, "Ringtone & sounds", "Uses your phone's ringtone") {
                try { ctx.startActivity(Intent(Settings.ACTION_SOUND_SETTINGS).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
            }
        }

        // Permissions
        SectionLabel("Permissions")
        Group {
            PermRow(Icons.Rounded.Mic, "Microphone", "Needed to talk on calls", perms.mic) { micLauncher.launch(Manifest.permission.RECORD_AUDIO) }
            Divider()
            PermRow(Icons.Rounded.Notifications, "Notifications", "Ring and show calls", perms.notifications) {
                if (Build.VERSION.SDK_INT >= 33) notifLauncher.launch(Manifest.permission.POST_NOTIFICATIONS) else ctx.openAppSettings()
            }
            Divider()
            PermRow(Icons.Rounded.Fullscreen, "Full-screen calls", "Show incoming calls on the lock screen", perms.fullScreen) { ctx.openFullScreenSettings() }
            Divider()
            PermRow(Icons.Rounded.BatteryChargingFull, "Unrestricted battery", "Stops Android from delaying incoming calls", perms.battery) { ctx.requestIgnoreBattery() }
            Divider()
            PermRow(Icons.Rounded.Contacts, "Contacts", "Show names and dial from your contacts", perms.contacts) { contactsLauncher.launch(Manifest.permission.READ_CONTACTS) }
            if (perms.contacts) {
                Divider()
                NavRow(Icons.Rounded.CloudUpload, "Sync phone contacts to Otodial", "Use your contacts on the web dialer too") { vm.importPhoneContacts() }
            }
        }

        // Privacy & look
        SectionLabel("Privacy & appearance")
        Group {
            SwitchRow(Icons.Rounded.Fingerprint, "App lock", if (bioOk) "Require fingerprint, face or screen lock to open" else "Set up a screen lock on your phone first", lock, enabled = bioOk || lock) {
                lock = it; Prefs.setAppLock(ctx, it)
            }
            Divider()
            SwitchRow(Icons.Rounded.TouchApp, "Haptic feedback", "Gentle vibration on keypad and buttons", haptics) { haptics = it; Prefs.setHaptics(ctx, it) }
            Divider()
            Column(Modifier.padding(18.dp)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Palette, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
                    Text("Theme", style = MaterialTheme.typography.titleMedium)
                }
                Spacer(Modifier.height(12.dp))
                SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                    listOf("system" to "System", "light" to "Light", "dark" to "Dark").forEachIndexed { i, (k, l) ->
                        SegmentedButton(selected = themeMode == k, onClick = { onThemeMode(k) }, shape = SegmentedButtonDefaults.itemShape(i, 3)) { Text(l) }
                    }
                }
            }
        }

        SectionLabel("Account")
        Group {
            NavRow(Icons.Rounded.CreditCard, "Plan & billing", "Manage on otodial.com", external = true) { ctx.openWeb("/billing") }
            Divider()
            NavRow(Icons.Rounded.SupportAgent, "Help & support", null, external = true) { ctx.openWeb("/support") }
            Divider()
            Row(Modifier.fillMaxWidth().clickable { confirmOut = true }.padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.AutoMirrored.Rounded.Logout, null, tint = MaterialTheme.colorScheme.error); Spacer(Modifier.width(16.dp))
                Text("Sign out", color = MaterialTheme.colorScheme.error, style = MaterialTheme.typography.titleMedium)
            }
        }
        Column(Modifier.fillMaxWidth().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            androidx.compose.foundation.Image(androidx.compose.ui.res.painterResource(com.otodial.app.R.drawable.brand_logo), null, Modifier.size(40.dp).clip(RoundedCornerShape(12.dp)))
            Spacer(Modifier.height(8.dp))
            Text("Otodial for Android · ${BuildConfig.VERSION_NAME}", style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
    }
    if (confirmOut) AlertDialog(onDismissRequest = { confirmOut = false }, title = { Text("Sign out?") },
        text = { Text("You won't receive calls on this phone until you sign in again.") },
        confirmButton = { TextButton(onClick = { confirmOut = false; vm.signOut() }) { Text("Sign out", color = MaterialTheme.colorScheme.error) } },
        dismissButton = { TextButton(onClick = { confirmOut = false }) { Text("Cancel") } })
}

@Composable private fun HeroStat(label: String, value: String, modifier: Modifier) {
    Column(modifier.clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.14f)).padding(horizontal = 14.dp, vertical = 10.dp)) {
        Text(label, color = Color.White.copy(alpha = 0.75f), style = MaterialTheme.typography.labelMedium)
        Text(value, color = Color.White, style = MaterialTheme.typography.titleMedium, maxLines = 1)
    }
}
@Composable fun Group(content: @Composable ColumnScope.() -> Unit) =
    Card(Modifier.fillMaxWidth().padding(horizontal = 16.dp), shape = RoundedCornerShape(24.dp),
        colors = CardDefaults.cardColors(containerColor = MaterialTheme.colorScheme.surfaceContainerLowest), elevation = CardDefaults.cardElevation(0.dp),
        border = androidx.compose.foundation.BorderStroke(1.dp, MaterialTheme.colorScheme.outlineVariant)) { Column(content = content) }
@Composable private fun Divider() = HorizontalDivider(Modifier.padding(start = 58.dp), color = MaterialTheme.colorScheme.outlineVariant)

@Composable private fun SwitchRow(icon: ImageVector, title: String, sub: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    val haptic = rememberHaptic()
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { haptic(Haptic.TICK); onChange(!checked) }.padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Spacer(Modifier.width(12.dp))
        Switch(checked, { haptic(Haptic.TICK); onChange(it) }, enabled = enabled)
    }
}
@Composable private fun NavRow(icon: ImageVector, title: String, sub: String?, external: Boolean = false, onClick: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(onClick = onClick).padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        Icon(if (external) Icons.AutoMirrored.Rounded.OpenInNew else Icons.Rounded.ChevronRight, null, tint = MaterialTheme.colorScheme.onSurfaceVariant)
    }
}
@Composable private fun InfoRow(icon: ImageVector, title: String, sub: String) {
    Row(Modifier.fillMaxWidth().padding(18.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
        Column { Text(title, style = MaterialTheme.typography.titleMedium); Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant) }
    }
}
@Composable fun PermRow(icon: ImageVector, title: String, sub: String, granted: Boolean, onFix: () -> Unit) {
    Row(Modifier.fillMaxWidth().clickable(enabled = !granted, onClick = onFix).padding(horizontal = 18.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = MaterialTheme.colorScheme.primary); Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleMedium)
            Text(sub, style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant)
        }
        if (granted) Icon(Icons.Rounded.CheckCircle, "Granted", tint = Brand.Emerald500)
        else FilledTonalButton(onClick = onFix, contentPadding = PaddingValues(horizontal = 14.dp)) { Text("Allow") }
    }
}

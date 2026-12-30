package com.otodial.app.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.otodial.app.R
import com.otodial.app.data.Account
import com.otodial.app.data.Phone
import com.otodial.app.data.User

data class ProfileSettings(
    val keepAlive: Boolean, val telecom: Boolean, val vibrate: Boolean, val haptics: Boolean, val appLock: Boolean, val bioAvailable: Boolean,
)

data class ProfileActions(
    val onThemeMode: (String) -> Unit,
    val onCopyNumber: (String) -> Unit,
    val onShareNumber: (String) -> Unit,
    val onBuyNumber: () -> Unit,
    val onBilling: () -> Unit,
    val onVerify: () -> Unit,
    val onReconnect: () -> Unit,
    val onKeepAlive: (Boolean) -> Unit,
    val onTelecom: (Boolean) -> Unit,
    val onVibrate: (Boolean) -> Unit,
    val onHaptics: (Boolean) -> Unit,
    val onAppLock: (Boolean) -> Unit,
    val onRingtone: () -> Unit,
    val onMic: () -> Unit,
    val onNotifications: () -> Unit,
    val onFullScreen: () -> Unit,
    val onBattery: () -> Unit,
    val onContacts: () -> Unit,
    val onSyncContacts: () -> Unit,
    val onLinkGoogle: () -> Unit,
    val onSupport: () -> Unit,
    val onPrivacy: () -> Unit,
    val onSignOut: () -> Unit,
    // v1.3: everything account-related is native and in-app (no browser hand-offs).
    val onEditProfile: () -> Unit = {},
    val onSetup: () -> Unit = {},
    val onVerifyEmail: () -> Unit = {},
    val onRecordings: () -> Unit = {},
    val onTranscripts: () -> Unit = {},
    val onTeam: () -> Unit = {},
)

/** Never NaN/Infinity: fillMaxWidth(fraction) throws on those (this crashed Profile for accounts whose credits came back null). */
fun safeFraction(v: Double): Float = if (v.isNaN()) 0.02f else v.toFloat().coerceIn(0.02f, 1f)

fun verificationLabel(user: User?, account: Account?): Triple<String, Int, String> {
    // level: 0 verified, 1 pending, 2 action needed
    val id = account?.identityStatus?.lowercase()
    return when {
        id in setOf("verified", "approved") -> Triple("Identity verified", 0, "Your account is fully verified")
        id in setOf("pending", "processing", "submitted", "in_review", "requires_review") -> Triple("Verification in review", 1, "We'll notify you when it's approved")
        user?.verified == false -> Triple("Email not verified", 2, "Tap to verify your email")
        id in setOf("failed", "rejected", "requires_input", "canceled") -> Triple("Verification needed", 2, "Resubmit your ID to unlock calling")
        user?.verified == true -> Triple("Email verified", 0, if (id == null || id == "unverified" || id == "not_started" || id == "not_submitted") "Verify your identity in 2 minutes" else "Your email is confirmed")
        else -> Triple("Not verified", 2, "Verify your account")
    }
}

@Composable
fun ProfileScreen(
    user: User?, account: Account?, numbers: List<String>, registration: String, authMethod: String?, googleOnly: Boolean, themeMode: String,
    perms: PermState, settings: ProfileSettings, appVersion: String, a: ProfileActions, bottomPadding: Dp,
) {
    val o = Oto.c
    var confirmOut by remember { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().background(o.bg).verticalScroll(rememberScrollState()).padding(bottom = bottomPadding)) {
        // Identity hero
        Box(Modifier.fillMaxWidth()) {
            Canvas(Modifier.matchParentSize()) {
                drawCircle(androidx.compose.ui.graphics.Brush.radialGradient(listOf(o.brand2.copy(alpha = if (o.dark) 0.32f else 0.16f), Color.Transparent),
                    center = Offset(size.width * 0.85f, 0f), radius = size.width * 0.9f), radius = size.width * 0.9f, center = Offset(size.width * 0.85f, 0f))
                for (i in 1..4) drawCircle(o.brand.copy(alpha = 0.06f), radius = 60f * i + 40f, center = Offset(size.width * 0.18f, size.height * 0.55f), style = Stroke(1.5f))
            }
            Column(Modifier.statusBarsPadding().padding(horizontal = 20.dp, vertical = 14.dp)) {
                Text("Profile", style = MaterialTheme.typography.labelLarge, color = o.inkMuted)
                Spacer(Modifier.height(14.dp))
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.clip(androidx.compose.foundation.shape.CircleShape).clickable(onClick = a.onEditProfile)) {
                        Avatar(user?.name, user?.email ?: "me", 76.dp, user?.photo, shape = androidx.compose.foundation.shape.CircleShape)
                        Box(Modifier.align(Alignment.BottomEnd).size(26.dp).clip(androidx.compose.foundation.shape.CircleShape).background(Brand.gradient), contentAlignment = Alignment.Center) {
                            Icon(Icons.Rounded.PhotoCamera, "Change photo", tint = Color.White, modifier = Modifier.size(14.dp))
                        }
                    }
                    Spacer(Modifier.width(16.dp))
                    Column(Modifier.weight(1f)) {
                        Text(user?.name?.ifBlank { null } ?: "Otodial user", style = MaterialTheme.typography.headlineSmall, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Text(user?.email ?: "", style = MaterialTheme.typography.bodyMedium, color = o.inkSoft, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        Spacer(Modifier.height(6.dp))
                        val (vl, lvl, _) = verificationLabel(user, account)
                        Pill(vl, when (lvl) { 0 -> o.success; 1 -> o.warn; else -> o.danger }, when (lvl) { 0 -> o.successSoft; 1 -> o.warn.copy(alpha = 0.14f); else -> o.dangerSoft },
                            icon = when (lvl) { 0 -> Icons.Rounded.Verified; 1 -> Icons.Rounded.HourglassTop; else -> Icons.Rounded.ErrorOutline })
                    }
                }
            }
        }
        // Guided setup (email -> plan -> number -> identity) until everything is done
        val setupDone = com.otodial.app.data.Setup.completed(user, account, numbers)
        if (setupDone < 4) {
            val next = com.otodial.app.data.Setup.next(user, account, numbers)
            Row(Modifier.padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(Brand.gradient).clickable(onClick = a.onSetup)
                .padding(horizontal = 18.dp, vertical = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(46.dp), contentAlignment = Alignment.Center) {
                    CircularProgressIndicator(progress = { setupDone / 4f }, modifier = Modifier.fillMaxSize(), color = Color.White, trackColor = Color.White.copy(alpha = 0.25f), strokeWidth = 4.dp)
                    Text("$setupDone/4", color = Color.White, style = MaterialTheme.typography.labelMedium)
                }
                Spacer(Modifier.width(14.dp))
                Column(Modifier.weight(1f)) {
                    Text("Finish setting up", color = Color.White, style = MaterialTheme.typography.titleMedium)
                    Text("Next: " + (next?.title ?: "All set"), color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.bodySmall)
                }
                Icon(Icons.Rounded.ChevronRight, null, tint = Color.White)
            }
        }
        // Plan & wallet
        val usage = LocalDialerUsage.current
        val planActive = usage?.fairUse == true || account?.active == true
        OtoCard(Modifier.padding(horizontal = 16.dp, vertical = 6.dp), padding = PaddingValues(18.dp)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text("PLAN", style = MaterialTheme.typography.labelSmall, color = o.inkMuted)
                    val plan = if (usage?.fairUse == true) com.otodial.app.data.PlanKeys.display(usage.planName ?: usage.planKey)
                        else com.otodial.app.data.PlanKeys.display(account?.planName)
                    Text(plan ?: "No active plan", style = MaterialTheme.typography.titleLarge, color = o.ink)
                }
                Pill(if (planActive) "Active" else "Inactive", if (planActive) o.success else o.warn,
                    if (planActive) o.successSoft else o.warn.copy(alpha = 0.14f))
            }
            if (planActive) {
                Spacer(Modifier.height(14.dp))
                Text("UNLIMITED calling", style = MaterialTheme.typography.headlineSmall, color = o.ink)
                Text("US & Canada", style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
            }
            if (usage != null) {
                Spacer(Modifier.height(10.dp))
                Text("Prepaid wallet · " + com.otodial.app.data.DialerParse.usd(usage.walletUsd), style = MaterialTheme.typography.bodyMedium, color = o.inkSoft)
            }
            Spacer(Modifier.height(14.dp))
            if (planActive) SecondaryButton("Plans & billing", a.onBilling, leading = { Icon(Icons.Rounded.WorkspacePremium, null, tint = o.ink, modifier = Modifier.size(18.dp)) })
            else PrimaryButton("Choose a plan", a.onBilling, icon = Icons.Rounded.WorkspacePremium)
        }
        // Account + help: one tap each
        OtoCard(Modifier.padding(horizontal = 16.dp, vertical = 6.dp)) {
            ListRow(Icons.Rounded.ManageAccounts, "Edit profile", "Photo, name, phone and password", onClick = a.onEditProfile)
            OtoDivider(64.dp)
            ListRow(Icons.Rounded.Groups, "Team", if (usage?.planKey == "super") usage.maxUsers.toString() + " seats · invite and manage teammates"
                else if (usage?.planKey == "basic" && !usage.teamMember) "Upgrade to Super ($29.99/mo) to add team seats" else "Users, seats and invites", onClick = a.onTeam)
            OtoDivider(64.dp)
            ListRow(Icons.Rounded.SupportAgent, "Help & support", "Lodge a ticket and track replies", onClick = a.onSupport)
        }
        // Numbers
        SectionLabel("My Otodial numbers", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            if (numbers.isEmpty()) { ListRow(Icons.Rounded.AddIcCall, "Get an Otodial number", "Choose a local or toll-free number", tint = o.brand, onClick = a.onBuyNumber); OtoDivider(64.dp) }
            numbers.forEachIndexed { i, n ->
                Row(Modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                    Box(Modifier.size(38.dp).clip(Squircle).background(Brand.gradient), contentAlignment = Alignment.Center) { Icon(Icons.Rounded.Tag, null, tint = Color.White, modifier = Modifier.size(18.dp)) }
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(Phone.pretty(n), style = MaterialTheme.typography.titleMedium, color = o.ink)
                        Text(if (i == 0) "Primary · voice & SMS" else "Voice & SMS", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    }
                    IconTile(Icons.Rounded.ContentCopy, "Copy ${Phone.pretty(n)}", { a.onCopyNumber(n) }, size = 36.dp)
                    Spacer(Modifier.width(6.dp))
                    IconTile(Icons.Rounded.IosShare, "Share ${Phone.pretty(n)}", { a.onShareNumber(n) }, size = 36.dp)
                }
                if (i < numbers.lastIndex) OtoDivider(64.dp)
            }
            if (numbers.isNotEmpty()) {
                OtoDivider(64.dp)
                if (usage?.fairUse == true && !usage.teamMember) {
                    ListRow(Icons.Rounded.AddIcCall, "Add an extra number", com.otodial.app.data.DialerParse.usd(usage.extraNumberPrice) + "/mo from your prepaid wallet", tint = o.brand, onClick = a.onBuyNumber)
                    OtoDivider(64.dp)
                }
            }
            val (lab, lvl) = lineStatus(registration)
            ListRow(Icons.Rounded.SettingsInputAntenna, lab, if (lvl == 0) "Ready to make and receive calls" else "Tap to reconnect",
                tint = when (lvl) { 0 -> o.success; 1 -> o.warn; else -> o.danger }, onClick = a.onReconnect)
        }
        // Appearance
        SectionLabel("Appearance", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp), padding = PaddingValues(14.dp)) {
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                ThemeTile("System", Icons.Rounded.BrightnessAuto, themeMode == "system", Modifier.weight(1f)) { a.onThemeMode("system") }
                ThemeTile("Light", Icons.Rounded.LightMode, themeMode == "light", Modifier.weight(1f)) { a.onThemeMode("light") }
                ThemeTile("Dark", Icons.Rounded.DarkMode, themeMode == "dark", Modifier.weight(1f)) { a.onThemeMode("dark") }
            }
        }
        // Sign-in & security
        SectionLabel("Sign-in & security", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            val google = authMethod == "google" || googleOnly
            Row(Modifier.fillMaxWidth().then(if (!google) Modifier.clickable(onClick = a.onLinkGoogle) else Modifier).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(38.dp).clip(Squircle).background(o.cardAlt), contentAlignment = Alignment.Center) {
                    Icon(painterResource(R.drawable.ic_google), null, tint = Color.Unspecified, modifier = Modifier.size(18.dp))
                }
                Spacer(Modifier.width(12.dp))
                Column(Modifier.weight(1f)) {
                    Text("Google", style = MaterialTheme.typography.bodyLarge, color = o.ink)
                    Text(when {
                        google -> "Connected · signed in with Google${user?.email?.let { " ($it)" } ?: ""}"
                        else -> "Signed in with email · tap to use Google sign-in"
                    }, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                }
                if (google) Pill("Linked", o.success, o.successSoft, icon = Icons.Rounded.Check) else Icon(Icons.Rounded.ChevronRight, null, tint = o.inkMuted)
            }
            OtoDivider(64.dp)
            SwitchRow(Icons.Rounded.Fingerprint, "App lock", if (settings.bioAvailable) "Fingerprint, face or screen lock to open" else "Set up a screen lock on your phone first",
                settings.appLock, enabled = settings.bioAvailable || settings.appLock, onChange = a.onAppLock)
            if (user?.verified == false) { OtoDivider(64.dp); ListRow(Icons.Rounded.MarkEmailUnread, "Verify your email", user.email, tint = o.danger, onClick = a.onVerifyEmail) }
            OtoDivider(64.dp)
            val kyc = account?.kyc ?: com.otodial.app.data.KycState.NOT_SUBMITTED
            ListRow(Icons.Rounded.VerifiedUser, "Identity verification", when (kyc) {
                com.otodial.app.data.KycState.APPROVED -> "Verified"
                com.otodial.app.data.KycState.PENDING -> "In review · usually under 1 business day"
                com.otodial.app.data.KycState.REJECTED -> "Needs attention · tap to resubmit"
                com.otodial.app.data.KycState.NOT_SUBMITTED -> "Not verified · takes about 2 minutes"
            }, tint = when (kyc) { com.otodial.app.data.KycState.APPROVED -> o.success; com.otodial.app.data.KycState.PENDING -> o.warn; com.otodial.app.data.KycState.REJECTED -> o.danger; else -> o.ink },
                onClick = a.onVerify)
        }
        // Calls
        SectionLabel("Calls", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            SwitchRow(Icons.Rounded.Bolt, "Always connected", "Keeps the line warm so calls ring instantly. Uses a bit more battery.", settings.keepAlive, onChange = a.onKeepAlive)
            OtoDivider(64.dp)
            SwitchRow(Icons.Rounded.PhoneAndroid, "Phone system integration", "Car, watch and Bluetooth buttons work with Otodial calls", settings.telecom, onChange = a.onTelecom)
            OtoDivider(64.dp)
            SwitchRow(Icons.Rounded.Vibration, "Vibrate when ringing", null, settings.vibrate, onChange = a.onVibrate)
            OtoDivider(64.dp)
            SwitchRow(Icons.Rounded.TouchApp, "Haptic feedback", "Gentle taps on keypad and buttons", settings.haptics, onChange = a.onHaptics)
            OtoDivider(64.dp)
            ListRow(Icons.Rounded.MusicNote, "Ringtone & sounds", "Uses your phone's ringtone", onClick = a.onRingtone)
            OtoDivider(64.dp)
            ListRow(Icons.Rounded.FiberManualRecord, "Call recordings", "Auto-record, play and share your recordings", onClick = a.onRecordings)
            OtoDivider(64.dp)
            ListRow(Icons.Rounded.Description, "Call transcripts", "Search, read and share post-call transcripts", onClick = a.onTranscripts)
        }
        // Permissions health
        SectionLabel("Reliability check", Modifier.padding(horizontal = 16.dp), trailing = {
            val ok = listOf(perms.mic, perms.notifications, perms.fullScreen, perms.battery).count { it }
            Pill("$ok/4 ready", if (ok == 4) o.success else o.warn, if (ok == 4) o.successSoft else o.warn.copy(alpha = 0.14f))
        })
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            PermRow(Icons.Rounded.Mic, "Microphone", "Talk on calls", perms.mic, a.onMic); OtoDivider(64.dp)
            PermRow(Icons.Rounded.Notifications, "Notifications", "Ring and show incoming calls", perms.notifications, a.onNotifications); OtoDivider(64.dp)
            PermRow(Icons.Rounded.Fullscreen, "Lock-screen calls", "Show incoming calls over the lock screen", perms.fullScreen, a.onFullScreen); OtoDivider(64.dp)
            PermRow(Icons.Rounded.BatteryChargingFull, "Unrestricted battery", "Stops Android delaying incoming calls", perms.battery, a.onBattery); OtoDivider(64.dp)
            PermRow(Icons.Rounded.Contacts, "Contacts", "Names on calls and texts", perms.contacts, a.onContacts)
            if (perms.contacts) { OtoDivider(64.dp); ListRow(Icons.Rounded.CloudUpload, "Sync phone contacts to Otodial", "Use them on the web dialer too", onClick = a.onSyncContacts) }
        }
        SectionLabel("About", Modifier.padding(horizontal = 16.dp))
        OtoCard(Modifier.padding(horizontal = 16.dp)) {
            ListRow(Icons.Rounded.SupportAgent, "Contact support", "Lodge a ticket", onClick = a.onSupport); OtoDivider(64.dp)
            ListRow(Icons.Rounded.Shield, "Privacy policy", null, onClick = a.onPrivacy); OtoDivider(64.dp)
            ListRow(Icons.Rounded.Info, "Otodial for Android", "Version $appVersion")
        }
        Spacer(Modifier.height(16.dp))
        Row(Modifier.padding(horizontal = 16.dp).fillMaxWidth().height(54.dp).clip(RoundedCornerShape(18.dp)).background(o.dangerSoft).clickable { confirmOut = true },
            horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.AutoMirrored.Rounded.Logout, null, tint = o.danger, modifier = Modifier.size(20.dp))
            Spacer(Modifier.width(10.dp))
            Text("Sign out", color = o.danger, style = MaterialTheme.typography.labelLarge)
        }
        Spacer(Modifier.height(24.dp))
    }
    if (confirmOut) AlertDialog(onDismissRequest = { confirmOut = false }, containerColor = o.card,
        title = { Text("Sign out of Otodial?", color = o.ink) },
        text = { Text("You won't receive calls or texts on this phone until you sign in again.", color = o.inkSoft) },
        confirmButton = { TextButton(onClick = { confirmOut = false; a.onSignOut() }) { Text("Sign out", color = o.danger) } },
        dismissButton = { TextButton(onClick = { confirmOut = false }) { Text("Cancel", color = o.ink) } })
}

@Composable
private fun ThemeTile(label: String, icon: ImageVector, selected: Boolean, modifier: Modifier, onClick: () -> Unit) {
    val o = Oto.c
    Column(modifier.clip(RoundedCornerShape(18.dp)).background(if (selected) o.brandSoft else o.cardAlt)
        .then(if (selected) Modifier.background(Color.Transparent) else Modifier).clickable(onClick = onClick).padding(vertical = 14.dp),
        horizontalAlignment = Alignment.CenterHorizontally) {
        Icon(icon, null, tint = if (selected) o.brand else o.inkSoft)
        Text(label, style = MaterialTheme.typography.labelLarge, color = if (selected) o.brand else o.inkSoft, modifier = Modifier.padding(top = 6.dp))
    }
}

@Composable
fun SwitchRow(icon: ImageVector, title: String, sub: String?, checked: Boolean, enabled: Boolean = true, onChange: (Boolean) -> Unit) {
    val o = Oto.c
    val haptic = rememberHaptic()
    Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { haptic(Haptic.TICK); onChange(!checked) }.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp).clip(Squircle).background(o.cardAlt), contentAlignment = Alignment.Center) { Icon(icon, null, tint = o.inkSoft, modifier = Modifier.size(19.dp)) }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = if (enabled) o.ink else o.inkMuted)
            if (sub != null) Text(sub, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
        }
        Switch(checked, { haptic(Haptic.TICK); onChange(it) }, enabled = enabled,
            colors = SwitchDefaults.colors(checkedTrackColor = o.brand, checkedThumbColor = o.onBrand, uncheckedTrackColor = o.cardAlt, uncheckedBorderColor = o.stroke, uncheckedThumbColor = o.inkMuted))
    }
}

@Composable
fun PermRow(icon: ImageVector, title: String, sub: String, granted: Boolean, onFix: () -> Unit) {
    val o = Oto.c
    Row(Modifier.fillMaxWidth().clickable(enabled = !granted, onClick = onFix).padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(38.dp).clip(Squircle).background(if (granted) o.successSoft else o.cardAlt), contentAlignment = Alignment.Center) {
            Icon(icon, null, tint = if (granted) o.success else o.inkSoft, modifier = Modifier.size(19.dp))
        }
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.bodyLarge, color = o.ink)
            Text(sub, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
        }
        if (granted) Icon(Icons.Rounded.CheckCircle, "Granted", tint = o.success) else Text("Fix", color = o.brand, style = MaterialTheme.typography.labelLarge)
    }
}

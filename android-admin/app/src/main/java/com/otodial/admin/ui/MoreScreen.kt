package com.otodial.admin.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Logout
import androidx.compose.material.icons.automirrored.rounded.OpenInNew
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.BuildConfig
import com.otodial.admin.data.*

@Composable
fun MoreScreen(profile: AdminProfile?, badges: Map<String, Int>, onModule: (String) -> Unit, onSettings: () -> Unit, onWeb: () -> Unit) {
    val p = LocalPalette.current
    val visible = MODULES.filter { RoleGuard.canSee(profile, it.key) }
    AdminPage("Control center", "${visible.size} modules · full admin parity") {
        item(key = "me") {
            Panel(onClick = onSettings) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Avatar(profile?.name ?: "Admin", Tone.Accent, 46.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text(profile?.name ?: "Admin", style = Type.bodyStrong, color = p.text, maxLines = 1)
                        Text(profile?.email ?: "", style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
                    }
                    StatusBadge(if (profile?.isPrimary == true) "Owner" else "${profile?.roles?.size ?: 0} areas", Tone.Accent)
                }
            }
        }
        MODULE_GROUPS.forEach { g ->
            val mods = visible.filter { it.group == g }
            if (mods.isNotEmpty()) {
                item(key = "g_$g") { Overline(g, modifier = Modifier.padding(start = 4.dp, top = 6.dp)) }
                item(key = "gp_$g") {
                    Panel(padding = 4.dp) {
                        mods.forEachIndexed { i, m ->
                            if (i > 0) Hairline(Modifier.padding(start = 60.dp, end = 12.dp))
                            ListRow(m.title, m.subtitle, leading = { IconTile(m.icon, m.tone) }, onClick = { onModule(m.key) },
                                trailing = { badges[m.key]?.takeIf { it > 0 }?.let { n ->
                                    val (fg, bg) = toneColors(Tone.Bad)
                                    Text(Fmt.compact(n.toDouble()), style = Type.smallStrong.copy(fontSize = 11.sp), color = fg, modifier = Modifier.clip(RoundedCornerShape(6.dp)).background(bg).padding(horizontal = 7.dp, vertical = 2.dp))
                                } }, modifier = Modifier.padding(horizontal = 10.dp))
                        }
                    }
                }
            }
        }
        item(key = "sys") { Overline("Console", modifier = Modifier.padding(start = 4.dp, top = 6.dp)) }
        item(key = "sysp") {
            Panel(padding = 4.dp) {
                ListRow("Full web console", "Everything from otodial.com/adminbobby, signed in", leading = { IconTile(Icons.AutoMirrored.Rounded.OpenInNew, Tone.Neutral) }, onClick = onWeb, modifier = Modifier.padding(horizontal = 10.dp))
                Hairline(Modifier.padding(start = 60.dp, end = 12.dp))
                ListRow("Settings", "Appearance, account and session", leading = { IconTile(Icons.Rounded.Settings, Tone.Neutral) }, onClick = onSettings, modifier = Modifier.padding(horizontal = 10.dp))
            }
        }
        item(key = "ver") { Text("Otodial Admin ${BuildConfig.VERSION_NAME} · ${BuildConfig.APPLICATION_ID}", style = Type.small, color = p.text3, modifier = Modifier.fillMaxWidth().padding(top = 6.dp)) }
    }
}

@Composable
fun SettingsScreen(profile: AdminProfile?, themeMode: String, onTheme: (String) -> Unit, onBack: () -> Unit, onSignOut: () -> Unit) {
    val p = LocalPalette.current
    var confirm by remember { mutableStateOf(false) }
    AdminPage("Settings", "Otodial Admin", onBack = onBack) {
        item(key = "ap_t") { SectionTitle("Appearance") }
        item(key = "ap") {
            Panel {
                Segmented(listOf("system" to "System", "light" to "Light", "dark" to "Dark"), themeMode, onTheme)
                Spacer(Modifier.height(8.dp))
                Text("System follows your phone's dark mode.", style = Type.small, color = p.text3)
            }
        }
        item(key = "ac_t") { SectionTitle("Account") }
        item(key = "ac") {
            Panel {
                KeyValue("Name", profile?.name ?: "—")
                KeyValue("Email", profile?.email ?: "—")
                KeyValue("Role", if (profile?.isPrimary == true) "Primary admin (owner)" else "Team admin")
                KeyValue("Access", if ((profile?.roles?.size ?: 0) >= RoleGuard.ALL_AREAS.size) "All areas" else profile?.roles?.joinToString(", ") { Fmt.humanize(it) } ?: "—")
            }
        }
        item(key = "ab_t") { SectionTitle("About") }
        item(key = "ab") {
            Panel {
                KeyValue("Version", BuildConfig.VERSION_NAME + " (" + BuildConfig.VERSION_CODE + ")")
                KeyValue("Package", BuildConfig.APPLICATION_ID, mono = true)
                KeyValue("Server", BuildConfig.API_ORIGIN.removePrefix("https://"))
                KeyValue("Session", "Encrypted with Android Keystore")
            }
        }
        item(key = "so") { GhostButton("Sign out", { confirm = true }, Modifier.fillMaxWidth(), Tone.Bad, Icons.AutoMirrored.Rounded.Logout) }
    }
    if (confirm) ConfirmDialog("Sign out?", "You'll need your admin password to get back in.", "Sign out", destructive = true, onConfirm = { confirm = false; onSignOut() }) { confirm = false }
}

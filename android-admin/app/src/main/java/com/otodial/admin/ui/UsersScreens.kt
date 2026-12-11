package com.otodial.admin.ui

import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.items
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.*

val USER_FILTERS = listOf<Pair<String?, String>>("all" to "All", "active" to "Active plan", "paid_stripe" to "Paid", "paid_unactivated" to "Paid · not active", "no_subscription" to "No plan", "blocked" to "Blocked")
val USER_SORTS = listOf("createdAt" to "Newest", "credits" to "Most credits", "used" to "Most usage", "email" to "Email A–Z", "status" to "Status")

data class UsersActions(val onSearch: (String) -> Unit = {}, val onFilter: (String) -> Unit = {}, val onSort: (String) -> Unit = {}, val onRefresh: () -> Unit = {}, val onUser: (String) -> Unit = {})

@Composable
fun UsersScreen(search: String, filter: String, sort: String, total: Int, users: Loadable<List<UserRow>>, a: UsersActions) {
    val p = LocalPalette.current
    var q by remember(search) { mutableStateOf(search) }
    var sortOpen by remember { mutableStateOf(false) }
    AdminPage(
        "Users", if (total > 0) "${Fmt.int(total)} accounts" else "Customer directory",
        refreshing = (users as? Loadable.Ready)?.refreshing == true, onRefresh = a.onRefresh,
        actions = { HeaderIcon(Icons.Rounded.SwapVert, "Sort", 0) { sortOpen = true } },
    ) {
        item(key = "s") { SearchBox(q, { q = it; if (it.isEmpty()) a.onSearch("") }, "Search name, email or user ID", onSubmit = { a.onSearch(q) }) }
        item(key = "f") { FilterPills(USER_FILTERS, filter, { a.onFilter(it ?: "all") }) }
        item(key = "sortlabel") { Text("Sorted by " + (USER_SORTS.firstOrNull { it.first == sort }?.second ?: "Newest").lowercase(), style = Type.small, color = p.text3, modifier = Modifier.padding(start = 2.dp)) }
        loadable(users, a.onRefresh) { list ->
            if (list.isEmpty()) item(key = "e") { EmptyPanel(Icons.Rounded.PersonSearch, "No users match", "Try a different filter or search.") }
            items(list, key = { "u_" + it.id }) { u -> UserCard(u) { a.onUser(u.id) } }
        }
    }
    if (sortOpen) ChoiceDialog("Sort users", USER_SORTS, sort, { a.onSort(it); sortOpen = false }) { sortOpen = false }
}

@Composable
fun UserCard(u: UserRow, onClick: () -> Unit) {
    val p = LocalPalette.current
    Panel(padding = 12.dp, onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Avatar(u.name, if (u.status == "active") Tone.Accent else Tone.Bad)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(u.name, style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, false))
                    if (u.emailVerified) { Spacer(Modifier.width(4.dp)); Icon(Icons.Rounded.Verified, "Verified", tint = p.accent, modifier = Modifier.size(14.dp)) }
                }
                Text(u.email, style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Spacer(Modifier.width(8.dp))
            Column(horizontalAlignment = Alignment.End) {
                Text(Fmt.compact(u.remainingCredits), style = Type.bodyStrong, color = p.text)
                Text("credits", style = Type.small, color = p.text3)
            }
        }
        Spacer(Modifier.height(10.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(6.dp), verticalAlignment = Alignment.CenterVertically) {
            StatusBadge(u.plan, if (u.subscriptionStatus == "none") Tone.Neutral else toneFor(u.subscriptionStatus))
            if (u.status != "active") StatusBadge(u.status)
            if (u.needsActivation) StatusBadge("Needs activation", Tone.Bad)
            Spacer(Modifier.weight(1f))
            Text("Joined " + Fmt.dateShort(u.createdAt), style = Type.small, color = p.text3)
        }
    }
}

/* ------------------------------------------------------------------ User detail */

data class UserActions(
    val onBack: () -> Unit = {}, val onRefresh: () -> Unit = {},
    val onStatus: (String) -> Unit = {}, val onVerifyEmail: () -> Unit = {}, val onGeneratePassword: () -> Unit = {},
    val onRename: (String) -> Unit = {}, val onEmail: (String) -> Unit = {}, val onFeatures: (Boolean, Boolean) -> Unit = { _, _ -> },
    val onPlan: () -> Unit = {}, val onLoadCredits: (Int, Int) -> Unit = { _, _ -> }, val onTrial: (Int) -> Unit = {},
    val onCancelSub: () -> Unit = {}, val onResumeSub: () -> Unit = {}, val onAssignNumber: (String) -> Unit = {},
    val onBlockCalls: () -> Unit = {}, val onBlockSms: () -> Unit = {}, val onSmsFlag: (Boolean) -> Unit = {}, val onDelete: () -> Unit = {},
    val onCalls: () -> Unit = {}, val onSms: () -> Unit = {},
)

@Composable
fun UserDetailScreen(state: Loadable<UserDetail>, busy: Boolean, a: UserActions) {
    val p = LocalPalette.current
    var dialog by remember { mutableStateOf<String?>(null) }
    val u = state.value
    AdminPage(u?.name ?: "User", u?.email, onBack = a.onBack, refreshing = (state as? Loadable.Ready)?.refreshing == true, onRefresh = a.onRefresh) {
        loadable(state, a.onRefresh, rows = 4) { d ->
            item(key = "id") {
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Avatar(d.name, if (d.status == "active") Tone.Accent else Tone.Bad, 52.dp)
                        Spacer(Modifier.width(14.dp))
                        Column(Modifier.weight(1f)) {
                            Text(d.name, style = Type.section.copy(fontSize = 17.sp), color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Text(d.email, style = Type.small, color = p.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
                            Spacer(Modifier.height(6.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(6.dp)) {
                                StatusBadge(d.status)
                                StatusBadge(if (d.emailVerified) "Email verified" else "Email unverified", if (d.emailVerified) Tone.Good else Tone.Warn)
                            }
                        }
                    }
                    Spacer(Modifier.height(10.dp))
                    KeyValue("Joined", Fmt.dateTime(d.createdAt))
                    d.country?.let { KeyValue("Country", it) }
                    KeyValue("User ID", d.id, mono = true)
                }
            }
            item(key = "plan") {
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Overline("Plan & credits", modifier = Modifier.weight(1f))
                        d.subscriptionStatus?.let { StatusBadge(it) }
                    }
                    Spacer(Modifier.height(8.dp))
                    Text(d.plan ?: "No active plan", style = Type.section.copy(fontSize = 18.sp), color = p.text)
                    d.periodEnd?.let { Text("Renews / ends " + Fmt.dateShort(it), style = Type.small, color = p.text3) }
                    if (d.customPackage) Text("Custom package applied", style = Type.small, color = p.accent)
                    Spacer(Modifier.height(14.dp))
                    UsageRow("Credits remaining", d.remainingCredits, d.remainingCredits + d.creditsUsed, p.accent, "${Fmt.compact(d.remainingCredits)} left · ${Fmt.compact(d.creditsUsed)} used")
                    d.minutesLimit?.let { lim -> UsageRow("Minutes this period", d.minutesUsed, lim, p.info, "${Fmt.compact(d.minutesUsed)} / ${Fmt.compact(lim)}") }
                    d.smsLimit?.let { lim -> UsageRow("SMS this period", d.smsUsed, lim, p.warn, "${Fmt.compact(d.smsUsed)} / ${Fmt.compact(lim)}") }
                    Spacer(Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        GhostButton(if (d.hasSubscription) "Change plan" else "Assign plan", a.onPlan, Modifier.weight(1f), Tone.Accent, Icons.Rounded.WorkspacePremium, enabled = !busy)
                        GhostButton("Load credits", { dialog = "credits" }, Modifier.weight(1f), Tone.Accent, Icons.Rounded.AddCard, enabled = !busy)
                    }
                }
            }
            item(key = "cost") {
                Panel {
                    Overline("Lifetime economics")
                    Spacer(Modifier.height(6.dp))
                    KeyValue("Telnyx cost", Fmt.cost(d.telnyxCost))
                    KeyValue("Voice / SMS cost", Fmt.money(d.callCost, 2) + " / " + Fmt.money(d.smsCost, 2))
                    KeyValue("Credits granted", Fmt.compact(d.creditsGranted))
                    KeyValue("Credits consumed", Fmt.compact(d.creditsConsumed))
                }
            }
            item(key = "num") {
                Panel {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Overline("Phone numbers · ${d.numbers.size}", modifier = Modifier.weight(1f))
                        Text("Assign", style = Type.smallStrong, color = p.accent, modifier = Modifier.clickable { dialog = "number" }.padding(4.dp))
                    }
                    if (d.numbers.isEmpty()) Text("No numbers assigned.", style = Type.small, color = p.text3, modifier = Modifier.padding(top = 8.dp))
                    d.numbers.forEach { n ->
                        ListRow(Fmt.phone(n.number), listOfNotNull(n.country, Fmt.money(n.monthlyCost) + "/mo").joinToString(" · "), trailing = { StatusBadge(n.status) }, chevron = false)
                    }
                }
            }
            item(key = "act") {
                Panel {
                    Overline("Recent activity")
                    Spacer(Modifier.height(4.dp))
                    if (d.calls.isEmpty() && d.sms.isEmpty()) Text("No calls or messages yet.", style = Type.small, color = p.text3, modifier = Modifier.padding(top = 6.dp))
                    d.calls.take(5).forEach { c ->
                        ListRow(Fmt.phone(c.number), "${Fmt.humanize(c.direction)} call · ${Fmt.duration(c.seconds)}", meta = Fmt.relative(c.at),
                            leading = { IconTile(if (c.direction == "inbound") Icons.AutoMirrored.Rounded.CallReceived else Icons.AutoMirrored.Rounded.CallMade, toneFor(c.status).takeIf { it != Tone.Neutral } ?: Tone.Info, 30.dp) },
                            trailing = { StatusBadge(c.status.ifBlank { "unknown" }) }, chevron = false)
                    }
                    d.sms.take(5).forEach { s ->
                        ListRow(Fmt.phone(s.number), s.text.ifBlank { "(empty)" }, meta = Fmt.relative(s.at), leading = { IconTile(Icons.Rounded.Sms, Tone.Warn, 30.dp) }, chevron = false)
                    }
                    Spacer(Modifier.height(6.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        GhostButton("All calls", a.onCalls, Modifier.weight(1f), icon = Icons.Rounded.Call)
                        GhostButton("All SMS", a.onSms, Modifier.weight(1f), icon = Icons.Rounded.Sms)
                    }
                }
            }
            item(key = "feat") {
                Panel {
                    Overline("Features")
                    ToggleRow("Voice calling", "Outbound & inbound calls", d.voiceEnabled, !busy) { dialog = if (it) "voice_on" else "voice_off" }
                    ToggleRow("SMS campaigns", "Bulk campaign sending", d.campaignEnabled, !busy) { dialog = if (it) "camp_on" else "camp_off" }
                }
            }
            item(key = "account") {
                ActionGroup("Account", listOf(
                    ActionItem(Icons.Rounded.Edit, "Edit name") { dialog = "name" },
                    ActionItem(Icons.Rounded.AlternateEmail, "Change email") { dialog = "email" },
                    ActionItem(Icons.Rounded.MarkEmailRead, "Mark email verified", enabled = !d.emailVerified) { dialog = "verify" },
                    ActionItem(Icons.Rounded.Password, "Generate new password") { dialog = "password" },
                    if (d.status == "active") ActionItem(Icons.Rounded.PauseCircle, "Suspend account", Tone.Warn) { dialog = "suspend" }
                    else ActionItem(Icons.Rounded.PlayCircle, "Reactivate account", Tone.Good) { dialog = "activate" },
                    ActionItem(Icons.Rounded.Block, "Ban account", Tone.Bad, enabled = d.status != "banned") { dialog = "ban" },
                ), busy)
            }
            item(key = "billing") {
                ActionGroup("Subscription", listOf(
                    ActionItem(Icons.Rounded.HourglassTop, "Start / extend trial") { dialog = "trial" },
                    ActionItem(Icons.Rounded.PlayCircle, "Resume subscription", enabled = d.hasSubscription) { dialog = "resume" },
                    ActionItem(Icons.Rounded.CancelPresentation, "Cancel subscription", Tone.Bad, enabled = d.hasSubscription) { dialog = "cancel" },
                ), busy)
            }
            item(key = "telecom") {
                ActionGroup("Telecom controls", listOf(
                    ActionItem(Icons.Rounded.Dialpad, "Assign phone number") { dialog = "number" },
                    ActionItem(Icons.AutoMirrored.Rounded.FactCheck, "Hold SMS for approval") { dialog = "flag_on" },
                    ActionItem(Icons.Rounded.RemoveModerator, "Clear SMS approval hold") { dialog = "flag_off" },
                    ActionItem(Icons.Rounded.PhoneDisabled, "Block outbound calls", Tone.Bad) { dialog = "block_calls" },
                    ActionItem(Icons.Rounded.SpeakerNotesOff, "Block SMS", Tone.Bad) { dialog = "block_sms" },
                ), busy)
            }
            item(key = "danger") {
                ActionGroup("Danger zone", listOf(ActionItem(Icons.Rounded.DeleteForever, "Delete user permanently", Tone.Bad) { dialog = "delete" }), busy)
            }
        }
    }
    val d = u ?: return
    val close = { dialog = null }
    when (dialog) {
        "suspend" -> ConfirmDialog("Suspend ${d.name}?", "They're signed out of the app and can't call or text until reactivated.", "Suspend", destructive = true, onConfirm = { a.onStatus("suspended"); close() }, onDismiss = close)
        "activate" -> ConfirmDialog("Reactivate account?", "Restores access for ${d.email}.", "Reactivate", onConfirm = { a.onStatus("active"); close() }, onDismiss = close)
        "ban" -> ConfirmDialog("Ban ${d.name}?", "Permanently blocks this account from Otodial. Use for fraud or abuse.", "Ban account", destructive = true, typeToConfirm = "BAN", onConfirm = { a.onStatus("banned"); close() }, onDismiss = close)
        "verify" -> ConfirmDialog("Mark email verified?", "Skips the email confirmation step for ${d.email}.", "Mark verified", onConfirm = { a.onVerifyEmail(); close() }, onDismiss = close)
        "password" -> ConfirmDialog("Generate a new password?", "Replaces the current password. The new one is shown once so you can share it securely.", "Generate", destructive = true, onConfirm = { a.onGeneratePassword(); close() }, onDismiss = close)
        "name" -> InputDialog("Edit name", "Full name", d.name, onConfirm = { a.onRename(it); close() }, onDismiss = close)
        "email" -> InputDialog("Change email", "New email", d.email, "Change", "The customer signs in with the new address.", KeyboardType.Email, validate = { it.contains('@') && it.contains('.') }, onConfirm = { a.onEmail(it); close() }, onDismiss = close)
        "voice_on", "voice_off" -> ConfirmDialog(if (dialog == "voice_on") "Enable voice?" else "Disable voice?", "Changes calling access for this customer immediately.", "Confirm", destructive = dialog == "voice_off",
            onConfirm = { a.onFeatures(dialog == "voice_on", d.campaignEnabled); close() }, onDismiss = close)
        "camp_on", "camp_off" -> ConfirmDialog(if (dialog == "camp_on") "Enable campaigns?" else "Disable campaigns?", "Changes SMS campaign access for this customer.", "Confirm", destructive = dialog == "camp_off",
            onConfirm = { a.onFeatures(d.voiceEnabled, dialog == "camp_on"); close() }, onDismiss = close)
        "credits" -> CreditsDialog(onConfirm = { s, m -> a.onLoadCredits(s, m); close() }, onDismiss = close)
        "trial" -> InputDialog("Trial length", "Days", "7", "Set trial", "Gives this customer a trial subscription for the number of days.", KeyboardType.Number,
            validate = { (it.toIntOrNull() ?: 0) in 1..90 }, onConfirm = { a.onTrial(it.toInt()); close() }, onDismiss = close)
        "resume" -> ConfirmDialog("Resume subscription?", "Re-enables the customer's subscription and billing.", "Resume", onConfirm = { a.onResumeSub(); close() }, onDismiss = close)
        "cancel" -> ConfirmDialog("Cancel subscription?", "Stops the plan for ${d.email}. Their numbers and credits may be affected.", "Cancel plan", destructive = true, typeToConfirm = "CANCEL", onConfirm = { a.onCancelSub(); close() }, onDismiss = close)
        "number" -> InputDialog("Assign number", "Phone number (E.164)", "+1", "Assign", "Assigns a number that's already in the Otodial Telnyx inventory.", KeyboardType.Phone,
            validate = { it.filter(Char::isDigit).length >= 10 }, onConfirm = { a.onAssignNumber(it); close() }, onDismiss = close)
        "flag_on" -> ConfirmDialog("Hold SMS for approval?", "Every outbound SMS from this customer waits in SMS Approval until you release it.", "Hold SMS", onConfirm = { a.onSmsFlag(true); close() }, onDismiss = close)
        "flag_off" -> ConfirmDialog("Clear SMS hold?", "Their messages send normally again.", "Clear hold", onConfirm = { a.onSmsFlag(false); close() }, onDismiss = close)
        "block_calls" -> ConfirmDialog("Block outbound calls?", "Stops all calling for this customer at the carrier level.", "Block calls", destructive = true, onConfirm = { a.onBlockCalls(); close() }, onDismiss = close)
        "block_sms" -> ConfirmDialog("Block SMS?", "Stops all messaging for this customer at the carrier level.", "Block SMS", destructive = true, onConfirm = { a.onBlockSms(); close() }, onDismiss = close)
        "delete" -> ConfirmDialog("Delete ${d.name}?", "Permanently deletes the account and associated data. This cannot be undone.", "Delete forever", destructive = true, typeToConfirm = "DELETE", onConfirm = { a.onDelete(); close() }, onDismiss = close)
    }
}


@Composable
private fun UsageRow(label: String, used: Double, total: Double, color: androidx.compose.ui.graphics.Color, caption: String) {
    val p = LocalPalette.current
    Column(Modifier.padding(bottom = 12.dp)) {
        Row { Text(label, style = Type.small, color = p.text2, modifier = Modifier.weight(1f)); Text(caption, style = Type.smallStrong, color = p.text) }
        Spacer(Modifier.height(6.dp))
        SafeProgress(Fmt.fraction(used, total), color)
    }
}

@Composable
private fun ToggleRow(title: String, sub: String, checked: Boolean, enabled: Boolean, onChange: (Boolean) -> Unit) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
        Column(Modifier.weight(1f)) { Text(title, style = Type.bodyStrong, color = p.text); Text(sub, style = Type.small, color = p.text3) }
        Switch(checked, onChange, enabled = enabled, colors = SwitchDefaults.colors(checkedTrackColor = p.accent, checkedThumbColor = p.onAccent))
    }
}

data class ActionItem(val icon: ImageVector, val label: String, val tone: Tone = Tone.Neutral, val enabled: Boolean = true, val onClick: () -> Unit)

@Composable
fun ActionGroup(title: String, items: List<ActionItem>, busy: Boolean = false) {
    val p = LocalPalette.current
    Column {
        SectionTitle(title)
        Spacer(Modifier.height(8.dp))
        Panel(padding = 4.dp) {
            items.forEachIndexed { i, it ->
                if (i > 0) Hairline(Modifier.padding(horizontal = 12.dp))
                val (fg, _) = toneColors(it.tone)
                val en = it.enabled && !busy
                ListRow(it.label, leading = { Icon(it.icon, null, tint = if (!en) p.text3 else if (it.tone == Tone.Neutral) p.text2 else fg, modifier = Modifier.size(20.dp)) },
                    onClick = if (en) it.onClick else null, chevron = en, modifier = Modifier.padding(horizontal = 12.dp))
            }
        }
    }
}

@Composable
private fun CreditsDialog(onConfirm: (Int, Int) -> Unit, onDismiss: () -> Unit) {
    val p = LocalPalette.current
    var sms by remember { mutableStateOf("0") }
    var min by remember { mutableStateOf("0") }
    val s = sms.toIntOrNull() ?: -1; val m = min.toIntOrNull() ?: -1
    var confirm by remember { mutableStateOf(false) }
    if (confirm) {
        ConfirmDialog("Load credits?", "Adds $s SMS and $m minutes to this customer's add-on balance.", "Load credits", onConfirm = { onConfirm(s, m) }, onDismiss = { confirm = false })
        return
    }
    androidx.compose.material3.AlertDialog(
        onDismissRequest = onDismiss, containerColor = p.surface, shape = androidx.compose.foundation.shape.RoundedCornerShape(22.dp),
        title = { Text("Load add-on credits", style = Type.section, color = p.text) },
        text = {
            Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
                Text("Adds to the customer's loaded balance (on top of their plan).", style = Type.small, color = p.text2)
                FieldInput(sms, { sms = it.filter(Char::isDigit).take(6) }, "SMS", keyboard = KeyboardType.Number)
                FieldInput(min, { min = it.filter(Char::isDigit).take(6) }, "Minutes", keyboard = KeyboardType.Number)
            }
        },
        confirmButton = { androidx.compose.material3.TextButton(onClick = { confirm = true }, enabled = s >= 0 && m >= 0 && (s + m) > 0) { Text("Continue", color = p.accent) } },
        dismissButton = { androidx.compose.material3.TextButton(onClick = onDismiss) { Text("Cancel", color = p.text2) } },
    )
}

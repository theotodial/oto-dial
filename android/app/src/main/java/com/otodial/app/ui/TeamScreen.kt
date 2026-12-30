package com.otodial.app.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import android.content.Intent
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import com.otodial.app.data.*
import kotlinx.coroutines.launch
import org.json.JSONObject
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class TeamActions(
    val onBack: () -> Unit,
    val onRefresh: suspend () -> Unit = {},
    val onUpgrade: () -> Unit = {},
    val onInvite: (String, String) -> Unit = { _, _ -> },
    val onResend: (TeamMember) -> Unit = {},
    val onRemove: (TeamMember) -> Unit = {},
    val onSeats: (Int) -> Unit = {},
)

private fun teamDay(ms: Long) = if (ms <= 0) "" else SimpleDateFormat("MMM d, yyyy", Locale.getDefault()).format(Date(ms))

@Composable
fun TeamTab(vm: AppViewModel, onBack: () -> Unit, onUpgrade: (TeamInfo?) -> Unit) {
    val team by vm.team.collectAsState()
    val scope = rememberCoroutineScope()
    var loading by remember { mutableStateOf(team == null) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    var notice by remember { mutableStateOf<String?>(null) }
    var invite by remember { mutableStateOf<TeamInvite?>(null) }
    suspend fun load() { error = vm.loadTeam(); loading = false }
    LaunchedEffect(Unit) { load() }
    fun run(method: String, path: String, body: JSONObject?, success: String?, sentTo: String? = null, after: () -> Unit = {}) {
        if (busy) return
        busy = true; error = null; notice = null
        scope.launch {
            try {
                val r = vm.teamRequest(method, path, body)
                if (r.ok && r.json?.optBoolean("success") == true) {
                    notice = success
                    if (sentTo != null) {
                        val url = r.json.str("inviteUrl")
                        invite = url?.let { TeamInvite(it, r.json.optJSONObject("member")?.str("email") ?: sentTo, r.json.optBoolean("emailSent")) }
                    }
                    after()
                } else error = BillingPrivacy.clean(r.error ?: r.json?.str("error")) ?: "That change did not go through."
            } finally { busy = false }
        }
    }
    var email by remember { mutableStateOf("") }
    var name by remember { mutableStateOf("") }
    fun enc(s: String) = java.net.URLEncoder.encode(s, "UTF-8").replace("+", "%20")
    TeamScreen(team, loading, busy, error, notice, invite, email, name, { email = it }, { name = it }, TeamActions(
        onBack = onBack,
        onRefresh = { load() },
        onUpgrade = { onUpgrade(team) },
        onInvite = { e, n ->
            invite = null
            run("POST", "/invites", JSONObject().put("email", e.trim()).put("name", n.trim()), null, sentTo = e.trim()) { email = ""; name = "" }
        },
        onResend = { m -> run("POST", "/invites/" + enc(m.id) + "/resend", JSONObject(), "New invite link created for " + m.email + ".", sentTo = m.email) },
        onRemove = { m ->
            if (invite?.email == m.email) invite = null
            run("DELETE", "/members/" + enc(m.id), null, m.email + " no longer has access.")
        },
        onSeats = { delta ->
            team?.let { t ->
                run("POST", "/seats", JSONObject().put("seats", t.extraSeats + delta).put("confirm", true),
                    if (delta > 0) "Extra seat added. You can invite a teammate now." else "Seat removed. Your next invoice is credited for the unused time.")
            }
        },
    ))
}

private data class TeamConfirm(val kind: String, val member: TeamMember? = null)

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun TeamScreen(
    team: TeamInfo?, loading: Boolean, busy: Boolean, error: String?, notice: String?, invite: TeamInvite?,
    email: String, name: String, onEmail: (String) -> Unit, onName: (String) -> Unit, a: TeamActions,
) {
    val o = Oto.c
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf<TeamConfirm?>(null) }
    var copied by remember(invite) { mutableStateOf(false) }
    Column(Modifier.fillMaxSize().background(o.bg).imePadding()) {
        ScreenTopBar("Users & seats", a.onBack, subtitle = "Team")
        PullToRefreshBox(refreshing, { refreshing = true; scope.launch { try { a.onRefresh() } finally { refreshing = false } } }, Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(12.dp)) {
                if (busy) LinearProgressIndicator(Modifier.fillMaxWidth())
                error?.let { Banner(BillingPrivacy.clean(it) ?: it, Tone.DANGER) }
                notice?.let { Banner(it, Tone.SUCCESS) }
                if (team == null) {
                    if (loading) Loading() else SecondaryButton("Try again", { scope.launch { a.onRefresh() } })
                    return@Column
                }
                val t = team
                val sup = t.planKey == "super"
                Text("Teammates log in with their own email and share your numbers, wallet and unlimited calling.",
                    style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Pill(t.seatsUsed.toString() + " / " + t.maxUsers + " seats used", o.brand, o.brandSoft)
                    Spacer(Modifier.width(8.dp))
                    t.planKey?.let { Pill(PlanKeys.display(t.planName ?: it) ?: it, o.inkSoft, o.cardAlt) }
                }
                if (!t.isOwner) Banner("You're a member of this team account. Only the account owner can invite users or change seats and billing.", Tone.INFO)
                if (t.isOwner && !sup) OtoCard(padding = PaddingValues(18.dp)) {
                    Text(if (t.planKey == "basic") "1 user max — upgrade to Super to add team seats" else "Add team seats with Super",
                        style = MaterialTheme.typography.titleMedium, color = o.ink)
                    Spacer(Modifier.height(6.dp))
                    Text("Super includes UNLIMITED calling, 2 users, 2 concurrent calls and 250 SMS segments a month. Add more users any time with an Extra User + Concurrent Line ($12/mo).",
                        style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                    Spacer(Modifier.height(14.dp))
                    PrimaryButton(if (t.planKey == "basic") "Upgrade to Super ($29.99/mo)" else "Choose a plan", a.onUpgrade)
                }
                if (sup) OtoCard(padding = PaddingValues(16.dp)) {
                    Text("Seats", style = MaterialTheme.typography.titleMedium, color = o.ink)
                    Spacer(Modifier.height(4.dp))
                    Text("Super includes 2 users. " + if (t.extraSeats > 0) "You have " + t.extraSeats + " extra seat" + (if (t.extraSeats == 1) "." else "s.") else "No extra seats yet.",
                        style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                    Spacer(Modifier.height(12.dp))
                    LinearProgressIndicator(progress = { (t.seatsUsed.toFloat() / t.maxUsers.coerceAtLeast(1)).coerceIn(0f, 1f) },
                        modifier = Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(50)),
                        color = if (t.seatsUsed >= t.maxUsers) o.warn else o.brand, trackColor = o.cardAlt)
                    Spacer(Modifier.height(14.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        listOf("Calling" to "Unlimited", "Users" to t.maxUsers.toString(), "Active calls" to t.maxConcurrent.toString()).forEach { (k, v) ->
                            Column(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(o.cardAlt).padding(10.dp)) {
                                Text(k, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                                Text(v, style = MaterialTheme.typography.titleMedium, color = o.ink)
                            }
                        }
                    }
                    Spacer(Modifier.height(12.dp))
                    Text("Extra User + Concurrent Line: $12/mo (+1 user, +1 active call)", style = MaterialTheme.typography.bodySmall, color = o.inkSoft)
                    if (t.isOwner) {
                        Spacer(Modifier.height(12.dp))
                        PrimaryButton("Add extra seat ($12/mo)", { confirm = TeamConfirm("add") }, enabled = t.canBuySeats && !busy, icon = Icons.Rounded.Add)
                        if (t.extraSeats > 0) {
                            Spacer(Modifier.height(8.dp))
                            SecondaryButton("Remove a seat", { confirm = TeamConfirm("remove") }, enabled = t.canBuySeats && t.extraSeats > t.minExtraSeats && !busy)
                            if (t.extraSeats <= t.minExtraSeats) Text("All seats are in use. Remove a team member before removing a seat.",
                                style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(top = 6.dp))
                        }
                        if (!t.stripeManaged) Text("Your plan is billed manually. Contact support to add seats.",
                            style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(top = 6.dp))
                        else if (!t.seatPriceConfigured) Text("Extra seats are temporarily unavailable.",
                            style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(top = 6.dp))
                    }
                }
                if (sup && t.isOwner) OtoCard(padding = PaddingValues(16.dp)) {
                    Text("Invite a teammate", style = MaterialTheme.typography.titleMedium, color = o.ink)
                    Spacer(Modifier.height(4.dp))
                    Text("They'll get a link to set their own password. Invites expire after 7 days.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    Spacer(Modifier.height(12.dp))
                    OutlinedTextField(email, onEmail, Modifier.fillMaxWidth(), label = { Text("Email") }, placeholder = { Text("teammate@company.com") },
                        singleLine = true, shape = RoundedCornerShape(14.dp), keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email))
                    Spacer(Modifier.height(8.dp))
                    OutlinedTextField(name, onName, Modifier.fillMaxWidth(), label = { Text("Name (optional)") }, singleLine = true, shape = RoundedCornerShape(14.dp))
                    Spacer(Modifier.height(12.dp))
                    if (!t.canInvite) {
                        Text("All " + t.maxUsers + " seats are in use. Add an extra seat ($12/mo) to invite someone else.",
                            style = MaterialTheme.typography.bodySmall, color = o.warn)
                        Spacer(Modifier.height(10.dp))
                    }
                    PrimaryButton("Send invite", { a.onInvite(email, name) },
                        enabled = t.canInvite && !busy && android.util.Patterns.EMAIL_ADDRESS.matcher(email.trim()).matches())
                }
                if (invite != null && t.isOwner) OtoCard(padding = PaddingValues(16.dp)) {
                    Text(if (invite.emailSent) "Invite emailed to " + invite.email + "." else "Share this invite link with your teammate:",
                        style = MaterialTheme.typography.bodyMedium, color = o.ink)
                    Spacer(Modifier.height(6.dp))
                    Text(invite.url, style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                    Spacer(Modifier.height(8.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                        SecondaryButton(if (copied) "Copied" else "Copy link", {
                            (ctx.getSystemService(Context.CLIPBOARD_SERVICE) as ClipboardManager).setPrimaryClip(ClipData.newPlainText("Otodial invite", invite.url))
                            copied = true
                        }, modifier = Modifier.weight(1f))
                        SecondaryButton("Share", {
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain")
                                .putExtra(Intent.EXTRA_TEXT, "Join my team on Otodial: " + invite.url)
                            runCatching { ctx.startActivity(Intent.createChooser(send, "Share invite")) }
                        }, modifier = Modifier.weight(1f))
                    }
                }
                SectionLabel("People")
                OtoCard {
                    ListRow(Icons.Rounded.Person, if (t.isOwner) "You" else "Account owner", "Owner · billing & settings")
                    t.members.forEach { m ->
                        OtoDivider(16.dp)
                        Column(Modifier.fillMaxWidth().padding(horizontal = 16.dp, vertical = 12.dp)) {
                            Row(verticalAlignment = Alignment.CenterVertically) {
                                Column(Modifier.weight(1f)) {
                                    Text((m.name.ifBlank { m.email }) + if (t.viewerId == m.id) " (you)" else "",
                                        style = MaterialTheme.typography.bodyLarge, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text((if (m.name.isNotBlank()) m.email + " · " else "") +
                                        (if (m.status == "invited") "Invited " + teamDay(m.invitedAt) else "Joined " + teamDay(m.joinedAt)),
                                        style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                }
                                Spacer(Modifier.width(8.dp))
                                if (m.status == "active") Pill("Member", o.success, o.successSoft) else Pill("Invite pending", o.warn, o.cardAlt)
                            }
                            if (t.isOwner) Row(horizontalArrangement = Arrangement.End, modifier = Modifier.fillMaxWidth()) {
                                if (m.status == "invited") TextButton(onClick = { a.onResend(m) }, enabled = !busy) { Text("New link") }
                                TextButton(onClick = { confirm = TeamConfirm("member", m) }, enabled = !busy) { Text("Remove", color = o.danger) }
                            }
                        }
                    }
                    if (sup && t.members.isEmpty()) Text("No teammates yet. Your Super plan includes 1 more user.",
                        style = MaterialTheme.typography.bodyMedium, color = o.inkMuted, modifier = Modifier.padding(16.dp))
                }
                Spacer(Modifier.height(20.dp))
            }
        }
    }
    confirm?.let { c ->
        AlertDialog(
            onDismissRequest = { confirm = null },
            title = { Text(when (c.kind) { "add" -> "Add an extra seat?"; "remove" -> "Remove an extra seat?"; else -> "Remove this teammate?" }) },
            text = { Text(when (c.kind) {
                "add" -> "Extra User + Concurrent Line: $12/mo (+1 user, +1 active call).\n\nYour card on file is charged a prorated amount today for the rest of this billing period, then $12/mo with your Super plan. Remove the seat any time."
                "remove" -> "You'll lose 1 user and 1 active call right away. Unused time is credited on your next invoice."
                else -> c.member?.email.orEmpty() + " will lose access to your numbers, calls and messages right away. Their seat stays on your plan until you remove it."
            }) },
            confirmButton = { TextButton(onClick = {
                confirm = null
                when (c.kind) { "add" -> a.onSeats(1); "remove" -> a.onSeats(-1); else -> c.member?.let(a.onRemove) }
            }) { Text(when (c.kind) { "add" -> "Add seat — $12/mo"; "remove" -> "Remove seat"; else -> "Remove access" }, color = if (c.kind == "add") o.brand else o.danger) } },
            dismissButton = { TextButton(onClick = { confirm = null }) { Text("Cancel") } },
        )
    }
}

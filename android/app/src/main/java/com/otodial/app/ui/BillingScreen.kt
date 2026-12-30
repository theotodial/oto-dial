package com.otodial.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInParent
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.*
import kotlinx.coroutines.launch
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

data class BillingActions(
    val onBack: () -> Unit,
    val onRefresh: suspend () -> Unit,
    val onChoosePlan: (Plan) -> Unit,
    val onAddon: (Addon) -> Unit = {},
    val onManage: () -> Unit,
    val onInvoice: (Invoice) -> Unit,
    val onSupport: () -> Unit,
    val onTopup: (Int) -> Unit = {},
    val onTeam: () -> Unit = {},
    val onNumbers: () -> Unit = {},
    val onChangePlan: () -> Unit = onSupport,
)

private fun day(ms: Long) = if (ms <= 0) "" else SimpleDateFormat("MMM d, yyyy", Locale.getDefault()).format(Date(ms))

/** Native Plans & Billing. Two plans, both with unlimited calling, plus wallet and team extras. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BillingScreen(
    plans: List<Plan>?, addons: List<Addon>, sub: SubscriptionInfo?, account: Account?, invoices: List<Invoice>?, error: String?,
    busyPlanId: String?, a: BillingActions, usage: DialerUsage? = null, wallet: WalletInfo? = null, seatAvailable: Boolean = true, startAtWallet: Boolean = false,
) {
    val o = Oto.c
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val current = sub?.takeIf { it.hasPlan }
    val hasActive = usage?.fairUse == true || current?.active == true || account?.active == true
    val currentKey = when {
        usage?.fairUse == true -> usage.planKey
        hasActive -> PlanKeys.of(current?.planName ?: account?.planName)
        else -> null
    }
    val member = usage?.teamMember == true
    val scroll = rememberScrollState()
    var walletY by remember { mutableStateOf(0) }
    var jumped by remember { mutableStateOf(false) }
    LaunchedEffect(startAtWallet, walletY) {
        if (startAtWallet && walletY > 0 && !jumped) { scroll.scrollTo(walletY); jumped = true }
    }
    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Plans & billing", a.onBack, subtitle = "Secure payments by Stripe")
        PullToRefreshBox(refreshing, { refreshing = true; scope.launch { a.onRefresh(); refreshing = false } }, Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().verticalScroll(scroll).padding(horizontal = 16.dp)) {
                Spacer(Modifier.height(6.dp))
                if (member) {
                    Banner("You're a member of this team account. Only the account owner can manage billing.", Tone.INFO)
                    Spacer(Modifier.height(10.dp))
                }
                Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(Brand.gradient).padding(20.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Column(Modifier.weight(1f)) {
                            Text("CURRENT PLAN", style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = 0.75f))
                            Text(when {
                                usage?.fairUse == true -> (PlanKeys.display(usage.planName ?: usage.planKey) ?: "Plan") + " · " + Money.format(usage.price) + "/mo"
                                current != null -> PlanKeys.display(current.planName) ?: "Plan"
                                else -> "No active plan"
                            }, style = MaterialTheme.typography.headlineSmall, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
                        }
                        Spacer(Modifier.width(8.dp))
                        Box(Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.18f)).padding(horizontal = 10.dp, vertical = 5.dp)) {
                            Text(current?.statusLabel ?: if (hasActive) "Active" else "Inactive", style = MaterialTheme.typography.labelMedium, color = Color.White)
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    if (!hasActive && current == null) {
                        Text("Pick a plan below to get your number and start calling and texting.", style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.85f))
                    } else {
                        val end = usage?.periodEnd?.takeIf { it > 0 } ?: current?.periodEnd ?: 0
                        if (end > 0) Text((if (current?.status?.startsWith("cancel") == true) "Access until " else "Current period ends ") + day(end),
                            style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.85f))
                        if (usage?.fairUse == true) {
                            Spacer(Modifier.height(14.dp))
                            Text("UNLIMITED calling", color = Color.White, style = MaterialTheme.typography.titleLarge)
                            Text("US & Canada · " + usage.maxUsers + (if (usage.maxUsers == 1) " user · " else " users · ") + usage.maxConcurrent +
                                (if (usage.maxConcurrent == 1) " active call" else " active calls"), color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.bodyMedium)
                        }
                        if (!member) {
                            Spacer(Modifier.height(14.dp))
                            Row(Modifier.fillMaxWidth().heightIn(min = 46.dp).clip(RoundedCornerShape(16.dp)).background(Color.White).clickable(onClick = a.onManage).padding(8.dp),
                                horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                                Icon(Icons.Rounded.CreditCard, null, tint = Brand.Indigo, modifier = Modifier.size(18.dp))
                                Spacer(Modifier.width(8.dp))
                                Text("Manage billing & payment method", color = Brand.Indigo, style = MaterialTheme.typography.labelLarge)
                            }
                        }
                    }
                }
                if (error != null) { Spacer(Modifier.height(10.dp)); Banner(error, Tone.WARN) }
                if (usage?.fairUse == true) {
                    Spacer(Modifier.height(12.dp))
                    DialerUsageCard(usage, onTopUp = null)
                }

                Column(Modifier.fillMaxWidth().onGloballyPositioned { walletY = it.positionInParent().y.toInt() }) {
                    SectionLabel("Prepaid wallet")
                    OtoCard(padding = PaddingValues(16.dp)) {
                        Text(if (wallet != null) DialerParse.usd(wallet.balanceUsd) else if (usage != null) DialerParse.usd(usage.walletUsd) else "—",
                            style = MaterialTheme.typography.headlineMedium.copy(fontWeight = FontWeight.Bold), color = o.ink)
                        Spacer(Modifier.height(4.dp))
                        Text("Your wallet pays for SMS at $0.02/segment (after any included segments) and extra numbers at $3.99/mo. Your card is never charged automatically.",
                            style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                        if (!member) {
                            Spacer(Modifier.height(14.dp))
                            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                                (wallet?.topups ?: listOf(10, 25, 50, 100)).forEach { amt ->
                                    Column(Modifier.weight(1f).clip(RoundedCornerShape(14.dp)).background(o.brandSoft)
                                        .clickable(enabled = busyPlanId == null) { a.onTopup(amt) }.padding(vertical = 12.dp),
                                        horizontalAlignment = Alignment.CenterHorizontally) {
                                        if (busyPlanId == "topup:" + amt) CircularProgressIndicator(Modifier.size(22.dp), color = o.brand, strokeWidth = 2.dp)
                                        else Text("$" + amt, style = MaterialTheme.typography.titleMedium, color = o.ink)
                                        Text("Top up", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                                    }
                                }
                            }
                        }
                        val entries = wallet?.ledger.orEmpty().take(5)
                        if (entries.isNotEmpty()) {
                            Spacer(Modifier.height(14.dp))
                            Text("Recent wallet activity", style = MaterialTheme.typography.labelLarge, color = o.inkSoft)
                            entries.forEach { e ->
                                Row(Modifier.fillMaxWidth().padding(top = 10.dp), verticalAlignment = Alignment.CenterVertically) {
                                    Column(Modifier.weight(1f)) {
                                        Text(e.description, style = MaterialTheme.typography.bodyMedium, color = o.ink, maxLines = 2, overflow = TextOverflow.Ellipsis)
                                        Text(day(e.at), style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                                    }
                                    Spacer(Modifier.width(8.dp))
                                    Text((if (e.amountUsd > 0) "+" else "") + DialerParse.usd(e.amountUsd), style = MaterialTheme.typography.labelLarge,
                                        color = if (e.amountUsd > 0) o.success else o.ink)
                                }
                            }
                        }
                    }
                }

                SectionLabel("Plans")
                Text("Billed monthly. Cancel anytime.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(start = 6.dp, bottom = 10.dp))
                if (plans == null) Loading()
                else if (plans.isEmpty()) Text("Plans couldn't be loaded. Pull down to try again.", style = MaterialTheme.typography.bodyMedium, color = o.inkMuted, modifier = Modifier.padding(8.dp))
                else plans.filter { it.key != null && !it.comingSoon }.forEach { p ->
                    PlanCard(p, hasActive && currentKey == p.key, busyPlanId == p.id, hasActive, member, a.onChangePlan) { a.onChoosePlan(p) }
                    Spacer(Modifier.height(12.dp))
                }
                if (hasActive && !member) Text("To change plans, contact support. This keeps you from starting a second subscription.",
                    style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(horizontal = 6.dp))

                SectionLabel("Extras")
                OtoCard {
                    ListRow(Icons.Rounded.AddIcCall, "Extra US local number · $3.99/mo",
                        "Every plan includes 1 number. Additional numbers are billed monthly from your wallet.", onClick = if (member) null else a.onNumbers)
                    usage?.extraNumbers.orEmpty().forEach { n ->
                        OtoDivider(64.dp)
                        ListRow(Icons.Rounded.Tag, Phone.pretty(n.phone),
                            if (n.pastDue) "Renewal unpaid · top up your wallet" else if (n.paidThrough > 0) "$3.99/mo · paid through " + day(n.paidThrough) else "$3.99/mo")
                    }
                }
                Spacer(Modifier.height(12.dp))
                OtoCard(padding = PaddingValues(16.dp)) {
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        Text("Extra User + Concurrent Line", style = MaterialTheme.typography.titleMedium, color = o.ink, modifier = Modifier.weight(1f))
                        Text("$12/mo", style = MaterialTheme.typography.titleMedium, color = o.ink)
                    }
                    Spacer(Modifier.height(6.dp))
                    Text("Adds 1 user and 1 active call to your Super plan. Billed with your Super subscription.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                    Spacer(Modifier.height(12.dp))
                    when {
                        member -> SecondaryButton("View team", a.onTeam)
                        currentKey == "super" -> PrimaryButton(if (seatAvailable) "Add extra seat ($12/mo)" else "Manage team", a.onTeam, icon = Icons.Rounded.GroupAdd)
                        currentKey == "basic" -> PrimaryButton("Upgrade to Super ($29.99/mo)", a.onChangePlan)
                        else -> PrimaryButton("Choose Super ($29.99/mo)", {
                            val sup = plans?.firstOrNull { it.isSuper }
                            if (sup != null && !hasActive) a.onChoosePlan(sup) else a.onChangePlan()
                        })
                    }
                    if (currentKey != null) {
                        Spacer(Modifier.height(8.dp))
                        SecondaryButton("Manage team & invites", a.onTeam)
                    }
                }
                SectionLabel("Billing history")
                OtoCard {
                    when {
                        invoices == null -> Loading()
                        invoices.isEmpty() -> Row(Modifier.padding(16.dp), verticalAlignment = Alignment.CenterVertically) {
                            Icon(Icons.Rounded.ReceiptLong, null, tint = o.inkMuted)
                            Spacer(Modifier.width(12.dp))
                            Text("No payments yet. Receipts appear here after checkout.", style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                        }
                        else -> invoices.take(12).forEachIndexed { i, inv ->
                            Row(Modifier.fillMaxWidth().clickable(enabled = inv.hostedUrl != null || inv.pdfUrl != null) { a.onInvoice(inv) }.padding(horizontal = 14.dp, vertical = 12.dp),
                                verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(38.dp).clip(Squircle).background(if (inv.paid) o.successSoft else o.cardAlt), contentAlignment = Alignment.Center) {
                                    Icon(Icons.Rounded.Receipt, null, tint = if (inv.paid) o.success else o.inkSoft, modifier = Modifier.size(19.dp))
                                }
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(if (BillingPrivacy.revealsLimit(inv.description)) "Account charge" else inv.description, style = MaterialTheme.typography.bodyLarge, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
                                    Text(day(inv.issuedAt) + " · " + (if (inv.paid) "Paid" else inv.status.replaceFirstChar { it.uppercase() }), style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                                }
                                Text(inv.amountLabel, style = MaterialTheme.typography.titleMedium, color = o.ink)
                                if (inv.hostedUrl != null || inv.pdfUrl != null) Icon(Icons.Rounded.ChevronRight, null, tint = o.inkMuted)
                            }
                            if (i < minOf(invoices.size, 12) - 1) OtoDivider(64.dp)
                        }
                    }
                }
                Spacer(Modifier.height(14.dp))
                OtoCard { ListRow(Icons.Rounded.SupportAgent, "Billing question?", "Open a billing ticket with our team", onClick = a.onSupport) }
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                    Icon(Icons.Rounded.Lock, null, tint = o.inkMuted, modifier = Modifier.size(13.dp))
                    Spacer(Modifier.width(6.dp))
                    Text("Checkout opens securely inside Otodial. Cancel anytime.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                }
                Spacer(Modifier.height(28.dp))
            }
        }
    }
}

@Composable
private fun PlanCard(p: Plan, isCurrent: Boolean, busy: Boolean, hasActive: Boolean, member: Boolean, onChangePlan: () -> Unit, onChoose: () -> Unit) {
    val o = Oto.c
    val highlight = isCurrent || p.isSuper
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(o.card)
        .border(if (highlight) 2.dp else 1.dp, if (isCurrent) o.success else if (highlight) o.brand else o.stroke, RoundedCornerShape(24.dp)).padding(18.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(p.displayName, style = MaterialTheme.typography.titleLarge, color = o.ink)
                    if (isCurrent) { Spacer(Modifier.width(8.dp)); Pill("Current", o.success, o.successSoft) }
                    else if (p.isSuper) { Spacer(Modifier.width(8.dp)); Pill("For teams", o.brand, o.brandSoft) }
                }
                Text(p.tagline, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(Money.format(p.price, p.currency), style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = o.ink)
                Text("per month", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
            }
        }
        Spacer(Modifier.height(12.dp))
        p.features.forEach { (t, _) ->
            Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.CheckCircle, null, tint = o.success, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(9.dp))
                Text(t, style = MaterialTheme.typography.bodyMedium, color = o.inkSoft)
            }
        }
        Spacer(Modifier.height(14.dp))
        when {
            isCurrent -> SecondaryButton("Your current plan", {}, enabled = false, color = o.success,
                leading = { Icon(Icons.Rounded.Check, null, tint = o.success, modifier = Modifier.size(18.dp)) })
            member -> SecondaryButton("Managed by account owner", {}, enabled = false, color = o.inkMuted)
            hasActive -> if (p.isSuper) PrimaryButton("Upgrade to Super ($29.99/mo)", onChangePlan) else SecondaryButton("Switch to Basic", onChangePlan)
            !p.purchasable -> SecondaryButton("Unavailable", {}, enabled = false, color = o.inkMuted)
            else -> PrimaryButton("Choose " + p.displayName, onChoose, loading = busy, icon = Icons.Rounded.Lock)
        }
    }
}

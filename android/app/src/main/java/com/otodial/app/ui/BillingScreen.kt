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
    val onAddon: (Addon) -> Unit,
    val onManage: () -> Unit,
    val onInvoice: (Invoice) -> Unit,
    val onSupport: () -> Unit,
)

private fun day(ms: Long) = if (ms <= 0) "" else SimpleDateFormat("MMM d, yyyy", Locale.getDefault()).format(Date(ms))

/**
 * Native Plans & Billing hub. Plans come live from GET /api/subscription/plans, the current plan from
 * /api/subscription/current, receipts from /api/stripe/invoices. Every payment action opens the in-app Stripe browser.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BillingScreen(
    plans: List<Plan>?, addons: List<Addon>, sub: SubscriptionInfo?, account: Account?, invoices: List<Invoice>?, error: String?,
    busyPlanId: String?, a: BillingActions,
) {
    val o = Oto.c
    val scope = rememberCoroutineScope()
    var refreshing by remember { mutableStateOf(false) }
    val current = sub?.takeIf { it.hasPlan }
    var cat by remember(current?.planName) {
        mutableStateOf(if (plans?.firstOrNull { it.name.equals(current?.planName, true) }?.campaign == true) PlanCategory.CAMPAIGN else PlanCategory.CALLING)
    }
    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Plans & billing", a.onBack, subtitle = "Secure payments by Stripe")
        PullToRefreshBox(refreshing, { refreshing = true; scope.launch { a.onRefresh(); refreshing = false } }, Modifier.fillMaxSize()) {
            Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp)) {
                Spacer(Modifier.height(6.dp))
                CurrentPlanCard(current, account, a.onManage)
                if (error != null) { Spacer(Modifier.height(10.dp)); Banner(error, Tone.WARN) }
                SectionLabel(if (current?.active == true) "Change plan" else "Choose a plan")
                Segmented(listOf(PlanCategory.CALLING to "Calling", PlanCategory.CAMPAIGN to "SMS campaigns"), cat, { cat = it })
                Spacer(Modifier.height(12.dp))
                when {
                    plans == null -> Loading()
                    else -> {
                        val shown = plans.filter { if (cat == PlanCategory.CAMPAIGN) it.campaign else !it.campaign }
                        if (shown.isEmpty()) Text("No plans in this category right now.", style = MaterialTheme.typography.bodyMedium, color = o.inkMuted, modifier = Modifier.padding(8.dp))
                        shown.forEach { p ->
                            val isCurrent = current?.active == true && current.planName.equals(p.name, true)
                            PlanCard(p, isCurrent, busyPlanId == p.id, current?.active == true) { a.onChoosePlan(p) }
                            Spacer(Modifier.height(12.dp))
                        }
                    }
                }
                if (addons.isNotEmpty()) {
                    SectionLabel("Top-ups")
                    OtoCard {
                        addons.forEachIndexed { i, ad ->
                            val enabled = !ad.unavailable && current?.active == true
                            Row(Modifier.fillMaxWidth().clickable(enabled = enabled) { a.onAddon(ad) }.padding(horizontal = 14.dp, vertical = 12.dp), verticalAlignment = Alignment.CenterVertically) {
                                Box(Modifier.size(38.dp).clip(Squircle).background(o.brandSoft), contentAlignment = Alignment.Center) {
                                    Icon(when (ad.type) { "sms" -> Icons.Rounded.Sms; "minutes" -> Icons.Rounded.Timer; else -> Icons.Rounded.Bolt }, null, tint = o.brand, modifier = Modifier.size(19.dp))
                                }
                                Spacer(Modifier.width(12.dp))
                                Column(Modifier.weight(1f)) {
                                    Text(ad.name.removePrefix("Add-on: "), style = MaterialTheme.typography.bodyLarge, color = o.ink)
                                    Text(when { ad.unavailable -> "Temporarily unavailable"; current?.active != true -> "Needs an active plan"; else -> "+" + Money.count(ad.quantity.toDouble()) + " " + ad.unitLabel + " · one-time" },
                                        style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                                }
                                Text(ad.priceLabel, style = MaterialTheme.typography.titleMedium, color = if (enabled) o.ink else o.inkMuted)
                            }
                            if (i < addons.lastIndex) OtoDivider(64.dp)
                        }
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
                                    Text(inv.description, style = MaterialTheme.typography.bodyLarge, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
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
private fun CurrentPlanCard(sub: SubscriptionInfo?, account: Account?, onManage: () -> Unit) {
    val o = Oto.c
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(26.dp)).background(Brand.gradient).padding(20.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Column(Modifier.weight(1f)) {
                Text("CURRENT PLAN", style = MaterialTheme.typography.labelSmall, color = Color.White.copy(alpha = 0.75f))
                Text(sub?.planName ?: "No active plan", style = MaterialTheme.typography.headlineSmall, color = Color.White, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
            Box(Modifier.clip(RoundedCornerShape(50)).background(Color.White.copy(alpha = 0.18f)).padding(horizontal = 10.dp, vertical = 5.dp)) {
                Text(sub?.statusLabel ?: "Inactive", style = MaterialTheme.typography.labelMedium, color = Color.White)
            }
        }
        if (sub == null) {
            Spacer(Modifier.height(8.dp))
            Text("Pick a plan below to get your number and start calling and texting.", style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.85f))
            return@Column
        }
        if (sub.periodEnd > 0) {
            Spacer(Modifier.height(4.dp))
            Text((if (sub.status.startsWith("cancel")) "Access until " else "Renews ") + day(sub.periodEnd), style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.85f))
        }
        Spacer(Modifier.height(14.dp))
        Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(18.dp)).background(Color.White.copy(alpha = 0.14f)).padding(horizontal = 14.dp, vertical = 8.dp)) {
            WhiteMeter("Telecom credits", sub.creditsRemaining ?: account?.creditsRemaining, sub.creditsTotal ?: account?.creditsLimit, sub.unlimited)
            if ((sub.smsTotal ?: 0.0) > 0 || sub.unlimited) WhiteMeter("SMS", sub.smsRemaining, sub.smsTotal, sub.unlimited)
        }
        Spacer(Modifier.height(14.dp))
        Row(Modifier.fillMaxWidth().height(46.dp).clip(RoundedCornerShape(16.dp)).background(Color.White).clickable(onClick = onManage),
            horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.CreditCard, null, tint = Brand.Indigo, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(8.dp))
            Text("Manage billing & payment method", color = Brand.Indigo, style = MaterialTheme.typography.labelLarge)
        }
    }
}

@Composable
private fun WhiteMeter(label: String, remaining: Double?, total: Double?, unlimited: Boolean) {
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        Row {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = Color.White.copy(alpha = 0.85f), modifier = Modifier.weight(1f))
            Text(when { unlimited -> "Unlimited"; remaining == null -> "—"; total != null && total > 0 -> Fmt.credits(remaining) + " / " + Fmt.credits(total); else -> Fmt.credits(remaining) },
                style = MaterialTheme.typography.labelLarge, color = Color.White)
        }
        Spacer(Modifier.height(6.dp))
        val frac = when { unlimited -> 1.0; remaining == null || total == null || total <= 0 -> 0.0; else -> remaining / total }
        Box(Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)).background(Color.White.copy(alpha = 0.22f))) {
            Box(Modifier.fillMaxWidth(safeFraction(frac)).fillMaxHeight().clip(RoundedCornerShape(3.dp)).background(Color.White))
        }
    }
}

@Composable
private fun PlanCard(p: Plan, isCurrent: Boolean, busy: Boolean, hasActive: Boolean, onChoose: () -> Unit) {
    val o = Oto.c
    val highlight = isCurrent || (p.unlimited && !p.comingSoon)
    Column(Modifier.fillMaxWidth().clip(RoundedCornerShape(24.dp)).background(o.card)
        .border(if (highlight) 2.dp else 1.dp, if (isCurrent) o.success else if (highlight) o.brand else o.stroke, RoundedCornerShape(24.dp)).padding(18.dp)) {
        Row(verticalAlignment = Alignment.Top) {
            Column(Modifier.weight(1f)) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Text(p.name, style = MaterialTheme.typography.titleLarge, color = o.ink)
                    if (isCurrent) { Spacer(Modifier.width(8.dp)); Pill("Current", o.success, o.successSoft) }
                    else if (p.comingSoon) { Spacer(Modifier.width(8.dp)); Pill("Coming soon", o.inkSoft, o.cardAlt) }
                }
                Text(p.tagline, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
            }
            Column(horizontalAlignment = Alignment.End) {
                Text(p.priceLabel, style = MaterialTheme.typography.headlineSmall.copy(fontWeight = FontWeight.Bold), color = o.ink)
                Text("per month", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
            }
        }
        Spacer(Modifier.height(12.dp))
        p.features.forEach { (t, inc) ->
            Row(Modifier.padding(vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(if (inc) Icons.Rounded.CheckCircle else Icons.Rounded.RemoveCircleOutline, null, tint = if (inc) o.success else o.inkMuted, modifier = Modifier.size(17.dp))
                Spacer(Modifier.width(9.dp))
                Text(t, style = MaterialTheme.typography.bodyMedium, color = if (inc) o.inkSoft else o.inkMuted)
            }
        }
        Spacer(Modifier.height(14.dp))
        when {
            isCurrent -> SecondaryButton("Your current plan", {}, enabled = false, color = o.success,
                leading = { Icon(Icons.Rounded.Check, null, tint = o.success, modifier = Modifier.size(18.dp)) })
            !p.purchasable -> SecondaryButton(if (p.comingSoon) "Coming soon" else "Unavailable", {}, enabled = false, color = o.inkMuted)
            else -> PrimaryButton(if (hasActive) "Switch to " + p.name else "Choose " + p.name, onChoose, loading = busy, icon = Icons.Rounded.Lock)
        }
    }
}

package com.otodial.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.Composable
import androidx.compose.runtime.staticCompositionLocalOf
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import com.otodial.app.data.*

val LocalDialerUsage = staticCompositionLocalOf<DialerUsage?> { null }

/** Usage card for Basic and Super. Calling is always unlimited; internal limits are never displayed. */
@Composable
fun DialerUsageCard(usage: DialerUsage, onTopUp: (() -> Unit)?, modifier: Modifier = Modifier, onOpen: (() -> Unit)? = null) {
    if (!usage.fairUse) return
    val o = Oto.c
    Column(modifier.fillMaxWidth()) {
        if (usage.paused) { Banner(BillingPrivacy.PAUSED, Tone.WARN); Spacer(Modifier.height(10.dp)) }
        OtoCard(padding = PaddingValues(14.dp), onClick = onOpen) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text("Your usage", style = MaterialTheme.typography.titleMedium, color = o.ink, modifier = Modifier.weight(1f))
                Pill(PlanKeys.display(usage.planName ?: usage.planKey) ?: "Plan", o.brand, o.brandSoft)
            }
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                UsageTile("Calling", "Unlimited", Money.count(usage.minutesUsed) + " min this cycle", Modifier.weight(1f))
                UsageTile("Today's calls", Money.count(usage.callsToday.toDouble()),
                    usage.activeCalls.toString() + "/" + usage.maxConcurrent + (if (usage.maxConcurrent == 1) " line in use" else " lines in use"), Modifier.weight(1f))
            }
            Spacer(Modifier.height(10.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                Column(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(o.cardAlt).padding(12.dp)) {
                    Text("SMS SEGMENTS", style = MaterialTheme.typography.labelSmall, color = o.inkMuted)
                    Spacer(Modifier.height(4.dp))
                    Text(if (usage.smsIncluded > 0) usage.smsRemaining.toString() + " / " + usage.smsIncluded else DialerParse.usd(usage.smsRate),
                        style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), color = o.ink)
                    Spacer(Modifier.height(4.dp))
                    Text(if (usage.smsIncluded > 0) "Then " + DialerParse.usd(usage.smsRate) + " per segment" else "Per segment from wallet",
                        style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                }
                Column(Modifier.weight(1f).clip(RoundedCornerShape(16.dp)).background(o.cardAlt)
                    .then(if (onTopUp != null && !usage.teamMember) Modifier.clickable(onClick = onTopUp) else Modifier).padding(12.dp)) {
                    Text("PREPAID WALLET", style = MaterialTheme.typography.labelSmall, color = o.inkMuted)
                    Spacer(Modifier.height(4.dp))
                    Text(DialerParse.usd(usage.walletUsd), style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), color = o.ink)
                    Spacer(Modifier.height(4.dp))
                    Text(if (onTopUp != null && !usage.teamMember) "Tap to top up" else "SMS & extra numbers",
                        style = MaterialTheme.typography.bodySmall, color = if (onTopUp != null && !usage.teamMember) o.brand else o.inkMuted)
                }
            }
            if (usage.planKey == "basic" && onOpen != null) {
                Spacer(Modifier.height(10.dp))
                Text("Upgrade to Super ($29.99/mo)", style = MaterialTheme.typography.labelLarge, color = o.brand)
            }
        }
    }
}

@Composable
private fun UsageTile(label: String, value: String, sub: String, modifier: Modifier) {
    val o = Oto.c
    Column(modifier.clip(RoundedCornerShape(16.dp)).background(o.cardAlt).padding(12.dp)) {
        Text(label.uppercase(), style = MaterialTheme.typography.labelSmall, color = o.inkMuted)
        Spacer(Modifier.height(4.dp))
        Text(value, style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.SemiBold), color = o.ink, maxLines = 1)
        Spacer(Modifier.height(4.dp))
        Text(sub, style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
    }
}

@Composable
fun SmsCounter(text: String, usage: DialerUsage? = LocalDialerUsage.current, modifier: Modifier = Modifier) {
    val o = Oto.c
    val info = SmsSegments.info(text)
    Column(modifier.fillMaxWidth().padding(horizontal = 14.dp, vertical = 4.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Sms, null, tint = o.inkMuted, modifier = Modifier.size(13.dp))
            Spacer(Modifier.width(5.dp))
            Text(info.label, style = MaterialTheme.typography.bodySmall, color = o.inkSoft)
        }
        Text(SmsSegments.cost(text, usage), style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
    }
}

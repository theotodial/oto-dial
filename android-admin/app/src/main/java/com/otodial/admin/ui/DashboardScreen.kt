package com.otodial.admin.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.Icon
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.*
import java.time.LocalTime
import java.time.ZonedDateTime
import java.time.format.DateTimeFormatter
import java.util.Locale

val DASH_FILTERS = listOf("24h" to "24h", "7d" to "7 days", "30d" to "30 days", "90d" to "90 days")

fun greeting(hour: Int = LocalTime.now().hour) = when (hour) { in 5..11 -> "Good morning"; in 12..16 -> "Good afternoon"; in 17..21 -> "Good evening"; else -> "Working late" }

data class DashActions(
    val onFilter: (String) -> Unit = {}, val onRefresh: () -> Unit = {}, val onNotifications: () -> Unit = {}, val onSettings: () -> Unit = {},
    val onUrgent: () -> Unit = {}, val onSupport: () -> Unit = {}, val onKyc: () -> Unit = {}, val onSmsApproval: () -> Unit = {},
    val onFailures: () -> Unit = {}, val onUsers: () -> Unit = {}, val onAnalytics: () -> Unit = {}, val onModule: (String) -> Unit = {},
)

@Composable
fun DashboardScreen(
    adminName: String, filter: String, kpis: Loadable<Kpis>, series: Loadable<List<DayPoint>>, attention: Loadable<Attention>,
    a: DashActions, now: ZonedDateTime = ZonedDateTime.now(),
) {
    val p = LocalPalette.current
    val refreshing = (kpis as? Loadable.Ready)?.refreshing == true || (attention as? Loadable.Ready)?.refreshing == true
    val att = attention.value
    AdminPage(
        title = "${greeting(now.hour)}, $adminName",
        subtitle = DateTimeFormatter.ofPattern("EEEE, MMM d", Locale.US).format(now) + "  ·  otodial.com",
        refreshing = refreshing, onRefresh = a.onRefresh,
        actions = {
            HeaderIcon(Icons.Rounded.NotificationsNone, "Notifications", att?.unreadNotifications ?: 0, a.onNotifications)
            HeaderIcon(Icons.Rounded.Tune, "Settings", 0, a.onSettings)
        },
    ) {
        item(key = "filter") { Segmented(DASH_FILTERS, filter, a.onFilter) }
        item(key = "hero") { PulseHero(filter, kpis, series.value, a.onRefresh) }
        item(key = "att_t") { SectionTitle("Needs attention", if ((att?.total ?: 0) > 0) "${att?.total} open" else null, a.onSupport) }
        item(key = "att") { AttentionQueue(attention, a) }
        item(key = "vit_t") { SectionTitle("Vitals", "Analytics", a.onAnalytics) }
        item(key = "vitals") { Vitals(kpis, att, series.value, a) }
        item(key = "trend_t") { SectionTitle("Revenue vs. Telnyx cost") }
        item(key = "trend") {
            Panel {
                when (series) {
                    is Loadable.Loading -> Skeleton(Modifier.fillMaxWidth(), 150.dp)
                    is Loadable.Failed -> Text(series.message, style = Type.small, color = p.text3)
                    is Loadable.Ready -> if (series.data.isEmpty()) Text("No activity in this window yet.", style = Type.small, color = p.text3) else LineChart(
                        listOf(Series("Revenue", series.data.map { it.revenue }, p.chart1, fill = true), Series("Telnyx cost", series.data.map { it.cost }, p.chart2, dashed = true)),
                        series.data.map { Fmt.dayLabel(it.date) }, height = 150.dp, valueFormat = { Fmt.moneyCompact(it) })
                }
            }
        }
        item(key = "jump_t") { SectionTitle("Jump to") }
        item(key = "jump") { QuickJump(a.onModule) }
    }
}

@Composable
private fun PulseHero(filter: String, kpis: Loadable<Kpis>, series: List<DayPoint>?, onRetry: () -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(22.dp)
    Column(Modifier.fillMaxWidth().clip(shape).background(p.hero).padding(18.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Overline("Net profit · " + DASH_FILTERS.firstOrNull { it.first == filter }?.second.orEmpty(), p.heroText2, Modifier.weight(1f))
            Row(Modifier.clip(RoundedCornerShape(20.dp)).background(Color(0x1FFFFFFF)).padding(horizontal = 8.dp, vertical = 3.dp), verticalAlignment = Alignment.CenterVertically) {
                Dot(Color(0xFF34D399), 6.dp); Spacer(Modifier.width(5.dp)); Text("Live", style = Type.smallStrong.copy(fontSize = 11.sp), color = p.heroText)
            }
        }
        Spacer(Modifier.height(8.dp))
        when (kpis) {
            is Loadable.Loading -> { Box(Modifier.width(170.dp).height(34.dp).clip(RoundedCornerShape(8.dp)).background(Color(0x22FFFFFF))); Spacer(Modifier.height(64.dp)) }
            is Loadable.Failed -> {
                Text("Financials unavailable", style = Type.section, color = p.heroText)
                Text(kpis.message, style = Type.small, color = p.heroText2)
                Spacer(Modifier.height(10.dp))
                Text("Retry", style = Type.smallStrong, color = p.heroText, modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(Color(0x26FFFFFF)).clickable(onClick = onRetry).padding(horizontal = 12.dp, vertical = 6.dp))
            }
            is Loadable.Ready -> {
                val k = kpis.data
                Row(verticalAlignment = Alignment.Bottom) {
                    Text(Fmt.money(k.netProfit), style = Type.display, color = p.heroText, modifier = Modifier.weight(1f), maxLines = 1)
                    if (series != null && series.size > 1) Sparkline(series.map { it.profit }, Color(0xFFB4AEFF), Modifier.width(92.dp).height(34.dp))
                }
                Spacer(Modifier.height(14.dp))
                Row(Modifier.fillMaxWidth(), verticalAlignment = Alignment.CenterVertically) {
                    HeroStat("Revenue", Fmt.moneyCompact(k.netRevenue), Modifier.weight(1f))
                    HeroStat("Telnyx cost", Fmt.moneyCompact(k.totalCost), Modifier.weight(1f))
                    Ring(Fmt.fraction(k.margin.coerceAtLeast(0.0), 100.0), Color(0xFF34D399), Color(0x26FFFFFF), Modifier.size(54.dp), stroke = 5.dp) {
                        Text(Fmt.pct(k.margin, 0), style = Type.smallStrong.copy(fontSize = 11.sp), color = p.heroText)
                    }
                    Spacer(Modifier.width(4.dp))
                }
            }
        }
    }
}

@Composable
private fun HeroStat(label: String, value: String, modifier: Modifier) {
    val p = LocalPalette.current
    Column(modifier) {
        Text(label, style = Type.small, color = p.heroText2)
        Text(value, style = Type.section.copy(fontSize = 17.sp), color = p.heroText, maxLines = 1)
    }
}

@Composable
private fun AttentionQueue(attention: Loadable<Attention>, a: DashActions) {
    val p = LocalPalette.current
    Panel(padding = 6.dp) {
        when (attention) {
            is Loadable.Loading -> Column(Modifier.padding(10.dp), verticalArrangement = Arrangement.spacedBy(14.dp)) { repeat(3) { Skeleton(Modifier.fillMaxWidth(), 20.dp) } }
            is Loadable.Failed -> Column(Modifier.padding(10.dp)) { Text(attention.message, style = Type.small, color = p.text3) }
            is Loadable.Ready -> {
                val x = attention.data
                val rows = listOf(
                    QueueItem(Icons.Rounded.PriorityHigh, "Urgent tickets", "Customers flagged as urgent", x.urgentTickets, Tone.Bad, a.onUrgent),
                    QueueItem(Icons.Rounded.SupportAgent, "Support queue", "Open and in progress", x.supportActionable, Tone.Warn, a.onSupport),
                    QueueItem(Icons.Rounded.Badge, "Identity reviews", "KYC submissions pending", x.pendingKyc, Tone.Accent, a.onKyc),
                    QueueItem(Icons.Rounded.MarkChatUnread, "SMS approvals", "Messages held for review", x.smsApproval, Tone.Info, a.onSmsApproval),
                    QueueItem(Icons.Rounded.SyncProblem, "Activation failures", "Paid but not activated", x.activationFailures, Tone.Bad, a.onFailures),
                )
                val open = rows.filter { it.count > 0 }
                if (open.isEmpty()) {
                    Row(Modifier.padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconTile(Icons.Rounded.TaskAlt, Tone.Good)
                        Spacer(Modifier.width(12.dp))
                        Column { Text("All clear", style = Type.bodyStrong, color = p.text); Text("Nothing is waiting on you right now.", style = Type.small, color = p.text3) }
                    }
                } else open.forEachIndexed { i, r ->
                    if (i > 0) Hairline(Modifier.padding(horizontal = 12.dp))
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(12.dp)).clickable(onClick = r.onClick).padding(horizontal = 10.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
                        IconTile(r.icon, r.tone)
                        Spacer(Modifier.width(12.dp))
                        Column(Modifier.weight(1f)) {
                            Text(r.title, style = Type.bodyStrong, color = p.text)
                            Text(r.sub, style = Type.small, color = p.text3)
                        }
                        val (fg, bg) = toneColors(r.tone)
                        Text(Fmt.compact(r.count.toDouble()), style = Type.bodyStrong, color = fg, modifier = Modifier.clip(RoundedCornerShape(8.dp)).background(bg).padding(horizontal = 10.dp, vertical = 4.dp))
                    }
                }
            }
        }
    }
}

private data class QueueItem(val icon: ImageVector, val title: String, val sub: String, val count: Int, val tone: Tone, val onClick: () -> Unit)

@Composable
private fun Vitals(kpis: Loadable<Kpis>, att: Attention?, series: List<DayPoint>?, a: DashActions) {
    val k = kpis.value
    val loading = kpis is Loadable.Loading
    fun v(s: () -> String) = if (k == null) (if (loading) "···" else "—") else s()
    Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
        TileRow {
            KpiTile("Active subscriptions", v { Fmt.int(k!!.subsActive) }, Modifier.weight(1f), sub = k?.let { "${Fmt.int(it.subsTotal)} total · ${it.subsCancelled} cancelled" }, icon = Icons.Rounded.WorkspacePremium, tone = Tone.Good, onClick = a.onUsers)
            KpiTile("Customers", if (att != null && att.totalUsers > 0) Fmt.compact(att.totalUsers.toDouble()) else if (att == null) "···" else "—", Modifier.weight(1f),
                sub = att?.let { if (it.newSignups > 0) "+${it.newSignups} new sign-ups" else "No unseen sign-ups" }, subTone = if ((att?.newSignups ?: 0) > 0) Tone.Good else Tone.Neutral,
                icon = Icons.Rounded.Group, tone = Tone.Accent, onClick = a.onUsers)
        }
        TileRow {
            KpiTile("Calls", v { Fmt.compact(k!!.totalCalls.toDouble()) }, Modifier.weight(1f), sub = k?.let { "${Fmt.pct(it.callSuccessRate, 0)} connected · ${Fmt.compact(it.failedCalls.toDouble())} failed" },
                icon = Icons.Rounded.Call, tone = Tone.Info, spark = series?.map { it.calls.toDouble() }, onClick = { a.onModule("calls") })
            KpiTile("Talk time", v { Fmt.compact(k!!.callMinutes) + " min" }, Modifier.weight(1f), sub = k?.let { "ASR ${Fmt.pct(it.asr, 0)} · avg ${Fmt.duration(it.avgAnsweredSec)}" },
                icon = Icons.Rounded.Timer, tone = Tone.Accent, spark = series?.map { it.minutes })
        }
        TileRow {
            KpiTile("SMS", v { Fmt.compact(k!!.totalSms.toDouble()) }, Modifier.weight(1f), sub = k?.let { "${Fmt.compact(it.smsSent.toDouble())} out · ${it.failedSms} failed" }, subTone = if ((k?.failedSms ?: 0) > 0) Tone.Warn else Tone.Neutral,
                icon = Icons.Rounded.Sms, tone = Tone.Warn, spark = series?.map { it.sms.toDouble() }, onClick = { a.onModule("sms") })
            KpiTile("Live now", if (att == null) "···" else Fmt.int(att.activeCalls), Modifier.weight(1f), sub = k?.let { "${Fmt.int(it.activeNumbers)} active numbers" } ?: "Active calls",
                icon = Icons.Rounded.GraphicEq, tone = Tone.Good, onClick = { a.onModule("live_activity") })
        }
    }
}

@Composable
private fun QuickJump(onModule: (String) -> Unit) {
    val p = LocalPalette.current
    val items = listOf(
        Triple("live_activity", "Live activity", Icons.Rounded.Sensors), Triple("calls", "Calls", Icons.Rounded.Call), Triple("numbers", "Numbers", Icons.Rounded.Dialpad),
        Triple("stripe", "Stripe", Icons.Rounded.CreditCard), Triple("system_health", "Health", Icons.Rounded.MonitorHeart), Triple("telnyx", "Telnyx", Icons.Rounded.CellTower),
    )
    Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
        items.forEach { (key, label, icon) ->
            Column(
                Modifier.width(92.dp).clip(RoundedCornerShape(16.dp)).background(p.surface).border(1.dp, p.line, RoundedCornerShape(16.dp)).clickable { onModule(key) }.padding(vertical = 14.dp),
                horizontalAlignment = Alignment.CenterHorizontally,
            ) {
                IconTile(icon, Tone.Accent, 36.dp)
                Spacer(Modifier.height(8.dp))
                Text(label, style = Type.smallStrong, color = p.text2, maxLines = 1, overflow = TextOverflow.Ellipsis)
            }
        }
    }
}

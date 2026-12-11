package com.otodial.admin.ui

import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.foundation.layout.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.Switch
import androidx.compose.material3.SwitchDefaults
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.*

val ANA_FILTERS = listOf("24h" to "24h", "7d" to "7D", "30d" to "30D", "90d" to "90D", "all" to "All")

data class AnaActions(val onFilter: (String) -> Unit = {}, val onLive: (Boolean) -> Unit = {}, val onRefresh: () -> Unit = {}, val onModule: (String) -> Unit = {})

@Composable
fun AnalyticsScreen(filter: String, live: Boolean, kpis: Loadable<Kpis>, series: Loadable<List<DayPoint>>, web: Loadable<WebTraffic?>, a: AnaActions) {
    val p = LocalPalette.current
    val refreshing = (kpis as? Loadable.Ready)?.refreshing == true || (series as? Loadable.Ready)?.refreshing == true
    AdminPage(title = "Analytics", subtitle = "Revenue, usage and unit economics", refreshing = refreshing, onRefresh = a.onRefresh) {
        item(key = "f") { Segmented(ANA_FILTERS, filter, a.onFilter) }
        item(key = "live") {
            Panel(padding = 12.dp) {
                Row(verticalAlignment = Alignment.CenterVertically) {
                    IconTile(Icons.Rounded.CellTower, Tone.Info, 32.dp)
                    Spacer(Modifier.width(12.dp))
                    Column(Modifier.weight(1f)) {
                        Text("Live Telnyx billing", style = Type.bodyStrong, color = p.text)
                        Text(if (live) "Pulling invoiced costs from Telnyx (slower)" else "Using recorded call & SMS costs (fast)", style = Type.small, color = p.text3)
                    }
                    Switch(live, a.onLive, colors = SwitchDefaults.colors(checkedTrackColor = p.accent, checkedThumbColor = p.onAccent))
                }
            }
        }
        loadable(kpis, a.onRefresh, tiles = true, rows = 2) { k ->
            item(key = "sum") {
                Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
                    TileRow {
                        KpiTile("Gross revenue", Fmt.moneyCompact(k.grossRevenue), Modifier.weight(1f), sub = "${Fmt.int(k.invoices)} invoices", icon = Icons.Rounded.Payments, tone = Tone.Accent)
                        KpiTile("Net revenue", Fmt.moneyCompact(k.netRevenue), Modifier.weight(1f), sub = "after fees & refunds", icon = Icons.Rounded.AccountBalanceWallet, tone = Tone.Good)
                    }
                    TileRow {
                        KpiTile("Telnyx cost", Fmt.moneyCompact(k.totalCost), Modifier.weight(1f), sub = "${Fmt.money(k.costPerMinute, 4)}/min", icon = Icons.Rounded.CellTower, tone = Tone.Warn)
                        KpiTile("Net profit", Fmt.moneyCompact(k.netProfit), Modifier.weight(1f), sub = "${Fmt.pct(k.margin)} margin", subTone = if (k.netProfit >= 0) Tone.Good else Tone.Bad,
                            icon = Icons.AutoMirrored.Rounded.TrendingUp, tone = if (k.netProfit >= 0) Tone.Good else Tone.Bad)
                    }
                }
            }
        }
        item(key = "rev_t") { SectionTitle("Revenue, cost & profit") }
        item(key = "rev") {
            ChartPanel(series) { d ->
                LineChart(listOf(
                    Series("Revenue", d.map { it.revenue }, p.chart1, fill = true),
                    Series("Cost", d.map { it.cost }, p.chart2, dashed = true),
                    Series("Profit", d.map { it.profit.coerceAtLeast(0.0) }, p.chart3),
                ), d.map { Fmt.dayLabel(it.date) }, valueFormat = { Fmt.moneyCompact(it) })
            }
        }
        item(key = "calls_t") { SectionTitle("Call volume") }
        item(key = "calls") {
            ChartPanel(series) { d ->
                BarChart(d.map { it.calls.toDouble() }, d.map { Fmt.dayLabel(it.date) }, p.chart1, overlay = d.map { it.failedCalls.toDouble() }, overlayColor = p.chart4,
                    legend = listOf("Calls" to p.chart1, "Failed" to p.chart4))
            }
        }
        item(key = "sms_t") { SectionTitle("SMS volume") }
        item(key = "sms") {
            ChartPanel(series) { d ->
                BarChart(d.map { it.sms.toDouble() }, d.map { Fmt.dayLabel(it.date) }, p.chart2, overlay = d.map { it.failedSms.toDouble() }, overlayColor = p.chart4,
                    legend = listOf("Messages" to p.chart2, "Failed" to p.chart4))
            }
        }
        kpis.value?.let { k ->
            item(key = "cost_t") { SectionTitle("Where the money goes") }
            item(key = "cost") {
                Panel {
                    ShareBar(listOf(
                        Triple("Voice (Telnyx)", k.telnyxCall, p.chart1), Triple("SMS (Telnyx)", k.telnyxSms, p.chart2),
                        Triple("Phone numbers", k.telnyxNumbers, p.chart3), Triple("Stripe fees", k.stripeFees, p.chart4),
                    ), { Fmt.money(it) })
                }
            }
            item(key = "unit_t") { SectionTitle("Unit economics") }
            item(key = "unit") {
                Panel {
                    KeyValue("Revenue / user", Fmt.money(k.revenuePerUser))
                    KeyValue("Cost / minute", Fmt.money(k.costPerMinute, 4))
                    KeyValue("Answer-seizure ratio", Fmt.pct(k.asr))
                    KeyValue("Avg answered call", Fmt.duration(k.avgAnsweredSec))
                    KeyValue("Subscription revenue", Fmt.money(k.subscriptionRevenue))
                    KeyValue("Add-on revenue", Fmt.money(k.addonRevenue))
                    KeyValue("Refunds", Fmt.money(k.refunds), if (k.refunds > 0) p.bad else p.text)
                    KeyValue("Credits consumed", "${Fmt.compact(k.creditsConsumed)} of ${Fmt.compact(k.creditsGranted)}")
                }
            }
            item(key = "subs_t") { SectionTitle("Subscriptions") }
            item(key = "subs") {
                Panel {
                    ShareBar(listOf(
                        Triple("Active", k.subsActive.toDouble(), p.good), Triple("Suspended", k.subsSuspended.toDouble(), p.warn),
                        Triple("Cancelled", k.subsCancelled.toDouble(), p.bad),
                        Triple("Other", (k.subsTotal - k.subsActive - k.subsSuspended - k.subsCancelled).coerceAtLeast(0).toDouble(), p.text3),
                    ), { Fmt.int(it) })
                }
            }
            if (k.highRiskUsers > 0 || k.negativeBalanceUsers > 0) {
                item(key = "risk") {
                    Panel(onClick = { a.onModule("profit") }) {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            IconTile(Icons.Rounded.GppMaybe, Tone.Bad)
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text("Telecom risk", style = Type.bodyStrong, color = p.text)
                                Text("${k.highRiskUsers} high-risk ${if (k.highRiskUsers == 1) "caller" else "callers"} · ${k.negativeBalanceUsers} negative ${if (k.negativeBalanceUsers == 1) "balance" else "balances"}", style = Type.small, color = p.text2)
                            }
                        }
                    }
                }
            }
        }
        item(key = "web_t") { SectionTitle("Website traffic") }
        item(key = "web") {
            Panel {
                when (web) {
                    is Loadable.Loading -> Skeleton(Modifier.fillMaxWidth(), 60.dp)
                    is Loadable.Failed -> Text(web.message, style = Type.small, color = p.text3)
                    is Loadable.Ready -> {
                        val w = web.data
                        if (w == null) Text("No website analytics recorded for this window.", style = Type.small, color = p.text3) else {
                            Row { MiniStat("Visitors", Fmt.compact(w.visitors), Modifier.weight(1f)); MiniStat("Sessions", Fmt.compact(w.sessions), Modifier.weight(1f)); MiniStat("Page views", Fmt.compact(w.pageviews), Modifier.weight(1f)) }
                            Spacer(Modifier.height(12.dp)); Hairline(); Spacer(Modifier.height(12.dp))
                            Row { MiniStat("Sign-ups", Fmt.compact(w.signups), Modifier.weight(1f)); MiniStat("Conversion", Fmt.pct(w.conversion), Modifier.weight(1f)); Spacer(Modifier.weight(1f)) }
                        }
                    }
                }
            }
        }
        item(key = "deep_t") { SectionTitle("Deep dives") }
        item(key = "deep") {
            Panel(padding = 6.dp) {
                listOf(
                    Triple("stripe", "Stripe revenue", Icons.Rounded.CreditCard), Triple("billing", "Billing reconciliation", Icons.Rounded.Balance),
                    Triple("profit", "Profit & risk tools", Icons.Rounded.QueryStats), Triple("telnyx", "Telnyx usage", Icons.Rounded.CellTower),
                    Triple("web_analytics", "Website analytics (full)", Icons.Rounded.Language),
                ).forEachIndexed { i, (key, label, icon) ->
                    if (i > 0) Hairline(Modifier.padding(horizontal = 10.dp))
                    ListRow(label, leading = { IconTile(icon, Tone.Accent, 32.dp) }, onClick = { a.onModule(key) }, modifier = Modifier.padding(horizontal = 8.dp))
                }
            }
        }
    }
}

@Composable
fun MiniStat(label: String, value: String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Column(modifier) {
        Text(label, style = Type.small, color = p.text3)
        Text(value, style = Type.section.copy(fontSize = 17.sp), color = p.text)
    }
}


@Composable
private fun ChartPanel(series: Loadable<List<DayPoint>>, content: @Composable (List<DayPoint>) -> Unit) {
    val p = LocalPalette.current
    Panel {
        when (series) {
            is Loadable.Loading -> Skeleton(Modifier.fillMaxWidth(), 160.dp)
            is Loadable.Failed -> Text(series.message, style = Type.small, color = p.text3)
            is Loadable.Ready -> if (series.data.isEmpty()) Text("No activity recorded in this window.", style = Type.small, color = p.text3) else content(series.data)
        }
    }
}

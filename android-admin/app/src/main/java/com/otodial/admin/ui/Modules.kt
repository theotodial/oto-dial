package com.otodial.admin.ui

import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.ui.graphics.vector.ImageVector

/**
 * Every module of the web admin panel (frontend AdminSidebar + AppShell /adminbobby routes), mapped to a native screen.
 * [webPath] is the matching web route, opened in the in-app authenticated console for editors that need a desktop-size canvas.
 */
data class ModuleDef(val key: String, val title: String, val subtitle: String, val group: String, val icon: ImageVector, val webPath: String, val tone: Tone = Tone.Accent)

val MODULES = listOf(
    ModuleDef("live_activity", "Live activity", "Real-time calls, SMS and sign-ups", "Operations", Icons.Rounded.Sensors, "/adminbobby/live-activity", Tone.Good),
    ModuleDef("calls", "Call logs", "Every call with duration, cost and hang-up cause", "Operations", Icons.Rounded.Call, "/adminbobby/calls", Tone.Info),
    ModuleDef("sms", "SMS logs", "Delivery status, carrier errors and cost", "Operations", Icons.Rounded.Sms, "/adminbobby/sms", Tone.Warn),
    ModuleDef("sms_approval", "SMS approval", "Messages held for moderation", "Operations", Icons.AutoMirrored.Rounded.FactCheck, "/adminbobby/sms-approval", Tone.Warn),
    ModuleDef("numbers", "Phone numbers", "Inventory, owners and monthly cost", "Operations", Icons.Rounded.Dialpad, "/adminbobby/numbers", Tone.Info),
    ModuleDef("notifications", "Notifications", "Sign-ups, payments and system alerts", "Operations", Icons.Rounded.NotificationsActive, "/adminbobby/notifications", Tone.Accent),

    ModuleDef("stripe", "Stripe", "Revenue report, payments and paid users", "Revenue", Icons.Rounded.CreditCard, "/adminbobby/stripe", Tone.Accent),
    ModuleDef("activation", "Activation failures", "Paid customers whose plan didn't activate", "Revenue", Icons.Rounded.SyncProblem, "/adminbobby/dashboard", Tone.Bad),
    ModuleDef("billing", "Billing reconciliation", "Wallet vs. ledger drift per customer", "Revenue", Icons.Rounded.Balance, "/adminbobby/analytics/billing-reconciliation", Tone.Accent),
    ModuleDef("profit", "Profit & risk tools", "Margins, abusive callers, risk overrides", "Revenue", Icons.Rounded.QueryStats, "/adminbobby/analytics/profitability-tools", Tone.Good),

    ModuleDef("system_health", "System health", "Runtime, queues, webhooks and security", "Platform", Icons.Rounded.MonitorHeart, "/adminbobby/system-health", Tone.Good),
    ModuleDef("launch_health", "Launch health", "Live billing health checks", "Platform", Icons.Rounded.RocketLaunch, "/adminbobby/launch-health", Tone.Accent),
    ModuleDef("telnyx", "Telnyx", "Carrier usage and cost sync", "Platform", Icons.Rounded.CellTower, "/adminbobby/telnyx", Tone.Info),
    ModuleDef("oto_agents", "OTO Agents", "AI agents, tasks and approvals", "Platform", Icons.Rounded.SmartToy, "/adminbobby/oto-agents", Tone.Accent),

    ModuleDef("web_analytics", "Website analytics", "Visitors, sessions and conversions", "Growth", Icons.Rounded.Language, "/adminbobby/analytics", Tone.Info),
    ModuleDef("affiliates", "Affiliates", "Partner approvals and referrals", "Growth", Icons.Rounded.Handshake, "/adminbobby/affiliates", Tone.Good),
    ModuleDef("blog", "Blog", "Posts, drafts and publishing", "Growth", Icons.AutoMirrored.Rounded.Article, "/adminbobby/blog", Tone.Warn),

    ModuleDef("site_builder", "Site builder", "Homepage sections and content", "Website", Icons.Rounded.Dashboard, "/adminbobby/site/builder", Tone.Accent),
    ModuleDef("site_seo", "SEO", "Meta tags, sitemap and 404 log", "Website", Icons.Rounded.TravelExplore, "/adminbobby/site/seo", Tone.Info),
    ModuleDef("site_environment", "Environment", "Server configuration (primary admin)", "Website", Icons.Rounded.Key, "/adminbobby/site/environment", Tone.Bad),

    ModuleDef("team", "Admin team", "Team members and access areas", "Team", Icons.Rounded.AdminPanelSettings, "/adminbobby/team", Tone.Accent),
)

val MODULE_GROUPS = listOf("Operations", "Revenue", "Platform", "Growth", "Website", "Team")

fun moduleOf(key: String) = MODULES.firstOrNull { it.key == key }

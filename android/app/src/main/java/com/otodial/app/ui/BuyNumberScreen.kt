package com.otodial.app.ui

import androidx.compose.animation.AnimatedContent
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import com.otodial.app.data.*
import kotlinx.coroutines.launch

/**
 * Native "Get a number": search the provider inventory by area code, city/state or digits (GET /api/numbers/search),
 * confirm, buy (POST /api/numbers/purchase). Replaces the old browser redirect to otodial.com/buy-number.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun BuyNumberScreen(
    countries: List<NumberCountry>, hasPlan: Boolean,
    onSearch: suspend (query: String, country: String) -> NumberSearchResult,
    onBuy: suspend (AvailableNumber) -> String?,
    onBack: () -> Unit, onPlans: () -> Unit, onDone: (String) -> Unit,
    initialQuery: String = "", initialResult: NumberSearchResult? = null, initialBought: String? = null, initialConfirm: AvailableNumber? = null,
    usage: DialerUsage? = LocalDialerUsage.current,
    onBuyExtra: (suspend (AvailableNumber) -> String?)? = null,
    onWallet: () -> Unit = {},
    lastBuyError: () -> String? = { null },
) {
    val o = Oto.c
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    var country by remember { mutableStateOf("US") }
    var query by remember { mutableStateOf(initialQuery) }
    var result by remember { mutableStateOf(initialResult) }
    var searching by remember { mutableStateOf(false) }
    var confirm by remember { mutableStateOf(initialConfirm) }
    var buying by remember { mutableStateOf(false) }
    var buyError by remember { mutableStateOf<String?>(null) }
    var bought by remember { mutableStateOf(initialBought) }
    var forcedExtra by remember { mutableStateOf<String?>(null) }
    var needsWallet by remember { mutableStateOf(false) }
    val extra = usage?.extraNumberNext == true || (confirm != null && forcedExtra == confirm?.phone)
    val extraCost = DialerParse.usd(usage?.extraNumberPrice ?: 3.99)
    val suggestions = remember(query) { if (query.length >= 2 && query.none { it.isDigit() }) AreaCodes.suggest(query, 8) else emptyList() }

    fun search(q: String = query) {
        focus.clearFocus(); searching = true
        scope.launch { result = onSearch(q, country); searching = false }
    }
    LaunchedEffect(Unit) { if (initialResult == null && hasPlan) search("") }

    bought?.let { num ->
        Column(Modifier.fillMaxSize().background(o.bg).systemBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
            HaloIcon(Icons.Rounded.Check, 88.dp, success = true)
            Spacer(Modifier.height(24.dp))
            Text("It's yours!", style = MaterialTheme.typography.headlineMedium, color = o.ink)
            Spacer(Modifier.height(8.dp))
            Text(Phone.pretty(num), style = MaterialTheme.typography.headlineSmall, color = o.brand)
            Spacer(Modifier.height(10.dp))
            Text("Your new number is connected. Calls and texts you make from Otodial will show this caller ID.", style = MaterialTheme.typography.bodyLarge,
                color = o.inkSoft, textAlign = TextAlign.Center)
            Spacer(Modifier.height(30.dp))
            PrimaryButton("Start calling", { onDone(num) }, icon = Icons.Rounded.Call)
        }
        return
    }

    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Get a number", onBack, subtitle = "Local and toll-free numbers")
        if (!hasPlan) {
            Column(Modifier.fillMaxSize().padding(16.dp)) {
                Banner("A plan includes your phone number. Choose a plan first, then come back to pick the number you like.", Tone.INFO, Icons.Rounded.Info, title = "Choose a plan first")
                Spacer(Modifier.height(16.dp))
                PrimaryButton("See plans", onPlans, icon = Icons.Rounded.WorkspacePremium)
            }
            return@Column
        }
        Column(Modifier.padding(horizontal = 16.dp)) {
            if (countries.count { it.enabled } > 1) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(bottom = 10.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    countries.filter { it.enabled }.forEach { c ->
                        val sel = c.code == country
                        Row(Modifier.clip(RoundedCornerShape(50)).background(if (sel) o.brand else o.card).border(1.dp, if (sel) o.brand else o.stroke, RoundedCornerShape(50))
                            .clickable { country = c.code; search() }.padding(horizontal = 12.dp, vertical = 7.dp)) {
                            Text(Countries.byIso(c.code)?.flag.orEmpty() + " " + c.name, style = MaterialTheme.typography.labelLarge, color = if (sel) o.onBrand else o.ink)
                        }
                    }
                }
            }
            if (extra) {
                Banner("Your plan includes 1 number. Each extra number costs $extraCost/mo, billed from your prepaid wallet. Wallet balance: " + DialerParse.usd(usage?.walletUsd ?: 0.0) + ".", Tone.INFO, Icons.Rounded.Info)
                Spacer(Modifier.height(10.dp))
            }
            OtoField(query, { query = it }, "Area code, city or state", placeholder = "e.g. 212, Austin or TX", leading = Icons.Rounded.Search,
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search), keyboardActions = KeyboardActions(onSearch = { search() }))
            if (suggestions.isNotEmpty()) {
                Row(Modifier.horizontalScroll(rememberScrollState()).padding(top = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    suggestions.forEach { e ->
                        Pill(e.code + " · " + e.city + ", " + e.state, o.brand, o.brandSoft, Modifier.clickable { query = e.code; search(e.code) })
                    }
                }
            }
            Spacer(Modifier.height(10.dp))
            PrimaryButton("Search numbers", { search() }, loading = searching, icon = Icons.Rounded.Search)
        }
        val r = result
        when {
            searching && r == null -> Loading(Modifier.padding(top = 40.dp))
            r == null -> {}
            r.needsPlan -> Column(Modifier.padding(16.dp)) { Banner(r.message ?: "Choose a plan to get a number.", Tone.INFO, title = "Plan required"); Spacer(Modifier.height(12.dp)); PrimaryButton("See plans", onPlans) }
            r.limitReached -> Column(Modifier.padding(16.dp)) { Banner(r.message ?: "Your plan's number limit is reached.", Tone.WARN, title = "Number limit reached"); Spacer(Modifier.height(12.dp)); SecondaryButton("Upgrade plan", onPlans) }
            r.comingSoon -> Box(Modifier.padding(16.dp)) { Banner("Numbers in this country aren't available. Try another country.", Tone.INFO) }
            r.error != null -> Box(Modifier.padding(16.dp)) { Banner(r.error, Tone.DANGER, action = { TextButton({ search() }) { Text("Retry", color = o.danger) } }) }
            r.numbers.isEmpty() -> EmptyState(Icons.Rounded.SearchOff, "No numbers found", "Try a nearby area code or search by state.", Modifier.padding(top = 24.dp))
            else -> LazyColumn(Modifier.fillMaxSize(), contentPadding = PaddingValues(16.dp)) {
                item { SectionLabel(r.numbers.size.toString() + " available", Modifier.padding(top = 0.dp)) }
                items(r.numbers, key = { it.phone }) { n ->
                    OtoCard(Modifier.padding(bottom = 10.dp), onClick = { buyError = null; needsWallet = false; confirm = n }) {
                        Row(Modifier.padding(horizontal = 14.dp, vertical = 14.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(42.dp).clip(Squircle).background(o.brandSoft), contentAlignment = Alignment.Center) {
                                Text(n.areaCode, style = MaterialTheme.typography.labelLarge, color = o.brand)
                            }
                            Spacer(Modifier.width(12.dp))
                            Column(Modifier.weight(1f)) {
                                Text(Phone.pretty(n.phone), style = MaterialTheme.typography.titleMedium, color = o.ink)
                                Text(listOf(n.locality.ifBlank { AreaCodes.lookup(n.areaCode)?.let { it.city + ", " + it.state } ?: "" }, n.typeLabel).filter { it.isNotBlank() }.joinToString(" · "),
                                    style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
                            }
                            Row(horizontalArrangement = Arrangement.spacedBy(4.dp)) {
                                if (n.voice) Icon(Icons.Rounded.Call, "Voice", tint = o.inkSoft, modifier = Modifier.size(16.dp))
                                if (n.sms) Icon(Icons.Rounded.Sms, "SMS", tint = o.inkSoft, modifier = Modifier.size(16.dp))
                            }
                        }
                    }
                }
                item { Text(if (extra) "Extra number: " + extraCost + "/mo from your prepaid wallet. Release the number anytime to stop renewals." else "Included with your plan. Numbers stay on your account while your plan is active.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, modifier = Modifier.padding(8.dp)) }
            }
        }
    }

    confirm?.let { n ->
        ModalBottomSheet(onDismissRequest = { if (!buying) confirm = null }, containerColor = o.card, sheetState = rememberModalBottomSheetState(skipPartiallyExpanded = true)) {
            Column(Modifier.fillMaxWidth().padding(horizontal = 22.dp).padding(bottom = 28.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.size(58.dp).clip(Squircle).background(Brand.gradient), contentAlignment = Alignment.Center) {
                    Icon(Icons.Rounded.Dialpad, null, tint = o.onBrand, modifier = Modifier.size(28.dp))
                }
                Spacer(Modifier.height(14.dp))
                Text(Phone.pretty(n.phone), style = MaterialTheme.typography.headlineSmall, color = o.ink)
                Text(listOf(n.locality, n.typeLabel).filter { it.isNotBlank() }.joinToString(" · "), style = MaterialTheme.typography.bodyMedium, color = o.inkMuted)
                Spacer(Modifier.height(16.dp))
                OtoCard {
                    ListRow(Icons.Rounded.Call, "Voice calls", if (n.voice) "Supported" else "Not supported")
                    OtoDivider(64.dp)
                    ListRow(Icons.Rounded.Sms, "Text messages", if (n.sms) "Supported" else "Not supported")
                    OtoDivider(64.dp)
                    ListRow(Icons.Rounded.Payments, "Cost", if (extra) extraCost + "/mo · prepaid wallet" else "Included with your plan")
                }
                if (extra) {
                    Spacer(Modifier.height(10.dp))
                    Text(extraCost + " will be taken from your wallet now and every month. Wallet balance: " + DialerParse.usd(usage?.walletUsd ?: 0.0) + ".",
                        style = MaterialTheme.typography.bodySmall, color = o.inkMuted, textAlign = TextAlign.Center)
                }
                buyError?.let { Spacer(Modifier.height(12.dp)); Banner(it, Tone.DANGER) }
                Spacer(Modifier.height(18.dp))
                val insufficient = needsWallet || (extra && usage != null && usage.walletUsd + 0.0001 < usage.extraNumberPrice)
                if (usage?.teamMember == true) Banner("Only the account owner can buy numbers.", Tone.INFO)
                else if (insufficient) PrimaryButton("Top up wallet", { confirm = null; onWallet() }, icon = Icons.Rounded.AccountBalanceWallet)
                else PrimaryButton(if (extra) "Buy extra number · " + extraCost + "/mo" else "Get this number", {
                    if (!buying) {
                        buying = true; buyError = null
                        val agreed = extra
                        scope.launch {
                            val err = if (agreed && onBuyExtra != null) onBuyExtra(n) else onBuy(n)
                            buying = false
                            if (err == null) { confirm = null; bought = n.phone }
                            else {
                                buyError = err
                                when (lastBuyError()) {
                                    "EXTRA_NUMBER_CONFIRM" -> forcedExtra = n.phone
                                    "INSUFFICIENT_WALLET", "EXTRA_NUMBER_PAST_DUE" -> needsWallet = true
                                }
                            }
                        }
                    }
                }, loading = buying, icon = Icons.Rounded.Check)
                Spacer(Modifier.height(8.dp))
                TextButton({ confirm = null }, enabled = !buying) { Text("Keep looking", color = o.inkSoft) }
            }
        }
    }
}

package com.otodial.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.os.Build
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.interaction.MutableInteractionSource
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.shadow
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.core.content.ContextCompat
import com.otodial.app.BuildConfig
import com.otodial.app.CallAudio
import com.otodial.app.CallService
import com.otodial.app.Prefs
import com.otodial.app.telecom.TelecomBridge
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.DemoData
import com.otodial.app.data.Phone
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import kotlinx.coroutines.delay

/** Lets the activity tint system-bar icons light while the (always-dark) call surface is on screen. */
object CallSurface { var visible by mutableStateOf(false) }

/** Dock destinations. The dial orb in the middle is not a tab: it opens the full-screen dialer. */
enum class Tab(val label: String, val icon: ImageVector) {
    ACTIVITY("Activity", Icons.Rounded.GraphicEq),
    PEOPLE("People", Icons.Rounded.Diversity3),
    INBOX("Inbox", Icons.AutoMirrored.Rounded.Chat),
    ME("Me", Icons.Rounded.Face),
}

sealed class Route {
    data object Home : Route()
    data class Dialer(val prefill: String?) : Route()
    data class Contact(val number: String) : Route()
    data class Thread(val phone: String?, val threadId: String? = null) : Route()
}

sealed class AuthRoute { data object Welcome : AuthRoute(); data object Login : AuthRoute(); data object Signup : AuthRoute() }

/** External navigation requests (notification actions, tel: links, shortcuts). */
data class NavRequest(val tab: Tab? = null, val dial: String? = null, val autoCall: Boolean = false, val text: String? = null,
                      val showCall: Boolean = false, val openDialer: Boolean = false, val nonce: Long = System.nanoTime())

@Composable
fun AppRoot(vm: AppViewModel, nav: NavRequest?, locked: Boolean, onUnlock: () -> Unit, themeMode: String, onThemeMode: (String) -> Unit, onGoogle: () -> Unit) {
    val ctx = LocalContext.current
    val o = Oto.c
    val loggedIn by vm.loggedIn.collectAsState()
    var onboarded by remember { mutableStateOf(Prefs.onboarded(ctx) || vm.demo) }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(Unit) { vm.toast.collect { snackbar.showSnackbar(it) } }
    LaunchedEffect(Unit) { Engine.messages.collect { snackbar.showSnackbar(it) } }

    Box(Modifier.fillMaxSize().background(o.bg)) {
        AnimatedContent(targetState = when { locked -> 0; !loggedIn -> 1; !onboarded -> 2; else -> 3 },
            transitionSpec = { fadeIn(tween(350)) togetherWith fadeOut(tween(200)) }, label = "root") { stage ->
            when (stage) {
                0 -> LockScreen(onUnlock)
                1 -> AuthFlow(vm, onGoogle)
                2 -> OnboardingFlow { Prefs.setOnboarded(ctx, true); onboarded = true }
                else -> MainShell(vm, nav, themeMode, onThemeMode, onGoogle)
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 104.dp)) {
            Snackbar(it, shape = RoundedCornerShape(18.dp), containerColor = o.ink, contentColor = o.bg)
        }
    }
}

@Composable
private fun AuthFlow(vm: AppViewModel, onGoogle: () -> Unit) {
    var route by remember { mutableStateOf<AuthRoute>(AuthRoute.Welcome) }
    val googleBusy by vm.googleBusy.collectAsState()
    val authError by vm.authError.collectAsState()
    BackHandler(route != AuthRoute.Welcome) { route = AuthRoute.Welcome }
    AnimatedContent(route, transitionSpec = {
        if (targetState == AuthRoute.Welcome) (slideInHorizontally { -it / 4 } + fadeIn()) togetherWith (slideOutHorizontally { it / 3 } + fadeOut())
        else (slideInHorizontally { it / 3 } + fadeIn()) togetherWith (slideOutHorizontally { -it / 4 } + fadeOut())
    }, label = "auth") { r ->
        when (r) {
            AuthRoute.Welcome -> WelcomeScreen(onGoogle = onGoogle, onLogin = { vm.clearAuthError(); route = AuthRoute.Login }, onSignup = { vm.clearAuthError(); route = AuthRoute.Signup }, googleLoading = googleBusy)
            AuthRoute.Login -> AuthFormScreen(false, { _, e, p -> vm.login(e, p) }, onGoogle, googleBusy, authError, onBack = { route = AuthRoute.Welcome }, onSwitch = { route = AuthRoute.Signup })
            AuthRoute.Signup -> AuthFormScreen(true, { n, e, p -> vm.signup(n, e, p) }, onGoogle, googleBusy, authError, onBack = { route = AuthRoute.Welcome }, onSwitch = { route = AuthRoute.Login })
        }
    }
    // Errors from the Google flow that happen while on Welcome are surfaced as a toast.
    LaunchedEffect(authError, route) { if (authError != null && route == AuthRoute.Welcome) { vm.emitToast(authError!!); vm.clearAuthError() } }
}

@Composable
private fun OnboardingFlow(onDone: () -> Unit) {
    val ctx = LocalContext.current
    var perms by remember { mutableStateOf(readPerms(ctx)) }
    val multi = rememberLauncherForActivityResult(ActivityResultContracts.RequestMultiplePermissions()) { perms = readPerms(ctx) }
    val single = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms = readPerms(ctx) }
    LifecycleResume { perms = readPerms(ctx) }
    OnboardingScreen(listOf(
        OnboardItem(Icons.Rounded.Mic, "Microphone", "So callers can hear you", perms.mic) { single.launch(Manifest.permission.RECORD_AUDIO) },
        OnboardItem(Icons.Rounded.NotificationsActive, "Notifications", "Ring for incoming calls and texts", perms.notifications) {
            if (Build.VERSION.SDK_INT >= 33) multi.launch(arrayOf(Manifest.permission.POST_NOTIFICATIONS)) else ctx.openAppSettings()
        },
        OnboardItem(Icons.Rounded.Fullscreen, "Lock-screen calls", "Answer calls even when your phone is locked", perms.fullScreen) { ctx.openFullScreenSettings() },
        OnboardItem(Icons.Rounded.BatteryChargingFull, "Unrestricted battery", "Stops Android delaying your calls", perms.battery) { ctx.requestIgnoreBattery() },
        OnboardItem(Icons.Rounded.Contacts, "Contacts (optional)", "Show names on calls and texts", perms.contacts) { single.launch(Manifest.permission.READ_CONTACTS) },
    ), onDone)
}

@Composable
fun LifecycleResume(block: () -> Unit) {
    val owner = androidx.lifecycle.compose.LocalLifecycleOwner.current
    DisposableEffect(owner) {
        val obs = androidx.lifecycle.LifecycleEventObserver { _, e -> if (e == androidx.lifecycle.Lifecycle.Event.ON_RESUME) block() }
        owner.lifecycle.addObserver(obs)
        onDispose { owner.lifecycle.removeObserver(obs) }
    }
}

@Composable
private fun MainShell(vm: AppViewModel, nav: NavRequest?, themeMode: String, onThemeMode: (String) -> Unit, onGoogle: () -> Unit) {
    val ctx = LocalContext.current
    val o = Oto.c
    var tab by rememberSaveable { mutableStateOf(Tab.ACTIVITY) }
    val stack = remember { mutableStateListOf<Route>(Route.Home) }
    val call by Engine.call.collectAsState()
    val quality by Engine.quality.collectAsState()
    val registration by Engine.registration.collectAsState()
    val engineCallerId by Engine.callerId.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val numbers by vm.numbers.collectAsState()
    val user by vm.user.collectAsState()
    val account by vm.account.collectAsState()
    val offline by vm.offline.collectAsState()
    var callerPref by remember { mutableStateOf(Prefs.preferredCallerId(ctx)) }
    val callerId = callerPref?.takeIf { p -> numbers.any { Phone.key(it) == Phone.key(p) } } ?: engineCallerId ?: numbers.firstOrNull()
    var callMinimized by remember { mutableStateOf(false) }
    val haptic = rememberHaptic()
    var pendingDial by remember { mutableStateOf<String?>(null) }
    var pendingAnswer by remember { mutableStateOf(false) }

    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val n = pendingDial; pendingDial = null
        if (pendingAnswer) { pendingAnswer = false; if (ok) Engine.answer(ctx) else { vm.emitToast("Microphone access is needed to answer calls"); Engine.decline(ctx) } }
        else if (ok && n != null) Engine.dial(ctx, n, callerId) else if (!ok) vm.emitToast("Microphone access is needed to make calls")
    }
    val placeCall: (String) -> Unit = place@{ raw ->
        val e164 = Phone.e164(raw)
        if (e164 == null || !Phone.valid(raw)) { vm.emitToast("Enter a valid US or Canadian number, e.g. (415) 555-0100"); return@place }
        Prefs.setLastDialed(ctx, e164)
        if (vm.demo) { DemoData.demoCall(ctx, e164, vm.nameFor(e164)); callMinimized = false; return@place }
        if (numbers.isEmpty() && account != null) { vm.emitToast("Get an Otodial number to start calling"); return@place }
        callMinimized = false
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingDial = e164; micLauncher.launch(Manifest.permission.RECORD_AUDIO)
        } else Engine.dial(ctx, e164, callerId)
    }
    val openThread: (String?, String?) -> Unit = { p, id -> stack.removeAll { it is Route.Dialer }; stack.add(Route.Thread(p?.let { Phone.e164(it) ?: it }, id)) }
    val openDialer: (String?) -> Unit = { p -> haptic(Haptic.TICK); stack.removeAll { it is Route.Dialer }; stack.add(Route.Dialer(p)) }
    val contactsLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { vm.loadPhoneContacts() }

    LaunchedEffect(nav?.nonce) {
        nav ?: return@LaunchedEffect
        nav.tab?.let { tab = it; while (stack.size > 1) stack.removeAt(stack.lastIndex) }
        nav.dial?.let { if (nav.autoCall) placeCall(it) else openDialer(it) }
        if (nav.openDialer && nav.dial == null) openDialer(null)
        nav.text?.let { openThread(it, null) }
        if (nav.showCall) callMinimized = false
    }
    LaunchedEffect(call?.id) { if (call != null) callMinimized = false }
    LaunchedEffect(call?.state) {
        if (call?.state == CallState.ACTIVE) haptic(Haptic.CONFIRM)
        if (call?.state == CallState.ACTIVE || call?.state == CallState.DIALING) stack.removeAll { it is Route.Dialer }
    }

    BackHandler(stack.size > 1) { stack.removeAt(stack.lastIndex) }
    BackHandler(stack.size == 1 && tab != Tab.ACTIVITY) { tab = Tab.ACTIVITY }

    val navInset = WindowInsets.navigationBars.asPaddingValues().calculateBottomPadding()
    val listBottom = navInset + 112.dp
    val line = LineState(registration, callerId, numbers, account, user?.name, offline)

    Box(Modifier.fillMaxSize()) {
        val top = stack.last()
        AnimatedContent(top, transitionSpec = {
            when {
                targetState is Route.Dialer -> (slideInVertically(tween(340, easing = FastOutSlowInEasing)) { it } + fadeIn()) togetherWith fadeOut(tween(200))
                initialState is Route.Dialer -> fadeIn(tween(200)) togetherWith (slideOutVertically(tween(300)) { it } + fadeOut())
                targetState != Route.Home && initialState == Route.Home || (targetState is Route.Thread && initialState is Route.Contact) ->
                    (slideInHorizontally(tween(320, easing = FastOutSlowInEasing)) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tween(320)) { -it / 5 } + fadeOut(tween(250)))
                else -> (slideInHorizontally(tween(320)) { -it / 5 } + fadeIn(tween(250))) togetherWith (slideOutHorizontally(tween(300, easing = FastOutSlowInEasing)) { it } + fadeOut(tween(200)))
            }
        }, label = "stack") { r ->
            when (r) {
                Route.Home -> Box(Modifier.fillMaxSize().background(o.bg)) {
                    AnimatedContent(tab, transitionSpec = { (fadeIn(tween(220, delayMillis = 40)) + scaleIn(tween(260), initialScale = 0.985f)) togetherWith fadeOut(tween(120)) }, label = "tab") { t ->
                        when (t) {
                            Tab.ACTIVITY -> ActivityTab(vm, line, placeCall, { openThread(it, null) }, { stack.add(Route.Contact(it)) }, { tab = Tab.ME }, listBottom, openDialer)
                            Tab.PEOPLE -> PeopleTab(vm, placeCall, { stack.add(Route.Contact(it)) }, { tab = Tab.ME }, { contactsLauncher.launch(Manifest.permission.READ_CONTACTS) }, listBottom)
                            Tab.INBOX -> InboxTab(vm, numbers.isNotEmpty() || vm.demo, { t2 -> openThread(t2.phone, t2.id) }, { openThread(null, null) }, { tab = Tab.ME }, listBottom)
                            Tab.ME -> MeTab(vm, registration, themeMode, onThemeMode, onGoogle, listBottom)
                        }
                    }
                    OngoingCallBanner(call, callMinimized, vm, Modifier.align(Alignment.TopCenter)) { callMinimized = false }
                    Dock(tab, { haptic(Haptic.TICK); tab = it }, { openDialer(null) }, vm, Modifier.align(Alignment.BottomCenter))
                }
                is Route.Dialer -> DialerScreen(r.prefill, numbers, callerId, contacts.orEmpty(), Prefs.lastDialed(ctx), { Prefs.speedDial(ctx, it) }, { vm.contactFor(it)?.name },
                    onPickCallerId = { callerPref = it; Prefs.setPreferredCallerId(ctx, it); vm.emitToast("Calling from ${Phone.pretty(it)}") },
                    onCall = placeCall, onMessage = { openThread(it, null) }, onAddContact = { ctx.saveToPhoneContacts(Phone.e164(it) ?: it) },
                    onClose = { stack.removeAll { it is Route.Dialer } },
                    onSpeedDialMissing = { d -> vm.emitToast("No speed dial on $d. Long-press a contact's number to copy it, then set it in Me.") })
                is Route.Contact -> ContactTab(vm, r.number, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall, onMessage = { openThread(it, null) })
                is Route.Thread -> ThreadTab(vm, r.phone, r.threadId, callerId, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall,
                    onOpenContact = { stack.add(Route.Contact(it)) }, onPick = { p -> stack[stack.lastIndex] = Route.Thread(p, null) })
            }
        }

        // Full-screen call UI on top of everything.
        val c = call
        val surface = c != null && !callMinimized
        SideEffect { CallSurface.visible = surface }
        DisposableEffect(Unit) { onDispose { CallSurface.visible = false } }
        AnimatedVisibility(c != null && !callMinimized,
            enter = slideInVertically(tween(380, easing = FastOutSlowInEasing)) { it / 2 } + fadeIn(tween(250)),
            exit = slideOutVertically(tween(300)) { it / 2 } + fadeOut(tween(250))) {
            var last by remember { mutableStateOf(c) }
            if (c != null) last = c
            val shown = last ?: return@AnimatedVisibility
            val name = remember(shown.number, contacts) { shown.name ?: vm.nameFor(shown.number) }
            val photo = remember(shown.number, contacts) { vm.contactFor(shown.number)?.photo }
            val audio by CallAudio.state.collectAsState()
            BackHandler { if (!(shown.state == CallState.INCOMING && !shown.answered)) callMinimized = true }
            if (shown.state == CallState.INCOMING && !shown.answered) {
                IncomingCallScreen(shown, name, photo,
                    onAnswer = {
                        when {
                            vm.demo -> DemoData.demoAnswer()
                            ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED -> Engine.answer(ctx)
                            else -> { pendingAnswer = true; micLauncher.launch(Manifest.permission.RECORD_AUDIO) }
                        }
                    },
                    onDecline = { if (vm.demo) DemoData.demoEnd() else Engine.decline(ctx) },
                    onQuickReply = { msg -> if (!vm.demo) { Engine.decline(ctx); vm.sendSms(shown.number, msg) } else DemoData.demoEnd(); vm.emitToast("Reply sent") })
            } else {
                InCallScreen(shown, name, photo, quality, audio.route, audio.available, audio.bluetoothName,
                    onHangup = { if (vm.demo) DemoData.demoEnd() else Engine.hangup(ctx) },
                    onMute = { if (vm.demo) DemoData.demoMute(it) else Engine.setMute(it) },
                    onHold = { if (vm.demo) DemoData.demoHold(it) else Engine.setHold(it) },
                    onDtmf = { Engine.dtmf(it) },
                    onAudioRoute = { CallAudio.setRoute(ctx, it) },
                    onSaveContact = { ctx.saveToPhoneContacts(shown.number, name) },
                    onMinimize = { callMinimized = true },
                    keypadInitially = DemoData.keypadOpen, initialDigits = if (DemoData.keypadOpen) "1042#" else "")
            }
        }
    }
}

/** Floating dock: two destinations either side of a raised gradient dial orb. */
@Composable
fun Dock(tab: Tab, onTab: (Tab) -> Unit, onDial: () -> Unit, vm: AppViewModel?, modifier: Modifier = Modifier, unreadOverride: Int? = null, missedOverride: Int? = null) {
    val o = Oto.c
    val threads = vm?.threads?.collectAsState()?.value
    val unread = unreadOverride ?: threads.orEmpty().sumOf { it.unread }
    Box(modifier.fillMaxWidth().navigationBarsPadding().padding(start = 16.dp, end = 16.dp, bottom = 12.dp), contentAlignment = Alignment.BottomCenter) {
        Row(Modifier.fillMaxWidth().height(68.dp).shadow(24.dp, RoundedCornerShape(26.dp), ambientColor = o.shadow, spotColor = o.shadow)
            .clip(RoundedCornerShape(26.dp)).background(o.dock).border(1.dp, o.dockStroke, RoundedCornerShape(26.dp)).padding(horizontal = 6.dp),
            verticalAlignment = Alignment.CenterVertically) {
            DockItem(Tab.ACTIVITY, tab == Tab.ACTIVITY, 0, Modifier.weight(1f)) { onTab(Tab.ACTIVITY) }
            DockItem(Tab.PEOPLE, tab == Tab.PEOPLE, 0, Modifier.weight(1f)) { onTab(Tab.PEOPLE) }
            Spacer(Modifier.width(76.dp))
            DockItem(Tab.INBOX, tab == Tab.INBOX, unread, Modifier.weight(1f)) { onTab(Tab.INBOX) }
            DockItem(Tab.ME, tab == Tab.ME, 0, Modifier.weight(1f)) { onTab(Tab.ME) }
        }
        val src = remember { MutableInteractionSource() }
        Box(Modifier.offset(y = (-22).dp).size(68.dp).pressScale(src, 0.9f).shadow(18.dp, Squircle, ambientColor = Brand.Indigo, spotColor = Brand.Indigo)
            .clip(Squircle).background(Brand.gradient).border(3.dp, o.bg, Squircle)
            .clickable(interactionSource = src, indication = ripple(color = Color.White), onClick = onDial), contentAlignment = Alignment.Center) {
            Icon(Icons.Rounded.Dialpad, "Open dialer", tint = Color.White, modifier = Modifier.size(28.dp))
        }
    }
}

@Composable
private fun DockItem(t: Tab, selected: Boolean, badge: Int, modifier: Modifier, onClick: () -> Unit) {
    val o = Oto.c
    val tint by animateColorAsState(if (selected) o.brand else o.inkMuted, label = "t")
    val w by animateDpAsState(if (selected) 18.dp else 0.dp, label = "w")
    Column(modifier.fillMaxHeight().clip(RoundedCornerShape(18.dp)).clickable(onClick = onClick), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Box {
            Icon(t.icon, t.label, tint = tint, modifier = Modifier.size(24.dp))
            if (badge > 0) Box(Modifier.align(Alignment.TopEnd).offset(8.dp, (-6).dp).defaultMinSize(minWidth = 17.dp).height(17.dp).clip(RoundedCornerShape(9.dp))
                .background(o.danger).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                Text(if (badge > 99) "99+" else "$badge", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold)
            }
        }
        Text(t.label, color = tint, style = MaterialTheme.typography.labelSmall, modifier = Modifier.padding(top = 3.dp))
        Box(Modifier.padding(top = 3.dp).width(w).height(3.dp).clip(RoundedCornerShape(2.dp)).background(Brand.gradient))
    }
}

@Composable
private fun OngoingCallBanner(call: ActiveCall?, minimized: Boolean, vm: AppViewModel, modifier: Modifier, onOpen: () -> Unit) {
    AnimatedVisibility(call != null && minimized && call.state != CallState.ENDED, modifier = modifier, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        val c = call ?: return@AnimatedVisibility
        var now by remember { mutableLongStateOf(android.os.SystemClock.elapsedRealtime()) }
        LaunchedEffect(c.state) { while (true) { now = android.os.SystemClock.elapsedRealtime(); delay(1000) } }
        val status = if (c.state == CallState.ACTIVE && c.connectedAtElapsed > 0) Fmt.timer((now - c.connectedAtElapsed) / 1000) else if (c.state == CallState.INCOMING) "Incoming" else "Calling…"
        Row(Modifier.statusBarsPadding().padding(horizontal = 16.dp, vertical = 6.dp).fillMaxWidth().clip(RoundedCornerShape(20.dp)).background(Brand.gradient)
            .clickable(onClick = onOpen).padding(horizontal = 16.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
            StatusDot(Color(0xFF7CF5C4), 7.dp, pulse = true)
            Text("${c.name ?: vm.nameFor(c.number) ?: Phone.pretty(c.number)} · $status", color = Color.White, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            Text("Return", color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelMedium)
        }
    }
}

// ----------------------------------------------------------------------------- VM bindings

@Composable
private fun ActivityTab(vm: AppViewModel, line: LineState, onCall: (String) -> Unit, onMessage: (String) -> Unit, onOpen: (String) -> Unit, onProfile: () -> Unit, bottom: Dp, onDial: (String?) -> Unit) {
    val ctx = LocalContext.current
    val recents by vm.recents.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val nameFor = remember(contacts) { { n: String -> vm.nameFor(n) } }
    val photoFor = remember(contacts) { { n: String -> vm.contactFor(n)?.photo } }
    HomeScreen(line, recents, nameFor, photoFor,
        RecentActions(onCall, onMessage, { ctx.saveToPhoneContacts(it) }, { ctx.copyToClipboard("Number", it); vm.emitToast("Number copied") }, { vm.deleteCall(it) }, onOpen),
        onProfile, line.userName,
        onLineCall = { onDial(null) }, onLineText = { onMessage("") },
        onShare = { line.number?.let { ctx.shareText("My Otodial number", "Reach me at ${Phone.pretty(it)}") } },
        onReconnect = { Engine.reconnect(ctx) }, onGetNumber = { ctx.openWeb("/buy-number") }, bottomPadding = bottom)
}

@Composable
private fun PeopleTab(vm: AppViewModel, onCall: (String) -> Unit, onOpen: (String) -> Unit, onProfile: () -> Unit, onPerm: () -> Unit, bottom: Dp) {
    val ctx = LocalContext.current
    val contacts by vm.contacts.collectAsState()
    val favorites by vm.favorites.collectAsState()
    val perm by vm.contactsPermission.collectAsState()
    val user by vm.user.collectAsState()
    PeopleScreen(contacts, favorites, perm, { vm.nameFor(it) }, { vm.contactFor(it)?.photo }, onPerm, onOpen, onCall,
        onAdd = { ctx.saveToPhoneContacts("") }, onProfile = onProfile, avatarName = user?.name, bottomPadding = bottom)
}

@Composable
private fun InboxTab(vm: AppViewModel, smsEnabled: Boolean, onOpen: (com.otodial.app.data.SmsThread) -> Unit, onNew: () -> Unit, onProfile: () -> Unit, bottom: Dp) {
    val threads by vm.threads.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val user by vm.user.collectAsState()
    LaunchedEffect(Unit) { vm.loadThreads() }
    InboxScreen(threads, remember(contacts) { { n: String -> vm.nameFor(n) } }, remember(contacts) { { n: String -> vm.contactFor(n)?.photo } },
        onOpen, onNew, onRefresh = { vm.loadThreads() }, onProfile = onProfile, avatarName = user?.name, smsEnabled = smsEnabled, bottomPadding = bottom)
}

@Composable
private fun ContactTab(vm: AppViewModel, number: String, onBack: () -> Unit, onCall: (String) -> Unit, onMessage: (String) -> Unit) {
    val ctx = LocalContext.current
    val contacts by vm.contacts.collectAsState()
    val favorites by vm.favorites.collectAsState()
    val recents by vm.recents.collectAsState()
    val c = remember(contacts, number) { vm.contactFor(number) }
    val name = c?.name ?: vm.nameFor(number)
    val fav = remember(favorites, number) { vm.isFavorite(number) }
    val history = remember(recents, number) { recents.orEmpty().filter { Phone.key(it.number) == Phone.key(number) } }
    ContactDetailScreen(number, name, c?.photo, c?.label, fav, c?.source == "otodial" || vm.demo, history,
        onBack = onBack, onCall = { onCall(number) }, onMessage = { onMessage(number) }, onToggleFavorite = { vm.toggleFavorite(number, name) },
        onCopy = { ctx.copyToClipboard("Number", number); vm.emitToast("Number copied") }, onSavePhone = { ctx.saveToPhoneContacts(number, name) },
        onSync = { vm.saveToOtodial(name ?: Phone.pretty(number), number) },
        onShare = { ctx.shareText(name ?: "Contact", "${name ?: ""} ${Phone.pretty(number)}".trim()) })
}

@Composable
private fun ThreadTab(vm: AppViewModel, phone: String?, threadId: String?, from: String?, onBack: () -> Unit, onCall: (String) -> Unit, onOpenContact: (String) -> Unit, onPick: (String) -> Unit) {
    val messages by vm.messages.collectAsState()
    val error by vm.threadError.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val p = phone?.takeIf { it.isNotBlank() }
    LaunchedEffect(p, threadId) { if (p != null) vm.openThread(p, threadId) }
    DisposableEffect(Unit) { onDispose { vm.closeThread() } }
    ThreadScreen(p, p?.let { vm.nameFor(it) }, p?.let { vm.contactFor(it)?.photo }, if (p == null) null else messages, error, contacts.orEmpty(), from,
        onPickRecipient = onPick, onSend = { t -> p?.let { vm.sendSms(it, t) } }, onBack = onBack, onCall = onCall, onOpenContact = onOpenContact,
        onRetry = { m -> p?.let { vm.retrySms(it, m) } })
}

@Composable
private fun MeTab(vm: AppViewModel, registration: String, themeMode: String, onThemeMode: (String) -> Unit, onGoogle: () -> Unit, bottom: Dp) {
    val ctx = LocalContext.current
    val user by vm.user.collectAsState()
    val account by vm.account.collectAsState()
    val numbers by vm.numbers.collectAsState()
    val googleOnly by vm.googleOnly.collectAsState()
    var perms by remember { mutableStateOf(readPerms(ctx)) }
    LifecycleResume { perms = readPerms(ctx) }
    var keepAlive by remember { mutableStateOf(Prefs.keepAlive(ctx)) }
    var telecom by remember { mutableStateOf(Prefs.useTelecom(ctx)) }
    var vibrate by remember { mutableStateOf(Prefs.vibrateOnRing(ctx)) }
    var haptics by remember { mutableStateOf(Prefs.haptics(ctx)) }
    var lock by remember { mutableStateOf(Prefs.appLock(ctx)) }
    val bioOk = remember {
        androidx.biometric.BiometricManager.from(ctx).canAuthenticate(androidx.biometric.BiometricManager.Authenticators.BIOMETRIC_WEAK or
            androidx.biometric.BiometricManager.Authenticators.DEVICE_CREDENTIAL) == androidx.biometric.BiometricManager.BIOMETRIC_SUCCESS
    }
    val single = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { perms = readPerms(ctx); vm.loadPhoneContacts() }
    ProfileScreen(user, account, numbers, registration, vm.authMethod, googleOnly, themeMode, perms,
        ProfileSettings(keepAlive, telecom, vibrate, haptics, lock, bioOk), BuildConfig.VERSION_NAME,
        ProfileActions(
            onThemeMode = onThemeMode,
            onCopyNumber = { ctx.copyToClipboard("Number", it); vm.emitToast("Number copied") },
            onShareNumber = { ctx.shareText("My Otodial number", "Reach me at ${Phone.pretty(it)}") },
            onBuyNumber = { ctx.openWeb("/buy-number") }, onBilling = { ctx.openWeb("/billing") }, onVerify = { ctx.openWeb("/settings") },
            onReconnect = { Engine.reconnect(ctx); vm.emitToast("Reconnecting your line…") },
            onKeepAlive = { keepAlive = it; Prefs.setKeepAlive(ctx, it); CallService.sync(ctx) },
            onTelecom = { telecom = it; Prefs.setUseTelecom(ctx, it); if (it) TelecomBridge.register(ctx) },
            onVibrate = { vibrate = it; Prefs.setVibrateOnRing(ctx, it) },
            onHaptics = { haptics = it; Prefs.setHaptics(ctx, it) },
            onAppLock = { lock = it; Prefs.setAppLock(ctx, it) },
            onRingtone = { try { ctx.startActivity(android.content.Intent(android.provider.Settings.ACTION_SOUND_SETTINGS)) } catch (_: Exception) {} },
            onMic = { single.launch(Manifest.permission.RECORD_AUDIO) },
            onNotifications = { if (Build.VERSION.SDK_INT >= 33) single.launch(Manifest.permission.POST_NOTIFICATIONS) else ctx.openAppSettings() },
            onFullScreen = { ctx.openFullScreenSettings() }, onBattery = { ctx.requestIgnoreBattery() },
            onContacts = { single.launch(Manifest.permission.READ_CONTACTS) }, onSyncContacts = { vm.importPhoneContacts() },
            onLinkGoogle = onGoogle, onSupport = { ctx.openWeb("/support") }, onPrivacy = { ctx.openWeb("/privacy") },
            onSignOut = { vm.signOut() },
        ), bottom)
}

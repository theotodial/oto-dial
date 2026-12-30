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
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.selectableGroup
import androidx.compose.ui.semantics.Role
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
import kotlinx.coroutines.launch

/** Lets the activity tint system-bar icons light while the (always-dark) call surface is on screen. */
object CallSurface { var visible by mutableStateOf(false) }

/** Bottom-bar destinations (docked, Google Voice style). Profile is a real tab so it can't be missed. */
enum class Tab(val label: String, val icon: ImageVector) {
    ACTIVITY("Activity", Icons.Rounded.Call),
    INBOX("Inbox", Icons.AutoMirrored.Rounded.Chat),
    DIALER("Dialer", Icons.Rounded.Dialpad),
    PEOPLE("People", Icons.Rounded.Group),
    PROFILE("Profile", Icons.Rounded.AccountCircle),
}

sealed class Route {
    data object Home : Route()
    data object Support : Route()
    data class Contact(val number: String) : Route()
    data class Thread(val phone: String?, val threadId: String? = null) : Route()
    // v1.3 account screens (all native / in-app)
    data object Billing : Route()
    data object Wallet : Route()
    data object Team : Route()
    data class Browser(val url: String, val title: String, val purpose: BrowserPurpose) : Route()
    data class Payment(val kind: String, val cancelled: Boolean, val prevPlan: String?, val wasActive: Boolean, val sessionId: String? = null) : Route()
    data object BuyNumber : Route()
    data object Kyc : Route()
    data object VerifyEmail : Route()
    data object EditProfile : Route()
    data object Setup : Route()
    data object Forgot : Route()
    data class Recordings(val initialCallId: String? = null) : Route()
    data class Transcripts(val initialCallId: String? = null) : Route()
}

sealed class AuthRoute {
    data object Welcome : AuthRoute(); data object Login : AuthRoute(); data object Signup : AuthRoute(); data object Forgot : AuthRoute()
    data class Web(val url: String, val title: String, val from: AuthRoute) : AuthRoute()
}

/** Absolute otodial.com URL for an app path (in-app browser only; nothing opens the external browser). */
fun webUrl(path: String) = if (path.startsWith("http")) path else BuildConfig.API_ORIGIN + path

fun pageTitle(path: String) = when {
    path.contains("terms") -> "Terms of Service"
    path.contains("privacy") -> "Privacy Policy"
    else -> "Otodial"
}

/** Opens the user's email app (inbox), for verification and reset links. */
fun android.content.Context.openMailApp() {
    try {
        startActivity(android.content.Intent(android.content.Intent.ACTION_MAIN).addCategory(android.content.Intent.CATEGORY_APP_EMAIL)
            .addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK))
    } catch (_: Exception) {
        try { startActivity(android.content.Intent.createChooser(android.content.Intent(android.content.Intent.ACTION_SENDTO, android.net.Uri.parse("mailto:")), "Open email").addFlags(android.content.Intent.FLAG_ACTIVITY_NEW_TASK)) } catch (_: Exception) {}
    }
}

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

    // Periodic recording sync (every 2 min) while UI is composed
    val sync = remember { com.otodial.app.data.RecordingSync(ctx.applicationContext) }
    LaunchedEffect(Unit) {
        while (true) {
            try { sync.syncPending() } catch (_: Exception) {}
            delay(120_000)
        }
    }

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
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 84.dp)) {
            Snackbar(it, shape = RoundedCornerShape(18.dp), containerColor = o.ink, contentColor = o.bg)
        }
    }
}

@Composable
private fun AuthFlow(vm: AppViewModel, onGoogle: () -> Unit) {
    val ctx = LocalContext.current
    var route by remember { mutableStateOf<AuthRoute>(AuthRoute.Welcome) }
    val googleBusy by vm.googleBusy.collectAsState()
    val authError by vm.authError.collectAsState()
    BackHandler(route != AuthRoute.Welcome) {
        route = when (val r = route) { is AuthRoute.Web -> r.from; AuthRoute.Forgot -> AuthRoute.Login; else -> AuthRoute.Welcome }
    }
    AnimatedContent(route, transitionSpec = {
        if (targetState == AuthRoute.Welcome) (slideInHorizontally { -it / 4 } + fadeIn()) togetherWith (slideOutHorizontally { it / 3 } + fadeOut())
        else (slideInHorizontally { it / 3 } + fadeIn()) togetherWith (slideOutHorizontally { -it / 4 } + fadeOut())
    }, label = "auth") { r ->
        when (r) {
            AuthRoute.Welcome -> WelcomeScreen(onGoogle = onGoogle, onLogin = { vm.clearAuthError(); route = AuthRoute.Login }, onSignup = { vm.clearAuthError(); route = AuthRoute.Signup }, googleLoading = googleBusy)
            AuthRoute.Login -> AuthFormScreen(false, { _, e, p -> vm.login(e, p) }, onGoogle, googleBusy, authError, onBack = { route = AuthRoute.Welcome },
                onSwitch = { vm.clearAuthError(); route = AuthRoute.Signup }, onForgot = { route = AuthRoute.Forgot })
            AuthRoute.Signup -> SignupScreen({ f -> vm.signup(f) }, onGoogle, googleBusy, authError, onBack = { route = AuthRoute.Welcome },
                onSignIn = { vm.clearAuthError(); route = AuthRoute.Login }, onOpenLink = { l -> route = AuthRoute.Web(webUrl(l), pageTitle(l), AuthRoute.Signup) })
            AuthRoute.Forgot -> ForgotPasswordScreen("", { e -> vm.forgotPassword(e) }, { l, p -> vm.resetPassword(l, p) }, onBack = { route = AuthRoute.Login },
                onOpenMail = { ctx.openMailApp() })
            is AuthRoute.Web -> InAppBrowser(r.url, r.title, BrowserPurpose.PAGE, onClose = { route = r.from }, onResult = { _, _ -> route = r.from })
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
    val push: (Route) -> Unit = { r -> if (stack.last() != r) stack.add(r) }
    val pop: () -> Unit = { if (stack.size > 1) stack.removeAt(stack.lastIndex) }
    val replaceTop: (Route) -> Unit = { r -> if (stack.size > 1) stack[stack.lastIndex] = r else stack.add(r) }
    // After a fresh signup: guided setup (email -> plan -> number -> identity), skippable.
    LaunchedEffect(Unit) { if (Prefs.setupPending(ctx) && !vm.demo) push(Route.Setup) }
    val placeCall: (String) -> Unit = place@{ raw ->
        val e164 = Phone.e164(raw)
        if (e164 == null || !Phone.valid(raw)) { vm.emitToast("Enter a valid US or Canadian number, e.g. (415) 555-0100"); return@place }
        Prefs.setLastDialed(ctx, e164)
        if (vm.demo) { DemoData.demoCall(ctx, e164, vm.nameFor(e164)); callMinimized = false; return@place }
        if (numbers.isEmpty() && account != null) { vm.emitToast("Get an Otodial number to start calling"); push(Route.BuyNumber); return@place }
        callMinimized = false
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingDial = e164; micLauncher.launch(Manifest.permission.RECORD_AUDIO)
        } else Engine.dial(ctx, e164, callerId)
    }
    val openThread: (String?, String?) -> Unit = { p, id -> stack.add(Route.Thread(p?.let { Phone.e164(it) ?: it }, id)) }
    // The dialer is a tab; a prefill (tel: link, "Call" shortcut) re-seeds it via a nonce.
    var dialSeed by remember { mutableStateOf<Pair<String?, Long>>(null to 0L) }
    val openDialer: (String?) -> Unit = { p -> haptic(Haptic.TICK); while (stack.size > 1) stack.removeAt(stack.lastIndex); dialSeed = p to System.nanoTime(); tab = Tab.DIALER }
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
    LaunchedEffect(call?.state) { if (call?.state == CallState.ACTIVE) haptic(Haptic.CONFIRM) }

    BackHandler(stack.size > 1) { stack.removeAt(stack.lastIndex) }
    BackHandler(stack.size == 1 && tab != Tab.ACTIVITY) { tab = Tab.ACTIVITY }

    val listBottom = 16.dp // lists end above the docked bar, so they only need a little breathing room
    val line = LineState(registration, callerId, numbers, account, user?.name, offline)

    val dialerUsage by vm.dialerUsage.collectAsState()
    LaunchedEffect(Unit) { while (true) { vm.loadDialerUsage(); delay(30_000) } }
    LifecycleResume { vm.refreshDialerUsage() }
    LaunchedEffect(call?.state) { if (call == null || call?.state == CallState.ENDED) vm.loadDialerUsage() }
    CompositionLocalProvider(
        LocalMyPhoto provides user?.photo,
        LocalDialerUsage provides dialerUsage,
        LocalBillingNav provides BillingNav({ push(Route.Billing) }, { push(Route.Wallet) }, { push(Route.Team) }),
    ) {
    Box(Modifier.fillMaxSize()) {
        val top = stack.last()
        // Direction comes from the stack depth, so pushes from any screen slide in and pops slide back.
        AnimatedContent(stack.size to top, transitionSpec = {
            when {
                targetState.first >= initialState.first ->
                    (slideInHorizontally(tween(320, easing = FastOutSlowInEasing)) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tween(320)) { -it / 5 } + fadeOut(tween(250)))
                else -> (slideInHorizontally(tween(320)) { -it / 5 } + fadeIn(tween(250))) togetherWith (slideOutHorizontally(tween(300, easing = FastOutSlowInEasing)) { it } + fadeOut(tween(200)))
            }
        }, label = "stack") { (_, r) ->
            when (r) {
                is Route.Recordings -> RecordingsScreen(
                    initialCallId = r.initialCallId,
                    onBack = { stack.removeAt(stack.lastIndex) },
                    onOpenTranscript = { cid -> push(Route.Transcripts(cid)) }
                )
                is Route.Transcripts -> TranscriptsScreen(
                    initialCallId = r.initialCallId,
                    onBack = { stack.removeAt(stack.lastIndex) },
                    onOpenRecording = { cid -> push(Route.Recordings(cid)) }
                )
                Route.Home -> Column(Modifier.fillMaxSize().background(o.bg)) {
                    Box(Modifier.weight(1f).fillMaxWidth()) {
                        AnimatedContent(tab, transitionSpec = { fadeIn(tween(160)) togetherWith fadeOut(tween(90)) }, label = "tab") { t ->
                            when (t) {
                                Tab.ACTIVITY -> ActivityTab(vm, line, placeCall, { openThread(it, null) }, { stack.add(Route.Contact(it)) }, { tab = Tab.PROFILE }, listBottom, openDialer, { push(Route.BuyNumber) }, { push(Route.Recordings()) }, { push(Route.Transcripts()) })
                                Tab.INBOX -> InboxTab(vm, numbers.isNotEmpty() || vm.demo, { t2 -> openThread(t2.phone, t2.id) }, { openThread(null, null) }, { tab = Tab.PROFILE }, listBottom)
                                Tab.DIALER -> key(dialSeed.second) {
                                    DialerScreen(dialSeed.first, numbers, callerId, contacts.orEmpty(), Prefs.lastDialed(ctx), { Prefs.speedDial(ctx, it) }, { vm.contactFor(it)?.name },
                                        onPickCallerId = { callerPref = it; Prefs.setPreferredCallerId(ctx, it); vm.emitToast("Calling from ${Phone.pretty(it)}") },
                                        onCall = placeCall, onMessage = { openThread(it, null) }, onAddContact = { ctx.saveToPhoneContacts(Phone.e164(it) ?: it) },
                                        onSpeedDialMissing = { d -> vm.emitToast("No speed dial on $d. Set speed dials in Profile.") })
                                }
                                Tab.PEOPLE -> PeopleTab(vm, placeCall, { stack.add(Route.Contact(it)) }, { tab = Tab.PROFILE }, { contactsLauncher.launch(Manifest.permission.READ_CONTACTS) }, listBottom)
                                Tab.PROFILE -> MeTab(vm, registration, themeMode, onThemeMode, onGoogle, listBottom, onSupport = { stack.add(Route.Support) }, push = push, onRecordings = { push(Route.Recordings()) }, onTranscripts = { push(Route.Transcripts()) })
                            }
                        }
                        OngoingCallBanner(call, callMinimized, vm, Modifier.align(Alignment.TopCenter)) { callMinimized = false }
                    }
                    BottomBar(tab, { haptic(Haptic.TICK); tab = it }, vm)
                }
                Route.Support -> SupportTab(vm, onBack = { stack.removeAt(stack.lastIndex) })
                is Route.Contact -> ContactTab(vm, r.number, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall, onMessage = { openThread(it, null) })
                is Route.Thread -> ThreadTab(vm, r.phone, r.threadId, callerId, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall,
                    onOpenContact = { stack.add(Route.Contact(it)) }, onPick = { p -> stack[stack.lastIndex] = Route.Thread(p, null) })
                Route.Billing -> BillingTab(vm, push, pop, onSupport = { push(Route.Support) })
                Route.Wallet -> BillingTab(vm, push, pop, onSupport = { push(Route.Support) }, startAtWallet = true)
                Route.Team -> TeamTab(vm, onBack = pop, onUpgrade = { t ->
                    if (t?.planKey == "basic") push(Route.Support) else push(Route.Billing)
                })
                is Route.Browser -> InAppBrowser(r.url, r.title, r.purpose, onClose = { pop(); vm.refreshDialerUsage() }, onResult = { act, u ->
                    val kind = com.otodial.app.data.CheckoutUrls.purchaseKind(u)
                    when (act) {
                        com.otodial.app.data.CheckoutUrls.Action.SUCCESS -> replaceTop(Route.Payment(kind, false, account?.planName, account?.active == true,
                            if (kind == "wallet") com.otodial.app.data.DialerParse.topupSession(u) else null))
                        com.otodial.app.data.CheckoutUrls.Action.CANCEL -> replaceTop(Route.Payment(kind, true, null, false))
                        else -> { pop(); vm.refreshBilling() }
                    }
                })
                is Route.Payment -> PaymentTab(vm, r, onDone = { ok ->
                    pop()
                    if (ok && r.kind == "plan" && numbers.isEmpty()) push(Route.BuyNumber)
                })
                Route.BuyNumber -> BuyNumberTab(vm, onBack = pop, onPlans = { replaceTop(Route.Billing) }, onDone = { pop(); tab = Tab.ACTIVITY })
                Route.Kyc -> KycTab(vm, onBack = pop)
                Route.VerifyEmail -> VerifyEmailScreen(user?.email.orEmpty(), user?.verified == true, { vm.resendVerification() }, { vm.checkEmailVerified() },
                    onOpenMail = { ctx.openMailApp() }, onBack = pop, onContinue = pop)
                Route.EditProfile -> EditProfileTab(vm, onBack = pop, onForgot = { push(Route.Forgot) })
                Route.Forgot -> ForgotPasswordScreen(user?.email.orEmpty(), { e -> vm.forgotPassword(e) }, { l, p -> vm.resetPassword(l, p) }, onBack = pop, onOpenMail = { ctx.openMailApp() })
                Route.Setup -> {
                    LaunchedEffect(Unit) { vm.loadAccount() }
                    LaunchedEffect(user, account, numbers) {
                        if (com.otodial.app.data.Setup.completed(user, account, numbers) == 4) Prefs.setSetupPending(ctx, false)
                    }
                    SetupScreen(user?.firstName?.ifBlank { null } ?: user?.name?.substringBefore(' '), user, account, numbers, onStep = { s ->
                        when (s) {
                            com.otodial.app.data.SetupStep.EMAIL -> push(Route.VerifyEmail)
                            com.otodial.app.data.SetupStep.PLAN -> push(Route.Billing)
                            com.otodial.app.data.SetupStep.NUMBER -> push(Route.BuyNumber)
                            com.otodial.app.data.SetupStep.IDENTITY -> push(Route.Kyc)
                        }
                    }, onSkip = { Prefs.setSetupPending(ctx, false); pop() })
                }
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
}

/** Docked, edge-to-edge bottom navigation (not floating). Respects the system navigation bar inset. */
@Composable
fun BottomBar(tab: Tab, onTab: (Tab) -> Unit, vm: AppViewModel?, modifier: Modifier = Modifier, unreadOverride: Int? = null) {
    val o = Oto.c
    val threads = vm?.threads?.collectAsState()?.value
    val unread = unreadOverride ?: threads.orEmpty().sumOf { it.unread }
    Column(modifier.fillMaxWidth().background(o.dock)) {
        HorizontalDivider(thickness = 1.dp, color = o.dockStroke)
        Row(Modifier.fillMaxWidth().navigationBarsPadding().height(66.dp).selectableGroup(), verticalAlignment = Alignment.CenterVertically) {
            Tab.entries.forEach { t -> BarItem(t, tab == t, if (t == Tab.INBOX) unread else 0, Modifier.weight(1f)) { onTab(t) } }
        }
    }
}

@Composable
private fun BarItem(t: Tab, selected: Boolean, badge: Int, modifier: Modifier, onClick: () -> Unit) {
    val o = Oto.c
    val tint by animateColorAsState(if (selected) o.brand else o.inkMuted, label = "t")
    val pill by animateColorAsState(if (selected) o.brandSoft else Color.Transparent, label = "p")
    Column(modifier.fillMaxHeight().selectable(selected, role = Role.Tab, onClick = onClick), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        Box(Modifier.width(60.dp).height(30.dp).clip(RoundedCornerShape(15.dp)).background(pill), contentAlignment = Alignment.Center) {
            Box {
                Icon(t.icon, t.label, tint = tint, modifier = Modifier.size(24.dp))
                if (badge > 0) Box(Modifier.align(Alignment.TopEnd).offset(9.dp, (-5).dp).defaultMinSize(minWidth = 16.dp).height(16.dp).clip(RoundedCornerShape(8.dp))
                    .background(o.danger).padding(horizontal = 4.dp), contentAlignment = Alignment.Center) {
                    Text(if (badge > 99) "99+" else "$badge", color = Color.White, fontSize = 10.sp, fontWeight = FontWeight.Bold, lineHeight = 10.sp)
                }
            }
        }
        Text(t.label, color = tint, fontSize = 11.5.sp, fontWeight = if (selected) FontWeight.Bold else FontWeight.Medium, maxLines = 1, modifier = Modifier.padding(top = 3.dp))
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
private fun ActivityTab(vm: AppViewModel, line: LineState, onCall: (String) -> Unit, onMessage: (String) -> Unit, onOpen: (String) -> Unit, onProfile: () -> Unit, bottom: Dp, onDial: (String?) -> Unit,
                        onGetNumber: () -> Unit, onOpenRecordings: () -> Unit = {}, onOpenTranscripts: () -> Unit = {}) {
    val ctx = LocalContext.current
    val recents by vm.recents.collectAsState()
    val contacts by vm.contacts.collectAsState()
    val nameFor = remember(contacts) { { n: String -> vm.nameFor(n) } }
    val photoFor = remember(contacts) { { n: String -> vm.contactFor(n)?.photo } }
    HomeScreen(line, recents, nameFor, photoFor,
        RecentActions(onCall, onMessage, { ctx.saveToPhoneContacts(it) }, { ctx.copyToClipboard("Number", it); vm.emitToast("Number copied") }, { vm.deleteCall(it) }, onOpen, onOpenRecordings, onOpenTranscripts),
        onProfile, line.userName,
        onLineCall = { onDial(null) }, onLineText = { onMessage("") },
        onShare = { line.number?.let { ctx.shareText("My Otodial number", "Reach me at ${Phone.pretty(it)}") } },
        onReconnect = { Engine.reconnect(ctx) }, onGetNumber = onGetNumber, bottomPadding = bottom)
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
private fun MeTab(vm: AppViewModel, registration: String, themeMode: String, onThemeMode: (String) -> Unit, onGoogle: () -> Unit, bottom: Dp, onSupport: () -> Unit,
                  push: (Route) -> Unit, onRecordings: () -> Unit = {}, onTranscripts: () -> Unit = {}) {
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
            onBuyNumber = { push(Route.BuyNumber) }, onBilling = { push(Route.Billing) }, onTeam = { push(Route.Team) }, onVerify = { push(Route.Kyc) },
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
            onLinkGoogle = onGoogle, onSupport = onSupport, onPrivacy = { push(Route.Browser(webUrl("/privacy"), "Privacy Policy", BrowserPurpose.PAGE)) },
            onSignOut = { vm.signOut() },
            onEditProfile = { push(Route.EditProfile) }, onSetup = { push(Route.Setup) }, onVerifyEmail = { push(Route.VerifyEmail) },
            onRecordings = onRecordings,
            onTranscripts = onTranscripts,
        ), bottom)
}


// ----------------------------------------------------------------------------- v1.3 account bindings

@Composable
private fun BillingTab(vm: AppViewModel, push: (Route) -> Unit, pop: () -> Unit, onSupport: () -> Unit, startAtWallet: Boolean = false) {
    val scope = rememberCoroutineScope()
    val plans by vm.plans.collectAsState()
    val sub by vm.subscription.collectAsState()
    val invoices by vm.invoices.collectAsState()
    val error by vm.billingError.collectAsState()
    val account by vm.account.collectAsState()
    val usage by vm.dialerUsage.collectAsState()
    val wallet by vm.wallet.collectAsState()
    val seatAvailable by vm.seatAvailable.collectAsState()
    var busy by remember { mutableStateOf<String?>(null) }
    LaunchedEffect(Unit) { vm.loadBilling() }
    fun open(planId: String?, portal: Boolean, title: String, purpose: BrowserPurpose) {
        if (busy != null) return
        busy = planId ?: "portal"
        scope.launch {
            try {
                val (url, err) = vm.checkoutUrl(planId, null, portal)
                if (url != null) push(Route.Browser(url, title, purpose)) else vm.emitToast(err ?: "Couldn't start checkout. Please try again.")
            } finally { busy = null }
        }
    }
    BillingScreen(plans, emptyList(), sub, account, invoices, error, busy, BillingActions(
        onBack = pop, onRefresh = { vm.loadBilling() },
        onChoosePlan = { p -> open(p.id, false, "Checkout · " + p.displayName, BrowserPurpose.CHECKOUT) },
        onManage = { open(null, true, "Manage billing", BrowserPurpose.PORTAL) },
        onInvoice = { inv -> (inv.hostedUrl ?: inv.pdfUrl)?.let { push(Route.Browser(it, "Receipt", BrowserPurpose.INVOICE)) } },
        onSupport = onSupport,
        onTopup = { amount ->
            if (busy == null) {
                busy = "topup:" + amount
                scope.launch {
                    try {
                        val (url, err) = vm.walletTopupUrl(amount)
                        if (url != null) push(Route.Browser(url, "Wallet top-up · $" + amount, BrowserPurpose.CHECKOUT))
                        else vm.emitToast(err ?: "Couldn't start the wallet top-up.")
                    } finally { busy = null }
                }
            }
        },
        onTeam = { push(Route.Team) },
        onNumbers = { push(Route.BuyNumber) },
        onChangePlan = onSupport,
    ), usage = usage, wallet = wallet, seatAvailable = seatAvailable, startAtWallet = startAtWallet)
}

class BillingNav(val openBilling: () -> Unit, val openWallet: () -> Unit, val openTeam: () -> Unit)
val LocalBillingNav = staticCompositionLocalOf { BillingNav({}, {}, {}) }

@Composable
private fun PaymentTab(vm: AppViewModel, r: Route.Payment, onDone: (Boolean) -> Unit) {
    val account by vm.account.collectAsState()
    var state by remember { mutableIntStateOf(if (r.cancelled) 3 else 0) }
    var attempt by remember { mutableIntStateOf(0) }
    LaunchedEffect(attempt) {
        if (r.cancelled) return@LaunchedEffect
        state = 0
        val ok = when (r.kind) {
            "wallet" -> vm.confirmWalletTopup(r.sessionId)
            "addon" -> { vm.loadAccount(); vm.loadBilling(); true }
            else -> vm.awaitActivation(r.prevPlan, r.wasActive).also { vm.loadDialerUsage() }
        }
        state = if (ok) 1 else 2
    }
    BackHandler(state != 0) { onDone(state == 1) }
    PaymentResultScreen(r.kind, state, com.otodial.app.data.PlanKeys.display(account?.planName), onDone = { onDone(state == 1) }, onRetry = { attempt++ })
}

@Composable
private fun BuyNumberTab(vm: AppViewModel, onBack: () -> Unit, onPlans: () -> Unit, onDone: () -> Unit) {
    val countries by vm.numberCountries.collectAsState()
    val account by vm.account.collectAsState()
    val usage by vm.dialerUsage.collectAsState()
    val numbers by vm.numbers.collectAsState()
    val nav = LocalBillingNav.current
    LaunchedEffect(Unit) { vm.loadNumberCountries(); vm.loadDialerUsage() }
    BuyNumberScreen(countries, account?.active == true || usage?.fairUse == true || vm.demo, { q, c -> vm.searchNumbers(q, c) }, { n -> vm.buyNumber(n.phone, n.countryCode) },
        onBack = onBack, onPlans = onPlans, onDone = { onDone() },
        usage = usage,
        onBuyExtra = { n -> vm.buyNumber(n.phone, n.countryCode, confirmExtra = true) },
        onWallet = nav.openWallet,
        lastBuyError = { vm.lastNumberError })
}

@Composable
private fun KycTab(vm: AppViewModel, onBack: () -> Unit) {
    val profile by vm.profile.collectAsState()
    val user by vm.user.collectAsState()
    val account by vm.account.collectAsState()
    LaunchedEffect(Unit) { vm.loadProfile() }
    val p = profile
    if (p == null && !vm.demo) { Column(Modifier.fillMaxSize().background(Oto.c.bg)) { ScreenTopBar("Identity verification", onBack); Loading() }; return }
    val status = p?.kyc ?: com.otodial.app.data.KycStatus(account?.kyc ?: com.otodial.app.data.KycState.NOT_SUBMITTED)
    key(status.state) {
        KycScreen(status, p?.let { listOf(it.firstName, it.lastName).filter { s -> s.isNotBlank() }.joinToString(" ").ifBlank { it.name } } ?: user?.name.orEmpty(),
            p?.country.orEmpty(), { f, prog -> vm.submitKyc(f, prog) }, onBack = onBack, onDone = onBack)
    }
}

@Composable
private fun EditProfileTab(vm: AppViewModel, onBack: () -> Unit, onForgot: () -> Unit) {
    val profile by vm.profile.collectAsState()
    val user by vm.user.collectAsState()
    LaunchedEffect(Unit) { vm.loadProfile() }
    EditProfileScreen(profile, user?.name.orEmpty(), user?.email.orEmpty(), user?.photo,
        onSave = { f, l, ph, c -> vm.updateProfile(f, l, ph, c) }, onPhoto = { vm.uploadPhoto(it) },
        onChangePassword = { c, n, k -> vm.changePassword(c, n, k) }, onBack = onBack, onForgot = onForgot)
}

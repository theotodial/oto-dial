package com.otodial.app.ui

import android.Manifest
import android.content.pm.PackageManager
import androidx.activity.compose.BackHandler
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.*
import androidx.compose.animation.core.*
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.outlined.Chat
import androidx.compose.material.icons.automirrored.rounded.Chat
import androidx.compose.material.icons.outlined.*
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import com.otodial.app.Prefs
import com.otodial.app.data.AppViewModel
import com.otodial.app.data.DemoData
import com.otodial.app.data.Phone
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import kotlinx.coroutines.delay

enum class Tab(val label: String, val icon: ImageVector, val selectedIcon: ImageVector) {
    KEYPAD("Keypad", Icons.Outlined.Dialpad, Icons.Rounded.Dialpad),
    RECENTS("Recents", Icons.Outlined.History, Icons.Rounded.History),
    CONTACTS("Contacts", Icons.Outlined.People, Icons.Rounded.People),
    MESSAGES("Messages", Icons.AutoMirrored.Outlined.Chat, Icons.AutoMirrored.Rounded.Chat),
    SETTINGS("Settings", Icons.Outlined.Settings, Icons.Rounded.Settings),
}

sealed class Route {
    data object Home : Route()
    data class Contact(val number: String) : Route()
    data class Thread(val phone: String?) : Route()
}

sealed class AuthRoute { data object Welcome : AuthRoute(); data object Login : AuthRoute(); data object Signup : AuthRoute() }

/** External navigation requests (notification actions, tel: links, shortcuts). */
data class NavRequest(val tab: Tab? = null, val dial: String? = null, val autoCall: Boolean = false, val text: String? = null, val showCall: Boolean = false, val nonce: Long = System.nanoTime())

@Composable
fun AppRoot(vm: AppViewModel, nav: NavRequest?, locked: Boolean, onUnlock: () -> Unit, themeMode: String, onThemeMode: (String) -> Unit) {
    val ctx = LocalContext.current
    val loggedIn by vm.loggedIn.collectAsState()
    var onboarded by remember { mutableStateOf(Prefs.onboarded(ctx) || vm.demo) }
    val snackbar = remember { SnackbarHostState() }
    LaunchedEffect(Unit) { vm.toast.collect { snackbar.showSnackbar(it) } }
    LaunchedEffect(Unit) { Engine.messages.collect { snackbar.showSnackbar(it) } }

    Box(Modifier.fillMaxSize().background(MaterialTheme.colorScheme.background)) {
        AnimatedContent(
            targetState = when { locked -> 0; !loggedIn -> 1; !onboarded -> 2; else -> 3 },
            transitionSpec = { fadeIn(tween(350)) togetherWith fadeOut(tween(200)) }, label = "root",
        ) { stage ->
            when (stage) {
                0 -> LockScreen(onUnlock)
                1 -> AuthFlow(vm)
                2 -> OnboardingScreen { Prefs.setOnboarded(ctx, true); onboarded = true }
                else -> MainShell(vm, nav, themeMode, onThemeMode)
            }
        }
        SnackbarHost(snackbar, Modifier.align(Alignment.BottomCenter).navigationBarsPadding().padding(bottom = 88.dp)) {
            Snackbar(it, shape = RoundedCornerShape(16.dp), containerColor = MaterialTheme.colorScheme.inverseSurface)
        }
    }
}

@Composable
private fun AuthFlow(vm: AppViewModel) {
    var route by remember { mutableStateOf<AuthRoute>(AuthRoute.Welcome) }
    BackHandler(route != AuthRoute.Welcome) { route = AuthRoute.Welcome }
    AnimatedContent(route, transitionSpec = {
        if (targetState == AuthRoute.Welcome) (slideInHorizontally { -it / 4 } + fadeIn()) togetherWith (slideOutHorizontally { it / 3 } + fadeOut())
        else (slideInHorizontally { it / 3 } + fadeIn()) togetherWith (slideOutHorizontally { -it / 4 } + fadeOut())
    }, label = "auth") { r ->
        when (r) {
            AuthRoute.Welcome -> WelcomeScreen(onLogin = { route = AuthRoute.Login }, onSignup = { route = AuthRoute.Signup })
            AuthRoute.Login -> AuthScreen(vm, false, onBack = { route = AuthRoute.Welcome }, onSwitch = { route = AuthRoute.Signup })
            AuthRoute.Signup -> AuthScreen(vm, true, onBack = { route = AuthRoute.Welcome }, onSwitch = { route = AuthRoute.Login })
        }
    }
}

@Composable
private fun MainShell(vm: AppViewModel, nav: NavRequest?, themeMode: String, onThemeMode: (String) -> Unit) {
    val ctx = LocalContext.current
    var tab by rememberSaveable { mutableStateOf(Tab.KEYPAD) }
    val stack = remember { mutableStateListOf<Route>(Route.Home) }
    var dialPrefill by remember { mutableStateOf<String?>(null) }
    val call by Engine.call.collectAsState()
    val quality by Engine.quality.collectAsState()
    val registration by Engine.registration.collectAsState()
    val callerId by Engine.callerId.collectAsState()
    val contacts by vm.contacts.collectAsState()
    var callMinimized by remember { mutableStateOf(false) }
    val haptic = rememberHaptic()
    var pendingDial by remember { mutableStateOf<String?>(null) }

    val micLauncher = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok ->
        val n = pendingDial; pendingDial = null
        if (ok && n != null) Engine.dial(ctx, n) else if (!ok) vm.emitToast("Microphone access is needed to make calls")
    }
    val placeCall: (String) -> Unit = place@{ raw ->
        val e164 = Phone.e164(raw)
        if (e164 == null || !Phone.valid(raw)) { vm.emitToast("Enter a valid US or Canadian number"); return@place }
        if (vm.demo) { DemoData.demoCall(ctx, e164, vm.nameFor(e164)); callMinimized = false; return@place }
        callMinimized = false
        if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) != PackageManager.PERMISSION_GRANTED) {
            pendingDial = e164; micLauncher.launch(Manifest.permission.RECORD_AUDIO)
        } else Engine.dial(ctx, e164)
    }
    val openThread: (String?) -> Unit = { p -> stack.add(Route.Thread(p?.let { Phone.e164(it) ?: it })) }

    LaunchedEffect(nav?.nonce) {
        nav ?: return@LaunchedEffect
        nav.tab?.let { tab = it; while (stack.size > 1) stack.removeAt(stack.lastIndex) }
        nav.dial?.let {
            tab = Tab.KEYPAD; while (stack.size > 1) stack.removeAt(stack.lastIndex)
            if (nav.autoCall) placeCall(it) else dialPrefill = it
        }
        nav.text?.let { openThread(it) }
        if (nav.showCall) callMinimized = false
    }
    LaunchedEffect(call?.id) { if (call != null) callMinimized = false }
    LaunchedEffect(call?.state) { if (call?.state == CallState.ACTIVE) haptic(Haptic.CONFIRM) }

    BackHandler(stack.size > 1) { stack.removeAt(stack.lastIndex) }
    BackHandler(stack.size == 1 && tab != Tab.KEYPAD) { tab = Tab.KEYPAD }

    Box(Modifier.fillMaxSize()) {
        val top = stack.last()
        AnimatedContent(top, transitionSpec = {
            val forward = targetState != Route.Home && initialState == Route.Home || (targetState is Route.Thread && initialState is Route.Contact)
            if (forward) (slideInHorizontally(tween(320, easing = FastOutSlowInEasing)) { it } + fadeIn(tween(200))) togetherWith (slideOutHorizontally(tween(320)) { -it / 5 } + fadeOut(tween(250)))
            else (slideInHorizontally(tween(320)) { -it / 5 } + fadeIn(tween(250))) togetherWith (slideOutHorizontally(tween(300, easing = FastOutSlowInEasing)) { it } + fadeOut(tween(200)))
        }, label = "stack") { r ->
            when (r) {
                Route.Home -> Scaffold(
                    containerColor = MaterialTheme.colorScheme.background,
                    contentWindowInsets = WindowInsets(0),
                    topBar = { OngoingCallBanner(call, callMinimized, vm) { callMinimized = false } },
                    bottomBar = {
                        NavigationBar(containerColor = MaterialTheme.colorScheme.surfaceContainer, tonalElevation = 0.dp) {
                            val threads by vm.threads.collectAsState()
                            val recents by vm.recents.collectAsState()
                            val unread = threads.orEmpty().sumOf { it.unread }
                            Tab.entries.forEach { t ->
                                NavigationBarItem(
                                    selected = tab == t, onClick = { haptic(Haptic.TICK); tab = t },
                                    icon = {
                                        BadgedBox(badge = {
                                            if (t == Tab.MESSAGES && unread > 0) Badge { Text("$unread") }
                                        }) { Icon(if (tab == t) t.selectedIcon else t.icon, t.label) }
                                    },
                                    label = { Text(t.label, fontWeight = if (tab == t) FontWeight.SemiBold else FontWeight.Normal) },
                                    colors = NavigationBarItemDefaults.colors(indicatorColor = MaterialTheme.colorScheme.primary.copy(alpha = 0.14f),
                                        selectedIconColor = MaterialTheme.colorScheme.primary, selectedTextColor = MaterialTheme.colorScheme.primary),
                                )
                            }
                        }
                    },
                ) { pad ->
                    Box(Modifier.padding(pad).consumeWindowInsets(pad)) {
                        AnimatedContent(tab, transitionSpec = {
                            (fadeIn(tween(220, delayMillis = 60)) + scaleIn(tween(260), initialScale = 0.98f)) togetherWith fadeOut(tween(120))
                        }, label = "tab") { t ->
                            when (t) {
                                Tab.KEYPAD -> KeypadScreen(vm, dialPrefill, registration, callerId, onCall = placeCall, onMessage = openThread, onOpenSettings = { tab = Tab.SETTINGS })
                                Tab.RECENTS -> RecentsScreen(vm, onCall = placeCall, onMessage = openThread, onOpenContact = { stack.add(Route.Contact(it)) })
                                Tab.CONTACTS -> ContactsScreen(vm, onCall = placeCall, onOpen = { stack.add(Route.Contact(it)) })
                                Tab.MESSAGES -> ThreadsScreen(vm, onOpen = openThread, onNew = { openThread(null) })
                                Tab.SETTINGS -> SettingsScreen(vm, registration, themeMode, onThemeMode)
                            }
                        }
                    }
                }
                is Route.Contact -> ContactDetailScreen(vm, r.number, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall, onMessage = openThread)
                is Route.Thread -> ThreadScreen(vm, r.phone, onBack = { stack.removeAt(stack.lastIndex) }, onCall = placeCall, onOpenContact = { stack.add(Route.Contact(it)) })
            }
        }

        // Full-screen call UI on top of everything.
        val c = call
        AnimatedVisibility(c != null && !callMinimized,
            enter = slideInVertically(tween(380, easing = FastOutSlowInEasing)) { it / 2 } + fadeIn(tween(250)),
            exit = slideOutVertically(tween(300)) { it / 2 } + fadeOut(tween(250))) {
            var last by remember { mutableStateOf(c) }
            if (c != null) last = c
            val shown = last ?: return@AnimatedVisibility
            val name = remember(shown.number, contacts) { shown.name ?: vm.nameFor(shown.number) }
            val photo = remember(shown.number, contacts) { vm.contactFor(shown.number)?.photo }
            BackHandler { if (shown.state == CallState.INCOMING && !shown.answered) Unit else callMinimized = true }
            if (shown.state == CallState.INCOMING && !shown.answered) {
                IncomingCallScreen(shown, name, photo,
                    onAnswer = {
                        if (vm.demo) DemoData.demoAnswer() else if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.RECORD_AUDIO) == PackageManager.PERMISSION_GRANTED) Engine.answer(ctx)
                        else { vm.emitToast("Allow microphone access to answer calls"); Engine.answer(ctx) }
                    },
                    onDecline = { if (vm.demo) DemoData.demoEnd() else Engine.decline(ctx) },
                    onQuickReply = { msg -> if (!vm.demo) { Engine.decline(ctx); vm.sendSms(shown.number, msg) } else DemoData.demoEnd(); vm.emitToast("Reply sent") })
            } else {
                InCallScreen(shown, name, photo, quality,
                    onHangup = { if (vm.demo) DemoData.demoEnd() else Engine.hangup(ctx) },
                    onMute = { if (vm.demo) DemoData.demoMute(it) else Engine.setMute(it) },
                    onHold = { if (vm.demo) DemoData.demoHold(it) else Engine.setHold(it) },
                    onDtmf = { Engine.dtmf(it) },
                    onSaveContact = { ctx.saveToPhoneContacts(shown.number, shown.name) },
                    onMinimize = { callMinimized = true })
            }
        }
    }
}

@Composable
private fun OngoingCallBanner(call: com.otodial.app.engine.ActiveCall?, minimized: Boolean, vm: AppViewModel, onOpen: () -> Unit) {
    AnimatedVisibility(call != null && minimized && call.state != CallState.ENDED, enter = expandVertically() + fadeIn(), exit = shrinkVertically() + fadeOut()) {
        val c = call ?: return@AnimatedVisibility
        var now by remember { mutableLongStateOf(android.os.SystemClock.elapsedRealtime()) }
        LaunchedEffect(c.state) { while (true) { now = android.os.SystemClock.elapsedRealtime(); delay(1000) } }
        val status = if (c.state == CallState.ACTIVE && c.connectedAtElapsed > 0) Fmt.timer((now - c.connectedAtElapsed) / 1000) else if (c.state == CallState.INCOMING) "Incoming" else "Calling…"
        Row(Modifier.fillMaxWidth().background(Brand.Emerald600).clickable(onClick = onOpen).statusBarsPadding().padding(horizontal = 20.dp, vertical = 10.dp),
            verticalAlignment = Alignment.CenterVertically) {
            Icon(Icons.Rounded.Call, null, tint = Color.White, modifier = Modifier.size(18.dp))
            Spacer(Modifier.width(10.dp))
            Text("${c.name ?: vm.nameFor(c.number) ?: Phone.pretty(c.number)}  ·  $status", color = Color.White, style = MaterialTheme.typography.labelLarge, modifier = Modifier.weight(1f))
            Text("Return to call", color = Color.White.copy(alpha = 0.85f), style = MaterialTheme.typography.labelMedium)
        }
    }
}

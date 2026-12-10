package com.otodial.app

import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.test.junit4.createComposeRule
import androidx.compose.ui.test.onRoot
import androidx.compose.ui.unit.dp
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import com.github.takahirom.roborazzi.captureRoboImage
import com.otodial.app.data.*
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Quality
import com.otodial.app.ui.*
import org.junit.Rule
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import org.robolectric.annotation.GraphicsMode

/**
 * Renders every screen in Light and Dark on the JVM (no emulator/KVM needed).
 * Run: ./gradlew :app:recordRoborazziDebug -PscreensDir=… (output set via OTODIAL_SCREENS_DIR).
 */
@RunWith(RobolectricTestRunner::class)
@GraphicsMode(GraphicsMode.Mode.NATIVE)
@Config(sdk = [34], qualifiers = "w400dp-h860dp-xhdpi", application = android.app.Application::class)
class ScreenshotTest {
    @get:Rule val rule = createComposeRule()

    private val now = System.currentTimeMillis()
    private val H = 3_600_000L
    private val user = User("u", "Oto Dial", "oto@otodial.com", true)
    private val account = Account("Pro", true, 2840.0, 4000.0, true, "verified")
    private val numbers = listOf("+14155550100", "+16465550188")
    private val contacts = listOf("Ava Thompson" to "+14155550142", "Benjamin Carter" to "+12125550199", "Chloe Martinez" to "+13105550117",
        "Daniel Kim" to "+16465550123", "Emma Wilson" to "+17185550186", "Grace Lee" to "+12065550135", "Liam Patel" to "+19175550111")
        .mapIndexed { i, (n, p) -> Contact("k$i", "$i", n, p, "Mobile", null, false, if (i % 3 == 0) "otodial" else "phone") }
    private fun nameFor(n: String) = contacts.firstOrNull { Phone.key(it.number) == Phone.key(n) }?.name
    private val recents = listOf(
        CallItem("c1", "+14155550142", "inbound", "completed", now - 12 * 60_000, 312),
        CallItem("c2", "+13105550117", "outbound", "completed", now - 2 * H, 95),
        CallItem("c3", "+18005550199", "inbound", "no-answer", now - 3 * H, 0, "missed"),
        CallItem("c4", "+16465550123", "outbound", "completed", now - 5 * H, 1460),
        CallItem("c5", "+12065550135", "inbound", "completed", now - 26 * H, 64),
        CallItem("c6", "+15125550164", "outbound", "failed", now - 29 * H, 0),
    )
    private val threads = listOf(
        SmsThread("t1", "+14155550142", "Perfect, see you at 3 then", now - 9 * 60_000, 2),
        SmsThread("t2", "+13105550117", "Thanks for the quick call earlier!", now - 3 * H),
        SmsThread("t3", "+16465550123", "Can you send over the contract?", now - 25 * H),
        SmsThread("t4", "+18005550199", "Your appointment is confirmed for Tuesday.", now - 50 * H),
    )
    private val messages = listOf(
        SmsMessage("m1", "Hi! Are we still on for the walkthrough tomorrow?", false, "received", now - 25 * H),
        SmsMessage("m2", "Yes, 3pm works great. I'll bring the floor plans.", true, "delivered", now - 25 * H + 300_000),
        SmsMessage("m4", "Running about 5 minutes late, sorry!", true, "delivered", now - 15 * 60_000),
        SmsMessage("m5", "No worries at all", false, "received", now - 10 * 60_000),
        SmsMessage("m6", "Perfect, see you at 3 then", false, "received", now - 9 * 60_000),
        SmsMessage("m7", "Sending the address now", true, "failed", now - 60_000, "Not enough credits to send. Top up on otodial.com."),
    )
    private val line = LineState("registered", "+14155550100", numbers, account, user.name)
    private val perms = PermState(notifications = true, mic = true, contacts = true, fullScreen = false, battery = true)
    private val noop: (String) -> Unit = {}

    private fun render(name: String, mode: String, content: @Composable () -> Unit) {
        org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofSeconds(300))
        rule.mainClock.autoAdvance = false
        rule.setContent { OtodialTheme(mode) { content() } }
        rule.mainClock.advanceTimeBy(700)
        rule.onRoot().captureRoboImage("${System.getenv("OTODIAL_SCREENS_DIR") ?: "build/screens"}/${name}_$mode.png")
    }

    @Composable private fun Welcome() = WelcomeScreen({}, {}, {}, animate = false)
    @Composable private fun Login() = AuthFormScreen(false, { _, _, _ -> null }, {}, false, null, {}, {})
    @Composable private fun Signup() = AuthFormScreen(true, { _, _, _ -> null }, {}, false, "An account with this email already exists", {}, {})
    @Composable private fun Onboarding() = OnboardingScreen(listOf(
        OnboardItem(Icons.Rounded.Mic, "Microphone", "So callers can hear you", true) {},
        OnboardItem(Icons.Rounded.NotificationsActive, "Notifications", "Ring for incoming calls and texts", true) {},
        OnboardItem(Icons.Rounded.Fullscreen, "Lock-screen calls", "Answer calls even when your phone is locked", false) {},
        OnboardItem(Icons.Rounded.BatteryChargingFull, "Unrestricted battery", "Stops Android delaying your calls", false) {},
    )) {}
    /** Screen content above the docked bottom bar, exactly like MainShell lays it out. */
    @Composable private fun Shell(tab: Tab, content: @Composable () -> Unit) = Column(Modifier.fillMaxSize()) {
        Box(Modifier.weight(1f).fillMaxWidth()) { content() }
        BottomBar(tab, {}, null, unreadOverride = 2)
    }
    @Composable private fun Home() = Shell(Tab.ACTIVITY) {
        HomeScreen(line, recents, ::nameFor, { null }, RecentActions(noop, noop, noop, noop, noop, noop), {}, user.name, {}, {}, {}, {}, {}, 16.dp)
    }
    @Composable private fun Dialer() = Shell(Tab.DIALER) {
        DialerScreen("4155550", numbers, "+14155550100", contacts, null, { null }, { null }, noop, noop, noop, noop, {})
    }
    @Composable private fun DialerEmpty() = Shell(Tab.DIALER) {
        DialerScreen(null, numbers, "+14155550100", contacts, null, { null }, { null }, noop, noop, noop, noop, {})
    }
    @Composable private fun People() = Shell(Tab.PEOPLE) {
        PeopleScreen(contacts, listOf(Favorite("+14155550142", "Ava Thompson"), Favorite("+13105550117", "Chloe Martinez"), Favorite("+16465550123", "Daniel Kim"), Favorite("+12065550135", "Grace Lee")),
            true, ::nameFor, { null }, {}, noop, noop, {}, {}, user.name, 16.dp)
    }
    @Composable private fun Contact() = ContactDetailScreen("+14155550142", "Ava Thompson", null, "Mobile", true, false, recents.filter { it.number == "+14155550142" } + recents[0].copy(id = "x", direction = "outbound", createdAt = now - 48 * H),
        {}, {}, {}, {}, {}, {}, {}, {})
    @Composable private fun Inbox() = Shell(Tab.INBOX) {
        InboxScreen(threads, ::nameFor, { null }, {}, {}, {}, {}, user.name, true, 16.dp)
    }
    @Composable private fun Thread() = ThreadScreen("+14155550142", "Ava Thompson", null, messages, null, contacts, "+14155550100", noop, noop, {}, noop, noop, {})
    private fun profileActions() = ProfileActions(noop, noop, noop, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {}, {})
    @Composable private fun Profile(acc: Account? = account) = Shell(Tab.PROFILE) {
        ProfileScreen(user, acc, numbers, "registered", "google", false, "system", perms, ProfileSettings(true, true, true, true, false, true), "1.2.0", profileActions(), 16.dp)
    }
    private val tickets = listOf(
        SupportTicket("65f0a1b2c3d4e5f6a7b8c9d0", "number_issue", "Number issue", "My new number doesn't ring when someone calls it from a landline.", "in_progress", "high", now - 5 * H, now - 2 * H,
            listOf(TicketReply("r1", "Thanks for flagging this. We've re-synced your number. Could you try one more call?", true, "Otodial Support", now - 2 * H))),
        SupportTicket("65e0a1b2c3d4e5f6a7b8c9d1", "billing_issue", "Billing issue", "I was charged twice for my Pro plan this month.", "resolved", "medium", now - 6 * 24 * H, now - 5 * 24 * H),
        SupportTicket("65d0a1b2c3d4e5f6a7b8c9d2", "general", "General support", "How do I port my existing number to Otodial?", "open", "low", now - 30 * 60_000, now - 30 * 60_000),
    )
    @Composable private fun Support() = SupportListScreen(tickets, null, {}, {}, {}, {})
    @Composable private fun SupportNew() = NewTicketScreen(user.name, user.email, numbers.first(), {}, { _, _, _ -> null })
    @Composable private fun SupportSent() = TicketSentScreen(tickets[0], {}, {})
    @Composable private fun SupportDetail() = TicketDetailScreen(tickets[0], {}, { null })
    private val inCall get() = ActiveCall("c", "outbound", "+13105550117", "Chloe Martinez", null, CallState.ACTIVE, connectedAtElapsed = android.os.SystemClock.elapsedRealtime() - 127_000, answered = true)
    @Composable private fun Incoming() = IncomingCallScreen(ActiveCall("i", "inbound", "+14155550142", "Ava Thompson", "+14155550100", CallState.INCOMING), "Ava Thompson", null, {}, {}, {}, animate = false)
    @Composable private fun Dialing() = InCallScreen(inCall.copy(state = CallState.RINGING, connectedAtElapsed = 0), "Chloe Martinez", null, null, "earpiece", listOf("earpiece", "speaker"), null,
        {}, {}, {}, {}, {}, {}, {}, animate = false)
    @Composable private fun InCall() = InCallScreen(inCall, "Chloe Martinez", null, Quality(3, 182, 6, 0.2, "srflx"), "speaker", listOf("earpiece", "speaker", "bluetooth"), "Pixel Buds",
        {}, {}, {}, {}, {}, {}, {}, animate = false)
    @Composable private fun InCallKeypad() = InCallScreen(inCall, "Chloe Martinez", null, Quality(4, 48, 3, 0.0, "host"), "earpiece", listOf("earpiece", "speaker"), null,
        {}, {}, {}, {}, {}, {}, {}, keypadInitially = true, initialDigits = "1042#", animate = false)

    @Test fun welcome_light() = render("01_welcome", "light") { Welcome() }
    @Test fun welcome_dark() = render("01_welcome", "dark") { Welcome() }
    @Test fun login_light() = render("02_login", "light") { Login() }
    @Test fun login_dark() = render("02_login", "dark") { Login() }
    @Test fun signup_light() = render("03_signup", "light") { Signup() }
    @Test fun signup_dark() = render("03_signup", "dark") { Signup() }
    @Test fun onboarding_light() = render("04_onboarding", "light") { Onboarding() }
    @Test fun onboarding_dark() = render("04_onboarding", "dark") { Onboarding() }
    @Test fun home_light() = render("05_activity", "light") { Home() }
    @Test fun home_dark() = render("05_activity", "dark") { Home() }
    @Test fun dialer_light() = render("06_dialer", "light") { Dialer() }
    @Test fun dialer_dark() = render("06_dialer", "dark") { Dialer() }
    @Test fun people_light() = render("07_people", "light") { People() }
    @Test fun people_dark() = render("07_people", "dark") { People() }
    @Test fun contact_light() = render("08_contact", "light") { Contact() }
    @Test fun contact_dark() = render("08_contact", "dark") { Contact() }
    @Test fun inbox_light() = render("09_inbox", "light") { Inbox() }
    @Test fun inbox_dark() = render("09_inbox", "dark") { Inbox() }
    @Test fun thread_light() = render("10_thread", "light") { Thread() }
    @Test fun thread_dark() = render("10_thread", "dark") { Thread() }
    @Test fun profile_light() = render("11_profile", "light") { Profile() }
    @Test fun profile_dark() = render("11_profile", "dark") { Profile() }
    @Test fun dialer_empty_light() = render("06b_dialer_empty", "light") { DialerEmpty() }
    @Test fun dialer_empty_dark() = render("06b_dialer_empty", "dark") { DialerEmpty() }
    @Test fun profile_nan_credits() = render("11b_profile_nan_credits", "light") { Profile(Account("Unlimited", true, Double.NaN, Double.NaN, true, null)) }
    @Test fun profile_no_account_dark() = render("11c_profile_no_account", "dark") { Profile(null) }
    @Test fun support_light() = render("16_support", "light") { Support() }
    @Test fun support_dark() = render("16_support", "dark") { Support() }
    @Test fun support_new_light() = render("17_support_new", "light") { SupportNew() }
    @Test fun support_new_dark() = render("17_support_new", "dark") { SupportNew() }
    @Test fun support_sent_light() = render("18_support_sent", "light") { SupportSent() }
    @Test fun support_detail_light() = render("19_support_detail", "light") { SupportDetail() }
    @Test fun support_detail_dark() = render("19_support_detail", "dark") { SupportDetail() }
    @Test fun incoming_light() = render("12_incoming", "light") { Incoming() }
    @Test fun incoming_dark() = render("12_incoming", "dark") { Incoming() }
    @Test fun dialing_light() = render("13_dialing", "light") { Dialing() }
    @Test fun dialing_dark() = render("13_dialing", "dark") { Dialing() }
    @Test fun incall_light() = render("14_incall", "light") { InCall() }
    @Test fun incall_dark() = render("14_incall", "dark") { InCall() }
    @Test fun incall_keypad_light() = render("15_incall_keypad", "light") { InCallKeypad() }
    @Test fun incall_keypad_dark() = render("15_incall_keypad", "dark") { InCallKeypad() }
}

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
import androidx.compose.ui.test.hasSetTextAction
import androidx.compose.ui.test.hasText
import androidx.compose.ui.test.onFirst
import androidx.compose.ui.test.onLast
import androidx.compose.ui.test.performScrollTo
import androidx.compose.ui.test.performTextInput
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
    val rule = createComposeRule()
    private val auditSize = System.getenv("OTODIAL_AUDIT_SIZE")
    @get:Rule val rules: org.junit.rules.TestRule = org.junit.rules.RuleChain.outerRule(object : org.junit.rules.ExternalResource() {
        override fun before() {
            when (auditSize) {
                "small" -> org.robolectric.RuntimeEnvironment.setQualifiers("w360dp-h640dp-hdpi")
                "20x9" -> org.robolectric.RuntimeEnvironment.setQualifiers("w360dp-h800dp-hdpi")
                "large" -> org.robolectric.RuntimeEnvironment.setQualifiers("w430dp-h932dp-hdpi")
                "tall" -> org.robolectric.RuntimeEnvironment.setQualifiers("w360dp-h2200dp-mdpi")
            }
        }
    }).around(rule)

    private val now = System.currentTimeMillis()
    private val H = 3_600_000L
    private val user = User("u", "Oto Dial", "oto@otodial.com", true)
    private val account = Account("Super Plan", true, null, null, true, "verified")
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
        SmsMessage("m7", "Sending the address now", true, "failed", now - 60_000, DialerParse.usd(0.02).let { "Not enough wallet balance to send this message (" + it + "/segment). Top up your wallet in Plans & billing." }),
    )
    private val line = LineState("registered", "+14155550100", numbers, account, user.name)
    private val perms = PermState(notifications = true, mic = true, contacts = true, fullScreen = false, battery = true)
    private val noop: (String) -> Unit = {}

    private fun capture(name: String, mode: String, last: Boolean = false) {
        val path = (System.getenv("OTODIAL_SCREENS_DIR") ?: "build/screens") + "/" + name + "_" + mode + ".png"
        val roots = rule.onAllNodes(androidx.compose.ui.test.isRoot())
        if (last || (auditSize != null && roots.fetchSemanticsNodes().size > 1)) roots.onLast().captureRoboImage(path)
        else rule.onRoot().captureRoboImage(path)
    }

    private fun render(name: String, mode: String, content: @Composable () -> Unit) {
        org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofSeconds(300))
        rule.mainClock.autoAdvance = false
                rule.setContent { OtodialTheme(mode) { content() } }
        rule.mainClock.advanceTimeBy(if (auditSize != null && rule.onAllNodes(androidx.compose.ui.test.isRoot()).fetchSemanticsNodes().size > 1) 1500 else 700)
        capture(name, mode)
    }

    @Composable private fun Welcome() = WelcomeScreen({}, {}, {}, animate = false)
    @Composable private fun Login() = AuthFormScreen(false, { _, _, _ -> null }, {}, false, null, {}, {})
    @Composable private fun Signup() = SignupScreen({ null }, {}, false, null, {}, {}, {},
        initial = SignupForm("Oto", "Dial", "oto@otodial.com", "Otodial#2026", Countries.byIso("US")!!, "4155550100", true))
    @Composable private fun SignupErrors() = SignupScreen({ null }, {}, false, "An account with this email already exists. Sign in instead, or reset your password.", {}, {}, {},
        initial = SignupForm("", "", "oto@otodial", "short", Countries.byIso("TR")!!, "", false), showErrors = true)
    /** A real JPEG data URL (what the app uploads) so avatars render the photo path. */
    private val photo: String by lazy {
        val b = android.graphics.Bitmap.createBitmap(256, 256, android.graphics.Bitmap.Config.ARGB_8888)
        val c = android.graphics.Canvas(b)
        c.drawPaint(android.graphics.Paint().apply { shader = android.graphics.LinearGradient(0f, 0f, 256f, 256f, 0xFF0EA5E9.toInt(), 0xFF6366F1.toInt(), android.graphics.Shader.TileMode.CLAMP) })
        val p = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG).apply { color = 0xFFFDE2C8.toInt() }
        c.drawCircle(128f, 104f, 50f, p); c.drawOval(48f, 168f, 208f, 320f, p)
        Images.toDataUrl(b, 60_000)
    }
    private val unverified = User("u", "Oto Dial", "oto@otodial.com", false, firstName = "Oto")
    @Composable private fun Setup1() = SetupScreen("Oto", unverified.copy(verified = true), Account("Super Plan", true, 2500.0, 2500.0, true, null), emptyList(), {}, {})
    @Composable private fun Verify() = VerifyEmailScreen("oto@otodial.com", false, { true to "Sent" }, { false }, {}, {}, {}, initialCooldown = 38)
    @Composable private fun Forgot(stage: Int = 0) = ForgotPasswordScreen("oto@otodial.com", { null }, { _, _ -> null }, {}, {}, startStage = stage)
    private val billingActions = BillingActions({}, {}, {}, {}, {}, {}, {})
    @Composable private fun Billing(active: Boolean = true) = BillingScreen(DemoData.demoPlans(), DemoData.demoAddons(), if (active) DemoData.demoSubscription() else null,
        if (active) account else null, if (active) DemoData.demoInvoices() else emptyList(), null, null, billingActions,
        usage = if (active) DialerDemo.superUsage() else DialerUsage(false, walletUsd = 10.0), wallet = DialerDemo.wallet())
    @Composable private fun Checkout() = InAppBrowser("https://checkout.stripe.com/c/pay/cs_live_demo", "Checkout · Super Plan", BrowserPurpose.CHECKOUT, {}, { _, _ -> }, previewProgress = 0.62f)
    @Composable private fun Paid(state: Int) = PaymentResultScreen("plan", state, "Super Plan", {}, {})
    private val found = NumberSearchResult(DemoData.availableNumbers("415"))
    @Composable private fun BuyNumber(confirm: Boolean = false) = BuyNumberScreen(listOf(NumberCountry("US", "United States", true), NumberCountry("CA", "Canada", true)), true,
        { _, _ -> found }, { null }, {}, {}, {}, initialQuery = "415", initialResult = found, initialConfirm = if (confirm) found.numbers[1] else null)
    @Composable private fun BuyNoPlan() = BuyNumberScreen(emptyList(), false, { _, _ -> found }, { null }, {}, {}, {})
    @Composable private fun Bought() = BuyNumberScreen(emptyList(), true, { _, _ -> found }, { null }, {}, {}, {}, initialResult = found, initialBought = "+14155550147")
    private val kycFilled = KycForm(false, "Oto Dial", "1990-05-01", "drivers_license", "United States", "500 Market St", "San Francisco", "CA", "94105")
    @Composable private fun Kyc(step: KycStep, form: KycForm = kycFilled, camera: Boolean = false) =
        KycScreen(KycStatus(KycState.NOT_SUBMITTED), "Oto Dial", "United States", { _, _ -> null to "" }, {}, {}, startWizard = true, initialForm = form, initialStep = step, previewCamera = camera)
    @Composable private fun KycStatusScreen(s: KycStatus) = KycScreen(s, "Oto Dial", "United States", { _, _ -> null to "" }, {}, {})
    private val details get() = ProfileDetails("Oto", "Dial", "Oto Dial", "oto@otodial.com", "+14155550100", "United States", "", photo, KycStatus(KycState.APPROVED), true)
    @Composable private fun EditProfile() = EditProfileScreen(details, "Oto Dial", "oto@otodial.com", photo, { _, _, _, _ -> null }, { null }, { _, _, _ -> null }, {}, {})
    @Composable private fun ProfileNew() = Shell(Tab.PROFILE) {
        ProfileScreen(unverified.copy(photo = photo), Account("Super Plan", true, 1840.0, 2500.0, true, null), emptyList(), "registered", "password", false, "system", perms,
            ProfileSettings(true, true, true, true, false, true), "1.3.0", profileActions(), 16.dp)
    }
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

    // v1.3: account features (all native, in-app)
    @Test fun signup_errors_light() = render("03b_signup_errors", "light") { SignupErrors() }
    @Test fun signup_errors_dark() = render("03b_signup_errors", "dark") { SignupErrors() }
    @Test fun setup_light() = render("20_setup", "light") { Setup1() }
    @Test fun setup_dark() = render("20_setup", "dark") { Setup1() }
    @Test fun verify_light() = render("21_verify_email", "light") { Verify() }
    @Test fun verify_dark() = render("21_verify_email", "dark") { Verify() }
    @Test fun forgot_light() = render("22_forgot", "light") { Forgot() }
    @Test fun forgot_dark() = render("22_forgot", "dark") { Forgot() }
    @Test fun forgot_sent_light() = render("22b_forgot_sent", "light") { Forgot(1) }
    @Test fun forgot_reset_dark() = render("22c_forgot_reset", "dark") { Forgot(2) }
    @Test fun billing_light() = render("23_billing", "light") { Billing() }
    @Test fun billing_dark() = render("23_billing", "dark") { Billing() }
    @Test fun billing_noplan_light() = render("23b_billing_noplan", "light") { Billing(false) }
    @Test fun billing_noplan_dark() = render("23b_billing_noplan", "dark") { Billing(false) }
    @Test fun checkout_light() = render("24_checkout", "light") { Checkout() }
    @Test fun checkout_dark() = render("24_checkout", "dark") { Checkout() }
    @Test fun paid_light() = render("25_payment_done", "light") { Paid(1) }
    @Test fun paid_dark() = render("25_payment_done", "dark") { Paid(1) }
    @Test fun paying_light() = render("25b_payment_confirming", "light") { Paid(0) }
    @Test fun buy_light() = render("26_buy_number", "light") { BuyNumber() }
    @Test fun buy_dark() = render("26_buy_number", "dark") { BuyNumber() }
    @Test fun buy_confirm_light() = render("26b_buy_confirm", "light") { BuyNumber(true) }
    @Test fun buy_confirm_dark() = render("26b_buy_confirm", "dark") { BuyNumber(true) }
    @Test fun buy_noplan_light() = render("26c_buy_noplan", "light") { BuyNoPlan() }
    @Test fun bought_dark() = render("26d_bought", "dark") { Bought() }
    @Test fun bought_light() = render("26d_bought", "light") { Bought() }
    @Test fun kyc_details_light() = render("27_kyc_details", "light") { Kyc(KycStep.DETAILS) }
    @Test fun kyc_details_dark() = render("27_kyc_details", "dark") { Kyc(KycStep.DETAILS) }
    @Test fun kyc_docs_light() = render("27b_kyc_documents", "light") { Kyc(KycStep.DOCUMENTS, kycFilled.copy(idFront = photo)) }
    @Test fun kyc_docs_dark() = render("27b_kyc_documents", "dark") { Kyc(KycStep.DOCUMENTS, kycFilled.copy(idFront = photo)) }
    @Test fun kyc_selfie_light() = render("27c_kyc_selfie", "light") { Kyc(KycStep.SELFIE) }
    @Test fun kyc_selfie_dark() = render("27c_kyc_selfie", "dark") { Kyc(KycStep.SELFIE) }
    @Test fun kyc_live_dark() = render("27d_kyc_liveness", "dark") { Kyc(KycStep.SELFIE, camera = true) }
    @Test fun kyc_review_light() = render("27e_kyc_review", "light") { Kyc(KycStep.REVIEW, kycFilled.copy(idFront = photo, idBack = photo, selfie = photo,
        liveness = LivenessResult("and_x", now, true, 100, listOf("center", "turn_left", "turn_right", "hold")))) }
    @Test fun kyc_review_dark() = render("27e_kyc_review", "dark") { Kyc(KycStep.REVIEW, kycFilled.copy(idFront = photo, idBack = photo, selfie = photo,
        liveness = LivenessResult("and_x", now, true, 100, listOf("center", "turn_left", "turn_right", "hold")))) }
    @Test fun kyc_pending_light() = render("27f_kyc_pending", "light") { KycStatusScreen(KycStatus(KycState.PENDING, null, now - 2 * H, 0, "Oto Dial", "drivers_license")) }
    @Test fun kyc_pending_dark() = render("27f_kyc_pending", "dark") { KycStatusScreen(KycStatus(KycState.PENDING, null, now - 2 * H, 0, "Oto Dial", "drivers_license")) }
    @Test fun kyc_rejected_light() = render("27g_kyc_rejected", "light") { KycStatusScreen(KycStatus(KycState.REJECTED, "The ID photo is blurry. Please retake it in good light.", now - 30 * H, now - 4 * H, "Oto Dial", "passport")) }
    @Test fun edit_profile_light() = render("28_edit_profile", "light") { EditProfile() }
    @Test fun edit_profile_dark() = render("28_edit_profile", "dark") { EditProfile() }
    @Test fun profile_v13_light() = render("29_profile_setup", "light") { ProfileNew() }
    @Test fun profile_v13_dark() = render("29_profile_setup", "dark") { ProfileNew() }

    private var shotUsage: DialerUsage? = DialerDemo.superUsage()
    private var shotDraft: String? = null

    private fun render15(name: String, mode: String = "light", content: @Composable () -> Unit) {
        org.robolectric.shadows.ShadowSystemClock.advanceBy(java.time.Duration.ofSeconds(300))
        rule.mainClock.autoAdvance = false
                rule.setContent {
            OtodialTheme(mode) {
                androidx.compose.runtime.CompositionLocalProvider(LocalDialerUsage provides shotUsage) { content() }
            }
        }
        rule.mainClock.advanceTimeBy(700)
        shotDraft?.let { d ->
            rule.onNode(hasSetTextAction()).performTextInput(d)
            rule.mainClock.advanceTimeBy(700)
        }
        capture(name, mode, name.contains("number"))
    }

    @Test fun v15_home() = render15("30_v15_home") { Home() }
    @Test fun v15_home_basic_dark() { shotUsage = DialerDemo.basicUsage(); render15("30b_v15_home_basic", "dark") { Home() } }
    @Test fun v15_home_paused() { shotUsage = DialerDemo.superUsage().copy(paused = true); render15("30c_v15_home_paused") { Home() } }
    @Test fun v15_billing() = render15("31_v15_billing") { Billing() }
    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_plans_basic() {
        render15("31b_v15_billing_basic") {
            BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription().copy(planName = "Basic Plan"),
                account.copy(planName = "Basic Plan"), DemoData.demoInvoices(), null, null, billingActions,
                usage = DialerDemo.basicUsage(), wallet = DialerDemo.wallet())
        }
    }
    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_extras() {
        render15("31c_v15_extras") { Billing() }
    }
    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_basic_extras() {
        render15("31d_v15_extras_basic") {
            BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription().copy(planName = "Basic Plan"),
                account.copy(planName = "Basic Plan"), DemoData.demoInvoices(), null, null, billingActions,
                usage = DialerDemo.basicUsage(), wallet = DialerDemo.wallet())
        }
    }
    @Test fun v15_wallet() { render15("31e_v15_wallet") {
        BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription(), account, DemoData.demoInvoices(), null, null, billingActions,
            usage = DialerDemo.superUsage(), wallet = DialerDemo.wallet(), startAtWallet = true)
    } }
    @Test fun v15_team() = render15("32_v15_team") {
        TeamScreen(DialerDemo.team(true), false, false, null, null, null, "", "", {}, {}, TeamActions(onBack = {}))
    }
    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_team_invite() { render15("32b_v15_team_invite", "dark") {
        val t = DialerDemo.team(true)
        TeamScreen(t.copy(seatsUsed = 2, canInvite = true, minExtraSeats = 0, members = t.members.take(1)), false, false, null, null,
            TeamInvite("https://otodial.com/team/accept/demo", "ben@example.com", true), "ben@example.com", "", {}, {}, TeamActions(onBack = {}))
    } }
    @Test fun v15_team_basic() = render15("32c_v15_team_basic") {
        TeamScreen(DialerDemo.team(false), false, false, null, null, null, "", "", {}, {}, TeamActions(onBack = {}))
    }
    @Test fun v15_sms() { shotDraft = "Hi Ava, confirming our appointment for tomorrow at 3pm. Please let me know if you need anything else from me before then. Thanks so much for your time, looking forward to seeing you!"; render15("33_v15_sms") { Thread() } }
    @Test fun v15_sms_unicode() { shotUsage = DialerDemo.basicUsage(); shotDraft = "See you tomorrow 😊"; render15("33b_v15_sms_unicode", "dark") { Thread() } }
    @Test fun v15_inbox() = render15("33c_v15_inbox") { Inbox() }
    @Test fun v15_extra_number() = render15("34_v15_number_extra") {
        BuyNumberScreen(listOf(NumberCountry("US", "United States", true)), true, { _, _ -> found }, { null }, {}, {}, {},
            initialQuery = "415", initialResult = found, initialConfirm = found.numbers[1], onBuyExtra = { null })
    }
    @Test fun v15_profile() = render15("35_v15_profile") { Profile() }

    @Test fun audit_incoming_unknown() = render("40_incoming_unknown", "light") {
        IncomingCallScreen(ActiveCall("i2", "inbound", "+18005803101", null, "+14155550100", CallState.INCOMING), null, null, {}, {}, {}, animate = false)
    }
    @Test fun audit_calling_unknown() = render("41_calling_unknown", "dark") {
        InCallScreen(ActiveCall("c2", "outbound", "+18005803101", null, null, CallState.DIALING), null, null, null, "earpiece", listOf("earpiece", "speaker"), null,
            onHangup = {}, onMute = {}, onHold = {}, onDtmf = {}, onAudioRoute = {}, onSaveContact = {}, onMinimize = {})
    }
    @Test fun audit_hold() = render("42_call_hold", "light") {
        InCallScreen(inCall.copy(held = true), "Chloe Martinez", null, Quality(4, 48, 3, 0.0, "host"), "earpiece", listOf("earpiece", "speaker"), null,
            onHangup = {}, onMute = {}, onHold = {}, onDtmf = {}, onAudioRoute = {}, onSaveContact = {}, onMinimize = {})
    }
    @Test fun audit_conference() = render("43_conference", "dark") {
        ConferenceSheet("c", Api(androidx.compose.ui.platform.LocalContext.current), {})
    }
    @Test fun audit_empty_activity() = render("44_activity_empty", "light") {
        Shell(Tab.ACTIVITY) { HomeScreen(line.copy(numbers = emptyList(), callerId = null), emptyList(), ::nameFor, { null },
            RecentActions(noop, noop, noop, noop, noop, noop), {}, user.name, {}, {}, {}, {}, {}, 16.dp) }
    }
    @Test fun audit_empty_inbox() = render("45_inbox_empty", "dark") {
        Shell(Tab.INBOX) { InboxScreen(emptyList(), ::nameFor, { null }, {}, {}, {}, {}, user.name, true, 16.dp) }
    }
    @Test fun audit_people_empty() = render("46_people_empty", "light") {
        Shell(Tab.PEOPLE) { PeopleScreen(emptyList(), emptyList(), false, ::nameFor, { null }, {}, noop, noop, {}, {}, user.name, 16.dp) }
    }
    @Test fun audit_thread_error() = render("47_thread_error", "light") {
        ThreadScreen("+14155550142", "Ava Thompson", null, emptyList(), "Couldn't load messages. Check your connection.", contacts, "+14155550100", noop, noop, {}, noop, noop, {})
    }
    @Test fun audit_audio_routes() = render("48_audio_routes", "dark") {
        AudioRouteSheet("speaker", listOf("earpiece", "speaker"), null, {}, {})
    }

    @Test fun audit_launch() = render("00_launch", "light") { LaunchScreen() }
    @Test fun audit_new_message() = render("49_new_message", "light") {
        ThreadScreen(null, null, null, emptyList(), null, contacts, "+14155550100", noop, noop, {}, noop, noop, {})
    }
    @Test fun audit_recordings() = render("50_recordings", "light") { RecordingsScreen(onBack = {}) }
    @Test fun audit_transcripts() = render("51_transcripts", "light") { TranscriptsScreen(onBack = {}) }
    @Test fun audit_recording_sheet() = render("52_recording_sheet", "light") { CallRecordingSheet(recents.first(), "Ava Thompson", {}, {}) }
    @Test fun audit_transcript_sheet() = render("53_transcript_sheet", "dark") { TranscriptSheet("c1", "Ava Thompson", {}) }
    @Test fun audit_lock() = render("54_lock", "light") { LockScreen({}) }
    @Test fun audit_quick_replies() = render("55_incoming_replies", "light") {
        IncomingCallScreen(ActiveCall("i", "inbound", "+14155550142", "Ava Thompson", "+14155550100", CallState.INCOMING), "Ava Thompson", null, {}, {}, {}, animate = false)
        androidx.compose.runtime.LaunchedEffect(Unit) {}
    }
    @Test fun audit_long_dialer() = render("56_dialer_long", "dark") {
        Shell(Tab.DIALER) { DialerScreen("+4412345678901234", numbers, "+141555501000000", contacts, null, { null }, { null }, noop, noop, noop, noop, {}) }
    }

    @Test fun audit_system_splash() {
        val base = org.robolectric.RuntimeEnvironment.getApplication()
        val dir = java.io.File(System.getenv("OTODIAL_SCREENS_DIR") ?: "build/screens")
        dir.mkdirs()
        for (mode in listOf("light", "dark")) {
            val cfg = android.content.res.Configuration(base.resources.configuration)
            cfg.uiMode = (cfg.uiMode and android.content.res.Configuration.UI_MODE_NIGHT_MASK.inv()) or
                (if (mode == "dark") android.content.res.Configuration.UI_MODE_NIGHT_YES else android.content.res.Configuration.UI_MODE_NIGHT_NO)
            val ctx = android.view.ContextThemeWrapper(base.createConfigurationContext(cfg), R.style.Theme_Otodial_Splash)
            val attrs = ctx.obtainStyledAttributes(intArrayOf(android.R.attr.windowSplashScreenBackground, android.R.attr.windowSplashScreenAnimatedIcon, android.R.attr.windowSplashScreenIconBackgroundColor))
                        val bg = attrs.getColor(0, 0)
            val icon = attrs.getDrawable(1)!!
            val iconBg = attrs.getColor(2, 0)
            org.junit.Assert.assertTrue("Splash icon background must be absent, transparent, or match the splash", iconBg == 0 || iconBg == bg)
            attrs.recycle()
            val density = ctx.resources.displayMetrics.density
            val small = auditSize == "small"
            val w = ((if (small) 360 else 430) * density).toInt()
            val h = ((if (small) 640 else 932) * density).toInt()
            val bmp = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
            val c = android.graphics.Canvas(bmp)
            c.drawColor(bg)
            val size = (288 * density).toInt()
            icon.setBounds((w-size)/2, (h-size)/2, (w+size)/2, (h+size)/2)
            icon.draw(c)
            org.junit.Assert.assertEquals(bg, bmp.getPixel((w-size)/2, (h-size)/2))
            java.io.File(dir, "00_system_splash_" + mode + ".png").outputStream().use { bmp.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }

            val pre = androidx.core.content.ContextCompat.getDrawable(ctx, R.drawable.launch_background)!!
            val pb = android.graphics.Bitmap.createBitmap(w, h, android.graphics.Bitmap.Config.ARGB_8888)
            pre.setBounds(0, 0, w, h); pre.draw(android.graphics.Canvas(pb))
            java.io.File(dir, "00_pre12_splash_" + mode + ".png").outputStream().use { pb.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
        }
        val launcher = androidx.core.content.ContextCompat.getDrawable(base, R.mipmap.ic_launcher)!!
        val lb = android.graphics.Bitmap.createBitmap(432, 216, android.graphics.Bitmap.Config.ARGB_8888)
        val lc = android.graphics.Canvas(lb)
        lc.drawColor(android.graphics.Color.LTGRAY)
        launcher.setBounds(0, 0, 216, 216); launcher.draw(lc)
        val round = androidx.core.content.ContextCompat.getDrawable(base, R.mipmap.ic_launcher_round)!!
        round.setBounds(216, 0, 432, 216); round.draw(lc)
        java.io.File(dir, "00_launcher.png").outputStream().use { lb.compress(android.graphics.Bitmap.CompressFormat.PNG, 100, it) }
    }

    @Test fun profile_nan_credits_audit_dark() = render("11b_profile_nan_credits", "dark") { Profile(Account("Unlimited", true, Double.NaN, Double.NaN, true, null)) }

    @Test fun profile_no_account_dark_audit_light() = render("11c_profile_no_account", "light") { Profile(null) }

    @Test fun support_sent_light_audit_dark() = render("18_support_sent", "dark") { SupportSent() }

    @Test fun forgot_sent_light_audit_dark() = render("22b_forgot_sent", "dark") { Forgot(1) }

    @Test fun forgot_reset_dark_audit_light() = render("22c_forgot_reset", "light") { Forgot(2) }

    @Test fun paying_light_audit_dark() = render("25b_payment_confirming", "dark") { Paid(0) }

    @Test fun buy_noplan_light_audit_dark() = render("26c_buy_noplan", "dark") { BuyNoPlan() }

    @Test fun kyc_live_dark_audit_light() = render("27d_kyc_liveness", "light") { Kyc(KycStep.SELFIE, camera = true) }

    @Test fun kyc_rejected_light_audit_dark() = render("27g_kyc_rejected", "dark") { KycStatusScreen(KycStatus(KycState.REJECTED, "The ID photo is blurry. Please retake it in good light.", now - 30 * H, now - 4 * H, "Oto Dial", "passport")) }

    @Test fun v15_home_audit_dark() = render15("30_v15_home", "dark") { Home() }

    @Test fun v15_home_basic_dark_audit_light() { shotUsage = DialerDemo.basicUsage(); render15("30b_v15_home_basic", "light") { Home() } }

    @Test fun v15_home_paused_audit_dark() { shotUsage = DialerDemo.superUsage().copy(paused = true); render15("30c_v15_home_paused", "dark") { Home() } }

    @Test fun v15_billing_audit_dark() = render15("31_v15_billing", "dark") { Billing() }

    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_plans_basic_audit_dark() {
        render15("31b_v15_billing_basic", "dark") {
            BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription().copy(planName = "Basic Plan"),
                account.copy(planName = "Basic Plan"), DemoData.demoInvoices(), null, null, billingActions,
                usage = DialerDemo.basicUsage(), wallet = DialerDemo.wallet())
        }
    }

    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_extras_audit_dark() {
        render15("31c_v15_extras", "dark") { Billing() }
    }

    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_billing_basic_extras_audit_dark() {
        render15("31d_v15_extras_basic", "dark") {
            BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription().copy(planName = "Basic Plan"),
                account.copy(planName = "Basic Plan"), DemoData.demoInvoices(), null, null, billingActions,
                usage = DialerDemo.basicUsage(), wallet = DialerDemo.wallet())
        }
    }

    @Test fun v15_wallet_audit_dark() { render15("31e_v15_wallet", "dark") {
        BillingScreen(DemoData.demoPlans(), emptyList(), DemoData.demoSubscription(), account, DemoData.demoInvoices(), null, null, billingActions,
            usage = DialerDemo.superUsage(), wallet = DialerDemo.wallet(), startAtWallet = true)
    } }

    @Test fun v15_team_audit_dark() = render15("32_v15_team", "dark") {
        TeamScreen(DialerDemo.team(true), false, false, null, null, null, "", "", {}, {}, TeamActions(onBack = {}))
    }

    @Config(sdk = [34], qualifiers = "w400dp-h2400dp-mdpi", application = android.app.Application::class)
    @Test fun v15_team_invite_audit_light() { render15("32b_v15_team_invite", "light") {
        val t = DialerDemo.team(true)
        TeamScreen(t.copy(seatsUsed = 2, canInvite = true, minExtraSeats = 0, members = t.members.take(1)), false, false, null, null,
            TeamInvite("https://otodial.com/team/accept/demo", "ben@example.com", true), "ben@example.com", "", {}, {}, TeamActions(onBack = {}))
    } }

    @Test fun v15_team_basic_audit_dark() = render15("32c_v15_team_basic", "dark") {
        TeamScreen(DialerDemo.team(false), false, false, null, null, null, "", "", {}, {}, TeamActions(onBack = {}))
    }

    @Test fun v15_sms_audit_dark() { shotDraft = "Hi Ava, confirming our appointment for tomorrow at 3pm. Please let me know if you need anything else from me before then. Thanks so much for your time, looking forward to seeing you!"; render15("33_v15_sms", "dark") { Thread() } }

    @Test fun v15_sms_unicode_audit_light() { shotUsage = DialerDemo.basicUsage(); shotDraft = "See you tomorrow 😊"; render15("33b_v15_sms_unicode", "light") { Thread() } }

    @Test fun v15_inbox_audit_dark() = render15("33c_v15_inbox", "dark") { Inbox() }

    @Test fun v15_extra_number_audit_dark() = render15("34_v15_number_extra", "dark") {
        BuyNumberScreen(listOf(NumberCountry("US", "United States", true)), true, { _, _ -> found }, { null }, {}, {}, {},
            initialQuery = "415", initialResult = found, initialConfirm = found.numbers[1], onBuyExtra = { null })
    }

    @Test fun v15_profile_audit_dark() = render15("35_v15_profile", "dark") { Profile() }

    @Test fun audit_incoming_unknown_audit_dark() = render("40_incoming_unknown", "dark") {
        IncomingCallScreen(ActiveCall("i2", "inbound", "+18005803101", null, "+14155550100", CallState.INCOMING), null, null, {}, {}, {}, animate = false)
    }

    @Test fun audit_calling_unknown_audit_light() = render("41_calling_unknown", "light") {
        InCallScreen(ActiveCall("c2", "outbound", "+18005803101", null, null, CallState.DIALING), null, null, null, "earpiece", listOf("earpiece", "speaker"), null,
            onHangup = {}, onMute = {}, onHold = {}, onDtmf = {}, onAudioRoute = {}, onSaveContact = {}, onMinimize = {})
    }

    @Test fun audit_hold_audit_dark() = render("42_call_hold", "dark") {
        InCallScreen(inCall.copy(held = true), "Chloe Martinez", null, Quality(4, 48, 3, 0.0, "host"), "earpiece", listOf("earpiece", "speaker"), null,
            onHangup = {}, onMute = {}, onHold = {}, onDtmf = {}, onAudioRoute = {}, onSaveContact = {}, onMinimize = {})
    }

    @Test fun audit_conference_audit_light() = render("43_conference", "light") {
        ConferenceSheet("c", Api(androidx.compose.ui.platform.LocalContext.current), {})
    }

    @Test fun audit_empty_activity_audit_dark() = render("44_activity_empty", "dark") {
        Shell(Tab.ACTIVITY) { HomeScreen(line.copy(numbers = emptyList(), callerId = null), emptyList(), ::nameFor, { null },
            RecentActions(noop, noop, noop, noop, noop, noop), {}, user.name, {}, {}, {}, {}, {}, 16.dp) }
    }

    @Test fun audit_empty_inbox_audit_light() = render("45_inbox_empty", "light") {
        Shell(Tab.INBOX) { InboxScreen(emptyList(), ::nameFor, { null }, {}, {}, {}, {}, user.name, true, 16.dp) }
    }

    @Test fun audit_people_empty_audit_dark() = render("46_people_empty", "dark") {
        Shell(Tab.PEOPLE) { PeopleScreen(emptyList(), emptyList(), false, ::nameFor, { null }, {}, noop, noop, {}, {}, user.name, 16.dp) }
    }

    @Test fun audit_thread_error_audit_dark() = render("47_thread_error", "dark") {
        ThreadScreen("+14155550142", "Ava Thompson", null, emptyList(), "Couldn't load messages. Check your connection.", contacts, "+14155550100", noop, noop, {}, noop, noop, {})
    }

    @Test fun audit_audio_routes_audit_light() = render("48_audio_routes", "light") {
        AudioRouteSheet("speaker", listOf("earpiece", "speaker"), null, {}, {})
    }

    @Test fun audit_launch_audit_dark() = render("00_launch", "dark") { LaunchScreen() }

    @Test fun audit_new_message_audit_dark() = render("49_new_message", "dark") {
        ThreadScreen(null, null, null, emptyList(), null, contacts, "+14155550100", noop, noop, {}, noop, noop, {})
    }

    @Test fun audit_recordings_audit_dark() = render("50_recordings", "dark") { RecordingsScreen(onBack = {}) }

    @Test fun audit_transcripts_audit_dark() = render("51_transcripts", "dark") { TranscriptsScreen(onBack = {}) }

    @Test fun audit_recording_sheet_audit_dark() = render("52_recording_sheet", "dark") { CallRecordingSheet(recents.first(), "Ava Thompson", {}, {}) }

    @Test fun audit_transcript_sheet_audit_light() = render("53_transcript_sheet", "light") { TranscriptSheet("c1", "Ava Thompson", {}) }

    @Test fun audit_lock_audit_dark() = render("54_lock", "dark") { LockScreen({}) }

    @Test fun audit_quick_replies_audit_dark() = render("55_incoming_replies", "dark") {
        IncomingCallScreen(ActiveCall("i", "inbound", "+14155550142", "Ava Thompson", "+14155550100", CallState.INCOMING), "Ava Thompson", null, {}, {}, {}, animate = false)
        androidx.compose.runtime.LaunchedEffect(Unit) {}
    }

    @Test fun audit_long_dialer_audit_light() = render("56_dialer_long", "light") {
        Shell(Tab.DIALER) { DialerScreen("+4412345678901234", numbers, "+141555501000000", contacts, null, { null }, { null }, noop, noop, noop, noop, {}) }
    }

}

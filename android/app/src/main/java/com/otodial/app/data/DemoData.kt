package com.otodial.app.data

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.os.SystemClock
import com.otodial.app.engine.ActiveCall
import com.otodial.app.engine.CallState
import com.otodial.app.engine.Engine
import com.otodial.app.engine.Quality

/**
 * Debug-only showcase data (enabled with `adb shell am start ... --ez demo true` on debug builds).
 * Lets the UI be exercised and screenshotted on an emulator without a live account or SIP line.
 * Never active in release builds.
 */
object DemoData {
    @Volatile var enabled = false
    @Volatile var keypadOpen = false
    private val main = Handler(Looper.getMainLooper())
    private val H = 3_600_000L
    private val D = 24 * H

    fun populate(vm: AppViewModel) {
        val now = System.currentTimeMillis()
        val contacts = listOf(
            "Ava Thompson" to "+14155550142", "Benjamin Carter" to "+12125550199", "Chloe Martinez" to "+13105550117",
            "Daniel Kim" to "+16465550123", "Emma Wilson" to "+17185550186", "Ethan Brooks" to "+15125550164",
            "Grace Lee" to "+12065550135", "Isabella Nguyen" to "+13035550158", "Jack Robinson" to "+16175550177",
            "Liam Patel" to "+19175550111", "Mia Johnson" to "+17735550190", "Noah Davis" to "+14045550108",
            "Olivia Garcia" to "+16195550146", "Sophia Turner" to "+13125550172", "William Scott" to "+12145550127",
        ).mapIndexed { i, (n, p) -> Contact("d$i", "$i", n, p, "Mobile", null, i % 5 == 0, if (i % 4 == 3) "otodial" else "phone") }
        vm.setDemoContacts(contacts)
        vm.demoFill(
            User("demo", "Oto Dial", "oto@otodial.com", true),
            Account("Pro", true, 2840.0, 4000.0, true, "verified"),
            listOf("+14155550100"),
            listOf(
                CallItem("c1", "+14155550142", "inbound", "completed", now - 12 * 60_000, 312),
                CallItem("c2", "+13105550117", "outbound", "completed", now - 2 * H, 95),
                CallItem("c3", "+18005550199", "inbound", "no-answer", now - 3 * H, 0),
                CallItem("c4", "+16465550123", "outbound", "completed", now - 5 * H, 1460),
                CallItem("c5", "+12065550135", "inbound", "completed", now - D - 2 * H, 64),
                CallItem("c6", "+15125550164", "outbound", "no-answer", now - D - 5 * H, 0),
                CallItem("c7", "+17185550186", "inbound", "completed", now - 2 * D, 845),
                CallItem("c8", "+19175550111", "outbound", "completed", now - 3 * D, 210),
                CallItem("c9", "+13035550158", "inbound", "no-answer", now - 4 * D, 0),
            ),
            listOf(
                SmsThread("+14155550142", "+14155550142", "Perfect, see you at 3 then 👍", now - 9 * 60_000, 2),
                SmsThread("+13105550117", "+13105550117", "Thanks for the quick call earlier!", now - 3 * H),
                SmsThread("+16465550123", "+16465550123", "Can you send over the contract?", now - D),
                SmsThread("+18005550199", "+18005550199", "Your appointment is confirmed for Tuesday.", now - 2 * D),
            ),
            listOf(Favorite("+14155550142", "Ava Thompson"), Favorite("+13105550117", "Chloe Martinez"), Favorite("+16465550123", "Daniel Kim"),
                Favorite("+12065550135", "Grace Lee"), Favorite("+19175550111", "Liam Patel")),
        )
        Engine.demoRegistration("registered")
    }

    fun tickets(): List<SupportTicket> {
        val now = System.currentTimeMillis()
        return listOf(
            SupportTicket("demo1a2b3c", "number_issue", "Number issue", "My new number doesn't ring when someone calls it from a landline.", "in_progress", "high", now - 5 * H, now - 2 * H,
                listOf(TicketReply("r1", "Thanks for flagging this. We've re-synced your number and it should ring now. Could you try one more call?", true, "Otodial Support", now - 2 * H))),
            SupportTicket("demo4d5e6f", "billing_issue", "Billing issue", "I was charged twice for my Pro plan this month.", "resolved", "medium", now - 6 * D, now - 5 * D),
        )
    }

    fun messages(phone: String): List<SmsMessage> {
        val now = System.currentTimeMillis()
        return listOf(
            SmsMessage("m1", "Hi! Are we still on for the walkthrough tomorrow?", false, "received", now - D - 40 * 60_000),
            SmsMessage("m2", "Yes — 3pm works great. I'll bring the floor plans.", true, "delivered", now - D - 35 * 60_000),
            SmsMessage("m3", "Awesome. Parking is behind the building.", false, "received", now - D - 30 * 60_000),
            SmsMessage("m4", "Running about 5 minutes late, sorry!", true, "delivered", now - 15 * 60_000),
            SmsMessage("m5", "No worries at all", false, "received", now - 10 * 60_000),
            SmsMessage("m6", "Perfect, see you at 3 then 👍", false, "received", now - 9 * 60_000),
        )
    }

    fun scene(name: String) {
        val now = SystemClock.elapsedRealtime()
        when (name) {
            "incoming" -> Engine.demoSet(ActiveCall("demo-in", "inbound", "+14155550142", "Ava Thompson", "+14155550100", CallState.INCOMING))
            "incall", "incall-keypad" -> {
                keypadOpen = name == "incall-keypad"
                Engine.demoSet(ActiveCall("demo-$name", "outbound", "+13105550117", "Chloe Martinez", null, CallState.ACTIVE, connectedAtElapsed = now - 127_000, answered = true))
                Engine.demoQuality(Quality(4, 38, 4, 0.0))
            }
            "dialing" -> Engine.demoSet(ActiveCall("demo-out", "outbound", "+16465550123", "Daniel Kim", null, CallState.RINGING))
            else -> {}
        }
    }

    fun demoCall(c: Context, number: String, name: String?) {
        Engine.demoSet(ActiveCall("demo-${SystemClock.elapsedRealtime()}", "outbound", number, name, null, CallState.RINGING))
        main.postDelayed({
            Engine.call.value?.takeIf { it.state == CallState.RINGING }?.let {
                Engine.demoSet(it.copy(state = CallState.ACTIVE, connectedAtElapsed = SystemClock.elapsedRealtime(), answered = true))
                Engine.demoQuality(Quality(4, 42, 3, 0.0))
            }
        }, 2500)
    }
    fun demoAnswer() { Engine.call.value?.let { Engine.demoSet(it.copy(state = CallState.ACTIVE, answered = true, connectedAtElapsed = SystemClock.elapsedRealtime())); Engine.demoQuality(Quality(3, 85, 9, 0.4)) } }
    fun demoEnd() {
        val c = Engine.call.value ?: return
        Engine.demoSet(c.copy(state = CallState.ENDED)); Engine.demoQuality(null)
        main.postDelayed({ if (Engine.call.value?.id == c.id) Engine.demoSet(null) }, 1600)
    }
    fun demoMute(on: Boolean) { Engine.call.value?.let { Engine.demoSet(it.copy(muted = on)) } }
    fun demoHold(on: Boolean) { Engine.call.value?.let { Engine.demoSet(it.copy(held = on)) } }

    // ---- v1.3 showcase data (plans, invoices, numbers, profile)
    fun profile() = ProfileDetails("Oto", "Dial", "Oto Dial", "oto@otodial.com", "+14155550100", "United States", "", null, KycStatus(KycState.APPROVED), true)

    fun demoPlans() = listOf(
        Plan("p1", "Basic Plan", null, 19.99, "USD", 1500.0, 1500.0, 100.0, 1, false, false, false, false, true),
        Plan("p2", "Super Plan", null, 29.99, "USD", 2500.0, 2500.0, 200.0, 1, false, false, false, false, true),
        Plan("p3", "Unlimited Call", "unlimited", 39.99, "USD", 0.0, 3600.0, 400.0, 1, true, false, true, false, true),
        Plan("p4", "1000 SMS", "campaign", 70.0, "USD", 0.0, 0.0, 1000.0, 1, false, true, false, false, true),
    )
    fun demoAddons() = listOf(Addon("a1", "Credit Pack 1000", "credits", 9.99, "USD", 1000, false), Addon("a2", "Credit Pack 2500", "credits", 19.99, "USD", 2500, false))
    fun demoSubscription(): SubscriptionInfo {
        val now = System.currentTimeMillis()
        return SubscriptionInfo("Super Plan", "active", true, false, now - 12 * D, now + 18 * D, 1840.0, 2500.0, 1840.0, 2500.0, 162.0, 200.0, 1)
    }
    fun demoInvoices(): List<Invoice> {
        val now = System.currentTimeMillis()
        return listOf(
            Invoice("in_3", "paid", 29.99, "usd", now - 12 * D, "Super Plan · monthly", "https://invoice.stripe.com/i/demo", null),
            Invoice("in_2", "paid", 9.99, "usd", now - 25 * D, "Credit Pack 1000", null, null),
            Invoice("in_1", "paid", 29.99, "usd", now - 42 * D, "Super Plan · monthly", null, null),
        )
    }
    fun billing(vm: AppViewModel) = vm.demoBilling(demoPlans(), demoAddons(), demoSubscription(), demoInvoices())

    fun availableNumbers(area: String): List<AvailableNumber> = listOf("0123", "0147", "0188", "0199", "0222", "0300").mapIndexed { i, s ->
        AvailableNumber("+1" + area + "555" + s, 1.0, "local", AreaCodes.lookup(area)?.city, AreaCodes.lookup(area)?.state, listOf("voice", "sms"), "US")
    }
}

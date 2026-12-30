package com.otodial.app

import com.otodial.app.data.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config

@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class V15Test {
    @Test fun sms_gsm_and_unicode_segments() {
        assertEquals("142/160 · 1 segment", SmsSegments.info("a".repeat(142)).label)
        assertEquals(1, SmsSegments.info("a".repeat(160)).segments)
        assertEquals(2, SmsSegments.info("a".repeat(161)).segments)
        assertEquals(2, SmsSegments.info("a".repeat(306)).segments)
        assertEquals(3, SmsSegments.info("a".repeat(307)).segments)
        val ext = SmsSegments.info("^{}[\\]~|€")
        assertEquals("GSM", ext.encoding)
        assertEquals(18, ext.units)
        assertEquals(1, SmsSegments.info("a".repeat(158) + "€").segments)
        assertEquals(2, SmsSegments.info("a".repeat(159) + "€").segments)
        assertEquals("UNICODE", SmsSegments.info("😀").encoding)
        assertEquals(2, SmsSegments.info("😀").units)
        assertEquals(1, SmsSegments.info("😀".repeat(35)).segments)
        assertEquals(2, SmsSegments.info("😀".repeat(35) + "a").segments)
        assertEquals(2, SmsSegments.info("я".repeat(134)).segments)
        assertEquals(3, SmsSegments.info("я".repeat(135)).segments)
        assertEquals("2/70 · 1 segment (Unicode/emoji)", SmsSegments.info("😀").label)
    }

    @Test fun sms_cost_uses_included_segments_then_wallet() {
        val msg = "a".repeat(161)
        assertTrue(SmsSegments.cost(msg, DialerDemo.basicUsage()).startsWith("$0.04 from wallet"))
        assertTrue(SmsSegments.cost(msg, DialerDemo.superUsage()).startsWith("Included SMS"))
        val partial = SmsSegments.cost(msg, DialerDemo.superUsage().copy(smsRemaining = 1))
        assertTrue(partial, partial.startsWith("$0.02 from wallet · 1 included segment"))
    }

    @Test fun internal_limits_become_neutral_message() {
        for (code in listOf("FAIR_USE_WALLET_EMPTY", "DAILY_CALL_CAP", "DIALER_PAUSED")) {
            assertEquals(BillingPrivacy.PAUSED, BillingPrivacy.apiError(JSONObject().put("code", code), "blocked"))
        }
        for (m in listOf(
            "You've used all 2,500 fair-use minutes this cycle and your prepaid wallet is empty.",
            "You've reached today's limit of 150 outbound calls on the Basic plan. It resets at 00:00 UTC.",
            "Outbound calling is paused on this account for a compliance review. Please contact support.",
        )) assertEquals(BillingPrivacy.PAUSED, BillingPrivacy.clean(m))
        assertEquals("The number is busy.", BillingPrivacy.clean("The number is busy."))
        val text = DemoData.demoPlans().joinToString(" ") { p -> p.features.joinToString(" ") { it.first } + p.tagline }
        assertFalse(text, Regex("1,?500|2,?500|fair|credit", RegexOption.IGNORE_CASE).containsMatchIn(text))
    }

    @Test fun usage_wallet_and_team_parse() {
        val u = DialerParse.usage(JSONObject("""{"success":true,"fairUse":true,"planKey":"super","planName":"Super","price":29.99,
            "limits":{"maxUsers":2,"maxConcurrentCalls":2},"voice":{"used":2500,"cap":2500},"calls":{"today":4,"active":1},
            "sms":{"included":250,"remaining":10,"usdPerSegment":0.02},"wallet":{"balanceUsd":0,"balanceMills":0},
            "numbers":{"included":1,"active":2,"extraPriceUsd":3.99,"extras":[{"phoneNumber":"+14155550100","paidThrough":"2027-01-10T00:00:00.000Z"}]}}"""))!!
        assertTrue(u.paused); assertTrue(u.extraNumberNext); assertEquals(2500.0, u.minutesUsed, 0.0)
        assertEquals("+14155550100", u.extraNumbers.single().phone)
        val w = DialerParse.wallet(JSONObject("""{"wallet":{"balanceUsd":12.5},"topupAmountsUsd":[10,25,50,100],"ledger":[
            {"id":"1","type":"voice_overage","amountUsd":-0.03,"description":"Voice overage: 2 min over 1,500 fair-use minutes"},
            {"id":"2","type":"topup","amountUsd":10,"description":"Wallet top-up"}]}"""))!!
        assertEquals("Calling charge", w.ledger[0].description)
        assertEquals(listOf(10, 25, 50, 100), w.topups)
        val t = DialerParse.team(JSONObject("""{"team":{"planKey":"super","maxUsers":2,"seatsUsed":2,"members":[{"id":"m","email":"a@example.com","status":"invited"}]},
            "viewer":{"role":"member","userId":"m"}}"""))!!
        assertFalse(t.isOwner); assertEquals("invited", t.members.single().status)
    }

    @Test fun wallet_topup_returns_are_detected() {
        val ok = "https://otodial.com/billing?wallet_topup=success&session_id=cs_test_123#wallet"
        assertEquals(CheckoutUrls.Action.SUCCESS, CheckoutUrls.classify(ok))
        assertEquals("wallet", CheckoutUrls.purchaseKind(ok))
        assertEquals("cs_test_123", DialerParse.topupSession(ok))
        val cancel = "https://otodial.com/billing?wallet_topup=cancel#wallet"
        assertEquals(CheckoutUrls.Action.CANCEL, CheckoutUrls.classify(cancel))
        assertEquals("wallet", CheckoutUrls.purchaseKind(cancel))
        assertNull(DialerParse.topupSession("https://evil.example/billing?wallet_topup=success&session_id=x"))
    }
}

package com.otodial.app

import android.graphics.Bitmap
import android.graphics.Color
import com.otodial.app.data.*
import org.json.JSONObject
import org.junit.Assert.*
import org.junit.Test
import org.junit.runner.RunWith
import org.robolectric.RobolectricTestRunner
import org.robolectric.annotation.Config
import java.time.LocalDate

/** v1.3 account features: signup -> MongoDB payload, reset links, billing/Stripe routing, numbers, KYC + liveness, images, setup. */
@RunWith(RobolectricTestRunner::class)
@Config(sdk = [34], application = android.app.Application::class)
class V13Test {
    private val good = SignupForm("Ada", "Lovelace", "  Ada.Lovelace@Example.COM ", "Analytical#1843", Countries.byIso("US")!!, "(415) 555-0100", true)

    // ------------------------------------------------------------------ signup
    @Test fun signup_valid_form_has_no_errors() { assertTrue(good.errors().toString(), good.valid) }

    @Test fun signup_payload_matches_backend_register_contract() {
        val p = good.payload()
        assertEquals("ada.lovelace@example.com", p.getString("email"))   // trimmed + lowercased (backend matches raw email on login)
        assertEquals("Analytical#1843", p.getString("password"))
        assertEquals("Ada", p.getString("firstName"))
        assertEquals("Lovelace", p.getString("lastName"))
        assertEquals("Ada Lovelace", p.getString("name"))
        assertEquals("+14155550100", p.getString("phone"))
        assertFalse(p.has("affiliateCode"))
        assertEquals("REF42", good.copy(referral = " REF42 ").payload().getString("affiliateCode"))
    }

    @Test fun signup_profile_patch_carries_country_and_phone() {
        val p = good.copy(country = Countries.byIso("GB")!!, phone = "7700 900123").profilePatch()
        assertEquals("United Kingdom", p.getString("country"))
        assertEquals("+447700900123", p.getString("phone"))
        assertFalse(good.copy(phone = "").profilePatch().has("phone"))
    }

    @Test fun signup_validation_rules() {
        val e = SignupForm().errors()
        assertTrue(e.keys.containsAll(listOf(SignupField.FIRST, SignupField.EMAIL, SignupField.PASSWORD, SignupField.TERMS)))
        assertFalse(e.containsKey(SignupField.PHONE)) // phone is optional
        assertEquals("Use at least 8 characters", good.copy(password = "short1A").errors()[SignupField.PASSWORD])
        assertNotNull(good.copy(password = "x".repeat(129)).errors()[SignupField.PASSWORD])
        assertNotNull(good.copy(email = "ada@@example.com").errors()[SignupField.EMAIL])
        assertNotNull(good.copy(email = "ada@example..com").errors()[SignupField.EMAIL])
        assertNotNull(good.copy(phone = "12").errors()[SignupField.PHONE])
        assertNotNull(good.copy(acceptTerms = false).errors()[SignupField.TERMS])
        assertNull(good.copy(lastName = "").errors()[SignupField.LAST])
    }

    @Test fun signup_email_validator() {
        listOf("a@b.co", "first.last+tag@sub.example.org", "o'neil@example.ie").forEach { assertTrue(it, SignupForm.isValidEmail(it)) }
        listOf("", "plain", "a@b", "a@b.c", "a b@c.com", "@example.com").forEach { assertFalse(it, SignupForm.isValidEmail(it)) }
    }

    @Test fun signup_friendly_errors() {
        assertTrue(SignupForm.friendlyError(400, "User already exists").contains("already exists"))
        assertTrue(SignupForm.friendlyError(0, null).contains("connection"))
        assertTrue(SignupForm.friendlyError(429, null).contains("Too many"))
        assertTrue(SignupForm.friendlyError(502, "Bad gateway").contains("right now"))
        assertEquals("Something specific", SignupForm.friendlyError(400, "Something specific"))
    }

    @Test fun password_strength_scale() {
        assertEquals(0, PasswordStrength.score(""))
        assertEquals(1, PasswordStrength.score("abc"))
        assertEquals(1, PasswordStrength.score("aaaaaaaaaa"))
        assertTrue(PasswordStrength.score("Analytical#1843") == 4)
        assertTrue(PasswordStrength.score("password") < PasswordStrength.score("Password12"))
        assertEquals("Strong", PasswordStrength.label(4))
        assertTrue(PasswordStrength.checks("Abcdefg1").all { it.second })
    }

    @Test fun countries_lookup_and_flags() {
        assertEquals("US", Countries.all[0].iso); assertEquals("CA", Countries.all[1].iso)
        assertEquals("+1", Countries.byIso("ca")!!.dial)
        assertEquals("\uD83C\uDDFA\uD83C\uDDF8", Countries.byIso("US")!!.flag)
        assertEquals("PK", Countries.byName("pakistan")!!.iso)
        assertEquals("TR", Countries.search("+90").first().iso)
        assertTrue(Countries.search("king").any { it.iso == "GB" })
        assertTrue(Countries.all.size >= 90)
        assertEquals(Countries.all.size, Countries.all.map { it.iso }.toSet().size)
    }

    @Test fun reset_link_token_extraction() {
        assertEquals("abc123def456ghi789", ResetLink.token("https://otodial.com/reset-password?token=abc123def456ghi789"))
        assertEquals("abc123def456ghi789", ResetLink.token("  https://otodial.com/reset-password?x=1&token=abc123def456ghi789#top "))
        assertEquals("0123456789abcdef0123", ResetLink.token("0123456789abcdef0123"))
        assertNull(ResetLink.token(""))
        assertNull(ResetLink.token("short"))
        assertNull(ResetLink.token("https://otodial.com/reset-password"))
    }

    // ------------------------------------------------------------------ billing
    private val plansJson = JSONObject("""{"plans":[
        {"_id":"t","name":"Trial","type":"trial","price":0,"limits":{"creditsTotal":50}},
        {"_id":"b","name":"Basic Plan","type":"basic","price":19.99,"currency":"USD","limits":{"creditsTotal":1500,"numbersTotal":1},"stripePriceId":"price_b"},
        {"_id":"s","name":"Super Plan","type":"super","price":29.99,"limits":{"creditsTotal":2500,"numbersTotal":1},"stripePriceId":"price_s"},
        {"_id":"u","name":"Unlimited Call","type":"unlimited","price":39.99,"displayUnlimited":true,"comingSoon":true,"stripePriceId":"price_u"},
        {"_id":"h","name":"Unlimited","type":"unlimited","price":119.99,"stripePriceId":"price_h"},
        {"_id":"c","name":"SMS Campaign","type":"sms_campaign","price":90,"smsCampaignPlan":true,"limits":{"smsTotal":5000},"stripePriceId":"price_c"}
    ]}""")

    @Test fun billing_plans_hide_trial_and_legacy_and_flag_purchasable() {
        val plans = BillingParse.plans(plansJson)
        val ids = plans.map { it.id }
        assertFalse("trial hidden", "t" in ids)
        assertFalse("legacy 119.99 hidden", "h" in ids)
        assertTrue(ids.containsAll(listOf("b", "s", "u", "c")))
        assertTrue(plans.first { it.id == "b" }.purchasable)
        assertFalse(plans.first { it.id == "u" }.purchasable)  // coming soon
        assertTrue(plans.first { it.id == "c" }.campaign)
        assertEquals("$19.99", plans.first { it.id == "b" }.priceLabel)
        assertEquals(1500.0, plans.first { it.id == "b" }.credits, 0.0)
        assertTrue(plans.all { it.features.isNotEmpty() && it.tagline.isNotBlank() })
    }

    @Test fun billing_subscription_parses_unlimited_and_nan_safe() {
        val s = BillingParse.subscription(JSONObject("""{"planName":"Super Plan","status":"active","isActive":true,"creditsRemaining":"∞","totalCredits":"∞","periodEnd":"2026-12-31T00:00:00.000Z"}"""))!!
        assertTrue(s.unlimited); assertTrue(s.active); assertTrue(s.hasPlan)
        assertTrue(s.periodEnd > 0)
        val n = BillingParse.subscription(JSONObject("""{"planName":"Basic Plan","status":"active","isActive":true,"creditsRemaining":"NaN","totalCredits":1500}"""))!!
        assertTrue(n.creditsRemaining == null || n.creditsRemaining!!.isFinite())
        val none = BillingParse.subscription(JSONObject("""{"planName":"No Plan","status":"inactive","isActive":false}"""))
        assertTrue(none == null || !none.hasPlan)
    }

    @Test fun billing_invoices_parse() {
        val inv = BillingParse.invoices(JSONObject("""{"invoices":[{"invoiceId":"in_1","status":"paid","amountPaid":29.99,"currency":"usd","issuedAt":"2026-11-01T10:00:00.000Z","hostedInvoiceUrl":"https://invoice.stripe.com/i/x","invoicePdf":"https://pay.stripe.com/pdf","purchaseType":"subscription"}]}"""))
        assertEquals(1, inv.size)
        assertTrue(inv[0].paid); assertEquals("$29.99", inv[0].amountLabel); assertEquals("https://invoice.stripe.com/i/x", inv[0].hostedUrl)
        assertTrue(BillingParse.invoices(null).isEmpty())
    }

    @Test fun checkout_url_interception() {
        assertEquals(CheckoutUrls.Action.STAY, CheckoutUrls.classify("https://checkout.stripe.com/c/pay/cs_test_123#abc"))
        assertEquals(CheckoutUrls.Action.STAY, CheckoutUrls.classify("https://hooks.stripe.com/3d_secure_2/hosted"))
        assertEquals(CheckoutUrls.Action.SUCCESS, CheckoutUrls.classify("https://otodial.com/billing?success=true"))
        assertEquals(CheckoutUrls.Action.SUCCESS, CheckoutUrls.classify("https://www.otodial.com/billing?success=addon"))
        assertEquals(CheckoutUrls.Action.CANCEL, CheckoutUrls.classify("https://otodial.com/billing?cancel=true"))
        assertEquals(CheckoutUrls.Action.RETURNED, CheckoutUrls.classify("https://otodial.com/billing?portal=return"))
        assertEquals(CheckoutUrls.Action.STAY, CheckoutUrls.classify("https://otodial.com/privacy"))
        assertEquals(CheckoutUrls.Action.BLOCK, CheckoutUrls.classify("javascript:alert(1)"))
        assertEquals(CheckoutUrls.Action.BLOCK, CheckoutUrls.classify("file:///data/data/x"))
        assertEquals(CheckoutUrls.Action.EXTERNAL_APP, CheckoutUrls.classify("intent://pay#Intent;scheme=bank;end"))
        assertEquals(CheckoutUrls.Action.BLOCK, CheckoutUrls.classify(null))
        assertEquals("addon", CheckoutUrls.purchaseKind("https://otodial.com/billing?success=addon"))
        assertEquals("plan", CheckoutUrls.purchaseKind("https://otodial.com/billing?success=true"))
        assertTrue(CheckoutUrls.isStripe("https://checkout.stripe.com/x")); assertFalse(CheckoutUrls.isStripe("https://stripe.com.evil.io/x"))
        assertEquals("checkout.stripe.com", CheckoutUrls.host("https://checkout.stripe.com/x"))
    }

    @Test fun money_format() {
        assertEquals("$19.99", Money.format(19.99)); assertEquals("€5", Money.format(5.0, "eur")); assertEquals("€5.50", Money.format(5.5, "eur")); assertEquals("1,500", Money.count(1500.0)); assertEquals("0", Money.count(Double.NaN))
    }

    // ------------------------------------------------------------------ numbers
    @Test fun number_query_parsing() {
        assertEquals(NumberQuery("415", null), NumberQuery.parse("415"))
        assertEquals(NumberQuery("415", "555"), NumberQuery.parse("(415) 555"))
        assertEquals(NumberQuery(null, "7777"), NumberQuery.parse("7777"))
        assertEquals(NumberQuery(null, null), NumberQuery.parse("Austin"))
        assertEquals("areaCode=212&country=US", NumberQuery.parse("212").toQueryString("US"))
        assertEquals("country=CA", NumberQuery.parse("").toQueryString("CA"))
    }

    @Test fun number_search_parse_states() {
        val ok = NumberParse.search(200, JSONObject("""{"numbers":[{"phone_number":"+14155550123","monthly_cost":1.0,"number_type":"local","region_information":[{"region_type":"rate_center","region_name":"SAN FRANCISCO"}],"features":[{"name":"sms"},{"name":"voice"}],"countryCode":"US"}]}"""), null)
        assertEquals(1, ok.numbers.size); assertEquals("+14155550123", ok.numbers[0].phone); assertEquals("415", ok.numbers[0].areaCode)
        assertTrue(NumberParse.search(403, JSONObject("""{"error":"No subscription found"}"""), "No subscription found").needsPlan)
        assertTrue(NumberParse.search(400, JSONObject("""{"error":"Number limit reached"}"""), "Number limit reached").limitReached)
        assertTrue(NumberParse.search(200, JSONObject("""{"comingSoon":true,"numbers":[]}"""), null).comingSoon)
        assertNotNull(NumberParse.search(0, null, "timeout").error)
        assertTrue(NumberParse.purchaseError(409, "taken").isNotBlank())
    }

    @Test fun area_codes_lookup_and_suggest() {
        assertTrue(AreaCodes.all.size >= 300)
        assertEquals("New York", AreaCodes.lookup("212")!!.state)
        assertTrue(AreaCodes.suggest("austin").any { it.code == "512" })
        assertTrue(AreaCodes.suggest("TX").all { it.state == "Texas" })
        assertTrue(AreaCodes.suggest("").isEmpty() || AreaCodes.suggest("").size <= 12)
    }

    // ------------------------------------------------------------------ KYC
    private val today = LocalDate.of(2026, 12, 12)
    private val liveness = LivenessResult("and_x", 1_765_000_000_000, true, 100, listOf("center", "turn_left", "turn_right", "hold"))
    private val kyc = KycForm(false, "Ada Lovelace", "1990-05-01", "drivers_license", "United States", "1 Main St", "Austin", "TX", "78701",
        "data:image/jpeg;base64,AAA", "data:image/jpeg;base64,BBB", null, "data:image/jpeg;base64,CCC", liveness)

    @Test fun kyc_steps_validate() {
        KycStep.entries.forEach { assertNull(it.name, kyc.stepError(it, today)) }
        assertNotNull(kyc.copy(dateOfBirth = "2010-01-01").stepError(KycStep.DETAILS, today))   // under 18
        assertNotNull(kyc.copy(legalName = " ").stepError(KycStep.DETAILS, today))
        assertNotNull(kyc.copy(idBack = null).stepError(KycStep.DOCUMENTS, today))
        assertNull(kyc.copy(idBack = null, documentType = "passport").stepError(KycStep.DOCUMENTS, today))
        assertNotNull(kyc.copy(business = true).stepError(KycStep.DOCUMENTS, today))
        assertNotNull(kyc.copy(liveness = liveness.copy(passed = false)).stepError(KycStep.SELFIE, today))
        assertNotNull(kyc.copy(city = "").stepError(KycStep.REVIEW, today))
        assertTrue(KycForm.adult("2008-12-12", today)); assertFalse(KycForm.adult("2008-12-13", today)); assertFalse(KycForm.adult("not-a-date", today))
    }

    @Test fun kyc_payload_matches_upload_verification_route() {
        val p = kyc.payload()
        assertEquals("individual", p.getString("verificationType"))
        listOf("legalName", "dateOfBirth", "documentType", "documentCountry", "addressLine1", "city", "stateRegion", "postalCode", "idDocument", "idDocumentBack", "selfieDocument")
            .forEach { assertTrue(it, p.has(it)) }
        assertFalse(p.has("businessDocument"))
        val l = p.getJSONObject("selfieLiveness")
        assertTrue(l.getBoolean("passed")); assertTrue(l.getInt("livenessScore") >= 70); assertFalse(l.getBoolean("faceMatchRequired"))
        assertEquals("android", l.getString("platform"))
        assertEquals(4, l.getJSONArray("challenges").length())
        assertEquals("business", kyc.copy(business = true, businessDoc = "data:x").payload().getString("verificationType"))
    }

    @Test fun kyc_status_parsing() {
        assertEquals(KycState.APPROVED, KycState.of("approved")); assertEquals(KycState.APPROVED, KycState.of("verified"))
        assertEquals(KycState.PENDING, KycState.of("pending")); assertEquals(KycState.REJECTED, KycState.of("rejected"))
        assertEquals(KycState.NOT_SUBMITTED, KycState.of(null)); assertEquals(KycState.NOT_SUBMITTED, KycState.of("not_submitted"))
        val st = KycParse.status(JSONObject("""{"status":"rejected","rejectionReason":"Blurry photo","legalName":"Ada","documentType":"passport"}"""))
        assertEquals(KycState.REJECTED, st.state); assertEquals("Blurry photo", st.rejectionReason); assertTrue(st.canSubmit)
        val prof = KycParse.profile(JSONObject("""{"user":{"firstName":"Ada","lastName":"L","email":"a@b.co","country":"United States","profilePicture":"data:image/jpeg;base64,AA","isEmailVerified":true,"identityVerification":{"status":"pending"}}}"""))!!
        assertEquals("Ada", prof.firstName); assertEquals(KycState.PENDING, prof.kyc.state); assertFalse(prof.kyc.canSubmit); assertTrue(prof.emailVerified)
    }

    @Test fun liveness_session_full_run_and_turn_direction() {
        val s = LivenessSession(framesRequired = 3, now = { 1L })
        val center = FaceSample(1, 0.5f, 0.45f, 0.45f, 0f, 0.9f)
        repeat(3) { s.onFrame(center) }
        assertEquals(LivenessSession.Challenge.TURN_A, s.current)
        repeat(3) { s.onFrame(center.copy(yaw = -30f)) }             // first turn: either side
        assertEquals(LivenessSession.Challenge.TURN_B, s.current)
        repeat(5) { s.onFrame(center.copy(yaw = -30f)) }             // same side again does not count
        assertEquals(LivenessSession.Challenge.TURN_B, s.current)
        repeat(3) { s.onFrame(center.copy(yaw = 28f)) }
        assertEquals(LivenessSession.Challenge.HOLD, s.current)
        repeat(3) { s.onFrame(center) }
        assertTrue(s.done)
        val r = s.result()
        assertTrue(r.passed); assertEquals(100, r.score); assertEquals(listOf("center", "turn_left", "turn_right", "hold"), r.challenges)
    }

    @Test fun liveness_feedback_and_rejections() {
        val s = LivenessSession(framesRequired = 2)
        assertNotNull(s.feedback(FaceSample(0)))
        assertNotNull(s.feedback(FaceSample(2, 0.5f, 0.45f, 0.4f)))
        assertEquals("Move a little closer", s.feedback(FaceSample(1, 0.5f, 0.45f, 0.1f)))
        assertNull(s.feedback(FaceSample(1, 0.5f, 0.45f, 0.45f, 0f)))
        repeat(10) { s.onFrame(FaceSample(2, 0.5f, 0.45f, 0.45f)) }   // two faces never pass
        assertEquals(0, s.index)
        assertEquals(0f, s.fraction, 0.001f)
        val partial = s.result(); assertFalse(partial.passed); assertTrue(partial.score in 70..100)
    }

    // ------------------------------------------------------------------ images
    @Test fun image_math() {
        assertEquals(1, Images.sampleSize(800, 600, 1600)); assertEquals(2, Images.sampleSize(4000, 3000, 1600)); assertEquals(4, Images.sampleSize(8000, 6000, 1600))
        assertEquals(1600 to 1200, Images.fitInside(4000, 3000, 1600)); assertEquals(300 to 200, Images.fitInside(300, 200, 512))
        assertEquals(90, Images.rotationFor(androidx.exifinterface.media.ExifInterface.ORIENTATION_ROTATE_90))
        assertEquals(0, Images.rotationFor(androidx.exifinterface.media.ExifInterface.ORIENTATION_NORMAL))
    }

    @Test fun image_jpeg_round_trip_respects_size_budget() {
        val bmp = Bitmap.createBitmap(1200, 900, Bitmap.Config.ARGB_8888)
        for (x in 0 until 1200 step 3) for (y in 0 until 900 step 3) bmp.setPixel(x, y, Color.rgb(x % 255, y % 255, (x * y) % 255))
        val small = Images.prepare(bmp, 512, rotation = 90)
        assertEquals(512, maxOf(small.width, small.height)); assertTrue(small.height > small.width)   // rotated portrait
        val url = Images.toDataUrl(small, 120_000)
        assertTrue(url.startsWith("data:image/jpeg;base64,"))
        assertTrue(url.length < 120_000 * 4 / 3 + 64)
        assertNotNull(Images.decodeDataUrl(url, 128))
        assertNull(Images.decodeDataUrl("https://example.com/a.jpg")); assertNull(Images.decodeDataUrl(null))
    }

    // ------------------------------------------------------------------ setup checklist
    @Test fun setup_checklist_progress() {
        val u = User("u", "Ada", "a@b.co", false)
        assertEquals(0, Setup.completed(u, null, emptyList())); assertEquals(SetupStep.EMAIL, Setup.next(u, null, emptyList()))
        val acc = Account("Basic Plan", true, 1500.0, 1500.0, true, "pending")
        assertEquals(4, Setup.completed(u.copy(verified = true), acc, listOf("+14155550100")))
        assertNull(Setup.next(u.copy(verified = true), acc, listOf("+14155550100")))
        assertEquals(SetupStep.NUMBER, Setup.next(u.copy(verified = true), acc, emptyList()))
        assertEquals(3, Setup.completed(u.copy(verified = true), acc.copy(identityStatus = "rejected"), listOf("+1")))
    }
}

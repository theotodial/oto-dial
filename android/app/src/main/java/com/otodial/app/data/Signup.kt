package com.otodial.app.data

import org.json.JSONObject

/** Country for the signup / KYC pickers. [flag] is built from the ISO code (regional indicator symbols). */
data class Country(val iso: String, val name: String, val dial: String) {
    val flag: String get() = iso.uppercase().filter { it in 'A'..'Z' }.take(2)
        .map { String(Character.toChars(0x1F1E6 + (it - 'A'))) }.joinToString("")
}

object Countries {
    /** US + Canada first (Otodial numbers), then alphabetical. Names match the free-text "country" the web Profile stores. */
    val all: List<Country> = listOf(
        Country("US", "United States", "+1"), Country("CA", "Canada", "+1"),
    ) + listOf(
        "AF" to ("Afghanistan" to "+93"), "AL" to ("Albania" to "+355"), "DZ" to ("Algeria" to "+213"), "AR" to ("Argentina" to "+54"),
        "AM" to ("Armenia" to "+374"), "AU" to ("Australia" to "+61"), "AT" to ("Austria" to "+43"), "AZ" to ("Azerbaijan" to "+994"),
        "BH" to ("Bahrain" to "+973"), "BD" to ("Bangladesh" to "+880"), "BE" to ("Belgium" to "+32"), "BR" to ("Brazil" to "+55"),
        "BG" to ("Bulgaria" to "+359"), "KH" to ("Cambodia" to "+855"), "CL" to ("Chile" to "+56"), "CN" to ("China" to "+86"),
        "CO" to ("Colombia" to "+57"), "CR" to ("Costa Rica" to "+506"), "HR" to ("Croatia" to "+385"), "CY" to ("Cyprus" to "+357"),
        "CZ" to ("Czechia" to "+420"), "DK" to ("Denmark" to "+45"), "DO" to ("Dominican Republic" to "+1"), "EC" to ("Ecuador" to "+593"),
        "EG" to ("Egypt" to "+20"), "SV" to ("El Salvador" to "+503"), "EE" to ("Estonia" to "+372"), "ET" to ("Ethiopia" to "+251"),
        "FI" to ("Finland" to "+358"), "FR" to ("France" to "+33"), "GE" to ("Georgia" to "+995"), "DE" to ("Germany" to "+49"),
        "GH" to ("Ghana" to "+233"), "GR" to ("Greece" to "+30"), "GT" to ("Guatemala" to "+502"), "HN" to ("Honduras" to "+504"),
        "HK" to ("Hong Kong" to "+852"), "HU" to ("Hungary" to "+36"), "IS" to ("Iceland" to "+354"), "IN" to ("India" to "+91"),
        "ID" to ("Indonesia" to "+62"), "IQ" to ("Iraq" to "+964"), "IE" to ("Ireland" to "+353"), "IL" to ("Israel" to "+972"),
        "IT" to ("Italy" to "+39"), "JM" to ("Jamaica" to "+1"), "JP" to ("Japan" to "+81"), "JO" to ("Jordan" to "+962"),
        "KZ" to ("Kazakhstan" to "+7"), "KE" to ("Kenya" to "+254"), "KW" to ("Kuwait" to "+965"), "LV" to ("Latvia" to "+371"),
        "LB" to ("Lebanon" to "+961"), "LT" to ("Lithuania" to "+370"), "LU" to ("Luxembourg" to "+352"), "MY" to ("Malaysia" to "+60"),
        "MT" to ("Malta" to "+356"), "MX" to ("Mexico" to "+52"), "MA" to ("Morocco" to "+212"), "NP" to ("Nepal" to "+977"),
        "NL" to ("Netherlands" to "+31"), "NZ" to ("New Zealand" to "+64"), "NG" to ("Nigeria" to "+234"), "NO" to ("Norway" to "+47"),
        "OM" to ("Oman" to "+968"), "PK" to ("Pakistan" to "+92"), "PA" to ("Panama" to "+507"), "PE" to ("Peru" to "+51"),
        "PH" to ("Philippines" to "+63"), "PL" to ("Poland" to "+48"), "PT" to ("Portugal" to "+351"), "PR" to ("Puerto Rico" to "+1"),
        "QA" to ("Qatar" to "+974"), "RO" to ("Romania" to "+40"), "SA" to ("Saudi Arabia" to "+966"), "RS" to ("Serbia" to "+381"),
        "SG" to ("Singapore" to "+65"), "SK" to ("Slovakia" to "+421"), "SI" to ("Slovenia" to "+386"), "ZA" to ("South Africa" to "+27"),
        "KR" to ("South Korea" to "+82"), "ES" to ("Spain" to "+34"), "LK" to ("Sri Lanka" to "+94"), "SE" to ("Sweden" to "+46"),
        "CH" to ("Switzerland" to "+41"), "TW" to ("Taiwan" to "+886"), "TZ" to ("Tanzania" to "+255"), "TH" to ("Thailand" to "+66"),
        "TT" to ("Trinidad and Tobago" to "+1"), "TN" to ("Tunisia" to "+216"), "TR" to ("Türkiye" to "+90"), "UG" to ("Uganda" to "+256"),
        "UA" to ("Ukraine" to "+380"), "AE" to ("United Arab Emirates" to "+971"), "GB" to ("United Kingdom" to "+44"), "UY" to ("Uruguay" to "+598"),
        "UZ" to ("Uzbekistan" to "+998"), "VE" to ("Venezuela" to "+58"), "VN" to ("Vietnam" to "+84"), "ZM" to ("Zambia" to "+260"),
        "ZW" to ("Zimbabwe" to "+263"),
    ).map { (iso, p) -> Country(iso, p.first, p.second) }

    val default: Country get() = all.first()
    fun byIso(iso: String?): Country? = all.firstOrNull { it.iso.equals(iso, true) }
    fun byName(name: String?): Country? {
        val n = name.orEmpty().trim()
        if (n.isEmpty()) return null
        return all.firstOrNull { it.name.equals(n, true) || it.iso.equals(n, true) }
            ?: when { n.equals("Turkey", true) -> byIso("TR"); n.equals("USA", true) || n.equals("United States of America", true) -> byIso("US"); else -> null }
    }
    fun search(q: String): List<Country> {
        val s = q.trim().lowercase()
        if (s.isEmpty()) return all
        val digits = s.filter { it.isDigit() }
        return all.filter { it.name.lowercase().contains(s) || it.iso.lowercase() == s || (digits.isNotEmpty() && it.dial.removePrefix("+").startsWith(digits)) }
    }
}

/** Live password strength for the signup meter (0 = empty, 1 too weak … 4 strong). */
object PasswordStrength {
    fun score(pw: String): Int {
        if (pw.isEmpty()) return 0
        if (pw.length < 8 || pw.toSet().size <= 2) return 1
        var s = 1
        if (pw.length >= 12) s++
        if (pw.any { it.isUpperCase() } && pw.any { it.isLowerCase() }) s++
        if (pw.any { it.isDigit() }) s++
        if (pw.any { !it.isLetterOrDigit() }) s++
        return s.coerceAtMost(4)
    }
    fun label(score: Int): String = when (score) { 0 -> ""; 1 -> "Too weak"; 2 -> "Fair"; 3 -> "Good"; else -> "Strong" }
    fun checks(pw: String): List<Pair<String, Boolean>> = listOf(
        "8+ characters" to (pw.length >= 8),
        "A number" to pw.any { it.isDigit() },
        "Upper & lower case" to (pw.any { it.isUpperCase() } && pw.any { it.isLowerCase() }),
    )
}

enum class SignupField { FIRST, LAST, EMAIL, PASSWORD, PHONE, TERMS }

/**
 * Everything the redesigned signup collects. [payload] is exactly what POST /api/auth/register reads
 * (backend/src/routes/auth.js: email, password, firstName, lastName, name, phone, affiliateCode);
 * [profilePatch] carries the country, which /register ignores, to PATCH /api/users/profile right after.
 */
data class SignupForm(
    val firstName: String = "", val lastName: String = "", val email: String = "", val password: String = "",
    val country: Country = Countries.default, val phone: String = "", val acceptTerms: Boolean = false, val referral: String = "",
) {
    val normalizedEmail get() = email.trim().lowercase()
    val phoneDigits get() = phone.filter { it.isDigit() }
    val fullPhone get() = if (phoneDigits.isEmpty()) "" else country.dial + phoneDigits
    val fullName get() = (firstName.trim() + " " + lastName.trim()).trim()

    fun errors(): Map<SignupField, String> {
        val e = LinkedHashMap<SignupField, String>()
        if (firstName.isBlank()) e[SignupField.FIRST] = "Enter your first name"
        else if (firstName.trim().length > 60) e[SignupField.FIRST] = "That name is too long"
        if (lastName.trim().length > 60) e[SignupField.LAST] = "That name is too long"
        if (!isValidEmail(normalizedEmail)) e[SignupField.EMAIL] = if (email.isBlank()) "Enter your email" else "Enter a valid email address"
        if (password.isBlank() && password.isNotEmpty()) e[SignupField.PASSWORD] = "Password can't be only spaces"
        else if (password.length < 8) e[SignupField.PASSWORD] = "Use at least 8 characters"
        else if (password.length > 128) e[SignupField.PASSWORD] = "Use 128 characters or fewer"
        if (phoneDigits.isNotEmpty() && phoneDigits.length !in 6..14) e[SignupField.PHONE] = "Enter a valid phone number"
        if (!acceptTerms) e[SignupField.TERMS] = "Please accept the Terms and Privacy Policy"
        return e
    }
    val valid get() = errors().isEmpty()

    fun payload(): JSONObject = JSONObject()
        .put("email", normalizedEmail)
        .put("password", password)
        .put("firstName", firstName.trim())
        .put("lastName", lastName.trim())
        .put("name", fullName)
        .put("phone", fullPhone)
        .apply { referral.trim().takeIf { it.isNotEmpty() }?.let { put("affiliateCode", it) } }

    fun profilePatch(): JSONObject = JSONObject().put("country", country.name)
        .apply { if (fullPhone.isNotEmpty()) put("phone", fullPhone) }

    companion object {
        private val EMAIL = Regex("^[A-Za-z0-9._%+'-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}$")
        fun isValidEmail(s: String) = EMAIL.matches(s.trim()) && !s.contains("..")
        /** Friendlier copy for the server's register errors. */
        fun friendlyError(code: Int, serverError: String?): String = when {
            serverError?.contains("already exists", true) == true -> "An account with this email already exists. Sign in instead, or reset your password."
            code == 0 -> "Can't reach Otodial. Check your connection and try again."
            code == 429 -> "Too many attempts. Please wait a minute and try again."
            code >= 500 -> "We couldn't create your account right now. Please try again in a moment."
            else -> serverError ?: "Could not create your account"
        }
    }
}

/** Extracts the token from a pasted reset link (…/reset-password?token=XYZ) or accepts a bare token. */
object ResetLink {
    fun token(input: String): String? {
        val s = input.trim()
        if (s.isEmpty()) return null
        val m = Regex("[?&]token=([^&#\\s]+)").find(s)
        val raw = m?.groupValues?.get(1) ?: s.takeIf { !it.contains(' ') && !it.contains('/') && it.length >= 16 }
        return raw?.let { runCatching { java.net.URLDecoder.decode(it, "UTF-8") }.getOrDefault(it) }
    }
}

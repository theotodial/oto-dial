package com.otodial.app.data

import org.json.JSONArray
import org.json.JSONObject
import java.time.Instant
import java.time.LocalDate
import java.time.Period
import java.util.UUID
import kotlin.math.abs

/** User.identityVerification.status values (backend/src/models/User.js). */
enum class KycState(val label: String) {
    NOT_SUBMITTED("Not verified"), PENDING("Under review"), APPROVED("Verified"), REJECTED("Rejected");
    companion object {
        fun of(s: String?): KycState = when (s?.lowercase()) {
            "approved", "verified" -> APPROVED
            "pending", "processing", "submitted", "in_review", "requires_review" -> PENDING
            "rejected", "failed", "declined" -> REJECTED
            else -> NOT_SUBMITTED
        }
    }
}

data class KycStatus(val state: KycState, val rejectionReason: String? = null, val submittedAt: Long = 0, val reviewedAt: Long = 0,
                     val legalName: String? = null, val documentType: String? = null) {
    val canSubmit get() = state == KycState.NOT_SUBMITTED || state == KycState.REJECTED
}

/** Extra profile fields from GET /api/users/profile (the bootstrap only carries the status). */
data class ProfileDetails(
    val firstName: String, val lastName: String, val name: String, val email: String, val phone: String, val country: String,
    val company: String, val photo: String?, val kyc: KycStatus, val emailVerified: Boolean,
)

object KycParse {
    fun status(iv: JSONObject?): KycStatus {
        if (iv == null) return KycStatus(KycState.NOT_SUBMITTED)
        return KycStatus(KycState.of(iv.str("status")), iv.str("rejectionReason"),
            AppViewModel.parseTime(iv.str("submittedAt")), AppViewModel.parseTime(iv.str("reviewedAt")), iv.str("legalName"), iv.str("documentType"))
    }
    fun profile(json: JSONObject?): ProfileDetails? {
        val u = json?.optJSONObject("user") ?: return null
        return ProfileDetails(u.txt("firstName"), u.txt("lastName"), u.txt("name"), u.txt("email"), u.txt("phone"), u.txt("country"), u.txt("company"),
            u.str("profilePicture"), status(u.optJSONObject("identityVerification")), u.optBoolean("isEmailVerified", true))
    }
    fun submitMessage(json: JSONObject?): String = json?.str("message")
        ?: if (json?.optBoolean("autoApproved") == true) "Identity verified." else "Submitted. Our team reviews within 1 business day."
}

/** Same four document types as the web form and the User schema enum. */
object KycDocs {
    val types = listOf("passport" to "Passport", "drivers_license" to "Driver's license", "national_id" to "National ID card", "other" to "Other government ID")
    fun label(v: String?) = types.firstOrNull { it.first == v }?.second ?: "Government ID"
}

enum class KycStep(val title: String) { DETAILS("Your details"), DOCUMENTS("Government ID"), SELFIE("Live selfie"), REVIEW("Review & submit") }

/** The KYC form. [payload] matches POST /api/users/upload-verification field for field. */
data class KycForm(
    val business: Boolean = false, val legalName: String = "", val dateOfBirth: String = "", val documentType: String = "passport",
    val documentCountry: String = "", val addressLine1: String = "", val city: String = "", val stateRegion: String = "", val postalCode: String = "",
    val idFront: String? = null, val idBack: String? = null, val businessDoc: String? = null,
    val selfie: String? = null, val liveness: LivenessResult? = null,
) {
    fun stepError(step: KycStep, today: LocalDate = LocalDate.now()): String? = when (step) {
        KycStep.DETAILS -> when {
            legalName.isBlank() -> "Enter your full legal name as it appears on your ID."
            legalName.trim().length < 3 -> "Enter your full legal name."
            dateOfBirth.isBlank() -> "Add your date of birth."
            !adult(dateOfBirth, today) -> "You must be 18 or older to verify an Otodial account."
            documentCountry.isBlank() -> "Choose the country that issued your ID."
            addressLine1.isBlank() -> "Add your street address."
            city.isBlank() -> "Add your city."
            else -> null
        }
        KycStep.DOCUMENTS -> when {
            idFront == null -> "Add a photo of the front of your ID."
            documentType != "passport" && idBack == null -> "Add a photo of the back of your ID."
            business && businessDoc == null -> "Add a business registration document."
            else -> null
        }
        KycStep.SELFIE -> if (selfie == null || liveness?.passed != true) "Complete the live selfie check." else null
        KycStep.REVIEW -> KycStep.entries.filter { it != KycStep.REVIEW }.firstNotNullOfOrNull { stepError(it, today) }
    }

    fun payload(): JSONObject = JSONObject()
        .put("verificationType", if (business) "business" else "individual")
        .put("legalName", legalName.trim())
        .put("dateOfBirth", dateOfBirth)
        .put("documentType", documentType)
        .put("documentCountry", documentCountry.trim())
        .put("addressLine1", addressLine1.trim())
        .put("city", city.trim())
        .apply {
            stateRegion.trim().takeIf { it.isNotEmpty() }?.let { put("stateRegion", it) }
            postalCode.trim().takeIf { it.isNotEmpty() }?.let { put("postalCode", it) }
            put("idDocument", idFront)
            idBack?.let { put("idDocumentBack", it) }
            if (business) businessDoc?.let { put("businessDocument", it) }
            put("selfieDocument", selfie)
            liveness?.let { put("selfieLiveness", it.toJson()) }
        }

    companion object {
        fun adult(dob: String, today: LocalDate = LocalDate.now()): Boolean = runCatching {
            val d = LocalDate.parse(dob)
            !d.isAfter(today) && Period.between(d, today).years in 18..120
        }.getOrDefault(false)
    }
}

/** What the backend's validateSelfieLiveness() checks (faceVerificationService.js): passed, sessionId, completedAt, livenessScore >= 70. */
data class LivenessResult(val sessionId: String, val completedAt: Long, val passed: Boolean, val score: Int, val challenges: List<String>) {
    fun toJson(): JSONObject = JSONObject()
        .put("sessionId", sessionId)
        .put("completedAt", Instant.ofEpochMilli(completedAt).toString())
        .put("passed", passed)
        .put("livenessScore", score)
        .put("faceMatchScore", JSONObject.NULL)
        .put("faceMatchPassed", JSONObject.NULL)
        .put("faceMatchRequired", false)
        .put("challenges", JSONArray(challenges))
        .put("platform", "android")
}

/** One camera frame, reduced to what the challenges need (ML Kit face box + head yaw), in upright image coordinates. */
data class FaceSample(val faces: Int, val cx: Float = 0f, val cy: Float = 0f, val widthRatio: Float = 0f, val yaw: Float = 0f, val eyesOpen: Float? = null)

/**
 * Guided liveness: the same four steps as the web (center, turn one way, turn the other way, hold still),
 * each needing [framesRequired] consecutive good frames. Head-turn direction is not assumed
 * (front cameras mirror differently per device): the first turn may go either way and the second must go the other way.
 */
class LivenessSession(private val framesRequired: Int = 6, private val now: () -> Long = { System.currentTimeMillis() }) {
    enum class Challenge(val id: String, val title: String, val hint: String) {
        CENTER("center", "Center your face", "Fit your face inside the frame and look at the camera"),
        TURN_A("turn_left", "Turn your head slowly", "Turn your head to one side"),
        TURN_B("turn_right", "Now the other side", "Turn your head the other way"),
        HOLD("hold", "Hold still", "Look straight at the camera"),
    }
    var index = 0; private set
    var progress = 0; private set
    private var firstTurnSign = 0
    val sessionId: String = "and_" + UUID.randomUUID().toString().replace("-", "").take(20)
    val current: Challenge? get() = Challenge.entries.getOrNull(index)
    val done get() = index >= Challenge.entries.size
    val fraction get() = ((index + progress.toFloat() / framesRequired) / Challenge.entries.size).coerceIn(0f, 1f)

    /** Live guidance for the current frame (null when the frame is good). */
    fun feedback(s: FaceSample): String? = when {
        s.faces == 0 -> "No face found. Move into the frame with good light"
        s.faces > 1 -> "Only one face, please"
        s.widthRatio < 0.22f -> "Move a little closer"
        s.widthRatio > 0.85f -> "Move back a little"
        current == Challenge.CENTER || current == Challenge.HOLD -> if (!centered(s)) "Center your face in the frame" else if (abs(s.yaw) > 12f) "Look straight at the camera" else null
        else -> null
    }

    private fun centered(s: FaceSample) = abs(s.cx - 0.5f) < 0.2f && abs(s.cy - 0.45f) < 0.22f

    private fun passes(s: FaceSample): Boolean {
        if (s.faces != 1 || s.widthRatio < 0.22f || s.widthRatio > 0.85f) return false
        return when (current) {
            Challenge.CENTER -> centered(s) && abs(s.yaw) < 10f
            Challenge.TURN_A -> abs(s.yaw) > 20f
            Challenge.TURN_B -> abs(s.yaw) > 20f && (if (s.yaw > 0) 1 else -1) == -firstTurnSign
            Challenge.HOLD -> centered(s) && abs(s.yaw) < 8f && (s.eyesOpen == null || s.eyesOpen > 0.3f)
            null -> false
        }
    }

    /** Feeds one frame. Returns true when this frame completed the current challenge. */
    fun onFrame(s: FaceSample): Boolean {
        if (done) return false
        if (passes(s)) {
            progress++
            if (progress >= framesRequired) {
                if (current == Challenge.TURN_A) firstTurnSign = if (s.yaw > 0) 1 else -1
                index++; progress = 0
                return true
            }
        } else progress = (progress - 1).coerceAtLeast(0)
        return false
    }

    /** Same scoring as the web (LiveSelfieVerification.jsx): 70 + 6 per challenge + 12 when all passed, capped at 100. */
    fun result(): LivenessResult {
        val passed = Challenge.entries.take(index).map { it.id }
        val score = (70 + passed.size * 6 + (if (done) 12 else 0)).coerceAtMost(100)
        return LivenessResult(sessionId, now(), done, score, passed)
    }
}

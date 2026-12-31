package com.otodial.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.graphics.Bitmap
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.contract.ActivityResultContracts
import androidx.camera.core.CameraSelector
import androidx.camera.core.ExperimentalGetImage
import androidx.camera.core.ImageAnalysis
import androidx.camera.core.ImageProxy
import androidx.camera.core.Preview
import androidx.camera.lifecycle.ProcessCameraProvider
import androidx.camera.view.PreviewView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.core.content.ContextCompat
import com.google.mlkit.vision.common.InputImage
import com.google.mlkit.vision.face.FaceDetection
import com.google.mlkit.vision.face.FaceDetectorOptions
import com.otodial.app.data.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import java.time.Instant
import java.time.LocalDate
import java.time.ZoneOffset
import java.util.concurrent.Executors

/**
 * Identity verification (KYC), fully native: details -> government ID photos -> live selfie (CameraX + on-device ML Kit
 * face tracking, the same center / turn / turn / hold challenges and scoring as the web) -> review & submit to
 * POST /api/users/upload-verification. Shows pending / approved / rejected status with the reviewer's reason.
 */
@Composable
fun KycScreen(
    status: KycStatus, defaultName: String, defaultCountry: String,
    onSubmit: suspend (KycForm, (Float) -> Unit) -> Pair<KycState?, String>,
    onBack: () -> Unit, onDone: () -> Unit,
    startWizard: Boolean = false, initialForm: KycForm? = null, initialStep: KycStep = KycStep.DETAILS, previewCamera: Boolean = false,
) {
    var wizard by remember { mutableStateOf(startWizard || status.state == KycState.NOT_SUBMITTED) }
    var submitted by remember { mutableStateOf<Pair<KycState, String>?>(null) }
    val s = submitted
    when {
        s != null -> KycResult(s.first, s.second, onDone)
        wizard && status.canSubmit -> KycWizard(initialForm ?: KycForm(legalName = defaultName, documentCountry = defaultCountry), initialStep, previewCamera, onSubmit,
            onBack = { if (status.state == KycState.NOT_SUBMITTED) onBack() else wizard = false }, onSubmitted = { st, m -> submitted = st to m })
        else -> KycStatusView(status, onBack, onStart = { wizard = true })
    }
}

@Composable
private fun KycStatusView(status: KycStatus, onBack: () -> Unit, onStart: () -> Unit) {
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Identity verification", onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            Spacer(Modifier.height(24.dp))
            when (status.state) {
                KycState.APPROVED -> HaloIcon(Icons.Rounded.VerifiedUser, 84.dp, success = true)
                KycState.PENDING -> HaloIcon(Icons.Rounded.HourglassTop, 84.dp)
                KycState.REJECTED -> HaloIcon(Icons.Rounded.Replay, 84.dp)
                KycState.NOT_SUBMITTED -> HaloIcon(Icons.Rounded.Badge, 84.dp)
            }
            Spacer(Modifier.height(22.dp))
            Text(when (status.state) {
                KycState.APPROVED -> "You're verified"
                KycState.PENDING -> "Verification in review"
                KycState.REJECTED -> "Let's try that again"
                KycState.NOT_SUBMITTED -> "Verify your identity"
            }, style = MaterialTheme.typography.headlineMedium, color = o.ink, textAlign = TextAlign.Center)
            Spacer(Modifier.height(8.dp))
            Text(when (status.state) {
                KycState.APPROVED -> "Your identity is confirmed. Calling and texting limits for verified accounts are unlocked."
                KycState.PENDING -> "Our compliance team is reviewing your documents. This usually takes less than one business day. We'll email you when it's done."
                KycState.REJECTED -> "Your last submission couldn't be approved. Review the note below and submit again."
                KycState.NOT_SUBMITTED -> "Carriers require ID verification for business calling. It takes about 2 minutes."
            }, style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
            Spacer(Modifier.height(20.dp))
            status.rejectionReason?.takeIf { status.state == KycState.REJECTED && it.isNotBlank() }?.let {
                Banner(it, Tone.DANGER, title = "Reviewer's note"); Spacer(Modifier.height(14.dp))
            }
            if (status.state != KycState.NOT_SUBMITTED) OtoCard {
                status.legalName?.let { ListRow(Icons.Rounded.Person, "Legal name", it); OtoDivider(64.dp) }
                ListRow(Icons.Rounded.Badge, "Document", KycDocs.label(status.documentType))
                if (status.submittedAt > 0) { OtoDivider(64.dp); ListRow(Icons.Rounded.Schedule, "Submitted", Fmt.relative(status.submittedAt)) }
            }
            Spacer(Modifier.height(22.dp))
            if (status.canSubmit) PrimaryButton(if (status.state == KycState.REJECTED) "Resubmit verification" else "Start verification", onStart, icon = Icons.Rounded.ArrowForward)
            else SecondaryButton("Done", onBack)
            Spacer(Modifier.height(28.dp))
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun KycWizard(
    initial: KycForm, initialStep: KycStep, previewCamera: Boolean,
    onSubmit: suspend (KycForm, (Float) -> Unit) -> Pair<KycState?, String>, onBack: () -> Unit, onSubmitted: (KycState, String) -> Unit,
) {
    val o = Oto.c
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var form by remember { mutableStateOf(initial) }
    var step by remember { mutableStateOf(initialStep) }
    var error by remember { mutableStateOf<String?>(null) }
    var showDob by remember { mutableStateOf(false) }
    var showCountry by remember { mutableStateOf(false) }
    var docTarget by remember { mutableStateOf<String?>(null) }   // "front" | "back" | "business"
    var docSheet by remember { mutableStateOf(false) }
    var loadingDoc by remember { mutableStateOf<String?>(null) }
    var consent by remember { mutableStateOf(false) }
    var submitting by remember { mutableStateOf(false) }
    var progress by remember { mutableFloatStateOf(0f) }
    var liveCamera by remember { mutableStateOf(previewCamera) }

    val photos = rememberPhotoSource(onPicked = { uri ->
        val target = docTarget ?: return@rememberPhotoSource
        loadingDoc = target
        scope.launch {
            val data = withContext(Dispatchers.IO) { Images.load(ctx, uri, Images.DOC_EDGE)?.let { Images.toDataUrl(it, 1_800_000) } }
            loadingDoc = null
            if (data == null) error = "That image couldn't be read. Try another photo."
            else { error = null; form = when (target) { "front" -> form.copy(idFront = data); "back" -> form.copy(idBack = data); else -> form.copy(businessDoc = data) } }
        }
    }, onError = { error = it })

    fun back() { error = null; if (step.ordinal == 0) onBack() else step = KycStep.entries[step.ordinal - 1] }
    fun next() {
        val e = form.stepError(step)
        if (e != null) { error = e; return }
        error = null
        if (step == KycStep.REVIEW) {
            if (!consent) { error = "Please confirm the information is accurate"; return }
            submitting = true; progress = 0f
            scope.launch {
                val (st, msg) = onSubmit(form) { p -> progress = p }
                submitting = false
                if (st != null) onSubmitted(st, msg) else error = msg
            }
        } else step = KycStep.entries[step.ordinal + 1]
    }

    androidx.activity.compose.BackHandler(!submitting) { if (liveCamera) liveCamera = false else back() }
    if (liveCamera && step == KycStep.SELFIE && form.selfie == null) {
        LivenessCapture(previewCamera, onCancel = { liveCamera = false }, onResult = { selfie, result -> form = form.copy(selfie = selfie, liveness = result); liveCamera = false })
        return
    }

    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Verify identity", { back() }, subtitle = "Step " + (step.ordinal + 1) + " of 4 · " + step.title)
        StepBar(step.ordinal, KycStep.entries.size, Modifier.padding(horizontal = 20.dp))
        Column(Modifier.weight(1f).verticalScroll(rememberScrollState()).padding(horizontal = 18.dp)) {
            Spacer(Modifier.height(18.dp))
            when (step) {
                KycStep.DETAILS -> {
                    Segmented(listOf(false to "Individual", true to "Business"), form.business, { form = form.copy(business = it) })
                    Spacer(Modifier.height(16.dp))
                    OtoField(form.legalName, { form = form.copy(legalName = it) }, "Full legal name", placeholder = "As shown on your ID", leading = Icons.Rounded.Person,
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words))
                    Spacer(Modifier.height(12.dp))
                    PickerField("Date of birth", form.dateOfBirth.takeIf { it.isNotBlank() }?.let { prettyDate(it) },
                        "Select date", { showDob = true }, leading = Icons.Rounded.Cake)
                    Spacer(Modifier.height(12.dp))
                    val c = Countries.byName(form.documentCountry) ?: Countries.byIso(form.documentCountry)
                    PickerField("Country of residence", c?.name ?: form.documentCountry, "Select country", { showCountry = true }, leadingText = c?.flag, leading = Icons.Rounded.Public)
                    Spacer(Modifier.height(12.dp))
                    OtoField(form.addressLine1, { form = form.copy(addressLine1 = it) }, "Street address", leading = Icons.Rounded.Home)
                    Spacer(Modifier.height(12.dp))
                    Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                        OtoField(form.city, { form = form.copy(city = it) }, "City", Modifier.weight(1f))
                        OtoField(form.stateRegion, { form = form.copy(stateRegion = it) }, "State / region", Modifier.weight(1f))
                    }
                    Spacer(Modifier.height(12.dp))
                    OtoField(form.postalCode, { form = form.copy(postalCode = it) }, "Postal code", leading = Icons.Rounded.MarkunreadMailbox)
                }
                KycStep.DOCUMENTS -> {
                    Text("Document type", style = MaterialTheme.typography.labelLarge, color = o.inkSoft, modifier = Modifier.padding(start = 2.dp, bottom = 8.dp))
                    KycDocs.types.chunked(2).forEach { row ->
                        Row(Modifier.padding(bottom = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                            row.forEach { (v, l) ->
                                val sel = form.documentType == v
                                Box(Modifier.weight(1f).height(46.dp).clip(RoundedCornerShape(14.dp)).background(if (sel) o.brandSoft else o.card)
                                    .border(if (sel) 2.dp else 1.dp, if (sel) o.brand else o.stroke, RoundedCornerShape(14.dp)).clickable { form = form.copy(documentType = v) },
                                    contentAlignment = Alignment.Center) { Text(l, style = MaterialTheme.typography.labelLarge, color = if (sel) o.brand else o.ink) }
                            }
                        }
                    }
                    Spacer(Modifier.height(8.dp))
                    DocTile(if (form.documentType == "passport") "Passport photo page" else "Front of ID", form.idFront, loadingDoc == "front") { docTarget = "front"; docSheet = true }
                    if (form.documentType != "passport") { Spacer(Modifier.height(12.dp)); DocTile("Back of ID", form.idBack, loadingDoc == "back") { docTarget = "back"; docSheet = true } }
                    if (form.business) { Spacer(Modifier.height(12.dp)); DocTile("Business registration document", form.businessDoc, loadingDoc == "business") { docTarget = "business"; docSheet = true } }
                    Spacer(Modifier.height(14.dp))
                    Banner("Use a clear, well-lit photo. All four corners visible, no glare, nothing covered.", Tone.INFO, Icons.Rounded.Lightbulb)
                }
                KycStep.SELFIE -> {
                    if (form.selfie != null) {
                        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                            val bmp = remember(form.selfie) { Images.decodeDataUrl(form.selfie, 480) }
                            Box(Modifier.size(200.dp).clip(CircleShape).background(o.cardAlt).border(4.dp, o.success, CircleShape), contentAlignment = Alignment.Center) {
                                if (bmp != null) Image(bmp.asImageBitmap(), "Your selfie", Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
                                else Icon(Icons.Rounded.Face, null, tint = o.inkMuted, modifier = Modifier.size(80.dp))
                            }
                            Spacer(Modifier.height(16.dp))
                            Pill("Liveness passed · score " + (form.liveness?.score ?: 0), o.success, o.successSoft, icon = Icons.Rounded.Verified)
                            Spacer(Modifier.height(16.dp))
                            SecondaryButton("Retake", { form = form.copy(selfie = null, liveness = null); liveCamera = true },
                                leading = { Icon(Icons.Rounded.Replay, null, tint = o.ink, modifier = Modifier.size(18.dp)) })
                        }
                    } else {
                        Column(Modifier.fillMaxWidth(), horizontalAlignment = Alignment.CenterHorizontally) {
                            HaloIcon(Icons.Rounded.Face, 80.dp)
                            Spacer(Modifier.height(18.dp))
                            Text("Quick live selfie", style = MaterialTheme.typography.headlineSmall, color = o.ink)
                            Spacer(Modifier.height(8.dp))
                            Text("We'll ask you to look at the camera, turn your head to each side, then hold still. It takes about 10 seconds.",
                                style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
                            Spacer(Modifier.height(18.dp))
                            OtoCard {
                                ListRow(Icons.Rounded.LightMode, "Find good light", "Face a window or lamp")
                                OtoDivider(64.dp)
                                ListRow(Icons.Rounded.FaceRetouchingOff, "Remove hats & sunglasses", "Glasses are fine")
                                OtoDivider(64.dp)
                                ListRow(Icons.Rounded.Lock, "Private", "Processed on your phone, sent only with your submission")
                            }
                            Spacer(Modifier.height(18.dp))
                            PrimaryButton("Start live selfie", { error = null; liveCamera = true }, icon = Icons.Rounded.PhotoCamera)
                        }
                    }
                }
                KycStep.REVIEW -> {
                    OtoCard {
                        ListRow(Icons.Rounded.Person, "Legal name", form.legalName + if (form.business) " · Business" else "")
                        OtoDivider(64.dp)
                        ListRow(Icons.Rounded.Cake, "Date of birth", prettyDate(form.dateOfBirth))
                        OtoDivider(64.dp)
                        ListRow(Icons.Rounded.Home, "Address", listOf(form.addressLine1, form.city, form.stateRegion, form.postalCode, form.documentCountry).filter { it.isNotBlank() }.joinToString(", "))
                        OtoDivider(64.dp)
                        ListRow(Icons.Rounded.Badge, KycDocs.label(form.documentType), listOfNotNull(form.idFront?.let { "Front" }, form.idBack?.let { "Back" }, form.businessDoc?.let { "Business doc" }).joinToString(" · ") + " attached")
                        OtoDivider(64.dp)
                        ListRow(Icons.Rounded.Face, "Live selfie", "Passed · score " + (form.liveness?.score ?: 0))
                    }
                    Spacer(Modifier.height(14.dp))
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).clickable { consent = !consent }.padding(vertical = 6.dp), verticalAlignment = Alignment.Top) {
                        Checkbox(consent, { consent = it }, colors = CheckboxDefaults.colors(checkedColor = o.brand, uncheckedColor = o.inkMuted))
                        Text("I confirm this information is accurate and the documents are mine. Otodial uses them only to verify my identity, as described in the Privacy Policy.",
                            style = MaterialTheme.typography.bodyMedium, color = o.inkSoft, modifier = Modifier.padding(top = 12.dp))
                    }
                    if (submitting) {
                        Spacer(Modifier.height(12.dp))
                        Text(if (progress < 1f) "Uploading securely… " + (progress * 100).toInt() + "%" else "Processing…", style = MaterialTheme.typography.bodyMedium, color = o.inkSoft)
                        Spacer(Modifier.height(6.dp))
                        LinearProgressIndicator(progress = { progress.coerceIn(0.02f, 1f) }, modifier = Modifier.fillMaxWidth().height(6.dp).clip(RoundedCornerShape(3.dp)), color = o.brand, trackColor = o.cardAlt)
                    }
                }
            }
            error?.let { Spacer(Modifier.height(14.dp)); Banner(it, Tone.DANGER) }
            Spacer(Modifier.height(20.dp))
        }
        Row(Modifier.fillMaxWidth().background(o.bg).navigationBarsPadding().padding(horizontal = 18.dp, vertical = 12.dp), horizontalArrangement = Arrangement.spacedBy(10.dp)) {
            if (step.ordinal > 0) SecondaryButton("Back", { back() }, Modifier.weight(0.4f), enabled = !submitting)
            PrimaryButton(if (step == KycStep.REVIEW) "Submit" else "Continue", { next() }, Modifier.weight(1f), loading = submitting,
                enabled = !(step == KycStep.SELFIE && form.selfie == null))
        }
    }

    if (showDob) {
        val st = rememberDatePickerState(
            initialSelectedDateMillis = form.dateOfBirth.takeIf { it.isNotBlank() }?.let { runCatching { LocalDate.parse(it).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli() }.getOrNull() },
            initialDisplayedMonthMillis = LocalDate.now().minusYears(30).atStartOfDay(ZoneOffset.UTC).toInstant().toEpochMilli(),
            yearRange = 1920..LocalDate.now().year - 18,
        )
        DatePickerDialog(onDismissRequest = { showDob = false },
            confirmButton = { TextButton({ st.selectedDateMillis?.let { form = form.copy(dateOfBirth = Instant.ofEpochMilli(it).atZone(ZoneOffset.UTC).toLocalDate().toString()) }; showDob = false }) { Text("OK", color = o.brand) } },
            dismissButton = { TextButton({ showDob = false }) { Text("Cancel", color = o.inkSoft) } }) { DatePicker(st, showModeToggle = true) }
    }
    if (showCountry) CountrySheet({ showCountry = false }, { form = form.copy(documentCountry = it.name); showCountry = false },
        Countries.byName(form.documentCountry), showDial = false)
    if (docSheet) PhotoSourceSheet("Add document photo", { docSheet = false }, photos.camera, photos.gallery)
}

@Composable
private fun DocTile(title: String, data: String?, loading: Boolean, onClick: () -> Unit) {
    val o = Oto.c
    val bmp = remember(data) { data?.let { Images.decodeDataUrl(it, 640) } }
    Box(Modifier.fillMaxWidth().height(150.dp).clip(RoundedCornerShape(20.dp)).background(o.card)
        .border(if (data != null) 2.dp else 1.dp, if (data != null) o.success else o.stroke, RoundedCornerShape(20.dp)).clickable(onClick = onClick), contentAlignment = Alignment.Center) {
        if (bmp != null) {
            Image(bmp.asImageBitmap(), title, Modifier.fillMaxSize(), contentScale = ContentScale.Crop)
            Box(Modifier.fillMaxSize().background(Brush.verticalGradient(listOf(Color.Transparent, Color.Black.copy(alpha = 0.55f)))))
            Row(Modifier.align(Alignment.BottomStart).padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.CheckCircle, null, tint = Color.White, modifier = Modifier.size(18.dp))
                Spacer(Modifier.width(6.dp))
                Text(title + " · tap to replace", color = Color.White, style = MaterialTheme.typography.labelLarge)
            }
        } else if (loading) CircularProgressIndicator(color = o.brand, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
        else Column(horizontalAlignment = Alignment.CenterHorizontally) {
            Box(Modifier.size(48.dp).clip(Squircle).background(o.brandSoft), contentAlignment = Alignment.Center) { Icon(Icons.Rounded.AddAPhoto, null, tint = o.brand) }
            Spacer(Modifier.height(10.dp))
            Text(title, style = MaterialTheme.typography.titleSmall, color = o.ink)
            Text("Take a photo or choose one", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
        }
    }
}

/** Full-screen live selfie: front camera, face tracking, guided challenges, auto-capture on the final "hold". */
@Composable
private fun LivenessCapture(preview: Boolean, onCancel: () -> Unit, onResult: (String, LivenessResult) -> Unit) {
    val ctx = LocalContext.current
    var granted by remember { mutableStateOf(preview || ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) }
    var denied by remember { mutableStateOf(false) }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { granted = it; denied = !it }
    LaunchedEffect(Unit) { if (!granted) perm.launch(Manifest.permission.CAMERA) }
    val session = remember { LivenessSession() }
    var tick by remember { mutableIntStateOf(0) }
    var feedback by remember { mutableStateOf<String?>(null) }
    var failed by remember { mutableStateOf<String?>(null) }
    var finishing by remember { mutableStateOf(false) }
    if (preview) LaunchedEffect(Unit) { repeat(8) { session.onFrame(FaceSample(1, 0.5f, 0.45f, 0.45f, 0f, 0.9f)) }; tick++ }

    Box(Modifier.fillMaxSize().background(Brand.callBg)) {
        if (preview) Box(Modifier.fillMaxSize().background(Brush.radialGradient(listOf(Color(0xFF2A2F55), Brand.callBg))))
        else if (granted) CameraFeed(onFrame = { sample, still ->
            if (finishing) return@CameraFeed
            feedback = session.feedback(sample)
            session.onFrame(sample)
            tick++
            if (session.done) {
                finishing = true
                val bmp = still()
                if (bmp == null) { failed = "Couldn't capture the photo. Please try again."; finishing = false }
                else onResult(Images.toDataUrl(bmp, 700_000), session.result())
            }
        }, onError = { failed = it })
        // Oval guide + progress ring
        val o = Oto.c
        val frac = remember(tick) { session.fraction }
        Canvas(Modifier.fillMaxSize()) {
            val h = minOf(size.width * 0.72f * 1.28f, (size.height - 260.dp.toPx()).coerceAtLeast(120.dp.toPx()))
            val w = h / 1.28f
            val top = 76.dp.toPx()
            val bottom = (size.height - 170.dp.toPx()).coerceAtLeast(top + h)
            val tl = Offset((size.width - w) / 2, top + (bottom - top - h) / 2)
            drawOval(Color.White.copy(alpha = 0.25f), tl, Size(w, h), style = Stroke(6.dp.toPx()))
            drawArc(Brush.sweepGradient(listOf(Color(0xFF34D399), Color(0xFF6366F1), Color(0xFF34D399))), -90f, 360f * frac, false, tl, Size(w, h),
                style = Stroke(8.dp.toPx(), cap = StrokeCap.Round))
        }
        Row(Modifier.fillMaxWidth().statusBarsPadding().padding(12.dp), verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.Close, "Cancel", onCancel, bg = Color.White.copy(alpha = 0.14f), tint = Color.White)
            Spacer(Modifier.weight(1f))
            Pill("Live check", Color.White, Color.White.copy(alpha = 0.14f), icon = Icons.Rounded.FiberManualRecord)
        }
        Column(Modifier.align(Alignment.BottomCenter).fillMaxWidth().navigationBarsPadding().padding(24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
            val ch = remember(tick) { session.current }
            Text("Step " + (minOf(session.index, 3) + 1) + " of 4", style = MaterialTheme.typography.labelLarge, color = Color.White.copy(alpha = 0.7f))
            Spacer(Modifier.height(6.dp))
            Text(ch?.title ?: "Done!", style = MaterialTheme.typography.headlineSmall, color = Color.White, textAlign = TextAlign.Center)
            Spacer(Modifier.height(6.dp))
            Text(failed ?: (if (denied) "Camera access is needed for the live selfie. Allow it in Settings." else feedback ?: ch?.hint ?: "Saving your selfie…"),
                style = MaterialTheme.typography.bodyLarge, color = if (failed != null || denied) o.warn else Color.White.copy(alpha = 0.85f), textAlign = TextAlign.Center)
            if (denied) { Spacer(Modifier.height(14.dp)); SecondaryButton("Open settings", { ctx.openAppSettings() }) }
        }
    }
}

@androidx.annotation.OptIn(ExperimentalGetImage::class)
@Composable
private fun CameraFeed(onFrame: (FaceSample, () -> Bitmap?) -> Unit, onError: (String) -> Unit) {
    val ctx = LocalContext.current
    val owner = androidx.compose.ui.platform.LocalLifecycleOwner.current
    val executor = remember { Executors.newSingleThreadExecutor() }
    val detector = remember {
        FaceDetection.getClient(FaceDetectorOptions.Builder().setPerformanceMode(FaceDetectorOptions.PERFORMANCE_MODE_FAST)
            .setClassificationMode(FaceDetectorOptions.CLASSIFICATION_MODE_ALL).setMinFaceSize(0.2f).build())
    }
    DisposableEffect(Unit) { onDispose { runCatching { detector.close() }; executor.shutdown() } }
    AndroidView(factory = { c ->
        val view = PreviewView(c).apply { scaleType = PreviewView.ScaleType.FILL_CENTER; implementationMode = PreviewView.ImplementationMode.COMPATIBLE }
        val future = ProcessCameraProvider.getInstance(c)
        future.addListener({
            try {
                val provider = future.get()
                val preview = Preview.Builder().build().also { it.surfaceProvider = view.surfaceProvider }
                val analysis = ImageAnalysis.Builder().setBackpressureStrategy(ImageAnalysis.STRATEGY_KEEP_ONLY_LATEST)
                    .setOutputImageFormat(ImageAnalysis.OUTPUT_IMAGE_FORMAT_RGBA_8888).build()
                analysis.setAnalyzer(executor) { proxy: ImageProxy ->
                    val media = proxy.image
                    if (media == null) { proxy.close(); return@setAnalyzer }
                    val rot = proxy.imageInfo.rotationDegrees
                    val w = (if (rot % 180 == 0) proxy.width else proxy.height).toFloat()
                    val h = (if (rot % 180 == 0) proxy.height else proxy.width).toFloat()
                    detector.process(InputImage.fromMediaImage(media, rot)).addOnSuccessListener { faces ->
                        val f = faces.maxByOrNull { it.boundingBox.width() }
                        val sample = if (f == null) FaceSample(0) else FaceSample(
                            faces.size, f.boundingBox.exactCenterX() / w, f.boundingBox.exactCenterY() / h, f.boundingBox.width() / w, f.headEulerAngleY,
                            listOfNotNull(f.leftEyeOpenProbability, f.rightEyeOpenProbability).minOrNull())
                        // Still frame for the final capture, converted only when asked (on this frame, before close()).
                        val still: () -> Bitmap? = { runCatching { Images.prepare(proxy.toBitmap(), Images.SELFIE_EDGE, rot, mirror = true) }.getOrNull() }
                        ContextCompat.getMainExecutor(c).execute { try { onFrame(sample, still) } finally { proxy.close() } }
                    }.addOnFailureListener { proxy.close() }
                }
                provider.unbindAll()
                provider.bindToLifecycle(owner, CameraSelector.DEFAULT_FRONT_CAMERA, preview, analysis)
            } catch (e: Exception) { onError("The front camera isn't available on this device.") }
        }, ContextCompat.getMainExecutor(c))
        view
    }, modifier = Modifier.fillMaxSize(), onRelease = { runCatching { ProcessCameraProvider.getInstance(ctx).get().unbindAll() } })
}

@Composable
private fun KycResult(state: KycState, message: String, onDone: () -> Unit) {
    val o = Oto.c
    Column(Modifier.fillMaxSize().background(o.bg).systemBarsPadding().padding(28.dp), horizontalAlignment = Alignment.CenterHorizontally, verticalArrangement = Arrangement.Center) {
        HaloIcon(if (state == KycState.APPROVED) Icons.Rounded.VerifiedUser else Icons.Rounded.MarkEmailRead, 88.dp, success = state == KycState.APPROVED)
        Spacer(Modifier.height(24.dp))
        Text(if (state == KycState.APPROVED) "You're verified!" else "Submitted for review", style = MaterialTheme.typography.headlineMedium, color = o.ink)
        Spacer(Modifier.height(10.dp))
        Text(message.ifBlank { "We'll email you as soon as our team finishes reviewing — usually within one business day." },
            style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center)
        Spacer(Modifier.height(30.dp))
        PrimaryButton("Done", onDone)
    }
}

private fun prettyDate(iso: String): String = runCatching { LocalDate.parse(iso) }.getOrNull()
    ?.let { d -> d.month.name.lowercase().replaceFirstChar { c -> c.uppercase() } + " " + d.dayOfMonth + ", " + d.year } ?: iso

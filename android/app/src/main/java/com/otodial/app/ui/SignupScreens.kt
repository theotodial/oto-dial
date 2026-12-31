package com.otodial.app.ui

import androidx.compose.animation.AnimatedVisibility
import androidx.compose.animation.animateColorAsState
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.ClickableText
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.ArrowForward
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.focus.FocusDirection
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalFocusManager
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.app.data.*
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch

/** Calm form backdrop: one soft brand glow behind the header (both themes). */
@Composable
fun AuthGlow(modifier: Modifier = Modifier) {
    val o = Oto.c
    Canvas(modifier.fillMaxSize().background(o.bg)) {
        val a = if (o.dark) 0.30f else 0.14f
        drawCircle(Brush.radialGradient(listOf(Brand.Indigo.copy(alpha = a), Color.Transparent), center = Offset(size.width * 0.15f, 0f), radius = size.width * 0.9f),
            radius = size.width * 0.9f, center = Offset(size.width * 0.15f, 0f))
        drawCircle(Brush.radialGradient(listOf(Brand.Purple.copy(alpha = a * 0.7f), Color.Transparent), center = Offset(size.width, size.height * 0.08f), radius = size.width * 0.6f),
            radius = size.width * 0.6f, center = Offset(size.width, size.height * 0.08f))
    }
}

@Composable
private fun BenefitChip(icon: ImageVector, text: String, modifier: Modifier = Modifier) {
    val o = Oto.c
    Row(modifier.clip(RoundedCornerShape(50)).background(o.card).border(1.dp, o.stroke, RoundedCornerShape(50)).padding(horizontal = 10.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Icon(icon, null, tint = o.brand, modifier = Modifier.size(14.dp))
        Spacer(Modifier.width(5.dp))
        Text(text, style = MaterialTheme.typography.labelMedium, color = o.inkSoft, maxLines = 1)
    }
}

/** Strength meter: four segments that fill and recolour as the password improves, plus a live checklist. */
@Composable
fun PasswordMeter(pw: String) {
    val o = Oto.c
    val score = PasswordStrength.score(pw)
    val color by animateColorAsState(when (score) { 0 -> o.stroke; 1 -> o.danger; 2 -> o.warn; 3 -> Brand.Teal; else -> o.success }, label = "pw")
    Column(Modifier.fillMaxWidth().padding(top = 10.dp)) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Row(Modifier.weight(1f), horizontalArrangement = Arrangement.spacedBy(5.dp)) {
                repeat(4) { i ->
                    val f by animateFloatAsState(if (i < score) 1f else 0f, tween(250), label = "seg")
                    Box(Modifier.weight(1f).height(5.dp).clip(RoundedCornerShape(3.dp)).background(o.cardAlt)) {
                        Box(Modifier.fillMaxHeight().fillMaxWidth(f).background(color))
                    }
                }
            }
            if (score > 0) Text(PasswordStrength.label(score), style = MaterialTheme.typography.labelMedium, color = color, modifier = Modifier.padding(start = 10.dp).widthIn(min = 56.dp), textAlign = TextAlign.End)
        }
        Spacer(Modifier.height(8.dp))
        Row(horizontalArrangement = Arrangement.spacedBy(12.dp)) {
            PasswordStrength.checks(pw).forEach { (label, ok) ->
                Row(verticalAlignment = Alignment.CenterVertically) {
                    Icon(if (ok) Icons.Rounded.CheckCircle else Icons.Rounded.RadioButtonUnchecked, null, tint = if (ok) o.success else o.inkMuted, modifier = Modifier.size(14.dp))
                    Spacer(Modifier.width(4.dp))
                    Text(label, style = MaterialTheme.typography.bodySmall, color = if (ok) o.inkSoft else o.inkMuted, maxLines = 1)
                }
            }
        }
    }
}

/**
 * Redesigned "Create account" (v1.3). One airy column with smart grouping: Google first (fastest), then name, email,
 * password with a live strength meter, country + optional phone, referral, and an explicit Terms & Privacy consent.
 * Submits SignupForm.payload() to POST /api/auth/register (MongoDB User) and the country via PATCH /api/users/profile.
 */
@Composable
fun SignupScreen(
    onSubmit: suspend (SignupForm) -> String?, onGoogle: () -> Unit, googleLoading: Boolean, externalError: String?,
    onBack: () -> Unit, onSignIn: () -> Unit, onOpenLink: (String) -> Unit,
    initial: SignupForm = SignupForm(), showErrors: Boolean = false,
) {
    val o = Oto.c
    var f by remember { mutableStateOf(initial) }
    var show by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var attempted by remember { mutableStateOf(showErrors) }
    var countrySheet by remember { mutableStateOf(false) }
    var referralOpen by remember { mutableStateOf(initial.referral.isNotEmpty()) }
    var error by remember(externalError) { mutableStateOf(externalError) }
    val scope = rememberCoroutineScope()
    val focus = LocalFocusManager.current
    val errs = if (attempted) f.errors() else emptyMap()
    val next = KeyboardActions(onNext = { focus.moveFocus(FocusDirection.Down) })
    val submit: () -> Unit = {
        attempted = true
        if (f.valid && !busy) {
            busy = true; error = null; focus.clearFocus()
            scope.launch { error = try { onSubmit(f) } catch (e: Exception) { "Something went wrong. Please try again." }; busy = false }
        }
    }
    Box(Modifier.fillMaxSize()) {
        AuthGlow()
        Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp)) {
            Spacer(Modifier.height(8.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", onBack, bg = o.card)
                Spacer(Modifier.weight(1f))
                Text("Have an account? ", style = MaterialTheme.typography.bodyMedium, color = o.inkSoft)
                Text("Sign in", style = MaterialTheme.typography.labelLarge, color = o.brand,
                    modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onSignIn).padding(horizontal = 4.dp, vertical = 8.dp))
            }
            Spacer(Modifier.height(18.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                LogoMark(40.dp)
                Spacer(Modifier.width(10.dp))
                Text("otodial", style = MaterialTheme.typography.titleLarge.copy(fontWeight = FontWeight.Bold, letterSpacing = (-0.5).sp), color = o.ink)
            }
            Spacer(Modifier.height(18.dp))
            Text("Create your account", style = MaterialTheme.typography.headlineMedium.copy(fontSize = 30.sp), color = o.ink)
            Spacer(Modifier.height(6.dp))
            Text("Your US business line, live in minutes. Call and text from anywhere.", style = MaterialTheme.typography.bodyLarge, color = o.inkSoft)
            Spacer(Modifier.height(14.dp))
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                BenefitChip(Icons.Rounded.HighQuality, "HD calls")
                BenefitChip(Icons.Rounded.Sms, "SMS")
                BenefitChip(Icons.Rounded.Tag, "Local number")
            }
            Spacer(Modifier.height(22.dp))
            GoogleButton(onGoogle, loading = googleLoading, text = "Sign up with Google")
            Row(Modifier.fillMaxWidth().padding(vertical = 18.dp), verticalAlignment = Alignment.CenterVertically) {
                HorizontalDivider(Modifier.weight(1f), color = o.stroke)
                Text("  or with your email  ", style = MaterialTheme.typography.labelMedium, color = o.inkMuted)
                HorizontalDivider(Modifier.weight(1f), color = o.stroke)
            }
            OtoCard(padding = PaddingValues(16.dp)) {
                Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                    OtoField(f.firstName, { f = f.copy(firstName = it) }, "First name", Modifier.weight(1f), placeholder = "Jane", error = errs[SignupField.FIRST],
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next), keyboardActions = next)
                    OtoField(f.lastName, { f = f.copy(lastName = it) }, "Last name", Modifier.weight(1f), placeholder = "Cooper", error = errs[SignupField.LAST],
                        keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words, imeAction = ImeAction.Next), keyboardActions = next)
                }
                Spacer(Modifier.height(14.dp))
                OtoField(f.email, { f = f.copy(email = it.trim()) }, "Email", placeholder = "you@company.com", leading = Icons.Rounded.AlternateEmail, error = errs[SignupField.EMAIL],
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next), keyboardActions = next)
                Spacer(Modifier.height(14.dp))
                OtoField(f.password, { f = f.copy(password = it) }, "Password", placeholder = "At least 8 characters", leading = Icons.Rounded.Lock, error = errs[SignupField.PASSWORD],
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Next), keyboardActions = next,
                    visual = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                    trailing = {
                        Box(Modifier.size(40.dp).clip(CircleShape).clickable { show = !show }, contentAlignment = Alignment.Center) {
                            Icon(if (show) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (show) "Hide password" else "Show password", tint = o.inkMuted, modifier = Modifier.size(20.dp))
                        }
                    })
                PasswordMeter(f.password)
            }
            Spacer(Modifier.height(12.dp))
            OtoCard(padding = PaddingValues(16.dp)) {
                PickerField("Country", f.country.name, "Choose your country", { countrySheet = true }, leadingText = f.country.flag)
                Spacer(Modifier.height(14.dp))
                OtoField(f.phone, { s -> f = f.copy(phone = s.filter { it.isDigit() || it == ' ' || it == '-' }.take(18)) }, "Mobile number", placeholder = "Optional",
                    error = errs[SignupField.PHONE], helper = "Optional. For account recovery only, never shared.",
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone, imeAction = ImeAction.Done), keyboardActions = KeyboardActions(onDone = { focus.clearFocus() }),
                    trailing = { Text(f.country.dial, style = MaterialTheme.typography.labelLarge, color = o.inkMuted, modifier = Modifier.padding(end = 4.dp)) })
            }
            Spacer(Modifier.height(10.dp))
            AnimatedVisibility(referralOpen) {
                OtoField(f.referral, { f = f.copy(referral = it.trim().take(40)) }, "Referral code", placeholder = "e.g. OTO25", leading = Icons.Rounded.Redeem,
                    modifier = Modifier.padding(top = 6.dp, bottom = 4.dp))
            }
            if (!referralOpen) Text("Have a referral code?", style = MaterialTheme.typography.labelLarge, color = o.brand,
                modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable { referralOpen = true }.padding(horizontal = 4.dp, vertical = 8.dp))
            Spacer(Modifier.height(8.dp))
            val termsErr = errs[SignupField.TERMS]
            Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(14.dp)).clickable { f = f.copy(acceptTerms = !f.acceptTerms) }
                .then(if (termsErr != null) Modifier.border(1.dp, o.danger, RoundedCornerShape(14.dp)) else Modifier).padding(8.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(24.dp).clip(RoundedCornerShape(7.dp)).background(if (f.acceptTerms) o.brand else o.card)
                    .border(1.5.dp, if (f.acceptTerms) o.brand else if (termsErr != null) o.danger else o.stroke, RoundedCornerShape(7.dp)), contentAlignment = Alignment.Center) {
                    if (f.acceptTerms) Icon(Icons.Rounded.Check, "Accepted", tint = Color.White, modifier = Modifier.size(16.dp))
                }
                Spacer(Modifier.width(12.dp))
                val txt = buildAnnotatedString {
                    withStyle(SpanStyle(color = o.inkSoft)) { append("I agree to Otodial's ") }
                    pushStringAnnotation("link", "/terms"); withStyle(SpanStyle(color = o.brand, fontWeight = FontWeight.SemiBold)) { append("Terms of Service") }; pop()
                    withStyle(SpanStyle(color = o.inkSoft)) { append(" and ") }
                    pushStringAnnotation("link", "/privacy"); withStyle(SpanStyle(color = o.brand, fontWeight = FontWeight.SemiBold)) { append("Privacy Policy") }; pop()
                }
                @Suppress("DEPRECATION")
                ClickableText(txt, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f)) { off ->
                    val link = txt.getStringAnnotations("link", off, off).firstOrNull()?.item
                    if (link != null) onOpenLink(link) else f = f.copy(acceptTerms = !f.acceptTerms)
                }
            }
            if (termsErr != null) Text(termsErr, style = MaterialTheme.typography.bodySmall, color = o.danger, modifier = Modifier.padding(start = 8.dp, top = 4.dp))
            if (error != null) {
                Spacer(Modifier.height(12.dp))
                Banner(error!!, Tone.DANGER)
            }
            Spacer(Modifier.height(18.dp))
            PrimaryButton("Create account", submit, loading = busy, icon = Icons.AutoMirrored.Rounded.ArrowForward)
            Spacer(Modifier.height(14.dp))
            Row(Modifier.fillMaxWidth(), horizontalArrangement = Arrangement.Center, verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Lock, null, tint = o.inkMuted, modifier = Modifier.size(13.dp))
                Spacer(Modifier.width(6.dp))
                Text("Encrypted in transit · We never sell your data", style = MaterialTheme.typography.bodySmall, color = o.inkMuted)
            }
            Spacer(Modifier.height(28.dp))
        }
    }
    if (countrySheet) CountrySheet({ countrySheet = false }, { c -> f = f.copy(country = c); countrySheet = false }, f.country)
}

// ------------------------------------------------------------------------------------------------ forgot / reset

private enum class ResetStage { REQUEST, SENT, RESET, DONE }

/** In-app password reset: request the email (POST /api/auth/forgot-password), then paste the link + new password (POST /api/auth/reset-password). */
@Composable
fun ForgotPasswordScreen(initialEmail: String, onSend: suspend (String) -> String?, onReset: suspend (String, String) -> String?, onBack: () -> Unit,
                         onOpenMail: () -> Unit, startStage: Int = 0) {
    val o = Oto.c
    var stage by remember { mutableStateOf(ResetStage.entries[startStage.coerceIn(0, 3)]) }
    var email by remember { mutableStateOf(initialEmail) }
    var link by remember { mutableStateOf("") }
    var pw by remember { mutableStateOf("") }
    var show by remember { mutableStateOf(false) }
    var busy by remember { mutableStateOf(false) }
    var error by remember { mutableStateOf<String?>(null) }
    val scope = rememberCoroutineScope()
    Box(Modifier.fillMaxSize()) {
        AuthGlow()
        Column(Modifier.fillMaxSize().systemBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp)) {
            Spacer(Modifier.height(8.dp))
            IconTile(Icons.AutoMirrored.Rounded.ArrowBack, "Back", { if (stage == ResetStage.RESET) stage = ResetStage.SENT else onBack() }, bg = o.card)
            Spacer(Modifier.height(26.dp))
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                HaloIcon(when (stage) { ResetStage.REQUEST -> Icons.Rounded.LockReset; ResetStage.SENT -> Icons.Rounded.MarkEmailRead; ResetStage.RESET -> Icons.Rounded.Password; ResetStage.DONE -> Icons.Rounded.Check },
                    78.dp, success = stage == ResetStage.DONE)
            }
            Spacer(Modifier.height(18.dp))
            val (title, body) = when (stage) {
                ResetStage.REQUEST -> "Reset your password" to "Enter the email you signed up with and we'll send you a secure reset link."
                ResetStage.SENT -> "Check your inbox" to "If an account exists for $email, a reset link is on its way. It expires soon, so use it right away."
                ResetStage.RESET -> "Choose a new password" to "Copy the reset link from the email, paste it here, and pick a new password."
                ResetStage.DONE -> "Password updated" to "You're all set. Sign in with your new password."
            }
            Text(title, style = MaterialTheme.typography.headlineMedium, color = o.ink, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            Text(body, style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(26.dp))
            when (stage) {
                ResetStage.REQUEST -> {
                    OtoField(email, { email = it.trim() }, "Email", placeholder = "you@company.com", leading = Icons.Rounded.AlternateEmail,
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Done))
                    Spacer(Modifier.height(18.dp))
                    PrimaryButton("Send reset link", { busy = true; error = null; scope.launch { val e = onSend(email); busy = false; if (e == null) stage = ResetStage.SENT else error = e } }, loading = busy)
                }
                ResetStage.SENT -> {
                    PrimaryButton("Open email app", onOpenMail, icon = Icons.Rounded.Email)
                    Spacer(Modifier.height(12.dp))
                    SecondaryButton("I have the reset link", { error = null; stage = ResetStage.RESET })
                    Spacer(Modifier.height(6.dp))
                    TextButton({ busy = true; scope.launch { error = onSend(email); busy = false } }, Modifier.fillMaxWidth(), enabled = !busy) {
                        Text(if (busy) "Sending…" else "Didn't get it? Send again", color = o.brand)
                    }
                }
                ResetStage.RESET -> {
                    val bad = link.isNotBlank() && ResetLink.token(link) == null
                    OtoField(link, { link = it }, "Reset link", placeholder = "Paste the link from the email", leading = Icons.Rounded.Link,
                        helper = "Long-press and paste the whole link", error = if (bad) "That doesn't look like a reset link" else null)
                    Spacer(Modifier.height(14.dp))
                    OtoField(pw, { pw = it }, "New password", placeholder = "At least 8 characters", leading = Icons.Rounded.Lock,
                        visual = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                        keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Done),
                        trailing = { Box(Modifier.size(40.dp).clip(CircleShape).clickable { show = !show }, contentAlignment = Alignment.Center) {
                            Icon(if (show) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, null, tint = o.inkMuted, modifier = Modifier.size(20.dp)) } })
                    PasswordMeter(pw)
                    Spacer(Modifier.height(18.dp))
                    PrimaryButton("Update password", { busy = true; error = null; scope.launch { val e = onReset(link, pw); busy = false; if (e == null) stage = ResetStage.DONE else error = e } },
                        loading = busy, enabled = ResetLink.token(link) != null && pw.length >= 8)
                }
                ResetStage.DONE -> PrimaryButton("Back to sign in", onBack)
            }
            if (error != null) { Spacer(Modifier.height(14.dp)); Banner(error!!, Tone.DANGER) }
            Spacer(Modifier.height(28.dp))
        }
    }
}

// ------------------------------------------------------------------------------------------------ email verification

/**
 * Email verification (backend: link in email -> GET /api/auth/verify-email; resend -> POST /api/auth/resend-verification
 * with a 45 s server cooldown; status -> isEmailVerified in /api/app/bootstrap).
 */
@Composable
fun VerifyEmailScreen(email: String, verified: Boolean, onResend: suspend () -> Pair<Boolean, String>, onCheck: suspend () -> Boolean,
                      onOpenMail: () -> Unit, onBack: () -> Unit, onContinue: () -> Unit, initialCooldown: Int = 0) {
    val o = Oto.c
    var cooldown by remember { mutableIntStateOf(initialCooldown) }
    var busy by remember { mutableStateOf(false) }
    var checking by remember { mutableStateOf(false) }
    var note by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    val scope = rememberCoroutineScope()
    LaunchedEffect(cooldown > 0) { while (cooldown > 0) { delay(1000); cooldown-- } }
    LifecycleResume { if (!verified) scope.launch { onCheck() } }
    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Verify email", onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp)) {
            Spacer(Modifier.height(18.dp))
            Box(Modifier.fillMaxWidth(), contentAlignment = Alignment.Center) {
                HaloIcon(if (verified) Icons.Rounded.MarkEmailRead else Icons.Rounded.Mail, 84.dp, success = verified)
            }
            Spacer(Modifier.height(18.dp))
            Text(if (verified) "Email verified" else "Confirm your email", style = MaterialTheme.typography.headlineMedium, color = o.ink,
                textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(8.dp))
            Text(if (verified) "Thanks! $email is confirmed. Receipts and account alerts will go there."
                else "We sent a verification link to", style = MaterialTheme.typography.bodyLarge, color = o.inkSoft, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            if (!verified) {
                Spacer(Modifier.height(4.dp))
                Text(email, style = MaterialTheme.typography.titleMedium, color = o.ink, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
                Spacer(Modifier.height(22.dp))
                OtoCard(padding = PaddingValues(16.dp)) {
                    listOf("Open the email from Otodial" to Icons.Rounded.Inbox, "Tap the verify link in the message" to Icons.Rounded.TouchApp,
                        "Come back here, we'll detect it" to Icons.Rounded.Autorenew).forEachIndexed { i, (t, ic) ->
                        Row(Modifier.padding(vertical = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                            Box(Modifier.size(30.dp).clip(CircleShape).background(o.brandSoft), contentAlignment = Alignment.Center) {
                                Text((i + 1).toString(), style = MaterialTheme.typography.labelLarge, color = o.brand)
                            }
                            Spacer(Modifier.width(12.dp))
                            Text(t, style = MaterialTheme.typography.bodyMedium, color = o.ink, modifier = Modifier.weight(1f).padding(end = 10.dp))
                            Icon(ic, null, tint = o.inkMuted, modifier = Modifier.size(18.dp))
                        }
                    }
                }
                Spacer(Modifier.height(20.dp))
                PrimaryButton("Open email app", onOpenMail, icon = Icons.Rounded.Email)
                Spacer(Modifier.height(12.dp))
                SecondaryButton(if (checking) "Checking…" else "I've verified, check status", {
                    checking = true; note = null
                    scope.launch { val ok = onCheck(); checking = false; note = if (ok) true to "Verified! You're good to go." else false to "Not verified yet. Open the link in the email, then try again." }
                }, enabled = !checking, leading = { Icon(Icons.Rounded.Refresh, null, tint = o.ink, modifier = Modifier.size(18.dp)) })
                Spacer(Modifier.height(6.dp))
                TextButton({
                    busy = true; note = null
                    scope.launch { val r = onResend(); busy = false; note = r; if (r.first) cooldown = 45 }
                }, Modifier.fillMaxWidth(), enabled = !busy && cooldown == 0) {
                    Text(when { busy -> "Sending…"; cooldown > 0 -> "Resend available in " + cooldown + "s"; else -> "Resend verification email" },
                        color = if (cooldown > 0) o.inkMuted else o.brand, style = MaterialTheme.typography.labelLarge)
                }
                Text("Can't find it? Check Spam or Promotions.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            } else {
                Spacer(Modifier.height(26.dp))
                PrimaryButton("Continue", onContinue, icon = Icons.AutoMirrored.Rounded.ArrowForward)
            }
            note?.let { (ok, msg) -> Spacer(Modifier.height(14.dp)); Banner(msg, if (ok) Tone.SUCCESS else Tone.WARN) }
            Spacer(Modifier.height(28.dp))
        }
    }
}

// ------------------------------------------------------------------------------------------------ welcome checklist

/**
 * Post-signup guided setup: 1 Verify email -> 2 Choose a plan (in-app Stripe) -> 3 Pick a number -> 4 Verify identity.
 * Every step opens in the app; "Skip for now" lands on the dashboard and Profile keeps a "Finish setup" card.
 */
@Composable
fun SetupScreen(firstName: String?, user: User?, account: Account?, numbers: List<String>, onStep: (SetupStep) -> Unit, onSkip: () -> Unit) {
    val o = Oto.c
    val done = Setup.completed(user, account, numbers)
    val next = Setup.next(user, account, numbers)
    Box(Modifier.fillMaxSize()) {
        AuthGlow()
        Column(Modifier.fillMaxSize().systemBarsPadding().verticalScroll(rememberScrollState()).padding(horizontal = 20.dp)) {
            Spacer(Modifier.height(14.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                LogoMark(36.dp)
                Spacer(Modifier.weight(1f))
                TextButton(onSkip) { Text(if (next == null) "Done" else "Skip for now", color = o.inkSoft, style = MaterialTheme.typography.labelLarge) }
            }
            Spacer(Modifier.height(20.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Column(Modifier.weight(1f)) {
                    Text(if (next == null) "You're all set" else "Welcome" + (firstName?.takeIf { it.isNotBlank() }?.let { ", $it" } ?: ""),
                        style = MaterialTheme.typography.headlineMedium, color = o.ink)
                    Spacer(Modifier.height(6.dp))
                    Text(if (next == null) "Your Otodial line is ready to call and text." else "Four quick steps and your business line is live.",
                        style = MaterialTheme.typography.bodyLarge, color = o.inkSoft)
                }
                Spacer(Modifier.width(12.dp))
                ProgressRing(done, SetupStep.entries.size)
            }
            Spacer(Modifier.height(22.dp))
            SetupStep.entries.forEachIndexed { i, s ->
                val ok = Setup.done(s, user, account, numbers)
                val (icon, body) = when (s) {
                    SetupStep.EMAIL -> Icons.Rounded.MarkEmailRead to (if (ok) "Confirmed" else "Tap the link we emailed to " + (user?.email ?: "you"))
                    SetupStep.PLAN -> Icons.Rounded.WorkspacePremium to (if (ok) (account?.planName ?: "Plan") + " is active" else "Secure Stripe checkout, right in the app")
                    SetupStep.NUMBER -> Icons.Rounded.Dialpad to (if (ok) Phone.pretty(numbers.first()) + " is yours" else "Search by area code, city or state")
                    SetupStep.IDENTITY -> Icons.Rounded.VerifiedUser to (when (account?.kyc) { KycState.PENDING -> "Submitted, under review"; KycState.APPROVED -> "Verified"; KycState.REJECTED -> "Needs attention: resubmit"; else -> "ID photo + a quick live selfie" })
                }
                StepCard(i + 1, s.title, body, icon, ok, s == next, if (account?.kyc == KycState.PENDING && s == SetupStep.IDENTITY) "In review" else null) { onStep(s) }
                Spacer(Modifier.height(10.dp))
            }
            Spacer(Modifier.height(10.dp))
            if (next != null) PrimaryButton("Continue: " + next.title, { onStep(next) }, icon = Icons.AutoMirrored.Rounded.ArrowForward)
            else PrimaryButton("Go to my dashboard", onSkip, icon = Icons.AutoMirrored.Rounded.ArrowForward)
            Spacer(Modifier.height(10.dp))
            Text("You can finish any step later from Profile.", style = MaterialTheme.typography.bodySmall, color = o.inkMuted, textAlign = TextAlign.Center, modifier = Modifier.fillMaxWidth())
            Spacer(Modifier.height(28.dp))
        }
    }
}

@Composable
fun ProgressRing(done: Int, total: Int, size: androidx.compose.ui.unit.Dp = 64.dp) {
    val o = Oto.c
    val f by animateFloatAsState(if (total == 0) 0f else done.toFloat() / total, tween(600), label = "ring")
    Box(Modifier.size(size), contentAlignment = Alignment.Center) {
        Canvas(Modifier.fillMaxSize()) {
            val w = 6.dp.toPx()
            val s = androidx.compose.ui.geometry.Size(this.size.width - w, this.size.height - w)
            drawArc(o.cardAlt, 0f, 360f, false, style = Stroke(w), topLeft = Offset(w / 2, w / 2), size = s)
            drawArc(Brush.linearGradient(listOf(Brand.Indigo, Brand.Purple)), -90f, 360f * f, false, style = Stroke(w, cap = StrokeCap.Round), topLeft = Offset(w / 2, w / 2), size = s)
        }
        Text("$done/$total", style = MaterialTheme.typography.titleMedium, color = o.ink)
    }
}

@Composable
private fun StepCard(n: Int, title: String, body: String, icon: ImageVector, done: Boolean, next: Boolean, badge: String?, onClick: () -> Unit) {
    val o = Oto.c
    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(22.dp)).background(o.card)
        .border(if (next) 2.dp else 1.dp, if (next) o.brand else o.stroke, RoundedCornerShape(22.dp)).clickable(onClick = onClick).padding(16.dp),
        verticalAlignment = Alignment.CenterVertically) {
        Box(Modifier.size(46.dp).clip(Squircle).background(if (done) Brush.linearGradient(listOf(o.successSoft, o.successSoft)) else if (next) Brand.gradient else Brush.linearGradient(listOf(o.cardAlt, o.cardAlt))),
            contentAlignment = Alignment.Center) {
            Icon(if (done) Icons.Rounded.Check else icon, null, tint = if (done) o.success else if (next) Color.White else o.inkSoft, modifier = Modifier.size(22.dp))
        }
        Spacer(Modifier.width(14.dp))
        Column(Modifier.weight(1f)) {
            Text("STEP $n", style = MaterialTheme.typography.labelSmall, color = if (next) o.brand else o.inkMuted)
            Text(title, style = MaterialTheme.typography.titleMedium, color = o.ink)
            Text(body, style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 2)
        }
        Spacer(Modifier.width(8.dp))
        when {
            badge != null -> Pill(badge, o.warn, o.warn.copy(alpha = 0.14f))
            done -> Pill("Done", o.success, o.successSoft)
            else -> Icon(Icons.Rounded.ChevronRight, null, tint = if (next) o.brand else o.inkMuted)
        }
    }
}

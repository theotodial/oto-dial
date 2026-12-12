package com.otodial.app.ui

import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.input.KeyboardCapitalization
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import com.otodial.app.data.*
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** Edit profile: photo (camera or gallery, uploaded as a compressed data URL), name, phone, country, and password. */
@Composable
fun EditProfileScreen(
    details: ProfileDetails?, fallbackName: String, email: String, photo: String?,
    onSave: suspend (first: String, last: String, phone: String, country: String) -> String?,
    onPhoto: suspend (String) -> String?,
    onChangePassword: suspend (current: String, next: String, confirm: String) -> String?,
    onBack: () -> Unit, onForgot: () -> Unit,
) {
    val o = Oto.c
    val ctx = LocalContext.current
    val scope = rememberCoroutineScope()
    var first by remember(details) { mutableStateOf(details?.firstName?.ifBlank { null } ?: fallbackName.substringBefore(' ')) }
    var last by remember(details) { mutableStateOf(details?.lastName?.ifBlank { null } ?: fallbackName.substringAfter(' ', "")) }
    var phone by remember(details) { mutableStateOf(details?.phone.orEmpty()) }
    var country by remember(details) { mutableStateOf(details?.country.orEmpty()) }
    var saving by remember { mutableStateOf(false) }
    var saveMsg by remember { mutableStateOf<Pair<Boolean, String>?>(null) }
    var photoBusy by remember { mutableStateOf(false) }
    var photoMsg by remember { mutableStateOf<String?>(null) }
    var sheet by remember { mutableStateOf(false) }
    var countrySheet by remember { mutableStateOf(false) }
    var cur by remember { mutableStateOf("") }
    var nxt by remember { mutableStateOf("") }
    var cnf by remember { mutableStateOf("") }
    var showPw by remember { mutableStateOf(false) }
    var pwBusy by remember { mutableStateOf(false) }
    var pwMsg by remember { mutableStateOf<Pair<Boolean, String>?>(null) }

    val source = rememberPhotoSource(onPicked = { uri ->
        photoBusy = true; photoMsg = null
        scope.launch {
            val data = withContext(Dispatchers.IO) { Images.load(ctx, uri, Images.AVATAR_EDGE)?.let { Images.toDataUrl(it, 350_000) } }
            photoMsg = if (data == null) "That image couldn't be read" else onPhoto(data)
            photoBusy = false
        }
    }, onError = { photoMsg = it })

    Column(Modifier.fillMaxSize().background(o.bg)) {
        ScreenTopBar("Edit profile", onBack)
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(horizontal = 16.dp).imePadding()) {
            Column(Modifier.fillMaxWidth().padding(top = 12.dp), horizontalAlignment = Alignment.CenterHorizontally) {
                Box(Modifier.clickable { sheet = true }) {
                    Avatar((first + " " + last).trim().ifBlank { fallbackName }, email, 112.dp, photo, shape = CircleShape)
                    if (photoBusy) Box(Modifier.size(112.dp).clip(CircleShape).background(o.bg.copy(alpha = 0.6f)), contentAlignment = Alignment.Center) {
                        CircularProgressIndicator(color = o.brand, strokeWidth = 2.5.dp, modifier = Modifier.size(28.dp))
                    }
                    Box(Modifier.align(Alignment.BottomEnd).size(36.dp).clip(CircleShape).background(Brand.gradient).border(3.dp, o.bg, CircleShape), contentAlignment = Alignment.Center) {
                        Icon(Icons.Rounded.PhotoCamera, "Change photo", tint = o.onBrand, modifier = Modifier.size(17.dp))
                    }
                }
                Spacer(Modifier.height(10.dp))
                TextButton({ sheet = true }) { Text(if (photo == null) "Add profile photo" else "Change photo", color = o.brand) }
                photoMsg?.let { Text(it, style = MaterialTheme.typography.bodySmall, color = o.danger) }
            }
            SectionLabel("Personal info")
            Row(horizontalArrangement = Arrangement.spacedBy(10.dp)) {
                OtoField(first, { first = it; saveMsg = null }, "First name", Modifier.weight(1f), keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words))
                OtoField(last, { last = it; saveMsg = null }, "Last name", Modifier.weight(1f), keyboardOptions = KeyboardOptions(capitalization = KeyboardCapitalization.Words))
            }
            Spacer(Modifier.height(12.dp))
            OtoField(email, {}, "Email", leading = Icons.Rounded.AlternateEmail, helper = "Contact support to change your sign-in email", enabled = false)
            Spacer(Modifier.height(12.dp))
            OtoField(phone, { phone = it.filter { c -> c.isDigit() || c == '+' || c == ' ' || c == '-' }; saveMsg = null }, "Phone", placeholder = "+1 555 123 4567",
                leading = Icons.Rounded.Phone, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Phone))
            Spacer(Modifier.height(12.dp))
            val c = Countries.byName(country) ?: Countries.byIso(country)
            PickerField("Country", c?.name ?: country, "Select country", { countrySheet = true }, leadingText = c?.flag, leading = Icons.Rounded.Public)
            saveMsg?.let { (ok, m) -> Spacer(Modifier.height(12.dp)); Banner(m, if (ok) Tone.SUCCESS else Tone.DANGER) }
            Spacer(Modifier.height(14.dp))
            PrimaryButton("Save changes", {
                if (first.isBlank()) { saveMsg = false to "First name is required"; return@PrimaryButton }
                saving = true
                scope.launch { val e = onSave(first.trim(), last.trim(), phone.trim(), c?.name ?: country); saving = false; saveMsg = if (e == null) true to "Profile saved" else false to e }
            }, loading = saving)

            SectionLabel("Password")
            OtoCard(padding = PaddingValues(14.dp)) {
                val vis = if (showPw) VisualTransformation.None else PasswordVisualTransformation()
                val eye: @Composable () -> Unit = { IconButton({ showPw = !showPw }) { Icon(if (showPw) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, "Show password", tint = o.inkMuted) } }
                OtoField(cur, { cur = it; pwMsg = null }, "Current password", leading = Icons.Rounded.Lock, visual = vis, trailing = eye,
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                Spacer(Modifier.height(10.dp))
                OtoField(nxt, { nxt = it; pwMsg = null }, "New password", leading = Icons.Rounded.Key, visual = vis, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                if (nxt.isNotEmpty()) { Spacer(Modifier.height(8.dp)); PasswordMeter(nxt) }
                Spacer(Modifier.height(10.dp))
                OtoField(cnf, { cnf = it; pwMsg = null }, "Confirm new password", leading = Icons.Rounded.Key, visual = vis, keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password))
                pwMsg?.let { (ok, m) -> Spacer(Modifier.height(10.dp)); Banner(m, if (ok) Tone.SUCCESS else Tone.DANGER) }
                Spacer(Modifier.height(12.dp))
                SecondaryButton(if (pwBusy) "Updating…" else "Update password", {
                    if (pwBusy) return@SecondaryButton
                    pwBusy = true
                    scope.launch {
                        val e = onChangePassword(cur, nxt, cnf); pwBusy = false
                        pwMsg = if (e == null) { cur = ""; nxt = ""; cnf = ""; true to "Password updated" } else false to e
                    }
                })
                TextButton(onForgot, Modifier.align(Alignment.CenterHorizontally)) { Text("Signed up with Google or forgot it? Reset by email", color = o.brand, style = MaterialTheme.typography.bodySmall) }
            }
            Spacer(Modifier.height(32.dp))
        }
    }
    if (sheet) PhotoSourceSheet("Profile photo", { sheet = false }, source.camera, source.gallery)
    if (countrySheet) CountrySheet({ countrySheet = false }, { country = it.name; saveMsg = null; countrySheet = false }, c(country), showDial = false)
}

private fun c(name: String) = Countries.byName(name) ?: Countries.byIso(name)

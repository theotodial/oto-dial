package com.otodial.admin.ui

import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.KeyboardActions
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.foundation.verticalScroll
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.text.input.VisualTransformation
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.R

@Composable
fun LoginScreen(
    email: String, onEmail: (String) -> Unit, password: String, onPassword: (String) -> Unit,
    busy: Boolean, error: String?, onSubmit: () -> Unit,
) {
    val p = LocalPalette.current
    var show by remember { mutableStateOf(false) }
    val canSubmit = email.contains('@') && password.isNotBlank() && !busy
    Box(Modifier.fillMaxSize().background(p.bg)) {
        // Signature band: deep indigo field with a fine diagonal sheen
        Box(Modifier.fillMaxWidth().height(330.dp).background(Brush.linearGradient(listOf(p.heroStart, p.heroEnd))))
        Box(Modifier.fillMaxWidth().height(330.dp).background(Brush.verticalGradient(listOf(Color.Transparent, p.bg.copy(alpha = 0.0f), p.bg), startY = 520f)))
        Column(
            Modifier.fillMaxSize().statusBarsPadding().navigationBarsPadding().imePadding().verticalScroll(rememberScrollState()).padding(horizontal = 22.dp),
        ) {
            Spacer(Modifier.height(36.dp))
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(52.dp).clip(RoundedCornerShape(16.dp)).background(Color(0x22FFFFFF)).border(1.dp, Color(0x33FFFFFF), RoundedCornerShape(16.dp)), contentAlignment = Alignment.Center) {
                    Image(painterResource(R.drawable.ic_launcher_foreground), null, Modifier.size(72.dp))
                }
                Spacer(Modifier.width(14.dp))
                Column {
                    Text("Otodial Admin", style = Type.title, color = p.heroText)
                    Text("Founder command center", style = Type.small, color = p.heroText2)
                }
            }
            Spacer(Modifier.height(30.dp))
            Text("Run otodial.com\nfrom your pocket.", style = Type.display.copy(fontSize = 28.sp, lineHeight = 34.sp), color = p.heroText)
            Spacer(Modifier.height(8.dp))
            Text("Revenue, support, users and telecom health — one secure console.", style = Type.body, color = p.heroText2)
            Spacer(Modifier.height(26.dp))

            Panel(padding = 20.dp) {
                Text("Sign in", style = Type.section.copy(fontSize = 18.sp), color = p.text)
                Text("Use your Otodial administrator account.", style = Type.small, color = p.text3)
                Spacer(Modifier.height(18.dp))
                OutlinedTextField(
                    value = email, onValueChange = onEmail, label = { Text("Admin email") }, singleLine = true,
                    leadingIcon = { Icon(Icons.Rounded.AlternateEmail, null, tint = p.text3) },
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Email, imeAction = ImeAction.Next),
                    shape = RoundedCornerShape(13.dp), modifier = Modifier.fillMaxWidth(), isError = error != null,
                    colors = loginFieldColors(),
                )
                Spacer(Modifier.height(12.dp))
                OutlinedTextField(
                    value = password, onValueChange = onPassword, label = { Text("Password") }, singleLine = true,
                    leadingIcon = { Icon(Icons.Rounded.Lock, null, tint = p.text3) },
                    trailingIcon = { IconButton(onClick = { show = !show }) { Icon(if (show) Icons.Rounded.VisibilityOff else Icons.Rounded.Visibility, if (show) "Hide password" else "Show password", tint = p.text3) } },
                    visualTransformation = if (show) VisualTransformation.None else PasswordVisualTransformation(),
                    keyboardOptions = KeyboardOptions(keyboardType = KeyboardType.Password, imeAction = ImeAction.Go),
                    keyboardActions = KeyboardActions(onGo = { if (canSubmit) onSubmit() }),
                    shape = RoundedCornerShape(13.dp), modifier = Modifier.fillMaxWidth(), isError = error != null,
                    colors = loginFieldColors(),
                )
                if (error != null) {
                    Spacer(Modifier.height(12.dp))
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).background(p.badSoft).padding(10.dp), verticalAlignment = Alignment.CenterVertically) {
                        Icon(Icons.Rounded.ErrorOutline, null, tint = p.bad, modifier = Modifier.size(18.dp))
                        Spacer(Modifier.width(8.dp))
                        Text(error, style = Type.small, color = p.bad)
                    }
                }
                Spacer(Modifier.height(18.dp))
                PrimaryButton("Enter console", onSubmit, Modifier.fillMaxWidth(), enabled = canSubmit, loading = busy, icon = Icons.AutoMirrored.Rounded.ArrowForward)
            }
            Spacer(Modifier.height(18.dp))
            Row(Modifier.fillMaxWidth().padding(horizontal = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                Icon(Icons.Rounded.Shield, null, tint = p.good, modifier = Modifier.size(16.dp))
                Spacer(Modifier.width(8.dp))
                Text("Restricted to authorized administrators. Session is encrypted on this device. Customer accounts use the Otodial app.", style = Type.small, color = p.text3)
            }
            Spacer(Modifier.height(24.dp))
        }
    }
}

@Composable
private fun loginFieldColors() = LocalPalette.current.let { p ->
    OutlinedTextFieldDefaults.colors(
        focusedBorderColor = p.accent, unfocusedBorderColor = p.lineStrong, focusedLabelColor = p.accent, cursorColor = p.accent,
        focusedContainerColor = p.surface, unfocusedContainerColor = p.surface, focusedTextColor = p.text, unfocusedTextColor = p.text,
    )
}

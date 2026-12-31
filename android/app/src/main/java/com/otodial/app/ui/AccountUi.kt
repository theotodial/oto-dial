package com.otodial.app.ui

import android.Manifest
import android.content.pm.PackageManager
import android.net.Uri
import androidx.activity.compose.rememberLauncherForActivityResult
import androidx.activity.result.PickVisualMediaRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.compose.animation.core.animateFloatAsState
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.rounded.*
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.core.content.ContextCompat
import androidx.core.content.FileProvider
import com.otodial.app.data.Countries
import com.otodial.app.data.Country
import java.io.File

/** Sub-screen top bar: back tile, title (+ optional subtitle) and trailing actions. Same look as Support. */
@Composable
fun ScreenTopBar(title: String, onBack: () -> Unit, subtitle: String? = null, backIcon: ImageVector = Icons.AutoMirrored.Rounded.ArrowBack,
                 trailing: (@Composable RowScope.() -> Unit)? = null) {
    val o = Oto.c
    Row(Modifier.fillMaxWidth().background(o.bg).statusBarsPadding().padding(horizontal = 12.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
        IconTile(backIcon, "Back", onBack, bg = o.card)
        Spacer(Modifier.width(12.dp))
        Column(Modifier.weight(1f)) {
            Text(title, style = MaterialTheme.typography.titleLarge, color = o.ink, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = MaterialTheme.typography.bodySmall, color = o.inkMuted, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        trailing?.invoke(this)
    }
}

enum class Tone { INFO, SUCCESS, WARN, DANGER }

@Composable
fun Banner(text: String, tone: Tone = Tone.INFO, icon: ImageVector? = null, modifier: Modifier = Modifier, title: String? = null, action: (@Composable () -> Unit)? = null) {
    val o = Oto.c
    val (fg, bg) = when (tone) {
        Tone.INFO -> o.brand to o.brandSoft
        Tone.SUCCESS -> o.success to o.successSoft
        Tone.WARN -> o.warn to o.warn.copy(alpha = if (o.dark) 0.16f else 0.12f)
        Tone.DANGER -> o.danger to o.dangerSoft
    }
    Row(modifier.fillMaxWidth().clip(RoundedCornerShape(16.dp)).background(bg).padding(14.dp), verticalAlignment = Alignment.Top) {
        Icon(icon ?: when (tone) { Tone.SUCCESS -> Icons.Rounded.CheckCircle; Tone.WARN -> Icons.Rounded.Info; Tone.DANGER -> Icons.Rounded.ErrorOutline; else -> Icons.Rounded.Info },
            null, tint = fg, modifier = Modifier.size(20.dp))
        Spacer(Modifier.width(10.dp))
        Column(Modifier.weight(1f)) {
            if (title != null) Text(title, style = MaterialTheme.typography.titleSmall, color = o.ink)
            Text(text, style = MaterialTheme.typography.bodyMedium, color = if (title != null) o.inkSoft else fg)
            if (action != null) { Spacer(Modifier.height(8.dp)); action() }
        }
    }
}

/** Thin segmented step progress (KYC wizard, setup checklist). */
@Composable
fun StepBar(current: Int, total: Int, modifier: Modifier = Modifier) {
    val o = Oto.c
    Row(modifier.fillMaxWidth(), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        repeat(total) { i ->
            val f by animateFloatAsState(if (i < current) 1f else if (i == current) 0.5f else 0f, tween(400), label = "step")
            Box(Modifier.weight(1f).height(5.dp).clip(RoundedCornerShape(3.dp)).background(o.cardAlt)) {
                Box(Modifier.fillMaxHeight().fillMaxWidth(f.coerceIn(0f, 1f)).clip(RoundedCornerShape(3.dp)).background(Brand.gradient))
            }
        }
    }
}

/** Usage meter: "1,840 of 2,500 credits left" with a gradient bar. Unlimited and unknown values never produce NaN. */
@Composable
fun UsageMeter(label: String, remaining: Double?, total: Double?, unlimited: Boolean = false, unit: String = "") {
    val o = Oto.c
    Column(Modifier.fillMaxWidth().padding(vertical = 6.dp)) {
        Row(verticalAlignment = Alignment.Bottom) {
            Text(label, style = MaterialTheme.typography.bodyMedium, color = o.inkSoft, modifier = Modifier.weight(1f))
            Text(when {
                unlimited -> "Unlimited"
                remaining == null -> "—"
                total != null && total > 0 -> Fmt.credits(remaining) + " of " + Fmt.credits(total) + (if (unit.isNotEmpty()) " $unit" else "")
                else -> Fmt.credits(remaining) + (if (unit.isNotEmpty()) " $unit" else "")
            }, style = MaterialTheme.typography.labelLarge, color = o.ink)
        }
        Spacer(Modifier.height(7.dp))
        val frac = when { unlimited -> 1.0; remaining == null || total == null || total <= 0 -> 0.0; else -> remaining / total }
        Box(Modifier.fillMaxWidth().height(7.dp).clip(RoundedCornerShape(4.dp)).background(o.cardAlt)) {
            Box(Modifier.fillMaxWidth(safeFraction(frac)).fillMaxHeight().clip(RoundedCornerShape(4.dp)).background(Brand.gradient))
        }
    }
}

/** Searchable country sheet (flags + dial codes) for signup, profile and KYC. */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun CountrySheet(onDismiss: () -> Unit, onPick: (Country) -> Unit, selected: Country? = null, showDial: Boolean = true) {
    val o = Oto.c
    var q by remember { mutableStateOf("") }
    val list = remember(q) { Countries.search(q) }
    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss, containerColor = o.bg, dragHandle = { BottomSheetDefaults.DragHandle(color = o.stroke) }) {
        Column(Modifier.fillMaxWidth().padding(horizontal = 18.dp)) {
            Text("Choose your country", style = MaterialTheme.typography.titleLarge, color = o.ink)
            Spacer(Modifier.height(12.dp))
            OtoField(q, { q = it }, "Search", placeholder = "Country name or code", leading = Icons.Rounded.Search)
            Spacer(Modifier.height(8.dp))
        }
        LazyColumn(Modifier.fillMaxWidth().heightIn(max = 460.dp), contentPadding = PaddingValues(bottom = 24.dp)) {
            items(list, key = { it.iso }) { c ->
                val on = selected?.iso == c.iso
                Row(Modifier.fillMaxWidth().clickable { onPick(c) }.background(if (on) o.brandSoft else Color.Transparent).padding(horizontal = 20.dp, vertical = 13.dp),
                    verticalAlignment = Alignment.CenterVertically) {
                    Text(c.flag, style = MaterialTheme.typography.titleLarge)
                    Spacer(Modifier.width(14.dp))
                    Text(c.name, style = MaterialTheme.typography.bodyLarge, color = o.ink, modifier = Modifier.weight(1f))
                    if (showDial) Text(c.dial, style = MaterialTheme.typography.labelLarge, color = o.inkMuted)
                    if (on) { Spacer(Modifier.width(10.dp)); Icon(Icons.Rounded.Check, null, tint = o.brand, modifier = Modifier.size(18.dp)) }
                }
            }
        }
    }
}

/** A field-styled button that opens a picker (country, date, document type). */
@Composable
fun PickerField(label: String, value: String?, placeholder: String, onClick: () -> Unit, modifier: Modifier = Modifier, leading: ImageVector? = null,
                leadingText: String? = null, error: String? = null) {
    val o = Oto.c
    Column(modifier.fillMaxWidth()) {
        Text(label, style = MaterialTheme.typography.labelLarge, color = if (error != null) o.danger else o.inkSoft, modifier = Modifier.padding(bottom = 7.dp, start = 2.dp))
        Row(Modifier.fillMaxWidth().heightIn(min = 54.dp).clip(RoundedCornerShape(16.dp)).background(o.card)
            .border(if (error != null) 2.dp else 1.dp, if (error != null) o.danger else o.stroke, RoundedCornerShape(16.dp)).clickable(onClick = onClick).padding(horizontal = 14.dp),
            verticalAlignment = Alignment.CenterVertically) {
            if (leadingText != null) { Text(leadingText, style = MaterialTheme.typography.titleMedium); Spacer(Modifier.width(10.dp)) }
            else if (leading != null) { Icon(leading, null, tint = o.inkMuted, modifier = Modifier.size(20.dp)); Spacer(Modifier.width(12.dp)) }
            Text(value?.takeIf { it.isNotBlank() } ?: placeholder, style = MaterialTheme.typography.bodyLarge, color = if (value.isNullOrBlank()) o.inkMuted.copy(alpha = 0.8f) else o.ink,
                modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            Icon(Icons.Rounded.ExpandMore, null, tint = o.inkMuted)
        }
        if (error != null) Text(error, style = MaterialTheme.typography.bodySmall, color = o.danger, modifier = Modifier.padding(top = 6.dp, start = 2.dp))
    }
}

/**
 * Photo source helper: system photo picker (no storage permission) or the camera (asks CAMERA first, because the app
 * declares it for the live selfie and Android then requires it for ACTION_IMAGE_CAPTURE too). Delivers a content Uri.
 */
class PhotoSource(val gallery: () -> Unit, val camera: () -> Unit)

@Composable
fun rememberPhotoSource(onPicked: (Uri) -> Unit, onError: (String) -> Unit = {}): PhotoSource {
    val ctx = LocalContext.current
    var pendingUri by remember { mutableStateOf<Uri?>(null) }
    val picker = rememberLauncherForActivityResult(ActivityResultContracts.PickVisualMedia()) { uri -> if (uri != null) onPicked(uri) }
    val camera = rememberLauncherForActivityResult(ActivityResultContracts.TakePicture()) { ok -> val u = pendingUri; if (ok && u != null) onPicked(u) }
    fun launchCamera() {
        try {
            val dir = File(ctx.cacheDir, "captures").apply { mkdirs() }
            val f = File(dir, "photo_" + System.currentTimeMillis() + ".jpg")
            val uri = FileProvider.getUriForFile(ctx, ctx.packageName + ".files", f)
            pendingUri = uri
            camera.launch(uri)
        } catch (e: Exception) { onError("Couldn't open the camera") }
    }
    val perm = rememberLauncherForActivityResult(ActivityResultContracts.RequestPermission()) { ok -> if (ok) launchCamera() else onError("Camera access is needed to take a photo") }
    return remember {
        PhotoSource(
            gallery = { try { picker.launch(PickVisualMediaRequest(ActivityResultContracts.PickVisualMedia.ImageOnly)) } catch (_: Exception) { onError("Couldn't open your photos") } },
            camera = { if (ContextCompat.checkSelfPermission(ctx, Manifest.permission.CAMERA) == PackageManager.PERMISSION_GRANTED) launchCamera() else perm.launch(Manifest.permission.CAMERA) },
        )
    }
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun PhotoSourceSheet(title: String, onDismiss: () -> Unit, onCamera: () -> Unit, onGallery: () -> Unit) {
    val o = Oto.c
    ModalBottomSheet(sheetState = androidx.compose.material3.rememberModalBottomSheetState(skipPartiallyExpanded = true), onDismissRequest = onDismiss, containerColor = o.bg, dragHandle = { BottomSheetDefaults.DragHandle(color = o.stroke) }) {
        Column(Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 28.dp)) {
            Text(title, style = MaterialTheme.typography.titleLarge, color = o.ink, modifier = Modifier.padding(start = 6.dp, bottom = 12.dp))
            OtoCard {
                ListRow(Icons.Rounded.PhotoCamera, "Take a photo", "Use your camera", onClick = { onDismiss(); onCamera() })
                OtoDivider(64.dp)
                ListRow(Icons.Rounded.PhotoLibrary, "Choose from gallery", "Pick an existing photo", onClick = { onDismiss(); onGallery() })
            }
        }
    }
}

/** Big round icon on a gradient halo, for confirmation / empty states. */
@Composable
fun HaloIcon(icon: ImageVector, size: Dp = 96.dp, tint: Color = Color.White, success: Boolean = false) {
    val o = Oto.c
    Box(Modifier.size(size + 44.dp), contentAlignment = Alignment.Center) {
        Box(Modifier.size(size + 44.dp).clip(CircleShape).background((if (success) o.success else o.brand).copy(alpha = 0.10f)))
        Box(Modifier.size(size + 20.dp).clip(CircleShape).background((if (success) o.success else o.brand).copy(alpha = 0.16f)))
        Box(Modifier.size(size).clip(CircleShape).background(if (success) androidx.compose.ui.graphics.Brush.linearGradient(listOf(Color(0xFF10B981), Color(0xFF0EA5A4))) else Brand.gradient),
            contentAlignment = Alignment.Center) { Icon(icon, null, tint = tint, modifier = Modifier.size(size * 0.46f)) }
    }
}

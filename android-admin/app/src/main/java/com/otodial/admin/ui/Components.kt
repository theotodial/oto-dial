package com.otodial.admin.ui

import androidx.compose.animation.core.LinearEasing
import androidx.compose.animation.core.RepeatMode
import androidx.compose.animation.core.animateFloat
import androidx.compose.animation.core.infiniteRepeatable
import androidx.compose.animation.core.rememberInfiniteTransition
import androidx.compose.animation.core.tween
import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.lazy.rememberLazyListState
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.text.KeyboardOptions
import androidx.compose.material.icons.Icons
import androidx.compose.material.icons.automirrored.rounded.ArrowBack
import androidx.compose.material.icons.automirrored.rounded.KeyboardArrowRight
import androidx.compose.material.icons.rounded.*
import androidx.compose.material.icons.automirrored.rounded.*
import androidx.compose.material3.*
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.*
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.ImeAction
import androidx.compose.ui.text.input.KeyboardType
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.otodial.admin.data.Fmt

/* ------------------------------------------------------------------ Loadable */

sealed class Loadable<out T> {
    data object Loading : Loadable<Nothing>()
    data class Failed(val message: String) : Loadable<Nothing>()
    data class Ready<T>(val data: T, val refreshing: Boolean = false) : Loadable<T>()
    val value: T? get() = (this as? Ready<T>)?.data
}

/** Loads [block] keyed on [keys]; keeps the previous data visible while refreshing. */
@Composable
fun <T> rememberLoad(vararg keys: Any?, block: suspend () -> T): Pair<Loadable<T>, () -> Unit> {
    var state by remember(*keys) { mutableStateOf<Loadable<T>>(Loadable.Loading) }
    var tick by remember(*keys) { mutableIntStateOf(0) }
    LaunchedEffect(tick, *keys) {
        val prev = state
        if (prev is Loadable.Ready) state = prev.copy(refreshing = true)
        state = try { Loadable.Ready(block()) } catch (e: kotlinx.coroutines.CancellationException) { throw e } catch (e: Exception) {
            if (prev is Loadable.Ready) prev.copy(refreshing = false).also { LocalNotifier.post(e.message ?: "Refresh failed") } else Loadable.Failed(e.message ?: "Something went wrong")
        }
    }
    return state to { tick++ }
}

/** App-wide one-line feedback (snackbar). */
object LocalNotifier {
    val messages = kotlinx.coroutines.flow.MutableSharedFlow<String>(extraBufferCapacity = 8)
    fun post(msg: String) { messages.tryEmit(msg) }
}

/* ------------------------------------------------------------------ Page scaffold */

@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun AdminPage(
    title: String,
    subtitle: String? = null,
    onBack: (() -> Unit)? = null,
    refreshing: Boolean = false,
    onRefresh: (() -> Unit)? = null,
    actions: @Composable RowScope.() -> Unit = {},
    listState: LazyListState = rememberLazyListState(),
    header: (@Composable () -> Unit)? = null,
    content: LazyListScope.() -> Unit,
) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxSize().background(p.bg)) {
        PageHeader(title, subtitle, onBack, actions)
        header?.invoke()
        val list: @Composable () -> Unit = {
            LazyColumn(
                state = listState,
                modifier = Modifier.fillMaxSize(),
                contentPadding = PaddingValues(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 28.dp),
                verticalArrangement = Arrangement.spacedBy(12.dp),
                content = content,
            )
        }
        if (onRefresh != null) {
            PullToRefreshBox(isRefreshing = refreshing, onRefresh = onRefresh, modifier = Modifier.fillMaxSize()) { list() }
        } else list()
    }
}

@Composable
fun PageHeader(title: String, subtitle: String?, onBack: (() -> Unit)?, actions: @Composable RowScope.() -> Unit = {}) {
    val p = LocalPalette.current
    Row(
        Modifier.fillMaxWidth().statusBarsPadding().padding(start = if (onBack != null) 6.dp else 20.dp, end = 10.dp, top = 10.dp, bottom = 10.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (onBack != null) {
            IconButton(onClick = onBack) { Icon(Icons.AutoMirrored.Rounded.ArrowBack, "Back", tint = p.text) }
            Spacer(Modifier.width(2.dp))
        }
        Column(Modifier.weight(1f)) {
            Text(title, style = if (onBack != null) Type.section.copy(fontSize = 18.sp) else Type.title, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (subtitle != null) Text(subtitle, style = Type.small, color = p.text3, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
        actions()
    }
}

@Composable
fun HeaderIcon(icon: ImageVector, desc: String, badge: Int = 0, onClick: () -> Unit) {
    val p = LocalPalette.current
    Box {
        IconButton(onClick = onClick) { Icon(icon, desc, tint = p.text2) }
        if (badge > 0) Box(Modifier.align(Alignment.TopEnd).padding(top = 8.dp, end = 8.dp).size(8.dp).clip(CircleShape).background(p.bad))
    }
}

/* ------------------------------------------------------------------ Surfaces */

@Composable
fun Panel(modifier: Modifier = Modifier, padding: Dp = 16.dp, onClick: (() -> Unit)? = null, content: @Composable ColumnScope.() -> Unit) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(18.dp)
    Column(
        modifier
            .fillMaxWidth()
            .clip(shape)
            .background(p.surface)
            .border(1.dp, p.line, shape)
            .then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier)
            .padding(padding),
        content = content,
    )
}

@Composable
fun SectionTitle(title: String, action: String? = null, onAction: (() -> Unit)? = null, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().padding(top = 8.dp, bottom = 0.dp, start = 2.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(title, style = Type.section, color = p.text, modifier = Modifier.weight(1f))
        if (action != null && onAction != null) {
            Text(action, style = Type.smallStrong, color = p.accent, modifier = Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClick = onAction).padding(horizontal = 6.dp, vertical = 4.dp))
        }
    }
}

@Composable
fun Overline(text: String, color: Color = LocalPalette.current.text3, modifier: Modifier = Modifier) =
    Text(text.uppercase(), style = Type.overline, color = color, modifier = modifier, maxLines = 1)

/* ------------------------------------------------------------------ Badges & atoms */

@Composable
fun StatusBadge(text: String, tone: Tone = toneFor(text), modifier: Modifier = Modifier) {
    val (fg, bg) = toneColors(tone)
    Row(
        modifier.clip(RoundedCornerShape(6.dp)).background(bg).padding(horizontal = 7.dp, vertical = 3.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Box(Modifier.size(5.dp).clip(CircleShape).background(fg))
        Spacer(Modifier.width(5.dp))
        Text(Fmt.humanize(text), style = Type.smallStrong.copy(fontSize = 11.sp), color = fg, maxLines = 1)
    }
}

@Composable
fun Dot(color: Color, size: Dp = 8.dp) = Box(Modifier.size(size).clip(CircleShape).background(color))

@Composable
fun Avatar(label: String, tone: Tone = Tone.Accent, size: Dp = 40.dp) {
    val (fg, bg) = toneColors(tone)
    Box(Modifier.size(size).clip(RoundedCornerShape(size * 0.32f)).background(bg), contentAlignment = Alignment.Center) {
        Text(Fmt.initials(label), style = Type.smallStrong.copy(fontSize = (size.value * 0.34f).sp, fontWeight = FontWeight.SemiBold), color = fg)
    }
}

@Composable
fun IconTile(icon: ImageVector, tone: Tone = Tone.Accent, size: Dp = 34.dp) {
    val (fg, bg) = toneColors(tone)
    Box(Modifier.size(size).clip(RoundedCornerShape(10.dp)).background(bg), contentAlignment = Alignment.Center) {
        Icon(icon, null, tint = fg, modifier = Modifier.size(size * 0.54f))
    }
}

@Composable
fun SafeProgress(fraction: Float, color: Color, modifier: Modifier = Modifier, height: Dp = 6.dp) {
    val p = LocalPalette.current
    val f = if (fraction.isNaN() || fraction.isInfinite()) 0f else fraction.coerceIn(0f, 1f)
    Box(modifier.fillMaxWidth().height(height).clip(CircleShape).background(p.surface3)) {
        if (f > 0f) Box(Modifier.fillMaxWidth(f).fillMaxHeight().clip(CircleShape).background(color))
    }
}

@Composable
fun KeyValue(label: String, value: String, valueColor: Color = LocalPalette.current.text, mono: Boolean = false) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(vertical = 7.dp), verticalAlignment = Alignment.Top) {
        Text(label, style = Type.small, color = p.text3, modifier = Modifier.width(132.dp))
        Text(value, style = if (mono) Type.mono else Type.bodyStrong.copy(fontSize = 13.sp), color = valueColor, modifier = Modifier.weight(1f), textAlign = TextAlign.End)
    }
}

@Composable
fun Hairline(modifier: Modifier = Modifier) = HorizontalDivider(modifier, thickness = 1.dp, color = LocalPalette.current.line)

/* ------------------------------------------------------------------ KPI tile */

@Composable
fun KpiTile(
    label: String, value: String, modifier: Modifier = Modifier, sub: String? = null, icon: ImageVector? = null,
    tone: Tone = Tone.Accent, subTone: Tone = Tone.Neutral, spark: List<Double>? = null, onClick: (() -> Unit)? = null,
) {
    val p = LocalPalette.current
    val (fg, _) = toneColors(tone)
    val (subFg, _) = toneColors(subTone)
    Panel(modifier, padding = 14.dp, onClick = onClick) {
        Row(verticalAlignment = Alignment.CenterVertically) {
            Box(Modifier.width(3.dp).height(14.dp).clip(CircleShape).background(fg))
            Spacer(Modifier.width(8.dp))
            Text(label, style = Type.smallStrong, color = p.text2, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
            if (icon != null) Icon(icon, null, tint = p.text3, modifier = Modifier.size(16.dp))
        }
        Spacer(Modifier.height(10.dp))
        Row(verticalAlignment = Alignment.CenterVertically) {
            Text(value, style = Type.kpi, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f))
            if (spark != null && spark.size > 1) { Spacer(Modifier.width(8.dp)); Sparkline(spark, fg, Modifier.width(44.dp).height(22.dp)) }
        }
        if (sub != null) {
            Spacer(Modifier.height(6.dp))
            Text(sub, style = Type.small, color = if (subTone == Tone.Neutral) p.text3 else subFg, maxLines = 1, overflow = TextOverflow.Ellipsis)
        }
    }
}

/** Two-column grid helper for LazyColumn content. */
@Composable
fun TileRow(gap: Dp = 12.dp, content: @Composable RowScope.() -> Unit) =
    Row(Modifier.fillMaxWidth().height(IntrinsicSize.Min), horizontalArrangement = Arrangement.spacedBy(gap), content = content)

/* ------------------------------------------------------------------ Rows */

@Composable
fun ListRow(
    title: String, subtitle: String? = null, modifier: Modifier = Modifier,
    leading: (@Composable () -> Unit)? = null, trailing: (@Composable () -> Unit)? = null, meta: String? = null,
    onClick: (() -> Unit)? = null, chevron: Boolean = onClick != null,
) {
    val p = LocalPalette.current
    Row(
        modifier.fillMaxWidth().then(if (onClick != null) Modifier.clickable(onClick = onClick) else Modifier).padding(vertical = 11.dp, horizontal = 2.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        if (leading != null) { leading(); Spacer(Modifier.width(12.dp)) }
        Column(Modifier.weight(1f)) {
            Row(verticalAlignment = Alignment.CenterVertically) {
                Text(title, style = Type.bodyStrong, color = p.text, maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false))
                if (meta != null) { Spacer(Modifier.width(8.dp)); Text(meta, style = Type.small, color = p.text3, maxLines = 1) }
            }
            if (subtitle != null) Text(subtitle, style = Type.small, color = p.text2, maxLines = 2, overflow = TextOverflow.Ellipsis)
        }
        if (trailing != null) { Spacer(Modifier.width(10.dp)); trailing() }
        if (chevron) { Spacer(Modifier.width(4.dp)); Icon(Icons.AutoMirrored.Rounded.KeyboardArrowRight, null, tint = p.text3, modifier = Modifier.size(18.dp)) }
    }
}

/* ------------------------------------------------------------------ Inputs */

@Composable
fun SearchBox(value: String, onChange: (String) -> Unit, placeholder: String, modifier: Modifier = Modifier, onSubmit: () -> Unit = {}) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(14.dp)
    Row(
        modifier.fillMaxWidth().height(46.dp).clip(shape).background(p.surface).border(1.dp, p.line, shape).padding(horizontal = 14.dp),
        verticalAlignment = Alignment.CenterVertically,
    ) {
        Icon(Icons.Rounded.Search, null, tint = p.text3, modifier = Modifier.size(19.dp))
        Spacer(Modifier.width(10.dp))
        Box(Modifier.weight(1f)) {
            if (value.isEmpty()) Text(placeholder, style = Type.body, color = p.text3, maxLines = 1)
            BasicTextField(
                value = value, onValueChange = onChange, singleLine = true,
                textStyle = Type.body.copy(color = p.text), cursorBrush = SolidColor(p.accent),
                keyboardOptions = KeyboardOptions(imeAction = ImeAction.Search),
                keyboardActions = androidx.compose.foundation.text.KeyboardActions(onSearch = { onSubmit() }),
                modifier = Modifier.fillMaxWidth(),
            )
        }
        if (value.isNotEmpty()) Icon(Icons.Rounded.Close, "Clear", tint = p.text3, modifier = Modifier.size(18.dp).clip(CircleShape).clickable { onChange(""); onSubmit() })
    }
}

@Composable
fun FilterPills(options: List<Pair<String?, String>>, selected: String?, onSelect: (String?) -> Unit, counts: Map<String?, Int> = emptyMap(), modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    Row(modifier.fillMaxWidth().horizontalScroll(rememberScrollState()), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
        options.forEach { (key, label) ->
            val on = key == selected
            val shape = RoundedCornerShape(10.dp)
            Row(
                Modifier.clip(shape).background(if (on) p.text else p.surface).border(1.dp, if (on) p.text else p.line, shape)
                    .clickable { onSelect(key) }.padding(horizontal = 12.dp, vertical = 7.dp),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Text(label, style = Type.smallStrong, color = if (on) p.bg else p.text2)
                counts[key]?.takeIf { it > 0 }?.let {
                    Spacer(Modifier.width(6.dp))
                    Text(Fmt.compact(it.toDouble()), style = Type.smallStrong.copy(fontSize = 11.sp), color = if (on) p.bg.copy(alpha = 0.7f) else p.text3)
                }
            }
        }
    }
}

/** Compact segmented control for timeframes. */
@Composable
fun Segmented(options: List<Pair<String, String>>, selected: String, onSelect: (String) -> Unit, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val shape = RoundedCornerShape(12.dp)
    Row(modifier.fillMaxWidth().clip(shape).background(p.surface2).padding(3.dp)) {
        options.forEach { (key, label) ->
            val on = key == selected
            Box(
                Modifier.weight(1f).clip(RoundedCornerShape(9.dp)).background(if (on) p.surface else Color.Transparent)
                    .then(if (on) Modifier.border(1.dp, p.line, RoundedCornerShape(9.dp)) else Modifier)
                    .clickable { onSelect(key) }.padding(vertical = 7.dp),
                contentAlignment = Alignment.Center,
            ) { Text(label, style = Type.smallStrong, color = if (on) p.text else p.text3) }
        }
    }
}

@Composable
fun FieldInput(value: String, onChange: (String) -> Unit, label: String, modifier: Modifier = Modifier, singleLine: Boolean = true,
               keyboard: KeyboardType = KeyboardType.Text, minLines: Int = 1, placeholder: String? = null) {
    val p = LocalPalette.current
    OutlinedTextField(
        value = value, onValueChange = onChange, label = { Text(label) }, singleLine = singleLine, minLines = minLines,
        placeholder = placeholder?.let { { Text(it, color = p.text3) } },
        keyboardOptions = KeyboardOptions(keyboardType = keyboard),
        shape = RoundedCornerShape(12.dp), modifier = modifier.fillMaxWidth(),
        colors = OutlinedTextFieldDefaults.colors(focusedBorderColor = p.accent, unfocusedBorderColor = p.lineStrong, focusedLabelColor = p.accent,
            unfocusedContainerColor = p.surface, focusedContainerColor = p.surface, cursorColor = p.accent),
    )
}

/* ------------------------------------------------------------------ Buttons */

@Composable
fun PrimaryButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, enabled: Boolean = true, loading: Boolean = false, icon: ImageVector? = null) {
    val p = LocalPalette.current
    Button(
        onClick = onClick, enabled = enabled && !loading, modifier = modifier.height(48.dp), shape = RoundedCornerShape(13.dp),
        colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.onAccent, disabledContainerColor = p.surface3, disabledContentColor = p.text3),
    ) {
        if (loading) CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 2.dp, color = p.onAccent)
        else { if (icon != null) { Icon(icon, null, Modifier.size(18.dp)); Spacer(Modifier.width(8.dp)) }; Text(text, style = Type.bodyStrong, maxLines = 1, overflow = TextOverflow.Ellipsis) }
    }
}

@Composable
fun GhostButton(text: String, onClick: () -> Unit, modifier: Modifier = Modifier, tone: Tone = Tone.Neutral, icon: ImageVector? = null, enabled: Boolean = true) {
    val p = LocalPalette.current
    val (fg, _) = toneColors(tone)
    OutlinedButton(
        onClick = onClick, enabled = enabled, modifier = modifier.height(44.dp), shape = RoundedCornerShape(12.dp),
        border = BorderStroke(1.dp, if (tone == Tone.Neutral) p.lineStrong else fg.copy(alpha = 0.45f)),
        colors = ButtonDefaults.outlinedButtonColors(contentColor = if (tone == Tone.Neutral) p.text else fg),
        contentPadding = PaddingValues(horizontal = 14.dp),
    ) {
        if (icon != null) { Icon(icon, null, Modifier.size(17.dp)); Spacer(Modifier.width(7.dp)) }
        Text(text, style = Type.smallStrong.copy(fontSize = 13.sp), maxLines = 1, overflow = TextOverflow.Ellipsis)
    }
}

/* ------------------------------------------------------------------ States */

@Composable
fun Skeleton(modifier: Modifier = Modifier, height: Dp = 16.dp, corner: Dp = 8.dp) {
    val p = LocalPalette.current
    val t = rememberInfiniteTransition(label = "sk")
    val a by t.animateFloat(0.45f, 0.9f, infiniteRepeatable(tween(900, easing = LinearEasing), RepeatMode.Reverse), label = "a")
    Box(modifier.height(height).clip(RoundedCornerShape(corner)).background(p.surface3.copy(alpha = a)))
}

fun LazyListScope.skeletonList(rows: Int = 6, tiles: Boolean = false) {
    if (tiles) item(key = "sk_tiles") {
        Column(verticalArrangement = Arrangement.spacedBy(12.dp)) {
            repeat(2) { TileRow { repeat(2) { Panel(Modifier.weight(1f)) { Skeleton(Modifier.width(80.dp), 12.dp); Spacer(Modifier.height(12.dp)); Skeleton(Modifier.width(110.dp), 24.dp) } } } }
        }
    }
    items(rows, key = { "sk_$it" }) {
        Panel { Row(verticalAlignment = Alignment.CenterVertically) {
            Skeleton(Modifier.size(38.dp), 38.dp, 12.dp); Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) { Skeleton(Modifier.fillMaxWidth(0.6f), 13.dp); Spacer(Modifier.height(8.dp)); Skeleton(Modifier.fillMaxWidth(0.85f), 11.dp) }
        } }
    }
}

@Composable
fun ErrorPanel(message: String, onRetry: () -> Unit) {
    val p = LocalPalette.current
    Panel {
        Row(verticalAlignment = Alignment.CenterVertically) {
            IconTile(Icons.Rounded.CloudOff, Tone.Bad)
            Spacer(Modifier.width(12.dp))
            Column(Modifier.weight(1f)) {
                Text("Couldn't load this", style = Type.bodyStrong, color = p.text)
                Text(message, style = Type.small, color = p.text2)
            }
        }
        Spacer(Modifier.height(12.dp))
        GhostButton("Try again", onRetry, icon = Icons.Rounded.Refresh)
    }
}

@Composable
fun EmptyPanel(icon: ImageVector, title: String, message: String) {
    val p = LocalPalette.current
    Column(Modifier.fillMaxWidth().padding(vertical = 36.dp, horizontal = 24.dp), horizontalAlignment = Alignment.CenterHorizontally) {
        IconTile(icon, Tone.Neutral, 52.dp)
        Spacer(Modifier.height(14.dp))
        Text(title, style = Type.section, color = p.text, textAlign = TextAlign.Center)
        Spacer(Modifier.height(4.dp))
        Text(message, style = Type.small, color = p.text3, textAlign = TextAlign.Center)
    }
}

/** Renders loading / error / data for a list-style Loadable inside a LazyColumn. */
fun <T> LazyListScope.loadable(state: Loadable<T>, onRetry: () -> Unit, tiles: Boolean = false, rows: Int = 6, content: LazyListScope.(T) -> Unit) {
    when (state) {
        is Loadable.Loading -> skeletonList(rows, tiles)
        is Loadable.Failed -> item(key = "err") { ErrorPanel(state.message, onRetry) }
        is Loadable.Ready -> content(state.data)
    }
}

/* ------------------------------------------------------------------ Dialogs */

/**
 * Confirmation for every destructive / billing / status-mutating action.
 * [typeToConfirm] forces typing a word (used for delete / ban / refund).
 */
@Composable
fun ConfirmDialog(
    title: String, message: String, confirmLabel: String, destructive: Boolean = false, typeToConfirm: String? = null,
    busy: Boolean = false, onConfirm: () -> Unit, onDismiss: () -> Unit,
) {
    val p = LocalPalette.current
    var typed by remember { mutableStateOf("") }
    val canConfirm = (typeToConfirm == null || typed.trim().equals(typeToConfirm, ignoreCase = true)) && !busy
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() },
        containerColor = p.surface, titleContentColor = p.text, textContentColor = p.text2, shape = RoundedCornerShape(22.dp),
        icon = { IconTile(if (destructive) Icons.Rounded.WarningAmber else Icons.AutoMirrored.Rounded.HelpOutline, if (destructive) Tone.Bad else Tone.Accent, 42.dp) },
        title = { Text(title, style = Type.section.copy(fontSize = 18.sp), textAlign = TextAlign.Center) },
        text = {
            Column {
                Text(message, style = Type.body)
                if (typeToConfirm != null) {
                    Spacer(Modifier.height(14.dp))
                    FieldInput(typed, { typed = it }, "Type \"$typeToConfirm\" to confirm")
                }
            }
        },
        confirmButton = {
            Button(onClick = onConfirm, enabled = canConfirm, shape = RoundedCornerShape(12.dp),
                colors = ButtonDefaults.buttonColors(containerColor = if (destructive) p.bad else p.accent, contentColor = Color.White)) {
                if (busy) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = Color.White) else Text(confirmLabel)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("Cancel", color = p.text2) } },
    )
}

@Composable
fun InputDialog(
    title: String, label: String, initial: String = "", confirmLabel: String = "Save", message: String? = null,
    keyboard: KeyboardType = KeyboardType.Text, multiline: Boolean = false, busy: Boolean = false,
    validate: (String) -> Boolean = { it.isNotBlank() }, onConfirm: (String) -> Unit, onDismiss: () -> Unit,
) {
    val p = LocalPalette.current
    var v by remember { mutableStateOf(initial) }
    AlertDialog(
        onDismissRequest = { if (!busy) onDismiss() }, containerColor = p.surface, titleContentColor = p.text, shape = RoundedCornerShape(22.dp),
        title = { Text(title, style = Type.section.copy(fontSize = 18.sp)) },
        text = {
            Column {
                if (message != null) { Text(message, style = Type.small, color = p.text2); Spacer(Modifier.height(12.dp)) }
                FieldInput(v, { v = it }, label, keyboard = keyboard, singleLine = !multiline, minLines = if (multiline) 4 else 1)
            }
        },
        confirmButton = {
            Button(onClick = { onConfirm(v) }, enabled = validate(v) && !busy, shape = RoundedCornerShape(12.dp), colors = ButtonDefaults.buttonColors(containerColor = p.accent, contentColor = p.onAccent)) {
                if (busy) CircularProgressIndicator(Modifier.size(16.dp), strokeWidth = 2.dp, color = p.onAccent) else Text(confirmLabel)
            }
        },
        dismissButton = { TextButton(onClick = onDismiss, enabled = !busy) { Text("Cancel", color = p.text2) } },
    )
}

/** Simple single-choice sheet-like dialog. */
@Composable
fun ChoiceDialog(title: String, options: List<Pair<String, String>>, selected: String?, onPick: (String) -> Unit, onDismiss: () -> Unit) {
    val p = LocalPalette.current
    AlertDialog(
        onDismissRequest = onDismiss, containerColor = p.surface, shape = RoundedCornerShape(22.dp),
        title = { Text(title, style = Type.section.copy(fontSize = 18.sp), color = p.text) },
        text = {
            Column {
                options.forEach { (k, label) ->
                    Row(Modifier.fillMaxWidth().clip(RoundedCornerShape(10.dp)).clickable { onPick(k) }.padding(vertical = 12.dp, horizontal = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                        RadioButton(selected = k == selected, onClick = { onPick(k) }, colors = RadioButtonDefaults.colors(selectedColor = p.accent))
                        Spacer(Modifier.width(6.dp))
                        Text(label, style = Type.body, color = p.text)
                    }
                }
            }
        },
        confirmButton = { TextButton(onClick = onDismiss) { Text("Close", color = p.text2) } },
    )
}

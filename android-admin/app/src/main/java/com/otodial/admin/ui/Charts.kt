package com.otodial.admin.ui

import androidx.compose.foundation.Canvas
import androidx.compose.foundation.background
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Brush
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.PathEffect
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Dp
import androidx.compose.ui.unit.dp
import com.otodial.admin.data.Fmt
import com.otodial.admin.data.chartMax
import com.otodial.admin.data.finite

/* Lightweight Canvas charts. Every value goes through finite()/chartMax() so empty, zero or NaN data renders flat, never crashes. */

/** Normalized 0..1 points for a series (pure; unit tested via ChartMath). */
object ChartMath {
    fun normalize(values: List<Double>, minZero: Boolean = true): List<Float> {
        if (values.isEmpty()) return emptyList()
        val v = values.map { finite(it) }
        val lo = if (minZero) minOf(0.0, v.min()) else v.min()
        val hi = maxOf(v.max(), lo + 1e-9)
        val span = hi - lo
        return v.map { x -> (((x - lo) / span).toFloat()).let { if (it.isNaN()) 0f else it.coerceIn(0f, 1f) } }
    }
    /** Axis ticks label for a max value: 0, mid, max (rounded nicely). */
    fun niceMax(max: Double): Double {
        val m = finite(max)
        if (m <= 0) return 1.0
        val mag = Math.pow(10.0, Math.floor(Math.log10(m)))
        val n = m / mag
        val nice = when { n <= 1 -> 1.0; n <= 2 -> 2.0; n <= 2.5 -> 2.5; n <= 5 -> 5.0; else -> 10.0 }
        return nice * mag
    }
}

@Composable
fun Sparkline(values: List<Double>, color: Color, modifier: Modifier = Modifier) {
    val pts = ChartMath.normalize(values, minZero = false)
    Canvas(modifier) {
        if (pts.size < 2) return@Canvas
        val step = size.width / (pts.size - 1)
        val path = Path()
        pts.forEachIndexed { i, f -> val x = i * step; val y = size.height - f * size.height * 0.9f - size.height * 0.05f; if (i == 0) path.moveTo(x, y) else path.lineTo(x, y) }
        drawPath(path, color, style = Stroke(width = 1.8.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
    }
}

data class Series(val label: String, val values: List<Double>, val color: Color, val fill: Boolean = false, val dashed: Boolean = false)

/** Multi-series line/area chart with light grid and x labels (first / middle / last). */
@Composable
fun LineChart(series: List<Series>, xLabels: List<String>, modifier: Modifier = Modifier, height: Dp = 180.dp, valueFormat: (Double) -> String = { Fmt.compact(it) }) {
    val p = LocalPalette.current
    val all = series.flatMap { it.values }
    val top = ChartMath.niceMax(chartMax(all))
    Column(modifier) {
        Row(Modifier.fillMaxWidth().height(height)) {
            Column(Modifier.fillMaxHeight().padding(end = 6.dp), verticalArrangement = Arrangement.SpaceBetween) {
                Text(valueFormat(top), style = Type.small, color = p.text3)
                Text(valueFormat(top / 2), style = Type.small, color = p.text3)
                Text(valueFormat(0.0), style = Type.small, color = p.text3)
            }
            Canvas(Modifier.weight(1f).fillMaxHeight()) {
                val dash = PathEffect.dashPathEffect(floatArrayOf(6f, 8f))
                for (i in 0..2) { val y = size.height * i / 2f; drawLine(p.line, Offset(0f, y), Offset(size.width, y), 1.dp.toPx(), pathEffect = if (i == 2) null else dash) }
                series.forEach { s ->
                    val v = s.values.map { finite(it).coerceAtLeast(0.0) }
                    if (v.isEmpty()) return@forEach
                    val step = if (v.size > 1) size.width / (v.size - 1) else 0f
                    fun yOf(x: Double) = size.height - (x / top).toFloat().coerceIn(0f, 1f) * size.height
                    val line = Path()
                    v.forEachIndexed { i, x -> val px = i * step; if (i == 0) line.moveTo(px, yOf(x)) else line.lineTo(px, yOf(x)) }
                    if (v.size == 1) line.lineTo(size.width, yOf(v[0]))
                    if (s.fill) {
                        val area = Path().apply { addPath(line); lineTo(if (v.size == 1) size.width else (v.size - 1) * step, size.height); lineTo(0f, size.height); close() }
                        drawPath(area, Brush.verticalGradient(listOf(s.color.copy(alpha = 0.22f), s.color.copy(alpha = 0.0f))))
                    }
                    drawPath(line, s.color, style = Stroke(width = 2.2.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round, pathEffect = if (s.dashed) PathEffect.dashPathEffect(floatArrayOf(10f, 8f)) else null))
                }
            }
        }
        AxisLabels(xLabels)
        if (series.size > 1) Legend(series.map { it.label to it.color })
    }
}

/** Vertical bars; optional second (stacked) layer such as failed calls. */
@Composable
fun BarChart(values: List<Double>, xLabels: List<String>, color: Color, modifier: Modifier = Modifier, overlay: List<Double>? = null, overlayColor: Color = Color.Unspecified,
             height: Dp = 150.dp, valueFormat: (Double) -> String = { Fmt.compact(it) }, legend: List<Pair<String, Color>> = emptyList()) {
    val p = LocalPalette.current
    val top = ChartMath.niceMax(chartMax(values))
    Column(modifier) {
        Row(Modifier.fillMaxWidth().height(height)) {
            Column(Modifier.fillMaxHeight().padding(end = 6.dp), verticalArrangement = Arrangement.SpaceBetween) {
                Text(valueFormat(top), style = Type.small, color = p.text3)
                Text(valueFormat(0.0), style = Type.small, color = p.text3)
            }
            Canvas(Modifier.weight(1f).fillMaxHeight()) {
                drawLine(p.line, Offset(0f, size.height), Offset(size.width, size.height), 1.dp.toPx())
                drawLine(p.line, Offset(0f, 0f), Offset(size.width, 0f), 1.dp.toPx(), pathEffect = PathEffect.dashPathEffect(floatArrayOf(6f, 8f)))
                val n = values.size
                if (n == 0) return@Canvas
                val slot = size.width / n
                val bw = (slot * 0.62f).coerceAtMost(26.dp.toPx())
                values.forEachIndexed { i, raw ->
                    val v = finite(raw).coerceAtLeast(0.0)
                    val h = (v / top).toFloat().coerceIn(0f, 1f) * size.height
                    val x = i * slot + (slot - bw) / 2
                    if (h > 0f) drawRoundRect(color, Offset(x, size.height - h), Size(bw, h), CornerRadius(4.dp.toPx(), 4.dp.toPx()))
                    else drawRoundRect(p.surface3, Offset(x, size.height - 2.dp.toPx()), Size(bw, 2.dp.toPx()), CornerRadius(2f, 2f))
                    val o = overlay?.getOrNull(i)?.let { finite(it).coerceIn(0.0, v) } ?: 0.0
                    if (o > 0) {
                        val oh = (o / top).toFloat().coerceIn(0f, 1f) * size.height
                        drawRoundRect(overlayColor, Offset(x, size.height - oh), Size(bw, oh), CornerRadius(4.dp.toPx(), 4.dp.toPx()))
                    }
                }
            }
        }
        AxisLabels(xLabels)
        if (legend.isNotEmpty()) Legend(legend)
    }
}

@Composable
private fun AxisLabels(labels: List<String>) {
    val p = LocalPalette.current
    if (labels.isEmpty()) return
    val pick = when {
        labels.size <= 3 -> labels
        else -> listOf(labels.first(), labels[labels.size / 2], labels.last())
    }
    Row(Modifier.fillMaxWidth().padding(start = 34.dp, top = 6.dp), horizontalArrangement = Arrangement.SpaceBetween) {
        pick.forEach { Text(it, style = Type.small, color = p.text3, maxLines = 1) }
    }
}

@Composable
fun Legend(items: List<Pair<String, Color>>) {
    val p = LocalPalette.current
    Row(Modifier.fillMaxWidth().padding(top = 10.dp), horizontalArrangement = Arrangement.spacedBy(14.dp)) {
        items.forEach { (l, c) ->
            Row(verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(width = 10.dp, height = 4.dp).clip(CircleShape).background(c))
                Spacer(Modifier.width(6.dp)); Text(l, style = Type.small, color = p.text2)
            }
        }
    }
}

/** Ring gauge (e.g. profit margin). [fraction] is clamped 0..1 and NaN-safe. */
@Composable
fun Ring(fraction: Float, color: Color, track: Color, modifier: Modifier = Modifier, stroke: Dp = 7.dp, content: @Composable BoxScope.() -> Unit = {}) {
    val f = if (fraction.isNaN() || fraction.isInfinite()) 0f else fraction.coerceIn(0f, 1f)
    Box(modifier, contentAlignment = Alignment.Center) {
        Canvas(Modifier.matchParentSize()) {
            val sw = stroke.toPx()
            val d = size.minDimension - sw
            val tl = Offset((size.width - d) / 2, (size.height - d) / 2)
            drawArc(track, -90f, 360f, false, tl, Size(d, d), style = Stroke(sw, cap = StrokeCap.Round))
            if (f > 0f) drawArc(color, -90f, 360f * f, false, tl, Size(d, d), style = Stroke(sw, cap = StrokeCap.Round))
        }
        content()
    }
}

/** Horizontal stacked share bar with legend rows (cost composition, call outcomes...). */
@Composable
fun ShareBar(parts: List<Triple<String, Double, Color>>, valueFormat: (Double) -> String, modifier: Modifier = Modifier) {
    val p = LocalPalette.current
    val total = parts.sumOf { finite(it.second).coerceAtLeast(0.0) }
    Column(modifier) {
        Row(Modifier.fillMaxWidth().height(10.dp).clip(RoundedCornerShape(5.dp)).background(p.surface3)) {
            if (total > 0) parts.forEach { (_, v, c) ->
                val w = (finite(v).coerceAtLeast(0.0) / total).toFloat()
                if (w > 0.001f) Box(Modifier.weight(w).fillMaxHeight().background(c))
            }
        }
        Spacer(Modifier.height(10.dp))
        parts.forEach { (label, v, c) ->
            Row(Modifier.fillMaxWidth().padding(vertical = 5.dp), verticalAlignment = Alignment.CenterVertically) {
                Box(Modifier.size(8.dp).clip(CircleShape).background(c)); Spacer(Modifier.width(10.dp))
                Text(label, style = Type.body, color = p.text2, modifier = Modifier.weight(1f), maxLines = 1, overflow = TextOverflow.Ellipsis)
                Text(valueFormat(v), style = Type.bodyStrong, color = p.text)
                Spacer(Modifier.width(10.dp))
                Text(Fmt.pct(Fmt.share(v, total), 0), style = Type.small, color = p.text3, modifier = Modifier.width(38.dp))
            }
        }
    }
}

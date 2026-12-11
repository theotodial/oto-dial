package com.otodial.admin

import com.otodial.admin.data.Fmt
import com.otodial.admin.ui.ChartMath
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class FormatTest {
    @Test fun money() {
        assertEquals("$1,234.50", Fmt.money(1234.5))
        assertEquals("-$12.00", Fmt.money(-12.0))
        assertEquals("$0.00", Fmt.money(-0.001)) // no "-$0.00"
        assertEquals("$0.00", Fmt.money(Double.NaN))
        assertEquals("$0.00", Fmt.money(Double.POSITIVE_INFINITY))
        assertEquals("$1,235", Fmt.money(1234.5, 0))
    }

    @Test fun cost() {
        assertEquals("$0.0062", Fmt.cost(0.0062))
        assertEquals("$18.42", Fmt.cost(18.42))
        assertEquals("$0.00", Fmt.cost(0.0))
        assertEquals("-$0.5000", Fmt.cost(-0.5))
    }

    @Test fun moneyCompact() {
        assertEquals("$980.40", Fmt.moneyCompact(980.4))
        assertEquals("$4,321", Fmt.moneyCompact(4321.0))
        assertEquals("$12.4K", Fmt.moneyCompact(12_400.0))
        assertEquals("$1.25M", Fmt.moneyCompact(1_250_000.0))
        assertEquals("-$15K", Fmt.moneyCompact(-15_000.0))
    }

    @Test fun numbers() {
        assertEquals("1,234", Fmt.int(1234))
        assertEquals("0", Fmt.int(Double.NaN))
        assertEquals("9,999", Fmt.compact(9999.0))
        assertEquals("12.5K", Fmt.compact(12_500.0))
        assertEquals("3.4M", Fmt.compact(3_400_000.0))
        assertEquals("12.3%", Fmt.pct(12.345))
        assertEquals("0.0%", Fmt.pct(Double.NaN))
        assertEquals("12%", Fmt.pct(12.4, 0))
        assertEquals("12.5 min", Fmt.minutes(12.5))
    }

    @Test fun fractionNeverNaN() {
        assertEquals(0f, Fmt.fraction(5.0, 0.0))
        assertEquals(0f, Fmt.fraction(0.0, 0.0))
        assertEquals(0f, Fmt.fraction(Double.NaN, 10.0))
        assertEquals(0f, Fmt.fraction(5.0, -3.0))
        assertEquals(1f, Fmt.fraction(15.0, 10.0))
        assertEquals(0.25f, Fmt.fraction(2.5, 10.0))
        assertEquals(50.0, Fmt.share(1.0, 2.0), 1e-6)
        assertEquals(0.0, Fmt.share(1.0, 0.0), 1e-6)
    }

    @Test fun duration() {
        assertEquals("0s", Fmt.duration(-4.0))
        assertEquals("45s", Fmt.duration(45.0))
        assertEquals("5m 12s", Fmt.duration(312.0))
        assertEquals("2h 3m", Fmt.duration(7380.0))
        assertEquals("0s", Fmt.duration(Double.NaN))
    }

    @Test fun parseTime() {
        assertEquals(1_765_188_000_000L, Fmt.parseTime("2025-12-08T10:00:00.000Z"))
        assertEquals(1_765_188_000_000L, Fmt.parseTime("2025-12-08T15:00:00+05:00"))
        assertEquals(1_765_188_000_000L, Fmt.parseTime("1765188000")) // seconds
        assertEquals(1_765_188_000_000L, Fmt.parseTime("1765188000000")) // millis
        assertNull(Fmt.parseTime(null))
        assertNull(Fmt.parseTime(""))
        assertNull(Fmt.parseTime("not a date"))
    }

    @Test fun relative() {
        val now = 1_765_188_000_000L
        assertEquals("just now", Fmt.relative(now - 10_000, now))
        assertEquals("5m ago", Fmt.relative(now - 5 * 60_000, now))
        assertEquals("3h ago", Fmt.relative(now - 3 * 3_600_000, now))
        assertEquals("Yesterday", Fmt.relative(now - 30 * 3_600_000L, now))
        assertEquals("3d ago", Fmt.relative(now - 3 * 86_400_000L, now))
        assertEquals("—", Fmt.relative(null, now))
        assertEquals("—", Fmt.relative(0, now))
    }

    @Test fun labels() {
        assertEquals("Dec 8", Fmt.dayLabel("2026-12-08"))
        assertEquals("garbage", Fmt.dayLabel("garbage"))
        assertEquals("Monthly cost", Fmt.humanize("monthlyCost"))
        assertEquals("Pending activation", Fmt.humanize("pending_activation"))
        assertEquals("SMS sent", Fmt.humanize("smsSent"))
        assertEquals("Total SMS cost", Fmt.humanize("totalSMSCost"))
        assertEquals("KYC status", Fmt.humanize("kyc_status"))
        assertEquals("", Fmt.humanize(""))
    }

    @Test fun phoneAndInitials() {
        assertEquals("+1 (415) 555-0100", Fmt.phone("+14155550100"))
        assertEquals("(415) 555-0100", Fmt.phone("4155550100"))
        assertEquals("+447700900123", Fmt.phone("+447700900123"))
        assertEquals("—", Fmt.phone(null))
        assertEquals("OD", Fmt.initials("Oto Dial"))
        assertEquals("JO", Fmt.initials("john.oliver@x.com"))
        assertEquals("AL", Fmt.initials("alice@x.com"))
        assertEquals("?", Fmt.initials("  "))
        assertEquals("?", Fmt.initials(null))
    }

    @Test fun escapeRegex() {
        assertEquals("\\(415\\)", Fmt.escapeRegex("(415)"))
        assertEquals("\\+1 555", Fmt.escapeRegex(" +1 555 "))
        assertEquals("a\\.b\\*c\\?\\[d\\]\\\\", Fmt.escapeRegex("a.b*c?[d]\\"))
        assertEquals("plain", Fmt.escapeRegex("plain"))
    }

    @Test fun chartMath() {
        assertEquals(emptyList<Float>(), ChartMath.normalize(emptyList()))
        assertEquals(listOf(0f, 0f, 0f), ChartMath.normalize(listOf(0.0, 0.0, 0.0)))
        assertEquals(listOf(0f, 0.5f, 1f), ChartMath.normalize(listOf(0.0, 5.0, 10.0)))
        val withNaN = ChartMath.normalize(listOf(Double.NaN, 4.0, Double.POSITIVE_INFINITY))
        assertTrue(withNaN.none { it.isNaN() })
        assertTrue(withNaN.all { it in 0f..1f })
        val neg = ChartMath.normalize(listOf(-10.0, 0.0, 10.0))
        assertEquals(listOf(0f, 0.5f, 1f), neg)
        assertEquals(1.0, ChartMath.niceMax(0.0), 0.0)
        assertEquals(1.0, ChartMath.niceMax(Double.NaN), 0.0)
        assertEquals(500.0, ChartMath.niceMax(430.0), 1e-9)
        assertEquals(2.5, ChartMath.niceMax(2.2), 1e-9)
        assertEquals(10_000.0, ChartMath.niceMax(7_100.0), 1e-9)
    }
}

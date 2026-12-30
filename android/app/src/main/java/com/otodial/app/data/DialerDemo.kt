package com.otodial.app.data

/** Screenshot and demo fixtures. */
object DialerDemo {
    private fun end() = System.currentTimeMillis() + 18L * 86_400_000L
    fun superUsage() = DialerUsage(true, "super", "Super", 29.99, end(), 2, 2, 0, 326.0, 18, 1, 250, 162, 0.02, 24.50,
        numbersIncluded = 1, numbersActive = 1)
    fun basicUsage() = DialerUsage(true, "basic", "Basic", 19.99, end(), 1, 1, 0, 120.0, 8, 0, 0, 0, 0.02, 10.0,
        numbersIncluded = 1, numbersActive = 1)
    fun wallet(): WalletInfo {
        val now = System.currentTimeMillis()
        return WalletInfo(24.50, listOf(
            WalletEntry("1", "SMS: 2 segments at $0.02", -0.04, now - 3_600_000),
            WalletEntry("2", "Wallet top-up", 25.0, now - 3 * 86_400_000L),
        ), listOf(10, 25, 50, 100))
    }
    fun team(sup: Boolean): TeamInfo = if (sup) TeamInfo("super", "Super", 3, 3, 1, 1, false, true, true, true, 3,
        listOf(TeamMember("m1", "ava@example.com", "Ava Thompson", "active", 0, System.currentTimeMillis() - 5 * 86_400_000L),
               TeamMember("m2", "ben@example.com", "", "invited", System.currentTimeMillis() - 86_400_000L, 0)))
    else TeamInfo("basic", "Basic", 1, 1, 0, 0, false, false, false, false, 1, emptyList())
}

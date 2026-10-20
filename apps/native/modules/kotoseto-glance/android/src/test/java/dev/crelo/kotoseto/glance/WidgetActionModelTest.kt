package dev.crelo.kotoseto.glance

import org.junit.Assert.*
import org.junit.Test

class WidgetActionModelTest {
  @Test fun monthNavigationCrossesYearsAndCanReverse() {
    assertEquals("2027-01", shiftedWidgetMonth("2026-12", 1))
    assertEquals("2025-12", shiftedWidgetMonth("2026-01", -1))
    assertEquals("2026-10", shiftedWidgetMonth(shiftedWidgetMonth("2026-10", 1), -1))
    assertEquals("2024-02", shiftedWidgetMonth("2024-03", -1))
  }
  @Test fun malformedAndUnsupportedMonthsAreRejected() {
    for (month in listOf("2026-00", "2026-13", "2026-1", "not-a-month")) {
      try { shiftedWidgetMonth(month, 1); fail("Invalid month accepted") } catch (_: IllegalArgumentException) {}
    }
    try { shiftedWidgetMonth("2099-12", 1); fail("Unsupported year accepted") } catch (_: IllegalArgumentException) {}
  }
  @Test fun repeatedCompletionIsBlockedUntilFeedbackExpiresOrWriteFails() {
    assertFalse(canBeginTaskAction("pending", 200, 100))
    assertFalse(canBeginTaskAction("done", 200, 100))
    assertTrue(canBeginTaskAction("error", 200, 100))
    assertTrue(canBeginTaskAction("pending", 100, 100))
    assertTrue(canBeginTaskAction(null, 0, 100))
  }
  @Test fun staleResponsesCannotOverwriteANewerMonthOrAccount() {
    assertTrue(canApplyWidgetResult("owner-a", "owner-a", "request-2", "request-2"))
    assertFalse(canApplyWidgetResult("owner-a", "owner-b", "request-2", "request-2"))
    assertFalse(canApplyWidgetResult("owner-a", "owner-a", "request-1", "request-2"))
    assertFalse(canApplyWidgetResult("owner-a", null, "request-1", null))
    assertFalse(canApplyWidgetResult("", "", "", ""))
  }
  @Test fun unknownThemesFallBackToTheDeviceTheme() {
    assertEquals("light", normalizeWidgetTheme("light"))
    assertEquals("dark", normalizeWidgetTheme("dark"))
    assertEquals("system", normalizeWidgetTheme("system"))
    assertEquals("system", normalizeWidgetTheme(""))
    assertEquals("system", normalizeWidgetTheme(null))
    assertEquals("system", normalizeWidgetTheme("sepia"))
  }
}

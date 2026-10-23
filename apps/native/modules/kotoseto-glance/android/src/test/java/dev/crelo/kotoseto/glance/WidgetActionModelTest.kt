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
  @Test fun hideOnCompletionDropsCheckedTasksButKeepsFailures() {
    assertFalse(shouldShowTaskFeedback("pending", true))
    assertFalse(shouldShowTaskFeedback("done", true))
    assertTrue(shouldShowTaskFeedback("error", true))
    assertTrue(shouldShowTaskFeedback("pending", false))
    assertTrue(shouldShowTaskFeedback("done", false))
  }
  @Test fun monthArrowsWidenWithoutSqueezingTheMonthLabel() {
    // 110dp is the smallest calendar size; the label keeps at least 50dp as before.
    assertEquals(20f, widgetArrowWidth(110f, 10f), 0.01f)
    assertTrue(110f - 20f - widgetArrowWidth(110f, 10f) * 2 >= 50f)
    assertEquals(34f, widgetArrowWidth(140f, 10f), 0.01f)
    assertEquals(48f, widgetArrowWidth(300f, 14f), 0.01f)
  }
  @Test fun prioritiesShowTheAppLabelsAndUnsetShowsNothing() {
    assertEquals("緊急", widgetPriorityLabel(normalizeWidgetPriority("urgent")))
    assertEquals("低", widgetPriorityLabel(normalizeWidgetPriority("low")))
    assertEquals("", widgetPriorityLabel(normalizeWidgetPriority("none")))
    assertEquals("", widgetPriorityLabel(normalizeWidgetPriority(null)))
    assertEquals("none", normalizeWidgetPriority("critical"))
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
  @Test fun deadlineLabelsShowTheDateAndTheJapanTimeWhenOneIsSet() {
    assertEquals("10/24", widgetDueLabel("2026-10-24", null))
    assertEquals("10/11 00:30", widgetDueLabel(null, "2026-10-10T15:30:00Z"))
    assertEquals("10/11 00:30", widgetDueLabel(null, "2026-10-10T15:30:00.000Z"))
    assertEquals("10/10 18:30", widgetDueLabel(null, "2026-10-10T18:30:00+09:00"))
    assertEquals("10/10 19:00", widgetDueLabel(null, "2026-10-10T15:30:00+05:30"))
    assertEquals("10/10 21:00", widgetDueLabel(null, "2026-10-10T07:00:00-05:00"))
    assertEquals("10/11 00:30", widgetDueLabel(null, "2026-10-10T15:30:00.123456Z"))
    assertEquals("10/11 00:30", widgetDueLabel(null, "2026-10-10T15:30Z"))
    assertEquals("", widgetDueLabel(null, "2026-13-40T15:30:00Z"))
    assertEquals("", widgetDueLabel(null, null))
    assertEquals("", widgetDueLabel("", "not a date"))
  }
}

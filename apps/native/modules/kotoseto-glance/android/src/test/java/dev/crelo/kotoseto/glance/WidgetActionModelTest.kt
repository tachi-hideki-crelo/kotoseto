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
  @Test fun hideOnCompletionShowsTheCheckUntilTheSaveFinishes() {
    // The tapped task stays, checked, while it is being saved; it leaves once done.
    assertTrue(shouldShowTaskFeedback("pending", true))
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
  @Test fun rangeBarsAreCutPerWeekAndOverlapsTakeNewLanes() {
    val week = (12..18).map { "2026-10-$it" }
    val bars = widgetBarSegments(listOf(
      WidgetRange("2026-10-05", "2026-10-13", false),
      WidgetRange("2026-10-13", "2026-10-15", true),
      WidgetRange("2026-10-14", "2026-10-25", false),
      WidgetRange("2026-10-14", "2026-10-15", false),
      WidgetRange("2026-10-16", "2026-10-17", false),
      WidgetRange("2026-11-01", "2026-11-03", false)
    ), week, 2)
    assertEquals(listOf(
      WidgetBarSegment(0, 0, 1, false, true, false),
      WidgetBarSegment(1, 1, 3, true, true, true),
      WidgetBarSegment(0, 2, 6, true, false, false),
      WidgetBarSegment(1, 4, 5, true, true, false)
    ), bars)
    assertEquals(1, widgetBarSegments(listOf(WidgetRange("2026-10-12", "2026-10-14", false), WidgetRange("2026-10-12", "2026-10-13", false)), week, 1).size)
    assertTrue(widgetBarSegments(listOf(WidgetRange("2026-10-12", "2026-10-14", false)), week, 0).isEmpty())
  }
  @Test fun everyBarInAFullLaneStaysOneRowChild() {
    val week = (12..18).map { "2026-10-$it" }
    val bars = widgetBarSegments(listOf(
      WidgetRange("2026-10-12", "2026-10-13", false),
      WidgetRange("2026-10-14", "2026-10-15", false),
      WidgetRange("2026-10-16", "2026-10-17", true),
      WidgetRange("2026-10-18", "2026-10-19", false)
    ), week, 2)
    assertTrue(bars.all { it.lane == 0 })
    val pieces = widgetBarPieces(bars, 10f)
    assertEquals(4, pieces.size)
    assertEquals(WidgetBarPiece(20f, 3f, 3f, false), pieces[0])
    // The bar running into next week has no end inset and reaches the last column.
    assertEquals(WidgetBarPiece(10f, 3f, 0f, false), pieces[3])
    assertEquals(70f, pieces.sumOf { it.width.toDouble() }.toFloat(), 0.01f)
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
  @Test fun contentIsMarkedWithItsSyncTimeOnceItIsADayOld() {
    val updatedAt = "2026-12-30T09:30:00.000Z"
    assertEquals("", widgetStaleLabel(updatedAt, 200, 199))
    assertEquals("12/30 18:30 時点", widgetStaleLabel(updatedAt, 200, 200))
    assertEquals("12/30 18:30 時点", widgetStaleLabel(updatedAt, 200, 201))
    // A snapshot saved by an older version has no stale time.
    assertEquals("", widgetStaleLabel(updatedAt, 0, 201))
    assertEquals("前回の内容", widgetStaleLabel(null, 200, 201))
  }
  @Test fun aStaleCalendarKeepsTheMonthItWasSavedFor() {
    assertEquals("2026-12", widgetSnapshotMonth("2026-12-01", "2027-01-02"))
    assertEquals("2027-01", widgetSnapshotMonth(null, "2027-01-02"))
    assertEquals("2027-01", widgetSnapshotMonth("", "2027-01-02"))
  }
  @Test fun onlyARefusedLoginClearsTheWidgets() {
    assertTrue(clearsWidgets(401))
    for (status in listOf(null, 403, 404, 409, 429, 500)) assertFalse(clearsWidgets(status))
  }
  @Test fun anOlderReadNeverReplacesNewerContent() {
    val older = "2026-12-31T09:00:00.000Z"; val newer = "2026-12-31T09:00:01.000Z"
    // The app started reading, the widget refetched, then the app's answer arrived.
    assertFalse(acceptsWidgetRead(newer, older))
    assertTrue(acceptsWidgetRead(older, newer))
    assertTrue(acceptsWidgetRead(older, older))
    // Nothing saved, or cleared.
    assertTrue(acceptsWidgetRead(null, older))
    assertTrue(acceptsWidgetRead("", older))
  }
  @Test fun aReadStartedBeforeAnotherCompletionIsDropped() {
    val completions = CompletionCount()
    val first = completions.current()
    completions.completed() // Another task was completed while the first read was on its way.
    assertFalse(completions.unchangedSince(first))
    assertTrue(completions.unchangedSince(completions.current()))
  }
  @Test fun aLateRefusalOfAnOldLoginKeepsTheNewOne() {
    assertTrue(refusesStoredLogin("session=a", "session=a"))
    assertFalse(refusesStoredLogin("session=a", "session=b"))
    // The stored login ran out meanwhile; the refusal still concerns this content.
    assertTrue(refusesStoredLogin("session=a", null))
  }
  @Test fun aLockedCalendarIsDrawnAsAListThatSaysWhy() {
    assertEquals("mine", widgetDisplayKind("calendar", true))
    assertEquals("calendar", widgetDisplayKind("calendar", false))
    assertEquals("notes", widgetDisplayKind("notes", true))
  }
  @Test fun aRefetchKeepsTheProjectNameTheAppAddedToTheTitle() {
    assertEquals("自分のタスク · Web制作", widgetRefetchedTitle("自分のタスク", "自分のタスク · Web制作", true))
    // Another setting, a new title from the server, or nothing saved before.
    assertEquals("自分のタスク", widgetRefetchedTitle("自分のタスク", "自分のタスク · Web制作", false))
    assertEquals("自分のタスク", widgetRefetchedTitle("自分のタスク", "プラスで使えます", true))
    assertEquals("プラスで使えます", widgetRefetchedTitle("プラスで使えます", "自分のタスク · Web制作", true))
    assertEquals("自分のタスク", widgetRefetchedTitle("自分のタスク", null, true))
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

package dev.crelo.kotoseto.glance

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone

internal fun shiftedWidgetMonth(month: String, delta: Int): String {
  require(month.matches(Regex("20\\d{2}-(0[1-9]|1[0-2])")))
  val calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT).apply {
    clear(); set(month.take(4).toInt(), month.takeLast(2).toInt() - 1, 1); add(Calendar.MONTH, delta)
  }
  val next = SimpleDateFormat("yyyy-MM", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(calendar.time)
  require(next.matches(Regex("20\\d{2}-(0[1-9]|1[0-2])")))
  return next
}

// A task being completed (or just completed) stays on the widget with its progress label,
// unless the user hides completed tasks immediately. Failures always stay visible for a retry.
internal fun shouldShowTaskFeedback(phase: String, hideCompleted: Boolean): Boolean =
  !hideCompleted || phase !in setOf("pending", "done")

// Month arrows take what the month label leaves, up to 48dp each. The 52dp label room keeps
// "2026/10" readable at the 110dp minimum width, where arrows fall back to the original 20dp.
internal fun widgetArrowWidth(widgetWidth: Float, padding: Float): Float =
  ((widgetWidth - padding * 2 - 52f) / 2).coerceIn(20f, 48f)

internal fun canBeginTaskAction(phase: String?, expiresAt: Long, now: Long): Boolean =
  phase !in setOf("pending", "done") || expiresAt <= now

// A response from a previous login or superseded month request must never replace the current UI.
internal fun canApplyWidgetResult(owner: String, currentOwner: String?, operation: String, currentOperation: String?): Boolean =
  owner.isNotBlank() && owner == currentOwner && operation.isNotBlank() && operation == currentOperation

private val isoDateTime = Regex("(\\d{4})-(\\d{2})-(\\d{2})T(\\d{2}):(\\d{2})(?::(\\d{2})(?:\\.\\d+)?)?(Z|[+-]\\d{2}(?::?\\d{2})?)")

// "10/24" for a date-only deadline, "10/24 18:30" when a time is set (JST). Mirrors widgetDueLabel in the app.
// The whole ISO 8601 value is read by hand: SimpleDateFormat drops offset minutes and misreads long fractions.
internal fun widgetDueLabel(dueDate: String?, dueAt: String?): String {
  val date = Regex("(\\d{4})-(\\d{2})-(\\d{2})").matchEntire(dueDate.orEmpty())
  if (date != null) return "${date.groupValues[2].toInt()}/${date.groupValues[3].toInt()}"
  val match = isoDateTime.matchEntire(dueAt.orEmpty()) ?: return ""
  val (year, month, day, hour, minute, _, offset) = match.destructured
  val offsetMinutes = if (offset == "Z") 0 else {
    val digits = offset.drop(1).replace(":", "")
    (digits.take(2).toInt() * 60 + digits.drop(2).ifEmpty { "0" }.toInt()) * if (offset[0] == '-') -1 else 1
  }
  val utc = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT).apply {
    clear(); isLenient = false
    try { set(year.toInt(), month.toInt() - 1, day.toInt(), hour.toInt(), minute.toInt(), 0); timeInMillis } catch (_: Exception) { return "" }
    add(Calendar.MINUTE, -offsetMinutes)
  }
  return SimpleDateFormat("M/d HH:mm", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("Asia/Tokyo") }.format(utc.time)
}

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

internal fun canBeginTaskAction(phase: String?, expiresAt: Long, now: Long): Boolean =
  phase !in setOf("pending", "done") || expiresAt <= now

// A response from a previous login or superseded month request must never replace the current UI.
internal fun canApplyWidgetResult(owner: String, currentOwner: String?, operation: String, currentOperation: String?): Boolean =
  owner.isNotBlank() && owner == currentOwner && operation.isNotBlank() && operation == currentOperation

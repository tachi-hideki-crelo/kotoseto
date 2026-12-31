package dev.crelo.kotoseto.glance

import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.atomic.AtomicLong

internal fun shiftedWidgetMonth(month: String, delta: Int): String {
  require(month.matches(Regex("20\\d{2}-(0[1-9]|1[0-2])")))
  val calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT).apply {
    clear(); set(month.take(4).toInt(), month.takeLast(2).toInt() - 1, 1); add(Calendar.MONTH, delta)
  }
  val next = SimpleDateFormat("yyyy-MM", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }.format(calendar.time)
  require(next.matches(Regex("20\\d{2}-(0[1-9]|1[0-2])")))
  return next
}

// A task being completed stays on the widget, checked, with its progress label, so the tap
// shows at once. When the user hides completed tasks, it leaves only once the save is done.
// Failures always stay visible for a retry.
internal fun shouldShowTaskFeedback(phase: String, hideCompleted: Boolean): Boolean =
  !hideCompleted || phase != "done"

// Month arrows take what the month label leaves, up to 48dp each. The 52dp label room keeps
// "2026/10" readable at the 110dp minimum width, where arrows fall back to the original 20dp.
internal fun widgetArrowWidth(widgetWidth: Float, padding: Float): Float =
  ((widgetWidth - padding * 2 - 52f) / 2).coerceIn(20f, 48f)

internal data class WidgetRange(val start: String, val end: String, val done: Boolean)
// One week's piece of a range bar, by Monday-first column (0-6) and lane.
internal data class WidgetBarSegment(val lane: Int, val from: Int, val to: Int, val starts: Boolean, val ends: Boolean, val done: Boolean)

// Lays out each range across one week, giving overlapping bars separate lanes; bars beyond
// maxLanes are left out. Mirrors widgetBarSegments in the app's widgets-data.ts.
internal fun widgetBarSegments(ranges: List<WidgetRange>, week: List<String>, maxLanes: Int): List<WidgetBarSegment> {
  if (week.isEmpty() || maxLanes <= 0) return emptyList()
  val first = week.first(); val last = week.last()
  val lanes = ArrayList<Int>()
  val result = ArrayList<WidgetBarSegment>()
  val sorted = ranges.filter { it.start <= last && it.end >= first }
    .sortedWith(compareBy<WidgetRange> { it.start }.thenByDescending { it.end })
  for (range in sorted) {
    val from = if (range.start < first) 0 else week.indexOf(range.start)
    val to = if (range.end > last) week.size - 1 else week.indexOf(range.end)
    if (from < 0 || to < 0) continue
    var lane = lanes.indexOfFirst { it < from }
    if (lane < 0) lane = lanes.size
    if (lane >= maxLanes) continue
    if (lane == lanes.size) lanes.add(to) else lanes[lane] = to
    result.add(WidgetBarSegment(lane, from, to, range.start >= first, range.end <= last, range.done))
  }
  return result
}

// One piece per bar in a lane: the gap before it and the 3dp end insets are padding inside the piece,
// so a lane Row never gets more than seven direct children (Glance drops Row children past ten).
internal data class WidgetBarPiece(val width: Float, val lead: Float, val trail: Float, val done: Boolean)

internal fun widgetBarPieces(segments: List<WidgetBarSegment>, cellWidth: Float): List<WidgetBarPiece> {
  var cursor = 0
  return segments.sortedBy { it.from }.map { bar ->
    val lead = (bar.from - cursor) * cellWidth + if (bar.starts) 3f else 0f
    val trail = if (bar.ends) 3f else 0f
    val body = ((bar.to - bar.from + 1) * cellWidth - (if (bar.starts) 3f else 0f) - trail).coerceAtLeast(2f)
    cursor = bar.to + 1
    WidgetBarPiece(lead + body + trail, lead, trail, bar.done)
  }
}

// Content is still shown after a day, marked with the time of its sync, and leaves after a week.
internal const val widgetStaleMs = 24 * 3600_000L
internal const val widgetLifetimeMs = 7 * 24 * 3600_000L

// Empty while the content is fresh. A snapshot from an older version has no staleAt (0).
internal fun widgetStaleLabel(updatedAt: String?, staleAt: Long, now: Long): String {
  if (staleAt <= 0 || now < staleAt) return ""
  val time = widgetDueLabel(null, updatedAt)
  return if (time.isEmpty()) "前回の内容" else "$time 時点"
}

// The month a saved calendar shows. It can be behind today's when the content is stale.
internal fun widgetSnapshotMonth(monthDate: String?, today: String): String =
  (if (monthDate.isNullOrEmpty()) today else monthDate).take(7)

// Any other failure can be temporary or concern a single task, so the content stays.
internal fun clearsWidgets(status: Int?): Boolean = status == 401

// Reads can arrive out of order. The server stamps each one when it starts reading, always in the
// same UTC format, so the later stamp has every change the earlier one has.
internal fun acceptsWidgetRead(savedAt: String?, readAt: String): Boolean = savedAt.isNullOrEmpty() || readAt >= savedAt

// A completion changes the saved content without a new stamp, so a read that started before it is
// dropped; the completion reads again by itself. In memory only: no read outlives its process.
internal class CompletionCount {
  private val count = AtomicLong()
  fun current(): Long = count.get()
  fun completed() { count.incrementAndGet() }
  fun unchangedSince(started: Long): Boolean = count.get() == started
}

// The user may have logged in again while a request with the previous login was on its way.
internal fun refusesStoredLogin(usedCookie: String, storedCookie: String?): Boolean =
  storedCookie == null || storedCookie == usedCookie

// A calendar shows its month, never its title, so one the plan does not cover is drawn as a list,
// whose title says why it is empty. Mirrors widgetPayload in the app.
internal fun widgetDisplayKind(kind: String, locked: Boolean): String = if (locked && kind == "calendar") "mine" else kind

// The app adds the project's name to a title ("自分のタスク · Web制作"); the server's answer has the bare title.
internal fun widgetRefetchedTitle(title: String, previous: String?, sameConfig: Boolean): String =
  if (sameConfig && previous != null && previous.startsWith("$title · ")) previous else title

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

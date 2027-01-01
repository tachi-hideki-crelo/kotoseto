package dev.crelo.kotoseto.glance

import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProviderInfo
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.util.Log
import androidx.collection.intSetOf
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.DpSize
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.glance.ColorFilter
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.Image
import androidx.glance.ImageProvider
import androidx.glance.LocalSize
import androidx.glance.action.ActionParameters
import androidx.glance.action.actionParametersOf
import androidx.glance.appwidget.AppWidgetId
import androidx.glance.appwidget.action.actionRunCallback
import androidx.glance.action.clickable
import androidx.glance.background
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetManager
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.SizeMode
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.appWidgetBackground
import androidx.glance.appwidget.lazy.LazyColumn
import androidx.glance.appwidget.lazy.items
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.layout.Alignment
import androidx.glance.layout.Box
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.Spacer
import androidx.glance.layout.fillMaxHeight
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.fillMaxWidth
import androidx.glance.layout.height
import androidx.glance.layout.padding
import androidx.glance.layout.size
import androidx.glance.layout.width
import androidx.glance.text.FontWeight
import androidx.glance.text.Text
import androidx.glance.text.TextAlign
import androidx.glance.text.TextStyle
import androidx.glance.color.ColorProvider as dayNightColor
import androidx.glance.unit.ColorProvider
import androidx.work.BackoffPolicy
import androidx.work.CoroutineWorker
import androidx.work.ExistingWorkPolicy
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.SupervisorJob
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.launch
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.security.MessageDigest
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.concurrent.TimeUnit

private const val filename = "kotoseto-widget-snapshot.json"
internal val snapshotRevision = MutableStateFlow(0L)
internal val snapshotLock = Mutex()
// The widget scrolls through up to this many tasks (matches the server limit).
internal const val widgetTaskLimit = 50
// A memo widget lists up to this many memos (matches the server limit).
internal const val widgetNoteLimit = 50
private const val previewRetryWork = "kotoseto-widget-preview-retry"
private const val previewExpiryWork = "kotoseto-widget-preview-expiry"
private const val previewExpiryKey = "expiry"
private const val calendarMetadata = "dev.crelo.kotoseto.CALENDAR_WIDGET"
internal val receivers = listOf(
  KotosetoWidgetReceiver1::class,
  KotosetoWidgetReceiver2::class,
  KotosetoWidgetReceiver3::class,
  KotosetoWidgetReceiver4::class
)

internal fun snapshotFile(context: Context) = File(context.noBackupFilesDir, filename)

internal fun readSnapshot(context: Context): JSONObject? = try {
  JSONObject(snapshotFile(context).readText())
} catch (_: Exception) {
  null
}

internal fun readSlot(context: Context, slot: Int): WidgetContent {
  return try {
    val root = readSnapshot(context) ?: return WidgetContent.empty(slot)
    val slots = root.optJSONArray("slots") ?: return WidgetContent.empty(slot)
    for (index in 0 until slots.length()) {
      val item = slots.optJSONObject(index) ?: continue
      if (item.optInt("slot") != slot) continue
      if (widgetSlotTime(root, item, "expiresAt") <= System.currentTimeMillis()) return WidgetContent.empty(slot)
      if (!item.optBoolean("available", true)) return WidgetContent.empty(slot)
      val tasks = item.optJSONArray("tasks")
      val titles = ArrayList<WidgetTask>()
      if (tasks != null) for (taskIndex in 0 until minOf(widgetTaskLimit, tasks.length())) {
        val task = tasks.optJSONObject(taskIndex) ?: continue
        val id = task.optString("id")
        if (id.matches(Regex("[\\w-]{1,100}"))) titles.add(WidgetTask(id, task.optString("title").take(80), due = task.optString("dueLabel").take(20),
          priority = normalizeWidgetPriority(task.optString("priority"))))
      }
      val days = ArrayList<WidgetCalendarDay>()
      val today = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply {
        timeZone = TimeZone.getTimeZone("Asia/Tokyo")
      }.format(Date())
      val ranges = parseWidgetRanges(item.optJSONArray("ranges"))
      val noteList = item.optString("kind") == "notes"
      val notes = if (noteList) parseWidgetNotes(item.optJSONArray("notes")) else emptyList()
      val calendar = item.optJSONArray("days")
      if (calendar != null) for (dayIndex in 0 until minOf(42, calendar.length())) {
        val day = calendar.optJSONObject(dayIndex) ?: continue
        val date = day.optString("date")
        if (!date.matches(Regex("\\d{4}-\\d{2}-\\d{2}"))) continue
        days.add(WidgetCalendarDay(
          date, date.takeLast(2).toInt().toString(), day.optInt("count") > 0,
          day.optBoolean("inMonth"), date == today
        ))
      }
      return WidgetContent(
        slot, item.optString("title", "コトセト").take(60),
        item.optString("configLabel", "").take(120), root.optString("updatedLabel", ""),
        withTaskFeedback(context, slot, titles, root.optBoolean("hideCompleted")), item.optString("kind") == "calendar", item.optString("monthLabel").take(20),
        if (days.size in 28..42 && days.size % 7 == 0) days else emptyList(), true,
        month = slotMonth(item), theme = normalizeWidgetTheme(root.optString("theme")),
        name = if (item.isNull("name")) "" else item.optString("name").take(30), ranges = ranges,
        noteList = noteList, notes = notes, addButton = noteList && item.optBoolean("addButton"),
        staleLabel = widgetStaleLabel(widgetSlotUpdatedAt(root, item), widgetSlotTime(root, item, "staleAt"), System.currentTimeMillis())
      )
    }
    WidgetContent.empty(slot)
  } catch (_: Exception) {
    WidgetContent.empty(slot)
  }
}

internal data class WidgetCalendarDay(
  val date: String,
  val label: String,
  val hasTasks: Boolean,
  val inMonth: Boolean,
  val isToday: Boolean
)

internal data class WidgetContent(
  val slot: Int,
  val title: String,
  val configLabel: String,
  val updatedLabel: String,
  val tasks: List<WidgetTask>,
  val calendar: Boolean,
  val monthLabel: String,
  val days: List<WidgetCalendarDay>,
  val available: Boolean,
  val month: String = "",
  val notice: String = "",
  val loading: Boolean = false,
  val theme: String = "system",
  // A user-chosen title; empty keeps the title derived from the widget kind.
  val name: String = "",
  // Tasks with both a start and a deadline, drawn as bars across the calendar.
  val ranges: List<WidgetRange> = emptyList(),
  // A memo widget lists the newest memos instead of tasks.
  val noteList: Boolean = false,
  val notes: List<WidgetNote> = emptyList(),
  // A memo widget can show an "add memo" button that opens a new memo in the app.
  val addButton: Boolean = false,
  // The time of the last sync, set only once the content is a day old.
  val staleLabel: String = ""
) {
  companion object {
    fun empty(slot: Int) = WidgetContent(
      slot, "コトセト", "アプリを開いて同期してください", "", emptyList(), false, "", emptyList(), false
    )
  }
}

internal data class WidgetNote(val id: String, val title: String, val preview: String)

internal data class WidgetTask(val id: String, val title: String, val phase: String = "idle", val due: String = "", val priority: String = "none")

internal fun normalizeWidgetTheme(raw: String?): String = if (raw == "light" || raw == "dark") raw else "system"
internal fun normalizeWidgetPriority(raw: String?): String = if (raw in setOf("low", "medium", "high", "urgent")) raw!! else "none"
// Mirrors PRIORITY_LABELS in the app. An unset priority shows nothing.
internal fun widgetPriorityLabel(priority: String): String = when (priority) {
  "urgent" -> "緊急"; "high" -> "高"; "medium" -> "中"; "low" -> "低"; else -> ""
}

// "system" follows the device's day/night mode; light and dark follow the in-app display setting.
internal class WidgetPalette(
  val ink: ColorProvider, val muted: ColorProvider, val faded: ColorProvider, val primary: ColorProvider,
  val grid: ColorProvider, val cell: ColorProvider, val outsideCell: ColorProvider,
  val urgent: ColorProvider, val high: ColorProvider,
  val background: Int, val today: Int, val dot: Int
)

private fun tone(theme: String, light: Long, dark: Long): ColorProvider = when (theme) {
  "light" -> ColorProvider(Color(light))
  "dark" -> ColorProvider(Color(dark))
  else -> dayNightColor(Color(light), Color(dark))
}

internal fun parseWidgetRanges(raw: org.json.JSONArray?): List<WidgetRange> {
  val result = ArrayList<WidgetRange>()
  if (raw != null) for (index in 0 until minOf(30, raw.length())) {
    val item = raw.optJSONObject(index) ?: continue
    val start = item.optString("start"); val end = item.optString("end")
    val date = Regex("\\d{4}-\\d{2}-\\d{2}")
    if (start.matches(date) && end.matches(date) && start < end) result.add(WidgetRange(start, end, item.optBoolean("done")))
  }
  return result
}

internal fun parseWidgetNotes(raw: org.json.JSONArray?): List<WidgetNote> {
  val result = ArrayList<WidgetNote>()
  if (raw != null) for (index in 0 until minOf(widgetNoteLimit, raw.length())) {
    val item = raw.optJSONObject(index) ?: continue
    val id = item.optString("id")
    if (id.matches(Regex("[\\w-]{1,100}"))) result.add(WidgetNote(id, item.optString("title").take(80),
      item.optString("preview").replace(Regex("\\s+"), " ").trim().take(120)))
  }
  return result
}

internal fun widgetPalette(theme: String) = WidgetPalette(
  ink = tone(theme, 0xFF29334F, 0xFFEDF0FF), muted = tone(theme, 0xFF59647E, 0xFFB3BEDB),
  faded = tone(theme, 0xFF9395A9, 0xFF73809D), primary = tone(theme, 0xFF725BD4, 0xFFB4A1FF),
  // The light surface is a muted lavender grey rather than near-white, so it sits calmly on bright wallpapers.
  grid = tone(theme, 0xFFD6D0E3, 0xFF3A415A), cell = tone(theme, 0xFFF1EFF6, 0xFF252A3C),
  outsideCell = tone(theme, 0xFFE2DEEA, 0xFF30364D),
  urgent = tone(theme, 0xFFC0392B, 0xFFFF8A80), high = tone(theme, 0xFFB8620A, 0xFFFFB870),
  background = when (theme) {
    "light" -> R.drawable.kotoseto_widget_background_light
    "dark" -> R.drawable.kotoseto_widget_background_dark
    else -> R.drawable.kotoseto_widget_background
  },
  today = when (theme) {
    "light" -> R.drawable.kotoseto_widget_today_light
    "dark" -> R.drawable.kotoseto_widget_today_dark
    else -> R.drawable.kotoseto_widget_today
  },
  dot = when (theme) {
    "light" -> R.drawable.kotoseto_widget_dot_light
    "dark" -> R.drawable.kotoseto_widget_dot_dark
    else -> R.drawable.kotoseto_widget_dot
  }
)

open class KotosetoGlanceWidget(private val slot: Int) : GlanceAppWidget() {
  override val sizeMode = SizeMode.Exact
  // Both lists and calendars start at 2×2 and adapt to the host size.
  override val previewSizeMode = SizeMode.Single

  override suspend fun providePreview(context: Context, widgetCategory: Int) {
    val content = readSlot(context, slot)
    provideContent { WidgetLayout(content, context) }
  }

  override suspend fun provideGlance(context: Context, id: GlanceId) {
    provideContent {
      // An active Glance session keeps this composition alive across updateAll.
      // Observe each saved replacement so logout and access revocation hide old titles.
      val revision by snapshotRevision.collectAsState()
      val content = remember(revision) { readCalendarContent(context, readSlot(context, slot), (id as? AppWidgetId)?.appWidgetId) }
      val refreshing by refreshingWidgets.collectAsState()
      WidgetLayout(content, context, remember(revision) { hasWidgetKey(context) }, refreshing)
    }
  }
}

@Composable
private fun WidgetLayout(content: WidgetContent, context: Context, canRefresh: Boolean = false, refreshing: Boolean = false) {
  val size = LocalSize.current
  val palette = widgetPalette(content.theme)
  val ink = palette.ink
  val muted = palette.muted
  val compact = size.width < 200.dp || size.height < 210.dp
  // Keep content clear of the 16dp rounded corners.
  val padding = if (compact) 10.dp else 14.dp
  val headerHeight = if (compact) 30.dp else 40.dp
  val namedCalendar = content.name.isNotEmpty() && !compact
  // Tapping the widget returns to the app home. A bare root link is ignored by a running app,
  // so name the home mode to also leave chat, the calendar or a selected project.
  // Task titles open that task and calendar days open that day's tasks.
  // A memo widget opens the memo list instead, and each memo opens that memo.
  val route = if (content.noteList) "kotoseto:///?mode=notes" else "kotoseto:///?mode=page"
  val intent = Intent(Intent.ACTION_VIEW, Uri.parse(route)).setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
  // Nested controls have their own actions; the remaining surface opens the matching app section.
  Column(modifier = GlanceModifier.fillMaxSize()
    .background(ImageProvider(palette.background))
    .appWidgetBackground().clickable(actionStartActivity(intent)).padding(padding)) {
    if (content.calendar && content.available) {
      if (namedCalendar) Text(content.name, modifier = GlanceModifier.fillMaxWidth().clickable(actionStartActivity(intent)),
        style = TextStyle(color = muted, fontSize = 11.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center), maxLines = 1)
      Row(modifier = GlanceModifier.fillMaxWidth().height(headerHeight), verticalAlignment = Alignment.CenterVertically) {
        // Each arrow fills a full-height box wider than the glyph. A bare Text is hit-tested only on
        // its measured glyph, which made taps near the arrow fall through to the widget background.
        val controlWidth = widgetArrowWidth(size.width.value, padding.value).dp
        val parameters = actionParametersOf(widgetSlotKey to content.slot)
        Box(modifier = GlanceModifier.width(controlWidth).fillMaxHeight()
          .clickable(actionRunCallback<PreviousMonthAction>(parameters)), contentAlignment = Alignment.Center) {
          Text("‹", style = TextStyle(color = ink, fontSize = 22.sp, textAlign = TextAlign.Center), maxLines = 1)
        }
        Text(if (compact) content.monthLabel.replace("年", "/").replace("月", "") else content.monthLabel,
          modifier = GlanceModifier.defaultWeight().clickable(actionStartActivity(intent)),
          style = TextStyle(color = ink, fontSize = if (compact) 11.sp else 15.sp, fontWeight = FontWeight.Bold, textAlign = TextAlign.Center), maxLines = 1)
        Box(modifier = GlanceModifier.width(controlWidth).fillMaxHeight()
          .clickable(actionRunCallback<NextMonthAction>(parameters)), contentAlignment = Alignment.Center) {
          Text("›", style = TextStyle(color = ink, fontSize = 22.sp, textAlign = TextAlign.Center), maxLines = 1)
        }
      }
    } else {
      Text(content.title, modifier = GlanceModifier.padding(start = 2.dp, top = 2.dp, bottom = 6.dp).clickable(actionStartActivity(intent)),
        style = TextStyle(color = ink, fontSize = if (compact) 13.sp else 16.sp, fontWeight = FontWeight.Bold), maxLines = 1)
    }
    if (!content.available) {
      Text("アプリを開いて同期してください", modifier = GlanceModifier.clickable(actionStartActivity(intent)), style = TextStyle(color = muted, fontSize = 11.sp), maxLines = 2)
    } else if (content.calendar && content.days.isNotEmpty()) {
      Row(modifier = GlanceModifier.fillMaxWidth().height(if (compact) 14.dp else 22.dp)) {
        for (label in listOf("月", "火", "水", "木", "金", "土", "日")) Text(label,
          modifier = GlanceModifier.defaultWeight(), style = TextStyle(color = muted, fontSize = if (compact) 8.sp else 10.sp, textAlign = TextAlign.Center), maxLines = 1)
      }
      val rowCount = (content.days.size / 7).coerceAtLeast(4)
      // Reserve the month header, the weekday row and the optional name line.
      val reserved = headerHeight.value + (if (compact) 14 else 22) + (if (namedCalendar) 16 else 0) +
        (if (content.staleLabel.isNotEmpty()) 14 else 0)
      // Up to two bar lanes per week (one when compact) sit along the bottom of each row.
      val laneCount = if (content.ranges.isEmpty()) 0 else if (compact) 1 else 2
      val barSpace = laneCount * 5
      val dateSize = ((size.height.value - padding.value * 2 - reserved) / rowCount - 5 - barSpace).coerceIn(8f, 24f).dp
      val cellWidth = (size.width.value - padding.value * 2 - 1) / 7
      Column(modifier = GlanceModifier.fillMaxWidth().defaultWeight().background(palette.grid).padding(0.5.dp)) {
        for (week in content.days.chunked(7)) Box(modifier = GlanceModifier.fillMaxWidth().defaultWeight(), contentAlignment = Alignment.BottomStart) {
        Row(modifier = GlanceModifier.fillMaxSize()) {
          for (day in week) Box(modifier = GlanceModifier.defaultWeight().fillMaxHeight().padding(0.5.dp)) {
            val dayIntent = Intent(Intent.ACTION_VIEW, Uri.parse("kotoseto:///calendar-day?date=${day.date}&slot=${content.slot}"))
              .setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
            Column(modifier = GlanceModifier.fillMaxSize()
              .background(if (day.inMonth) palette.cell else palette.outsideCell)
              .clickable(actionStartActivity(dayIntent)), horizontalAlignment = Alignment.CenterHorizontally) {
              val dateModifier = GlanceModifier.width(dateSize).height(dateSize)
              Box(modifier = if (day.isToday) dateModifier.background(ImageProvider(palette.today)) else dateModifier, contentAlignment = Alignment.Center) {
                Text(day.label, style = TextStyle(color = if (day.inMonth) ink else palette.faded,
                  fontSize = (dateSize.value * 0.8f).coerceIn(7f, 12f).sp, fontWeight = if (day.isToday) FontWeight.Bold else FontWeight.Normal), maxLines = 1)
              }
              Spacer(modifier = GlanceModifier.height(1.dp))
              if (day.hasTasks && day.inMonth) Image(provider = ImageProvider(palette.dot), contentDescription = "タスクあり",
                modifier = GlanceModifier.width(if (compact) 3.dp else 5.dp).height(if (compact) 3.dp else 5.dp))
            }
          }
        }
        // Drawn over the cells' bottom edge. The bars are not clickable, so taps reach the day below.
        val segments = widgetBarSegments(content.ranges, week.map { it.date }, laneCount)
        if (segments.isNotEmpty()) Column(modifier = GlanceModifier.fillMaxWidth()) {
          for (lane in 0 until laneCount) {
            Row(modifier = GlanceModifier.fillMaxWidth().height(3.dp)) {
              for (piece in widgetBarPieces(segments.filter { it.lane == lane }, cellWidth)) {
                Box(modifier = GlanceModifier.width(piece.width.dp).height(3.dp).padding(start = piece.lead.dp, end = piece.trail.dp)) {
                  Box(modifier = GlanceModifier.fillMaxSize().background(if (piece.done) palette.faded else palette.primary)) {}
                }
              }
            }
            Spacer(modifier = GlanceModifier.height(2.dp))
          }
        }
        }
      }
    } else if (content.calendar) {
      Text("アプリを開いて同期してください", modifier = GlanceModifier.clickable(actionStartActivity(intent)), style = TextStyle(color = muted, fontSize = 11.sp), maxLines = 2)
    } else if (content.noteList) {
      if (content.addButton) {
        val addIntent = Intent(Intent.ACTION_VIEW, Uri.parse("kotoseto:///?mode=notes&note=new"))
          .setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
        // A full-width row so the whole line is a tap target, not just the glyphs.
        Box(modifier = GlanceModifier.fillMaxWidth().height(32.dp).clickable(actionStartActivity(addIntent)),
          contentAlignment = Alignment.CenterStart) {
          Text("＋ メモを追加", modifier = GlanceModifier.padding(start = 2.dp),
            style = TextStyle(color = palette.primary, fontSize = 12.sp, fontWeight = FontWeight.Bold), maxLines = 1)
        }
      }
      if (content.notes.isNotEmpty()) LazyColumn(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
        items(content.notes, itemId = { it.id.hashCode().toLong() }) { note ->
          val noteIntent = Intent(Intent.ACTION_VIEW, Uri.parse("kotoseto:///?mode=notes&note=${note.id}"))
            .setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
          Column(modifier = GlanceModifier.fillMaxWidth().padding(start = 2.dp, top = 2.dp, bottom = 6.dp).clickable(actionStartActivity(noteIntent))) {
            Text(note.title, style = TextStyle(color = ink, fontSize = 12.sp, fontWeight = FontWeight.Bold), maxLines = 1)
            if (note.preview.isNotEmpty()) Text(note.preview, style = TextStyle(color = muted, fontSize = 10.sp), maxLines = if (compact) 1 else 2)
          }
        }
      }
      if (content.notes.isEmpty()) Text("メモはありません", style = TextStyle(color = muted, fontSize = 11.sp), maxLines = 2)
    } else {
      if (content.tasks.isNotEmpty()) LazyColumn(modifier = GlanceModifier.fillMaxWidth().defaultWeight()) {
        items(content.tasks, itemId = { it.id.hashCode().toLong() }) { task ->
          Row(modifier = GlanceModifier.fillMaxWidth().padding(bottom = 4.dp), verticalAlignment = Alignment.CenterVertically) {
            val checked = task.phase in setOf("pending", "done")
            val boxModifier = GlanceModifier.size(32.dp)
            // A square box on every launcher; the system CheckBox turns round on some device themes.
            Box(modifier = if (checked) boxModifier else boxModifier.clickable(actionRunCallback<CompleteWidgetTaskAction>(actionParametersOf(widgetSlotKey to content.slot, widgetTaskKey to task.id))),
              contentAlignment = Alignment.Center) {
              Image(provider = ImageProvider(if (checked) R.drawable.kotoseto_widget_checkbox_on else R.drawable.kotoseto_widget_checkbox_off),
                contentDescription = if (checked) "完了済み" else "タスクを完了にする",
                colorFilter = ColorFilter.tint(if (checked) palette.primary else muted), modifier = GlanceModifier.size(20.dp))
            }
            val taskIntent = Intent(Intent.ACTION_VIEW, Uri.parse("kotoseto:///task/${task.id}"))
              .setPackage(context.packageName).addCategory(Intent.CATEGORY_BROWSABLE)
            Column(modifier = GlanceModifier.defaultWeight().clickable(actionStartActivity(taskIntent))) {
              Text(task.title, style = TextStyle(color = ink, fontSize = 12.sp), maxLines = if (task.phase == "idle") 2 else 1)
              val priority = widgetPriorityLabel(task.priority)
              if (priority.isNotEmpty() || task.due.isNotEmpty()) Row(verticalAlignment = Alignment.CenterVertically) {
                if (priority.isNotEmpty()) Text("優先度 $priority", style = TextStyle(
                  color = when (task.priority) { "urgent" -> palette.urgent; "high" -> palette.high; else -> muted },
                  fontSize = 10.sp, fontWeight = if (task.priority in setOf("urgent", "high")) FontWeight.Bold else FontWeight.Normal), maxLines = 1)
                if (priority.isNotEmpty() && task.due.isNotEmpty()) Spacer(modifier = GlanceModifier.width(6.dp))
                if (task.due.isNotEmpty()) Text("期限 ${task.due}", style = TextStyle(color = muted, fontSize = 10.sp), maxLines = 1)
              }
              val label = when (task.phase) { "pending" -> "完了中…"; "done" -> "完了"; "error" -> "再試行してください"; else -> "" }
              if (label.isNotEmpty()) Text(label, style = TextStyle(color = muted, fontSize = 9.sp), maxLines = 1)
            }
          }
        }
      }
      if (content.tasks.isEmpty()) Text("表示するタスクはありません", style = TextStyle(color = muted, fontSize = 11.sp), maxLines = 2)
    }
    // Without a key only opening the app refreshes. The small size has no room for the words.
    if (content.staleLabel.isNotEmpty() && !(content.calendar && content.days.isEmpty())) {
      val line = GlanceModifier.fillMaxWidth()
      Text(if (canRefresh && refreshing) "更新中…" else if (compact) content.staleLabel + (if (canRefresh) " ↻" else "") else "${content.staleLabel}・タップで更新",
        modifier = if (!canRefresh) line.clickable(actionStartActivity(intent)) else if (refreshing) line else line.clickable(actionRunCallback<RefreshWidgetAction>()),
        style = TextStyle(color = muted, fontSize = 9.sp), maxLines = 1)
    }
    if (content.notice.isNotEmpty()) Text(content.notice, style = TextStyle(color = muted, fontSize = 9.sp), maxLines = 2)
  }
}

class KotosetoGlanceWidget1 : KotosetoGlanceWidget(1)
class KotosetoGlanceWidget2 : KotosetoGlanceWidget(2)
class KotosetoGlanceWidget3 : KotosetoGlanceWidget(3)
class KotosetoGlanceWidget4 : KotosetoGlanceWidget(4)

// The first widget of a slot is filled at once; the slot was not refreshed while it was not placed.
abstract class KotosetoWidgetReceiver : GlanceAppWidgetReceiver() {
  override fun onEnabled(context: Context) { super.onEnabled(context); scheduleWidgetRefresh(context); refreshWidgetsNow(context) }
  override fun onDisabled(context: Context) { super.onDisabled(context); scheduleWidgetRefresh(context) }
}
class KotosetoWidgetReceiver1 : KotosetoWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget1() }
class KotosetoWidgetReceiver2 : KotosetoWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget2() }
class KotosetoWidgetReceiver3 : KotosetoWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget3() }
class KotosetoWidgetReceiver4 : KotosetoWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget4() }

private fun previewsStore(context: Context) = context.getSharedPreferences("kotoseto-widget-previews", Context.MODE_PRIVATE)

internal fun updateProviderDefinitions(context: Context) {
  if (Build.VERSION.SDK_INT < 28) return
  val slots = readSnapshot(context)?.optJSONArray("slots") ?: return
  val manager = AppWidgetManager.getInstance(context)
  val store = context.getSharedPreferences("kotoseto-widget-layouts", Context.MODE_PRIVATE)
  for (index in 0 until slots.length()) {
    val item = slots.optJSONObject(index) ?: continue
    val slot = item.optInt("slot")
    if (slot !in 1..4) continue
    val calendar = item.optString("kind") == "calendar"
    val key = "slot-$slot"
    val definition = if (calendar) "calendar-2x2-v2" else "tasks-2x2"
    if (store.getString(key, null) == definition) continue
    manager.updateAppWidgetProviderInfo(ComponentName(context, receivers[slot - 1].java),
      if (calendar) calendarMetadata else null)
    store.edit().putString(key, definition).apply()
  }
}

internal fun removePreviews(context: Context) {
  if (Build.VERSION.SDK_INT >= 35) {
    val manager = AppWidgetManager.getInstance(context)
    for (receiver in receivers) manager.removeWidgetPreview(ComponentName(context, receiver.java), AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN)
  }
  previewsStore(context).edit().clear().apply()
}

// Only publish changed content. OS throttling must not make saving a widget fail.
// Remove old previews before replacement so revoked titles are never kept as a fallback.
internal suspend fun refreshPreviews(context: Context): Boolean {
  if (Build.VERSION.SDK_INT < 35) return false
  val store = previewsStore(context)
  val manager = GlanceAppWidgetManager(context)
  var retry = false
  for ((index, receiver) in receivers.withIndex()) {
    val content = readSlot(context, index + 1)
    val key = "slot-${index + 1}"
    if (!content.available) {
      AppWidgetManager.getInstance(context).removeWidgetPreview(ComponentName(context, receiver.java), AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN)
      store.edit().remove(key).remove("$key-retry-at").apply()
      continue
    }
    val fingerprint = MessageDigest.getInstance("SHA-256").digest(content.copy(updatedLabel = "", staleLabel = "").toString().toByteArray()).joinToString("") { "%02x".format(it) }
    if (store.getString(key, null) == fingerprint) continue
    AppWidgetManager.getInstance(context).removeWidgetPreview(ComponentName(context, receiver.java), AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN)
    store.edit().remove(key).apply()
    if (store.getLong("$key-retry-at", 0) > System.currentTimeMillis()) {
      retry = true
      continue
    }
    try {
      val result = manager.setWidgetPreviews(receiver, intSetOf(AppWidgetProviderInfo.WIDGET_CATEGORY_HOME_SCREEN))
      if (result == GlanceAppWidgetManager.SET_WIDGET_PREVIEWS_RESULT_SUCCESS) store.edit().putString(key, fingerprint).remove("$key-retry-at").apply()
      else {
        store.edit().putLong("$key-retry-at", System.currentTimeMillis() + TimeUnit.MINUTES.toMillis(31)).apply()
        retry = true
      }
    } catch (error: CancellationException) {
      throw error
    } catch (_: Exception) {
      Log.w("KotosetoWidget", "preview_update_failed")
      retry = true
    }
  }
  return retry
}

internal suspend fun updateWidgets(context: Context) {
  snapshotRevision.update { it + 1 }
  for (widget in listOf(KotosetoGlanceWidget1(), KotosetoGlanceWidget2(), KotosetoGlanceWidget3(), KotosetoGlanceWidget4())) widget.updateAll(context)
}

// Redraws only the widget that was tapped, ahead of updateWidgets for the rest.
internal suspend fun updateTappedWidget(context: Context, glanceId: GlanceId) {
  snapshotRevision.update { it + 1 }
  val manager = GlanceAppWidgetManager(context)
  for (widget in listOf(KotosetoGlanceWidget1(), KotosetoGlanceWidget2(), KotosetoGlanceWidget3(), KotosetoGlanceWidget4())) {
    if (glanceId in manager.getGlanceIds(widget.javaClass)) { widget.update(context, glanceId); return }
  }
}

private fun previewWork(delay: Long, expiry: Boolean) = OneTimeWorkRequestBuilder<KotosetoPreviewWorker>()
  .setInputData(workDataOf(previewExpiryKey to expiry)).setInitialDelay(delay.coerceAtLeast(0), TimeUnit.MILLISECONDS)
  .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 31, TimeUnit.MINUTES).build()

// Previews outlive the app's process, so removing them at the end of the content needs its own work,
// from one slot's end to the next.
internal suspend fun publishPreviews(context: Context) {
  val work = WorkManager.getInstance(context)
  val expiresAt = nextWidgetExpiry(readSnapshot(context), System.currentTimeMillis())
  if (expiresAt == null) {
    work.cancelUniqueWork(previewRetryWork)
    work.cancelUniqueWork(previewExpiryWork)
    removePreviews(context)
    return
  }
  if (Build.VERSION.SDK_INT >= 35) work.enqueueUniqueWork(previewExpiryWork, ExistingWorkPolicy.REPLACE, previewWork(expiresAt - System.currentTimeMillis(), expiry = true))
  if (refreshPreviews(context)) work.enqueueUniqueWork(previewRetryWork, ExistingWorkPolicy.KEEP, previewWork(TimeUnit.MINUTES.toMillis(31), expiry = false))
  else work.cancelUniqueWork(previewRetryWork)
}

class KotosetoPreviewWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result = try {
    snapshotLock.withLock {
      val next = nextWidgetExpiry(readSnapshot(applicationContext), System.currentTimeMillis())
      if (next == null) {
        removePreviews(applicationContext)
        updateWidgets(applicationContext)
        Result.success()
      } else if (inputData.getBoolean(previewExpiryKey, false)) {
        val work = WorkManager.getInstance(applicationContext)
        // Appended: replacing would cancel this very work.
        work.enqueueUniqueWork(previewExpiryWork, ExistingWorkPolicy.APPEND_OR_REPLACE, previewWork(next - System.currentTimeMillis(), expiry = true))
        if (refreshPreviews(applicationContext)) work.enqueueUniqueWork(previewRetryWork, ExistingWorkPolicy.KEEP, previewWork(TimeUnit.MINUTES.toMillis(31), expiry = false))
        updateWidgets(applicationContext)
        Result.success()
      } else if (refreshPreviews(applicationContext)) Result.retry() else Result.success()
    }
  } catch (error: CancellationException) {
    throw error
  } catch (_: Exception) {
    Log.w("KotosetoWidget", "preview_refresh_failed")
    Result.retry()
  }
}

private val releases = CoroutineScope(SupervisorJob() + Dispatchers.IO)

class KotosetoGlanceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KotosetoGlance")
    AsyncFunction("setSession") Coroutine { json: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      val released = snapshotLock.withLock { withContext(Dispatchers.IO) {
        val previous = readSession(context)
        saveWidgetSession(context, json); scheduleWidgetRefresh(context)
        // Given up only now that the device no longer holds it: signed out, or a new key is stored.
        val kept = readSession(context)?.getString("key")
        // The previous key was refused after the app had published the content.
        if (kept != null && isWidgetCleared(readSnapshot(context))) refreshWidgetsNow(context)
        previous?.takeIf { it.getString("key") != kept }
      } }
      // The first key makes the refresh line work without opening the app.
      if (hasWidgetKey(context)) updateWidgets(context)
      // Logging out does not wait for this.
      if (released != null) releases.launch { releaseWidgetKey(released) }
    }
    // Who the key belongs to, never the key itself.
    AsyncFunction("sessionStatus") Coroutine { ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      val session = snapshotLock.withLock { withContext(Dispatchers.IO) { readSession(context) } }
      session?.let { JSONObject().put("userId", it.optString("userId")).put("loginId", it.optString("loginId")).put("issuedAt", it.optLong("issuedAt"))
        .put("installationId", it.optString("installationId")).toString() }
    }
    // The app lost its login, which may have run out or been ended. Only the server can tell from
    // the key, so this starts a refresh, whose refusal clears the widgets. False without a key, or
    // without a placed widget: then nothing refreshes, and nothing needs the content.
    AsyncFunction("checkSession") Coroutine { ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      val usable = snapshotLock.withLock { withContext(Dispatchers.IO) { readSession(context) != null && placedWidgetSlots(context).isNotEmpty() } }
      if (usable) refreshWidgetsNow(context)
      usable
    }
    AsyncFunction("installedVersion") { installedAppVersion(appContext.reactContext ?: throw IllegalStateException("React context unavailable")) }
    AsyncFunction("installUpdate") Coroutine { json: String ->
      installAppUpdate(appContext.reactContext ?: throw IllegalStateException("React context unavailable"), json)
    }
    AsyncFunction("setSnapshot") Coroutine { json: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      snapshotLock.withLock {
        val read = JSONObject(json)
        // Clearing always goes through. Otherwise a slot the widget read later by itself stays.
        val snapshot = if (read.optLong("expiresAt", 0) > 0) mergeWidgetSlots(readSnapshot(context), read) else read
        withContext(Dispatchers.IO) {
          saveWidgetSnapshot(context, snapshot.toString())
          reconcileWidgetActions(context, snapshot)
        }
        updateProviderDefinitions(context)
        publishPreviews(context)
        updateWidgets(context)
      }
    }
    AsyncFunction("requestPinWidget") Coroutine { slot: Int ->
      require(slot in 1..4) { "Invalid widget slot" }
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      snapshotLock.withLock {
        updateProviderDefinitions(context)
        GlanceAppWidgetManager(context).requestPinGlanceAppWidget(
          receiver = receivers[slot - 1].java,
          preview = KotosetoGlanceWidget(slot),
          previewSize = DpSize(140.dp, 140.dp)
        )
      }
    }
  }
}

package dev.crelo.kotoseto.glance

import android.content.Context
import android.content.Intent
import android.net.Uri
import android.util.AtomicFile
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.remember
import androidx.compose.ui.unit.dp
import androidx.glance.GlanceId
import androidx.glance.GlanceModifier
import androidx.glance.action.clickable
import androidx.glance.appwidget.GlanceAppWidget
import androidx.glance.appwidget.GlanceAppWidgetReceiver
import androidx.glance.appwidget.action.actionStartActivity
import androidx.glance.appwidget.provideContent
import androidx.glance.appwidget.updateAll
import androidx.glance.layout.Column
import androidx.glance.layout.Row
import androidx.glance.layout.fillMaxSize
import androidx.glance.layout.padding
import androidx.glance.text.Text
import expo.modules.kotlin.functions.Coroutine
import expo.modules.kotlin.modules.Module
import expo.modules.kotlin.modules.ModuleDefinition
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.update
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File

private const val filename = "kotoseto-widget-snapshot.json"
private val snapshotRevision = MutableStateFlow(0L)

private fun snapshotFile(context: Context) = AtomicFile(File(context.noBackupFilesDir, filename))

private fun readSlot(context: Context, slot: Int): WidgetContent {
  return try {
    val root = JSONObject(snapshotFile(context).openRead().bufferedReader().use { it.readText() })
    if (root.optLong("expiresAt", 0) <= System.currentTimeMillis()) return WidgetContent.empty()
    val slots = root.optJSONArray("slots") ?: return WidgetContent.empty()
    for (index in 0 until slots.length()) {
      val item = slots.optJSONObject(index) ?: continue
      if (item.optInt("slot") != slot) continue
      val tasks = item.optJSONArray("tasks")
      val titles = ArrayList<String>()
      if (tasks != null) for (taskIndex in 0 until minOf(3, tasks.length())) {
        val title = tasks.optJSONObject(taskIndex)?.optString("title") ?: continue
        titles.add(title.take(80))
      }
      val days = ArrayList<Pair<String, Int>>()
      val calendar = item.optJSONArray("days")
      if (calendar != null) for (dayIndex in 0 until minOf(4, calendar.length())) {
        val day = calendar.optJSONObject(dayIndex) ?: continue
        days.add(Pair(day.optString("label"), day.optInt("count")))
      }
      return WidgetContent(item.optString("title", "コトセト").take(60), root.optString("updatedLabel", ""), titles, item.optString("kind") == "calendar", days)
    }
    WidgetContent.empty()
  } catch (_: Exception) {
    WidgetContent.empty()
  }
}

private data class WidgetContent(val title: String, val updatedLabel: String, val tasks: List<String>, val calendar: Boolean, val days: List<Pair<String, Int>>) {
  companion object { fun empty() = WidgetContent("コトセト", "同期してください", emptyList(), false, emptyList()) }
}

open class KotosetoGlanceWidget(private val slot: Int) : GlanceAppWidget() {
  override suspend fun provideGlance(context: Context, id: GlanceId) {
    val intent = Intent(Intent.ACTION_VIEW, Uri.parse("kotoseto:///widgets?slot=$slot"))
      .setPackage(context.packageName)
      .addCategory(Intent.CATEGORY_BROWSABLE)
    provideContent {
      // An active Glance session keeps this composition alive across updateAll.
      // Observe each saved replacement so logout and access revocation hide old titles.
      val revision by snapshotRevision.collectAsState()
      val content = remember(revision) { readSlot(context, slot) }
      WidgetLayout(content, intent)
    }
  }
}

@Composable
private fun WidgetLayout(content: WidgetContent, intent: Intent) {
  Column(modifier = GlanceModifier.fillMaxSize().padding(12.dp).clickable(actionStartActivity(intent))) {
    Text(content.title)
    if (content.calendar) Row {
      for (day in content.days) Column(modifier = GlanceModifier.padding(end = 8.dp)) {
        Text(day.first)
        Text(day.second.toString())
      }
    }
    for (title in content.tasks) Text("• $title")
    if (content.tasks.isEmpty()) Text("表示するタスクはありません")
    Text(content.updatedLabel)
  }
}

class KotosetoGlanceWidget1 : KotosetoGlanceWidget(1)
class KotosetoGlanceWidget2 : KotosetoGlanceWidget(2)
class KotosetoGlanceWidget3 : KotosetoGlanceWidget(3)
class KotosetoGlanceWidget4 : KotosetoGlanceWidget(4)

class KotosetoWidgetReceiver1 : GlanceAppWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget1() }
class KotosetoWidgetReceiver2 : GlanceAppWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget2() }
class KotosetoWidgetReceiver3 : GlanceAppWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget3() }
class KotosetoWidgetReceiver4 : GlanceAppWidgetReceiver() { override val glanceAppWidget = KotosetoGlanceWidget4() }

class KotosetoGlanceModule : Module() {
  override fun definition() = ModuleDefinition {
    Name("KotosetoGlance")
    AsyncFunction("setSnapshot") Coroutine { json: String ->
      val context = appContext.reactContext ?: throw IllegalStateException("React context unavailable")
      withContext(Dispatchers.IO) {
        // A complete replacement keeps revoked tasks out of the next render.
        val file = snapshotFile(context)
        val stream = file.startWrite()
        try {
          stream.write(json.toByteArray(Charsets.UTF_8))
          file.finishWrite(stream)
        } catch (error: Exception) {
          file.failWrite(stream)
          throw error
        }
      }
      snapshotRevision.update { it + 1 }
      for (widget in listOf(KotosetoGlanceWidget1(), KotosetoGlanceWidget2(), KotosetoGlanceWidget3(), KotosetoGlanceWidget4())) {
        widget.updateAll(context)
      }
    }
  }
}

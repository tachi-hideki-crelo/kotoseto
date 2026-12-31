package dev.crelo.kotoseto.glance

import android.content.Context
import android.os.Handler
import android.os.Looper
import android.security.keystore.KeyGenParameterSpec
import android.security.keystore.KeyProperties
import android.util.AtomicFile
import android.util.Base64
import android.util.Log
import android.widget.Toast
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.AppWidgetId
import androidx.glance.appwidget.action.ActionCallback
import androidx.work.CoroutineWorker
import androidx.work.WorkerParameters
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.ExistingWorkPolicy
import androidx.work.WorkManager
import androidx.work.workDataOf
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext
import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.KeyStore
import java.text.SimpleDateFormat
import java.util.Calendar
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import java.util.UUID
import javax.crypto.Cipher
import javax.crypto.KeyGenerator
import javax.crypto.SecretKey
import javax.crypto.spec.GCMParameterSpec

internal val widgetSlotKey = ActionParameters.Key<Int>("slot")
internal val widgetTaskKey = ActionParameters.Key<String>("taskId")
internal const val widgetApiOrigin = "https://kotoseto.com"
private const val sessionKeyAlias = "kotoseto-widget-session-v1"
private fun sessionFile(context: Context) = AtomicFile(File(context.noBackupFilesDir, "kotoseto-widget-session.enc"))
internal fun calendarCache(context: Context) = context.getSharedPreferences("kotoseto-widget-calendar", Context.MODE_PRIVATE)

private fun encryptionKey(): SecretKey {
  val store = KeyStore.getInstance("AndroidKeyStore").apply { load(null) }
  (store.getKey(sessionKeyAlias, null) as? SecretKey)?.let { return it }
  return KeyGenerator.getInstance(KeyProperties.KEY_ALGORITHM_AES, "AndroidKeyStore").apply {
    init(KeyGenParameterSpec.Builder(sessionKeyAlias, KeyProperties.PURPOSE_ENCRYPT or KeyProperties.PURPOSE_DECRYPT)
      .setBlockModes(KeyProperties.BLOCK_MODE_GCM).setEncryptionPaddings(KeyProperties.ENCRYPTION_PADDING_NONE).build())
  }.generateKey()
}

internal fun saveWidgetSession(context: Context, json: String) {
  if (json.isEmpty()) {
    sessionFile(context).delete(); calendarCache(context).edit().clear().apply(); feedbackFile(context).delete()
    WorkManager.getInstance(context).cancelAllWorkByTag(actionWorkTag)
    return
  }
  val value = JSONObject(json)
  require(value.optString("origin") == widgetApiOrigin)
  val cookie = value.optString("cookie")
  require(cookie.isNotBlank() && cookie.length <= 8192 && !cookie.contains('\r') && !cookie.contains('\n'))
  require(value.optString("userId").isNotBlank())
  require(value.optLong("expiresAt") > System.currentTimeMillis() && value.optLong("expiresAt") <= System.currentTimeMillis() + 86401000)
  val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply { init(Cipher.ENCRYPT_MODE, encryptionKey()) }
  val encrypted = JSONObject().put("iv", Base64.encodeToString(cipher.iv, Base64.NO_WRAP))
    .put("data", Base64.encodeToString(cipher.doFinal(json.toByteArray(Charsets.UTF_8)), Base64.NO_WRAP)).toString()
  if (currentWidgetOwner(context) != value.getString("userId")) {
    calendarCache(context).edit().clear().apply()
    writeAtomic(feedbackFile(context), JSONObject().put("ownerId", value.getString("userId")).put("tasks", JSONObject()).toString())
    WorkManager.getInstance(context).cancelAllWorkByTag(actionWorkTag)
  }
  writeAtomic(sessionFile(context), encrypted)
}

private fun readSession(context: Context): JSONObject? = try {
  val encrypted = JSONObject(sessionFile(context).openRead().bufferedReader().use { it.readText() })
  val cipher = Cipher.getInstance("AES/GCM/NoPadding").apply {
    init(Cipher.DECRYPT_MODE, encryptionKey(), GCMParameterSpec(128, Base64.decode(encrypted.getString("iv"), Base64.NO_WRAP)))
  }
  JSONObject(String(cipher.doFinal(Base64.decode(encrypted.getString("data"), Base64.NO_WRAP)), Charsets.UTF_8))
    .takeIf { it.optLong("expiresAt") > System.currentTimeMillis() }
} catch (_: Exception) { null }

private fun writeAtomic(file: AtomicFile, json: String) {
  val stream = file.startWrite()
  try { stream.write(json.toByteArray(Charsets.UTF_8)); file.finishWrite(stream) }
  catch (error: Exception) { file.failWrite(stream); throw error }
}
private val completions = CompletionCount()
internal fun saveWidgetSnapshot(context: Context, json: String) = writeAtomic(snapshotFile(context), json)
// False for a read the server answered before the content that is saved now.
internal fun acceptsWidgetSnapshot(context: Context, snapshot: JSONObject): Boolean {
  val saved = readSnapshot(context)?.takeIf { it.optLong("expiresAt") > 0 }
  return acceptsWidgetRead(saved?.optString("updatedAt"), snapshot.optString("updatedAt"))
}

private class WidgetHttpError(val status: Int) : Exception("Widget request failed")
// The stored login ran out before the content did. The server refused nothing, so the content stays.
private class WidgetSessionMissing : Exception("Widget session missing")

// Cookies are sent only to the fixed service origin. Redirects and raw errors never escape.
private fun widgetRequest(session: JSONObject, path: String, body: JSONObject? = null): JSONObject {
  require(path.startsWith("/api/") && !path.contains(".."))
  val connection = URL(widgetApiOrigin + path).openConnection() as HttpURLConnection
  try {
    connection.instanceFollowRedirects = false
    connection.connectTimeout = 10000; connection.readTimeout = 15000
    connection.setRequestProperty("Cookie", session.getString("cookie"))
    connection.setRequestProperty("Accept", "application/json")
    if (body != null) {
      connection.requestMethod = "POST"; connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
    }
    val status = connection.responseCode
    if (status !in 200..299) throw WidgetHttpError(status)
    val bytes = connection.inputStream.use { it.readBytesLimited(256 * 1024) }
    return JSONObject(String(bytes, Charsets.UTF_8))
  } finally { connection.disconnect() }
}

internal fun java.io.InputStream.readBytesLimited(maximum: Int): ByteArray {
  val result = java.io.ByteArrayOutputStream()
  val buffer = ByteArray(8192)
  while (true) {
    val count = read(buffer); if (count < 0) break
    require(result.size() + count <= maximum) { "Response too large" }
    result.write(buffer, 0, count)
  }
  return result.toByteArray()
}

private fun widgetRpc(session: JSONObject, path: String, input: JSONObject = JSONObject()): JSONObject =
  widgetRequest(session, "/api/rpc/$path", JSONObject().put("json", input)).getJSONObject("json")

private fun today(): String = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("Asia/Tokyo") }.format(Date())
private fun monthDays(month: String, counts: JSONArray): List<WidgetCalendarDay> {
  val byDate = mutableMapOf<String, Boolean>()
  for (i in 0 until counts.length()) counts.optJSONObject(i)?.let { byDate[it.optString("date")] = it.optInt("count") > 0 }
  val calendar = Calendar.getInstance(TimeZone.getTimeZone("UTC"), Locale.ROOT).apply {
    clear(); set(month.take(4).toInt(), month.takeLast(2).toInt() - 1, 1)
  }
  val offset = (calendar.get(Calendar.DAY_OF_WEEK) + 5) % 7
  val length = ((offset + calendar.getActualMaximum(Calendar.DAY_OF_MONTH) + 6) / 7) * 7
  calendar.add(Calendar.DAY_OF_MONTH, -offset)
  val format = SimpleDateFormat("yyyy-MM-dd", Locale.ROOT).apply { timeZone = TimeZone.getTimeZone("UTC") }
  return (0 until length).map {
    val date = format.format(calendar.time)
    val day = WidgetCalendarDay(date, calendar.get(Calendar.DAY_OF_MONTH).toString(), byDate[date] == true, date.startsWith(month), date == today())
    calendar.add(Calendar.DAY_OF_MONTH, 1); day
  }
}

internal fun readCalendarContent(context: Context, content: WidgetContent, widgetId: Int?): WidgetContent {
  if (!content.calendar || !content.available || widgetId == null) return content
  val cache = calendarEntry(context, widgetId) ?: return content
  if (cache.optString("ownerId") != currentWidgetOwner(context) || cache.optLong("expiresAt") <= System.currentTimeMillis()) return content
  val month = cache.optString("month")
  if (!month.matches(Regex("20\\d{2}-(0[1-9]|1[0-2])"))) return content
  return content.copy(month = month, monthLabel = "${month.take(4)}年${month.takeLast(2).toInt()}月",
    days = monthDays(month, cache.optJSONArray("days") ?: JSONArray()), ranges = parseWidgetRanges(cache.optJSONArray("ranges")),
    loading = cache.optBoolean("loading"), notice = cache.optString("notice"),
    // This month was read after the app's last sync, so that time does not describe it.
    staleLabel = "")
}

private fun toast(context: Context, text: String) { Handler(Looper.getMainLooper()).post { Toast.makeText(context, text, Toast.LENGTH_LONG).show() } }

// UNTITLED_NOTE in the app.
private const val untitledNote = "無題のメモ"
private const val actionWorkTag = "kotoseto-widget-actions"
private fun feedbackFile(context: Context) = AtomicFile(File(context.noBackupFilesDir, "kotoseto-widget-feedback.json"))
private fun feedbackRoot(context: Context): JSONObject = try {
  JSONObject(feedbackFile(context).openRead().bufferedReader().use { it.readText() })
} catch (_: Exception) { JSONObject().put("tasks", JSONObject()) }
private fun currentWidgetOwner(context: Context): String? = feedbackRoot(context).optString("ownerId").takeIf { it.isNotEmpty() }
private fun calendarEntry(context: Context, id: Int): JSONObject? = try {
  calendarCache(context).getString("widget-$id", null)?.let { JSONObject(it) }
} catch (_: Exception) { null }
internal fun slotFingerprint(slot: JSONObject): String {
  val config = slot.optJSONObject("config") ?: slot
  return listOf("kind", "projectId", "assignee", "period", "priority", "sort").joinToString("|") { config.optString(it) }
}
private fun rawSlot(context: Context, slot: Int): JSONObject? {
  val slots = readSnapshot(context)?.optJSONArray("slots") ?: return null
  for (i in 0 until slots.length()) if (slots.getJSONObject(i).optInt("slot") == slot) return slots.getJSONObject(i)
  return null
}
internal fun slotMonth(slot: JSONObject): String {
  val days = slot.optJSONArray("days") ?: JSONArray()
  val first = (0 until days.length()).firstNotNullOfOrNull { index -> days.optJSONObject(index)?.takeIf { it.optBoolean("inMonth") } }
  return widgetSnapshotMonth(first?.optString("date"), today())
}
private fun taskFeedback(context: Context, id: String): JSONObject? = feedbackRoot(context).optJSONObject("tasks")?.optJSONObject(id)
private fun writeTaskFeedback(context: Context, id: String, value: JSONObject) {
  val root = feedbackRoot(context); val tasks = root.optJSONObject("tasks") ?: JSONObject()
  tasks.put(id, value); root.put("tasks", tasks); writeAtomic(feedbackFile(context), root.toString())
}
// With "hide on completion", a checked task stays checked while saving and leaves once done; a failure keeps it.
internal fun withTaskFeedback(context: Context, slot: Int, tasks: List<WidgetTask>, hideCompleted: Boolean = false): List<WidgetTask> {
  val root = feedbackRoot(context); val feedback = root.optJSONObject("tasks") ?: return tasks
  val config = rawSlot(context, slot)?.let { slotFingerprint(it) } ?: return tasks
  val result = tasks.toMutableList()
  for (id in feedback.keys()) {
    val item = feedback.optJSONObject(id) ?: continue
    if (item.optString("ownerId") != root.optString("ownerId") || item.optLong("expiresAt") <= System.currentTimeMillis()) continue
    if (item.optJSONObject("slotConfigs")?.optString(slot.toString()) != config) continue
    val index = result.indexOfFirst { it.id == id }
    val existing = result.getOrNull(index)
    val updated = WidgetTask(id, item.optString("title").take(80), item.optString("phase"), existing?.due ?: "", existing?.priority ?: "none")
    if (!shouldShowTaskFeedback(updated.phase, hideCompleted)) { if (index >= 0) result.removeAt(index) }
    else if (index >= 0) result[index] = updated
    else if (updated.phase in setOf("pending", "done")) result.add(0, updated)
  }
  return result.take(widgetTaskLimit)
}

// Ordinary app synchronization must preserve the selected month. Invalidate only changed scopes.
internal fun reconcileWidgetActions(context: Context, snapshot: JSONObject) {
  val slots = snapshot.optJSONArray("slots") ?: JSONArray()
  val owner = currentWidgetOwner(context)
  val valid = mutableMapOf<Int, JSONObject>()
  for (i in 0 until slots.length()) valid[slots.getJSONObject(i).optInt("slot")] = slots.getJSONObject(i)
  val edit = calendarCache(context).edit()
  for ((key, value) in calendarCache(context).all) {
    val cache = try { JSONObject(value as? String ?: "") } catch (_: Exception) { null }
    val slot = cache?.optInt("slot")?.let { valid[it] }
    if (owner == null || cache == null || cache.optString("ownerId") != owner || slot == null || !slot.optBoolean("available", true) || cache.optString("config") != slotFingerprint(slot)) edit.remove(key)
    else if (cache.optString("month") == slotMonth(slot) && !cache.optBoolean("loading")) {
      cache.put("days", slot.optJSONArray("days") ?: JSONArray()).put("ranges", slot.optJSONArray("ranges") ?: JSONArray())
      edit.putString(key, cache.toString())
    }
  }
  edit.apply()
  val root = feedbackRoot(context); val feedback = root.optJSONObject("tasks") ?: return
  val unfinished = mutableSetOf<String>()
  for (i in 0 until slots.length()) {
    val tasks = slots.getJSONObject(i).optJSONArray("tasks") ?: continue
    for (j in 0 until tasks.length()) unfinished.add(tasks.getJSONObject(j).optString("id"))
  }
  val remove = feedback.keys().asSequence().filter { id ->
    val item = feedback.getJSONObject(id)
    item.optLong("expiresAt") <= System.currentTimeMillis() || item.optString("ownerId") != owner ||
      (item.optString("phase") == "done" && id in unfinished)
  }.toList()
  for (id in remove) feedback.remove(id)
  writeAtomic(feedbackFile(context), root.toString())
}

private fun failureMessage(cause: Exception): String = if (cause is WidgetSessionMissing) "アプリを開いて同期してください"
else when ((cause as? WidgetHttpError)?.status) {
  401 -> "再ログインして同期してください"
  403, 404 -> "アクセス権を確認してください"
  409 -> "ほかの変更があります。アプリで確認してください"
  429 -> "少し待ってから再試行してください"
  else -> "通信できませんでした。再試行してください"
}
// Pass the login the request used: a late refusal of a previous one must not clear the current one.
private suspend fun revokeOnAuthFailure(context: Context, cause: Exception, used: JSONObject?) {
  if (clearsWidgets((cause as? WidgetHttpError)?.status) && used != null &&
    refusesStoredLogin(used.getString("cookie"), readSession(context)?.getString("cookie"))) {
    saveWidgetSession(context, ""); saveWidgetSnapshot(context, "{\"expiresAt\":0,\"slots\":[]}"); removePreviews(context)
  }
  Log.w("KotosetoWidget", "widget_action_failed_${(cause as? WidgetHttpError)?.status ?: 0}")
}

private fun queueCalendar(context: Context, widgetId: Int, slot: Int, month: String, session: JSONObject) {
  val token = UUID.randomUUID().toString()
  val scope = rawSlot(context, slot) ?: return
  val cache = JSONObject().put("ownerId", session.getString("userId")).put("slot", slot)
    .put("config", slotFingerprint(scope)).put("month", month).put("days", JSONArray()).put("ranges", JSONArray())
    .put("requestId", token).put("loading", true).put("notice", "読み込み中…").put("expiresAt", session.getLong("expiresAt"))
  calendarCache(context).edit().putString("widget-$widgetId", cache.toString()).commit()
  WorkManager.getInstance(context).enqueueUniqueWork("kotoseto-calendar-$widgetId", ExistingWorkPolicy.REPLACE,
    OneTimeWorkRequestBuilder<KotosetoCalendarWorker>().setInputData(workDataOf("widgetId" to widgetId, "slot" to slot, "month" to month,
      "ownerId" to session.getString("userId"), "requestId" to token)).addTag(actionWorkTag).build())
}

private suspend fun changeMonth(context: Context, glanceId: GlanceId, parameters: ActionParameters, delta: Int) {
  val slot = parameters[widgetSlotKey] ?: return
  val widgetId = (glanceId as? AppWidgetId)?.appWidgetId ?: return
  snapshotLock.withLock {
    val session = readSession(context)
    if (session == null) { toast(context, "アプリを開いて同期してください"); updateWidgets(context); return }
    val content = readCalendarContent(context, readSlot(context, slot), widgetId)
    if (!content.calendar || !content.available) return
    try {
      val month = shiftedWidgetMonth(content.month.ifEmpty { today().take(7) }, delta)
      queueCalendar(context, widgetId, slot, month, session)
    } catch (_: Exception) { toast(context, "この月は表示できません"); return }
  }
  // Do not keep the BroadcastReceiver waiting for network calls. Show the requested month now.
  updateWidgets(context)
}
class PreviousMonthAction : ActionCallback { override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) = changeMonth(context, glanceId, parameters, -1) }
class NextMonthAction : ActionCallback { override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) = changeMonth(context, glanceId, parameters, 1) }

class KotosetoCalendarWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result {
    val context = applicationContext
    val widgetId = inputData.getInt("widgetId", 0); val slot = inputData.getInt("slot", 0)
    val month = inputData.getString("month") ?: return Result.failure()
    val owner = inputData.getString("ownerId") ?: return Result.failure()
    val token = inputData.getString("requestId") ?: return Result.failure()
    fun current(): Boolean = canApplyWidgetResult(owner, currentWidgetOwner(context), token, calendarEntry(context, widgetId)?.optString("requestId"))
    var session: JSONObject? = null
    try {
      val used = snapshotLock.withLock { readSession(context)?.takeIf { it.optString("userId") == owner && current() } } ?: throw WidgetSessionMissing()
      session = used
      val result = withContext(Dispatchers.IO) { widgetRequest(used, "/api/native/widgets/$slot/calendar?month=$month") }
      require(result.getString("month") == month && result.getInt("slot") == slot)
      snapshotLock.withLock {
        if (!current()) return Result.success()
        val cache = calendarEntry(context, widgetId) ?: return Result.success()
        cache.put("days", result.getJSONArray("days")).put("ranges", result.optJSONArray("ranges") ?: JSONArray())
          .put("loading", false).put("notice", "")
        calendarCache(context).edit().putString("widget-$widgetId", cache.toString()).commit()
      }
      updateWidgets(context)
      return Result.success()
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) {
      snapshotLock.withLock {
        if (!current()) return Result.success()
        calendarEntry(context, widgetId)?.let { cache ->
          cache.put("loading", false).put("notice", failureMessage(error))
          calendarCache(context).edit().putString("widget-$widgetId", cache.toString()).commit()
        }
        revokeOnAuthFailure(context, error, session)
      }
      refetchAfterRefusal(context, error, reloadMonths = false, ::current)
      toast(context, failureMessage(error)); updateWidgets(context); return Result.failure()
    }
  }
}

// Replaces the saved content with the server's current one. Returns false when the result
// belongs to a previous login or operation. Call it without holding snapshotLock.
// A failed month read passes reloadMonths = false, or it would queue itself again.
private suspend fun refetchSnapshot(context: Context, session: JSONObject, reloadMonths: Boolean = true, current: () -> Boolean): Boolean {
  val started = completions.current()
  val fresh = withContext(Dispatchers.IO) { widgetRpc(session, "widgets/read") }
  snapshotLock.withLock {
    if (!current()) return false
    // An app sync or another completion was faster and is newer. Keep it.
    if (!completions.unchangedSince(started) || !acceptsWidgetSnapshot(context, fresh)) return true
    // Content that was cleared must not come back, not even unseen in the file.
    val previous = readSnapshot(context)?.takeIf { it.optLong("expiresAt") > 0 } ?: return true
    val freshSlots = fresh.getJSONArray("slots"); val month = today().take(7)
    for (i in 0 until freshSlots.length()) {
      val item = freshSlots.getJSONObject(i)
      val config = JSONObject()
      for (key in listOf("kind", "projectId", "assignee", "period", "priority", "sort")) config.put(key, item.opt(key))
      item.put("config", config).put("available", !item.optBoolean("accessRevoked"))
      item.put("configLabel", "").put("monthLabel", "${month.take(4)}年${month.takeLast(2).toInt()}月")
        .put("name", if (item.isNull("name")) "" else item.optString("name"))
      val before = rawSlot(context, item.optInt("slot"))
      item.put("title", widgetRefetchedTitle(item.optString("title"), before?.optString("title"),
        before != null && slotFingerprint(before) == slotFingerprint(item)))
      // As in the app: only lists hold tasks. A calendar's include completed ones,
      // which would pass for unfinished and drop the check just shown.
      if (item.optString("kind") in setOf("calendar", "notes")) item.put("tasks", JSONArray())
      val notes = item.optJSONArray("notes") ?: JSONArray()
      for (j in 0 until notes.length()) notes.getJSONObject(j).let { if (it.optString("title").isBlank()) it.put("title", untitledNote) }
      // The read response has no display-only fields; rebuild the deadline labels the app normally adds.
      val freshTasks = item.optJSONArray("tasks") ?: JSONArray()
      for (j in 0 until freshTasks.length()) {
        val task = freshTasks.getJSONObject(j)
        task.put("dueLabel", widgetDueLabel(if (task.isNull("dueDate")) null else task.optString("dueDate"),
          if (task.isNull("dueAt")) null else task.optString("dueAt")))
      }
      item.put("kind", widgetDisplayKind(item.optString("kind"), item.optBoolean("locked")))
      if (item.optString("kind") == "calendar") {
        val days = JSONArray()
        for (day in monthDays(month, item.optJSONArray("days") ?: JSONArray())) days.put(JSONObject()
          .put("date", day.date).put("count", if (day.hasTasks) 1 else 0).put("inMonth", day.inMonth))
        item.put("days", days)
      }
    }
    // Keep the app's display settings; the read response does not carry them.
    val now = System.currentTimeMillis()
    val expiresAt = now + widgetLifetimeMs
    fresh.put("staleAt", now + widgetStaleMs).put("expiresAt", expiresAt).put("updatedLabel", "")
      .put("theme", normalizeWidgetTheme(previous.optString("theme"))).put("hideCompleted", previous.optBoolean("hideCompleted"))
    saveWidgetSnapshot(context, fresh.toString()); reconcileWidgetActions(context, fresh)
    publishPreviews(context, expiresAt)
    if (!reloadMonths) return true
    val entries = calendarCache(context).all.toMap()
    for ((key, value) in entries) {
      val cache = try { JSONObject(value as? String ?: "") } catch (_: Exception) { continue }
      val widgetId = key.removePrefix("widget-").toIntOrNull() ?: continue
      if (cache.optString("ownerId") == session.getString("userId")) queueCalendar(context, widgetId, cache.optInt("slot"), cache.optString("month"), session)
    }
  }
  return true
}

// The task or project is gone or out of reach. Drop it by reading the current content again.
private suspend fun refetchAfterRefusal(context: Context, cause: Exception, reloadMonths: Boolean, current: () -> Boolean) {
  if ((cause as? WidgetHttpError)?.status !in setOf(403, 404)) return
  val session = snapshotLock.withLock { readSession(context)?.takeIf { current() } } ?: return
  try { refetchSnapshot(context, session, reloadMonths, current) }
  catch (cancelled: CancellationException) { throw cancelled }
  catch (failure: Exception) { snapshotLock.withLock { if (current()) revokeOnAuthFailure(context, failure, session) } }
}

class CompleteWidgetTaskAction : ActionCallback {
  override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
    val slot = parameters[widgetSlotKey] ?: return
    val taskId = parameters[widgetTaskKey] ?: return
    val owner: String; val operation: String
    snapshotLock.withLock {
      val session = readSession(context)
      if (session == null) { toast(context, "アプリを開いて同期してください"); updateWidgets(context); return }
      val task = readSlot(context, slot).tasks.find { it.id == taskId } ?: return
      val old = taskFeedback(context, taskId)
      if (!canBeginTaskAction(old?.optString("phase"), old?.optLong("expiresAt") ?: 0, System.currentTimeMillis())) { updateWidgets(context); return }
      val scope = JSONObject(); val slots = readSnapshot(context)?.optJSONArray("slots") ?: return
      for (i in 0 until slots.length()) {
        val item = slots.getJSONObject(i); val tasks = item.optJSONArray("tasks") ?: continue
        for (j in 0 until tasks.length()) if (tasks.getJSONObject(j).optString("id") == taskId) scope.put(item.optInt("slot").toString(), slotFingerprint(item))
      }
      owner = session.getString("userId"); operation = UUID.randomUUID().toString()
      writeTaskFeedback(context, taskId, JSONObject().put("ownerId", owner).put("operationId", operation)
        .put("phase", "pending").put("title", task.title).put("slotConfigs", scope).put("expiresAt", System.currentTimeMillis() + 300000))
    }
    // Draw the check on the tapped widget first: scheduling the work and redrawing
    // the other widgets come after, so the box changes as soon as possible.
    // The work is scheduled even when the redraw fails or is cancelled, so a
    // checked task is never left pending without anything completing it.
    try { updateTappedWidget(context, glanceId) }
    catch (error: CancellationException) { throw error }
    catch (_: Exception) { Log.w("KotosetoWidget", "tapped_widget_update_failed") }
    finally {
      WorkManager.getInstance(context).enqueueUniqueWork("kotoseto-complete-$owner-$taskId", ExistingWorkPolicy.REPLACE,
        OneTimeWorkRequestBuilder<KotosetoCompleteTaskWorker>().setInputData(workDataOf("taskId" to taskId, "ownerId" to owner, "operationId" to operation)).addTag(actionWorkTag).build())
    }
    updateWidgets(context)
  }
}

class KotosetoCompleteTaskWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result {
    val context = applicationContext
    val taskId = inputData.getString("taskId") ?: return Result.failure()
    val owner = inputData.getString("ownerId") ?: return Result.failure()
    val operation = inputData.getString("operationId") ?: return Result.failure()
    fun current(): Boolean = canApplyWidgetResult(owner, currentWidgetOwner(context), operation, taskFeedback(context, taskId)?.optString("operationId"))
    var committed = false
    var session: JSONObject? = null
    try {
      val used = snapshotLock.withLock { readSession(context)?.takeIf { it.optString("userId") == owner && current() } } ?: throw WidgetSessionMissing()
      session = used
      withContext(Dispatchers.IO) {
        val result = widgetRpc(used, "tasks/get", JSONObject().put("id", taskId))
        val task = result.getJSONObject("task")
        if (task.getString("status") != "done") {
          val input = JSONObject()
          for (key in listOf("title", "description", "priority", "assigneeId", "dueDate", "dueAt", "version")) input.put(key, task.get(key))
          val ids = JSONArray(); val attachments = result.optJSONArray("attachments") ?: JSONArray()
          for (i in 0 until attachments.length()) ids.put(attachments.getJSONObject(i).getString("id"))
          input.put("id", taskId).put("status", "done").put("attachmentIds", ids).put("operationId", operation)
          widgetRpc(used, "tasks/update", input)
        }
      }
      committed = true
      snapshotLock.withLock {
        if (!current()) return Result.success()
        val feedback = taskFeedback(context, taskId) ?: return Result.success()
        feedback.put("phase", "done").put("expiresAt", System.currentTimeMillis() + 60000)
        writeTaskFeedback(context, taskId, feedback)
        val snapshot = readSnapshot(context)
        val slots = snapshot?.optJSONArray("slots") ?: JSONArray()
        for (i in 0 until slots.length()) {
          val item = slots.getJSONObject(i); val tasks = item.optJSONArray("tasks") ?: continue
          val remaining = JSONArray()
          for (j in 0 until tasks.length()) if (tasks.getJSONObject(j).optString("id") != taskId) remaining.put(tasks.getJSONObject(j))
          item.put("tasks", remaining)
        }
        if (snapshot != null) saveWidgetSnapshot(context, snapshot.toString())
        completions.completed()
        WorkManager.getInstance(context).enqueueUniqueWork("kotoseto-feedback-$taskId", ExistingWorkPolicy.REPLACE,
          OneTimeWorkRequestBuilder<KotosetoFeedbackCleanupWorker>().setInitialDelay(60, TimeUnit.SECONDS).addTag(actionWorkTag).build())
      }
      updateWidgets(context); toast(context, "タスクを完了しました")
      if (!refetchSnapshot(context, used, current = ::current)) return Result.success()
      updateWidgets(context); return Result.success()
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) {
      snapshotLock.withLock {
        if (!current()) return Result.success()
        if (!committed) taskFeedback(context, taskId)?.let { feedback ->
          feedback.put("phase", "error").put("expiresAt", System.currentTimeMillis() + 300000)
          writeTaskFeedback(context, taskId, feedback)
        }
        revokeOnAuthFailure(context, error, session)
      }
      if (!committed) refetchAfterRefusal(context, error, reloadMonths = true, ::current)
      toast(context, if (committed) "完了しました。アプリで再同期してください" else failureMessage(error))
      updateWidgets(context); return if (committed) Result.success() else Result.failure()
    }
  }
}

class KotosetoFeedbackCleanupWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result {
    snapshotLock.withLock { reconcileWidgetActions(applicationContext, readSnapshot(applicationContext) ?: JSONObject()) }
    updateWidgets(applicationContext); return Result.success()
  }
}

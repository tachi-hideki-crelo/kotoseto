package dev.crelo.kotoseto.glance

import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.net.HttpURLConnection
import java.net.URL
import org.json.JSONArray
import org.json.JSONObject

// The widgets are drawn while the content is being written. Android's AtomicFile loses the write
// then: reading deletes its unfinished file. Here a reader gets the old or the new text, whole.
internal fun replaceFile(file: File, text: String) {
  val unfinished = File("${file.path}.new")
  FileOutputStream(unfinished).use { it.write(text.toByteArray(Charsets.UTF_8)); it.fd.sync() }
  if (!unfinished.renameTo(file)) throw IOException("Could not replace the file")
}

// The server says how long to wait between refreshes, so that the load can be lowered
// without a new app version. Anything else it says falls back to an hour.
internal const val widgetRefreshMinutes = 60
internal fun widgetRefreshInterval(minutes: Int): Int = if (minutes <= 0) widgetRefreshMinutes else minutes.coerceIn(30, 1440)

private val widgetKeyPattern = Regex("kwk_[A-Za-z0-9_-]{43}")
internal fun isWidgetKey(value: String): Boolean = widgetKeyPattern.matches(value)

// Only the slots on the home screen are refreshed, so each slot has its own times. Content
// saved by an older version, or by the app's own sync, has them once for all slots.
private val slotTimes = listOf("updatedAt", "staleAt", "expiresAt")
internal fun widgetSlotTime(root: JSONObject, slot: JSONObject, name: String): Long =
  if (slot.has(name)) slot.optLong(name) else root.optLong(name)
internal fun widgetSlotUpdatedAt(root: JSONObject, slot: JSONObject): String =
  slot.optString("updatedAt").ifEmpty { root.optString("updatedAt") }

internal fun widgetSlots(root: JSONObject?): List<JSONObject> {
  val slots = root?.optJSONArray("slots") ?: return emptyList()
  return (0 until slots.length()).mapNotNull { slots.optJSONObject(it) }
}

// When the next slot's content ends, or null when none is left. Slots end at different times.
internal fun nextWidgetExpiry(root: JSONObject?, now: Long): Long? =
  widgetSlots(root).map { widgetSlotTime(root!!, it, "expiresAt") }.filter { it > now }.minOrNull()

// Nothing was saved yet, or it was cleared.
internal fun isWidgetCleared(root: JSONObject?): Boolean = root == null || root.optLong("expiresAt") <= 0

// What is left of content whose key was refused: the display settings, which say nothing about the
// user and which a read does not carry, should a new key bring the content back.
internal fun clearedWidgetContent(saved: JSONObject?): JSONObject = withDisplaySettings(saved, JSONObject().put("expiresAt", 0).put("slots", JSONArray()))
private fun withDisplaySettings(saved: JSONObject?, root: JSONObject): JSONObject =
  root.put("theme", normalizeWidgetTheme(saved?.optString("theme"))).put("hideCompleted", saved?.optBoolean("hideCompleted") ?: false)

// What the widget read by itself, over the saved content or in place of what was cleared.
internal fun applyWidgetRead(saved: JSONObject?, read: JSONObject, now: Long): JSONObject = mergeWidgetSlots(saved,
  withDisplaySettings(saved, read.put("staleAt", now + widgetStaleMs).put("expiresAt", now + widgetLifetimeMs).put("updatedLabel", "")))

// Puts newly read slots over the saved ones. Of the same slot the later read stays, and a
// slot that was not read keeps what it had. The display settings are those of `read`.
internal fun mergeWidgetSlots(saved: JSONObject?, read: JSONObject): JSONObject {
  val merged = sortedMapOf<Int, JSONObject>()
  // Cleared content (0) must not come back.
  for (root in listOfNotNull(saved?.takeUnless(::isWidgetCleared), read)) for (item in widgetSlots(root)) {
    for (name in slotTimes) if (!item.has(name) && root.has(name)) item.put(name, root.get(name))
    val before = merged[item.optInt("slot")]
    if (before == null || acceptsWidgetRead(before.optString("updatedAt"), item.optString("updatedAt"))) merged[item.optInt("slot")] = item
  }
  return read.put("slots", JSONArray(merged.values.toList()))
    .put("expiresAt", merged.values.maxOfOrNull { it.optLong("expiresAt") } ?: read.optLong("expiresAt"))
}

// The app adds the project's name to a title ("自分のタスク · Web制作"). Mirrors widgetDisplayData in the app.
internal fun widgetReadTitle(slot: JSONObject): String {
  val title = slot.optString("title")
  val project = if (slot.isNull("projectName")) "" else slot.optString("projectName")
  val named = !slot.isNull("name") && slot.optString("name").isNotEmpty()
  return if (project.isEmpty() || named || slot.optBoolean("locked") || slot.optString("kind") == "project") title else "$title · $project"
}

// key is the one the server answered to. It stays out of the message, which may be logged.
internal class WidgetHttpError(val status: Int, val key: String) : Exception("Widget request failed")

// The app may have stored a new key since the work read its own; that one is tried once. Every
// request can be sent again: a completion carries its operation's id.
internal fun <T> withStoredKey(used: String, stored: () -> String?, request: (String) -> T): T = try { request(used) }
catch (refused: WidgetHttpError) {
  val newer = if (refused.status == 401) stored() else null
  if (newer == null || newer == used) throw refused
  request(newer)
}

// The key goes only to the fixed service origin. Redirects and raw errors never escape.
internal fun widgetRequest(origin: String, key: String, path: String, body: JSONObject? = null, method: String = if (body == null) "GET" else "POST"): JSONObject {
  require(path.startsWith("/api/native/widget/") && !path.contains(".."))
  val connection = URL(origin + path).openConnection() as HttpURLConnection
  try {
    connection.instanceFollowRedirects = false
    connection.connectTimeout = 10000; connection.readTimeout = 15000
    connection.requestMethod = method
    connection.setRequestProperty("Authorization", "Bearer $key")
    connection.setRequestProperty("Accept", "application/json")
    if (body != null) {
      connection.doOutput = true
      connection.setRequestProperty("Content-Type", "application/json")
      connection.outputStream.use { it.write(body.toString().toByteArray(Charsets.UTF_8)) }
    }
    val status = connection.responseCode
    if (status !in 200..299) throw WidgetHttpError(status, key)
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

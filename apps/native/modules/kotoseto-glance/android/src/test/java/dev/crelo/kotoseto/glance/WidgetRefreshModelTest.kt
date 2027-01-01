package dev.crelo.kotoseto.glance

import java.io.File
import java.io.IOException
import java.net.InetAddress
import java.net.ServerSocket
import kotlin.concurrent.thread
import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class WidgetRefreshModelTest {
  private val key = "kwk_" + "A".repeat(43)

  @Test fun theIntervalStaysWithinWhatTheServerMayAskFor() {
    assertEquals(60, widgetRefreshInterval(0)) // Missing or unreadable.
    assertEquals(30, widgetRefreshInterval(1))
    assertEquals(30, widgetRefreshInterval(30))
    assertEquals(90, widgetRefreshInterval(90))
    assertEquals(1440, widgetRefreshInterval(100000))
  }

  @Test fun onlyAWidgetKeyIsAccepted() {
    assertTrue(isWidgetKey(key))
    for (value in listOf("", "session=abc", key + "A", "$key\r\nX: y", "kwk_short")) assertFalse(isWidgetKey(value))
  }

  private fun root(updatedAt: String, expiresAt: Long, vararg slots: String) = JSONObject()
    .put("updatedAt", updatedAt).put("staleAt", expiresAt - 6).put("expiresAt", expiresAt).put("theme", "dark")
    .put("slots", org.json.JSONArray(slots.map { JSONObject(it) }))
  private fun titles(root: JSONObject) = widgetSlots(root).associate { it.getInt("slot") to it.getString("title") }

  @Test fun contentCanBeReadWhileItIsWritten() {
    val file = File.createTempFile("widget", ".json")
    try {
      fun text(round: Int) = "$round:" + "x".repeat(20_000) + ":$round"
      replaceFile(file, text(0))
      var torn = 0; var done = false
      val readers = List(4) { thread { while (!done) { val read = file.readText(); if (read != text(read.substringBefore(":").toIntOrNull() ?: -1)) torn++ } } }
      for (round in 1..300) { replaceFile(file, text(round)); assertEquals(text(round), file.readText()) }
      done = true; readers.forEach { it.join() }
      assertEquals(0, torn)
      assertFalse(File("${file.path}.new").exists())
    } finally { file.delete() }
  }

  @Test fun aRefreshReplacesOnlyTheSlotsItRead() {
    // Saved by the app, or an older version: one time for all slots.
    val saved = root("2027-01-01T00:00:00.000Z", 100, """{"slot":1,"title":"old 1"}""", """{"slot":2,"title":"old 2"}""")
    val merged = mergeWidgetSlots(saved, root("2027-01-01T01:00:00.000Z", 200, """{"slot":2,"title":"new 2"}"""))
    assertEquals(mapOf(1 to "old 1", 2 to "new 2"), titles(merged))
    val (first, second) = widgetSlots(merged)
    // The slot that was not read keeps growing old from its own sync.
    assertEquals("2027-01-01T00:00:00.000Z", widgetSlotUpdatedAt(merged, first))
    assertEquals(94L, widgetSlotTime(merged, first, "staleAt")); assertEquals(100L, widgetSlotTime(merged, first, "expiresAt"))
    assertEquals(200L, widgetSlotTime(merged, second, "expiresAt"))
    assertEquals(200L, merged.getLong("expiresAt"))
  }

  @Test fun anOlderReadNeverReplacesASlotThatWasReadLater() {
    val saved = mergeWidgetSlots(root("2027-01-01T00:00:00.000Z", 100, """{"slot":1,"title":"old 1"}""", """{"slot":2,"title":"old 2"}"""),
      root("2027-01-01T02:00:00.000Z", 300, """{"slot":2,"title":"widget 2"}"""))
    // The app's sync started before the widget's own refresh and arrives after it.
    val merged = mergeWidgetSlots(saved, root("2027-01-01T01:00:00.000Z", 200, """{"slot":1,"title":"app 1"}""", """{"slot":2,"title":"app 2"}""").put("theme", "light"))
    assertEquals(mapOf(1 to "app 1", 2 to "widget 2"), titles(merged))
    assertEquals("light", merged.getString("theme"))
    assertEquals(300L, merged.getLong("expiresAt"))
  }

  @Test fun eachSlotEndsAtItsOwnTime() {
    val merged = mergeWidgetSlots(root("2027-01-01T00:00:00.000Z", 100, """{"slot":1}""", """{"slot":2}""", """{"slot":3}"""),
      root("2027-01-01T01:00:00.000Z", 200, """{"slot":2}"""))
    assertEquals(100L, nextWidgetExpiry(merged, 0))
    // Slots 1 and 3, which were not refreshed, have ended; slot 2 goes on.
    assertEquals(200L, nextWidgetExpiry(merged, 100))
    assertNull(nextWidgetExpiry(merged, 200))
    // One time for all slots, cleared content and none at all.
    assertEquals(100L, nextWidgetExpiry(root("2027-01-01T00:00:00.000Z", 100, """{"slot":1}"""), 0))
    assertNull(nextWidgetExpiry(JSONObject("""{"expiresAt":0,"slots":[]}"""), 0))
    assertNull(nextWidgetExpiry(null, 0))
  }

  @Test fun clearedContentDoesNotComeBack() {
    val cleared = JSONObject("""{"expiresAt":0,"updatedAt":"2027-01-02T00:00:00.000Z","slots":[{"slot":3,"title":"other person"}]}""")
    val merged = mergeWidgetSlots(cleared, root("2027-01-01T00:00:00.000Z", 100, """{"slot":1,"title":"mine"}"""))
    assertEquals(mapOf(1 to "mine"), titles(merged))
    assertEquals(mapOf(1 to "mine"), titles(mergeWidgetSlots(null, root("2027-01-01T00:00:00.000Z", 100, """{"slot":1,"title":"mine"}"""))))
  }

  @Test fun aNewKeyBringsBackWhatARefusedOneCleared() {
    val saved = root("2027-01-01T00:00:00.000Z", 100, """{"slot":1,"title":"mine"}""", """{"slot":2,"title":"old 2"}""").put("theme", "dark").put("hideCompleted", true)
    val cleared = JSONObject(clearedWidgetContent(saved).toString())
    assertTrue(isWidgetCleared(cleared)); assertTrue(isWidgetCleared(null)); assertFalse(isWidgetCleared(saved))
    // Only the display settings are left.
    assertEquals(setOf("expiresAt", "slots", "theme", "hideCompleted"), cleared.keys().asSequence().toSet())
    assertEquals(0, cleared.getJSONArray("slots").length())
    fun read() = JSONObject("""{"updatedAt":"2027-01-01T01:00:00.000Z","slots":[{"slot":1,"title":"new 1"}]}""")
    val back = applyWidgetRead(cleared, read(), 1000)
    assertEquals(mapOf(1 to "new 1"), titles(back)); assertFalse(isWidgetCleared(back))
    assertEquals("dark", back.getString("theme")); assertTrue(back.getBoolean("hideCompleted"))
    assertEquals(1000 + widgetStaleMs, widgetSlotTime(back, widgetSlots(back).first(), "staleAt"))
    // Without anything cleared, the slot that was not read stays.
    assertEquals(mapOf(1 to "new 1", 2 to "old 2"), titles(applyWidgetRead(saved, read(), 1000)))
    assertEquals("system", applyWidgetRead(null, read(), 1000).getString("theme"))
  }

  @Test fun titlesNameTheProjectAsTheAppDoes() {
    fun title(json: String) = widgetReadTitle(JSONObject(json))
    assertEquals("自分のタスク · Web制作", title("""{"kind":"mine","title":"自分のタスク","name":null,"projectName":"Web制作"}"""))
    assertEquals("自分のタスク", title("""{"kind":"mine","title":"自分のタスク","name":null,"projectName":null}"""))
    assertEquals("Web制作", title("""{"kind":"project","title":"Web制作","name":null,"projectName":"Web制作"}"""))
    assertEquals("仕事", title("""{"kind":"mine","title":"仕事","name":"仕事","projectName":"Web制作"}"""))
    assertEquals("プラスで使えます", title("""{"kind":"mine","title":"プラスで使えます","name":null,"locked":true,"projectName":"Web制作"}"""))
  }

  private class Seen(val line: String, val headers: Map<String, String>, val body: String)
  private fun answer(status: Int, body: String, header: String = "") =
    "HTTP/1.1 $status X\r\n${header}Content-Length: ${body.toByteArray().size}\r\nConnection: close\r\n\r\n$body"

  // Answers each request on its own connection; null closes it without an answer.
  private fun <T> serving(answer: (Seen) -> String?, test: (String) -> T): T = ServerSocket(0, 50, InetAddress.getByName("127.0.0.1")).use { server ->
    thread(isDaemon = true) {
      try { while (true) server.accept().use { socket ->
        val input = socket.getInputStream()
        fun line(): String { val text = StringBuilder(); while (true) { val c = input.read(); if (c < 0 || c == 10) break; if (c != 13) text.append(c.toChar()) }; return text.toString() }
        val first = line(); val headers = mutableMapOf<String, String>()
        while (true) { val header = line(); if (header.isEmpty()) break; headers[header.substringBefore(":").lowercase()] = header.substringAfter(":").trim() }
        val body = ByteArray(headers["content-length"]?.toInt() ?: 0).also { var at = 0; while (at < it.size) at += input.read(it, at, it.size - at) }
        answer(Seen(first.substringBeforeLast(" "), headers, body.decodeToString()))?.let { socket.getOutputStream().apply { write(it.toByteArray()); flush() } }
      } } catch (_: IOException) {}
    }
    test("http://127.0.0.1:${server.localPort}")
  }

  @Test fun requestsCarryTheKeyAndNoCookie() {
    val seen = mutableListOf<String>()
    serving({
      seen += "${it.line} ${it.headers["authorization"]} ${it.headers["cookie"]} ${it.body}"
      answer(200, """{"ok":true}""")
    }) { origin ->
      assertTrue(widgetRequest(origin, key, "/api/native/widget/content?slots=1,2").getBoolean("ok"))
      widgetRequest(origin, key, "/api/native/widget/complete", JSONObject().put("taskId", "t"))
      widgetRequest(origin, key, "/api/native/widget/key", method = "DELETE")
    }
    assertEquals(listOf("GET /api/native/widget/content?slots=1,2 Bearer $key null ",
      """POST /api/native/widget/complete Bearer $key null {"taskId":"t"}""", "DELETE /api/native/widget/key Bearer $key null "), seen)
  }

  @Test fun theKeyIsNeverSentAnywhereElse() {
    for (path in listOf("/api/rpc/tasks/get", "/api/native/widget/../../rpc", "https://example.test/api/native/widget/"))
      assertThrows(IllegalArgumentException::class.java) { widgetRequest("http://127.0.0.1:1", key, path) }
    var followed = false
    serving({
      if (it.line.endsWith("/elsewhere")) { followed = true; answer(200, "{}") }
      else answer(302, "", "Location: /elsewhere\r\n")
    }) { origin ->
      assertEquals(302, assertThrows(WidgetHttpError::class.java) { widgetRequest(origin, key, "/api/native/widget/content?slots=1") }.status)
    }
    assertFalse(followed)
  }

  @Test fun refusalsAndLostConnectionsAreToldApart() {
    for (status in listOf(401, 403, 404, 409, 429, 500)) serving({ answer(status, "no") }) { origin ->
      assertEquals(status, assertThrows(WidgetHttpError::class.java) { widgetRequest(origin, key, "/api/native/widget/content?slots=1") }.status)
    }
    val closed = serving({ null }) { it }
    assertThrows(IOException::class.java) { widgetRequest(closed, key, "/api/native/widget/content?slots=1") }
  }

  @Test fun aKeyThatWasReplacedMeanwhileIsTriedOnce() {
    fun run(stored: String?, refuses: Set<String>, status: Int = 401): List<String> {
      val tried = mutableListOf<String>()
      try { withStoredKey("old", { stored }) { tried += it; if (it in refuses) throw WidgetHttpError(status, it) } } catch (_: WidgetHttpError) { tried += "failed" }
      return tried
    }
    assertEquals(listOf("old"), run("new", emptySet()))
    assertEquals(listOf("old", "new"), run("new", setOf("old")))
    assertEquals(listOf("old", "new", "failed"), run("new", setOf("old", "new")))
    // The same key, none at all, or a refusal that is not about the key.
    assertEquals(listOf("old", "failed"), run("old", setOf("old")))
    assertEquals(listOf("old", "failed"), run(null, setOf("old")))
    assertEquals(listOf("old", "failed"), run("new", setOf("old"), 403))
  }

  // Whether the content is cleared depends on the key that was refused last, not on the first one.
  @Test fun aRefusalNamesTheKeyItWasAbout() {
    val newer = "kwk_" + "b".repeat(43)
    fun refusedKey(stored: String?): String = serving({ answer(401, "no") }) { origin ->
      assertThrows(WidgetHttpError::class.java) {
        withStoredKey(key, { stored }) { widgetRequest(origin, it, "/api/native/widget/content?slots=1") }
      }.key
    }
    assertEquals(newer, refusedKey(newer))
    assertTrue(refusesStoredKey(refusedKey(newer), newer))
    assertEquals(key, refusedKey(key))
    assertEquals(key, refusedKey(null))
    // It must not reach the log with the error.
    assertFalse(WidgetHttpError(401, key).toString().contains(key))
  }

  @Test fun anOversizedAnswerIsDropped() {
    serving({ answer(200, """{"a":"${"x".repeat(300 * 1024)}"}""") }) { origin ->
      assertThrows(IllegalArgumentException::class.java) { widgetRequest(origin, key, "/api/native/widget/content?slots=1") }
    }
  }
}

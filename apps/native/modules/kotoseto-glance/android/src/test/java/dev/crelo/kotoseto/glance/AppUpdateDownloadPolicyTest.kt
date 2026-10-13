package dev.crelo.kotoseto.glance

import java.net.HttpURLConnection
import java.net.URL
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertSame
import org.junit.Assert.assertThrows
import org.junit.Assert.assertTrue
import org.junit.Test

class AppUpdateDownloadPolicyTest {
  private val artifactPath = "/eas-share-artifacts-production/production/24bdfda8-d91e-45ca-b47a-14804d51b7ea/f7d96d73-279d-4513-b842-7770bfbfc7b7.apk"

  @Test fun ownReleaseKeepsAnExactHostPathAndVersionChecksumIdentity() {
    val hash = "a".repeat(64)
    val direct = "https://taskroom.crelo1119.workers.dev/api/native/apk/0.1.22/$hash.apk"
    assertTrue(isValidAppUpdateArtifact(direct, "0.1.22", hash))
    assertTrue(isTrustedAppUpdateDownload(URL(direct)))
    assertFalse(isValidAppUpdateArtifact(direct, "0.1.23", hash))
    assertFalse(isValidAppUpdateArtifact(direct, "0.1.22", "b".repeat(64)))
    for (url in listOf(
      direct + "?token=example", direct + "#fragment", direct.replace("https:", "http:"),
      direct.replace("taskroom.crelo1119.workers.dev", "other.workers.dev"),
      direct.replace("workers.dev", "workers.dev.evil.test"),
      direct.replace("/api/native/apk/", "/api/files/"),
      "https://taskroom.crelo1119.workers.dev/api/profile/avatars/private"
    )) { assertFalse(url, isTrustedAppUpdateDownload(URL(url))); assertFalse(isValidAppUpdateArtifact(url, "0.1.22", hash)) }
  }

  @Test fun acceptsBothCloudBuildAndUploadedBuildRedirects() {
    for (url in listOf(
      "https://expo.dev/artifacts/eas/example.apk",
      "https://api.expo.dev/v2/artifacts/eas/example",
      "https://wf-artifacts.eascdn.net/builds/application.apk?signature=example",
      "https://storage.googleapis.com$artifactPath?X-Goog-Signature=example",
      "https://STORAGE.GOOGLEAPIS.COM:443$artifactPath"
    )) assertTrue(url, isTrustedAppUpdateDownload(URL(url)))
  }

  @Test fun rejectsOtherBucketsAndUnsafeRedirects() {
    for (url in listOf(
      "http://storage.googleapis.com$artifactPath",
      "https://storage.googleapis.com:8443$artifactPath",
      "https://user:password@storage.googleapis.com$artifactPath",
      "https://storage.googleapis.com.evil.example$artifactPath",
      "https://evil.example$artifactPath",
      "https://storage.googleapis.com/another-bucket/production/project/file.apk",
      "https://storage.googleapis.com/eas-share-artifacts-production/another-folder/project/file.apk",
      "https://storage.googleapis.com/eas-share-artifacts-production/production/../other/file.apk",
      "https://storage.googleapis.com/eas-share-artifacts-production/production/%2e%2e/file.apk",
      "https://storage.googleapis.com/eas-share-artifacts-production/production/project/file.apk/extra",
      "https://storage.googleapis.com/eas-share-artifacts-production/production/project/file.html",
      "https://user@expo.dev/artifacts/eas/example.apk",
      "http://wf-artifacts.eascdn.net/builds/application.apk"
    )) assertFalse(url, isTrustedAppUpdateDownload(URL(url)))
  }

  @Test fun followsTheActualUploadedApkChainAndValidatesEveryHop() {
    val artifact = "https://expo.dev/artifacts/eas/example.apk"
    val api = "https://api.expo.dev/v2/artifacts/eas/example"
    val storage = "https://storage.googleapis.com$artifactPath?X-Goog-Signature=example"
    val responses = listOf(
      FakeConnection(URL(artifact), 307, api),
      FakeConnection(URL(api), 307, storage),
      FakeConnection(URL(storage), 200, null)
    )
    val opened = mutableListOf<String>()
    val result = openAppUpdateDownload(URL(artifact)) { url ->
      opened.add(url.toString())
      responses[opened.lastIndex]
    }
    assertEquals(listOf(artifact, api, storage), opened)
    assertSame(responses.last(), result)
    assertTrue(responses[0].disconnected)
    assertTrue(responses[1].disconnected)
    assertFalse(responses[2].disconnected)
    responses.forEach { assertFalse(it.instanceFollowRedirects) }
  }

  @Test fun rejectsUntrustedRedirectsBeforeConnectingAndDisconnectsThePreviousHop() {
    for (location in listOf(
      "https://evil.example/update.apk",
      "https://storage.googleapis.com/other-bucket/update.apk",
      "http://expo.dev/artifacts/eas/example.apk"
    )) {
      val response = FakeConnection(URL("https://expo.dev/artifacts/eas/example.apk"), 307, location)
      var connections = 0
      val error = assertThrows(IllegalArgumentException::class.java) {
        openAppUpdateDownload(response.url) { connections++; response }
      }
      assertEquals(1, connections)
      assertTrue(response.disconnected)
      assertEquals("更新ファイルの配信先を確認できませんでした", error.message)
    }
  }

  @Test fun stopsRedirectLoopsAndClosesFailedConnections() {
    val url = URL("https://expo.dev/artifacts/eas/example.apk")
    val responses = mutableListOf<FakeConnection>()
    assertThrows(IllegalStateException::class.java) {
      openAppUpdateDownload(url) { target ->
        FakeConnection(target, 307, target.toString()).also { responses.add(it) }
      }
    }
    assertEquals(5, responses.size)
    assertTrue(responses.all { it.disconnected })
    for (status in listOf(307, 403, 404, 500)) {
      val response = FakeConnection(url, status, null)
      assertThrows(IllegalStateException::class.java) {
        openAppUpdateDownload(url) { response }
      }
      assertTrue(response.disconnected)
    }
  }

  private class FakeConnection(url: URL, private val status: Int, private val location: String?) : HttpURLConnection(url) {
    var disconnected = false
    override fun connect() {}
    override fun disconnect() { disconnected = true }
    override fun usingProxy() = false
    override fun getResponseCode() = status
    override fun getHeaderField(name: String): String? = if (name == "Location") location else null
  }
}

package dev.crelo.kotoseto.glance

import java.net.HttpURLConnection
import java.net.URL
import java.util.Locale

// EAS cloud builds and locally uploaded builds use different artifact stores.
// Restrict Google's shared storage host to the EAS production artifact bucket.
internal fun isTrustedAppUpdateDownload(url: URL): Boolean {
  if (url.protocol != "https" || url.userInfo != null || url.port !in listOf(-1, 443)) return false
  return when (url.host.lowercase(Locale.ROOT)) {
    "taskroom.crelo1119.workers.dev" -> url.query == null && url.ref == null && url.path.matches(
      Regex("/api/native/apk/\\d+\\.\\d+\\.\\d+/[a-f0-9]{64}\\.apk")
    )
    "expo.dev", "api.expo.dev", "wf-artifacts.eascdn.net" -> true
    "storage.googleapis.com" -> url.path.matches(
      Regex("/eas-share-artifacts-production/production/[A-Za-z0-9_-]+/[A-Za-z0-9_-]+\\.apk")
    )
    else -> false
  }
}

internal fun isValidAppUpdateArtifact(url: String, version: String, hash: String): Boolean {
  if (!hash.matches(Regex("[a-f0-9]{64}"))) return false
  return url.matches(Regex("https://expo\\.dev/artifacts/eas/[A-Za-z0-9_-]+\\.apk")) ||
    (version.matches(Regex("\\d+\\.\\d+\\.\\d+")) && url == "https://taskroom.crelo1119.workers.dev/api/native/apk/$version/$hash.apk")
}

// Validate each redirect before opening the next connection. Downloads never
// attach the app's authentication headers and never follow redirects implicitly.
internal fun openAppUpdateDownload(
  url: URL,
  createConnection: (URL) -> HttpURLConnection = { it.openConnection() as HttpURLConnection }
): HttpURLConnection {
  var current = url
  repeat(5) {
    require(isTrustedAppUpdateDownload(current)) { "更新ファイルの配信先を確認できませんでした" }
    val connection = createConnection(current)
    try {
      connection.instanceFollowRedirects = false
      connection.connectTimeout = 15000
      connection.readTimeout = 30000
      val status = connection.responseCode
      if (status !in listOf(301, 302, 303, 307, 308)) {
        check(status == 200) { "更新ファイルを取得できませんでした。再試行してください" }
        return connection
      }
      val location = connection.getHeaderField("Location")
        ?: throw IllegalStateException("更新ファイルを取得できませんでした")
      current = URL(current, location)
    } catch (error: Exception) {
      connection.disconnect()
      throw error
    }
    connection.disconnect()
  }
  throw IllegalStateException("更新ファイルを取得できませんでした")
}

package dev.crelo.kotoseto.glance

import android.content.Context
import android.content.Intent
import android.content.pm.PackageInfo
import android.content.pm.PackageManager
import android.net.Uri
import android.os.Build
import android.provider.Settings
import androidx.core.content.FileProvider
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext
import org.json.JSONObject
import java.io.File
import java.net.HttpURLConnection
import java.net.URL
import java.security.MessageDigest

@Suppress("DEPRECATION")
private fun versionCode(info: PackageInfo): Long = if (Build.VERSION.SDK_INT >= 28) info.longVersionCode else info.versionCode.toLong()

@Suppress("DEPRECATION")
internal fun signingFlags(sdkInt: Int = Build.VERSION.SDK_INT): Int = if (sdkInt >= 28) PackageManager.GET_SIGNING_CERTIFICATES else PackageManager.GET_SIGNATURES

@Suppress("DEPRECATION")
private fun installed(context: Context): PackageInfo = context.packageManager.getPackageInfo(context.packageName, signingFlags())

@Suppress("DEPRECATION")
private fun signerDigests(info: PackageInfo): Set<String> {
  val signers = if (Build.VERSION.SDK_INT >= 28) info.signingInfo?.apkContentsSigners else info.signatures
  return signers?.map { digest(it.toByteArray()) }?.toSet() ?: emptySet()
}

internal fun installedAppVersion(context: Context): Map<String, Any> {
  val info = installed(context)
  return mapOf("version" to (info.versionName ?: ""), "versionCode" to versionCode(info).toDouble())
}

private fun digest(bytes: ByteArray): String = MessageDigest.getInstance("SHA-256").digest(bytes).joinToString("") { "%02x".format(it) }

// Follow only HTTPS EAS artifact redirects. No login cookie is ever attached to downloads.
private fun openApk(url: URL): HttpURLConnection {
  var current = url
  repeat(5) {
    require(current.protocol == "https" && current.userInfo == null && current.port in listOf(-1, 443))
    require(current.host in setOf("expo.dev", "api.expo.dev", "wf-artifacts.eascdn.net"))
    val connection = current.openConnection() as HttpURLConnection
    connection.instanceFollowRedirects = false; connection.connectTimeout = 15000; connection.readTimeout = 30000
    val status = connection.responseCode
    if (status in listOf(301, 302, 303, 307, 308)) {
      val location = connection.getHeaderField("Location") ?: throw IllegalStateException("更新ファイルを取得できませんでした")
      connection.disconnect(); current = URL(current, location)
    } else {
      if (status != 200) { connection.disconnect(); throw IllegalStateException("更新ファイルを取得できませんでした。再試行してください") }
      return connection
    }
  }
  throw IllegalStateException("更新ファイルを取得できませんでした")
}

@Suppress("DEPRECATION")
internal suspend fun installAppUpdate(context: Context, json: String): String {
  // The setting is enabled by the user through Android's own confirmation UI.
  if (Build.VERSION.SDK_INT >= 26 && !context.packageManager.canRequestPackageInstalls()) {
    withContext(Dispatchers.Main) {
      context.startActivity(Intent(Settings.ACTION_MANAGE_UNKNOWN_APP_SOURCES, Uri.parse("package:${context.packageName}")).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK))
    }
    return "permission_required"
  }
  val value = JSONObject(json)
  val url = value.getString("downloadUrl"); val hash = value.getString("sha256"); val targetCode = value.getLong("versionCode")
  require(url.matches(Regex("https://expo\\.dev/artifacts/eas/[A-Za-z0-9_-]+\\.apk")) && hash.matches(Regex("[a-f0-9]{64}")))
  require(value.getString("packageName") == context.packageName && context.packageName == "dev.crelo.kotoseto")
  require(targetCode > versionCode(installed(context))) { "このアプリは最新です" }
  val file = withContext(Dispatchers.IO) {
    val directory = File(context.cacheDir, "kotoseto-updates").apply { mkdirs() }
    // One installable update at a time; older packages must not accumulate.
    directory.listFiles()?.forEach { it.delete() }
    val temporary = File(directory, "update.tmp"); val apk = File(directory, "update.apk")
    try {
      val connection = openApk(URL(url))
      val sha = MessageDigest.getInstance("SHA-256")
      var size = 0L
      try {
        connection.inputStream.use { source -> temporary.outputStream().use { out ->
          val bytes = ByteArray(32768)
          while (true) { val count = source.read(bytes); if (count < 0) break
            size += count; require(size <= 180 * 1024 * 1024) { "更新ファイルが大きすぎます" }
            sha.update(bytes, 0, count); out.write(bytes, 0, count)
          }
        } }
      } finally { connection.disconnect() }
      val downloadedHash = sha.digest().joinToString("") { "%02x".format(it) }
      require(downloadedHash == hash) { "更新ファイルを確認できませんでした。再試行してください" }
      val candidate = context.packageManager.getPackageArchiveInfo(temporary.absolutePath, signingFlags())
        ?: throw IllegalStateException("更新ファイルを確認できませんでした")
      require(candidate.packageName == context.packageName && versionCode(candidate) == targetCode && candidate.versionName == value.getString("version")) { "更新ファイルのバージョンを確認できませんでした" }
      val currentSigners = signerDigests(installed(context))
      val candidateSigners = signerDigests(candidate)
      require(currentSigners.isNotEmpty() && candidateSigners == currentSigners) { "更新ファイルの署名を確認できませんでした" }
      require(temporary.renameTo(apk)) { "更新ファイルを保存できませんでした" }
      apk
    } catch (error: Exception) { temporary.delete(); apk.delete(); throw error }
  }
  withContext(Dispatchers.Main) {
    val uri = FileProvider.getUriForFile(context, "${context.packageName}.kotoseto.updates", file)
    context.startActivity(Intent(Intent.ACTION_VIEW).setDataAndType(uri, "application/vnd.android.package-archive")
      .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_GRANT_READ_URI_PERMISSION))
  }
  return "installer_opened"
}

package dev.crelo.kotoseto.glance

import android.appwidget.AppWidgetManager
import android.content.ComponentName
import android.content.Context
import android.util.Log
import androidx.glance.GlanceId
import androidx.glance.action.ActionParameters
import androidx.glance.appwidget.action.ActionCallback
import androidx.work.BackoffPolicy
import androidx.work.Constraints
import androidx.work.CoroutineWorker
import androidx.work.ExistingPeriodicWorkPolicy
import androidx.work.ExistingWorkPolicy
import androidx.work.NetworkType
import androidx.work.OneTimeWorkRequestBuilder
import androidx.work.PeriodicWorkRequestBuilder
import androidx.work.WorkManager
import androidx.work.WorkerParameters
import androidx.work.workDataOf
import java.io.IOException
import java.util.concurrent.TimeUnit
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.NonCancellable
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

private const val periodicWork = "kotoseto-widget-refresh"
private const val nowWork = "kotoseto-widget-refresh-now"
private const val tappedWork = "kotoseto-widget-refresh-tapped"
private const val tappedKey = "tapped"
// Shown from the tap until its refresh ends. In memory only, so that it cannot stay behind.
internal val refreshingWidgets = MutableStateFlow(false)
private fun refreshStore(context: Context) = context.getSharedPreferences("kotoseto-widget-refresh", Context.MODE_PRIVATE)

internal fun placedWidgetSlots(context: Context): List<Int> {
  val manager = AppWidgetManager.getInstance(context)
  return receivers.indices.filter { manager.getAppWidgetIds(ComponentName(context, receivers[it].java)).isNotEmpty() }.map { it + 1 }
}

internal fun saveRefreshInterval(context: Context, minutes: Int) =
  refreshStore(context).edit().putInt("minutes", widgetRefreshInterval(minutes)).apply()

// Refreshes only while a widget is placed and there is a key. Calling it again changes nothing
// until the server asks for another interval.
internal fun scheduleWidgetRefresh(context: Context) {
  val work = WorkManager.getInstance(context)
  val store = refreshStore(context)
  if (!hasWidgetKey(context) || placedWidgetSlots(context).isEmpty()) {
    store.edit().remove("scheduled").apply()
    // A tapped refresh that is cancelled before it starts cannot say that it ended.
    refreshingWidgets.value = false
    work.cancelUniqueWork(periodicWork); work.cancelUniqueWork(nowWork); work.cancelUniqueWork(tappedWork)
    return
  }
  val minutes = widgetRefreshInterval(store.getInt("minutes", 0))
  val changed = store.getInt("scheduled", 0) != minutes
  store.edit().putInt("scheduled", minutes).apply()
  work.enqueueUniquePeriodicWork(periodicWork, if (changed) ExistingPeriodicWorkPolicy.REPLACE else ExistingPeriodicWorkPolicy.KEEP,
    PeriodicWorkRequestBuilder<KotosetoRefreshWorker>(minutes.toLong(), TimeUnit.MINUTES)
      .setInitialDelay(minutes.toLong(), TimeUnit.MINUTES).setConstraints(connected)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES).build())
}
private val connected = Constraints.Builder().setRequiredNetworkType(NetworkType.CONNECTED).build()

internal fun refreshWidgetsNow(context: Context) {
  if (!hasWidgetKey(context)) return
  // Replaces one under way, which may have started before this widget was placed.
  WorkManager.getInstance(context).enqueueUniqueWork(nowWork, ExistingWorkPolicy.REPLACE,
    OneTimeWorkRequestBuilder<KotosetoRefreshWorker>().setConstraints(connected)
      .setBackoffCriteria(BackoffPolicy.EXPONENTIAL, 5, TimeUnit.MINUTES).build())
}

class RefreshWidgetAction : ActionCallback {
  override suspend fun onAction(context: Context, glanceId: GlanceId, parameters: ActionParameters) {
    refreshingWidgets.value = true
    // As for a completed task: the work, which also ends the message, is scheduled whatever the redraw does.
    try { updateTappedWidget(context, glanceId) }
    catch (error: CancellationException) { throw error }
    catch (_: Exception) { Log.w("KotosetoWidget", "tapped_widget_update_failed") }
    finally {
      // Without waiting for a connection, so that being offline is said at once. Replaces one that
      // is just ending, or nothing would end the message.
      WorkManager.getInstance(context).enqueueUniqueWork(tappedWork, ExistingWorkPolicy.REPLACE,
        OneTimeWorkRequestBuilder<KotosetoRefreshWorker>().setInputData(workDataOf(tappedKey to true)).build())
    }
  }
}

class KotosetoRefreshWorker(context: Context, parameters: WorkerParameters) : CoroutineWorker(context, parameters) {
  override suspend fun doWork(): Result {
    val tapped = inputData.getBoolean(tappedKey, false)
    try { return refresh(tapped) }
    finally {
      if (tapped) withContext(NonCancellable) { refreshingWidgets.value = false; updateWidgets(applicationContext) }
    }
  }

  private suspend fun refresh(tapped: Boolean): Result {
    val context = applicationContext
    val session = snapshotLock.withLock { readSession(context) }
    if (session == null) {
      if (tapped) toast(context, failureMessage(WidgetSessionMissing()))
      // Ends the schedule when what was stored is gone; a new key starts it again.
      scheduleWidgetRefresh(context)
      // An expired key was just dropped: the content must no longer offer a refresh.
      updateWidgets(context)
      return Result.success()
    }
    // A new key for the same user changes nothing about the answer.
    fun current(): Boolean = readSession(context)?.optString("userId") == session.getString("userId")
    try {
      if (refetchSnapshot(context, session, reloadMonths = false, ::current)) updateWidgets(context)
      scheduleWidgetRefresh(context)
      return Result.success()
    } catch (error: CancellationException) { throw error }
    catch (error: Exception) {
      if (tapped) toast(context, failureMessage(error))
      snapshotLock.withLock { revokeOnAuthFailure(context, error) }
      // The content may have become a day old meanwhile, which only drawing it again shows.
      updateWidgets(context)
      // The server's own errors wait for the next round, not to add to its load.
      return if (!tapped && error is IOException && runAttemptCount < 2) Result.retry() else Result.failure()
    }
  }
}

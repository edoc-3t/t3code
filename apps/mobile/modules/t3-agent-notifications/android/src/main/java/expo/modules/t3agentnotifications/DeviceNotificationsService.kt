package expo.modules.t3agentnotifications

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.Intent
import android.net.Uri
import android.os.Build
import androidx.core.app.NotificationCompat
import java.io.IOException
import java.net.URL
import javax.net.ssl.HttpsURLConnection
import org.json.JSONException
import org.json.JSONObject

/** The opt-in listener holds only a revocable inbox grant in memory, never the signing key. */
class DeviceNotificationsService : Service() {
  companion object {
    private const val CHANNEL = "edoc-device-listener"

    @Volatile var listening = false
      private set
  }

  private var reader: Reader? = null

  override fun onBind(intent: Intent?) = null

  override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
    val origin = intent?.getStringExtra("origin")?.takeIf { it.startsWith("https://") }
    val grant = intent?.getStringExtra("grant")
    val scheme = intent?.getStringExtra("scheme")
    if (origin == null || grant == null || scheme == null) {
      stopSelf(startId)
      return START_NOT_STICKY
    }
    if (Build.VERSION.SDK_INT >= 26) {
      getSystemService(NotificationManager::class.java).createNotificationChannel(
        NotificationChannel(
          CHANNEL,
          getString(R.string.edoc_channel),
          NotificationManager.IMPORTANCE_LOW
        )
      )
    }
    val open = packageManager.getLaunchIntentForPackage(packageName)?.let {
      PendingIntent.getActivity(this, 73002, it, PendingIntent.FLAG_IMMUTABLE)
    }
    startForeground(
      73002,
      NotificationCompat.Builder(this, CHANNEL)
        .setSmallIcon(R.drawable.agent_activity_mark)
        .setContentTitle(getString(R.string.edoc_channel))
        .setContentText(getString(R.string.edoc_listening))
        .setContentIntent(open)
        .setOngoing(true)
        .setShowWhen(false)
        .build()
    )
    reader?.cancel()
    listening = true
    reader = Reader(URL("$origin/v1/notifications/poll"), grant, scheme, startId).apply { start() }
    return START_NOT_STICKY
  }

  override fun onDestroy() {
    listening = false
    reader?.cancel()
    super.onDestroy()
  }

  private inner class Reader(
    private val endpoint: URL,
    private val grant: String,
    private val scheme: String,
    private val startId: Int
  ) : Thread("edoc-notifications") {
    @Volatile private var connection: HttpsURLConnection? = null

    @Volatile private var cancelled = false
    private var after = 0L

    fun cancel() {
      cancelled = true
      interrupt()
      connection?.disconnect()
    }

    override fun run() {
      try {
        listen()
      } catch (_: InterruptedException) {
        interrupt()
      } catch (_: JSONException) {
        // Invalid response. Require a new subscription.
      } catch (_: SecurityException) {
        // The user revoked permission.
      } finally {
        if (!cancelled) stopSelf(startId)
      }
    }

    private fun listen() {
      var retryMs = 1_000L
      while (!cancelled) {
        try {
          val request = endpoint.openConnection() as HttpsURLConnection
          connection = request
          if (cancelled || !poll(request)) return
          retryMs = 1_000L
          continue
        } catch (_: IOException) {
          // Retry the same cursor after network changes.
        } finally {
          connection?.disconnect()
          connection = null
        }
        sleep(retryMs)
        retryMs = (retryMs * 2).coerceAtMost(60_000L)
      }
    }

    private fun poll(request: HttpsURLConnection): Boolean {
      request.instanceFollowRedirects = false
      request.connectTimeout = 10_000
      request.readTimeout = 60_000
      request.requestMethod = "POST"
      request.setRequestProperty("Authorization", "Bearer $grant")
      request.setRequestProperty("Content-Type", "application/json")
      request.doOutput = true
      request.outputStream.use { it.write("{\"after\":$after}".toByteArray()) }
      return when (request.responseCode) {
        200 -> {
          receive(responseBody(request))
          true
        }
        408, 429, in 500..599 -> throw IOException()
        else -> false // Grant revoked, server changed or redirected.
      }
    }

    private fun responseBody(request: HttpsURLConnection) =
      request.inputStream.bufferedReader().use { stream ->
        val buffer = CharArray(65_536)
        var end = 0
        while (end < buffer.size) {
          val n = stream.read(buffer, end, buffer.size - end)
          if (n < 0) break
          end += n
        }
        String(buffer, 0, end)
      }

    private fun receive(response: String) {
      val events = JSONObject(response).getJSONArray("events")
      for (i in 0 until events.length()) {
        val event = events.getJSONObject(i)
        val seq = event.getLong("seq")
        if (seq <= after || cancelled) continue
        val label = when (event.getString("kind")) {
          "approval" -> R.string.edoc_approval
          "input" -> R.string.edoc_input
          "completed" -> R.string.edoc_completed
          "failed" -> R.string.edoc_failed
          else -> throw JSONException("Unknown event")
        }
        val path = if (event.isNull("environmentId")) {
          null
        } else {
          val environment = Uri.encode(event.getString("environmentId"))
          val thread = Uri.encode(event.getString("threadId"))
          "/threads/$environment/$thread"
        }
        AgentNotifications.showDeviceAlert(
          this@DeviceNotificationsService,
          scheme,
          path,
          event.getString("computer"),
          getString(label)
        )
        after = seq
      }
    }
  }
}

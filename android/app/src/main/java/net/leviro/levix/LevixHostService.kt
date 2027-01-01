package net.leviro.levix

import android.app.Notification
import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.app.Service
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.content.pm.ServiceInfo
import android.content.res.Configuration
import android.graphics.Bitmap
import android.graphics.Canvas
import android.net.ConnectivityManager
import android.net.Network
import android.net.NetworkCapabilities
import android.os.Build
import android.os.Handler
import android.os.IBinder
import android.os.Looper
import android.os.PowerManager
import android.os.SystemClock
import androidx.annotation.StringRes
import androidx.core.app.NotificationCompat
import androidx.core.app.ServiceCompat
import androidx.core.content.ContextCompat
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale

/**
 * Long-running host shell. Starts embedded Node from [ensureRunning].
 */
class LevixHostService : Service() {
    private val handler = Handler(Looper.getMainLooper())
    private val timeFormat = SimpleDateFormat("HH:mm:ss", Locale.getDefault())

    private var wakeLock: PowerManager.WakeLock? = null
    private var running = false
    private var userStop = false
    private var tornDown = false
    private var unlisten: (() -> Unit)? = null
    private var nodeRetry = 0
    private var connectivityManager: ConnectivityManager? = null
    private var networkCallback: ConnectivityManager.NetworkCallback? = null
    private var isNetworkOnline = true
    // The alert AlertPolicy decided to keep on screen, or null. It is the state
    // that makes "post once per entry" work: an equal alert is kept, so a
    // dismissed one stays dismissed across heartbeats, and it is cancelled when
    // the condition ends without passing through "connected" (accepted but
    // unpaired, network back while idle, or Stop).
    private var postedAlert: AlertPolicy.Alert? = null
    private var lastNotificationText: String? = null
    private var lastNotificationPostedAtMs: Long? = null
    private var powerReceiver: BroadcastReceiver? = null

    private val retryNode = Runnable {
        if (running && !userStop && HostPrefs.wantedRunning(this)) {
            NodeRuntime.start(this)
        }
    }

    private val heartbeat = object : Runnable {
        override fun run() {
            if (!running || tornDown) return
            renewWakeLock()
            if (HostState.snapshot.running) {
                HostState.heartbeat()
                // Every 10th beat (5 min) reaches host.log. The delay runs on
                // uptime, which stops while the CPU sleeps, so a phone that
                // froze Levix shows up as a gap between these lines.
                HostLog.heartbeat(HostState.snapshot.heartbeatCount)
            }
            checkStateAndNotify()
            handler.postDelayed(this, HEARTBEAT_MS)
        }
    }

    override fun onBind(intent: Intent?): IBinder? = null

    override fun onConfigurationChanged(newConfig: Configuration) {
        super.onConfigurationChanged(newConfig)
        ensureChannel(reset = true)
        lastNotificationText = null
        lastNotificationPostedAtMs = null
        checkStateAndNotify(forceNotification = true)
    }

    // AppCompat's app language can differ from a Service's resources on API
    // 29 to 32: the system still delivers configuration changes to the
    // service on those versions, but for system config switches, not for an
    // app language set in the panel. Resolve strings at notification time so
    // the heartbeat also refreshes an already-running notification after an
    // in-app language change, and the hook in UiPrefs.onLanguageApplied
    // (registered in onCreate) covers the versions where nothing else does.
    private fun localizedString(@StringRes id: Int, vararg args: Any): String {
        val config = Configuration(resources.configuration)
        config.setLocale(Locale.forLanguageTag(UiPrefs.language(this)))
        return createConfigurationContext(config).getString(id, *args)
    }

    override fun onCreate() {
        super.onCreate()
        lastNotificationText = null
        lastNotificationPostedAtMs = null
        ensureChannel(reset = true)
        // In-app language change on API 29 to 32: nothing would otherwise tell
        // a running service that the app language moved, so this renames the
        // channels and redraws the visible notification straight after the
        // switch (UiPrefs.set fires the hook from the language branch).
        // reset is false: a language change must not delete the channel.
        UiPrefs.onLanguageApplied = { handler.post {
            ensureChannel(reset = false)
            checkStateAndNotify(forceNotification = true)
        } }
        // Promote immediately so a fast STOP still satisfies the FGS contract.
        startAsForeground(localizedString(R.string.notif_starting))
        NodeRuntime.unexpectedExitListener = { code ->
            handler.post { scheduleNodeRetry(code) }
        }
        HostLog.event("service created")
    }

    override fun onStartCommand(intent: Intent?, flags: Int, startId: Int): Int {
        when (intent?.action) {
            ACTION_STOP -> {
                userStop = true
                HostPrefs.setWantedRunning(this, false)
                HostLog.event("service stop requested: user")
                teardown()
                stopSelf(startId)
                return START_NOT_STICKY
            }
            ACTION_START -> {
                HostPrefs.setWantedRunning(this, true)
                HostLog.event("service start: user")
                ensureRunning()
                return START_STICKY
            }
            else -> {
                if (!HostPrefs.wantedRunning(this)) {
                    HostLog.event("service start: system but user had stopped")
                    stopSelf(startId)
                    return START_NOT_STICKY
                }
                HostLog.event("service start: system restart")
                ensureRunning()
                return START_STICKY
            }
        }
    }

    override fun onDestroy() {
        if (!userStop) {
            HostLog.event("service stop: system")
        } else {
            HostLog.event("service stop: user")
        }
        NodeRuntime.unexpectedExitListener = null
        UiPrefs.onLanguageApplied = null
        teardown()
        super.onDestroy()
    }

    private fun scheduleNodeRetry(code: Int) {
        if (userStop || tornDown || !HostPrefs.wantedRunning(this)) return
        if (code == DATA_UNAVAILABLE_EXIT_CODE) {
            HostLog.event("node stopped: data directory needs attention (exit 78)")
            HostPrefs.setWantedRunning(this, false)
            handler.removeCallbacks(retryNode)
            HostState.markNodeError(localizedString(R.string.host_data_unavailable))
            return
        }
        if (nodeRetry >= NODE_RETRY_DELAYS_MS.size) {
            HostLog.event("node retry exhausted after exit $code")
            HostState.markNodeError("exited repeatedly")
            return
        }
        val delay = NODE_RETRY_DELAYS_MS[nodeRetry]
        nodeRetry += 1
        HostLog.event("node retry $nodeRetry in ${delay}ms (exit $code)")
        handler.removeCallbacks(retryNode)
        handler.postDelayed(retryNode, delay)
    }

    private fun ensureRunning() {
        if (running) return
        running = true
        tornDown = false
        userStop = false
        renewWakeLock()
        registerPowerReceiver()
        registerNetworkCallback()
        HostState.markStarted()
        startAsForeground(localizedString(R.string.notif_starting))
        handler.removeCallbacks(heartbeat)
        handler.postDelayed(heartbeat, HEARTBEAT_MS)
        unlisten?.invoke()
        unlisten = HostState.listen { snap ->
            if (snap.levixReady) nodeRetry = 0
            handler.post {
                if (running && !tornDown) checkStateAndNotify()
            }
        }
        NodeRuntime.start(this)
        checkStateAndNotify()
    }

    private fun teardown() {
        if (tornDown) return
        tornDown = true
        running = false
        handler.removeCallbacks(heartbeat)
        handler.removeCallbacks(retryNode)
        unlisten?.invoke()
        unlisten = null
        unregisterNetworkCallback()
        unregisterPowerReceiver()
        cancelOfflineAlert()
        lastNotificationText = null
        lastNotificationPostedAtMs = null
        NodeRuntime.stop()
        releaseWakeLock()
        HostState.markStopped()
        stopForeground(STOP_FOREGROUND_REMOVE)
    }

    // A vendor power manager may drop a partial lock while isHeld still
    // reports our local acquire. Reassert the same non-reference-counted
    // token on each heartbeat. No release gap, and a stalled host times out.
    private fun renewWakeLock() {
        val lock = wakeLock ?: (getSystemService(POWER_SERVICE) as PowerManager)
            .newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, WAKE_LOCK_TAG)
            .also {
                it.setReferenceCounted(false)
                wakeLock = it
            }
        lock.acquire(3 * HEARTBEAT_MS)
    }

    private fun releaseWakeLock() {
        val lock = wakeLock ?: return
        if (lock.isHeld) lock.release()
        wakeLock = null
    }

    /**
     * Puts the phone's power state in host.log: whether Levix is exempt from
     * battery optimization, and every Doze / battery-saver switch. Without the
     * exemption Doze ignores the wake lock above — the process freezes, the
     * WhatsApp keepalive stops, and the 5-second reconnect timer fires minutes
     * later — which a log of reconnects alone can't tell apart from a bad
     * network.
     */
    private fun registerPowerReceiver() {
        if (powerReceiver != null) return
        val pm = getSystemService(POWER_SERVICE) as PowerManager
        HostLog.event(
            "power: battery unrestricted=${HostBattery.isUnrestricted(this)} " +
                "saver=${pm.isPowerSaveMode} doze=${pm.isDeviceIdleMode}",
        )
        val receiver = object : BroadcastReceiver() {
            override fun onReceive(context: Context, intent: Intent) {
                when (intent.action) {
                    PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED ->
                        HostLog.event("power: doze=${pm.isDeviceIdleMode}")
                    PowerManager.ACTION_POWER_SAVE_MODE_CHANGED ->
                        HostLog.event("power: saver=${pm.isPowerSaveMode}")
                }
            }
        }
        val filter = IntentFilter().apply {
            addAction(PowerManager.ACTION_DEVICE_IDLE_MODE_CHANGED)
            addAction(PowerManager.ACTION_POWER_SAVE_MODE_CHANGED)
        }
        // System broadcasts still arrive at a not-exported receiver.
        ContextCompat.registerReceiver(this, receiver, filter, ContextCompat.RECEIVER_NOT_EXPORTED)
        powerReceiver = receiver
    }

    private fun unregisterPowerReceiver() {
        val receiver = powerReceiver ?: return
        try {
            unregisterReceiver(receiver)
        } catch (_: Exception) {}
        powerReceiver = null
    }

    private fun registerNetworkCallback() {
        if (connectivityManager != null) return
        val cm = getSystemService(ConnectivityManager::class.java) ?: return
        connectivityManager = cm

        val activeNet = cm.activeNetwork
        val caps = activeNet?.let { cm.getNetworkCapabilities(it) }
        isNetworkOnline = HostNetwork.isValidated(caps)
        NodeRuntime.setNetworkOnline(isNetworkOnline)

        val callback = object : ConnectivityManager.NetworkCallback() {
            override fun onAvailable(network: Network) {
                // On API 26+ (minSdk 29), onCapabilitiesChanged always follows
                // onAvailable. Wait for NET_CAPABILITY_VALIDATED there so
                // WhatsApp does not dial before DNS/TLS work after reboot.
                HostLog.event("network callback: available ($network)")
            }

            override fun onLost(network: Network) {
                HostLog.event("network callback: lost ($network)")
                handler.post {
                    if (isNetworkOnline) {
                        isNetworkOnline = false
                        NodeRuntime.setNetworkOnline(false)
                        checkStateAndNotify()
                    }
                }
            }

            override fun onCapabilitiesChanged(network: Network, networkCapabilities: NetworkCapabilities) {
                val validated = HostNetwork.isValidated(networkCapabilities)
                handler.post {
                    // Android calls this on every signal-strength or bandwidth
                    // update — a quarter of host.log was the same line — so
                    // only an actual change is logged.
                    if (isNetworkOnline != validated) {
                        HostLog.event("network callback: capabilities validated=$validated")
                        isNetworkOnline = validated
                        NodeRuntime.setNetworkOnline(validated)
                        checkStateAndNotify()
                    }
                }
            }
        }
        networkCallback = callback
        try {
            cm.registerDefaultNetworkCallback(callback)
        } catch (e: Exception) {
            HostLog.event("failed to register network callback: ${e.message}")
        }
    }

    private fun unregisterNetworkCallback() {
        val cm = connectivityManager ?: return
        val cb = networkCallback ?: return
        try {
            cm.unregisterNetworkCallback(cb)
        } catch (_: Exception) {}
        connectivityManager = null
        networkCallback = null
    }

    private fun startAsForeground(statusText: String) {
        val notification = buildNotification(statusText)
        if (Build.VERSION.SDK_INT >= 34) {
            ServiceCompat.startForeground(
                this,
                NOTIFICATION_ID,
                notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE,
            )
        } else {
            startForeground(NOTIFICATION_ID, notification)
        }
        lastNotificationText = statusText
        lastNotificationPostedAtMs = SystemClock.elapsedRealtime()
    }

    private var cachedLargeIcon: Bitmap? = null

    private fun getLevixLargeIcon(): Bitmap? {
        cachedLargeIcon?.let { return it }
        return try {
            val drawable = ContextCompat.getDrawable(this, R.drawable.ic_levix_mark) ?: return null
            val density = resources.displayMetrics.density
            val size = (64 * density).toInt().coerceAtLeast(64)
            val bitmap = Bitmap.createBitmap(size, size, Bitmap.Config.ARGB_8888)
            val canvas = Canvas(bitmap)
            drawable.setBounds(0, 0, canvas.width, canvas.height)
            drawable.draw(canvas)
            cachedLargeIcon = bitmap
            bitmap
        } catch (_: Exception) {
            null
        }
    }

    private fun postAlert(alert: AlertPolicy.Alert, title: String, message: String) {
        val openIntent = PendingIntent.getActivity(
            this,
            3,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val largeIcon = getLevixLargeIcon()
        val builder = NotificationCompat.Builder(this, CHANNEL_ALERT_ID)
            .setSmallIcon(R.drawable.ic_stat_host)
            .setContentTitle(title)
            .setContentText(message)
            .setStyle(NotificationCompat.BigTextStyle().bigText(message))
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setSilent(true)
            .setColor(ContextCompat.getColor(this, R.color.levix_warn))
            .setAutoCancel(true)
            .setContentIntent(openIntent)
            .addAction(0, localizedString(R.string.notif_open), openIntent)

        if (largeIcon != null) {
            builder.setLargeIcon(largeIcon)
        }

        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ALERT_ID, builder.build())
        postedAlert = alert
    }

    private fun cancelOfflineAlert() {
        val manager = getSystemService(NotificationManager::class.java)
        manager.cancel(NOTIFICATION_ALERT_ID)
        postedAlert = null
    }

    private fun checkStateAndNotify(forceNotification: Boolean = false) {
        if (!running || tornDown) return
        val snap = HostState.snapshot

        val desired = AlertPolicy.desired(isNetworkOnline, snap.whatsAppState)
        when (val decision = AlertPolicy.decide(postedAlert, desired)) {
            is AlertPolicy.Decision.Post -> showAlert(decision.alert, snap)
            AlertPolicy.Decision.Cancel -> cancelOfflineAlert()
            AlertPolicy.Decision.Keep -> Unit
        }

        updateNotification(force = forceNotification)
    }

    private fun showAlert(alert: AlertPolicy.Alert, snap: HostState.Snapshot) {
        when (alert.kind) {
            AlertPolicy.Kind.TERMS -> postAlert(
                alert,
                localizedString(R.string.notif_terms_title),
                localizedString(R.string.notif_terms_text),
            )
            AlertPolicy.Kind.OFFLINE -> postAlert(
                alert,
                localizedString(R.string.notif_offline_title),
                localizedString(R.string.notif_offline_network),
            )
            AlertPolicy.Kind.WHATSAPP -> {
                val detail = when (alert.state) {
                    "logged_out" -> localizedString(R.string.card_whatsapp_desc_expired_long)
                    else -> {
                        val resId = whatsAppReasonStringRes(WhatsAppReasonText.key(snap.whatsAppReason))
                            ?: if (alert.state == "retry_exhausted") {
                                R.string.wa_reason_retry_exhausted
                            } else {
                                R.string.wa_reason_unknown
                            }
                        val line = localizedString(resId)
                        snap.whatsAppCode?.let { code ->
                            localizedString(R.string.wa_reason_with_code, line, code)
                        } ?: line
                    }
                }
                postAlert(
                    alert,
                    localizedString(R.string.notif_offline_title),
                    localizedString(R.string.notif_offline_wa, detail),
                )
            }
        }
    }

    private fun updateNotification(force: Boolean = false) {
        val snap = HostState.snapshot

        // Phase 02b: the stage is finer than the state (pairing code versus QR,
        // and an open transport that is still initializing). A host without a
        // stage keeps the state it has always sent.
        val phase = snap.whatsAppStage?.takeIf { it.isNotBlank() } ?: snap.whatsAppState
        val statusLabel = when {
            phase == "consent_required" -> R.string.status_terms
            !isNetworkOnline || phase == "paused" -> R.string.status_paused
            phase == "ready" || phase == "connected" -> R.string.status_connected
            phase == "initializing" -> R.string.status_initializing
            phase == "requesting_code" -> R.string.status_requesting_code
            phase == "awaiting_code" -> R.string.status_waiting_code
            phase == "waiting_for_qr" || phase == "awaiting_qr" -> R.string.status_pairing
            phase == "reconnecting" -> R.string.status_reconnecting
            phase == "retry_exhausted" -> R.string.status_failed
            phase == "logged_out" -> R.string.status_expired
            phase == "error" -> R.string.wa_detail_error
            phase == "disconnected" -> R.string.status_offline
            phase == "idle" -> R.string.status_stopped
            phase in listOf("starting", "linking") -> R.string.notif_starting
            snap.running -> R.string.notif_starting
            else -> R.string.status_stopped
        }

        val statusText = localizedString(statusLabel)
        val nowMs = SystemClock.elapsedRealtime()
        if (!NotificationRefreshPolicy.shouldPost(
                lastText = lastNotificationText,
                newText = statusText,
                lastPostedAtMs = lastNotificationPostedAtMs,
                nowMs = nowMs,
                force = force,
            )
        ) {
            return
        }

        val manager = getSystemService(NotificationManager::class.java)
        manager.notify(NOTIFICATION_ID, buildNotification(statusText))
        lastNotificationText = statusText
        lastNotificationPostedAtMs = nowMs
    }

    private fun buildNotification(statusText: String): Notification {
        val openIntent = PendingIntent.getActivity(
            this,
            1,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val panelIntent = PendingIntent.getActivity(
            this,
            2,
            Intent(this, MainActivity::class.java).apply {
                flags = Intent.FLAG_ACTIVITY_SINGLE_TOP or Intent.FLAG_ACTIVITY_CLEAR_TOP
                putExtra(MainActivity.EXTRA_OPEN_PANEL, true)
            },
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val stopIntent = PendingIntent.getService(
            this,
            3,
            Intent(this, LevixHostService::class.java).setAction(ACTION_STOP),
            PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE,
        )
        val largeIcon = getLevixLargeIcon()

        val builder = NotificationCompat.Builder(this, CHANNEL_ID)
            .setSmallIcon(R.drawable.ic_stat_host)
            .setContentTitle(statusText)
            .setOngoing(true)
            .setOnlyAlertOnce(true)
            .setSilent(true)
            .setPriority(NotificationCompat.PRIORITY_LOW)
            .setColor(ContextCompat.getColor(this, R.color.levix_blue))
            .setCategory(NotificationCompat.CATEGORY_SERVICE)
            .setForegroundServiceBehavior(NotificationCompat.FOREGROUND_SERVICE_IMMEDIATE)
            .setContentIntent(openIntent)
            .addAction(0, localizedString(R.string.btn_open_panel), panelIntent)
            .addAction(0, localizedString(R.string.notif_stop), stopIntent)

        if (largeIcon != null) {
            builder.setLargeIcon(largeIcon)
        }

        return builder.build()
    }

    // reset is true only from onCreate and onConfigurationChanged, where
    // this check ran before Phase 03. Delete a channel whose importance
    // is above LOW, or that has sound or vibration, then recreate it.
    // The language hook passes false. createNotificationChannel then
    // only updates the name and description on an existing channel, so
    // the user's importance and sound stay. Deleting that channel while
    // the foreground service notification is posted can throw
    // SecurityException.
    private fun ensureChannel(reset: Boolean) {
        val manager = getSystemService(NotificationManager::class.java)

        if (reset) {
            val existingHost = manager.getNotificationChannel(CHANNEL_ID)
            if (existingHost != null && (existingHost.importance > NotificationManager.IMPORTANCE_LOW || existingHost.sound != null || existingHost.shouldVibrate())) {
                manager.deleteNotificationChannel(CHANNEL_ID)
            }
            val existingAlert = manager.getNotificationChannel(CHANNEL_ALERT_ID)
            if (existingAlert != null && (existingAlert.importance > NotificationManager.IMPORTANCE_LOW || existingAlert.sound != null || existingAlert.shouldVibrate())) {
                manager.deleteNotificationChannel(CHANNEL_ALERT_ID)
            }
        }

        val channel = NotificationChannel(
            CHANNEL_ID,
            localizedString(R.string.notif_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = localizedString(R.string.notif_channel_description)
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        manager.createNotificationChannel(channel)
        val alertChannel = NotificationChannel(
            CHANNEL_ALERT_ID,
            localizedString(R.string.notif_alerts_channel_name),
            NotificationManager.IMPORTANCE_LOW,
        ).apply {
            description = localizedString(R.string.notif_alerts_channel_description)
            setShowBadge(false)
            setSound(null, null)
            enableVibration(false)
        }
        manager.createNotificationChannel(alertChannel)
    }

    companion object {
        const val ACTION_START = "net.leviro.levix.action.START"
        const val ACTION_STOP = "net.leviro.levix.action.STOP"

        private const val CHANNEL_ID = "levix-host"
        const val CHANNEL_ALERT_ID = "levix-alerts"
        private const val NOTIFICATION_ID = 1001
        const val NOTIFICATION_ALERT_ID = 1002
        private const val HEARTBEAT_MS = 30_000L
        private const val DATA_UNAVAILABLE_EXIT_CODE = 78
        private val NODE_RETRY_DELAYS_MS = longArrayOf(5_000L, 10_000L, 15_000L, 20_000L, 25_000L)
        private const val WAKE_LOCK_TAG = "net.leviro.levix:host"

        fun start(context: Context) {
            val intent = Intent(context, LevixHostService::class.java).setAction(ACTION_START)
            ContextCompat.startForegroundService(context, intent)
        }

        fun stop(context: Context) {
            val intent = Intent(context, LevixHostService::class.java).setAction(ACTION_STOP)
            context.startService(intent)
        }
    }
}

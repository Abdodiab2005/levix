package net.leviro.levix

import android.content.Context
import java.io.File
import java.util.concurrent.CopyOnWriteArrayList

/**
 * In-process host snapshot. The Activity reads this; the service writes it.
 */
object HostState {
    data class Snapshot(
        val running: Boolean = false,
        val lastHeartbeatMs: Long = 0L,
        val heartbeatCount: Long = 0L,
        val startedAtMs: Long = 0L,
        val nodeAlive: Boolean = false,
        val nodeVersion: String? = null,
        val nodePlatform: String? = null,
        val nodeArch: String? = null,
        val nodeLine: String? = null,
        val nodeError: String? = null,
        val sqliteOk: Boolean = false,
        val tlsOk: Boolean = false,
        val databaseReady: Boolean = false,
        val commandsLoaded: Int? = null,
        val panelUrl: String? = null,
        val levixReady: Boolean = false,
        val whatsAppState: String? = null,
        val whatsAppCode: Int? = null,
        val whatsAppReason: String? = null,
        val whatsAppStage: String? = null,
        val whatsAppPairingMethod: String? = null,
        val whatsAppSinceMs: Long = 0L,
    )

    @Volatile
    var snapshot: Snapshot = Snapshot()
        private set

    private val listeners = CopyOnWriteArrayList<(Snapshot) -> Unit>()

    /** Mutable Levix data (`levix.db`, logs, memory). Code lives in filesDir/app. */
    fun dataDir(context: Context): File = LevixAppBundle.dataDir(context)

    fun listen(listener: (Snapshot) -> Unit): () -> Unit {
        listeners.add(listener)
        listener(snapshot)
        return { listeners.remove(listener) }
    }

    @Synchronized
    fun markStarted() {
        val now = System.currentTimeMillis()
        publish(
            Snapshot(
                running = true,
                lastHeartbeatMs = 0L,
                heartbeatCount = 0L,
                startedAtMs = now,
            ),
        )
    }

    @Synchronized
    fun heartbeat() {
        val current = snapshot
        if (!current.running) return
        publish(
            current.copy(
                lastHeartbeatMs = System.currentTimeMillis(),
                heartbeatCount = current.heartbeatCount + 1L,
            ),
        )
    }

    @Synchronized
    fun markStopped() {
        publish(Snapshot())
    }

    @Synchronized
    fun markNodeStarting() {
        if (!snapshot.running) return
        publish(
            snapshot.copy(
                nodeAlive = false, nodeError = null, nodeLine = "starting",
                levixReady = false, panelUrl = null,
                whatsAppState = null, whatsAppCode = null, whatsAppReason = null,
                whatsAppStage = null, whatsAppPairingMethod = null, whatsAppSinceMs = 0L,
            ),
        )
    }

    @Synchronized
    fun markNodeAlive() {
        if (!snapshot.running) return
        publish(snapshot.copy(nodeAlive = true, nodeError = null))
    }

    @Synchronized
    fun markNodeStopped() {
        if (!snapshot.running) return
        publish(
            snapshot.copy(
                nodeAlive = false,
                levixReady = false,
                panelUrl = null,
                whatsAppState = null,
                whatsAppCode = null,
                whatsAppReason = null,
                whatsAppStage = null,
                whatsAppPairingMethod = null,
                whatsAppSinceMs = 0L,
                nodeLine = null,
                nodeError = null,
            ),
        )
    }

    @Synchronized
    fun markNodeError(message: String) {
        if (!snapshot.running) return
        publish(
            snapshot.copy(
                nodeAlive = false, nodeError = message, levixReady = false, panelUrl = null,
                whatsAppState = null, whatsAppCode = null, whatsAppReason = null,
                whatsAppStage = null, whatsAppPairingMethod = null, whatsAppSinceMs = 0L,
            ),
        )
    }

    @Synchronized
    fun setNodeVersion(version: String) {
        if (!snapshot.running) return
        publish(snapshot.copy(nodeVersion = version, nodeAlive = true, nodeError = null))
    }

    @Synchronized
    fun setNodePlatform(platform: String) {
        if (!snapshot.running) return
        publish(snapshot.copy(nodePlatform = platform))
    }

    @Synchronized
    fun setNodeArch(arch: String) {
        if (!snapshot.running) return
        publish(snapshot.copy(nodeArch = arch))
    }

    @Synchronized
    fun setNodeLine(line: String) {
        if (!snapshot.running) return
        publish(snapshot.copy(nodeLine = line.take(200)))
    }

    @Synchronized
    fun markSqliteOk() {
        if (!snapshot.running) return
        publish(snapshot.copy(sqliteOk = true, nodeAlive = true, nodeError = null))
    }

    @Synchronized
    fun markTlsOk() {
        if (!snapshot.running) return
        publish(snapshot.copy(tlsOk = true, nodeAlive = true))
    }

    @Synchronized
    fun markDatabaseReady() {
        if (!snapshot.running) return
        publish(snapshot.copy(databaseReady = true, nodeAlive = true))
    }

    @Synchronized
    fun markCommandsLoaded(count: Int?) {
        if (!snapshot.running) return
        publish(snapshot.copy(commandsLoaded = count, nodeAlive = true))
    }

    @Synchronized
    fun markPanelListening(url: String) {
        if (!snapshot.running) return
        publish(snapshot.copy(panelUrl = url, nodeAlive = true))
    }

    @Synchronized
    fun markLevixReady() {
        if (!snapshot.running) return
        publish(snapshot.copy(levixReady = true, nodeAlive = true, nodeError = null))
    }

    @Synchronized
    fun setWhatsAppStatus(
        state: String?,
        code: Int?,
        reason: String?,
        stage: String? = null,
        pairingMethod: String? = null,
    ) {
        val current = snapshot
        if (!current.running) return
        // "Since" tracks the state value, not the last message: a retry that
        // repeats the same state must not reset the clock, and a stage change
        // inside one state (requesting_code to awaiting_code) keeps the timer.
        val sinceMs =
            if (state != current.whatsAppState) System.currentTimeMillis()
            else current.whatsAppSinceMs
        publish(
            current.copy(
                whatsAppState = state,
                whatsAppCode = code,
                whatsAppReason = reason,
                // An empty token is absent, never an empty string.
                whatsAppStage = stage?.takeIf { it.isNotBlank() },
                whatsAppPairingMethod = pairingMethod?.takeIf { it.isNotBlank() },
                whatsAppSinceMs = sinceMs,
            ),
        )
    }

    private fun publish(next: Snapshot) {
        snapshot = next
        listeners.forEach { listener -> listener(next) }
    }
}

package net.leviro.levix

/**
 * Pure decision for whether the foreground host notification needs to be
 * posted again.
 *
 * The host heartbeat runs every 30 s, so calling NotificationManager.notify()
 * on every beat spams NotificationManagerService when nothing changed. Posting
 * on text changes plus a 10-minute safety refresh bounds the time a swiped or
 * OEM-dropped foreground notification stays absent while cutting steady-state
 * posts from 120/h to at most 6/h.
 */
object NotificationRefreshPolicy {
    const val SAFETY_REFRESH_MS: Long = 600_000L

    fun shouldPost(
        lastText: String?,
        newText: String,
        lastPostedAtMs: Long?,
        nowMs: Long,
        force: Boolean = false,
    ): Boolean {
        if (force) return true
        if (lastText == null || lastPostedAtMs == null) return true
        if (lastText != newText) return true
        return nowMs - lastPostedAtMs > SAFETY_REFRESH_MS
    }
}

package net.leviro.levix

/** When the app asks for a fingerprint again. */
object AppLockPolicy {
    /**
     * Short trips out do not lock: a file picker, a permission screen or a
     * share sheet comes back within this time.
     */
    const val GRACE_MS = 30_000L

    /** [leftAt] is null until the app has been in the background once. */
    fun locksOnReturn(leftAt: Long?, now: Long): Boolean =
        leftAt != null && now - leftAt > GRACE_MS
}

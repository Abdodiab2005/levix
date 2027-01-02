package net.leviro.levix

import android.content.Intent

/** Whether a system broadcast starts the host again. A previous Stop always wins. */
object StartPolicy {
    // Xiaomi / some OEMs fire this instead of (or as well as) BOOT_COMPLETED.
    private const val ACTION_QUICKBOOT = "android.intent.action.QUICKBOOT_POWERON"

    fun handles(action: String?): Boolean = action == Intent.ACTION_BOOT_COMPLETED ||
        action == ACTION_QUICKBOOT || action == Intent.ACTION_MY_PACKAGE_REPLACED

    fun shouldStart(
        action: String?,
        wantedRunning: Boolean,
        afterRestart: Boolean,
        afterUpdate: Boolean,
    ): Boolean = wantedRunning && handles(action) &&
        if (action == Intent.ACTION_MY_PACKAGE_REPLACED) afterUpdate else afterRestart
}

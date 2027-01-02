package net.leviro.levix

import android.content.Context

/**
 * Durable host intent. Boot and process-death recovery read this: Start
 * means we should come back; Stop means we must not.
 */
object HostPrefs {
    private const val PREFS = "levix_host"
    private const val KEY_WANTED = "wanted_running"
    private const val KEY_AFTER_RESTART = "start_after_restart"
    private const val KEY_AFTER_UPDATE = "start_after_update"

    fun wantedRunning(context: Context): Boolean {
        return prefs(context).getBoolean(KEY_WANTED, false)
    }

    fun setWantedRunning(context: Context, wanted: Boolean) {
        prefs(context).edit().putBoolean(KEY_WANTED, wanted).apply()
    }

    fun startAfterRestart(context: Context): Boolean =
        prefs(context).getBoolean(KEY_AFTER_RESTART, true)

    fun setStartAfterRestart(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_AFTER_RESTART, enabled).apply()
    }

    fun startAfterUpdate(context: Context): Boolean =
        prefs(context).getBoolean(KEY_AFTER_UPDATE, true)

    fun setStartAfterUpdate(context: Context, enabled: Boolean) {
        prefs(context).edit().putBoolean(KEY_AFTER_UPDATE, enabled).apply()
    }

    private fun prefs(context: Context) =
        context.applicationContext.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
}

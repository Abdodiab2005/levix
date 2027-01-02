package net.leviro.levix

import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent

/**
 * Restarts the host after a reboot or an app update, only if the user had left
 * it running and the matching start option is on. [StartPolicy] decides.
 */
class BootReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent?) {
        val action = intent?.action ?: return
        if (!StartPolicy.handles(action)) return
        val source = if (action == Intent.ACTION_MY_PACKAGE_REPLACED) "update" else "boot"
        HostLog.init(context)
        val wanted = HostPrefs.wantedRunning(context)
        if (!StartPolicy.shouldStart(
                action,
                wanted,
                HostPrefs.startAfterRestart(context),
                HostPrefs.startAfterUpdate(context),
            )
        ) {
            HostLog.event(
                "$source: skip, " +
                    if (wanted) "start option is off" else "user had stopped the host",
            )
            return
        }
        HostLog.event("$source: starting host")
        try {
            LevixHostService.start(context)
        } catch (error: IllegalStateException) {
            // QUICKBOOT_POWERON is not a protected broadcast: any installed app
            // can send it. Android 12+ refuses a foreground-service start from
            // a broadcast it does not exempt, and an uncaught refusal here would
            // crash the process that runs the bot.
            HostLog.event("$source: start refused (${error.javaClass.simpleName})")
        }
    }
}

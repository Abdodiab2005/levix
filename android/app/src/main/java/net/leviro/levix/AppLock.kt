package net.leviro.levix

import android.app.Activity
import android.app.Application
import android.app.Application.ActivityLifecycleCallbacks
import android.app.KeyguardManager
import android.content.Context
import android.content.Intent
import android.hardware.biometrics.BiometricManager
import android.os.Bundle
import android.os.SystemClock

/**
 * The optional lock over the whole app. It asks on a cold start and after the
 * app has been away longer than [AppLockPolicy.GRACE_MS]. The phone's own
 * screen lock is always accepted, so a failing sensor never locks anyone out.
 */
object AppLock : ActivityLifecycleCallbacks {
    private const val STORE = "app_lock"
    private const val ENABLED = "enabled"

    private var locked = true
    private var started = 0
    private var leftAt: Long? = null

    fun register(app: Application) = app.registerActivityLifecycleCallbacks(this)

    fun enabled(context: Context): Boolean =
        context.getSharedPreferences(STORE, Context.MODE_PRIVATE).getBoolean(ENABLED, false)

    /** Turning it on happens right after a successful unlock, so nothing locks now. */
    fun setEnabled(context: Context, enabled: Boolean) {
        context.getSharedPreferences(STORE, Context.MODE_PRIVATE)
            .edit().putBoolean(ENABLED, enabled).apply()
        locked = false
    }

    /** False when the phone has no screen lock or fingerprint to ask for. */
    fun available(context: Context): Boolean {
        if (context.getSystemService(KeyguardManager::class.java)?.isDeviceSecure == true) return true
        @Suppress("DEPRECATION")
        return context.getSystemService(BiometricManager::class.java)?.canAuthenticate() ==
            BiometricManager.BIOMETRIC_SUCCESS
    }

    fun unlock() {
        locked = false
    }

    override fun onActivityStarted(activity: Activity) {
        if (started++ == 0 && AppLockPolicy.locksOnReturn(leftAt, SystemClock.elapsedRealtime())) {
            locked = true
        }
        if (!locked || activity is LockActivity || !enabled(activity)) return
        // A phone whose screen lock was removed cannot answer the prompt.
        if (!available(activity)) {
            setEnabled(activity, false)
            return
        }
        activity.startActivity(Intent(activity, LockActivity::class.java))
    }

    override fun onActivityStopped(activity: Activity) {
        if (--started == 0 && !activity.isChangingConfigurations) {
            leftAt = SystemClock.elapsedRealtime()
        }
    }

    override fun onActivityCreated(activity: Activity, state: Bundle?) = Unit
    override fun onActivityResumed(activity: Activity) = Unit
    override fun onActivityPaused(activity: Activity) = Unit
    override fun onActivitySaveInstanceState(activity: Activity, state: Bundle) = Unit
    override fun onActivityDestroyed(activity: Activity) = Unit
}

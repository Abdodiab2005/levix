package net.leviro.levix

import android.hardware.biometrics.BiometricManager.Authenticators
import android.hardware.biometrics.BiometricPrompt
import android.os.Build
import android.os.Bundle
import android.os.CancellationSignal
import android.view.View
import android.view.ViewGroup
import androidx.activity.addCallback
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.view.updatePadding
import net.leviro.levix.ui.Motion

/**
 * Asks the person to prove who they are, then closes. It is also the test run
 * before the lock is turned on: [EXTRA_ENABLE] turns it on after a success.
 */
class LockActivity : AppCompatActivity() {
    private var prompting: CancellationSignal? = null
    private val enabling by lazy { intent.getBooleanExtra(EXTRA_ENABLE, false) }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SystemBars.applyEdgeToEdge(window)
        setContentView(R.layout.activity_lock)
        val content = findViewById<ViewGroup>(R.id.lockContent)
        val gutter = resources.getDimensionPixelSize(R.dimen.space_8)
        ViewCompat.setOnApplyWindowInsetsListener(content) { view, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            view.updatePadding(
                gutter + insets.left, gutter + insets.top,
                gutter + insets.right, gutter + insets.bottom,
            )
            windowInsets
        }
        findViewById<View>(R.id.lockFingerprint).setOnClickListener { prompt() }
        findViewById<View>(R.id.lockUseDevice).setOnClickListener { prompt() }
        // Back never skips the lock. While enabling it only cancels the change.
        onBackPressedDispatcher.addCallback(this) {
            if (enabling) finish() else moveTaskToBack(true)
        }
        Motion.riseIn(content)
        if (savedInstanceState == null) prompt()
    }

    override fun onStop() {
        super.onStop()
        if (isFinishing) prompting?.cancel()
    }

    private fun prompt() {
        if (prompting != null) return
        val cancel = CancellationSignal()
        prompting = cancel
        val builder = BiometricPrompt.Builder(this)
            .setTitle(getString(R.string.lock_title))
            .setSubtitle(getString(R.string.lock_subtitle))
        if (Build.VERSION.SDK_INT >= 30) {
            builder.setAllowedAuthenticators(
                Authenticators.BIOMETRIC_WEAK or Authenticators.DEVICE_CREDENTIAL,
            )
        } else {
            @Suppress("DEPRECATION")
            builder.setDeviceCredentialAllowed(true)
        }
        builder.build().authenticate(
            cancel,
            mainExecutor,
            object : BiometricPrompt.AuthenticationCallback() {
                override fun onAuthenticationSucceeded(result: BiometricPrompt.AuthenticationResult) {
                    prompting = null
                    if (enabling) AppLock.setEnabled(this@LockActivity, true) else AppLock.unlock()
                    finish()
                }

                override fun onAuthenticationError(errorCode: Int, errString: CharSequence) {
                    prompting = null
                }
            },
        )
    }

    companion object {
        const val EXTRA_ENABLE = "enable_app_lock"
    }
}

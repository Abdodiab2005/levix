package net.leviro.levix

import android.content.Intent
import android.os.Bundle
import android.view.View
import androidx.appcompat.app.AppCompatActivity
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import net.leviro.levix.ui.LevixHeader
import net.leviro.levix.ui.ListRow
import net.leviro.levix.ui.Motion
import net.leviro.levix.ui.ScreenControls

/** Native host settings: sign-in, auto-start, motion, language, theme and battery. */
class SettingsActivity : AppCompatActivity() {
    private lateinit var rowFingerprint: ListRow
    private lateinit var rowAppLock: ListRow
    private lateinit var rowStartRestart: ListRow
    private lateinit var rowStartUpdate: ListRow
    private lateinit var rowAnimations: ListRow
    private lateinit var rowLanguage: ListRow
    private lateinit var rowTheme: ListRow
    private lateinit var rowBattery: ListRow

    private var enrollingFingerprint = false

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SystemBars.applyEdgeToEdge(window)
        setContentView(R.layout.activity_settings)

        val header = findViewById<LevixHeader>(R.id.settingsHeader)
        val scroll = findViewById<View>(R.id.settingsScroll)
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.settingsRoot)) { _, windowInsets ->
            val insets = windowInsets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            header.applySystemInsets(insets.left, insets.top, insets.right)
            scroll.setPadding(insets.left, 0, insets.right, insets.bottom)
            windowInsets
        }
        header.addAction(R.drawable.ic_media_back, R.string.media_back) { finish() }

        rowFingerprint = findViewById(R.id.rowFingerprint)
        rowAppLock = findViewById(R.id.rowAppLock)
        rowStartRestart = findViewById(R.id.rowStartRestart)
        rowStartUpdate = findViewById(R.id.rowStartUpdate)
        rowAnimations = findViewById(R.id.rowAnimations)
        rowLanguage = findViewById(R.id.rowLanguage)
        rowTheme = findViewById(R.id.rowTheme)
        rowBattery = findViewById(R.id.rowSettingsBattery)

        rowFingerprint.onToggle { enabled -> onFingerprintToggled(enabled) }
        rowAppLock.onToggle { enabled -> onAppLockToggled(enabled) }
        rowStartRestart.onToggle { HostPrefs.setStartAfterRestart(this, it) }
        rowStartUpdate.onToggle { HostPrefs.setStartAfterUpdate(this, it) }
        rowAnimations.onToggle { UiPrefs.setAnimations(this, it) }
        rowLanguage.onRowClick { ScreenControls.showLanguagePicker(this) }
        rowTheme.onRowClick {
            val next = if (UiPrefs.theme(this) == "dark") "light" else "dark"
            UiPrefs.set(this, UiPrefs.language(this), next, "theme")
        }

        if (savedInstanceState == null) {
            Motion.riseIn(findViewById(R.id.settingsContent))
        }
    }

    override fun onResume() {
        super.onResume()
        if (!enrollingFingerprint) syncFingerprint()
        syncAppLock()
        rowStartRestart.checked = HostPrefs.startAfterRestart(this)
        rowStartUpdate.checked = HostPrefs.startAfterUpdate(this)
        rowAnimations.checked = UiPrefs.animations(this)
        rowLanguage.setSubtitle(ScreenControls.languageName(this, UiPrefs.language(this)))
        val dark = UiPrefs.theme(this) == "dark"
        rowTheme.setIcon(if (dark) R.drawable.ic_moon else R.drawable.ic_sun)
        rowTheme.setSubtitle(if (dark) R.string.settings_theme_dark else R.string.settings_theme_light)
        ScreenControls.bindBatteryRow(rowBattery)
    }

    /** On needs one successful unlock first. Off takes effect at once. */
    private fun onAppLockToggled(enabled: Boolean) {
        if (enabled) {
            rowAppLock.checked = false
            startActivity(
                Intent(this, LockActivity::class.java).putExtra(LockActivity.EXTRA_ENABLE, true),
            )
        } else {
            AppLock.setEnabled(this, false)
        }
    }

    private fun syncAppLock() {
        val available = AppLock.available(this)
        rowAppLock.isEnabled = available
        rowAppLock.checked = available && AppLock.enabled(this)
        rowAppLock.setSubtitle(
            if (available) R.string.settings_applock_sub else R.string.settings_applock_unavailable,
        )
    }

    private fun onFingerprintToggled(enabled: Boolean) {
        if (!enabled) {
            PanelSignIn.disable(this)
            syncFingerprint()
            return
        }
        enrollingFingerprint = true
        rowFingerprint.isEnabled = false
        PanelSignIn.enable(this) {
            enrollingFingerprint = false
            if (!isFinishing && !isDestroyed) syncFingerprint()
        }
    }

    private fun syncFingerprint() {
        when (PanelSignIn.state(this)) {
            PanelSignIn.State.ON -> {
                rowFingerprint.isEnabled = true
                rowFingerprint.checked = true
                rowFingerprint.setSubtitle(R.string.settings_fingerprint_sub)
            }
            PanelSignIn.State.OFF -> {
                rowFingerprint.isEnabled = true
                rowFingerprint.checked = false
                rowFingerprint.setSubtitle(R.string.settings_fingerprint_sub)
            }
            PanelSignIn.State.UNAVAILABLE -> {
                rowFingerprint.isEnabled = false
                rowFingerprint.checked = false
                rowFingerprint.setSubtitle(R.string.settings_fingerprint_unavailable)
            }
        }
    }
}

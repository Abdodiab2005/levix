package net.leviro.levix

import android.content.res.Configuration
import android.view.Window
import androidx.core.view.WindowCompat

/**
 * Edge-to-edge for every host window, on Android 10 (API 29) and later.
 *
 * Android 15+ (target SDK 35+) always draws the window behind the system bars.
 * This applies the same layout on API 29 to 34, so every version needs the
 * same inset handling in the screens.
 *
 * - The window stops fitting itself to the system bars here; each screen pads
 *   its root from WindowInsetsCompat (systemBars, displayCutout and, for
 *   screens with text input, ime).
 * - Transparent bars, no status bar scrim and the cutout mode come from
 *   Theme.Levix.Base. Android ignores those theme values from API 35, where
 *   transparent bars and the ALWAYS cutout mode are the platform default.
 * - Bar icons follow the configuration's night mode, which UiPrefs drives.
 *
 * androidx.activity's enableEdgeToEdge() and WindowCompat.enableEdgeToEdge()
 * set the same state through Window.setStatusBarColor,
 * Window.setNavigationBarColor and LAYOUT_IN_DISPLAY_CUTOUT_MODE_SHORT_EDGES,
 * which API 35 deprecates. This helper reaches it without them.
 */
object SystemBars {
    fun applyEdgeToEdge(window: Window) {
        WindowCompat.setDecorFitsSystemWindows(window, false)
        val night = (window.context.resources.configuration.uiMode and
            Configuration.UI_MODE_NIGHT_MASK) == Configuration.UI_MODE_NIGHT_YES
        WindowCompat.getInsetsController(window, window.decorView).run {
            isAppearanceLightStatusBars = !night
            isAppearanceLightNavigationBars = !night
        }
    }
}

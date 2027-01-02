package net.leviro.levix.ui

import android.animation.ValueAnimator
import android.content.Context
import android.view.View
import android.view.ViewGroup
import android.view.animation.DecelerateInterpolator
import net.leviro.levix.UiPrefs

/** Every animation in the native screens asks here first. */
object Motion {
    private const val RISE_MS = 450L
    private const val STAGGER_MS = 50L

    /** False when the app switch is off or Android's animator scale is 0. */
    fun enabled(context: Context): Boolean =
        UiPrefs.animations(context) && ValueAnimator.areAnimatorsEnabled()

    /** Visible children of [group] fade and rise one after another. */
    fun riseIn(group: ViewGroup) {
        if (!enabled(group.context)) return
        val rise = 14 * group.resources.displayMetrics.density
        var delay = 0L
        for (index in 0 until group.childCount) {
            val child = group.getChildAt(index)
            if (child.visibility != View.VISIBLE) continue
            child.animate().cancel()
            child.alpha = 0f
            child.translationY = rise
            child.animate()
                .alpha(1f)
                .translationY(0f)
                .setStartDelay(delay)
                .setDuration(RISE_MS)
                .setInterpolator(DecelerateInterpolator())
                .start()
            delay += STAGGER_MS
        }
    }
}

package net.leviro.levix.ui

import android.animation.ValueAnimator
import android.content.Context
import android.graphics.Canvas
import android.graphics.Paint
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.View
import android.view.animation.LinearInterpolator
import android.widget.Button
import android.widget.FrameLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.core.view.AccessibilityDelegateCompat
import androidx.core.view.ViewCompat
import androidx.core.view.accessibility.AccessibilityNodeInfoCompat
import net.leviro.levix.R

/**
 * The start and stop circle. Starting draws a turning arc and running sends two
 * rings outwards. It animates only while visible and while Motion allows it.
 */
class PowerButton @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : FrameLayout(context, attrs) {
    enum class State { OFF, STARTING, RUNNING }

    private val circle: View
    private val label: TextView
    private val density = resources.displayMetrics.density
    private val radius = resources.getDimension(R.dimen.power_circle) / 2
    private val paint = Paint(Paint.ANTI_ALIAS_FLAG).apply { style = Paint.Style.STROKE }
    private var progress = 0f
    private var animator: ValueAnimator? = null
    private var shown = false

    var state: State = State.OFF
        set(value) {
            if (field == value) return
            field = value
            circle.setBackgroundResource(
                if (value == State.RUNNING) R.drawable.bg_power_running
                else R.drawable.bg_btn_start_circle,
            )
            restart()
        }

    init {
        setWillNotDraw(false)
        LayoutInflater.from(context).inflate(R.layout.view_power_button, this, true)
        circle = findViewById(R.id.powerCircle)
        label = findViewById(R.id.powerLabel)
        ViewCompat.setAccessibilityDelegate(circle, object : AccessibilityDelegateCompat() {
            override fun onInitializeAccessibilityNodeInfo(
                host: View,
                info: AccessibilityNodeInfoCompat,
            ) {
                super.onInitializeAccessibilityNodeInfo(host, info)
                info.className = Button::class.java.name
            }
        })
    }

    fun setLabel(
        text: CharSequence,
        description: CharSequence = text,
        stateDescription: CharSequence? = null,
    ) {
        label.text = text
        circle.contentDescription = description
        ViewCompat.setStateDescription(circle, stateDescription)
    }

    fun onPower(listener: () -> Unit) {
        circle.setOnClickListener { listener() }
    }

    override fun setEnabled(enabled: Boolean) {
        super.setEnabled(enabled)
        circle.isEnabled = enabled
        circle.alpha = if (enabled) 1f else DISABLED_ALPHA
    }

    override fun onDraw(canvas: Canvas) {
        super.onDraw(canvas)
        val x = width / 2f
        val y = height / 2f
        when (state) {
            State.RUNNING -> if (animator != null) {
                paint.color = ContextCompat.getColor(context, R.color.levix_ok)
                paint.strokeWidth = 2 * density
                drawRing(canvas, x, y, progress)
                drawRing(canvas, x, y, (progress + 0.5f) % 1f)
            }
            State.STARTING -> {
                paint.color = ContextCompat.getColor(context, R.color.levix_primary_bright)
                paint.strokeWidth = 3 * density
                paint.alpha = 255
                val arc = radius + 7 * density
                canvas.drawArc(x - arc, y - arc, x + arc, y + arc, progress * 360f, 90f, false, paint)
            }
            State.OFF -> Unit
        }
    }

    private fun drawRing(canvas: Canvas, x: Float, y: Float, at: Float) {
        paint.alpha = (140 * (1f - at)).toInt()
        canvas.drawCircle(x, y, radius + (width / 2f - radius - paint.strokeWidth) * at, paint)
    }

    override fun onVisibilityAggregated(isVisible: Boolean) {
        super.onVisibilityAggregated(isVisible)
        shown = isVisible
        restart()
    }

    override fun onDetachedFromWindow() {
        shown = false
        restart()
        super.onDetachedFromWindow()
    }

    private fun restart() {
        animator?.cancel()
        animator = null
        if (shown && state != State.OFF && Motion.enabled(context)) {
            animator = ValueAnimator.ofFloat(0f, 1f).apply {
                duration = if (state == State.STARTING) 900L else 1800L
                repeatCount = ValueAnimator.INFINITE
                interpolator = LinearInterpolator()
                addUpdateListener {
                    progress = it.animatedValue as Float
                    invalidate()
                }
                start()
            }
        }
        invalidate()
    }

    private companion object {
        const val DISABLED_ALPHA = 0.7f
    }
}

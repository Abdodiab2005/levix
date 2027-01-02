package net.leviro.levix.ui

import android.content.Context
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.core.content.ContextCompat
import androidx.core.content.withStyledAttributes
import androidx.core.view.isVisible
import com.google.android.material.materialswitch.MaterialSwitch
import net.leviro.levix.R

/**
 * The one list row: icon, title, subtitle, then a badge, a chevron or a switch.
 * Status rows on Home and setting rows in Settings are both this view.
 */
class ListRow @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : LinearLayout(context, attrs) {
    enum class Tone(@DrawableRes val background: Int, @ColorRes val text: Int) {
        OK(R.drawable.bg_badge_ok, R.color.levix_ok),
        WARN(R.drawable.bg_badge_warn, R.color.levix_warn),
        DANGER(R.drawable.bg_badge_danger, R.color.levix_danger),
        NEUTRAL(R.drawable.bg_badge_subtle, R.color.levix_text_muted),
    }

    private val subtitle: TextView
    private val badge: TextView
    private val toggle: MaterialSwitch
    private var onToggle: ((Boolean) -> Unit)? = null

    init {
        orientation = HORIZONTAL
        gravity = android.view.Gravity.CENTER_VERTICAL
        minimumHeight = resources.getDimensionPixelSize(R.dimen.row_min)
        setBackgroundResource(R.drawable.bg_row)
        val vertical = resources.getDimensionPixelSize(R.dimen.space_3)
        setPadding(0, vertical, 0, vertical)
        isFocusable = true
        LayoutInflater.from(context).inflate(R.layout.view_list_row, this, true)
        subtitle = findViewById(R.id.rowSubtitle)
        badge = findViewById(R.id.rowBadge)
        toggle = findViewById(R.id.rowSwitch)
        context.withStyledAttributes(attrs, R.styleable.ListRow) {
            val icon = findViewById<ImageView>(R.id.rowIcon)
            val drawable = getResourceId(R.styleable.ListRow_rowIcon, 0)
            icon.isVisible = drawable != 0
            if (drawable != 0) icon.setImageResource(drawable)
            findViewById<TextView>(R.id.rowTitle).text = getText(R.styleable.ListRow_rowTitle)
            setSubtitle(getText(R.styleable.ListRow_rowSubtitle))
            val end = getInt(R.styleable.ListRow_rowEnd, END_CHEVRON)
            findViewById<View>(R.id.rowChevron).isVisible = end == END_CHEVRON
            toggle.isVisible = end == END_SWITCH
        }
        if (toggle.isVisible) setOnClickListener { setChecked(!toggle.isChecked, byUser = true) }
    }

    fun setSubtitle(text: CharSequence?) {
        subtitle.text = text
        subtitle.isVisible = !text.isNullOrEmpty()
    }

    fun setBadge(text: CharSequence?, tone: Tone = Tone.NEUTRAL) {
        badge.isVisible = !text.isNullOrEmpty()
        badge.text = text
        badge.setBackgroundResource(tone.background)
        badge.setTextColor(ContextCompat.getColor(context, tone.text))
    }

    var checked: Boolean
        get() = toggle.isChecked
        set(value) = setChecked(value, byUser = false)

    /** Called only for a tap, never when a screen loads the saved value. */
    fun onToggle(listener: (Boolean) -> Unit) {
        onToggle = listener
    }

    private fun setChecked(value: Boolean, byUser: Boolean) {
        toggle.isChecked = value
        if (byUser) onToggle?.invoke(value)
    }

    override fun setEnabled(enabled: Boolean) {
        super.setEnabled(enabled)
        toggle.isEnabled = enabled
        alpha = if (enabled) 1f else DISABLED_ALPHA
    }

    override fun getAccessibilityClassName(): CharSequence =
        if (toggle.isVisible) android.widget.Switch::class.java.name
        else android.widget.Button::class.java.name

    override fun onInitializeAccessibilityNodeInfo(info: AccessibilityNodeInfo) {
        super.onInitializeAccessibilityNodeInfo(info)
        info.isCheckable = toggle.isVisible
        info.isChecked = toggle.isVisible && toggle.isChecked
    }

    private companion object {
        const val END_CHEVRON = 1
        const val END_SWITCH = 2
        const val DISABLED_ALPHA = 0.5f
    }
}

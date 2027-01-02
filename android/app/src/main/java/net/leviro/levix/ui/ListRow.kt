package net.leviro.levix.ui

import android.content.Context
import android.util.AttributeSet
import android.view.Gravity
import android.view.LayoutInflater
import android.view.View
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.ColorRes
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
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
        INFO(R.drawable.bg_badge_info, R.color.levix_info),
        NEUTRAL(R.drawable.bg_badge_subtle, R.color.levix_text_muted),
    }

    private val icon: ImageView
    private val subtitle: TextView
    private val badge: TextView
    private val chevron: View
    private val toggle: MaterialSwitch
    private var onToggle: ((Boolean) -> Unit)? = null

    init {
        orientation = HORIZONTAL
        gravity = Gravity.CENTER_VERTICAL
        minimumHeight = resources.getDimensionPixelSize(R.dimen.row_min)
        setBackgroundResource(R.drawable.bg_row)
        val vertical = resources.getDimensionPixelSize(R.dimen.space_3)
        setPadding(0, vertical, 0, vertical)
        LayoutInflater.from(context).inflate(R.layout.view_list_row, this, true)
        icon = findViewById(R.id.rowIcon)
        subtitle = findViewById(R.id.rowSubtitle)
        badge = findViewById(R.id.rowBadge)
        chevron = findViewById(R.id.rowChevron)
        toggle = findViewById(R.id.rowSwitch)
        context.withStyledAttributes(attrs, R.styleable.ListRow) {
            val drawable = getResourceId(R.styleable.ListRow_rowIcon, 0)
            icon.isVisible = drawable != 0
            if (drawable != 0) icon.setImageResource(drawable)
            findViewById<TextView>(R.id.rowTitle).text = getText(R.styleable.ListRow_rowTitle)
            setSubtitle(getText(R.styleable.ListRow_rowSubtitle))
            val end = getInt(R.styleable.ListRow_rowEnd, END_CHEVRON)
            chevron.isVisible = end == END_CHEVRON
            toggle.isVisible = end == END_SWITCH
        }
        if (toggle.isVisible) {
            isFocusable = true
            setOnClickListener { setChecked(!toggle.isChecked, byUser = true) }
        }
    }

    fun setIcon(@DrawableRes drawable: Int) {
        icon.isVisible = drawable != 0
        if (drawable != 0) icon.setImageResource(drawable)
    }

    fun setSubtitle(text: CharSequence?) {
        subtitle.text = text
        subtitle.isVisible = !text.isNullOrEmpty()
    }

    fun setSubtitle(@StringRes text: Int) = setSubtitle(context.getString(text))

    fun setBadge(text: CharSequence?, tone: Tone = Tone.NEUTRAL) {
        badge.isVisible = !text.isNullOrEmpty()
        badge.text = text
        badge.setBackgroundResource(tone.background)
        badge.setTextColor(ContextCompat.getColor(context, tone.text))
    }

    fun setBadge(@StringRes text: Int, tone: Tone = Tone.NEUTRAL) =
        setBadge(context.getString(text), tone)

    fun setShowChevron(show: Boolean) {
        chevron.isVisible = show && !toggle.isVisible
    }

    /** Wires or clears row taps, keeping clickability and TalkBack role in sync. */
    fun onRowClick(listener: (() -> Unit)?) {
        if (listener == null) {
            setOnClickListener(null)
            isClickable = false
            isFocusable = false
        } else {
            setOnClickListener { listener() }
            isClickable = true
            isFocusable = true
        }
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
        if (!Motion.enabled(context)) toggle.jumpDrawablesToCurrentState()
        if (byUser) onToggle?.invoke(value)
    }

    override fun setEnabled(enabled: Boolean) {
        super.setEnabled(enabled)
        toggle.isEnabled = enabled
        alpha = if (enabled) 1f else DISABLED_ALPHA
    }

    override fun getAccessibilityClassName(): CharSequence = when {
        toggle.isVisible -> android.widget.Switch::class.java.name
        isClickable -> android.widget.Button::class.java.name
        else -> super.getAccessibilityClassName()
    }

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

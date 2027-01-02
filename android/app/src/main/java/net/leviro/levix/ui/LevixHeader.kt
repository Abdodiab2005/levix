package net.leviro.levix.ui

import android.content.Context
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.View
import android.widget.ImageButton
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.content.withStyledAttributes
import net.leviro.levix.R

/**
 * The one screen header. Brand sits left and actions sit right in every
 * language, so switching between Arabic and English moves nothing. Put it
 * outside the scrolling content.
 */
class LevixHeader @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : LinearLayout(context, attrs) {
    private val actions: LinearLayout

    init {
        orientation = HORIZONTAL
        layoutDirection = View.LAYOUT_DIRECTION_LTR
        LayoutInflater.from(context).inflate(R.layout.view_levix_header, this, true)
        actions = findViewById(R.id.headerActions)
        context.withStyledAttributes(attrs, R.styleable.LevixHeader) {
            findViewById<TextView>(R.id.headerSubtitle).text =
                getText(R.styleable.LevixHeader_headerSubtitle)
                    ?: context.getText(R.string.brand_tagline)
        }
    }

    fun addAction(
        @DrawableRes icon: Int,
        @StringRes description: Int,
        onClick: (View) -> Unit,
    ): ImageButton {
        val button = LayoutInflater.from(context)
            .inflate(R.layout.view_header_action, actions, false) as ImageButton
        button.setImageResource(icon)
        button.contentDescription = context.getString(description)
        button.setOnClickListener(onClick)
        actions.addView(button)
        return button
    }
}

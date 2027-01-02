package net.leviro.levix.ui

import android.content.Context
import android.graphics.drawable.Animatable
import android.util.AttributeSet
import android.view.LayoutInflater
import android.view.View
import android.widget.ImageButton
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.annotation.DrawableRes
import androidx.annotation.StringRes
import androidx.core.content.withStyledAttributes
import androidx.core.view.ViewCompat
import net.leviro.levix.R

/**
 * The one screen header. Brand (or navigation button) sits left and actions sit
 * right in every language, so switching between Arabic and English moves
 * nothing. Put it outside the scrolling content.
 */
class LevixHeader @JvmOverloads constructor(
    context: Context,
    attrs: AttributeSet? = null,
) : LinearLayout(context, attrs) {
    private val navigationButton: ImageButton
    private val brandMark: ImageView
    private val textGroup: LinearLayout
    private val titleView: TextView
    private val subtitleView: TextView
    private val actions: LinearLayout
    private val horizontalPadding = resources.getDimensionPixelSize(R.dimen.screen_gutter)
    private val verticalPadding = resources.getDimensionPixelSize(R.dimen.space_3)

    init {
        orientation = HORIZONTAL
        layoutDirection = View.LAYOUT_DIRECTION_LTR
        setBackgroundResource(R.drawable.bg_header)
        setPadding(horizontalPadding, verticalPadding, horizontalPadding, verticalPadding)
        LayoutInflater.from(context).inflate(R.layout.view_levix_header, this, true)
        navigationButton = findViewById(R.id.headerNavigation)
        brandMark = findViewById(R.id.headerBrandMark)
        textGroup = findViewById(R.id.headerTextGroup)
        titleView = findViewById(R.id.headerTitle)
        subtitleView = findViewById(R.id.headerSubtitle)
        actions = findViewById(R.id.headerActions)
        context.withStyledAttributes(attrs, R.styleable.LevixHeader) {
            val customTitle = getText(R.styleable.LevixHeader_headerTitle)
            val customSubtitle = getText(R.styleable.LevixHeader_headerSubtitle)
            if (customTitle != null) {
                titleView.text = customTitle
                if (!customSubtitle.isNullOrBlank()) {
                    subtitleView.text = customSubtitle
                    subtitleView.visibility = View.VISIBLE
                } else {
                    subtitleView.visibility = View.GONE
                    ViewCompat.setAccessibilityHeading(titleView, true)
                }
            } else {
                titleView.setText(R.string.app_name)
                subtitleView.text = customSubtitle ?: context.getText(R.string.brand_tagline)
                subtitleView.visibility = View.VISIBLE
            }
        }
    }

    /** Adds system bar and cutout insets without compounding on re-dispatch. */
    fun applySystemInsets(left: Int, top: Int, right: Int) {
        setPadding(
            horizontalPadding + left,
            verticalPadding + top,
            horizontalPadding + right,
            verticalPadding,
        )
    }

    fun playBrandIntro() {
        if (!Motion.enabled(context)) return
        brandMark.setImageResource(R.drawable.avd_levix_idle)
        (brandMark.drawable as? Animatable)?.start()
    }

    /** Replaces the brand mark with a leading navigation button (always physical left). */
    fun setNavigationAction(
        @DrawableRes icon: Int,
        @StringRes description: Int,
        onClick: (View) -> Unit,
    ): ImageButton {
        brandMark.visibility = View.GONE
        navigationButton.visibility = View.VISIBLE
        navigationButton.setImageResource(icon)
        val label = context.getString(description)
        navigationButton.contentDescription = label
        navigationButton.tooltipText = label
        navigationButton.setOnClickListener(onClick)
        (textGroup.layoutParams as? MarginLayoutParams)?.let { lp ->
            lp.marginStart = resources.getDimensionPixelSize(R.dimen.space_1)
            textGroup.layoutParams = lp
        }
        return navigationButton
    }

    fun addAction(
        @DrawableRes icon: Int,
        @StringRes description: Int,
        onClick: (View) -> Unit,
    ): ImageButton {
        val button = LayoutInflater.from(context)
            .inflate(R.layout.view_header_action, actions, false) as ImageButton
        if (actions.childCount == 0) {
            (button.layoutParams as? MarginLayoutParams)?.let { lp ->
                lp.marginStart = 0
                button.layoutParams = lp
            }
        }
        button.setImageResource(icon)
        val label = context.getString(description)
        button.contentDescription = label
        button.tooltipText = label
        button.setOnClickListener(onClick)
        actions.addView(button)
        return button
    }
}

package net.leviro.levix.media

import android.content.ContentResolver
import android.content.Context
import android.graphics.Outline
import android.os.Build
import android.text.TextUtils
import android.text.format.DateFormat
import android.util.TypedValue
import android.view.Gravity
import android.view.View
import android.view.ViewGroup
import android.view.ViewOutlineProvider
import android.widget.FrameLayout
import android.widget.ImageView
import android.widget.LinearLayout
import android.widget.TextView
import androidx.core.content.ContextCompat
import androidx.recyclerview.widget.DiffUtil
import androidx.recyclerview.widget.ListAdapter
import androidx.recyclerview.widget.RecyclerView
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import net.leviro.levix.R

class MediaAdapter(
    private val context: Context,
    resolver: ContentResolver,
    private val scope: CoroutineScope,
    private val selection: SelectionState,
    private val onTap: (MediaItem) -> Unit,
    private val onLongPress: (MediaItem) -> Unit,
) : ListAdapter<MediaItem, MediaAdapter.Holder>(DIFF) {
    private val loader = MediaThumbnails(context, resolver)
    private val strokeInset = context.resources.getDimensionPixelSize(R.dimen.stroke_focus)

    init {
        setHasStableIds(true)
    }

    override fun getItemId(position: Int): Long = getItem(position).id.hashCode().toLong()

    fun notifySelectionChanged(id: String) {
        val position = currentList.indexOfFirst { it.id == id }
        if (position >= 0) notifyItemChanged(position, SELECTION_PAYLOAD)
    }

    fun notifyAllSelectionChanged() {
        if (itemCount > 0) notifyItemRangeChanged(0, itemCount, SELECTION_PAYLOAD)
    }

    class Holder(
        val root: LinearLayout,
        val picture: ImageView,
        val badge: ImageView,
        val label: TextView,
    ) : RecyclerView.ViewHolder(root) {
        var job: Job? = null
    }

    override fun onCreateViewHolder(parent: ViewGroup, viewType: Int): Holder {
        val res = parent.context.resources
        val cornerRadius = res.getDimensionPixelSize(R.dimen.radius_control)
        val space1 = res.getDimensionPixelSize(R.dimen.space_1)
        val space2 = res.getDimensionPixelSize(R.dimen.space_2)
        val root = LinearLayout(parent.context).apply {
            orientation = LinearLayout.VERTICAL
            setBackgroundResource(R.drawable.bg_card_media)
            // Keep the thumbnail inside the card's widest (selected) stroke.
            // Without this inset it paints over the border around the image.
            setPadding(strokeInset, strokeInset, strokeInset, strokeInset)
            clipToOutline = true
            isClickable = true
            isFocusable = true
        }
        val frame = FrameLayout(parent.context).apply {
            setBackgroundColor(ContextCompat.getColor(context, R.color.levix_panel_raised))
            // Match the card's corner radius on the top corners so the preview
            // stays strictly inside the rounded selection stroke with a flat
            // bottom edge meeting the label.
            outlineProvider = object : ViewOutlineProvider() {
                override fun getOutline(view: View, outline: Outline) {
                    if (view.width <= 0 || view.height <= 0) return
                    outline.setRoundRect(
                        0,
                        0,
                        view.width,
                        view.height + cornerRadius,
                        cornerRadius.toFloat(),
                    )
                }
            }
            clipToOutline = true
        }
        val picture = ImageView(parent.context).apply {
            scaleType = ImageView.ScaleType.CENTER_CROP
            contentDescription = context.getString(R.string.media_preview)
        }
        val badge = ImageView(parent.context).apply {
            setImageResource(R.drawable.ic_media_check)
            scaleType = ImageView.ScaleType.CENTER
            setBackgroundResource(R.drawable.bg_badge_selected_check)
            contentDescription = context.getString(R.string.media_selected_state)
            importantForAccessibility = View.IMPORTANT_FOR_ACCESSIBILITY_NO
            visibility = View.GONE
        }
        val label = TextView(parent.context).apply {
            setTextColor(ContextCompat.getColor(context, R.color.levix_text))
            setTextSize(TypedValue.COMPLEX_UNIT_PX, res.getDimension(R.dimen.home_caption))
            minLines = 2
            maxLines = 2
            ellipsize = TextUtils.TruncateAt.END
            textAlignment = View.TEXT_ALIGNMENT_VIEW_START
            setPaddingRelative(space2, space1, space2, space2)
        }
        frame.addView(
            picture,
            FrameLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, ViewGroup.LayoutParams.MATCH_PARENT),
        )
        frame.addView(badge, FrameLayout.LayoutParams(dp(28), dp(28), Gravity.TOP or Gravity.END).apply {
            setMargins(space2, space2, space2, space2)
        })
        root.addView(frame, LinearLayout.LayoutParams(ViewGroup.LayoutParams.MATCH_PARENT, dp(112)))
        root.addView(
            label,
            LinearLayout.LayoutParams(
                ViewGroup.LayoutParams.MATCH_PARENT,
                ViewGroup.LayoutParams.WRAP_CONTENT,
            ),
        )
        root.layoutParams = RecyclerView.LayoutParams(
            ViewGroup.LayoutParams.MATCH_PARENT,
            ViewGroup.LayoutParams.WRAP_CONTENT,
        )
        return Holder(root, picture, badge, label)
    }

    override fun onBindViewHolder(holder: Holder, position: Int) {
        val item = getItem(position)
        holder.job?.cancel()
        holder.picture.setImageDrawable(null)
        holder.picture.tag = item.id
        val known = loader.duration(item)
        applyText(holder, item, known)
        holder.root.setOnClickListener { onTap(item) }
        holder.root.setOnLongClickListener {
            onLongPress(item)
            true
        }
        bindSelection(holder, item)

        val visual = item.mediaType in VISUAL_TYPES
        holder.picture.scaleType = if (visual) ImageView.ScaleType.CENTER_CROP else ImageView.ScaleType.CENTER
        val cached = if (visual) loader.thumbnail(item.id) else null
        if (cached != null) holder.picture.setImageBitmap(cached)
        if (!visual) {
            holder.picture.setImageResource(when (item.mediaType) {
                MediaType.VOICE -> R.drawable.ic_media_voice
                MediaType.AUDIO -> R.drawable.ic_media_audio
                else -> R.drawable.ic_media_document
            })
        }
        // A SAF documents provider has no thumbnail and no duration, and a
        // video's frame and length come from one reader of the file itself.
        val needsThumbnail = visual && cached == null
        val needsDuration = item.mediaType in DURATION_TYPES && known <= 0
        if (!needsThumbnail && !needsDuration) return

        holder.job = scope.launch {
            val loaded = withContext(Dispatchers.IO) { loader.load(item) }
            if (holder.picture.tag != item.id) return@launch
            if (visual) {
                val bitmap = loaded.thumbnail
                if (bitmap != null) {
                    holder.picture.scaleType = ImageView.ScaleType.CENTER_CROP
                    holder.picture.setImageBitmap(bitmap)
                } else {
                    holder.picture.scaleType = ImageView.ScaleType.CENTER
                    holder.picture.setImageResource(android.R.drawable.ic_dialog_alert)
                }
            }
            if (loaded.durationMs > 0 && loaded.durationMs != item.duration) {
                applyText(holder, item, loaded.durationMs)
                bindSelection(holder, item)
            }
        }
    }

    /** Type, the duration once it is known, then the file name. */
    private fun applyText(holder: Holder, item: MediaItem, durationMs: Long) {
        holder.label.text = buildString {
            append(typeLabel(item.mediaType))
            if (item.mediaType in DURATION_TYPES) {
                val seconds = (durationMs / 1000).toInt()
                if (seconds > 0) {
                    append(" · ")
                    append(context.resources.getQuantityString(R.plurals.media_seconds, seconds, seconds))
                }
            }
            append(" · ")
            append(item.displayName)
        }
    }

    override fun onBindViewHolder(holder: Holder, position: Int, payloads: MutableList<Any>) {
        if (SELECTION_PAYLOAD in payloads) {
            bindSelection(holder, getItem(position))
        } else {
            super.onBindViewHolder(holder, position, payloads)
        }
    }

    private fun bindSelection(holder: Holder, item: MediaItem) {
        val selected = item.id in selection.selected
        holder.root.isSelected = selected
        holder.root.setBackgroundResource(
            if (selected) R.drawable.bg_card_media_selected else R.drawable.bg_card_media,
        )
        holder.root.setPadding(strokeInset, strokeInset, strokeInset, strokeInset)
        holder.badge.visibility = if (selected) View.VISIBLE else View.GONE
        val date = DateFormat.format(
            "yyyy-MM-dd HH:mm",
            (item.dateModified.takeIf { it > 0 } ?: item.dateAdded) * 1000,
        )
        val state = if (selected) ", ${context.getString(R.string.media_selected_state)}" else ""
        holder.root.contentDescription = "${holder.label.text}, $date$state"
        if (Build.VERSION.SDK_INT >= 30) {
            holder.root.stateDescription = if (selected) context.getString(R.string.media_selected_state) else null
        }
    }

    override fun onViewRecycled(holder: Holder) {
        holder.job?.cancel()
        holder.job = null
        holder.picture.tag = null
        holder.picture.setImageDrawable(null)
        super.onViewRecycled(holder)
    }

    private fun typeLabel(value: MediaType): String = context.getString(when (value) {
        MediaType.IMAGE -> R.string.media_images
        MediaType.VIDEO -> R.string.media_videos
        MediaType.VOICE -> R.string.media_voice
        MediaType.AUDIO -> R.string.media_audio
        MediaType.DOCUMENT -> R.string.media_documents
        MediaType.STICKER -> R.string.media_stickers
    })

    private fun dp(value: Int): Int = (value * context.resources.displayMetrics.density).toInt()

    companion object {
        private const val SELECTION_PAYLOAD = "selection"
        private val VISUAL_TYPES = setOf(MediaType.IMAGE, MediaType.VIDEO, MediaType.STICKER)
        private val DURATION_TYPES = setOf(MediaType.VIDEO, MediaType.VOICE, MediaType.AUDIO)
        private val DIFF = object : DiffUtil.ItemCallback<MediaItem>() {
            override fun areItemsTheSame(oldItem: MediaItem, newItem: MediaItem): Boolean = oldItem.id == newItem.id
            override fun areContentsTheSame(oldItem: MediaItem, newItem: MediaItem): Boolean = oldItem == newItem
        }
    }
}

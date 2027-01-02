package net.leviro.levix.media

import android.Manifest
import android.app.Activity
import android.app.Dialog
import android.content.ActivityNotFoundException
import android.content.ClipData
import android.content.Intent
import android.content.pm.PackageManager
import android.content.res.ColorStateList
import android.database.ContentObserver
import android.graphics.Rect
import android.os.Build
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.provider.DocumentsContract
import android.provider.MediaStore
import android.provider.Settings
import android.text.format.Formatter
import android.view.MotionEvent
import android.view.View
import android.widget.Button
import android.widget.EditText
import android.widget.ImageButton
import android.widget.PopupMenu
import android.widget.TextView
import android.widget.Toast
import androidx.activity.result.IntentSenderRequest
import androidx.activity.result.contract.ActivityResultContracts
import androidx.appcompat.app.AppCompatActivity
import androidx.core.content.ContextCompat
import androidx.core.net.toUri
import androidx.core.view.ViewCompat
import androidx.core.view.WindowInsetsCompat
import androidx.core.widget.addTextChangedListener
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.ViewModelProvider
import androidx.lifecycle.lifecycleScope
import androidx.lifecycle.repeatOnLifecycle
import androidx.recyclerview.widget.GridLayoutManager
import androidx.recyclerview.widget.RecyclerView
import com.google.android.material.dialog.MaterialAlertDialogBuilder
import com.google.android.material.tabs.TabLayout
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext
import net.leviro.levix.PanelActivity
import net.leviro.levix.R
import net.leviro.levix.SystemBars
import net.leviro.levix.ui.LevixHeader
import java.time.Instant
import java.time.ZoneId

class MediaHubActivity : AppCompatActivity() {
    private lateinit var repo: MediaRepository
    private lateinit var model: MediaHubViewModel
    private lateinit var gallery: RecyclerView
    private lateinit var adapter: MediaAdapter
    private lateinit var header: LevixHeader
    private lateinit var sortButton: ImageButton
    private lateinit var searchInput: EditText
    private lateinit var deleteButton: ImageButton
    private lateinit var banner: View
    private lateinit var bannerText: TextView
    private lateinit var bannerAction: Button
    private lateinit var bannerOther: Button
    private lateinit var emptyView: View
    private lateinit var emptyText: TextView
    private lateinit var emptyAction: Button

    private var source: MediaSource? = null
    private var scope = MediaScope.STATUSES
    private var category = "Statuses"
    private var filter = MediaFilter.ALL
    private var sort = MediaSort.NEWEST
    private var query = ""
    private var shown = emptyList<MediaItem>()
    private var viewer: StatusViewer? = null
    private var progressDialog: Dialog? = null
    private var bulkJob: Job? = null
    private var searchJob: Job? = null
    private var observer: ContentObserver? = null
    private val handler = Handler(Looper.getMainLooper())
    private val scanLater = Runnable { model.onMediaStoreChanged(repo, scope, category) }

    private val permissions = registerForActivityResult(
        ActivityResultContracts.RequestMultiplePermissions(),
    ) { grants ->
        render()
        val trigger = if (grants.values.any { it }) ScanTrigger.GRANT_RESULT else ScanTrigger.OPEN
        model.refresh(repo, scope, category, trigger)
    }

    private val treePicker = registerForActivityResult(
        ActivityResultContracts.StartActivityForResult(),
    ) { result ->
        if (result.resultCode != Activity.RESULT_OK) return@registerForActivityResult
        val tree = result.data?.data ?: return@registerForActivityResult
        val documentId = try {
            DocumentsContract.getTreeDocumentId(tree).lowercase()
        } catch (_: Exception) {
            ""
        }
        val business = documentId.contains("com.whatsapp.w4b") ||
            documentId.contains("whatsapp business")
        val regular = documentId.contains("com.whatsapp/") ||
            documentId.contains("whatsapp/media")
        val mediaFolder = documentId.endsWith("/media") ||
            documentId.endsWith("/media/.statuses") ||
            documentId.contains("/media/.statuses/")
        if (!(business || regular) || !mediaFolder) {
            toast(R.string.media_wrong_folder)
            return@registerForActivityResult
        }
        try {
            contentResolver.takePersistableUriPermission(tree, Intent.FLAG_GRANT_READ_URI_PERMISSION)
            val source = if (business) MediaSource.WHATSAPP_BUSINESS else MediaSource.WHATSAPP
            repo.rememberTree(source, tree)
            model.refresh(repo, scope, category, ScanTrigger.GRANT_RESULT)
        } catch (_: Exception) {
            toast(R.string.media_access_removed)
        }
    }

    private val deleteConsent = registerForActivityResult(
        ActivityResultContracts.StartIntentSenderForResult(),
    ) {
        model.onMediaStoreChanged(repo, scope, category)
    }

    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        SystemBars.applyEdgeToEdge(window)
        setContentView(R.layout.activity_media_hub)
        header = findViewById(R.id.mediaHeader)
        val body = findViewById<View>(R.id.mediaBody)
        // An edge-to-edge window is not resized for the keyboard. The header
        // stays fixed at the top while the body pads for the IME inset so the
        // search row stays fixed and the grid/empty state remain above the keyboard.
        ViewCompat.setOnApplyWindowInsetsListener(findViewById(R.id.mediaRoot)) { _, insets ->
            val bars = insets.getInsets(
                WindowInsetsCompat.Type.systemBars() or WindowInsetsCompat.Type.displayCutout(),
            )
            val ime = insets.getInsets(WindowInsetsCompat.Type.ime())
            val gutter = resources.getDimensionPixelSize(R.dimen.screen_gutter)
            header.applySystemInsets(bars.left, bars.top, bars.right)
            body.setPadding(
                bars.left + gutter,
                0,
                bars.right + gutter,
                maxOf(bars.bottom, ime.bottom),
            )
            insets
        }
        repo = MediaRepository(this)
        scope = repo.scope()
        normalizeCategory()
        model = ViewModelProvider(this)[MediaHubViewModel::class.java]
        gallery = findViewById(R.id.mediaList)
        searchInput = findViewById(R.id.mediaSearch)
        deleteButton = findViewById(R.id.mediaDelete)
        banner = findViewById(R.id.mediaBanner)
        bannerText = findViewById(R.id.mediaBannerText)
        bannerAction = findViewById(R.id.mediaBannerAction)
        bannerOther = findViewById(R.id.mediaBannerOther)
        emptyView = findViewById(R.id.mediaEmpty)
        emptyText = findViewById(R.id.mediaEmptyText)
        emptyAction = findViewById(R.id.mediaEmptyAction)
        adapter = MediaAdapter(
            context = this,
            resolver = contentResolver,
            scope = lifecycleScope,
            selection = model.selection,
            onTap = ::onItem,
            onLongPress = { toggleSelection(it.id) },
        )
        gallery.layoutManager = GridLayoutManager(this, MediaLogic.gridSpan(category, scope))
        gallery.addItemDecoration(GridSpacingDecoration(resources.getDimensionPixelSize(R.dimen.space_2)))
        gallery.adapter = adapter
        bindControls()
        render()
        model.refresh(repo, scope, category)
    }

    private fun bindControls() {
        header.setNavigationAction(R.drawable.ic_media_back, R.string.media_back) { finish() }
        header.addAction(R.drawable.ic_media_refresh, R.string.media_refresh) { manualRefresh() }
        sortButton = header.addAction(R.drawable.ic_media_sort, R.string.media_sort) { view ->
            PopupMenu(this, view).apply {
                MediaSort.entries.forEach { option ->
                    menu.add(option.ordinal, option.ordinal, option.ordinal, sortTitle(option))
                }
                setOnMenuItemClickListener { choice ->
                    sort = MediaSort.entries[choice.itemId]
                    render()
                    true
                }
                show()
            }
        }
        header.addAction(R.drawable.ic_media_insights, R.string.media_insights) { showInsights() }
        val scopes = findViewById<TabLayout>(R.id.mediaScope)
        scopes.addTab(scopes.newTab().setText(R.string.media_scope_statuses))
        scopes.addTab(scopes.newTab().setText(R.string.media_scope_all))
        scopes.getTabAt(if (scope == MediaScope.ALL) 1 else 0)?.select()
        scopes.addOnTabSelectedListener(object : TabLayout.OnTabSelectedListener {
            override fun onTabSelected(tab: TabLayout.Tab) {
                val next = if (tab.position == 1) MediaScope.ALL else MediaScope.STATUSES
                if (next == scope) return
                scope = next
                // "Statuses" and "All" only mean something inside their own
                // segment, so the type filter moves with the segment instead
                // of leaving an empty grid behind.
                normalizeCategory()
                repo.rememberScope(scope)
                model.onViewChanged(repo, scope, category)
                render()
            }

            override fun onTabUnselected(tab: TabLayout.Tab) = Unit

            override fun onTabReselected(tab: TabLayout.Tab) = Unit
        })
        findViewById<View>(R.id.mediaSource).setOnClickListener {
            val labels = sourceLabels()
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_source)
                .setSingleChoiceItems(labels.toTypedArray(), sourceIndex()) { dialog, index ->
                    source = when (index) {
                        1 -> MediaSource.WHATSAPP
                        2 -> MediaSource.WHATSAPP_BUSINESS
                        else -> null
                    }
                    dialog.dismiss()
                    render()
                }.show()
        }
        findViewById<View>(R.id.mediaKind).setOnClickListener {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_category)
                .setSingleChoiceItems(
                    CATEGORY_LABELS.map(::getString).toTypedArray(), CATEGORY_KEYS.indexOf(category),
                ) { dialog, index ->
                    category = CATEGORY_KEYS[index]
                    dialog.dismiss()
                    model.onViewChanged(repo, scope, category)
                    render()
                }.show()
        }
        findViewById<View>(R.id.mediaFilter).setOnClickListener {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_filter)
                .setSingleChoiceItems(FILTER_LABELS.map(::getString).toTypedArray(), filter.ordinal) {
                    dialog, index ->
                    filter = MediaFilter.entries[index]
                    dialog.dismiss()
                    render()
                }.show()
        }
        searchInput.addTextChangedListener { text ->
            searchJob?.cancel()
            val nextQuery = text?.toString().orEmpty()
            searchJob = lifecycleScope.launch {
                delay(250)
                query = nextQuery
                render()
            }
        }
        // Selection bar: only Save / Share / Delete stay inline; the rest of
        // the multi-select actions collapse into the overflow menu.
        findViewById<View>(R.id.mediaMore).setOnClickListener { anchor ->
            val currentSelection = selected()
            val allFavorited = currentSelection.isNotEmpty() && currentSelection.all { it.isFavorite }
            val menu = PopupMenu(this, anchor)
            menu.menu.add(0, MENU_SELECT_ALL, 0, R.string.media_select_all)
            menu.menu.add(
                0,
                MENU_FAVORITE,
                1,
                if (allFavorited) R.string.media_remove_favorite else R.string.media_favorite,
            )
            stickerTarget(currentSelection)?.let {
                menu.menu.add(0, MENU_STICKER, 2, stickerLabel(it))
            }
            menu.menu.add(0, MENU_CLEAR, 3, R.string.media_clear)
            menu.setOnMenuItemClickListener { choice ->
                when (choice.itemId) {
                    MENU_SELECT_ALL -> {
                        model.selection.selectAll(shown)
                        renderSelectionBar()
                        adapter.notifyAllSelectionChanged()
                    }
                    MENU_FAVORITE -> {
                        if (allFavorited) {
                            requestRemoveFavorites(currentSelection)
                        } else {
                            addFavorites(currentSelection.filter { !it.isFavorite })
                        }
                    }
                    MENU_STICKER -> stickerItems(currentSelection)
                    MENU_CLEAR -> {
                        model.selection.clear()
                        renderSelectionBar()
                        adapter.notifyAllSelectionChanged()
                    }
                }
                true
            }
            menu.show()
        }
        findViewById<View>(R.id.mediaSave).setOnClickListener { saveItems(selected()) }
        findViewById<View>(R.id.mediaShare).setOnClickListener { shareItems(selected()) }
        deleteButton.setOnClickListener {
            if (category == "Favorites") {
                requestRemoveFavorites(selected())
            } else {
                confirmDelete(selected())
            }
        }

        var touchY = 0f
        gallery.addOnItemTouchListener(object : RecyclerView.SimpleOnItemTouchListener() {
            override fun onInterceptTouchEvent(rv: RecyclerView, event: MotionEvent): Boolean {
                when (event.actionMasked) {
                    MotionEvent.ACTION_DOWN -> touchY = event.y
                    MotionEvent.ACTION_UP -> {
                        if (!rv.canScrollVertically(-1) && event.y - touchY > dp(90)) {
                            model.refresh(repo, scope, category, ScanTrigger.PULL_TO_REFRESH)
                            toast(R.string.media_refreshing)
                        }
                    }
                }
                return false
            }
        })
        lifecycleScope.launch {
            repeatOnLifecycle(Lifecycle.State.STARTED) {
                launch { model.items.collect { render() } }
                launch { model.loading.collect { render() } }
                launch { model.hasFullScan.collect { render() } }
                launch { model.grants.collect { render() } }
            }
        }
    }

    private fun manualRefresh() {
        model.refresh(repo, scope, category, ScanTrigger.REFRESH_BUTTON)
        toast(R.string.media_refreshing)
    }

    override fun onStart() {
        super.onStart()
        observer = object : ContentObserver(handler) {
            override fun onChange(selfChange: Boolean) {
                handler.removeCallbacks(scanLater)
                handler.postDelayed(scanLater, 800)
            }
        }.also { current ->
            repo.observedUris.forEach { uri ->
                contentResolver.registerContentObserver(uri, true, current)
            }
        }
    }

    override fun onResume() {
        super.onResume()
        if (::repo.isInitialized) model.refresh(repo, scope, category)
    }

    override fun onStop() {
        observer?.let(contentResolver::unregisterContentObserver)
        observer = null
        handler.removeCallbacks(scanLater)
        super.onStop()
    }

    override fun onDestroy() {
        viewer?.dismiss()
        progressDialog?.dismiss()
        bulkJob?.cancel()
        searchJob?.cancel()
        super.onDestroy()
    }

    private fun access(): String {
        if (Build.VERSION.SDK_INT < 33) {
            return if (granted(Manifest.permission.READ_EXTERNAL_STORAGE)) "full" else "denied"
        }
        val fullVisual = granted(Manifest.permission.READ_MEDIA_IMAGES) &&
            granted(Manifest.permission.READ_MEDIA_VIDEO)
        val partial = Build.VERSION.SDK_INT >= 34 &&
            granted(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED) && !fullVisual
        return when {
            fullVisual -> "full"
            partial -> "partial"
            granted(Manifest.permission.READ_MEDIA_IMAGES) ||
                granted(Manifest.permission.READ_MEDIA_VIDEO) -> "partial"
            else -> "denied"
        }
    }

    private fun hasAnyAccess(): Boolean = access() != "denied" ||
        Build.VERSION.SDK_INT >= 33 && granted(Manifest.permission.READ_MEDIA_AUDIO)

    private fun granted(permission: String): Boolean =
        ContextCompat.checkSelfPermission(this, permission) == PackageManager.PERMISSION_GRANTED

    private fun requestMedia() {
        val names = if (Build.VERSION.SDK_INT >= 33) {
            mutableListOf(
                Manifest.permission.READ_MEDIA_IMAGES,
                Manifest.permission.READ_MEDIA_VIDEO,
                Manifest.permission.READ_MEDIA_AUDIO,
            ).apply {
                if (Build.VERSION.SDK_INT >= 34) add(Manifest.permission.READ_MEDIA_VISUAL_USER_SELECTED)
            }.toTypedArray()
        } else {
            arrayOf(Manifest.permission.READ_EXTERNAL_STORAGE)
        }
        permissions.launch(names)
    }

    private fun settings() {
        val uri = "package:$packageName".toUri()
        startActivity(Intent(Settings.ACTION_APPLICATION_DETAILS_SETTINGS, uri))
    }

    private fun tree() {
        val choose = { business: Boolean ->
            val pkg = if (business) "com.whatsapp.w4b/WhatsApp Business" else "com.whatsapp/WhatsApp"
            val initial = DocumentsContract.buildDocumentUri(
                "com.android.externalstorage.documents",
                "primary:Android/media/$pkg/Media",
            )
            treePicker.launch(Intent(Intent.ACTION_OPEN_DOCUMENT_TREE).apply {
                putExtra(DocumentsContract.EXTRA_INITIAL_URI, initial)
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION or Intent.FLAG_GRANT_PERSISTABLE_URI_PERMISSION)
            })
        }
        when (source) {
            MediaSource.WHATSAPP_BUSINESS -> choose(true)
            MediaSource.WHATSAPP -> choose(false)
            else -> MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_choose_app)
                .setItems(arrayOf(getString(R.string.media_whatsapp), getString(R.string.media_business))) {
                    _, which -> choose(which == 1)
                }.show()
        }
    }

    private fun installed(pkg: String): Boolean = try {
        packageManager.getPackageInfo(pkg, 0)
        true
    } catch (_: PackageManager.NameNotFoundException) {
        false
    }

    /** A category that names a segment ("Statuses", "All") follows the segment. */
    private fun normalizeCategory() {
        category = when {
            scope == MediaScope.ALL && category == "Statuses" -> "All"
            scope == MediaScope.STATUSES && category == "All" -> "Statuses"
            else -> category
        }
    }

    private fun render() {
        if (!::model.isInitialized) return
        val all = model.items.value
        val both = installed("com.whatsapp") && installed("com.whatsapp.w4b") ||
            all.any { it.source == MediaSource.WHATSAPP } &&
            all.any { it.source == MediaSource.WHATSAPP_BUSINESS }
        findViewById<View>(R.id.mediaSource).visibility = if (both) View.VISIBLE else View.GONE
        describeChoice(
            findViewById(R.id.mediaSource),
            R.string.media_source,
            sourceLabels()[sourceIndex()],
            source != null,
        )
        describeChoice(
            findViewById(R.id.mediaKind),
            R.string.media_category,
            getString(CATEGORY_LABELS[CATEGORY_KEYS.indexOf(category)]),
            true,
        )
        describeChoice(
            findViewById(R.id.mediaFilter),
            R.string.media_filter,
            getString(FILTER_LABELS[filter.ordinal]),
            filter != MediaFilter.ALL,
        )
        describeChoice(sortButton, R.string.media_sort, sortTitle(sort), sort != MediaSort.NEWEST)
        shown = MediaLogic.visible(
            all, category, scope, source, filter, sort, query, Instant.now(), ZoneId.systemDefault(),
        )
        val span = MediaLogic.gridSpan(category, scope)
        val layoutManager = gallery.layoutManager as? GridLayoutManager
        if (layoutManager == null) {
            gallery.layoutManager = GridLayoutManager(this, span)
        } else if (layoutManager.spanCount != span) {
            layoutManager.spanCount = span
            gallery.recycledViewPool.clear()
            gallery.invalidateItemDecorations()
        }
        adapter.submitList(shown)
        val count = resources.getQuantityString(R.plurals.media_count, shown.size, shown.size)
        findViewById<TextView>(R.id.mediaCount).text = if (model.loading.value) {
            "$count · ${getString(R.string.media_loading)}"
        } else {
            count
        }
        renderSelectionBar()
        showBanner(all)
        renderEmpty(all)
    }

    private fun renderSelectionBar() {
        val count = model.selection.selected.size
        findViewById<View>(R.id.mediaSelection).visibility = if (count > 0) View.VISIBLE else View.GONE
        findViewById<TextView>(R.id.mediaSelectionCount).text =
            resources.getQuantityString(R.plurals.media_selected_count, count, count)
        val deleteLabel = getString(
            if (category == "Favorites") R.string.media_remove_favorite else R.string.media_delete,
        )
        deleteButton.contentDescription = deleteLabel
        deleteButton.tooltipText = deleteLabel
    }

    private fun showBanner(all: List<MediaItem>) {
        banner.visibility = View.VISIBLE
        bannerOther.visibility = View.GONE
        val grants = model.grants.value
        val hasGrantedTree = grants.hasGrant(source)
        val hasRevokedTree = grants.hasRevoked(source)
        when {
            access() == "denied" &&
                category != "Favorites" &&
                (category != "Audio" && category != "Voice notes" || !hasAnyAccess()) -> {
                bannerText.setText(R.string.media_rationale)
                bannerAction.setText(R.string.media_allow)
                bannerAction.setOnClickListener { requestMedia() }
                bannerOther.visibility = View.VISIBLE
                bannerOther.setText(R.string.media_settings)
                bannerOther.setOnClickListener { settings() }
            }
            Build.VERSION.SDK_INT >= 33 &&
                (category == "Audio" || category == "Voice notes") &&
                !granted(Manifest.permission.READ_MEDIA_AUDIO) -> {
                bannerText.setText(R.string.media_audio_permission)
                bannerAction.setText(R.string.media_allow)
                bannerAction.setOnClickListener { requestMedia() }
            }
            access() == "partial" &&
                category != "Favorites" &&
                category != "Audio" &&
                category != "Voice notes" -> {
                bannerText.setText(R.string.media_partial)
                bannerAction.setText(R.string.media_select_more)
                bannerAction.setOnClickListener { requestMedia() }
                bannerOther.visibility = View.VISIBLE
                bannerOther.setText(R.string.media_settings)
                bannerOther.setOnClickListener { settings() }
            }
            hasRevokedTree && category != "Favorites" -> {
                bannerText.setText(R.string.media_access_removed)
                bannerAction.setText(R.string.media_enable_status)
                bannerAction.setOnClickListener { tree() }
            }
            category != "Favorites" && MediaLogic.needsFullScanPrompt(
                scope = scope,
                category = category,
                hasFullScan = model.hasFullScan.value,
                hasGrantedTree = hasGrantedTree,
                hasRevokedTree = hasRevokedTree,
                loading = model.loading.value,
            ) -> {
                bannerText.setText(R.string.media_scan_needed)
                bannerAction.setText(R.string.media_refresh)
                bannerAction.setOnClickListener { manualRefresh() }
            }
            category == "Statuses" || category == "Documents" ||
                (scope == MediaScope.STATUSES && category != "Favorites" && category != "Saved") ->
                showStatusBanner(all)
            else -> banner.visibility = View.GONE
        }
    }

    private fun renderEmpty(all: List<MediaItem>) {
        if (shown.isNotEmpty() || model.loading.value) {
            emptyView.visibility = View.GONE
            return
        }
        emptyAction.visibility = View.GONE
        when {
            query.isNotBlank() -> {
                emptyText.setText(R.string.media_no_results)
                emptyAction.visibility = View.VISIBLE
                emptyAction.setText(R.string.media_clear_search)
                emptyAction.setOnClickListener {
                    searchInput.setText("")
                    query = ""
                    render()
                }
                emptyView.visibility = View.VISIBLE
            }
            filter != MediaFilter.ALL -> {
                emptyText.setText(R.string.media_no_results)
                emptyAction.visibility = View.VISIBLE
                emptyAction.setText(R.string.media_clear_filter)
                emptyAction.setOnClickListener {
                    filter = MediaFilter.ALL
                    render()
                }
                emptyView.visibility = View.VISIBLE
            }
            category == "Favorites" -> {
                emptyText.setText(R.string.media_favorites_empty)
                emptyView.visibility = View.VISIBLE
            }
            banner.visibility != View.VISIBLE -> {
                emptyText.setText(
                    if (all.isEmpty() && !installed("com.whatsapp") && !installed("com.whatsapp.w4b")) {
                        R.string.media_not_installed
                    } else {
                        R.string.media_empty
                    },
                )
                emptyAction.visibility = View.VISIBLE
                emptyAction.setText(R.string.media_refresh)
                emptyAction.setOnClickListener { manualRefresh() }
                emptyView.visibility = View.VISIBLE
            }
            else -> emptyView.visibility = View.GONE
        }
    }

    private fun showStatusBanner(all: List<MediaItem>) {
        val revoked = model.grants.value.hasRevoked(source)
        val wantsStatuses = category == "Statuses" || scope == MediaScope.STATUSES
        val missing = !model.loading.value && all.none { item ->
            (source == null || item.source == source) &&
                if (wantsStatuses) item.isStatus else item.mediaType == MediaType.DOCUMENT
        }
        when {
            revoked -> bannerText.setText(R.string.media_access_removed)
            missing && all.isEmpty() && !installed("com.whatsapp") && !installed("com.whatsapp.w4b") -> {
                bannerText.setText(R.string.media_not_installed)
            }
            missing -> bannerText.setText(R.string.media_enable_status_info)
            else -> {
                banner.visibility = View.GONE
                return
            }
        }
        bannerAction.setText(R.string.media_enable_status)
        bannerAction.setOnClickListener { tree() }
    }

    private fun sourceLabels(): List<String> = listOf(
        getString(R.string.media_all), getString(R.string.media_whatsapp), getString(R.string.media_business),
    )

    private fun sourceIndex(): Int = when (source) {
        MediaSource.WHATSAPP -> 1
        MediaSource.WHATSAPP_BUSINESS -> 2
        else -> 0
    }

    private fun describeChoice(button: ImageButton, title: Int, value: String, active: Boolean) {
        val label = "${getString(title)}: $value"
        button.contentDescription = label
        button.tooltipText = label
        button.imageTintList = ColorStateList.valueOf(
            ContextCompat.getColor(
                this,
                if (active) R.color.levix_cyan else R.color.levix_text_muted,
            ),
        )
    }

    private fun selected(): List<MediaItem> {
        val ids = model.selection.selected
        return model.items.value.filter { it.id in ids }
    }

    private fun toggleSelection(id: String) {
        model.selection.toggle(id)
        adapter.notifySelectionChanged(id)
        renderSelectionBar()
    }

    private fun onItem(item: MediaItem) {
        if (model.selection.active) {
            toggleSelection(item.id)
        } else {
            viewer = StatusViewer(
                activity = this,
                items = shown,
                isFavorite = { id -> model.items.value.firstOrNull { it.id == id }?.isFavorite == true },
                onSave = { saveItems(listOf(it)) },
                onShare = { shareItems(listOf(it)) },
                onSticker = ::openStickerStudio,
                onOpen = ::openItem,
                onFavorite = { current ->
                    val latest = model.items.value.firstOrNull { it.id == current.id } ?: current
                    if (latest.isFavorite) {
                        requestRemoveFavorites(listOf(latest), dismissViewer = true)
                    } else {
                        addFavorites(listOf(latest))
                    }
                },
                onDelete = { confirmDelete(listOf(it)) },
                onDismiss = { viewer = null },
            )
            if (viewer?.show(item) != true) {
                viewer = null
                openItem(item)
            }
        }
    }

    private fun addFavorites(items: List<MediaItem>) {
        if (items.isEmpty()) return
        val showProgress = items.size > 1
        val dialog = if (showProgress) {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_favorite)
                .setMessage(getString(R.string.media_favorite_progress, 0, items.size))
                .setNegativeButton(R.string.media_cancel) { _, _ -> bulkJob?.cancel() }
                .create()
                .also {
                    it.show()
                    progressDialog = it
                    it.setOnCancelListener { bulkJob?.cancel() }
                }
        } else {
            null
        }
        bulkJob = lifecycleScope.launch {
            var noSpace = false
            var failed = false
            try {
                for ((index, item) in items.withIndex()) {
                    dialog?.setMessage(getString(R.string.media_favorite_progress, index + 1, items.size))
                    when (withContext(Dispatchers.IO) { repo.addFavorite(item) }) {
                        MediaRepository.FavoriteResult.NO_SPACE -> noSpace = true
                        MediaRepository.FavoriteResult.FAILED -> failed = true
                        MediaRepository.FavoriteResult.ADDED,
                        MediaRepository.FavoriteResult.REMOVED -> Unit
                    }
                }
                val (marked, copies) = withContext(Dispatchers.IO) {
                    repo.favorites() to repo.favoriteStatusCopies()
                }
                model.updateFavorites(marked, copies, repo::favoriteCopyUri)
                when {
                    noSpace -> toast(R.string.media_favorite_no_space)
                    failed -> toast(R.string.media_favorite_failed)
                }
                if (showProgress) model.selection.clear()
                render()
            } finally {
                dialog?.dismiss()
                if (progressDialog === dialog) progressDialog = null
            }
        }
    }

    private fun requestRemoveFavorites(items: List<MediaItem>, dismissViewer: Boolean = false) {
        if (items.isEmpty()) return
        lifecycleScope.launch {
            val lastCopyCount = withContext(Dispatchers.IO) {
                val copies = repo.favoriteStatusCopies()
                val live = model.liveItems()
                items.count { item ->
                    val copy = MediaLogic.findStatusCopy(item, copies) ?: return@count false
                    if (MediaLogic.needsRemoveFavoriteConfirmation(item, live, copies)) {
                        true
                    } else {
                        val liveMatch = live.firstOrNull { candidate ->
                            !candidate.isFavoriteCopy &&
                                MediaLogic.findStatusCopy(candidate, listOf(copy)) != null
                        }
                        liveMatch == null || !repo.isReadable(liveMatch.uri)
                    }
                }
            }
            if (isFinishing || isDestroyed) return@launch
            if (lastCopyCount > 0) {
                MaterialAlertDialogBuilder(this@MediaHubActivity)
                    .setTitle(R.string.media_favorite_remove_last_title)
                    .setMessage(
                        resources.getQuantityString(
                            R.plurals.media_favorite_remove_last_confirm,
                            lastCopyCount,
                            lastCopyCount,
                        ),
                    )
                    .setNegativeButton(android.R.string.cancel, null)
                    .setPositiveButton(R.string.media_remove_favorite) { _, _ ->
                        performRemoveFavorites(items, dismissViewer)
                    }
                    .show()
            } else {
                performRemoveFavorites(items, dismissViewer)
            }
        }
    }

    private fun performRemoveFavorites(items: List<MediaItem>, dismissViewer: Boolean) {
        val showProgress = items.size > 1
        val dialog = if (showProgress) {
            MaterialAlertDialogBuilder(this)
                .setTitle(R.string.media_remove_favorite)
                .setMessage(getString(R.string.media_favorite_progress, 0, items.size))
                .setNegativeButton(R.string.media_cancel) { _, _ -> bulkJob?.cancel() }
                .create()
                .also {
                    it.show()
                    progressDialog = it
                    it.setOnCancelListener { bulkJob?.cancel() }
                }
        } else {
            null
        }
        bulkJob = lifecycleScope.launch {
            var removedAny = false
            var failed = false
            try {
                for ((index, item) in items.withIndex()) {
                    dialog?.setMessage(getString(R.string.media_favorite_progress, index + 1, items.size))
                    when (withContext(Dispatchers.IO) { repo.removeFavorite(item) }) {
                        MediaRepository.FavoriteResult.REMOVED -> removedAny = true
                        MediaRepository.FavoriteResult.FAILED -> failed = true
                        MediaRepository.FavoriteResult.ADDED,
                        MediaRepository.FavoriteResult.NO_SPACE -> Unit
                    }
                }
                val (marked, copies) = withContext(Dispatchers.IO) {
                    repo.favorites() to repo.favoriteStatusCopies()
                }
                model.updateFavorites(marked, copies, repo::favoriteCopyUri)
                if (failed) toast(R.string.media_favorite_failed)
                if (dismissViewer && removedAny && items.any { it.isFavoriteCopy || category == "Favorites" }) {
                    viewer?.dismiss()
                }
                if (!dismissViewer) model.selection.clear()
                render()
            } finally {
                dialog?.dismiss()
                if (progressDialog === dialog) progressDialog = null
            }
        }
    }

    private fun saveItems(items: List<MediaItem>) {
        if (items.isEmpty()) return
        val dialog = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.media_save)
            .setMessage(getString(R.string.media_progress, 0, items.size))
            .setNegativeButton(R.string.media_cancel) { _, _ -> bulkJob?.cancel() }
            .create()
        dialog.show()
        progressDialog = dialog
        bulkJob = lifecycleScope.launch {
            var saved = 0
            var existing = 0
            var failed = 0
            for ((index, item) in items.withIndex()) {
                dialog.setMessage(getString(R.string.media_progress, index + 1, items.size))
                when (withContext(Dispatchers.IO) { repo.save(item, model.items.value) }) {
                    MediaRepository.SaveResult.SAVED -> saved++
                    MediaRepository.SaveResult.ALREADY_SAVED -> existing++
                    MediaRepository.SaveResult.FAILED -> failed++
                }
            }
            dialog.dismiss()
            progressDialog = null
            val feedback = if (items.size == 1) {
                getString(when {
                    saved == 1 -> R.string.media_saved_success
                    existing == 1 -> R.string.media_already_saved
                    else -> R.string.media_save_failed
                })
            } else {
                listOf(
                    resources.getQuantityString(R.plurals.media_saved_count, saved, saved),
                    resources.getQuantityString(R.plurals.media_already_saved_count, existing, existing),
                    resources.getQuantityString(R.plurals.media_failed_count, failed, failed),
                ).joinToString(" · ")
            }
            toast(feedback)
            model.selection.clear()
            model.onMediaStoreChanged(repo, scope, category)
        }
        dialog.setOnCancelListener { bulkJob?.cancel() }
    }

    private fun shareItems(items: List<MediaItem>) {
        if (items.isEmpty()) return
        try {
            val uris = ArrayList(items.map { it.uri.toUri() })
            val sameType = items.map { it.mimeType }.distinct().size == 1
            val intent = Intent(
                if (uris.size == 1) Intent.ACTION_SEND else Intent.ACTION_SEND_MULTIPLE,
            ).apply {
                type = if (sameType) items.first().mimeType.ifBlank { "*/*" } else "*/*"
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                clipData = ClipData.newUri(
                    contentResolver, items.first().displayName, uris.first(),
                ).also { clip ->
                    uris.drop(1).forEach { clip.addItem(ClipData.Item(it)) }
                }
                if (uris.size == 1) {
                    putExtra(Intent.EXTRA_STREAM, uris.first())
                } else {
                    putParcelableArrayListExtra(Intent.EXTRA_STREAM, uris)
                }
            }
            startActivity(Intent.createChooser(intent, getString(R.string.media_share)))
        } catch (_: Exception) {
            toast(R.string.media_unavailable)
        }
    }

    private fun openItem(item: MediaItem) {
        try {
            startActivity(Intent(Intent.ACTION_VIEW).apply {
                setDataAndType(item.uri.toUri(), item.mimeType.ifBlank { "*/*" })
                addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
            })
        } catch (_: ActivityNotFoundException) {
            toast(R.string.media_unsupported)
        } catch (_: Exception) {
            toast(R.string.media_unavailable)
        }
    }

    /** The single stickerable file behind the action, or null when there isn't one. */
    private fun stickerTarget(items: List<MediaItem>): MediaItem? =
        items.singleOrNull()?.takeIf { MediaLogic.stickerable(it) }

    /** An existing .webp sticker is only added to the library; anything else is re-cut. */
    private fun stickerLabel(item: MediaItem?): Int = when (item?.let(MediaLogic::stickerIntent)) {
        StickerIntent.SAVE -> R.string.media_sticker_save
        else -> R.string.media_sticker_make
    }

    /** The selection bar's sticker action: one file, or nothing to act on. */
    private fun stickerItems(items: List<MediaItem>) {
        stickerTarget(items)?.let(::openStickerStudio)
    }

    /**
     * Parks one file for Sticker Studio and opens the panel on its screen.
     *
     * Nothing is read here: StickerHandoffs.prepare() only records the URI the
     * Media Hub already has permission to read, and the bytes are read on the
     * WebView's own thread when the panel asks for them — so this stays off the
     * IO path even for a 16 MB video.
     */
    private fun openStickerStudio(item: MediaItem) {
        when (StickerHandoffs.prepare(item)) {
            StickerHandoff.READY -> PanelActivity.open(this, StickerHandoffs.PANEL_HASH)
            StickerHandoff.TOO_LARGE -> toast(R.string.media_sticker_too_large)
            StickerHandoff.SIZE_UNKNOWN -> toast(R.string.media_sticker_size_unknown)
            StickerHandoff.UNSUPPORTED -> toast(R.string.media_sticker_unsupported)
        }
    }

    private fun confirmDelete(items: List<MediaItem>) {
        val saved = MediaLogic.deleteCandidates(items)
        if (saved.isEmpty()) {
            toast(R.string.media_delete_saved_only)
            return
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.media_delete)
            .setMessage(resources.getQuantityString(R.plurals.media_delete_confirm, saved.size, saved.size))
            .setNegativeButton(android.R.string.cancel, null)
            .setPositiveButton(R.string.media_delete) { _, _ -> deleteItems(saved) }
            .show()
    }

    private fun deleteItems(saved: List<MediaItem>) {
        val progress = MaterialAlertDialogBuilder(this)
            .setTitle(R.string.media_delete)
            .setMessage(getString(R.string.media_delete_progress, 0, saved.size))
            .setNegativeButton(R.string.media_cancel) { _, _ -> bulkJob?.cancel() }
            .create()
        progress.show()
        progressDialog = progress
        bulkJob = lifecycleScope.launch {
            var failed = false
            for ((index, item) in saved.withIndex()) {
                progress.setMessage(getString(R.string.media_delete_progress, index + 1, saved.size))
                val outcome = withContext(Dispatchers.IO) { repo.deleteSaved(listOf(item)) }
                if (outcome.needsConsent) {
                    try {
                        val pending = if (Build.VERSION.SDK_INT >= 30) {
                            val remaining = saved.drop(index).map { it.uri.toUri() }
                            MediaStore.createDeleteRequest(contentResolver, remaining)
                        } else {
                            outcome.consent
                        }
                        if (pending != null) {
                            deleteConsent.launch(IntentSenderRequest.Builder(pending.intentSender).build())
                        } else {
                            failed = true
                        }
                    } catch (_: Exception) {
                        failed = true
                    }
                    break
                }
                if (!outcome.success) failed = true
            }
            progress.dismiss()
            progressDialog = null
            if (failed) toast(R.string.media_delete_failed)
            model.selection.clear()
            model.onMediaStoreChanged(repo, scope, category)
        }
        progress.setOnCancelListener { bulkJob?.cancel() }
    }

    private fun showInsights() {
        val insight = MediaLogic.insights(model.items.value)
        val total = Formatter.formatShortFileSize(this, insight.totalBytes)
        val lines = buildString {
            append(resources.getQuantityString(
                R.plurals.media_insights_total, insight.count, insight.count, total,
            ))
            insight.byType.forEach { (type, bytes) ->
                append("\n${typeLabel(type)}: ${Formatter.formatShortFileSize(this@MediaHubActivity, bytes)}")
            }
            if (insight.largest.isNotEmpty()) {
                append("\n\n${getString(R.string.media_largest)}\n")
                append(insight.largest.joinToString("\n") { item ->
                    "${item.displayName} · ${Formatter.formatShortFileSize(this@MediaHubActivity, item.size)}"
                })
            }
            if (insight.recent.isNotEmpty()) {
                append("\n\n${getString(R.string.media_recent)}\n")
                append(insight.recent.joinToString("\n") { it.displayName })
            }
        }
        MaterialAlertDialogBuilder(this)
            .setTitle(R.string.media_insights)
            .setMessage(lines)
            .setPositiveButton(android.R.string.ok, null)
            .show()
    }

    private fun sortTitle(value: MediaSort): String = getString(when (value) {
        MediaSort.NEWEST -> R.string.media_newest
        MediaSort.OLDEST -> R.string.media_oldest
        MediaSort.LARGEST -> R.string.media_largest_sort
        MediaSort.SMALLEST -> R.string.media_smallest
    })

    private fun typeLabel(value: MediaType): String = getString(when (value) {
        MediaType.IMAGE -> R.string.media_images
        MediaType.VIDEO -> R.string.media_videos
        MediaType.VOICE -> R.string.media_voice
        MediaType.AUDIO -> R.string.media_audio
        MediaType.DOCUMENT -> R.string.media_documents
        MediaType.STICKER -> R.string.media_stickers
    })

    private fun dp(value: Int): Int = (value * resources.displayMetrics.density).toInt()

    private class GridSpacingDecoration(private val spacing: Int) : RecyclerView.ItemDecoration() {
        override fun getItemOffsets(
            outRect: Rect,
            view: View,
            parent: RecyclerView,
            state: RecyclerView.State,
        ) {
            val spanCount = (parent.layoutManager as? GridLayoutManager)?.spanCount ?: return
            if (spanCount <= 1) return
            val position = parent.getChildAdapterPosition(view)
                .takeIf { it != RecyclerView.NO_POSITION }
                ?: parent.getChildLayoutPosition(view)
            if (position == RecyclerView.NO_POSITION) return
            val column = position % spanCount
            val start = column * spacing / spanCount
            val end = spacing - (column + 1) * spacing / spanCount
            val rtl = parent.layoutDirection == View.LAYOUT_DIRECTION_RTL
            outRect.left = if (rtl) end else start
            outRect.right = if (rtl) start else end
            outRect.top = if (position >= spanCount) spacing else 0
            outRect.bottom = 0
        }
    }

    private companion object {
        val CATEGORY_KEYS = listOf(
            "All", "Statuses", "Images", "Videos", "Voice notes", "Audio", "Documents", "Stickers", "Saved", "Favorites",
        )
        val CATEGORY_LABELS = listOf(
            R.string.media_all, R.string.media_statuses, R.string.media_images, R.string.media_videos,
            R.string.media_voice, R.string.media_audio, R.string.media_documents, R.string.media_stickers,
            R.string.media_saved, R.string.media_favorites,
        )
        val FILTER_LABELS = listOf(
            R.string.media_all, R.string.media_today, R.string.media_yesterday, R.string.media_week,
            R.string.media_large, R.string.media_saved, R.string.media_favorites,
        )
        const val MENU_SELECT_ALL = 1
        const val MENU_FAVORITE = 2
        const val MENU_STICKER = 3
        const val MENU_CLEAR = 4
    }

    private fun toast(id: Int) {
        toast(getString(id))
    }

    private fun toast(message: String) {
        Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
    }
}

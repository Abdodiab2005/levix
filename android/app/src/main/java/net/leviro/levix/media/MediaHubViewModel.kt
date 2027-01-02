package net.leviro.levix.media

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.isActive
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MediaHubViewModel : ViewModel() {
    private val mutableItems = MutableStateFlow<List<MediaItem>>(emptyList())
    val items: StateFlow<List<MediaItem>> = mutableItems

    private val mutableLoading = MutableStateFlow(false)
    val loading: StateFlow<Boolean> = mutableLoading

    val selection = SelectionState()
    var lastScan = 0L
        private set

    private var job: Job? = null
    private var scanSeq = 0
    private var runningFullWalk = false
    /** Last completed full tree result, reused for MediaStore-only refreshes. */
    private var cachedTree: List<MediaItem>? = null
    /** SAF rows from the last completed scan, kept in partial results until the end. */
    private var previousSaf: List<MediaItem> = emptyList()
    private var pendingStoreChange = false

    /**
     * [force] is a manual rescan (pull-to-refresh, Refresh button, permission
     * result, new folder grant): it drops the cached tree. A full walk runs
     * only when the view needs one and no full tree is cached.
     */
    fun refresh(
        repo: MediaRepository,
        scope: MediaScope = MediaScope.STATUSES,
        category: String = "Statuses",
        force: Boolean = false,
    ) {
        if (!force && job?.isActive == true) return
        if (!force && System.currentTimeMillis() - lastScan < 30_000L) return
        // A forced rescan in the statuses view must not walk every folder;
        // dropping the cache makes the next full view walk again.
        if (force) cachedTree = null
        val fullWalk = MediaLogic.needsFullWalk(scope, category) && cachedTree == null
        start(repo, scope, category, fullWalk)
    }

    /** Scope or category change triggers a full walk only if none is running/cached. */
    fun onViewChanged(repo: MediaRepository, scope: MediaScope, category: String) {
        if (!MediaLogic.needsFullWalk(scope, category) || cachedTree != null || runningFullWalk) return
        start(repo, scope, category, fullWalk = true)
    }

    /** MediaStore observer: never repeat the full tree walk. */
    fun onMediaStoreChanged(repo: MediaRepository, scope: MediaScope, category: String) {
        if (job?.isActive == true) {
            pendingStoreChange = true
            return
        }
        start(repo, scope, category, fullWalk = false)
    }

    private fun start(
        repo: MediaRepository,
        scope: MediaScope,
        category: String,
        fullWalk: Boolean,
    ) {
        val seq = ++scanSeq
        // Only a forced rescan or a newly required full walk cancels a running job.
        job?.cancel()
        runningFullWalk = fullWalk
        job = viewModelScope.launch {
            mutableLoading.value = true
            val cached = cachedTree.orEmpty()
            val priorSaf = previousSaf
            try {
                val (store, favorites) = withContext(Dispatchers.IO) {
                    repo.queryMediaStore() to repo.favorites()
                }
                // MediaStore results land before any SAF walk starts.
                mutableItems.value = MediaLogic.withFavorites(store, favorites)

                val accumulator = MediaLogic.ScanAccumulator(store)
                var publishedFirst = false
                var lastPublish = 0L
                fun publishPartial() {
                    val now = System.currentTimeMillis()
                    if (publishedFirst && now - lastPublish < 1000L) return
                    publishedFirst = true
                    lastPublish = now
                    val fresh = if (fullWalk) {
                        accumulator.current()
                    } else {
                        MediaLogic.reuseTree(cached, accumulator.current())
                    }
                    mutableItems.value = MediaLogic.withFavorites(
                        MediaLogic.mergePartial(store, fresh, priorSaf), favorites,
                    )
                }

                val walkScope = if (fullWalk) MediaScope.ALL else MediaScope.STATUSES
                withContext(Dispatchers.IO) {
                    repo.walkTrees(walkScope, isCancelled = { !isActive }) { batch ->
                        accumulator.addBatch(batch)
                        publishPartial()
                    }
                }
                val walked = accumulator.current()
                val saf = if (fullWalk) walked else MediaLogic.reuseTree(cached, walked)
                val combined = MediaLogic.withFavorites(MediaLogic.mergeScan(store, saf), favorites)
                mutableItems.value = combined
                if (fullWalk) cachedTree = walked
                previousSaf = saf
                // Selection is pruned only once a complete result exists.
                selection.prune(combined)
                lastScan = System.currentTimeMillis()
            } finally {
                if (seq == scanSeq) {
                    mutableLoading.value = false
                    runningFullWalk = false
                }
            }
            if (seq == scanSeq && pendingStoreChange) {
                pendingStoreChange = false
                start(repo, scope, category, fullWalk = false)
            }
        }
    }

    fun updateFavorites(favorites: Set<String>) {
        mutableItems.value = mutableItems.value.map { item ->
            item.copy(isFavorite = item.id in favorites)
        }
    }
}

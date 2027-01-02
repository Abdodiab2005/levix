package net.leviro.levix.media

import androidx.lifecycle.ViewModel
import androidx.lifecycle.viewModelScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.Job
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import kotlinx.coroutines.isActive
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MediaHubViewModel : ViewModel() {
    private val mutableItems = MutableStateFlow<List<MediaItem>>(emptyList())
    val items: StateFlow<List<MediaItem>> = mutableItems

    private val mutableLoading = MutableStateFlow(false)
    val loading: StateFlow<Boolean> = mutableLoading

    private val mutableHasFullScan = MutableStateFlow(false)
    val hasFullScan: StateFlow<Boolean> = mutableHasFullScan

    private val mutableGrants = MutableStateFlow(MediaRepository.GrantState())
    val grants: StateFlow<MediaRepository.GrantState> = mutableGrants

    val selection = SelectionState()
    var lastScan = 0L
        private set

    private var job: Job? = null
    private var grantCheckJob: Job? = null
    private var scanSeq = 0
    private var runningFullWalk = false
    private var loadedCacheFromDisk = false

    /** Last completed full tree result, reused for MediaStore-only refreshes. */
    private var cachedTree: List<MediaItem>? = null
    private var cachedTreeGrants: Set<String> = emptySet()

    /** SAF rows from the last completed scan, kept in partial results until the end. */
    private var previousSaf: List<MediaItem> = emptyList()
    @Volatile
    private var liveItems: List<MediaItem> = emptyList()
    @Volatile
    private var favoriteCopies: List<FavoriteStatusCopy> = emptyList()
    private var pendingStoreChange = false

    fun liveItems(): List<MediaItem> = liveItems

    private data class InitialLoad(
        val grants: MediaRepository.GrantState,
        val cache: SavedFullScan?,
        val store: List<MediaItem>,
        val favorites: Set<String>,
        val copies: List<FavoriteStatusCopy>,
    )

    /**
     * Runs a Media Hub scan according to [trigger]. Only [ScanTrigger.REFRESH_BUTTON]
     * and [ScanTrigger.GRANT_RESULT] may walk the full SAF tree (and only when
     * the view needs one); opening the screen, changing views, pull-to-refresh
     * and MediaStore changes reuse the last saved full scan and list only
     * MediaStore + `.Statuses`.
     */
    fun refresh(
        repo: MediaRepository,
        scope: MediaScope = MediaScope.STATUSES,
        category: String = "Statuses",
        trigger: ScanTrigger = ScanTrigger.OPEN,
    ) {
        val fullWalk = MediaLogic.shouldFullWalk(trigger, scope, category)
        when (trigger) {
            ScanTrigger.OPEN -> {
                if (job?.isActive == true) return
                if (System.currentTimeMillis() - lastScan < 30_000L) {
                    syncGrants(repo, scope, category)
                    return
                }
                start(repo, scope, category, fullWalk = false)
            }
            ScanTrigger.VIEW_CHANGE -> {
                if (job?.isActive == true) return
                if (lastScan == 0L) start(repo, scope, category, fullWalk = false)
            }
            ScanTrigger.PULL_TO_REFRESH -> {
                if (runningFullWalk && job?.isActive == true) return
                start(repo, scope, category, fullWalk = false)
            }
            ScanTrigger.MEDIA_STORE_CHANGE -> {
                if (job?.isActive == true) {
                    pendingStoreChange = true
                    return
                }
                start(repo, scope, category, fullWalk = false)
            }
            ScanTrigger.REFRESH_BUTTON -> {
                if (runningFullWalk && job?.isActive == true) return
                start(repo, scope, category, fullWalk = fullWalk)
            }
            ScanTrigger.GRANT_RESULT -> {
                start(repo, scope, category, fullWalk = fullWalk)
            }
        }
    }

    /** Scope or category change never starts a full SAF tree walk. */
    fun onViewChanged(repo: MediaRepository, scope: MediaScope, category: String) {
        refresh(repo, scope, category, ScanTrigger.VIEW_CHANGE)
    }

    /** MediaStore observer: never repeat the full tree walk. */
    fun onMediaStoreChanged(repo: MediaRepository, scope: MediaScope, category: String) {
        refresh(repo, scope, category, ScanTrigger.MEDIA_STORE_CHANGE)
    }

    private fun syncGrants(repo: MediaRepository, scope: MediaScope, category: String) {
        grantCheckJob?.cancel()
        grantCheckJob = viewModelScope.launch {
            val current = withContext(Dispatchers.IO) { repo.grantState() }
            if (job?.isActive == true) return@launch
            mutableGrants.value = current
            val cacheInvalid = cachedTree != null &&
                (current.revokedSources.isNotEmpty() ||
                    !MediaLogic.isScanCacheValid(cachedTreeGrants, current.grantUris))
            if (cacheInvalid) {
                clearMemoryCache()
                withContext(Dispatchers.IO) { repo.clearScanCache() }
                start(repo, scope, category, fullWalk = false)
            }
        }
    }

    private fun clearMemoryCache() {
        cachedTree = null
        cachedTreeGrants = emptySet()
        previousSaf = emptyList()
        mutableHasFullScan.value = false
    }

    private fun start(
        repo: MediaRepository,
        scope: MediaScope,
        category: String,
        fullWalk: Boolean,
    ) {
        val seq = ++scanSeq
        grantCheckJob?.cancel()
        job?.cancel()
        runningFullWalk = fullWalk
        job = viewModelScope.launch {
            mutableLoading.value = true
            try {
                val initial = withContext(Dispatchers.IO) {
                    val currentGrants = repo.grantState()
                    val cache = if (!loadedCacheFromDisk) {
                        repo.loadScanCache(currentGrants)
                    } else if (cachedTree != null &&
                        (currentGrants.revokedSources.isNotEmpty() ||
                            !MediaLogic.isScanCacheValid(cachedTreeGrants, currentGrants.grantUris))
                    ) {
                        repo.clearScanCache()
                        null
                    } else {
                        null
                    }
                    InitialLoad(
                        grants = currentGrants,
                        cache = cache,
                        store = repo.queryMediaStore(),
                        favorites = repo.favorites(),
                        copies = repo.favoriteStatusCopies(),
                    )
                }
                val currentGrants = initial.grants
                val loadedCache = initial.cache
                val store = initial.store
                val favorites = initial.favorites
                favoriteCopies = initial.copies
                mutableGrants.value = currentGrants

                if (!loadedCacheFromDisk) {
                    loadedCacheFromDisk = true
                    if (loadedCache != null) {
                        cachedTree = loadedCache.items
                        cachedTreeGrants = loadedCache.grants
                        mutableHasFullScan.value = true
                    } else {
                        clearMemoryCache()
                    }
                } else if (cachedTree != null &&
                    (currentGrants.revokedSources.isNotEmpty() ||
                        !MediaLogic.isScanCacheValid(cachedTreeGrants, currentGrants.grantUris))
                ) {
                    clearMemoryCache()
                }

                val cached = cachedTree.orEmpty()
                val priorSaf = if (previousSaf.isNotEmpty()) previousSaf else cached
                // MediaStore rows plus the last saved full scan land before any SAF walk starts.
                val initialSaf = cached.filter { !it.isStatus }
                val initialLive = MediaLogic.mergeScan(store, initialSaf)
                liveItems = initialLive
                mutableItems.value = MediaLogic.mergeFavorites(
                    liveItems = initialLive,
                    markedFavorites = favorites,
                    statusCopies = favoriteCopies,
                    copyUri = repo::favoriteCopyUri,
                )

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
                    val partialLive = MediaLogic.mergePartial(store, fresh, priorSaf)
                    liveItems = partialLive
                    mutableItems.value = MediaLogic.mergeFavorites(
                        liveItems = partialLive,
                        markedFavorites = favorites,
                        statusCopies = favoriteCopies,
                        copyUri = repo::favoriteCopyUri,
                    )
                }

                val walkScope = if (fullWalk) MediaScope.ALL else MediaScope.STATUSES
                val walk = withContext(Dispatchers.IO) {
                    repo.walkTrees(walkScope, isCancelled = { !isActive }) { batch ->
                        accumulator.addBatch(batch)
                        publishPartial()
                    }
                }
                val walked = accumulator.current()
                if (walk.broken.isNotEmpty()) {
                    clearMemoryCache()
                }
                val saf = if (fullWalk) {
                    walked
                } else {
                    MediaLogic.reuseTree(cachedTree.orEmpty(), walked)
                }
                val (latestFavorites, latestCopies) = withContext(Dispatchers.IO) {
                    repo.favorites() to repo.favoriteStatusCopies()
                }
                favoriteCopies = latestCopies
                val finalLive = MediaLogic.mergeScan(store, saf)
                liveItems = finalLive
                val combined = MediaLogic.mergeFavorites(
                    liveItems = finalLive,
                    markedFavorites = latestFavorites,
                    statusCopies = latestCopies,
                    copyUri = repo::favoriteCopyUri,
                )
                mutableItems.value = combined
                if (fullWalk && walk.broken.isEmpty() && walk.walkedGrants.isNotEmpty()) {
                    withContext(Dispatchers.IO) {
                        repo.saveScanCache(walk.walkedGrants, walked)
                    }
                    cachedTree = walked
                    cachedTreeGrants = walk.walkedGrants
                    mutableHasFullScan.value = true
                }
                mutableGrants.value = withContext(Dispatchers.IO) { repo.grantState() }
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

    fun updateFavorites(
        favorites: Set<String>,
        copies: List<FavoriteStatusCopy>,
        copyUri: (FavoriteStatusCopy) -> String,
    ) {
        favoriteCopies = copies
        val merged = MediaLogic.mergeFavorites(liveItems, favorites, copies, copyUri)
        mutableItems.value = merged
        selection.prune(merged)
    }
}

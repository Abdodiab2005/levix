package net.leviro.levix.media

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
import java.io.InputStream
import java.security.MessageDigest
import java.time.Instant
import java.time.ZoneId
import java.util.Locale

enum class MediaType { IMAGE, VIDEO, VOICE, AUDIO, DOCUMENT, STICKER }
enum class MediaSource { WHATSAPP, WHATSAPP_BUSINESS, LEVIX_SAVED }

/** The two-option segment at the top of Media Hub: statuses only, or every WhatsApp file. */
enum class MediaScope { STATUSES, ALL }
enum class MediaFilter { ALL, TODAY, YESTERDAY, THIS_WEEK, LARGE, SAVED, FAVORITES }
enum class MediaSort { NEWEST, OLDEST, LARGEST, SMALLEST }

/** What started a Media Hub refresh. Only explicit rescans or grants walk the full SAF tree. */
enum class ScanTrigger {
    OPEN,
    VIEW_CHANGE,
    PULL_TO_REFRESH,
    MEDIA_STORE_CHANGE,
    REFRESH_BUTTON,
    GRANT_RESULT,
}

/** Persisted result of the last completed full SAF walk, storing only list fields. */
data class SavedFullScan(
    val grants: Set<String>,
    val items: List<MediaItem>,
)

/** How favoriting an item stores it: statuses copy bytes; everything else marks only. */
enum class FavoriteAction { COPY_STATUS, MARK_ONLY }

/** Metadata for one favorited WhatsApp status copied into app-private storage. */
data class FavoriteStatusCopy(
    val id: String,
    val originalId: String,
    val fileName: String,
    val displayName: String,
    val mimeType: String,
    val mediaType: MediaType,
    val size: Long,
    val dateAdded: Long,
    val dateModified: Long,
    val duration: Long,
    val source: MediaSource,
    val relativePath: String,
    val favoritedAt: Long,
) {
    fun toMediaItem(uri: String): MediaItem = MediaItem(
        id = id,
        uri = uri,
        displayName = displayName,
        mimeType = mimeType,
        mediaType = mediaType,
        size = size,
        dateAdded = dateAdded,
        dateModified = dateModified,
        duration = duration,
        source = source,
        relativePath = relativePath,
        isStatus = true,
        isSaved = false,
        isFavorite = true,
        isFavoriteCopy = true,
    )
}

data class MediaItem(
    val id: String,
    val uri: String,
    val displayName: String,
    val mimeType: String,
    val mediaType: MediaType,
    val size: Long,
    val dateAdded: Long,
    val dateModified: Long,
    val duration: Long,
    val source: MediaSource,
    val relativePath: String,
    val isStatus: Boolean,
    val isSaved: Boolean = false,
    val isFavorite: Boolean = false,
    val isFavoriteCopy: Boolean = false,
)

/** Paths are MediaStore relative paths or SAF document IDs, never raw file paths. */
object MediaLogic {
    /** WhatsApp's media folder names, lower case, matched as substrings. */
    private val FOLDERS = listOf(
        "images", "video", "audio", "voice notes", "animated gifs", "stickers", "documents",
    )
    private val THREE_COLUMN_CATEGORIES = setOf("Statuses", "Images", "Videos", "Stickers")
    private val SCOPE_DEPENDENT_CATEGORIES = setOf("All", "Saved")

    /**
     * Grid column count for Media Hub. Depends strictly on [category] and
     * [scope], never on search text, filters, or which items happen to be
     * visible — so searching or filtering never reflows or resizes thumbnails.
     */
    fun gridSpan(category: String, scope: MediaScope = MediaScope.ALL): Int = when {
        category in THREE_COLUMN_CATEGORIES -> 3
        category in SCOPE_DEPENDENT_CATEGORIES && scope == MediaScope.STATUSES -> 3
        else -> 2
    }

    fun source(path: String): MediaSource? {
        val normalized = path.lowercase(Locale.ROOT).replace('\\', '/')
        if (normalized.contains("levix/whatsapp")) return MediaSource.LEVIX_SAVED

        val business = normalized.contains("com.whatsapp.w4b") ||
            normalized.contains("whatsapp business")
        val regular = normalized.contains("com.whatsapp/") ||
            normalized.contains("whatsapp/media/")
        return when {
            business && normalized.contains("/media/") -> MediaSource.WHATSAPP_BUSINESS
            regular && normalized.contains("/media/") -> MediaSource.WHATSAPP
            else -> null
        }
    }

    fun isStatus(path: String): Boolean = path.lowercase(Locale.ROOT)
        .replace('\\', '/')
        .split('/')
        .any { it == ".statuses" }

    /**
     * True for one of WhatsApp's own media folders, and for anything inside
     * one. The SAF walk uses it both to decide what to descend into and to
     * decide what a file belongs to, so "WhatsApp Images/Sent/x.jpg" is media
     * while "Databases" and "Backups" are not.
     */
    fun mediaFolder(path: String): Boolean = path.lowercase(Locale.ROOT)
        .replace('\\', '/')
        .split('/')
        .any { segment ->
            segment.isNotBlank() && (segment == ".statuses" || FOLDERS.any { segment.contains(it) })
        }

    /**
     * True for the "Media" folder that sits directly inside the WhatsApp or
     * WhatsApp Business folder. A grant made one level too high lands there,
     * and the walk used to stop before it — so nothing was found at all.
     */
    fun mediaRootChild(path: String): Boolean {
        val normalized = path.lowercase(Locale.ROOT).replace('\\', '/').trimEnd('/')
        if (normalized.substringAfterLast('/') != "media") return false
        val parent = normalized.substringBeforeLast('/', "")
        return parent.substringAfterLast('/') == "whatsapp" ||
            parent.substringAfterLast('/') == "whatsapp business"
    }

    /** What the SAF walk may enter: a media folder, or WhatsApp's own "Media". */
    fun walkable(path: String): Boolean = mediaFolder(path) || mediaRootChild(path)

    /**
     * What the SAF walk may enter in a given scope. STATUSES only needs the
     * path to ".Statuses", so WhatsApp Images, Video, Documents and their
     * "Sent" subfolders are never listed.
     */
    fun walkable(path: String, scope: MediaScope): Boolean = when (scope) {
        MediaScope.ALL -> walkable(path)
        MediaScope.STATUSES -> mediaRootChild(path) || isStatus(path)
    }

    /** Documents need the tree even inside the STATUSES segment. */
    fun needsFullWalk(scope: MediaScope, category: String): Boolean =
        scope == MediaScope.ALL || category == "Documents"

    /**
     * Only the Refresh button and a folder/permission grant result may walk the
     * full SAF tree, and only when the current view needs one. Opening the
     * screen, changing tab/scope/category, pull-to-refresh and MediaStore
     * updates never start a full walk.
     */
    fun shouldFullWalk(trigger: ScanTrigger, scope: MediaScope, category: String): Boolean =
        needsFullWalk(scope, category) &&
            (trigger == ScanTrigger.REFRESH_BUTTON || trigger == ScanTrigger.GRANT_RESULT)

    /**
     * True when the current view relies on a full SAF scan, a folder grant is
     * active (not revoked), and no completed full scan is loaded yet.
     */
    fun needsFullScanPrompt(
        scope: MediaScope,
        category: String,
        hasFullScan: Boolean,
        hasGrantedTree: Boolean,
        hasRevokedTree: Boolean,
        loading: Boolean,
    ): Boolean = !loading &&
        !hasFullScan &&
        hasGrantedTree &&
        !hasRevokedTree &&
        needsFullWalk(scope, category)

    const val SCAN_CACHE_VERSION = 1
    const val MAX_SCAN_CACHE_ITEMS = 20_000
    const val MAX_SCAN_CACHE_BYTES = 4 * 1024 * 1024

    /**
     * A saved full scan stays valid only while the active folder grants still
     * match the grants that produced it. Removing a grant invalidates it.
     */
    fun isScanCacheValid(cachedGrants: Set<String>, activeGrants: Set<String>): Boolean =
        cachedGrants.isNotEmpty() && cachedGrants == activeGrants

    /**
     * Encodes a completed full scan as bounded UTF-8 JSON storing only the
     * metadata fields the list needs (no file content) plus its tree grant URIs.
     * When over [maxItems] or [maxBytes], keeps the newest items that fit.
     */
    fun encodeScanCache(
        scan: SavedFullScan,
        maxItems: Int = MAX_SCAN_CACHE_ITEMS,
        maxBytes: Int = MAX_SCAN_CACHE_BYTES,
    ): ByteArray? {
        if (maxItems < 0 || maxBytes <= 0) return null
        val grants = scan.grants.filter { it.isNotBlank() }.sorted()
        val header = buildString {
            append("{\"v\":")
            append(SCAN_CACHE_VERSION)
            append(",\"grants\":")
            append(JSONArray(grants).toString())
            append(",\"items\":[")
        }
        val footer = "]}"
        val headerBytes = header.toByteArray(Charsets.UTF_8)
        val footerBytes = footer.toByteArray(Charsets.UTF_8)
        if (headerBytes.size + footerBytes.size > maxBytes) return null

        val ordered = scan.items.sortedWith(
            compareByDescending<MediaItem> {
                it.dateModified.takeIf { date -> date > 0 } ?: it.dateAdded
            }.thenBy { it.id },
        )
        val out = StringBuilder(minOf(maxBytes, 64 * 1024))
        out.append(header)
        var used = headerBytes.size + footerBytes.size
        var count = 0
        for (item in ordered) {
            if (count >= maxItems) break
            val encoded = JSONObject()
                .put("id", item.id)
                .put("uri", item.uri)
                .put("name", item.displayName)
                .put("mime", item.mimeType)
                .put("type", item.mediaType.name)
                .put("size", item.size)
                .put("added", item.dateAdded)
                .put("mod", item.dateModified)
                .put("dur", item.duration)
                .put("src", item.source.name)
                .put("path", item.relativePath)
                .put("status", item.isStatus)
                .put("saved", item.isSaved)
                .toString()
            val extra = encoded.toByteArray(Charsets.UTF_8).size + if (count > 0) 1 else 0
            if (used + extra > maxBytes) break
            if (count > 0) out.append(',')
            out.append(encoded)
            used += extra
            count++
        }
        out.append(footer)
        return out.toString().toByteArray(Charsets.UTF_8)
    }

    /**
     * Parses a persisted full scan, returning null when the payload is corrupt,
     * oversized, has an unknown version, or contains malformed entries.
     */
    fun decodeScanCache(
        raw: ByteArray,
        maxItems: Int = MAX_SCAN_CACHE_ITEMS,
        maxBytes: Int = MAX_SCAN_CACHE_BYTES,
    ): SavedFullScan? {
        if (raw.isEmpty() || raw.size > maxBytes || maxItems < 0) return null
        return try {
            val root = JSONObject(String(raw, Charsets.UTF_8))
            if (jsonLong(root, "v") != SCAN_CACHE_VERSION.toLong()) return null

            val grantsArray = root.opt("grants") as? JSONArray ?: return null
            val grants = LinkedHashSet<String>(grantsArray.length())
            for (i in 0 until grantsArray.length()) {
                val uri = grantsArray.opt(i) as? String ?: return null
                if (uri.isBlank()) return null
                grants.add(uri)
            }

            val itemsArray = root.opt("items") as? JSONArray ?: return null
            if (itemsArray.length() > maxItems) return null
            val items = ArrayList<MediaItem>(itemsArray.length())
            for (i in 0 until itemsArray.length()) {
                val entry = itemsArray.opt(i) as? JSONObject ?: return null
                val id = jsonString(entry, "id")?.takeIf { it.isNotBlank() } ?: return null
                val uri = jsonString(entry, "uri")?.takeIf { it.isNotBlank() } ?: return null
                val name = jsonString(entry, "name") ?: return null
                val mime = jsonString(entry, "mime") ?: return null
                val typeName = jsonString(entry, "type") ?: return null
                val mediaType = MediaType.entries.firstOrNull { it.name == typeName } ?: return null
                val size = jsonLong(entry, "size")?.takeIf { it >= 0 } ?: return null
                val added = jsonLong(entry, "added") ?: return null
                val mod = jsonLong(entry, "mod") ?: return null
                val dur = jsonLong(entry, "dur")?.takeIf { it >= 0 } ?: return null
                val srcName = jsonString(entry, "src") ?: return null
                val source = MediaSource.entries.firstOrNull { it.name == srcName } ?: return null
                val path = jsonString(entry, "path") ?: return null
                val isStatus = entry.opt("status") as? Boolean ?: return null
                val isSaved = entry.opt("saved") as? Boolean ?: return null
                items.add(
                    MediaItem(
                        id = id,
                        uri = uri,
                        displayName = name,
                        mimeType = mime,
                        mediaType = mediaType,
                        size = size,
                        dateAdded = added,
                        dateModified = mod,
                        duration = dur,
                        source = source,
                        relativePath = path,
                        isStatus = isStatus,
                        isSaved = isSaved,
                        isFavorite = false,
                    ),
                )
            }
            SavedFullScan(grants = grants, items = items)
        } catch (_: Exception) {
            null
        }
    }

    private fun jsonString(obj: JSONObject, key: String): String? = obj.opt(key) as? String

    private fun jsonLong(obj: JSONObject, key: String): Long? = when (val value = obj.opt(key)) {
        is Long -> value
        is Int -> value.toLong()
        else -> null
    }

    /** Stable order that visits ".Statuses" (and anything under it) first. */
    fun <T> statusFirst(entries: List<T>, pathOf: (T) -> String): List<T> =
        entries.sortedByDescending { isStatus(pathOf(it)) }

    /** Key used to dedupe SAF rows against MediaStore rows during a scan. */
    fun scanDuplicateKey(item: MediaItem): String =
        "${item.source.name}|${item.displayName}|${item.size}|${item.isStatus}"

    /** Merge one SAF batch into an index, base-first, deduping with [scanDuplicateKey]. */
    fun mergeScan(base: List<MediaItem>, incoming: List<MediaItem>): List<MediaItem> {
        val result = LinkedHashMap<String, MediaItem>()
        base.forEach { result[it.id] = it }
        val keys = base.mapTo(hashSetOf()) { scanDuplicateKey(it) }
        incoming.forEach { item ->
            if (keys.add(scanDuplicateKey(item))) result[item.id] = item
        }
        return result.values.toList()
    }

    /**
     * Incremental dedupe of SAF batches against MediaStore: one map and one
     * key set, so each batch costs O(batch) instead of rebuilding the index.
     */
    class ScanAccumulator(store: List<MediaItem>) {
        private val seen = store.mapTo(hashSetOf()) { scanDuplicateKey(it) }
        private val found = LinkedHashMap<String, MediaItem>()

        fun addBatch(batch: List<MediaItem>) {
            for (item in batch) {
                if (seen.add(scanDuplicateKey(item))) found[item.id] = item
            }
        }

        fun current(): List<MediaItem> = found.values.toList()
    }

    /** Partial result: MediaStore + this scan's SAF + previous SAF, deduped. */
    fun mergePartial(
        store: List<MediaItem>,
        freshSaf: List<MediaItem>,
        previousSaf: List<MediaItem>,
    ): List<MediaItem> {
        val result = LinkedHashMap<String, MediaItem>()
        val keys = HashSet<String>()
        for (item in store) if (keys.add(scanDuplicateKey(item))) result[item.id] = item
        for (item in freshSaf) if (keys.add(scanDuplicateKey(item))) result[item.id] = item
        for (item in previousSaf) {
            if (keys.add(scanDuplicateKey(item)) && !result.containsKey(item.id)) {
                result[item.id] = item
            }
        }
        return result.values.toList()
    }

    /**
     * Favoriting a status (a file from `.Statuses`) copies its bytes because
     * WhatsApp expires statuses after 24 hours. Any other photo, video or file
     * is only marked in place.
     */
    fun favoriteAction(item: MediaItem): FavoriteAction =
        if (item.isStatus || isStatus(item.relativePath)) FavoriteAction.COPY_STATUS
        else FavoriteAction.MARK_ONLY

    private fun matchesStatusCopy(item: MediaItem, copy: FavoriteStatusCopy): Boolean =
        item.id == copy.id ||
            item.id == copy.originalId ||
            (
                item.isStatus &&
                    !item.isFavoriteCopy &&
                    item.source == copy.source &&
                    item.displayName.equals(copy.displayName, ignoreCase = true) &&
                    (item.size <= 0L || copy.size <= 0L || item.size == copy.size)
            )

    fun findStatusCopy(
        item: MediaItem,
        copies: List<FavoriteStatusCopy>,
    ): FavoriteStatusCopy? = copies.firstOrNull { copy -> matchesStatusCopy(item, copy) }

    fun hasLiveOriginal(
        copy: FavoriteStatusCopy,
        liveItems: List<MediaItem>,
    ): Boolean = liveItems.any { item -> !item.isFavoriteCopy && matchesStatusCopy(item, copy) }

    /**
     * Removing a status copy whose original is no longer present in [liveItems]
     * would delete the last copy on this phone, so the UI must ask first.
     */
    fun needsRemoveFavoriteConfirmation(
        item: MediaItem,
        liveItems: List<MediaItem>,
        statusCopies: List<FavoriteStatusCopy>,
    ): Boolean {
        val copy = findStatusCopy(item, statusCopies) ?: return false
        return !hasLiveOriginal(copy, liveItems)
    }

    /**
     * Merges live scanned items with mark-only favorites and stored status
     * copies. Live items matching a stored status copy are marked favorite
     * without duplication; stored copies whose original is gone are appended as
     * synthetic favorite items backed by [copyUri].
     */
    fun mergeFavorites(
        liveItems: List<MediaItem>,
        markedFavorites: Set<String>,
        statusCopies: List<FavoriteStatusCopy>,
        copyUri: (FavoriteStatusCopy) -> String,
    ): List<MediaItem> {
        val result = ArrayList<MediaItem>(liveItems.size + statusCopies.size)
        val matchedCopyIds = HashSet<String>()
        for (item in liveItems) {
            val copy = findStatusCopy(item, statusCopies)
            if (copy != null) matchedCopyIds.add(copy.id)
            val fav = item.id in markedFavorites || copy != null
            result.add(if (item.isFavorite == fav) item else item.copy(isFavorite = fav))
        }
        for (copy in statusCopies) {
            if (copy.id in matchedCopyIds) continue
            val uri = copyUri(copy)
            if (uri.isBlank()) continue
            result.add(copy.toMediaItem(uri))
        }
        return result
    }

    fun withFavorites(items: List<MediaItem>, favorites: Set<String>): List<MediaItem> =
        mergeFavorites(items, favorites, emptyList()) { "" }

    const val FAVORITE_INDEX_VERSION = 1

    fun encodeFavoriteCopies(copies: List<FavoriteStatusCopy>): ByteArray {
        val array = JSONArray()
        for (copy in copies) {
            array.put(
                JSONObject()
                    .put("id", copy.id)
                    .put("orig", copy.originalId)
                    .put("file", copy.fileName)
                    .put("name", copy.displayName)
                    .put("mime", copy.mimeType)
                    .put("type", copy.mediaType.name)
                    .put("size", copy.size)
                    .put("added", copy.dateAdded)
                    .put("mod", copy.dateModified)
                    .put("dur", copy.duration)
                    .put("src", copy.source.name)
                    .put("path", copy.relativePath)
                    .put("favAt", copy.favoritedAt),
            )
        }
        return JSONObject()
            .put("v", FAVORITE_INDEX_VERSION)
            .put("items", array)
            .toString()
            .toByteArray(Charsets.UTF_8)
    }

    fun decodeFavoriteCopies(raw: ByteArray): List<FavoriteStatusCopy> {
        if (raw.isEmpty()) return emptyList()
        return try {
            val root = JSONObject(String(raw, Charsets.UTF_8))
            if (jsonLong(root, "v") != FAVORITE_INDEX_VERSION.toLong()) return emptyList()
            val array = root.opt("items") as? JSONArray ?: return emptyList()
            val out = ArrayList<FavoriteStatusCopy>(array.length())
            for (i in 0 until array.length()) {
                val entry = array.opt(i) as? JSONObject ?: continue
                val id = jsonString(entry, "id")?.takeIf { it.isNotBlank() } ?: continue
                val orig = jsonString(entry, "orig")?.takeIf { it.isNotBlank() } ?: continue
                val fileName = jsonString(entry, "file")
                    ?.takeIf { FavoriteStatusStore.isSafeFileName(it) } ?: continue
                val name = jsonString(entry, "name") ?: continue
                val mime = jsonString(entry, "mime") ?: continue
                val typeName = jsonString(entry, "type") ?: continue
                val mediaType = MediaType.entries.firstOrNull { it.name == typeName } ?: continue
                val size = jsonLong(entry, "size")?.takeIf { it >= 0 } ?: continue
                val added = jsonLong(entry, "added") ?: continue
                val mod = jsonLong(entry, "mod") ?: continue
                val dur = jsonLong(entry, "dur")?.takeIf { it >= 0 } ?: continue
                val srcName = jsonString(entry, "src") ?: continue
                val source = MediaSource.entries.firstOrNull { it.name == srcName } ?: continue
                val path = jsonString(entry, "path") ?: continue
                val favAt = jsonLong(entry, "favAt") ?: 0L
                out.add(
                    FavoriteStatusCopy(
                        id = id,
                        originalId = orig,
                        fileName = fileName,
                        displayName = name,
                        mimeType = mime,
                        mediaType = mediaType,
                        size = size,
                        dateAdded = added,
                        dateModified = mod,
                        duration = dur,
                        source = source,
                        relativePath = path,
                        favoritedAt = favAt,
                    ),
                )
            }
            out
        } catch (_: Exception) {
            emptyList()
        }
    }

    /**
     * On a MediaStore-only refresh, reuse the last full tree for non-status
     * files and take statuses from the cheap fresh status walk.
     */
    fun reuseTree(cached: List<MediaItem>, freshStatuses: List<MediaItem>): List<MediaItem> =
        freshStatuses + cached.filter { !it.isStatus }

    /** The saved duration choice, or [MediaScope.STATUSES] when unset or unknown. */
    fun parseScope(raw: String?): MediaScope =
        if (raw.equals(MediaScope.ALL.name, ignoreCase = true)) MediaScope.ALL else MediaScope.STATUSES

    /**
     * What one measured duration belongs to: a file at one size and one
     * modification time. Rescans reuse it instead of reopening the file.
     */
    fun durationKey(item: MediaItem): String =
        "${item.uri}|${item.size}|${item.dateModified}"

    /**
     * What Sticker Studio can be asked to do with an item, or NONE when the
     * item has no business becoming a sticker.
     *
     * A WhatsApp sticker is already a WebP that fits the canvas, so it is only
     * added to the library. Anything else that is a picture or a clip is
     * opened in the converter, which frames and re-encodes it. Voice notes,
     * audio and documents have no sticker form at all, and an image whose size
     * the store did not report cannot be checked against the 16 MB upload cap
     * up front, so it is refused rather than handed over.
     */
    fun stickerIntent(item: MediaItem): StickerIntent {
        if (item.size <= 0 || item.size > PendingStickers.MAX_BYTES) return StickerIntent.NONE
        return when (item.mediaType) {
            MediaType.STICKER -> StickerIntent.SAVE
            MediaType.IMAGE, MediaType.VIDEO -> StickerIntent.CREATE
            MediaType.VOICE, MediaType.AUDIO, MediaType.DOCUMENT -> StickerIntent.NONE
        }
    }

    /** True when the item can be offered as a sticker at all. */
    fun stickerable(item: MediaItem): Boolean = stickerIntent(item) != StickerIntent.NONE

    fun type(path: String, mime: String): MediaType {
        val normalized = path.lowercase(Locale.ROOT)
        return when {
            "sticker" in normalized -> MediaType.STICKER
            "voice notes" in normalized || "voice note" in normalized -> MediaType.VOICE
            "document" in normalized -> MediaType.DOCUMENT
            "animated gifs" in normalized -> MediaType.VIDEO
            "video" in normalized -> MediaType.VIDEO
            "audio" in normalized -> MediaType.AUDIO
            "image" in normalized || isStatus(path) && mime.startsWith("image/") -> MediaType.IMAGE
            mime.startsWith("video/") -> MediaType.VIDEO
            mime.startsWith("audio/") -> MediaType.AUDIO
            mime.startsWith("image/") -> MediaType.IMAGE
            else -> MediaType.DOCUMENT
        }
    }

    fun duplicateKey(item: MediaItem): String = listOf(
        item.source.name,
        item.displayName.lowercase(Locale.ROOT),
        item.size,
        item.dateModified.takeIf { it > 0 } ?: 0,
    ).joinToString("|")

    fun duplicateExists(
        item: MediaItem,
        library: List<MediaItem>,
        indexedCopyExists: Boolean,
    ): Boolean = item.isSaved || indexedCopyExists || library.any {
        it.isSaved && it.displayName.equals(item.displayName, true) && it.size == item.size
    }

    fun deleteCandidates(items: List<MediaItem>): List<MediaItem> = items.filter {
        it.isSaved && it.source == MediaSource.LEVIX_SAVED
    }

    fun visible(
        items: List<MediaItem>,
        category: String,
        scope: MediaScope,
        source: MediaSource?,
        filter: MediaFilter,
        sort: MediaSort,
        search: String,
        now: Instant,
        zone: ZoneId,
    ): List<MediaItem> {
        val today = now.atZone(zone).toLocalDate()
        val weekStart = today.minusDays((today.dayOfWeek.value - 1).toLong())
        val query = search.trim().lowercase(Locale.ROOT)

        return items.asSequence()
            .filter { source == null || it.source == source || category == "Saved" && it.isSaved }
            .filter { scope == MediaScope.ALL || category == "Favorites" || it.isStatus }
            .filter { !it.isFavoriteCopy || category == "Favorites" || filter == MediaFilter.FAVORITES }
            .filter { item ->
                when (category) {
                    "Statuses" -> item.isStatus
                    "Images" -> item.mediaType == MediaType.IMAGE
                    "Videos" -> item.mediaType == MediaType.VIDEO
                    "Voice notes" -> item.mediaType == MediaType.VOICE
                    "Audio" -> item.mediaType == MediaType.AUDIO
                    "Documents" -> item.mediaType == MediaType.DOCUMENT
                    "Stickers" -> item.mediaType == MediaType.STICKER
                    "Saved" -> item.isSaved
                    "Favorites" -> item.isFavorite
                    else -> true
                }
            }
            .filter { item ->
                val seconds = item.dateModified.takeIf { it > 0 } ?: item.dateAdded
                val day = Instant.ofEpochSecond(seconds).atZone(zone).toLocalDate()
                when (filter) {
                    MediaFilter.ALL -> true
                    MediaFilter.TODAY -> day == today
                    MediaFilter.YESTERDAY -> day == today.minusDays(1)
                    MediaFilter.THIS_WEEK -> !day.isBefore(weekStart) && !day.isAfter(today)
                    MediaFilter.LARGE -> item.size >= 10L * 1024 * 1024
                    MediaFilter.SAVED -> item.isSaved
                    MediaFilter.FAVORITES -> item.isFavorite
                }
            }
            .filter { item ->
                if (query.isEmpty()) return@filter true
                val seconds = item.dateModified.takeIf { it > 0 } ?: item.dateAdded
                val date = Instant.ofEpochSecond(seconds).atZone(zone).toLocalDate().toString()
                item.displayName.lowercase(Locale.ROOT).contains(query) ||
                    item.mediaType.name.lowercase(Locale.ROOT).contains(query) ||
                    date.contains(query)
            }
            .sortedWith(
                when (sort) {
                    MediaSort.NEWEST -> compareByDescending<MediaItem> {
                        it.dateModified.takeIf { date -> date > 0 } ?: it.dateAdded
                    }.thenBy { it.id }
                    MediaSort.OLDEST -> compareBy<MediaItem> {
                        it.dateModified.takeIf { date -> date > 0 } ?: it.dateAdded
                    }.thenBy { it.id }
                    MediaSort.LARGEST -> compareByDescending<MediaItem> { it.size }.thenBy { it.id }
                    MediaSort.SMALLEST -> compareBy<MediaItem> { it.size }.thenBy { it.id }
                },
            )
            .toList()
    }

    data class Insights(
        val totalBytes: Long,
        val count: Int,
        val byType: Map<MediaType, Long>,
        val largest: List<MediaItem>,
        val recent: List<MediaItem>,
    )

    fun insights(items: List<MediaItem>): Insights {
        val original = items.filter { !it.isSaved && !it.isFavoriteCopy }
        return Insights(
            totalBytes = original.sumOf { it.size.coerceAtLeast(0) },
            count = original.size,
            byType = original.groupBy { it.mediaType }
                .mapValues { (_, group) -> group.sumOf { it.size.coerceAtLeast(0) } },
            largest = original.sortedByDescending { it.size }.take(5),
            recent = original.sortedByDescending { it.dateAdded }.take(5),
        )
    }
}

class SelectionState {
    private val ids = linkedSetOf<String>()

    val selected: Set<String> get() = ids.toSet()
    val active: Boolean get() = ids.isNotEmpty()

    fun toggle(id: String) {
        if (!ids.add(id)) ids.remove(id)
    }

    fun selectAll(items: List<MediaItem>) {
        ids.addAll(items.map { it.id })
    }

    fun clear() {
        ids.clear()
    }

    fun prune(items: List<MediaItem>) {
        ids.retainAll(items.mapTo(hashSetOf()) { it.id })
    }
}

/**
 * App-private file store for the last completed full SAF scan. Writes
 * atomically via a sibling temp file, enforces [maxBytes]/[maxItems], and
 * ignores missing or corrupt files.
 */
class ScanCacheStore(
    private val file: File,
    private val maxItems: Int = MediaLogic.MAX_SCAN_CACHE_ITEMS,
    private val maxBytes: Int = MediaLogic.MAX_SCAN_CACHE_BYTES,
) {
    @Synchronized
    fun load(): SavedFullScan? {
        if (!file.isFile) return null
        val length = file.length()
        if (length <= 0L || length > maxBytes.toLong()) return null
        return try {
            MediaLogic.decodeScanCache(file.readBytes(), maxItems = maxItems, maxBytes = maxBytes)
        } catch (_: Exception) {
            null
        }
    }

    @Synchronized
    fun save(scan: SavedFullScan): Boolean {
        val bytes = MediaLogic.encodeScanCache(scan, maxItems = maxItems, maxBytes = maxBytes)
            ?: return false
        val parent = file.parentFile ?: return false
        val temp = File(parent, "${file.name}.tmp")
        return try {
            if (!parent.exists() && !parent.mkdirs()) return false
            FileOutputStream(temp).use { out ->
                out.write(bytes)
                out.flush()
                try {
                    out.fd.sync()
                } catch (_: IOException) {
                    // Atomic rename still protects against partial writes if fsync is unsupported.
                }
            }
            if (temp.renameTo(file)) {
                true
            } else {
                temp.delete()
                false
            }
        } catch (_: Exception) {
            temp.delete()
            false
        }
    }

    @Synchronized
    fun clear() {
        try {
            if (file.exists()) file.delete()
        } catch (_: Exception) {
            // Best-effort cleanup.
        }
        try {
            val parent = file.parentFile ?: return
            val temp = File(parent, "${file.name}.tmp")
            if (temp.exists()) temp.delete()
        } catch (_: Exception) {
            // Best-effort cleanup.
        }
    }
}

/**
 * App-private store for favorited WhatsApp statuses under
 * `noBackupFilesDir/levix-fav`, keeping its index in a sibling file outside the
 * FileProvider-exposed media directory. Writes media bytes and index updates
 * atomically via sibling temp files and checks free space before copying.
 */
class FavoriteStatusStore(
    private val dir: File,
    private val indexFile: File,
    private val minFreeBytes: Long = DEFAULT_FREE_SPACE_MARGIN_BYTES,
) {
    enum class CopyOutcome { COPIED, ALREADY_EXISTS, NO_SPACE, FAILED }

    @Synchronized
    fun load(): List<FavoriteStatusCopy> {
        if (!indexFile.isFile) return emptyList()
        val parsed = try {
            MediaLogic.decodeFavoriteCopies(indexFile.readBytes())
        } catch (_: Exception) {
            return emptyList()
        }
        return parsed.filter { copy ->
            isSafeFileName(copy.fileName) && File(dir, copy.fileName).isFile
        }
    }

    fun fileFor(copy: FavoriteStatusCopy): File? {
        if (!isSafeFileName(copy.fileName)) return null
        return File(dir, copy.fileName)
    }

    @Synchronized
    fun copyStatus(
        item: MediaItem,
        openInput: () -> InputStream?,
        nowSeconds: Long = System.currentTimeMillis() / 1000L,
        availableBytes: () -> Long = { defaultAvailableBytes() },
    ): Pair<CopyOutcome, FavoriteStatusCopy?> {
        val existing = load()
        val already = MediaLogic.findStatusCopy(item, existing)
        if (already != null && File(dir, already.fileName).isFile) {
            return CopyOutcome.ALREADY_EXISTS to already
        }
        if (!dir.exists() && !dir.mkdirs()) return CopyOutcome.FAILED to null

        val free = availableBytes()
        if (free >= 0L && item.size > 0L && free < item.size + minFreeBytes) {
            return CopyOutcome.NO_SPACE to null
        }

        val hash = sha256Prefix("${item.source.name}|${item.id}|${item.displayName}|${item.size}|$nowSeconds")
        val ext = safeExtension(item.displayName, item.mimeType)
        val fileName = "st_$hash.$ext"
        val target = File(dir, fileName)
        val temp = File(dir, "$fileName.tmp")

        var written = 0L
        try {
            val input = openInput() ?: return CopyOutcome.FAILED to null
            input.use { src ->
                FileOutputStream(temp).use { out ->
                    val buffer = ByteArray(16 * 1024)
                    while (true) {
                        val read = src.read(buffer)
                        if (read < 0) break
                        if (read > 0) {
                            out.write(buffer, 0, read)
                            written += read
                        }
                    }
                    out.flush()
                    try {
                        out.fd.sync()
                    } catch (_: IOException) {
                        // Atomic rename still protects against partial writes if fsync is unsupported.
                    }
                }
            }
            if (written <= 0L) {
                temp.delete()
                return CopyOutcome.FAILED to null
            }
            if (!temp.renameTo(target)) {
                temp.delete()
                return CopyOutcome.FAILED to null
            }
        } catch (error: IOException) {
            temp.delete()
            return if (isNoSpaceError(error, availableBytes())) {
                CopyOutcome.NO_SPACE to null
            } else {
                CopyOutcome.FAILED to null
            }
        } catch (_: Exception) {
            temp.delete()
            return CopyOutcome.FAILED to null
        }

        val copy = FavoriteStatusCopy(
            id = "fav:$hash",
            originalId = item.id,
            fileName = fileName,
            displayName = sanitizeMediaFileName(item.displayName),
            mimeType = item.mimeType.ifBlank { mimeForExtension(ext) },
            mediaType = item.mediaType,
            size = written,
            dateAdded = item.dateAdded.takeIf { it > 0 } ?: nowSeconds,
            dateModified = item.dateModified.takeIf { it > 0 } ?: nowSeconds,
            duration = item.duration.coerceAtLeast(0),
            source = item.source,
            relativePath = item.relativePath,
            favoritedAt = nowSeconds,
        )
        if (!writeIndex(existing + copy)) {
            target.delete()
            return CopyOutcome.FAILED to null
        }
        return CopyOutcome.COPIED to copy
    }

    @Synchronized
    fun remove(copyId: String): Boolean {
        val existing = load()
        val match = existing.firstOrNull { it.id == copyId } ?: return false
        val remaining = existing.filter { it.id != copyId }
        if (!writeIndex(remaining)) return false
        try {
            File(dir, match.fileName).delete()
        } catch (_: Exception) {
            // Index no longer references the file; best-effort cleanup.
        }
        return true
    }

    private fun writeIndex(copies: List<FavoriteStatusCopy>): Boolean {
        val bytes = MediaLogic.encodeFavoriteCopies(copies)
        val parent = indexFile.parentFile ?: return false
        val temp = File(parent, "${indexFile.name}.tmp")
        return try {
            if (!parent.exists() && !parent.mkdirs()) return false
            FileOutputStream(temp).use { out ->
                out.write(bytes)
                out.flush()
                try {
                    out.fd.sync()
                } catch (_: IOException) {
                    // Atomic rename still protects against partial writes if fsync is unsupported.
                }
            }
            if (temp.renameTo(indexFile)) {
                true
            } else {
                temp.delete()
                false
            }
        } catch (_: Exception) {
            temp.delete()
            false
        }
    }

    private fun defaultAvailableBytes(): Long =
        if (dir.exists()) dir.usableSpace else (dir.parentFile?.takeIf { it.exists() }?.usableSpace ?: -1L)

    companion object {
        const val DEFAULT_FREE_SPACE_MARGIN_BYTES = 1024L * 1024L

        fun isSafeFileName(name: String): Boolean =
            name.isNotBlank() &&
                !name.contains('/') &&
                !name.contains('\\') &&
                !name.contains("..") &&
                !name.startsWith('.') &&
                name.all { it.code >= 0x20 && it.code != 0x7f }

        internal fun isNoSpaceError(error: Throwable, availableBytes: Long): Boolean {
            var current: Throwable? = error
            while (current != null) {
                val msg = current.message?.lowercase(Locale.ROOT).orEmpty()
                if (
                    "enospc" in msg ||
                    "no space left" in msg ||
                    "not enough space" in msg ||
                    "disk quota" in msg
                ) {
                    return true
                }
                current = current.cause
            }
            return availableBytes in 0L until 65_536L
        }

        private fun sha256Prefix(input: String): String {
            val digest = MessageDigest.getInstance("SHA-256").digest(input.toByteArray(Charsets.UTF_8))
            return digest.joinToString("") { "%02x".format(Locale.ROOT, it.toInt() and 0xff) }.take(24)
        }

        private fun safeExtension(displayName: String, mimeType: String): String {
            val dot = displayName.lastIndexOf('.')
            if (dot in 1 until displayName.length - 1) {
                val ext = displayName.substring(dot + 1).lowercase(Locale.ROOT)
                if (ext.length in 1..8 && ext.all { it in 'a'..'z' || it in '0'..'9' }) {
                    return ext
                }
            }
            return when (mimeType.lowercase(Locale.ROOT)) {
                "image/jpeg", "image/jpg" -> "jpg"
                "image/png" -> "png"
                "image/webp" -> "webp"
                "image/gif" -> "gif"
                "video/mp4" -> "mp4"
                "video/3gpp" -> "3gp"
                "video/webm" -> "webm"
                else -> "bin"
            }
        }

        private fun mimeForExtension(ext: String): String = when (ext) {
            "jpg", "jpeg" -> "image/jpeg"
            "png" -> "image/png"
            "webp" -> "image/webp"
            "gif" -> "image/gif"
            "mp4" -> "video/mp4"
            "3gp" -> "video/3gpp"
            "webm" -> "video/webm"
            else -> "application/octet-stream"
        }
    }
}

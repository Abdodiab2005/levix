package net.leviro.levix.media

import org.json.JSONArray
import org.json.JSONObject
import java.io.File
import java.io.FileOutputStream
import java.io.IOException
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
)

/** Paths are MediaStore relative paths or SAF document IDs, never raw file paths. */
object MediaLogic {
    /** WhatsApp's media folder names, lower case, matched as substrings. */
    private val FOLDERS = listOf(
        "images", "video", "audio", "voice notes", "animated gifs", "stickers", "documents",
    )
    private val VISUAL_TYPES = setOf(MediaType.IMAGE, MediaType.VIDEO, MediaType.STICKER)
    private val THREE_COLUMN_CATEGORIES = setOf("Statuses", "Images", "Videos", "Stickers")
    private val MIXED_CATEGORIES = setOf("All", "Saved")

    /**
     * Grid column count for Media Hub. Every view is a grid: 3 columns for
     * visual categories (and non-empty All/Saved lists containing only visual
     * items), 2 columns for audio, voice notes, documents and mixed lists.
     */
    fun gridSpan(category: String, items: List<MediaItem>): Int = when {
        category in THREE_COLUMN_CATEGORIES -> 3
        category in MIXED_CATEGORIES &&
            items.isNotEmpty() &&
            items.all { it.mediaType in VISUAL_TYPES } -> 3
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

    fun withFavorites(items: List<MediaItem>, favorites: Set<String>): List<MediaItem> =
        items.map { it.copy(isFavorite = it.id in favorites) }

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
            .filter { scope == MediaScope.ALL || it.isStatus }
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
        val original = items.filter { !it.isSaved }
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

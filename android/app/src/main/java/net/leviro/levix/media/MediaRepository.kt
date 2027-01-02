package net.leviro.levix.media

import android.app.PendingIntent
import android.app.RecoverableSecurityException
import android.content.ContentResolver
import android.content.ContentUris
import android.content.ContentValues
import android.content.Context
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.DocumentsContract
import android.provider.MediaStore
import androidx.core.content.FileProvider
import androidx.core.content.edit
import androidx.core.net.toUri
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import kotlin.coroutines.cancellation.CancellationException

/** Query construction and row mapping are exercised with fake rows in local JVM tests. */
object MediaQuery {
    val roots = listOf(
        "Android/media/com.whatsapp/WhatsApp/Media/",
        "Android/media/com.whatsapp.w4b/WhatsApp Business/Media/",
        "WhatsApp/Media/",
        "WhatsApp Business/Media/",
    )
    val selection = roots.joinToString(" OR ", "(", ")") {
        "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?"
    }
    val args = roots.map { "$it%" }.toTypedArray()
    val projection = arrayOf(
        MediaStore.MediaColumns._ID,
        MediaStore.MediaColumns.DISPLAY_NAME,
        MediaStore.MediaColumns.MIME_TYPE,
        MediaStore.MediaColumns.SIZE,
        MediaStore.MediaColumns.DATE_ADDED,
        MediaStore.MediaColumns.DATE_MODIFIED,
        MediaStore.MediaColumns.RELATIVE_PATH,
    )

    interface Row {
        fun string(column: String): String?
        fun number(column: String): Long?
    }

    fun map(row: Row, uri: String): MediaItem? {
        val id = row.number(MediaStore.MediaColumns._ID) ?: return null
        val path = row.string(MediaStore.MediaColumns.RELATIVE_PATH) ?: return null
        val source = MediaLogic.source(path) ?: return null
        val mime = row.string(MediaStore.MediaColumns.MIME_TYPE).orEmpty()
        return MediaItem(
            id = "ms:$id",
            uri = uri,
            displayName = row.string(MediaStore.MediaColumns.DISPLAY_NAME).orEmpty(),
            mimeType = mime,
            mediaType = MediaLogic.type(path, mime),
            size = row.number(MediaStore.MediaColumns.SIZE) ?: 0,
            dateAdded = row.number(MediaStore.MediaColumns.DATE_ADDED) ?: 0,
            dateModified = row.number(MediaStore.MediaColumns.DATE_MODIFIED) ?: 0,
            duration = row.number(MediaStore.MediaColumns.DURATION) ?: 0,
            source = source,
            relativePath = path,
            isStatus = MediaLogic.isStatus(path),
            isSaved = source == MediaSource.LEVIX_SAVED,
        )
    }

    fun mapDocument(
        id: String,
        name: String,
        mime: String,
        size: Long,
        lastModifiedMs: Long,
        parentPath: String,
        source: MediaSource,
        uri: String,
    ): MediaItem? {
        if (name.startsWith(".")) return null
        if (!MediaLogic.mediaFolder(parentPath)) return null

        val path = "$parentPath/$name"
        val modifiedSeconds = lastModifiedMs / 1000
        return MediaItem(
            id = "saf:$id",
            uri = uri,
            displayName = name,
            mimeType = mime,
            mediaType = MediaLogic.type(path, mime),
            size = size,
            dateAdded = modifiedSeconds,
            dateModified = modifiedSeconds,
            duration = 0,
            source = source,
            relativePath = path,
            isStatus = MediaLogic.isStatus(path),
        )
    }
}

interface PermissionSource {
    fun has(uri: String): Boolean
}

fun validGrant(stored: String?, permissions: PermissionSource): Boolean =
    stored != null && permissions.has(stored)

interface ReadableMedia {
    @Throws(FileNotFoundException::class)
    fun open(uri: String): java.io.InputStream?
}

fun mediaAvailable(reader: ReadableMedia, uri: String): Boolean = try {
    reader.open(uri)?.use { true } ?: false
} catch (_: FileNotFoundException) {
    false
} catch (_: SecurityException) {
    false
} catch (_: IllegalArgumentException) {
    false
}

class MediaRepository(context: Context) {
    private val appContext = context.applicationContext
    private val resolver = appContext.contentResolver
    private val prefs = appContext.getSharedPreferences("media_hub", Context.MODE_PRIVATE)
    private val scanCache = ScanCacheStore(
        File(File(appContext.filesDir, "media_hub"), "last_scan.json"),
    )
    private val favoriteStatuses = FavoriteStatusStore(
        dir = File(appContext.noBackupFilesDir, "levix-fav"),
        indexFile = File(appContext.noBackupFilesDir, "levix-fav-index.json"),
    )
    private val favoriteIds get() = prefs.getStringSet("favorites", emptySet()).orEmpty()
    private val savedKeys get() = prefs.getStringSet("saved_keys", emptySet()).orEmpty()

    enum class FavoriteResult { ADDED, REMOVED, NO_SPACE, FAILED }

    data class GrantState(
        val activeGrants: Map<MediaSource, String> = emptyMap(),
        val revokedSources: Set<MediaSource> = emptySet(),
    ) {
        val grantUris: Set<String> get() = activeGrants.values.toSet()

        fun hasGrant(source: MediaSource?): Boolean = if (source == null) {
            activeGrants.isNotEmpty()
        } else {
            source in activeGrants
        }

        fun hasRevoked(source: MediaSource?): Boolean = if (source == null) {
            revokedSources.isNotEmpty()
        } else {
            source in revokedSources
        }
    }

    data class WalkResult(
        val items: List<MediaItem>,
        val walkedGrants: Set<String>,
        val broken: Set<MediaSource>,
    )

    @Volatile
    var brokenTrees: Set<MediaSource> = emptySet()
        private set

    val observedUris: List<Uri> = listOf(
        MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
        MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
        MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
        MediaStore.Downloads.EXTERNAL_CONTENT_URI,
        MediaStore.Files.getContentUri("external"),
    )

    fun favorites(): Set<String> = favoriteIds.toSet()

    fun favoriteStatusCopies(): List<FavoriteStatusCopy> = favoriteStatuses.load()

    fun favoriteCopyUri(copy: FavoriteStatusCopy): String {
        val file = favoriteStatuses.fileFor(copy) ?: return ""
        if (!file.isFile) return ""
        return try {
            FileProvider.getUriForFile(
                appContext,
                "${appContext.packageName}.fileprovider",
                file,
            ).toString()
        } catch (_: Exception) {
            ""
        }
    }

    /** The segment last picked at the top of Media Hub. Statuses is the default. */
    fun scope(): MediaScope = MediaLogic.parseScope(prefs.getString("scope", null))

    fun rememberScope(scope: MediaScope) {
        prefs.edit { putString("scope", scope.name) }
    }

    /**
     * Marks a normal media item or copies a `.Statuses` item atomically to
     * `noBackupFilesDir/levix-fav`. Must be called off the main thread.
     */
    fun addFavorite(item: MediaItem): FavoriteResult = when (MediaLogic.favoriteAction(item)) {
        FavoriteAction.COPY_STATUS -> {
            val (outcome, _) = favoriteStatuses.copyStatus(
                item = item,
                openInput = { resolver.openInputStream(item.uri.toUri()) },
            )
            when (outcome) {
                FavoriteStatusStore.CopyOutcome.COPIED,
                FavoriteStatusStore.CopyOutcome.ALREADY_EXISTS -> FavoriteResult.ADDED
                FavoriteStatusStore.CopyOutcome.NO_SPACE -> FavoriteResult.NO_SPACE
                FavoriteStatusStore.CopyOutcome.FAILED -> FavoriteResult.FAILED
            }
        }
        FavoriteAction.MARK_ONLY -> {
            val next = favoriteIds.toMutableSet()
            next.add(item.id)
            prefs.edit { putStringSet("favorites", next) }
            FavoriteResult.ADDED
        }
    }

    /**
     * Removes a favorite mark and deletes any stored status copy under
     * `noBackupFilesDir/levix-fav`. Must be called off the main thread.
     */
    fun removeFavorite(item: MediaItem): FavoriteResult {
        val copies = favoriteStatuses.load()
        val copy = MediaLogic.findStatusCopy(item, copies)
        if (copy != null && !favoriteStatuses.remove(copy.id)) {
            return FavoriteResult.FAILED
        }
        val next = favoriteIds.toMutableSet()
        var changed = next.remove(item.id)
        if (copy != null && next.remove(copy.originalId)) changed = true
        if (changed) prefs.edit { putStringSet("favorites", next) }
        return FavoriteResult.REMOVED
    }

    fun isReadable(uri: String): Boolean = mediaAvailable(
        object : ReadableMedia {
            override fun open(uri: String): java.io.InputStream? =
                resolver.openInputStream(uri.toUri())
        },
        uri,
    )

    fun savedTree(source: MediaSource): Uri? {
        val raw = prefs.getString("tree_${source.name}", null) ?: return null
        val allowed = validGrant(raw, object : PermissionSource {
            override fun has(uri: String): Boolean = resolver.persistedUriPermissions.any {
                it.uri.toString() == uri && it.isReadPermission
            }
        })
        if (!allowed) return null
        return try {
            raw.toUri()
        } catch (_: IllegalArgumentException) {
            null
        }
    }

    fun hadTree(source: MediaSource) = prefs.contains("tree_${source.name}")

    fun rememberTree(source: MediaSource, tree: Uri) {
        val previous = prefs.getString("tree_${source.name}", null)
        prefs.edit { putString("tree_${source.name}", tree.toString()) }
        if (previous != tree.toString()) scanCache.clear()
    }

    fun forgetTree(source: MediaSource) {
        prefs.edit { remove("tree_${source.name}") }
        scanCache.clear()
    }

    fun grantState(): GrantState {
        val active = linkedMapOf<MediaSource, String>()
        val revoked = linkedSetOf<MediaSource>()
        val broken = brokenTrees
        for (source in listOf(MediaSource.WHATSAPP, MediaSource.WHATSAPP_BUSINESS)) {
            val tree = savedTree(source)
            if (tree != null) {
                if (source in broken) revoked.add(source) else active[source] = tree.toString()
            } else if (hadTree(source) || source in broken) {
                revoked.add(source)
            }
        }
        return GrantState(active, revoked)
    }

    /**
     * Loads the last completed full scan from app-private storage, dropping it
     * if any folder grant was removed or changed.
     */
    fun loadScanCache(grants: GrantState = grantState()): SavedFullScan? {
        if (grants.revokedSources.isNotEmpty() || grants.grantUris.isEmpty()) {
            scanCache.clear()
            return null
        }
        val cached = scanCache.load() ?: return null
        if (!MediaLogic.isScanCacheValid(cached.grants, grants.grantUris)) {
            scanCache.clear()
            return null
        }
        return cached
    }

    fun saveScanCache(grants: Set<String>, items: List<MediaItem>): Boolean {
        if (grants.isEmpty()) return false
        return scanCache.save(SavedFullScan(grants = grants, items = items))
    }

    fun clearScanCache() {
        scanCache.clear()
    }

    /** MediaStore rows are available before any SAF tree walk begins. */
    fun queryMediaStore(): List<MediaItem> {
        val result = linkedMapOf<String, MediaItem>()
        val collections = listOf(
            "image" to MediaStore.Images.Media.EXTERNAL_CONTENT_URI,
            "video" to MediaStore.Video.Media.EXTERNAL_CONTENT_URI,
            "audio" to MediaStore.Audio.Media.EXTERNAL_CONTENT_URI,
            "files" to MediaStore.Files.getContentUri("external"),
        )
        for ((name, collection) in collections) {
            queryPaged(collection, name, MediaQuery.selection, MediaQuery.args) { item ->
                if (name != "files" || item.mediaType == MediaType.DOCUMENT) {
                    result[item.id] = item
                }
            }
        }

        // App-owned copies remain visible with selected-media access.
        val savedCollections = listOf(
            Triple("image", MediaStore.Images.Media.EXTERNAL_CONTENT_URI, "Pictures/Levix/WhatsApp/"),
            Triple("video", MediaStore.Video.Media.EXTERNAL_CONTENT_URI, "Movies/Levix/WhatsApp/"),
            Triple("audio", MediaStore.Audio.Media.EXTERNAL_CONTENT_URI, "Music/Levix/WhatsApp/"),
            Triple("files", MediaStore.Downloads.EXTERNAL_CONTENT_URI, "Download/Levix/WhatsApp/"),
        )
        for ((name, collection, path) in savedCollections) {
            queryPaged(
                collection,
                name,
                "${MediaStore.MediaColumns.RELATIVE_PATH} LIKE ?",
                arrayOf("$path%"),
            ) { item ->
                result[item.id] = item.copy(source = MediaSource.LEVIX_SAVED, isSaved = true)
            }
        }
        return result.values.toList()
    }

    /**
     * Walks the granted trees, publishing SAF items folder by folder (and in
     * batches of at most 100). Returns the complete tree result; [brokenTrees]
     * is updated only when the walk finishes without cancellation.
     */
    fun walkTrees(
        scope: MediaScope,
        isCancelled: () -> Boolean,
        onBatch: (List<MediaItem>) -> Unit,
    ): WalkResult {
        val result = mutableListOf<MediaItem>()
        val walkedGrants = linkedSetOf<String>()
        val broken = mutableSetOf<MediaSource>()
        brokenTrees = emptySet()
        for (source in listOf(MediaSource.WHATSAPP, MediaSource.WHATSAPP_BUSINESS)) {
            val tree = savedTree(source)
            if (tree == null) {
                if (hadTree(source)) broken.add(source)
                continue
            }
            try {
                scanTree(tree, source, scope, isCancelled) { batch ->
                    result.addAll(batch)
                    onBatch(batch)
                }
                walkedGrants.add(tree.toString())
            } catch (e: CancellationException) {
                throw e
            } catch (_: Exception) {
                broken.add(source)
            }
        }
        brokenTrees = broken
        if (broken.isNotEmpty()) scanCache.clear()
        return WalkResult(result, walkedGrants, broken)
    }

    private fun queryPaged(
        uri: Uri,
        collection: String,
        selection: String,
        args: Array<String>,
        add: (MediaItem) -> Unit,
    ) {
        var offset = 0
        val page = 250
        val columns = if (collection == "video" || collection == "audio") {
            MediaQuery.projection + MediaStore.MediaColumns.DURATION
        } else {
            MediaQuery.projection
        }
        var previousFirstId = -1L
        while (offset < 250_000) {
            val cursor = try {
                if (Build.VERSION.SDK_INT >= 30) {
                    resolver.query(uri, columns, Bundle().apply {
                        putString(ContentResolver.QUERY_ARG_SQL_SELECTION, selection)
                        putStringArray(ContentResolver.QUERY_ARG_SQL_SELECTION_ARGS, args)
                        putString(
                            ContentResolver.QUERY_ARG_SQL_SORT_ORDER,
                            "${MediaStore.MediaColumns.DATE_MODIFIED} DESC",
                        )
                        putInt(ContentResolver.QUERY_ARG_LIMIT, page)
                        putInt(ContentResolver.QUERY_ARG_OFFSET, offset)
                    }, null)
                } else {
                    resolver.query(
                        uri, columns, selection, args,
                        "${MediaStore.MediaColumns.DATE_MODIFIED} DESC LIMIT $page OFFSET $offset",
                    )
                }
            } catch (_: Exception) {
                null
            } ?: break

            val count = cursor.use { rows ->
                if (rows.moveToFirst()) {
                    val firstId = rows.getLong(rows.getColumnIndexOrThrow(MediaStore.MediaColumns._ID))
                    if (firstId == previousFirstId) return
                    previousFirstId = firstId
                    rows.moveToPosition(-1)
                }
                while (rows.moveToNext()) {
                    try {
                        val id = rows.getLong(rows.getColumnIndexOrThrow(MediaStore.MediaColumns._ID))
                        val item = MediaQuery.map(object : MediaQuery.Row {
                            override fun string(column: String): String? = rows.getColumnIndex(column)
                                .takeIf { it >= 0 }?.let(rows::getString)

                            override fun number(column: String): Long? = rows.getColumnIndex(column)
                                .takeIf { it >= 0 }?.let(rows::getLong)
                        }, ContentUris.withAppendedId(uri, id).toString())
                        if (item != null) add(item)
                    } catch (_: Exception) {
                        // A malformed row should not hide the rest of the page.
                    }
                }
                rows.count
            }
            offset += count
            if (count < page) break
        }
    }

    private fun scanTree(
        tree: Uri,
        source: MediaSource,
        scope: MediaScope,
        isCancelled: () -> Boolean,
        onBatch: (List<MediaItem>) -> Unit,
    ) {
        val rootId = DocumentsContract.getTreeDocumentId(tree)
        val root = DocumentsContract.buildDocumentUriUsingTree(tree, rootId)
        val rootExists = resolver.query(
            root,
            arrayOf(DocumentsContract.Document.COLUMN_DOCUMENT_ID),
            null, null, null,
        )?.use { it.moveToFirst() } == true
        if (!rootExists) throw FileNotFoundException()

        val folders = ArrayDeque<Pair<Uri, String>>()
        folders.add(root to rootId)
        var visited = 0
        val batch = mutableListOf<MediaItem>()
        fun emit() {
            if (batch.isNotEmpty()) {
                onBatch(batch.toList())
                batch.clear()
            }
        }
        while (folders.isNotEmpty() && visited < 100_000) {
            if (isCancelled()) throw CancellationException()
            val (parent, path) = folders.removeFirst()
            val children = DocumentsContract.buildChildDocumentsUriUsingTree(
                tree,
                DocumentsContract.getDocumentId(parent),
            )
            val cursor = try {
                resolver.query(children, arrayOf(
                    DocumentsContract.Document.COLUMN_DOCUMENT_ID,
                    DocumentsContract.Document.COLUMN_DISPLAY_NAME,
                    DocumentsContract.Document.COLUMN_MIME_TYPE,
                    DocumentsContract.Document.COLUMN_SIZE,
                    DocumentsContract.Document.COLUMN_LAST_MODIFIED,
                ), null, null, null)
            } catch (_: Exception) {
                null
            } ?: continue

            val dirs = mutableListOf<Pair<Uri, String>>()
            cursor.use { rows ->
                while (rows.moveToNext() && visited++ < 100_000) {
                    if (isCancelled()) throw CancellationException()
                    try {
                        val id = rows.getString(0)
                        val name = rows.getString(1).orEmpty()
                        val mime = rows.getString(2).orEmpty()
                        val document = DocumentsContract.buildDocumentUriUsingTree(tree, id)
                        val childPath = "$path/$name"
                        if (mime == DocumentsContract.Document.MIME_TYPE_DIR) {
                            // STATUSES enters only the path to ".Statuses";
                            // ALL enters every WhatsApp media folder plus
                            // whatever is nested under one ("Sent", months).
                            if (MediaLogic.walkable(childPath, scope)) dirs.add(document to childPath)
                        } else {
                            MediaQuery.mapDocument(
                                id = id,
                                name = name,
                                mime = mime,
                                size = if (rows.isNull(3)) 0 else rows.getLong(3),
                                lastModifiedMs = if (rows.isNull(4)) 0 else rows.getLong(4),
                                parentPath = path,
                                source = source,
                                uri = document.toString(),
                            )?.let(batch::add)
                            if (batch.size >= 100) emit()
                        }
                    } catch (_: Exception) {
                        // A file can vanish between the directory query and mapping.
                    }
                }
            }
            emit()
            if (dirs.isNotEmpty()) folders.addAll(0, MediaLogic.statusFirst(dirs) { it.second })
        }
    }

    enum class SaveResult { SAVED, ALREADY_SAVED, FAILED }

    fun save(item: MediaItem, all: List<MediaItem>): SaveResult {
        val key = MediaLogic.duplicateKey(item)
        val prior = prefs.getString("saved_uri_${key.hashCode()}", null)
        val exists = savedKeys.contains(key) && prior != null && try {
            resolver.query(prior.toUri(), arrayOf(MediaStore.MediaColumns._ID), null, null, null)
                ?.use { it.moveToFirst() } == true
        } catch (_: Exception) {
            false
        }
        if (MediaLogic.duplicateExists(item, all, exists)) return SaveResult.ALREADY_SAVED

        val (collection, path) = when (item.mediaType) {
            MediaType.IMAGE, MediaType.STICKER ->
                MediaStore.Images.Media.EXTERNAL_CONTENT_URI to "Pictures/Levix/WhatsApp/"
            MediaType.VIDEO ->
                MediaStore.Video.Media.EXTERNAL_CONTENT_URI to "Movies/Levix/WhatsApp/"
            MediaType.VOICE, MediaType.AUDIO ->
                MediaStore.Audio.Media.EXTERNAL_CONTENT_URI to "Music/Levix/WhatsApp/"
            MediaType.DOCUMENT ->
                MediaStore.Downloads.EXTERNAL_CONTENT_URI to "Download/Levix/WhatsApp/"
        }
        var target: Uri? = null
        return try {
            val values = ContentValues().apply {
                put(MediaStore.MediaColumns.DISPLAY_NAME, sanitizeMediaFileName(item.displayName))
                put(MediaStore.MediaColumns.MIME_TYPE, item.mimeType.ifBlank { "application/octet-stream" })
                put(MediaStore.MediaColumns.RELATIVE_PATH, path)
                put(MediaStore.MediaColumns.IS_PENDING, 1)
            }
            target = resolver.insert(collection, values) ?: return SaveResult.FAILED
            resolver.openInputStream(item.uri.toUri()).use { input ->
                if (input == null) throw FileNotFoundException()
                resolver.openOutputStream(target!!).use { output ->
                    if (output == null) throw IOException()
                    input.copyTo(output)
                }
            }
            resolver.update(
                target!!,
                ContentValues().apply { put(MediaStore.MediaColumns.IS_PENDING, 0) },
                null,
                null,
            )
            prefs.edit {
                putStringSet("saved_keys", savedKeys + key)
                putString("saved_uri_${key.hashCode()}", target.toString())
            }
            SaveResult.SAVED
        } catch (_: Exception) {
            target?.let {
                try {
                    resolver.delete(it, null, null)
                } catch (_: Exception) {
                    // The pending row may already have disappeared.
                }
            }
            SaveResult.FAILED
        }
    }

    data class DeleteOutcome(
        val success: Boolean,
        val needsConsent: Boolean = false,
        val consent: PendingIntent? = null,
    )

    fun deleteSaved(items: List<MediaItem>): DeleteOutcome {
        var all = true
        for (item in MediaLogic.deleteCandidates(items)) {
            try {
                if (resolver.delete(item.uri.toUri(), null, null) <= 0) all = false
            } catch (error: RecoverableSecurityException) {
                return DeleteOutcome(false, true, error.userAction.actionIntent)
            } catch (_: SecurityException) {
                return DeleteOutcome(false, true)
            } catch (_: Exception) {
                all = false
            }
        }
        return DeleteOutcome(all)
    }
}

/**
 * MediaStore DISPLAY_NAME must be a plain file name. A sender-controlled
 * name carrying "/" or ".." segments lets MediaStore/FUSE resolve a path
 * outside the fixed Levix RELATIVE_PATH, landing the sender's bytes at an
 * attacker-chosen location (security audit F-e699341f22). Keep only the
 * last path segment, drop traversal dots and control characters, and fall
 * back to a neutral name when nothing printable remains.
 */
internal fun sanitizeMediaFileName(raw: String): String {
    val segment = raw.substringAfterLast('/').substringAfterLast('\\')
    val cleaned = segment
        .replace("..", "")
        .filter { it.code >= 0x20 && it.code != 0x7f }
        .trim()
    return cleaned.ifBlank { "levix-media" }
}

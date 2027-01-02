package net.leviro.levix.media

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.ByteArrayInputStream
import java.io.File
import java.io.FileNotFoundException
import java.io.IOException
import java.io.InputStream
import java.nio.file.Files
import java.time.Instant
import java.time.ZoneId
import java.time.ZonedDateTime

class MediaLogicTest {
    private fun item(
        id: String,
        date: Long = 0,
        size: Long = 1,
        type: MediaType = MediaType.IMAGE,
        name: String = "$id.jpg",
        saved: Boolean = false,
        favorite: Boolean = false,
    ) = MediaItem(
        id = id,
        uri = "content://media/$id",
        displayName = name,
        mimeType = "image/jpeg",
        mediaType = type,
        size = size,
        dateAdded = date,
        dateModified = date,
        duration = 0,
        source = if (saved) MediaSource.LEVIX_SAVED else MediaSource.WHATSAPP,
        relativePath = "Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images/",
        isStatus = false,
        isSaved = saved,
        isFavorite = favorite,
    )

    @Test
    fun sourcePaths() {
        assertEquals(
            MediaSource.WHATSAPP,
            MediaLogic.source("Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images/Sent/"),
        )
        assertEquals(
            MediaSource.WHATSAPP_BUSINESS,
            MediaLogic.source("ANDROID/MEDIA/com.whatsapp.w4b/WhatsApp Business/Media/WhatsApp Business Video/"),
        )
        assertEquals(MediaSource.WHATSAPP, MediaLogic.source("WhatsApp/Media/WhatsApp Audio/"))
        assertEquals(
            MediaSource.WHATSAPP_BUSINESS,
            MediaLogic.source("WhatsApp Business/Media/WhatsApp Business Documents/"),
        )
        assertNull(MediaLogic.source("DCIM/Camera/"))
    }

    @Test
    fun businessSentFoldersClassify() {
        val root = "Android/media/com.whatsapp.w4b/WhatsApp Business/Media/"
        assertEquals(MediaSource.WHATSAPP_BUSINESS, MediaLogic.source("${root}WhatsApp Business Images/Sent/"))
        assertEquals(MediaType.IMAGE, MediaLogic.type("${root}WhatsApp Business Images/Sent/", "image/jpeg"))
        assertEquals(MediaType.VIDEO, MediaLogic.type("${root}WhatsApp Business Video/Sent/", "video/mp4"))
        assertEquals(MediaType.VOICE, MediaLogic.type("${root}WhatsApp Business Voice Notes/Sent/", "audio/ogg"))
        assertEquals(MediaType.DOCUMENT, MediaLogic.type("${root}WhatsApp Business Documents/Sent/", "application/pdf"))
    }

    @Test
    fun typesAndStatuses() {
        assertEquals(MediaType.VOICE, MediaLogic.type("WhatsApp Voice Notes/", "audio/ogg"))
        assertEquals(MediaType.STICKER, MediaLogic.type("WhatsApp Stickers/", "image/webp"))
        assertEquals(MediaType.DOCUMENT, MediaLogic.type("WhatsApp Documents/", "application/pdf"))
        assertEquals(MediaType.VIDEO, MediaLogic.type("WhatsApp Animated Gifs/", "image/gif"))
        assertEquals(MediaType.AUDIO, MediaLogic.type("unknown/", "audio/mpeg"))
        assertEquals(MediaType.IMAGE, MediaLogic.type("unknown/", "image/jpeg"))
        assertTrue(MediaLogic.isStatus("WhatsApp/Media/.Statuses/"))
        assertFalse(MediaLogic.isStatus("WhatsApp/Media/Statuses backup/"))
    }

    @Test
    fun duplicateKeyIsStableAndDistinct() {
        val original = item("a", 100, 5, name = "ONE.JPG")
        assertEquals(
            MediaLogic.duplicateKey(original),
            MediaLogic.duplicateKey(original.copy(displayName = "one.jpg", id = "other")),
        )
        assertNotEquals(MediaLogic.duplicateKey(original), MediaLogic.duplicateKey(original.copy(size = 6)))
        assertNotEquals(
            MediaLogic.duplicateKey(original),
            MediaLogic.duplicateKey(original.copy(source = MediaSource.WHATSAPP_BUSINESS)),
        )
        assertFalse(MediaLogic.duplicateExists(original, emptyList(), false))
        assertTrue(MediaLogic.duplicateExists(original, emptyList(), true))
        assertTrue(MediaLogic.duplicateExists(
            original,
            listOf(original.copy(isSaved = true, source = MediaSource.LEVIX_SAVED)),
            false,
        ))
    }

    @Test
    fun sorts() {
        val input = listOf(item("a", 1, 30), item("b", 3, 10), item("c", 2, 20))
        fun ids(sort: MediaSort) = MediaLogic.visible(
            input, "Images", MediaScope.ALL, null, MediaFilter.ALL, sort, "",
            Instant.ofEpochSecond(4), ZoneId.of("UTC"),
        ).map { it.id }
        assertEquals(listOf("b", "c", "a"), ids(MediaSort.NEWEST))
        assertEquals(listOf("a", "c", "b"), ids(MediaSort.OLDEST))
        assertEquals(listOf("a", "c", "b"), ids(MediaSort.LARGEST))
        assertEquals(listOf("b", "c", "a"), ids(MediaSort.SMALLEST))
    }

    @Test
    fun calendarFiltersCrossMidnightAndZone() {
        val zone = ZoneId.of("Asia/Tokyo")
        val now = ZonedDateTime.of(2026, 10, 5, 0, 10, 0, 0, zone).toInstant()
        fun at(day: Int, hour: Int) = ZonedDateTime.of(2026, 10, day, hour, 0, 0, 0, zone).toEpochSecond()
        val input = listOf(
            item("today", at(5, 0)),
            item("yesterday", at(4, 23)),
            item("lastWeek", at(3, 23)),
        )
        fun ids(filter: MediaFilter) = MediaLogic.visible(
            input, "Images", MediaScope.ALL, null, filter, MediaSort.NEWEST, "", now, zone,
        ).map { it.id }
        assertEquals(listOf("today"), ids(MediaFilter.TODAY))
        assertEquals(listOf("yesterday"), ids(MediaFilter.YESTERDAY))
        assertEquals(listOf("today"), ids(MediaFilter.THIS_WEEK))
        assertEquals(3, ids(MediaFilter.ALL).size)
        assertEquals(
            listOf("today", "yesterday"),
            MediaLogic.visible(
                input, "Images", MediaScope.ALL, null, MediaFilter.TODAY, MediaSort.NEWEST, "",
                now, ZoneId.of("UTC"),
            ).map { it.id },
        )
    }

    @Test
    fun otherFiltersAndSearch() {
        val input = listOf(
            item("large", 1, 11L * 1024 * 1024, name = "Holiday.JPG"),
            item("saved", 2, 2, saved = true),
            item("fav", 3, 3, favorite = true),
        )
        fun ids(filter: MediaFilter, query: String = "") = MediaLogic.visible(
            input, "Images", MediaScope.ALL, null, filter, MediaSort.NEWEST, query,
            Instant.ofEpochSecond(4), ZoneId.of("UTC"),
        ).map { it.id }
        assertEquals(listOf("large"), ids(MediaFilter.LARGE))
        assertEquals(listOf("saved"), ids(MediaFilter.SAVED))
        assertEquals(listOf("fav"), ids(MediaFilter.FAVORITES))
        assertEquals(listOf("large"), ids(MediaFilter.ALL, "holiday"))
        assertEquals(3, ids(MediaFilter.ALL, "image").size)
        assertEquals(3, ids(MediaFilter.ALL, "1970-01-01").size)
    }

    @Test
    fun selectionLifecycleAndRescan() {
        val selection = SelectionState()
        selection.toggle("a")
        assertTrue(selection.active)
        selection.toggle("a")
        assertFalse(selection.active)
        selection.selectAll(listOf(item("a"), item("b")))
        assertEquals(2, selection.selected.size)
        selection.prune(listOf(item("b")))
        assertEquals(setOf("b"), selection.selected)
        selection.prune(emptyList())
        assertFalse(selection.active)
        selection.selectAll(listOf(item("c")))
        selection.clear()
        assertTrue(selection.selected.isEmpty())
    }

    @Test
    fun deleteCandidatesExcludeWhatsAppOwnedFiles() {
        val own = item("own", saved = true)
        val whatsapp = item("source")
        val incorrectlyFlagged = whatsapp.copy(id = "flagged", isSaved = true)
        assertEquals(listOf(own), MediaLogic.deleteCandidates(listOf(own, whatsapp, incorrectlyFlagged)))
    }

    @Test
    fun storageInsights() {
        val data = listOf(
            item("a", 1, 5),
            item("b", 2, 9, MediaType.VIDEO),
            item("c", 3, 100, saved = true),
        )
        val insight = MediaLogic.insights(data)
        assertEquals(14, insight.totalBytes)
        assertEquals(2, insight.count)
        assertEquals(5L, insight.byType[MediaType.IMAGE])
        assertEquals("b", insight.largest.first().id)
        assertEquals("b", insight.recent.first().id)
    }

    private fun row(id: Long, path: String, name: String, mime: String): MediaQuery.Row =
        object : MediaQuery.Row {
            override fun string(column: String): String? = when (column) {
                "relative_path" -> path
                "_display_name" -> name
                "mime_type" -> mime
                else -> null
            }

            override fun number(column: String): Long? = when (column) {
                "_id" -> id
                "_size" -> 100
                else -> 0
            }
        }

    @Test
    fun queryBuilderAndRowMapping() {
        assertEquals(4, MediaQuery.args.size)
        assertTrue(MediaQuery.selection.contains("relative_path"))
        val mapped = MediaQuery.map(
            row(42, "WhatsApp Business/Media/.Statuses/", "status.mp4", "video/mp4"),
            "content://media/42",
        )!!
        assertEquals("ms:42", mapped.id)
        assertEquals(MediaSource.WHATSAPP_BUSINESS, mapped.source)
        assertTrue(mapped.isStatus)
        assertEquals(MediaType.VIDEO, mapped.mediaType)
    }

    @Test
    fun stickerRowsFromImagesAndFilesHaveOneId() {
        val source = "WhatsApp/Media/WhatsApp Stickers/"
        val image = MediaQuery.map(row(81, source, "sticker.webp", "image/webp"), "content://images/81")!!
        val files = MediaQuery.map(row(81, source, "sticker.webp", "image/webp"), "content://files/81")!!
        val scanIndex = linkedMapOf(image.id to image)
        scanIndex[files.id] = files
        assertEquals("ms:81", image.id)
        assertEquals(image.id, files.id)
        assertEquals(1, scanIndex.size)
    }

    @Test
    fun documentMappingSkipsHiddenFilesAndConvertsDates() {
        val statusPath = "primary:Android/media/com.whatsapp/WhatsApp/Media/.Statuses"
        val documentsPath = "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Documents"
        fun map(name: String, mime: String, parent: String) = MediaQuery.mapDocument(
            "doc-1", name, mime, 123, 1_700_000_000_000L,
            parent, MediaSource.WHATSAPP, "content://tree/doc-1",
        )
        assertNull(map(".nomedia", "application/octet-stream", statusPath))
        assertNull(map(".hidden.jpg", "image/jpeg", statusPath))
        val status = map("status.jpg", "image/jpeg", statusPath)!!
        assertTrue(status.isStatus)
        assertEquals(MediaType.IMAGE, status.mediaType)
        assertEquals(1_700_000_000L, status.dateAdded)
        assertEquals(status.dateAdded, status.dateModified)
        val document = map("report.pdf", "application/pdf", documentsPath)!!
        assertFalse(document.isStatus)
        assertEquals(MediaType.DOCUMENT, document.mediaType)
        assertEquals(1_700_000_000L, document.dateAdded)
        assertNull(map("other.jpg", "image/jpeg", "primary:Android/media/com.whatsapp/WhatsApp/Media/Databases"))
    }

    @Test
    fun documentMappingAcceptsEveryWhatsAppMediaFolder() {
        val root = "primary:Android/media/com.whatsapp/WhatsApp/Media"
        fun map(name: String, mime: String, folder: String) = MediaQuery.mapDocument(
            "doc-1", name, mime, 123, 1_700_000_000_000L,
            "$root/$folder", MediaSource.WHATSAPP, "content://tree/doc-1",
        )
        // The SAF walk used to keep only .Statuses and Documents, which is why
        // Android 11+ installs showed statuses and nothing else.
        assertEquals(MediaType.IMAGE, map("one.jpg", "image/jpeg", "WhatsApp Images")?.mediaType)
        assertEquals(MediaType.VIDEO, map("one.mp4", "video/mp4", "WhatsApp Video")?.mediaType)
        assertEquals(MediaType.VOICE, map("one.opus", "audio/ogg", "WhatsApp Voice Notes")?.mediaType)
        assertEquals(MediaType.AUDIO, map("one.mp3", "audio/mpeg", "WhatsApp Audio")?.mediaType)
        assertEquals(MediaType.VIDEO, map("one.gif", "image/gif", "WhatsApp Animated Gifs")?.mediaType)
        assertEquals(MediaType.STICKER, map("one.webp", "image/webp", "WhatsApp Stickers")?.mediaType)
        assertEquals(MediaType.DOCUMENT, map("one.pdf", "application/pdf", "WhatsApp Documents")?.mediaType)
        // "Sent" is a normal subfolder of a media folder, not a special case.
        assertEquals(
            MediaType.VIDEO,
            map("one.mp4", "video/mp4", "WhatsApp Video/Sent")?.mediaType,
        )
        assertNull(map("one.db", "application/octet-stream", "Databases"))
    }

    @Test
    fun mediaFoldersBoundTheWalk() {
        assertTrue(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images"))
        assertTrue(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Media/.Statuses"))
        assertTrue(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Video/Sent"))
        assertFalse(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Media"))
        assertFalse(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Media/Databases"))
        assertFalse(MediaLogic.mediaFolder("primary:Android/media/com.whatsapp/WhatsApp/Backups"))
    }

    @Test
    fun walkStartsOneLevelHighAndStaysBounded() {
        val whatsapp = "primary:Android/media/com.whatsapp/WhatsApp"
        // A grant at the WhatsApp folder itself: the first step in is its
        // "Media" child, which the walk used to skip.
        assertTrue(MediaLogic.walkable("$whatsapp/Media"))
        assertTrue(MediaLogic.walkable("$whatsapp/media"))
        // From there the walk keeps going, including "Sent".
        assertTrue(MediaLogic.walkable("$whatsapp/Media/WhatsApp Images"))
        assertTrue(MediaLogic.walkable("$whatsapp/Media/WhatsApp Images/Sent"))

        // A grant at Media/ behaves exactly as before.
        val media = "$whatsapp/Media"
        assertTrue(MediaLogic.walkable(media))
        assertTrue(MediaLogic.walkable("$media/WhatsApp Video"))
        assertEquals(
            MediaType.IMAGE,
            MediaQuery.mapDocument(
                "doc-1", "one.jpg", "image/jpeg", 10, 0L,
                "$media/WhatsApp Images", MediaSource.WHATSAPP, "content://tree/doc-1",
            )?.mediaType,
        )

        // Everything else under WhatsApp stays out of the walk.
        assertFalse(MediaLogic.walkable("$whatsapp/Databases"))
        assertFalse(MediaLogic.walkable("$whatsapp/Backups"))
        assertNull(
            MediaQuery.mapDocument(
                "doc-1", "msgstore.db", "application/octet-stream", 10, 0L,
                "$whatsapp/Databases", MediaSource.WHATSAPP, "content://tree/doc-1",
            ),
        )

        // WhatsApp Business has the same shape.
        val business = "primary:Android/media/com.whatsapp.w4b/WhatsApp Business"
        assertTrue(MediaLogic.walkable("$business/Media"))
        assertTrue(MediaLogic.walkable("$business/Media/WhatsApp Business Images"))
        assertFalse(MediaLogic.walkable("$business/Databases"))

        // A "Media" folder that is not directly inside WhatsApp is not a root.
        assertFalse(MediaLogic.walkable("primary:DCIM/Media"))
        assertFalse(MediaLogic.walkable("primary:Android/media/com.whatsapp/Media"))
        assertFalse(MediaLogic.walkable("$media/Media"))
    }

    @Test
    fun scopeChoosesStatusesOrEverything() {
        val status = item("status", type = MediaType.VIDEO, name = "status.mp4").copy(isStatus = true)
        val photo = item("photo")
        val voice = item("voice", type = MediaType.VOICE, name = "voice.opus")
        val input = listOf(status, photo, voice)
        fun ids(scope: MediaScope, category: String) = MediaLogic.visible(
            input, category, scope, null, MediaFilter.ALL, MediaSort.NEWEST, "",
            Instant.ofEpochSecond(4), ZoneId.of("UTC"),
        ).map { it.id }
        // The default segment is exactly what the hub showed before.
        assertEquals(listOf("status"), ids(MediaScope.STATUSES, "Statuses"))
        assertEquals(listOf("status"), ids(MediaScope.STATUSES, "Videos"))
        // All media adds every WhatsApp folder and keeps the type filters.
        // Same-date items fall back to id order.
        assertEquals(listOf("photo", "status", "voice"), ids(MediaScope.ALL, "All"))
        assertEquals(listOf("photo"), ids(MediaScope.ALL, "Images"))
        assertEquals(listOf("voice"), ids(MediaScope.ALL, "Voice notes"))
        assertEquals(listOf("status"), ids(MediaScope.ALL, "Statuses"))
    }

    @Test
    fun savedScopeIsRememberedByValue() {
        assertEquals(MediaScope.STATUSES, MediaLogic.parseScope(null))
        assertEquals(MediaScope.STATUSES, MediaLogic.parseScope(""))
        assertEquals(MediaScope.STATUSES, MediaLogic.parseScope("STATUSES"))
        assertEquals(MediaScope.ALL, MediaLogic.parseScope("ALL"))
        assertEquals(MediaScope.ALL, MediaLogic.parseScope("all"))
        assertEquals(MediaScope.STATUSES, MediaLogic.parseScope("nonsense"))
    }

    @Test
    fun durationCacheKeyFollowsUriSizeAndModification() {
        val original = item("clip", 1_700_000_000, 4_096, MediaType.VIDEO, name = "clip.mp4")
        assertEquals(
            "content://media/clip|4096|1700000000",
            MediaLogic.durationKey(original),
        )
        // A rescan builds a new MediaItem; the key must not change with it.
        assertEquals(MediaLogic.durationKey(original), MediaLogic.durationKey(original.copy(id = "other")))
        assertNotEquals(MediaLogic.durationKey(original), MediaLogic.durationKey(original.copy(size = 4_097)))
        assertNotEquals(MediaLogic.durationKey(original), MediaLogic.durationKey(original.copy(dateModified = 1)))
        assertNotEquals(MediaLogic.durationKey(original), MediaLogic.durationKey(original.copy(uri = "content://media/two")))
    }

    @Test
    fun revokedAndMissingMedia() {
        assertFalse(validGrant("content://tree", object : PermissionSource {
            override fun has(uri: String) = false
        }))
        assertTrue(validGrant("content://tree", object : PermissionSource {
            override fun has(uri: String) = true
        }))
        assertFalse(mediaAvailable(object : ReadableMedia {
            override fun open(uri: String): java.io.InputStream? = throw FileNotFoundException()
        }, "gone"))
    }

    @Test
    fun stickerIntentPerMediaType() {
        val size = PendingStickers.MAX_BYTES
        assertEquals(
            StickerIntent.CREATE,
            MediaLogic.stickerIntent(item("a", size = size, type = MediaType.IMAGE)),
        )
        assertEquals(
            StickerIntent.CREATE,
            MediaLogic.stickerIntent(item("b", size = size, type = MediaType.VIDEO)),
        )
        // An animated GIF is indexed as a video, so it goes through the converter.
        assertEquals(
            StickerIntent.CREATE,
            MediaLogic.stickerIntent(item("c", size = size, type = MediaType.VIDEO, name = "c.gif")),
        )
        // A WhatsApp sticker is already a WebP on the right canvas.
        assertEquals(
            StickerIntent.SAVE,
            MediaLogic.stickerIntent(item("d", size = size, type = MediaType.STICKER)),
        )
        for (type in listOf(MediaType.VOICE, MediaType.AUDIO, MediaType.DOCUMENT)) {
            assertEquals(
                "a $type has no sticker form",
                StickerIntent.NONE,
                MediaLogic.stickerIntent(item("e", size = size, type = type)),
            )
        }
    }

    @Test
    fun stickerIntentRefusesUnmeasurableAndOversizedFiles() {
        val tooBig = PendingStickers.MAX_BYTES + 1
        assertEquals(
            StickerIntent.NONE,
            MediaLogic.stickerIntent(item("a", size = 0, type = MediaType.IMAGE)),
        )
        assertEquals(
            StickerIntent.NONE,
            MediaLogic.stickerIntent(item("b", size = -1, type = MediaType.IMAGE)),
        )
        assertEquals(
            StickerIntent.NONE,
            MediaLogic.stickerIntent(item("c", size = tooBig, type = MediaType.IMAGE)),
        )
        assertEquals(
            StickerIntent.NONE,
            MediaLogic.stickerIntent(item("d", size = tooBig, type = MediaType.VIDEO)),
        )
        // The cap itself still fits; the refusal is strictly over it.
        assertEquals(
            StickerIntent.CREATE,
            MediaLogic.stickerIntent(item("e", size = PendingStickers.MAX_BYTES)),
        )
        assertFalse(MediaLogic.stickerable(item("f", size = tooBig)))
        assertTrue(MediaLogic.stickerable(item("g", size = 1, type = MediaType.STICKER)))
    }

    @Test
    fun pendingStickerIsTakenOnce() {
        PendingStickers.clear()
        assertNull(PendingStickers.peek())
        assertNull(PendingStickers.take())

        val parked = PendingSticker(
            uri = "content://media/one",
            mime = "image/jpeg",
            name = "one.jpg",
            intent = StickerIntent.CREATE,
        )
        PendingStickers.set(parked)
        assertEquals(parked, PendingStickers.peek())
        assertEquals(parked, PendingStickers.take())
        // A second page load must not convert the same file again.
        assertNull(PendingStickers.peek())
        assertNull(PendingStickers.take())

        // A newer pick replaces the older one rather than queueing behind it.
        PendingStickers.set(parked)
        val newer = parked.copy(uri = "content://media/two", intent = StickerIntent.SAVE)
        PendingStickers.set(newer)
        assertEquals(newer, PendingStickers.take())
        PendingStickers.clear()
    }

    @Test
    fun handoffParksOnlyStickerableFiles() {
        PendingStickers.clear()
        val ready = StickerHandoffs.prepare(
            item("a", size = 2_048, type = MediaType.IMAGE, name = "cat.jpg"),
        )
        assertEquals(StickerHandoff.READY, ready)
        assertEquals(
            PendingSticker(
                uri = "content://media/a",
                mime = "image/jpeg",
                name = "cat.jpg",
                intent = StickerIntent.CREATE,
            ),
            PendingStickers.take(),
        )

        assertEquals(
            StickerHandoff.TOO_LARGE,
            StickerHandoffs.prepare(item("b", size = PendingStickers.MAX_BYTES + 1)),
        )
        assertEquals(
            StickerHandoff.SIZE_UNKNOWN,
            StickerHandoffs.prepare(item("c", size = 0, type = MediaType.IMAGE)),
        )
        assertEquals(
            StickerHandoff.UNSUPPORTED,
            StickerHandoffs.prepare(item("d", size = 4_096, type = MediaType.DOCUMENT)),
        )
        // A refused pick leaves nothing parked for a later panel visit.
        assertNull(PendingStickers.take())
    }

    @Test
    fun statusesWalkOnlyReachesStatuses() {
        val whatsapp = "primary:Android/media/com.whatsapp/WhatsApp"
        assertTrue(MediaLogic.walkable("$whatsapp/Media", MediaScope.STATUSES))
        assertTrue(MediaLogic.walkable("$whatsapp/Media/.Statuses", MediaScope.STATUSES))
        assertTrue(MediaLogic.walkable("$whatsapp/Media/.Statuses/2026-01", MediaScope.STATUSES))
        assertFalse(MediaLogic.walkable("$whatsapp/Media/WhatsApp Images", MediaScope.STATUSES))
        assertFalse(MediaLogic.walkable("$whatsapp/Media/WhatsApp Images/Sent", MediaScope.STATUSES))
        assertFalse(MediaLogic.walkable("$whatsapp/Media/WhatsApp Documents", MediaScope.STATUSES))
        assertFalse(MediaLogic.walkable("$whatsapp/Databases", MediaScope.STATUSES))
        val business = "primary:Android/media/com.whatsapp.w4b/WhatsApp Business"
        assertTrue(MediaLogic.walkable("$business/Media", MediaScope.STATUSES))
        assertTrue(MediaLogic.walkable("$business/Media/.Statuses", MediaScope.STATUSES))
        assertFalse(MediaLogic.walkable("$business/Media/WhatsApp Business Video", MediaScope.STATUSES))
        // ALL still covers every WhatsApp media folder.
        assertTrue(MediaLogic.walkable("$whatsapp/Media/WhatsApp Images/Sent", MediaScope.ALL))
        assertFalse(MediaLogic.walkable("$whatsapp/Databases", MediaScope.ALL))
    }

    @Test
    fun fullWalkNeededForAllAndDocuments() {
        assertFalse(MediaLogic.needsFullWalk(MediaScope.STATUSES, "Statuses"))
        assertFalse(MediaLogic.needsFullWalk(MediaScope.STATUSES, "Images"))
        assertTrue(MediaLogic.needsFullWalk(MediaScope.STATUSES, "Documents"))
        assertTrue(MediaLogic.needsFullWalk(MediaScope.ALL, "All"))
        assertTrue(MediaLogic.needsFullWalk(MediaScope.ALL, "Statuses"))
    }

    @Test
    fun statusFoldersAreVisitedFirst() {
        val root = "primary:Android/media/com.whatsapp/WhatsApp/Media"
        val paths = listOf(
            "$root/WhatsApp Images",
            "$root/.Statuses",
            "$root/WhatsApp Video/Sent",
            "$root/.Statuses/2026-01",
        )
        assertEquals(
            listOf("$root/.Statuses", "$root/.Statuses/2026-01", "$root/WhatsApp Images", "$root/WhatsApp Video/Sent"),
            MediaLogic.statusFirst(paths) { it },
        )
    }

    @Test
    fun scanMergeDedupesAcrossBatchesAndKeepsFavorites() {
        val store = listOf(item("ms:1", name = "one.jpg"), item("ms:2", name = "gone.jpg"))
        val batch1 = listOf(item("saf:1", name = "one.jpg"), item("saf:2", name = "two.jpg"))
        val batch2 = listOf(item("saf:2", name = "two.jpg"), item("saf:3", name = "three.jpg"))
        val progressive = MediaLogic.mergeScan(MediaLogic.mergeScan(store, batch1), batch2)
        assertEquals(MediaLogic.mergeScan(store, batch1 + batch2), progressive)
        assertEquals(listOf("ms:1", "ms:2", "saf:2", "saf:3"), progressive.map { it.id })
        val favorites = MediaLogic.withFavorites(progressive, setOf("ms:1", "saf:3"))
        assertEquals(listOf("ms:1", "saf:3"), favorites.filter { it.isFavorite }.map { it.id })
    }

    @Test
    fun reusedTreeDropsStaleStatusesAndKeepsCachedFiles() {
        val cachedStatus = item("saf:stale", 1, type = MediaType.VIDEO, name = "old.mp4")
            .copy(isStatus = true)
        val cachedDocument = item("saf:doc", 2, type = MediaType.DOCUMENT, name = "doc.pdf")
        val freshStatus = item("saf:fresh", 3, type = MediaType.VIDEO, name = "new.mp4")
            .copy(isStatus = true)
        assertEquals(
            listOf("saf:fresh", "saf:doc"),
            MediaLogic.reuseTree(listOf(cachedStatus, cachedDocument), listOf(freshStatus))
                .map { it.id },
        )
    }

    @Test
    fun scanAccumulatorDedupesIncrementallyAndMergePartialKeepsPreviousRows() {
        val store = listOf(item("ms:1", name = "one.jpg"))
        val accumulator = MediaLogic.ScanAccumulator(store)
        accumulator.addBatch(listOf(item("saf:1", name = "one.jpg"), item("saf:2", name = "two.jpg")))
        assertEquals(listOf("saf:2"), accumulator.current().map { it.id })
        accumulator.addBatch(listOf(item("saf:2", name = "two.jpg"), item("saf:3", name = "three.jpg")))
        assertEquals(listOf("saf:2", "saf:3"), accumulator.current().map { it.id })

        val previousSaf = listOf(item("saf:2", name = "two.jpg"), item("saf:old", name = "gone.jpg"))
        assertEquals(
            listOf("ms:1", "saf:2", "saf:3", "saf:old"),
            MediaLogic.mergePartial(store, accumulator.current(), previousSaf).map { it.id },
        )
        // The completed result keeps only MediaStore + this scan's SAF rows.
        assertEquals(
            listOf("ms:1", "saf:2", "saf:3"),
            MediaLogic.mergeScan(store, accumulator.current()).map { it.id },
        )
    }

    @Test
    fun onlyManualRefreshOrGrantWalksFullTree() {
        val automatic = listOf(
            ScanTrigger.OPEN,
            ScanTrigger.VIEW_CHANGE,
            ScanTrigger.PULL_TO_REFRESH,
            ScanTrigger.MEDIA_STORE_CHANGE,
        )
        for (trigger in automatic) {
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.ALL, "All"))
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.ALL, "Images"))
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.STATUSES, "Documents"))
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.STATUSES, "Statuses"))
        }

        val manual = listOf(ScanTrigger.REFRESH_BUTTON, ScanTrigger.GRANT_RESULT)
        for (trigger in manual) {
            assertTrue(MediaLogic.shouldFullWalk(trigger, MediaScope.ALL, "All"))
            assertTrue(MediaLogic.shouldFullWalk(trigger, MediaScope.ALL, "Videos"))
            assertTrue(MediaLogic.shouldFullWalk(trigger, MediaScope.STATUSES, "Documents"))
            // Statuses view lists only .Statuses and never walks the full tree.
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.STATUSES, "Statuses"))
            assertFalse(MediaLogic.shouldFullWalk(trigger, MediaScope.STATUSES, "Images"))
        }
    }

    @Test
    fun fullScanPromptShowsOnlyWhenFullViewLacksScan() {
        assertTrue(
            MediaLogic.needsFullScanPrompt(
                scope = MediaScope.ALL,
                category = "All",
                hasFullScan = false,
                hasGrantedTree = true,
                hasRevokedTree = false,
                loading = false,
            ),
        )
        assertTrue(
            MediaLogic.needsFullScanPrompt(
                scope = MediaScope.STATUSES,
                category = "Documents",
                hasFullScan = false,
                hasGrantedTree = true,
                hasRevokedTree = false,
                loading = false,
            ),
        )
        // Statuses view auto-lists .Statuses without a full scan.
        assertFalse(
            MediaLogic.needsFullScanPrompt(
                scope = MediaScope.STATUSES,
                category = "Statuses",
                hasFullScan = false,
                hasGrantedTree = true,
                hasRevokedTree = false,
                loading = false,
            ),
        )
        // Once scanned, loading, revoked, or without a folder grant, the prompt stays off.
        assertFalse(MediaLogic.needsFullScanPrompt(MediaScope.ALL, "All", true, true, false, false))
        assertFalse(MediaLogic.needsFullScanPrompt(MediaScope.ALL, "All", false, false, false, false))
        assertFalse(MediaLogic.needsFullScanPrompt(MediaScope.ALL, "All", false, true, true, false))
        assertFalse(MediaLogic.needsFullScanPrompt(MediaScope.ALL, "All", false, true, false, true))
    }

    @Test
    fun scanCacheValidityDropsRemovedOrChangedGrants() {
        val wa = "content://tree/whatsapp"
        val biz = "content://tree/business"
        assertTrue(MediaLogic.isScanCacheValid(setOf(wa), setOf(wa)))
        assertTrue(MediaLogic.isScanCacheValid(setOf(wa, biz), setOf(biz, wa)))
        assertFalse(MediaLogic.isScanCacheValid(setOf(wa), emptySet()))
        assertFalse(MediaLogic.isScanCacheValid(setOf(wa, biz), setOf(wa)))
        assertFalse(MediaLogic.isScanCacheValid(setOf(wa), setOf(wa, biz)))
        assertFalse(MediaLogic.isScanCacheValid(setOf(wa), setOf(biz)))
        assertFalse(MediaLogic.isScanCacheValid(emptySet(), emptySet()))
    }

    @Test
    fun scanCacheRoundTripsListFieldsWithoutFavorites() {
        val photo = MediaItem(
            id = "saf:doc-1",
            uri = "content://tree/whatsapp/document/doc-1",
            displayName = "صورة-2026.jpg",
            mimeType = "image/jpeg",
            mediaType = MediaType.IMAGE,
            size = 42_000,
            dateAdded = 1_700_000_000,
            dateModified = 1_700_000_123,
            duration = 0,
            source = MediaSource.WHATSAPP,
            relativePath = "primary:Android/media/com.whatsapp/WhatsApp/Media/WhatsApp Images/صورة-2026.jpg",
            isStatus = false,
            isSaved = false,
            isFavorite = true,
        )
        val clip = MediaItem(
            id = "saf:doc-2",
            uri = "content://tree/business/document/doc-2",
            displayName = "clip.mp4",
            mimeType = "video/mp4",
            mediaType = MediaType.VIDEO,
            size = 900_000,
            dateAdded = 1_700_000_500,
            dateModified = 1_700_000_500,
            duration = 12_345,
            source = MediaSource.WHATSAPP_BUSINESS,
            relativePath = "primary:Android/media/com.whatsapp.w4b/WhatsApp Business/Media/.Statuses/clip.mp4",
            isStatus = true,
            isSaved = false,
            isFavorite = false,
        )
        val original = SavedFullScan(
            grants = setOf("content://tree/whatsapp", "content://tree/business"),
            items = listOf(photo, clip),
        )
        val encoded = MediaLogic.encodeScanCache(original)
        assertNotNull(encoded)
        val decoded = MediaLogic.decodeScanCache(encoded!!)
        assertNotNull(decoded)
        assertEquals(original.grants, decoded!!.grants)
        // Encoded newest-first; favorites are applied live from prefs, never persisted.
        assertEquals(listOf(clip, photo.copy(isFavorite = false)), decoded.items)
    }

    @Test
    fun scanCacheEnforcesItemAndByteBounds() {
        val entries = (1..5).map { n ->
            item("saf:$n", date = n.toLong() * 100, size = n.toLong() * 10, name = "file-$n.jpg")
        }
        val scan = SavedFullScan(grants = setOf("content://tree/wa"), items = entries)

        val cappedItems = MediaLogic.encodeScanCache(scan, maxItems = 2)!!
        val decodedItems = MediaLogic.decodeScanCache(cappedItems, maxItems = 2)!!
        assertEquals(listOf("saf:5", "saf:4"), decodedItems.items.map { it.id })

        val oneItemBytes = MediaLogic.encodeScanCache(
            SavedFullScan(scan.grants, listOf(entries.last())),
        )!!.size
        val tightBudget = oneItemBytes + 40
        val cappedBytes = MediaLogic.encodeScanCache(scan, maxBytes = tightBudget)!!
        assertTrue(cappedBytes.size <= tightBudget)
        val decodedBytes = MediaLogic.decodeScanCache(cappedBytes, maxBytes = tightBudget)!!
        assertEquals(listOf("saf:5"), decodedBytes.items.map { it.id })

        // Budget too small even for the envelope returns null.
        assertNull(MediaLogic.encodeScanCache(scan, maxBytes = 8))
        // Oversized payload is rejected on decode.
        assertNull(MediaLogic.decodeScanCache(cappedItems, maxBytes = cappedItems.size - 1))
    }

    @Test
    fun scanCacheIgnoresCorruptPayloads() {
        val badPayloads = listOf(
            "",
            "not json",
            "{}",
            """{"v":2,"grants":["content://tree/wa"],"items":[]}""",
            """{"v":1,"grants":"wrong","items":[]}""",
            """{"v":1,"grants":[""],"items":[]}""",
            """{"v":1,"grants":["content://tree/wa"],"items":"wrong"}""",
            """{"v":1,"grants":["content://tree/wa"],"items":[42]}""",
            """{"v":1,"grants":["content://tree/wa"],"items":[{"id":"","uri":"u","name":"n","mime":"m","type":"IMAGE","size":1,"added":0,"mod":0,"dur":0,"src":"WHATSAPP","path":"p","status":false,"saved":false}]}""",
            """{"v":1,"grants":["content://tree/wa"],"items":[{"id":"1","uri":"u","name":"n","mime":"m","type":"UNKNOWN","size":1,"added":0,"mod":0,"dur":0,"src":"WHATSAPP","path":"p","status":false,"saved":false}]}""",
            """{"v":1,"grants":["content://tree/wa"],"items":[{"id":"1","uri":"u","name":"n","mime":"m","type":"IMAGE","size":-1,"added":0,"mod":0,"dur":0,"src":"WHATSAPP","path":"p","status":false,"saved":false}]}""",
            """{"v":1,"grants":["content://tree/wa"],"items":[{"id":"1","uri":"u","name":"n","mime":"m","type":"IMAGE","size":1,"added":0,"mod":0,"dur":0,"src":"WHATSAPP","path":"p","status":"no","saved":false}]}""",
        )
        for (raw in badPayloads) {
            assertNull("expected corrupt payload to be ignored: $raw", MediaLogic.decodeScanCache(raw.toByteArray()))
        }
    }

    @Test
    fun scanCacheStoreWritesAtomicallyReloadsIgnoresCorruptAndClears() {
        val dir = Files.createTempDirectory("media-scan-cache-test").toFile()
        try {
            val file = File(dir, "media_hub/last_scan.json")
            val temp = File(file.parentFile, "${file.name}.tmp")
            val store = ScanCacheStore(file, maxItems = 10, maxBytes = 8_192)
            assertNull(store.load())

            val first = SavedFullScan(
                grants = setOf("content://tree/wa"),
                items = listOf(item("saf:1", date = 10, size = 123)),
            )
            assertTrue(store.save(first))
            assertTrue(file.isFile)
            assertFalse(temp.exists())
            // Fresh store instance simulates process restart.
            assertEquals(first, ScanCacheStore(file, maxItems = 10, maxBytes = 8_192).load())

            // Overwrite atomically with a second scan.
            val second = SavedFullScan(
                grants = setOf("content://tree/wa"),
                items = listOf(item("saf:2", date = 20, size = 456)),
            )
            assertTrue(store.save(second))
            assertFalse(temp.exists())
            assertEquals(second, store.load())

            // Corrupt file is ignored.
            file.writeText("{corrupt")
            assertNull(store.load())

            // Oversized file is ignored before decoding.
            file.writeBytes(ByteArray(9_000) { ' '.code.toByte() })
            assertNull(store.load())

            // Clear drops both the cache file and any stray temp file.
            temp.writeText("partial")
            store.clear()
            assertFalse(file.exists())
            assertFalse(temp.exists())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test
    fun gridSpanDependsOnlyOnCategoryAndScopeNotSearchOrItems() {
        // Visual categories always use 3 columns across both scopes.
        for (cat in listOf("Statuses", "Images", "Videos", "Stickers")) {
            assertEquals(cat, 3, MediaLogic.gridSpan(cat, MediaScope.STATUSES))
            assertEquals(cat, 3, MediaLogic.gridSpan(cat, MediaScope.ALL))
        }

        // Audio, voice notes, documents and Favorites always use 2 columns.
        for (cat in listOf("Audio", "Voice notes", "Documents", "Favorites")) {
            assertEquals(cat, 2, MediaLogic.gridSpan(cat, MediaScope.STATUSES))
            assertEquals(cat, 2, MediaLogic.gridSpan(cat, MediaScope.ALL))
        }

        // All and Saved depend only on scope (3 in Statuses, 2 in All media),
        // never on search text, filters, or which items are shown.
        for (cat in listOf("All", "Saved")) {
            assertEquals("$cat in STATUSES", 3, MediaLogic.gridSpan(cat, MediaScope.STATUSES))
            assertEquals("$cat in ALL", 2, MediaLogic.gridSpan(cat, MediaScope.ALL))
        }

        // Unknown categories default to a 2-column grid.
        assertEquals(2, MediaLogic.gridSpan("Other", MediaScope.STATUSES))
        assertEquals(2, MediaLogic.gridSpan("Other", MediaScope.ALL))

        // Searching or filtering an All/Saved list never changes the column count.
        val mixed = listOf(
            item("img", type = MediaType.IMAGE, name = "vacation.jpg"),
            item("doc", type = MediaType.DOCUMENT, name = "notes.pdf"),
        )
        val spanBefore = MediaLogic.gridSpan("All", MediaScope.ALL)
        val onlyImages = MediaLogic.visible(
            mixed, "All", MediaScope.ALL, null, MediaFilter.ALL, MediaSort.NEWEST, "vacation",
            Instant.ofEpochSecond(4), ZoneId.of("UTC"),
        )
        val emptySearch = MediaLogic.visible(
            mixed, "All", MediaScope.ALL, null, MediaFilter.ALL, MediaSort.NEWEST, "nope",
            Instant.ofEpochSecond(4), ZoneId.of("UTC"),
        )
        assertEquals(1, onlyImages.size)
        assertTrue(emptySearch.isEmpty())
        assertEquals(spanBefore, MediaLogic.gridSpan("All", MediaScope.ALL))
    }

    @Test
    fun favoriteActionCopiesStatusesAndMarksOtherMedia() {
        val statusFlag = item("st1", name = "status.jpg").copy(isStatus = true)
        val statusPath = item("st2", name = "status.mp4", type = MediaType.VIDEO).copy(
            isStatus = false,
            relativePath = "Android/media/com.whatsapp/WhatsApp/Media/.Statuses/status.mp4",
        )
        val photo = item("img", name = "photo.jpg")
        val video = item("vid", type = MediaType.VIDEO, name = "clip.mp4")
        val voice = item("voc", type = MediaType.VOICE, name = "note.opus")
        val doc = item("doc", type = MediaType.DOCUMENT, name = "file.pdf")
        val saved = item("sav", saved = true, name = "saved.jpg").copy(
            relativePath = "Pictures/Levix/WhatsApp/",
        )

        assertEquals(FavoriteAction.COPY_STATUS, MediaLogic.favoriteAction(statusFlag))
        assertEquals(FavoriteAction.COPY_STATUS, MediaLogic.favoriteAction(statusPath))
        assertEquals(FavoriteAction.MARK_ONLY, MediaLogic.favoriteAction(photo))
        assertEquals(FavoriteAction.MARK_ONLY, MediaLogic.favoriteAction(video))
        assertEquals(FavoriteAction.MARK_ONLY, MediaLogic.favoriteAction(voice))
        assertEquals(FavoriteAction.MARK_ONLY, MediaLogic.favoriteAction(doc))
        assertEquals(FavoriteAction.MARK_ONLY, MediaLogic.favoriteAction(saved))
    }

    @Test
    fun removeFavoriteConfirmationAsksOnlyForLastStatusCopy() {
        val liveStatus = item("saf:st1", date = 10, size = 500, name = "one.jpg").copy(isStatus = true)
        val livePhoto = item("ms:p1", date = 20, size = 800, name = "photo.jpg")
        val liveCopy = FavoriteStatusCopy(
            id = "fav:live",
            originalId = "saf:st1",
            fileName = "st_live.jpg",
            displayName = "one.jpg",
            mimeType = "image/jpeg",
            mediaType = MediaType.IMAGE,
            size = 500,
            dateAdded = 10,
            dateModified = 10,
            duration = 0,
            source = MediaSource.WHATSAPP,
            relativePath = "Android/media/com.whatsapp/WhatsApp/Media/.Statuses/one.jpg",
            favoritedAt = 100,
        )
        val goneCopy = liveCopy.copy(
            id = "fav:gone",
            originalId = "saf:st-expired",
            fileName = "st_gone.jpg",
            displayName = "expired.jpg",
        )
        val copies = listOf(liveCopy, goneCopy)
        val live = listOf(liveStatus, livePhoto)

        // Removing a marked photo never asks (original stays untouched).
        assertFalse(MediaLogic.needsRemoveFavoriteConfirmation(livePhoto, live, copies))
        // Removing a status copy while its original is still live does not ask.
        assertFalse(MediaLogic.needsRemoveFavoriteConfirmation(liveStatus, live, copies))
        // Removing a status copy whose original is gone asks first (last copy).
        assertTrue(
            MediaLogic.needsRemoveFavoriteConfirmation(
                goneCopy.toMediaItem("content://fp/fav_statuses/st_gone.jpg"),
                live,
                copies,
            ),
        )
        // If liveStatus disappears from the scan, removing it asks too.
        assertTrue(MediaLogic.needsRemoveFavoriteConfirmation(liveStatus, listOf(livePhoto), copies))
    }

    @Test
    fun mergeFavoritesShowsBothMarkedAndExpiredStatusCopiesWithoutDuplicates() {
        val livePhoto = item("ms:photo", date = 100, size = 200, name = "photo.jpg")
        val liveVoice = item("ms:voice", date = 150, size = 300, type = MediaType.VOICE, name = "note.opus")
        val liveStatus = item("saf:st1", date = 200, size = 400, name = "live.jpg").copy(isStatus = true)
        val otherPhoto = item("ms:other", date = 250, size = 500, name = "other.jpg")

        val liveStatusCopy = FavoriteStatusCopy(
            id = "fav:live",
            originalId = "saf:st1",
            fileName = "st_live.jpg",
            displayName = "live.jpg",
            mimeType = "image/jpeg",
            mediaType = MediaType.IMAGE,
            size = 400,
            dateAdded = 200,
            dateModified = 200,
            duration = 0,
            source = MediaSource.WHATSAPP,
            relativePath = "Android/media/com.whatsapp/WhatsApp/Media/.Statuses/live.jpg",
            favoritedAt = 210,
        )
        val expiredStatusCopy = FavoriteStatusCopy(
            id = "fav:expired",
            originalId = "saf:old",
            fileName = "st_old.mp4",
            displayName = "expired.mp4",
            mimeType = "video/mp4",
            mediaType = MediaType.VIDEO,
            size = 900,
            dateAdded = 50,
            dateModified = 50,
            duration = 5_000,
            source = MediaSource.WHATSAPP,
            relativePath = "Android/media/com.whatsapp/WhatsApp/Media/.Statuses/expired.mp4",
            favoritedAt = 60,
        )

        val merged = MediaLogic.mergeFavorites(
            liveItems = listOf(livePhoto, liveVoice, liveStatus, otherPhoto),
            markedFavorites = setOf("ms:photo", "ms:voice"),
            statusCopies = listOf(liveStatusCopy, expiredStatusCopy),
            copyUri = { copy -> "content://net.leviro.levix.fileprovider/fav_statuses/${copy.fileName}" },
        )

        // Live status is marked favorite once (not duplicated); expired copy is appended.
        assertEquals(
            listOf("ms:photo", "ms:voice", "saf:st1", "ms:other", "fav:expired"),
            merged.map { it.id },
        )
        assertTrue(merged.first { it.id == "saf:st1" }.isFavorite)
        assertFalse(merged.first { it.id == "saf:st1" }.isFavoriteCopy)
        val expiredItem = merged.first { it.id == "fav:expired" }
        assertTrue(expiredItem.isFavorite)
        assertTrue(expiredItem.isFavoriteCopy)
        assertEquals(
            "content://net.leviro.levix.fileprovider/fav_statuses/st_old.mp4",
            expiredItem.uri,
        )

        // Favorites category shows marked media, live favorited statuses, and expired status copies
        // in both STATUSES and ALL scopes.
        val favInStatuses = MediaLogic.visible(
            merged, "Favorites", MediaScope.STATUSES, null, MediaFilter.ALL, MediaSort.NEWEST, "",
            Instant.ofEpochSecond(300), ZoneId.of("UTC"),
        )
        val favInAll = MediaLogic.visible(
            merged, "Favorites", MediaScope.ALL, null, MediaFilter.ALL, MediaSort.NEWEST, "",
            Instant.ofEpochSecond(300), ZoneId.of("UTC"),
        )
        assertEquals(listOf("saf:st1", "ms:voice", "ms:photo", "fav:expired"), favInStatuses.map { it.id })
        assertEquals(favInStatuses.map { it.id }, favInAll.map { it.id })

        // Expired status copies do not clutter live Statuses or live All lists, or WhatsApp insights.
        val liveStatusesView = MediaLogic.visible(
            merged, "Statuses", MediaScope.STATUSES, null, MediaFilter.ALL, MediaSort.NEWEST, "",
            Instant.ofEpochSecond(300), ZoneId.of("UTC"),
        )
        assertEquals(listOf("saf:st1"), liveStatusesView.map { it.id })
        val liveAllView = MediaLogic.visible(
            merged, "All", MediaScope.ALL, null, MediaFilter.ALL, MediaSort.NEWEST, "",
            Instant.ofEpochSecond(300), ZoneId.of("UTC"),
        )
        assertFalse(liveAllView.any { it.id == "fav:expired" })
        val insight = MediaLogic.insights(merged)
        assertEquals(4, insight.count)
        assertEquals(200L + 300L + 400L + 500L, insight.totalBytes)
    }

    @Test
    fun favoriteStatusStoreCopiesAtomicallyHandlesNoSpaceAndRemoves() {
        val root = Files.createTempDirectory("media-fav-status-test").toFile()
        try {
            val favDir = File(root, "levix-fav")
            val indexFile = File(root, "levix-fav-index.json")
            val store = FavoriteStatusStore(favDir, indexFile, minFreeBytes = 1_024L)
            val status = item("saf:st1", date = 1_700_000_000, size = 12, name = "../evil/clip.mp4", type = MediaType.VIDEO)
                .copy(mimeType = "video/mp4", isStatus = true)
            val payload = "status-bytes".toByteArray()

            // Insufficient free space fails before writing anything.
            val (noSpaceOutcome, noSpaceCopy) = store.copyStatus(
                item = status,
                openInput = { ByteArrayInputStream(payload) },
                nowSeconds = 1_700_000_100,
                availableBytes = { 512L },
            )
            assertEquals(FavoriteStatusStore.CopyOutcome.NO_SPACE, noSpaceOutcome)
            assertNull(noSpaceCopy)
            assertTrue(store.load().isEmpty())

            // Mid-copy ENOSPC maps to NO_SPACE and leaves no temp or partial file behind.
            val (enospcOutcome, _) = store.copyStatus(
                item = status,
                openInput = {
                    object : InputStream() {
                        override fun read(): Int = throw IOException("write failed: ENOSPC (No space left on device)")
                    }
                },
                nowSeconds = 1_700_000_100,
                availableBytes = { 10_000_000L },
            )
            assertEquals(FavoriteStatusStore.CopyOutcome.NO_SPACE, enospcOutcome)
            assertTrue(favDir.listFiles().orEmpty().isEmpty())

            // Successful atomic copy writes sanitized name, persists index, and leaves no .tmp files.
            val (copiedOutcome, copy) = store.copyStatus(
                item = status,
                openInput = { ByteArrayInputStream(payload) },
                nowSeconds = 1_700_000_100,
                availableBytes = { 10_000_000L },
            )
            assertEquals(FavoriteStatusStore.CopyOutcome.COPIED, copiedOutcome)
            assertNotNull(copy)
            assertEquals("clip.mp4", copy!!.displayName)
            assertTrue(copy.fileName.endsWith(".mp4"))
            val storedFile = store.fileFor(copy)!!
            assertTrue(storedFile.isFile)
            assertEquals("status-bytes", storedFile.readText())
            assertFalse(File(favDir, "${copy.fileName}.tmp").exists())
            assertFalse(File(root, "${indexFile.name}.tmp").exists())

            // Re-favoriting the same status reuses the existing copy.
            val (dupOutcome, dupCopy) = store.copyStatus(
                item = status,
                openInput = { ByteArrayInputStream(payload) },
                nowSeconds = 1_700_000_200,
                availableBytes = { 10_000_000L },
            )
            assertEquals(FavoriteStatusStore.CopyOutcome.ALREADY_EXISTS, dupOutcome)
            assertEquals(copy.id, dupCopy?.id)

            // Fresh store instance reloads persisted metadata.
            assertEquals(listOf(copy), FavoriteStatusStore(favDir, indexFile).load())

            // Removing deletes both the index record and the stored media file.
            assertTrue(store.remove(copy.id))
            assertFalse(storedFile.exists())
            assertTrue(store.load().isEmpty())
        } finally {
            root.deleteRecursively()
        }
    }
}

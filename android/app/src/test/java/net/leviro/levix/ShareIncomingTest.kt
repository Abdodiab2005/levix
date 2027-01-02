package net.leviro.levix

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ShareIncomingTest {
    private val pkg = "net.leviro.levix"

    @Test
    fun validateUriAcceptsExternalContentUrisOnly() {
        val allowed = listOf(
            "content://media/external/images/media/42",
            "content://com.android.providers.downloads.documents/document/12",
            "content://0@com.whatsapp.provider.media/item/abc",
            "content://com.google.android.apps.photos.contentprovider/-1/1/content/ORIGINAL/NONE/image%2Fjpeg/123",
        )
        for (uri in allowed) {
            assertEquals(UriCheck.Valid(uri), ShareIncoming.validateUri(uri, pkg))
        }
    }

    @Test
    fun validateUriRejectsFileOtherSchemesAndOwnPackageOrFileProvider() {
        assertEquals(UriCheck.Rejected(UriRejection.EMPTY), ShareIncoming.validateUri(null, pkg))
        assertEquals(UriCheck.Rejected(UriRejection.EMPTY), ShareIncoming.validateUri("   ", pkg))
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_SCHEME),
            ShareIncoming.validateUri("file:///data/data/net.leviro.levix/files/data/levix.key", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_SCHEME),
            ShareIncoming.validateUri("file:/etc/passwd", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_SCHEME),
            ShareIncoming.validateUri("https://example.com/photo.jpg", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_SCHEME),
            ShareIncoming.validateUri("android.resource://net.leviro.levix/raw/secret", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://net.leviro.levix.fileprovider/shared/a.webp", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://0@net.leviro.levix.fileprovider/shared/a.webp", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://NET.LEVIRO.LEVIX.FILEPROVIDER/shared/a.webp", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://net.leviro.levix/private/levix.db", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://net.leviro.levix.provider/x", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_AUTHORITY),
            ShareIncoming.validateUri("content://net%2Eleviro.levix.fileprovider/x", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.BAD_AUTHORITY),
            ShareIncoming.validateUri("content:///no-authority/file", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.CONTROL_CHARS),
            ShareIncoming.validateUri("content://media/external/1\r\nEvil: 1", pkg),
        )
        assertEquals(
            UriCheck.Rejected(UriRejection.OWN_AUTHORITY),
            ShareIncoming.validateUri("content://media/external/1", ""),
        )
    }

    @Test
    fun buildBatchEnforcesCountAndSizeCapsBeforeResolving() {
        var resolved = 0
        val eleven = List(11) { "content://media/external/images/$it" }
        val tooMany = ShareIncoming.buildBatch(eleven, null, pkg) {
            resolved++
            ShareIncoming.ResolvedMeta("p.jpg", "image/jpeg", 1024)
        }
        assertEquals(BatchResult.Rejected(BatchRejection.TOO_MANY), tooMany)
        assertEquals("must not query ContentResolver when over count cap", 0, resolved)

        val ten = List(10) { "content://media/external/images/$it" }
        val atCap = ShareIncoming.buildBatch(ten, null, pkg) {
            ShareIncoming.ResolvedMeta("p.jpg", "image/jpeg", ShareIncoming.MAX_FILE_BYTES)
        }
        assertTrue(atCap is BatchResult.Accepted)
        assertEquals(10, (atCap as BatchResult.Accepted).share.items.size)

        val oversize = ShareIncoming.buildBatch(
            listOf("content://media/external/video/1"),
            null,
            pkg,
        ) {
            ShareIncoming.ResolvedMeta("big.mp4", "video/mp4", ShareIncoming.MAX_FILE_BYTES + 1)
        }
        assertEquals(BatchResult.Rejected(BatchRejection.TOO_LARGE), oversize)

        val unknownSize = ShareIncoming.buildBatch(
            listOf("content://media/external/video/2"),
            null,
            pkg,
        ) {
            ShareIncoming.ResolvedMeta("unknown.mp4", "video/mp4", -1L)
        }
        assertEquals(BatchResult.Rejected(BatchRejection.ALL_INVALID), unknownSize)

        val mixed = ShareIncoming.buildBatch(
            listOf(
                "file:///etc/passwd",
                "content://net.leviro.levix.fileprovider/shared/x.png",
                "content://media/external/images/1",
            ),
            "hello",
            pkg,
        ) {
            ShareIncoming.ResolvedMeta("../photo.png", "image/png", 2048)
        }
        assertTrue(mixed is BatchResult.Accepted)
        val accepted = mixed as BatchResult.Accepted
        assertEquals(1, accepted.share.items.size)
        assertEquals("photo.png", accepted.share.items[0].name)
        assertEquals("hello", accepted.share.text)
        assertEquals(2, accepted.skippedInvalid)
    }

    @Test
    fun actionsForMatchesTypeAndHidesUnsupportedCombinations() {
        fun item(mime: String, name: String, size: Long = 1024L) =
            SharedItem("content://media/item/1", name, mime, size)

        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.SCHEDULE),
            ShareIncoming.actionsFor(emptyList(), "Hello world"),
        )
        assertEquals(emptySet<ShareAction>(), ShareIncoming.actionsFor(emptyList(), "   "))

        assertEquals(
            setOf(
                ShareAction.SEND_NOW,
                ShareAction.SCHEDULE,
                ShareAction.POST_STATUS,
                ShareAction.MAKE_STICKER,
            ),
            ShareIncoming.actionsFor(listOf(item("image/jpeg", "photo.jpg")), null),
        )
        // Image over 16 MiB hides Make a sticker, keeps Send/Schedule/Status.
        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.SCHEDULE, ShareAction.POST_STATUS),
            ShareIncoming.actionsFor(
                listOf(item("image/jpeg", "huge.jpg", ShareIncoming.STICKER_MAX_BYTES + 1)),
                null,
            ),
        )
        // SVG image is not statusable or stickerable.
        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.SCHEDULE),
            ShareIncoming.actionsFor(listOf(item("image/svg+xml", "icon.svg")), null),
        )
        assertEquals(
            setOf(
                ShareAction.SEND_NOW,
                ShareAction.SCHEDULE,
                ShareAction.POST_STATUS,
                ShareAction.MAKE_STICKER,
            ),
            ShareIncoming.actionsFor(listOf(item("video/mp4", "clip.mp4")), null),
        )
        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.SCHEDULE, ShareAction.POST_STATUS),
            ShareIncoming.actionsFor(listOf(item("audio/mpeg", "voice.mp3")), null),
        )
        // Single PDF cannot merge, post to status, or become a sticker.
        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.SCHEDULE),
            ShareIncoming.actionsFor(listOf(item("application/pdf", "doc.pdf")), null),
        )
        // Document over 20 MiB hides Schedule (no media tools).
        assertEquals(
            setOf(ShareAction.SEND_NOW),
            ShareIncoming.actionsFor(
                listOf(item("application/pdf", "huge.pdf", ShareIncoming.SCHEDULE_DOC_MAX_BYTES + 1)),
                null,
            ),
        )
        // Two PDFs within Android merge limits offer Send now and Merge PDFs only.
        assertEquals(
            setOf(ShareAction.SEND_NOW, ShareAction.MERGE_PDFS),
            ShareIncoming.actionsFor(
                listOf(
                    item("application/pdf", "a.pdf", 1024),
                    item("application/pdf", "b.pdf", 2048),
                ),
                null,
            ),
        )
        // Two PDFs over total merge limit (12 MiB) hide Merge PDFs.
        assertEquals(
            setOf(ShareAction.SEND_NOW),
            ShareIncoming.actionsFor(
                listOf(
                    item("application/pdf", "a.pdf", 7L * 1024 * 1024),
                    item("application/pdf", "b.pdf", 7L * 1024 * 1024),
                ),
                null,
            ),
        )
        // Mixed batch (PDF + image) hides Merge PDFs, Schedule, Status, and Sticker.
        assertEquals(
            setOf(ShareAction.SEND_NOW),
            ShareIncoming.actionsFor(
                listOf(
                    item("application/pdf", "a.pdf"),
                    item("image/png", "pic.png"),
                ),
                null,
            ),
        )
        // Multiple images offer Send now only.
        assertEquals(
            setOf(ShareAction.SEND_NOW),
            ShareIncoming.actionsFor(
                listOf(
                    item("image/jpeg", "1.jpg"),
                    item("image/jpeg", "2.jpg"),
                ),
                null,
            ),
        )
    }

    @Test
    fun pendingSharesIsOneShot() {
        PendingShares.clear()
        assertNull(PendingShares.peek())
        assertNull(PendingShares.take())

        val share = PendingShare(emptyList(), "ping")
        PendingShares.set(share)
        assertEquals(share, PendingShares.peek())
        assertEquals(share, PendingShares.take())
        assertNull(PendingShares.peek())
        assertNull(PendingShares.take())
    }

    @Test
    fun panelFilesAllowsShareSendRoute() {
        assertTrue(PanelFiles.uploadAllowed("/dashboard/api/share/send"))
        assertFalse(PanelFiles.uploadAllowed("/dashboard/api/share/other"))
    }
}

package net.leviro.levix

import java.io.IOException
import org.junit.Assert.*
import org.junit.Test

class PdfMultipartTest {
    private val sources = StickerSources()
    private fun pick(size: Long = 2L, picked: Boolean = true, uri: String = "content://picker/test") =
        sources.register(uri, "untrusted\r\nname.pdf", "application/pdf", size, picked = picked)

    @Test fun onlyPickedBoundedDocumentsMayEnterTheJob() {
        val first = pick()
        val second = pick()
        assertEquals(2, PdfMultipart.resolve("$first,$second", sources)?.size)
        assertNull(PdfMultipart.resolve(first, sources))
        assertNull(PdfMultipart.resolve("$first,content://other", sources))
        assertNull(PdfMultipart.resolve("$first," + pick(picked = false), sources))
        assertNull(PdfMultipart.resolve("$first," + pick(uri = "file:///tmp/x"), sources))
        assertNull(PdfMultipart.resolve("$first," + pick(-1), sources))
        assertNull(PdfMultipart.resolve("$first," + pick(0), sources))
        assertNull(PdfMultipart.resolve("$first," + pick(PdfMultipart.MAX_FILE + 1), sources))
        val large = pick(PdfMultipart.MAX_FILE)
        assertNull(PdfMultipart.resolve("$large,$large", sources))
        assertNull(PdfMultipart.resolve(List(9) { large }.joinToString(","), sources))
        sources.clear()
        assertNull(PdfMultipart.resolve("$large,$second", sources))
    }

    @Test fun acceptsEightFilesAtTheTotalLimitButRejectsOneExtraByte() {
        val exact = List(8) { pick(PdfMultipart.MAX_TOTAL / 8) }.joinToString(",")
        assertEquals(8, PdfMultipart.resolve(exact, sources)?.size)
        val big = pick(PdfMultipart.MAX_FILE)
        val rest = PdfMultipart.MAX_TOTAL - PdfMultipart.MAX_FILE
        assertEquals(2, PdfMultipart.resolve("$big," + pick(rest), sources)?.size)
        assertNull(PdfMultipart.resolve("$big," + pick(rest + 1), sources))
    }

    @Test fun documentStreamsAreLazyOrderedAndDoNotLeakNames() {
        val first = pick(uri = "content://picker/AB")
        val second = pick(uri = "content://picker/CD")
        val files = PdfMultipart.resolve("$second,$first", sources)!!
        var opened = 0
        val body = PdfMultipart.body(files, "test") { uri ->
            opened++
            uri.takeLast(2).byteInputStream()
        }
        assertEquals(0, opened)
        val text = body.use { it.readBytes().decodeToString() }
        assertEquals(2, opened)
        assertFalse(text.contains("untrusted"))
        assertTrue(text.contains("name=\"files\"; filename=\"0.pdf\""))
        assertTrue(text.contains("\r\n\r\nCD\r\n--test\r\n"))
        assertTrue(text.endsWith("\r\n\r\nAB\r\n--test--\r\n"))
    }

    @Test fun providerSizeChangesAbortBeforeTheNextFile() {
        val files = PdfMultipart.resolve(pick() + "," + pick(), sources)!!
        for (contents in listOf("A", "ABC")) {
            var opened = 0
            try {
                PdfMultipart.body(files, "test") {
                    opened++
                    contents.byteInputStream()
                }.use { it.readBytes() }
                fail("accepted a different length")
            } catch (_: IOException) {
                assertEquals(1, opened)
            }
        }
    }

    @Test fun onlyTheExactPdfDownloadCanExportAPdf() {
        val path = "/dashboard/api/pdf/download/artifact%3A4879480e-ea64-4d61-a5da-37451e118b50"
        assertTrue(PanelFiles.exportAllowed(path, "GET"))
        assertFalse(PanelFiles.exportAllowed(path, "POST"))
        assertFalse(PanelFiles.exportAllowed("$path?x=1", "GET"))
        assertFalse(PanelFiles.exportAllowed("$path/../x", "GET"))
        assertFalse(PanelFiles.exportAllowed("/dashboard/api/pdf/send", "POST"))
        assertFalse(PanelFiles.uploadAllowed(PdfMultipart.PATH))
        assertEquals("application/pdf", PanelFiles.exportMime(path, "application/pdf; x=y"))
        assertNull(PanelFiles.exportMime(path, "image/png"))
        assertNull(PanelFiles.exportMime("/dashboard/api/stickers/export", "application/pdf"))
    }
}

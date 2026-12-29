package net.leviro.levix

import java.io.IOException
import java.io.InputStream
import java.io.SequenceInputStream
import java.util.Collections

/** Stream only the documents picked for this form, in the order shown in the panel. */
internal object PdfMultipart {
    const val PATH = "/dashboard/api/pdf/merge"
    const val MAX_FILE = 8L * 1024 * 1024
    const val MAX_TOTAL = 12L * 1024 * 1024
    const val MAX_BODY = MAX_TOTAL + 16 * 1024 // fixed part headers and boundaries
    private val tokens = Regex("[0-9a-f]{32}(,[0-9a-f]{32}){1,7}")

    fun resolve(raw: String, sources: StickerSources): List<StickerSources.Source>? {
        if (raw.length > 263 || !raw.matches(tokens)) return null
        val files = raw.split(',').map { sources.get(it) ?: return null }
        if (files.any { !it.picked || !it.uri.startsWith("content://") || it.size !in 1..MAX_FILE }) return null
        return files.takeIf { it.sumOf { file -> file.size } <= MAX_TOTAL }
    }

    /** Source names and provider-supplied MIME types never enter multipart headers. */
    fun body(files: List<StickerSources.Source>, boundary: String, open: (String) -> InputStream): InputStream {
        val parts = mutableListOf<InputStream>()
        files.forEachIndexed { index, file ->
            val header = "--$boundary\r\nContent-Disposition: form-data; name=\"files\"; " +
                "filename=\"$index.pdf\"\r\nContent-Type: application/pdf\r\n\r\n"
            parts.add(header.byteInputStream())
            parts.add(Document(file.size) { open(file.uri) })
            parts.add("\r\n".byteInputStream())
        }
        parts.add("--$boundary--\r\n".byteInputStream())
        return SequenceInputStream(Collections.enumeration(parts))
    }

    // Open one URI at a time. Never trust a provider to stick to its reported size.
    private class Document(private var left: Long, private val open: () -> InputStream) : InputStream() {
        private var stream: InputStream? = null
        override fun read(): Int {
            val one = ByteArray(1)
            return if (read(one, 0, 1) < 0) -1 else one[0].toInt() and 255
        }
        override fun read(buffer: ByteArray, offset: Int, length: Int): Int {
            if (length == 0) return 0
            val input = stream ?: open().also { stream = it }
            val count = input.read(buffer, offset, minOf(length.toLong(), left + 1).toInt())
            if (count > left || (count < 0 && left != 0L)) throw IOException("PDF size changed")
            if (count > 0) left -= count
            return count
        }
        override fun close() { stream?.close() }
    }
}

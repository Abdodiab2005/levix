package net.leviro.levix

import java.util.Locale

/**
 * The rules the panel bridge applies to a file before it touches the disk or
 * the share sheet: a name a filesystem will accept, a MIME type on the
 * allowlist, and a narrow export route.
 *
 * Deliberately pure and dependency-free so the decisions are unit-tested
 * instead of only reachable through a WebView.
 */
object PanelFiles {
    fun validCallId(id: String): Boolean = id.matches(Regex("[A-Za-z0-9_-]{1,64}"))

    const val BACKUP_MAX_BYTES = 16L * 1024 * 1024 * 1024
    const val BACKUP_UPLOAD = "/dashboard/api/backup/restore/uploads"
    fun backupUploadAllowed(path: String): Boolean = path == BACKUP_UPLOAD
    fun backupToken(token: String): Boolean = token.matches(Regex("[0-9a-f]{64}"))
    fun backupExportAllowed(path: String): Boolean =
        path.startsWith("/dashboard/api/backup/exports/") &&
            backupToken(path.removePrefix("/dashboard/api/backup/exports/"))
    fun backupFileName(name: String): Boolean =
        name.matches(Regex("levix-backup-[0-9]{8}-[0-9]{6}\\.levixbak"))
    fun backupSize(size: Long): Boolean = size in 1..BACKUP_MAX_BYTES

    private val pdfPath = Regex("/dashboard/api/pdf/download/artifact%3A[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}")

    fun exportMime(path: String, raw: String): String? =
        if (pdfPath.matches(path)) raw.substringBefore(';').trim().lowercase(Locale.ROOT)
            .takeIf { it == "application/pdf" }
        else sharedMime(raw)

    fun exportAllowed(path: String, method: String): Boolean {
        if (pdfPath.matches(path)) return method == "GET"
        if (method != "GET" && method != "POST") return false
        if (!path.startsWith("/dashboard/api/stickers/") &&
            !path.startsWith("/dashboard/api/sticker-packs/")) return false
        return !path.contains("..") && !path.contains('\\') && !path.contains('#') &&
            !path.contains("//") && !path.any { it.code < 32 }
    }

    /**
     * The native multipart upload bridge may only POST these panel routes —
     * feedback, scheduled messages, and share send-now. Everything else the
     * page sends must travel the WebView's own request path, so a compromised
     * page cannot turn the bridge into an arbitrary upload pipe.
     */
    fun uploadAllowed(path: String): Boolean =
        path == "/dashboard/api/feedback" ||
            path == "/dashboard/api/schedules" ||
            path == "/dashboard/api/share/send"

    /**
     * What Sticker Studio can hand back out of the panel: an exported sticker,
     * its PNG/GIF form, an MP4 preview, the Opus sound of a video sticker, or a pack ZIP. Nothing else may leave
     * the app through the bridge — a share sheet that accepted
     * `application/octet-stream` would be a file dropper in disguise.
     */
    val SHARED_MIMES = setOf(
        "application/zip",
        "audio/ogg",
        "image/gif",
        "image/png",
        "image/webp",
        "video/mp4",
    )

    /** Null when the type is not on the allowlist. Parameters are ignored. */
    fun sharedMime(raw: String): String? {
        val mime = raw.trim().lowercase(Locale.ROOT).substringBefore(';').trim()
        return if (mime in SHARED_MIMES) mime else null
    }

    /**
     * A name safe to create in a cache folder or a Downloads collection:
     * separators, control characters and the punctuation Windows and FAT
     * reject become underscores, a leading dot or underscore can never hide the
     * file, and the length is capped.
     */
    fun sanitizeName(raw: String, fallback: String = "levix-file"): String {
        val cleaned = raw.trim()
            .replace(Regex("[\\\\/:*?\"<>|\u0000-\u001f]"), "_")
            .replace(Regex("_{2,}"), "_")
            .trim('.', '_', ' ')
            .take(120)
        return cleaned.ifBlank { fallback }
    }

    /**
     * Share copies in cacheDir/shared are dead weight the moment the share
     * sheet is done, and a host service can live for weeks. Anything older than
     * a day is swept before the next write.
     */
    const val SHARED_MAX_AGE_MS = 24L * 60 * 60 * 1000

    /** The FileProvider sub-folder the share sheet is pointed at. */
    const val SHARED_DIR = "shared"

}

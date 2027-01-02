package net.leviro.levix

import java.util.Locale

enum class ShareKind {
    IMAGE,
    VIDEO,
    AUDIO,
    PDF,
    DOCUMENT,
}

enum class UriRejection {
    EMPTY,
    BAD_SCHEME,
    BAD_AUTHORITY,
    OWN_AUTHORITY,
    CONTROL_CHARS,
}

sealed class UriCheck {
    data class Valid(val uri: String) : UriCheck()
    data class Rejected(val reason: UriRejection) : UriCheck()
}

data class SharedItem(
    val uri: String,
    val name: String,
    val mime: String,
    val size: Long,
)

data class PendingShare(
    val items: List<SharedItem>,
    val text: String?,
)

enum class BatchRejection {
    EMPTY,
    TOO_MANY,
    ALL_INVALID,
    TOO_LARGE,
}

sealed class BatchResult {
    data class Accepted(
        val share: PendingShare,
        val skippedInvalid: Int = 0,
        val skippedOversize: Int = 0,
    ) : BatchResult()

    data class Rejected(val reason: BatchRejection) : BatchResult()
}

/**
 * Pure validation rules for Android ACTION_SEND /
 * ACTION_SEND_MULTIPLE intakes. The panel decides the actions. Dependency-free so unit tests run directly
 * on the JVM.
 */
object ShareIncoming {
    const val PANEL_HASH = "share"
    const val MAX_ITEMS = 10
    const val MAX_FILE_BYTES = 64L * 1024 * 1024
    const val MAX_TEXT_CHARS = 16_000

    private val AUTHORITY_RE = Regex("^(?:\\d+@)?[A-Za-z0-9._-]+(?::\\d+)?$")
    private val MIME_RE = Regex("[a-z0-9.+-]+/[a-z0-9.+-]+")

    data class ResolvedMeta(
        val name: String,
        val mime: String,
        val size: Long,
    )

    /**
     * Accept only content:// URIs whose authority is well-formed and does not
     * belong to Levix's own package or FileProvider.
     */
    fun validateUri(rawUri: String?, ownPackage: String): UriCheck {
        if (rawUri.isNullOrBlank()) return UriCheck.Rejected(UriRejection.EMPTY)
        if (rawUri.any { it.code < 32 || it.code == 127 }) {
            return UriCheck.Rejected(UriRejection.CONTROL_CHARS)
        }
        val sep = rawUri.indexOf("://")
        if (sep <= 0) return UriCheck.Rejected(UriRejection.BAD_SCHEME)
        val scheme = rawUri.substring(0, sep).lowercase(Locale.ROOT)
        if (scheme != "content") return UriCheck.Rejected(UriRejection.BAD_SCHEME)

        val afterScheme = rawUri.substring(sep + 3)
        val endIdx = afterScheme.indexOfAny(charArrayOf('/', '?', '#'))
        val authority = if (endIdx < 0) afterScheme else afterScheme.substring(0, endIdx)
        if (authority.isEmpty() || !AUTHORITY_RE.matches(authority)) {
            return UriCheck.Rejected(UriRejection.BAD_AUTHORITY)
        }

        val pkg = ownPackage.trim().lowercase(Locale.ROOT)
        if (pkg.isEmpty()) return UriCheck.Rejected(UriRejection.OWN_AUTHORITY)
        val host = authority.substringAfter('@').substringBefore(':').lowercase(Locale.ROOT)
        if (host == pkg || host == "$pkg.fileprovider" || host.startsWith("$pkg.")) {
            return UriCheck.Rejected(UriRejection.OWN_AUTHORITY)
        }
        return UriCheck.Valid(rawUri)
    }

    fun normalizeMime(raw: String?): String {
        val base = raw.orEmpty().substringBefore(';').trim().lowercase(Locale.ROOT)
        return if (MIME_RE.matches(base)) base else "application/octet-stream"
    }

    fun classifyItem(mime: String, name: String): ShareKind {
        val base = normalizeMime(mime)
        if (base == "application/pdf" ||
            (base.startsWith("application/") && name.trim().lowercase(Locale.ROOT).endsWith(".pdf"))
        ) {
            return ShareKind.PDF
        }
        return when {
            base.startsWith("image/") -> ShareKind.IMAGE
            base.startsWith("video/") -> ShareKind.VIDEO
            base.startsWith("audio/") -> ShareKind.AUDIO
            else -> ShareKind.DOCUMENT
        }
    }

    fun sanitizeText(raw: String?): String? {
        val trimmed = raw?.trim().orEmpty()
        if (trimmed.isEmpty()) return null
        return trimmed.take(MAX_TEXT_CHARS)
    }

    fun fallbackName(mime: String): String = when (classifyItem(mime, "")) {
        ShareKind.IMAGE -> "shared-image"
        ShareKind.VIDEO -> "shared-video"
        ShareKind.AUDIO -> "shared-audio"
        ShareKind.PDF -> "shared.pdf"
        ShareKind.DOCUMENT -> "shared-file"
    }

    /**
     * Validate a raw share intake before parking it. Count is checked before
     * calling [resolve] so an oversized list never triggers unbounded queries.
     */
    fun buildBatch(
        rawUris: List<String>,
        rawText: String?,
        ownPackage: String,
        resolve: (String) -> ResolvedMeta?,
    ): BatchResult {
        if (rawUris.size > MAX_ITEMS) return BatchResult.Rejected(BatchRejection.TOO_MANY)
        val accepted = mutableListOf<SharedItem>()
        var skippedInvalid = 0
        var skippedOversize = 0

        for (raw in rawUris) {
            val checked = validateUri(raw, ownPackage)
            if (checked !is UriCheck.Valid) {
                skippedInvalid++
                continue
            }
            val meta = resolve(checked.uri)
            if (meta == null || meta.size <= 0L) {
                skippedInvalid++
                continue
            }
            if (meta.size > MAX_FILE_BYTES) {
                skippedOversize++
                continue
            }
            val mime = normalizeMime(meta.mime)
            val safeName = PanelFiles.sanitizeName(meta.name, fallbackName(mime))
            accepted.add(SharedItem(checked.uri, safeName, mime, meta.size))
        }

        val text = sanitizeText(rawText)
        if (accepted.isEmpty() && text == null) {
            return when {
                skippedOversize > 0 && skippedInvalid == 0 -> BatchResult.Rejected(BatchRejection.TOO_LARGE)
                rawUris.isNotEmpty() -> BatchResult.Rejected(BatchRejection.ALL_INVALID)
                else -> BatchResult.Rejected(BatchRejection.EMPTY)
            }
        }
        return BatchResult.Accepted(PendingShare(accepted, text), skippedInvalid, skippedOversize)
    }
}

/**
 * Process-wide in-memory parking space for one incoming share batch.
 * Survives login, onboarding and Terms consent gates; read once by the
 * authenticated panel through `LevixHost.takePendingShare()`.
 */
object PendingShares {
    @Volatile
    private var pending: PendingShare? = null

    @Synchronized
    fun set(share: PendingShare) {
        pending = share
    }

    @Synchronized
    fun peek(): PendingShare? = pending

    /** One-shot: clears the holder atomically. */
    @Synchronized
    fun take(): PendingShare? {
        val taken = pending
        pending = null
        return taken
    }

    @Synchronized
    fun clear() {
        pending = null
    }
}

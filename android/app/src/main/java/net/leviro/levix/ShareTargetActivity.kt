package net.leviro.levix

import android.content.ClipData
import android.content.Intent
import android.net.Uri
import android.os.Build
import android.os.Bundle
import android.provider.OpenableColumns
import android.widget.Toast
import androidx.appcompat.app.AppCompatActivity
import androidx.core.net.toUri

/**
 * Exported Android share sheet target for ACTION_SEND and ACTION_SEND_MULTIPLE.
 *
 * Validates URIs strictly against [ShareIncoming], takes no persistent grants,
 * ignores any sender extras that could pick a recipient or action, parks the
 * validated batch in [PendingShares], and hands off to the panel (or
 * MainActivity when onboarding or host startup is still required). Nothing is
 * ever sent from this activity.
 */
class ShareTargetActivity : AppCompatActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        handleShareIntent(intent)
        finish()
    }

    private fun handleShareIntent(incoming: Intent?) {
        val action = incoming?.action
        if (action != Intent.ACTION_SEND && action != Intent.ACTION_SEND_MULTIPLE) return

        val rawUris = extractUris(incoming, action)
        // Only the standard EXTRA_TEXT is read. All other sender extras are ignored.
        val rawText = incoming.getCharSequenceExtra(Intent.EXTRA_TEXT)?.toString()

        val result = ShareIncoming.buildBatch(
            rawUris = rawUris,
            rawText = rawText,
            ownPackage = packageName,
            resolve = { uriString -> resolveMeta(uriString, incoming.type) },
        )

        when (result) {
            is BatchResult.Rejected -> {
                val message = when (result.reason) {
                    BatchRejection.TOO_MANY -> R.string.share_too_many
                    BatchRejection.TOO_LARGE -> R.string.share_too_large
                    BatchRejection.ALL_INVALID, BatchRejection.EMPTY -> R.string.share_unsupported
                }
                Toast.makeText(this, message, Toast.LENGTH_SHORT).show()
            }

            is BatchResult.Accepted -> {
                PendingShares.set(result.share)
                HostLog.event("share intake accepted items=${result.share.items.size} text=${result.share.text != null}")
                val clip = clipDataFor(result.share.items)
                if (OnboardingGate.completed(this) && HostState.snapshot.running) {
                    val panel = Intent(this, PanelActivity::class.java)
                        .putExtra(
                            PanelActivity.EXTRA_URL,
                            PanelActivity.urlForHash(HostState.snapshot.panelUrl, ShareIncoming.PANEL_HASH),
                        )
                        .addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP)
                    if (clip != null) {
                        panel.clipData = clip
                        panel.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(panel)
                } else {
                    val main = Intent(this, MainActivity::class.java)
                        .addFlags(
                            Intent.FLAG_ACTIVITY_NEW_TASK or
                                Intent.FLAG_ACTIVITY_SINGLE_TOP or
                                Intent.FLAG_ACTIVITY_CLEAR_TOP,
                        )
                    if (clip != null) {
                        main.clipData = clip
                        main.addFlags(Intent.FLAG_GRANT_READ_URI_PERMISSION)
                    }
                    startActivity(main)
                }
            }
        }
    }

    @Suppress("DEPRECATION")
    private fun extractUris(intent: Intent, action: String): List<String> {
        val list = mutableListOf<String>()
        if (action == Intent.ACTION_SEND) {
            val single = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableExtra(Intent.EXTRA_STREAM) as? Uri
            }
            if (single != null) list.add(single.toString())
        } else {
            val multiple = if (Build.VERSION.SDK_INT >= Build.VERSION_CODES.TIRAMISU) {
                intent.getParcelableArrayListExtra(Intent.EXTRA_STREAM, Uri::class.java)
            } else {
                intent.getParcelableArrayListExtra<Uri>(Intent.EXTRA_STREAM)
            }
            if (multiple != null) {
                for (uri in multiple) {
                    if (uri != null) list.add(uri.toString())
                }
            }
        }
        return list
    }

    private fun resolveMeta(uriString: String, intentMime: String?): ShareIncoming.ResolvedMeta? {
        val uri = runCatching { uriString.toUri() }.getOrNull() ?: return null
        return try {
            var name = ""
            var size = -1L
            contentResolver.query(
                uri,
                arrayOf(OpenableColumns.DISPLAY_NAME, OpenableColumns.SIZE),
                null,
                null,
                null,
            )?.use { cursor ->
                if (cursor.moveToFirst()) {
                    if (!cursor.isNull(0)) name = cursor.getString(0) ?: ""
                    if (!cursor.isNull(1)) size = cursor.getLong(1)
                }
            }
            if (size <= 0L) {
                runCatching {
                    contentResolver.openAssetFileDescriptor(uri, "r")?.use { afd ->
                        if (afd.length > 0L) size = afd.length
                    }
                }
            }
            val providerMime = runCatching { contentResolver.getType(uri) }.getOrNull()
            val mime = when {
                !providerMime.isNullOrBlank() && providerMime != "*/*" -> providerMime
                !intentMime.isNullOrBlank() && !intentMime.endsWith("/*") -> intentMime
                else -> "application/octet-stream"
            }
            ShareIncoming.ResolvedMeta(name = name, mime = mime, size = size)
        } catch (_: Exception) {
            null
        }
    }

    companion object {
        internal fun clipDataFor(items: List<SharedItem>): ClipData? {
            if (items.isEmpty()) return null
            val first = items[0].uri.toUri()
            val clip = ClipData.newRawUri("levix-share", first)
            for (i in 1 until items.size) {
                clip.addItem(ClipData.Item(items[i].uri.toUri()))
            }
            return clip
        }
    }
}

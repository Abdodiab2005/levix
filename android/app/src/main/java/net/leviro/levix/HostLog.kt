package net.leviro.levix

import android.content.Context
import android.util.Log
import java.io.File
import java.io.FileOutputStream
import java.nio.charset.StandardCharsets
import java.text.SimpleDateFormat
import java.util.Date
import java.util.Locale
import java.util.TimeZone

/**
 * Host-only log. Events go to logcat, private `filesDir/logs/host.log` (its
 * own sub-directory, so the FileProvider share path can be narrowed to it),
 * and are mirrored to accessible external app storage
 * `getExternalFilesDir("logs")/host.log`
 * so users can reach them via any file manager or USB connection during beta/rc.
 *
 * Do not write WhatsApp auth, API keys, panel passwords, pairing codes,
 * or the contents of Levix data files here.
 *
 * The mirror is readable without root, so every appended line is redacted
 * through CrashSanitizer before it is written — Node's stdout is input
 * controlled by message and error text, and a crash dump must not land in
 * the shareable log with JIDs, phone numbers or key material in it
 * (security audit F-98be3d725c).
 */
object HostLog {
    private const val TAG = "LevixHost"
    private const val FILE_NAME = "host.log"
    // The internal log lives in its own sub-directory so the FileProvider
    // `internal_logs` path can be narrowed to it (security audit F-9bd0f0b5b1).
    private const val INTERNAL_DIR = "logs"
    private const val MAX_LOG_BYTES = LogRotation.MAX_BYTES
    private const val FULL_LOG_WINDOW_CHARS = 128_000
    // One appended line after redaction. Node's stdout lines are already
    // truncated by the runtime before they get here; this only bounds the
    // other callers' error text.
    private const val MAX_LINE_CHARS = 2000

    private val lock = Any()
    private val timestamp = SimpleDateFormat("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'", Locale.US).apply {
        timeZone = TimeZone.getTimeZone("UTC")
    }

    @Volatile
    private var internalFile: File? = null

    @Volatile
    private var externalFile: File? = null

    // Redaction roots for CrashSanitizer: data paths inside stack traces
    // become <data>, the home directory becomes ~.
    @Volatile
    private var redactDataDir = ""

    @Volatile
    private var redactHome = ""

    fun init(context: Context) {
        val app = context.applicationContext
        synchronized(lock) {
            // The internal log lives in its own sub-directory: the FileProvider
            // path that serves shared internal logs is narrowed to `logs/`, so
            // a shared URI can never address levix.db or levix.key next to it
            // (security audit F-9bd0f0b5b1).
            val internalDir = File(app.filesDir, "logs")
            internalDir.mkdirs()
            internalFile = File(internalDir, FILE_NAME)
            migrateLegacyInternal(app)
            try {
                redactDataDir = HostState.dataDir(context).absolutePath
                redactHome = System.getProperty("user.home").orEmpty()
            } catch (error: Exception) {
                Log.w(TAG, "Failed to resolve redaction roots: ${error.message}")
            }
            try {
                val extDir = app.getExternalFilesDir("logs")
                if (extDir != null) {
                    extDir.mkdirs()
                    externalFile = File(extDir, FILE_NAME)
                }
            } catch (error: Exception) {
                Log.w(TAG, "Failed to initialize external logs: ${error.message}")
            }
        }
    }

    /**
     * Moves the pre-F-9bd0f0b5b1 flat layout (`filesDir/host.log` and its
     * rotated copy) into the `logs/` sub-directory once, so an upgrade keeps
     * the operator's recent history and no stale copy is left at the root
     * where the old, wide FileProvider path could address it.
     */
    private fun migrateLegacyInternal(app: Context) {
        val internalDir = File(app.filesDir, INTERNAL_DIR)
        for (name in listOf(FILE_NAME, "$FILE_NAME.1")) {
            val legacy = File(app.filesDir, name)
            val fresh = File(internalDir, name)
            try {
                if (legacy.isFile && !fresh.exists()) legacy.renameTo(fresh)
            } catch (_: Exception) {
                // A legacy log that cannot move stays where it is; the new
                // log simply starts fresh beside it.
            }
        }
    }

    fun event(message: String) {
        Log.i(TAG, message)
        append("I", message)
    }

    fun heartbeat(count: Long) {
        Log.d(TAG, "heartbeat #$count")
        if (count == 1L || count % 10L == 0L) {
            append("I", "heartbeat #$count")
        }
    }

    fun crash(error: Throwable) {
        Log.e(TAG, "crash", error)
        val stack = error.stackTraceToString().lineSequence().take(12).joinToString(" | ")
        append("E", "crash: $stack")
    }

    /**
     * Returns the primary readable log file (external if accessible, otherwise internal).
     */
    fun getLogFile(context: Context): File {
        val app = context.applicationContext
        synchronized(lock) {
            val ext = externalFile
                ?: File(app.getExternalFilesDir("logs") ?: File(app.filesDir, INTERNAL_DIR), FILE_NAME)
            if (ext.exists() && ext.length() > 0L) return ext
            val internal = internalFile ?: File(app.filesDir, INTERNAL_DIR, FILE_NAME)
            if (internal.exists()) {
                // Ensure external has a fresh copy
                try {
                    val target = File(app.getExternalFilesDir("logs") ?: File(app.filesDir, INTERNAL_DIR), FILE_NAME)
                    target.parentFile?.mkdirs()
                    internal.copyTo(target, overwrite = true)
                    return target
                } catch (_: Exception) {
                    return internal
                }
            }
            return ext
        }
    }

    /**
     * Human-readable relative path for display in UI.
     */
    fun getAccessiblePath(context: Context): String {
        val ext = context.applicationContext.getExternalFilesDir("logs")
        return if (ext != null) {
            "Android/data/net.leviro.levix/files/logs/host.log"
        } else {
            "Internal Storage/files/logs/host.log"
        }
    }

    /** Clear only the live host log and its mirror; exported copies stay with their owner. */
    fun clear(context: Context) {
        synchronized(lock) {
            val app = context.applicationContext
            val internal = internalFile ?: File(app.filesDir, INTERNAL_DIR, FILE_NAME)
            val external = externalFile
                ?: app.getExternalFilesDir("logs")?.let { File(it, FILE_NAME) }
            var failure: Exception? = null
            for (target in listOfNotNull(internal, external).distinctBy { it.absolutePath }) {
                try {
                    if (target.exists()) FileOutputStream(target, false).use { }
                    val rotated = LogRotation.backupFile(target)
                    if (rotated.exists() && !rotated.delete()) {
                        FileOutputStream(rotated, false).use { }
                    }
                } catch (error: Exception) {
                    // Still clear the other mirror, but never report partial success.
                    if (failure == null) failure = error
                }
            }
            failure?.let { throw it }
        }
    }

    fun readRecentLines(maxLines: Int = 5): String = synchronized(lock) {
        val target = externalFile?.takeIf { it.exists() || LogRotation.backupFile(it).exists() }
            ?: internalFile?.takeIf { it.exists() || LogRotation.backupFile(it).exists() }
            ?: return@synchronized ""
        try {
            LogRotation.readRecentLines(target, maxLines)
        } catch (_: Exception) {
            ""
        }
    }

    fun getFullLogText(context: Context): String = synchronized(lock) {
        val file = getLogFile(context)
        val backup = LogRotation.backupFile(file)
        val hasCurrent = file.exists() && file.length() > 0L
        val hasBackup = backup.exists() && backup.length() > 0L
        if (!hasCurrent && !hasBackup) return@synchronized context.getString(R.string.log_empty)
        try {
            LogRotation.readWindow(file, FULL_LOG_WINDOW_CHARS)
                .ifEmpty { context.getString(R.string.log_empty) }
        } catch (_: Exception) {
            context.getString(R.string.log_read_failed)
        }
    }

    private fun append(level: String, message: String) {
        // Redact before either mirror is written: the external copy is
        // readable by any file manager or USB connection, and Node's stdout
        // can carry JIDs, phone numbers and Baileys key fields in a crash
        // dump (security audit F-98be3d725c).
        val safe = CrashSanitizer.text(message, MAX_LINE_CHARS, redactDataDir, redactHome)
        val line = "${timestamp.format(Date())} $level $safe\n"
        val bytes = line.toByteArray(StandardCharsets.UTF_8)
        synchronized(lock) {
            internalFile?.let { target ->
                try {
                    LogRotation.rotateIfNeeded(target, bytes.size, MAX_LOG_BYTES)
                    FileOutputStream(target, true).use { it.write(bytes) }
                } catch (error: Exception) {
                    Log.w(TAG, "internal host.log write failed", error)
                }
            }
            externalFile?.let { target ->
                try {
                    LogRotation.rotateIfNeeded(target, bytes.size, MAX_LOG_BYTES)
                    FileOutputStream(target, true).use { it.write(bytes) }
                } catch (error: Exception) {
                    Log.w(TAG, "external host.log write failed", error)
                }
            }
        }
    }
}

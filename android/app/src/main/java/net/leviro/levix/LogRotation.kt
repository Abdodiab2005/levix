package net.leviro.levix

import java.io.File
import java.io.IOException
import java.nio.charset.StandardCharsets
import java.nio.file.Files
import java.nio.file.StandardCopyOption

/**
 * Pure log-rotation helper for `host.log` (no Android framework imports so it
 * stays directly JVM-testable).
 *
 * Each copy caps at [MAX_BYTES] (512 KiB) and keeps a single rotated sibling
 * (`host.log.1`), bounding disk usage to ~1 MiB per copy (~2 MiB total across
 * internal and external mirrors).
 */
object LogRotation {
    const val MAX_BYTES: Long = 512L * 1024L

    fun shouldRotate(currentBytes: Long, incomingBytes: Int, maxBytes: Long = MAX_BYTES): Boolean =
        currentBytes + incomingBytes.toLong() > maxBytes

    fun backupFile(file: File): File =
        if (file.parentFile != null) File(file.parentFile, "${file.name}.1")
        else File("${file.name}.1")

    /**
     * Rotates [file] to `<file>.1` (replacing an existing `.1`) when appending
     * [incomingBytes] would push it past [maxBytes]. Returns true when a
     * rotation occurred.
     */
    fun rotateIfNeeded(
        file: File,
        incomingBytes: Int,
        maxBytes: Long = MAX_BYTES,
    ): Boolean {
        if (!file.exists()) return false
        val currentBytes = file.length()
        if (currentBytes <= 0L || !shouldRotate(currentBytes, incomingBytes, maxBytes)) {
            return false
        }
        val backup = backupFile(file)
        try {
            Files.move(file.toPath(), backup.toPath(), StandardCopyOption.REPLACE_EXISTING)
            return true
        } catch (_: Exception) {
            // Fall back for filesystems (e.g. external FUSE mounts) where NIO
            // move fails when replacing an existing target.
        }
        if (backup.exists() && !backup.delete()) {
            throw IOException("Failed to remove previous rotated log: ${backup.name}")
        }
        if (!file.renameTo(backup)) {
            throw IOException("Failed to rotate log to ${backup.name}")
        }
        return true
    }

    /**
     * Returns up to [maxChars] trailing characters from [file], prepending the
     * tail of `<file>.1` when [file] is shorter than [maxChars] (including
     * right after a rotation).
     */
    fun readWindow(file: File, maxChars: Int): String {
        if (maxChars <= 0) return ""
        val current = if (file.exists() && file.length() > 0L) {
            file.readText(StandardCharsets.UTF_8)
        } else {
            ""
        }
        if (current.length >= maxChars) {
            return current.takeLast(maxChars)
        }
        val remaining = maxChars - current.length
        val backup = backupFile(file)
        val previous = if (backup.exists() && backup.length() > 0L) {
            try {
                backup.readText(StandardCharsets.UTF_8).takeLast(remaining)
            } catch (_: Exception) {
                ""
            }
        } else {
            ""
        }
        return previous + current
    }

    /**
     * Returns up to [maxLines] trailing lines from [file], pulling earlier
     * lines from `<file>.1` when [file] has fewer than [maxLines] lines.
     */
    fun readRecentLines(file: File, maxLines: Int): String {
        if (maxLines <= 0) return ""
        val currentLines = if (file.exists() && file.length() > 0L) {
            file.readLines(StandardCharsets.UTF_8)
        } else {
            emptyList()
        }
        if (currentLines.size >= maxLines) {
            return currentLines.takeLast(maxLines).joinToString("\n")
        }
        val needed = maxLines - currentLines.size
        val backup = backupFile(file)
        val previousLines = if (backup.exists() && backup.length() > 0L) {
            try {
                backup.readLines(StandardCharsets.UTF_8).takeLast(needed)
            } catch (_: Exception) {
                emptyList()
            }
        } else {
            emptyList()
        }
        return (previousLines + currentLines).joinToString("\n")
    }
}

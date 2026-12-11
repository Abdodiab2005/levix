package net.leviro.levix

import org.junit.Assert.*
import org.junit.Test
import java.io.File
import java.nio.file.Files

class LogRotationTest {
    @Test fun defaultCapIs512KiB() {
        assertEquals(512L * 1024L, LogRotation.MAX_BYTES)
    }

    @Test fun boundaryAtExactlyMaxBytesDoesNotRotate() {
        assertFalse(LogRotation.shouldRotate(LogRotation.MAX_BYTES - 100L, 100, LogRotation.MAX_BYTES))
        assertFalse(LogRotation.shouldRotate(LogRotation.MAX_BYTES, 0, LogRotation.MAX_BYTES))
    }

    @Test fun oneByteOverMaxBytesRotates() {
        assertTrue(LogRotation.shouldRotate(LogRotation.MAX_BYTES - 100L, 101, LogRotation.MAX_BYTES))
        assertTrue(LogRotation.shouldRotate(LogRotation.MAX_BYTES, 1, LogRotation.MAX_BYTES))
    }

    @Test fun zeroCurrentBytesUnderCapDoesNotRotate() {
        assertFalse(LogRotation.shouldRotate(0L, 128, LogRotation.MAX_BYTES))
        assertFalse(LogRotation.shouldRotate(0L, 1024, 1024L))
    }

    @Test fun largeIncomingLineRotates() {
        assertTrue(LogRotation.shouldRotate(0L, 1025, 1024L))
        assertTrue(LogRotation.shouldRotate(50L, 1024, 1024L))
    }

    @Test fun rotateIfNeededRenamesAndReplacesExistingBackup() {
        val dir = Files.createTempDirectory("levix-log-rotation-test").toFile()
        try {
            val log = File(dir, "host.log")
            val backup = LogRotation.backupFile(log)
            assertEquals("host.log.1", backup.name)

            // Missing file does not rotate.
            assertFalse(LogRotation.rotateIfNeeded(log, 64, 100L))
            assertFalse(backup.exists())

            // Within cap does not rotate.
            log.writeText("a".repeat(60))
            assertFalse(LogRotation.rotateIfNeeded(log, 40, 100L))
            assertTrue(log.exists())
            assertFalse(backup.exists())

            // Exceeding cap rotates host.log -> host.log.1.
            assertTrue(LogRotation.rotateIfNeeded(log, 41, 100L))
            assertFalse(log.exists())
            assertTrue(backup.exists())
            assertEquals("a".repeat(60), backup.readText())

            // Empty current file does not clobber existing backup even for a large line.
            log.writeText("")
            assertFalse(LogRotation.rotateIfNeeded(log, 200, 100L))
            assertEquals("a".repeat(60), backup.readText())

            // Second rotation replaces existing host.log.1.
            log.writeText("b".repeat(80))
            assertTrue(LogRotation.rotateIfNeeded(log, 30, 100L))
            assertFalse(log.exists())
            assertTrue(backup.exists())
            assertEquals("b".repeat(80), backup.readText())
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun readWindowPrependsTailOfBackupWhenCurrentIsShortOrEmpty() {
        val dir = Files.createTempDirectory("levix-log-window-test").toFile()
        try {
            val log = File(dir, "host.log")
            val backup = LogRotation.backupFile(log)
            backup.writeText("A".repeat(80) + "\n")
            log.writeText("B".repeat(30) + "\n")

            val combined = LogRotation.readWindow(log, 60)
            assertEquals(60, combined.length)
            assertEquals("A".repeat(28) + "\n" + "B".repeat(30) + "\n", combined)

            // Empty current log right after rotation falls back to backup tail.
            log.writeText("")
            assertEquals("A".repeat(49) + "\n", LogRotation.readWindow(log, 50))

            // Current log already fills the window: backup is not needed.
            log.writeText("C".repeat(70))
            assertEquals("C".repeat(60), LogRotation.readWindow(log, 60))
        } finally {
            dir.deleteRecursively()
        }
    }

    @Test fun readRecentLinesFallsBackToBackupAfterRotation() {
        val dir = Files.createTempDirectory("levix-log-lines-test").toFile()
        try {
            val log = File(dir, "host.log")
            val backup = LogRotation.backupFile(log)
            backup.writeText("line1\nline2\nline3\n")
            log.writeText("line4\n")

            assertEquals("line2\nline3\nline4", LogRotation.readRecentLines(log, 3))
            assertEquals("line4", LogRotation.readRecentLines(log, 1))
        } finally {
            dir.deleteRecursively()
        }
    }
}

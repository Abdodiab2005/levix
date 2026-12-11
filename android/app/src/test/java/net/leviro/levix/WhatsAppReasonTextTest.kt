package net.leviro.levix

import net.leviro.levix.WhatsAppReasonText.Key
import org.junit.Assert.assertEquals
import org.junit.Test

class WhatsAppReasonTextTest {
    private val knownCodes = mapOf(
        "offline" to Key.OFFLINE,
        "proxy_invalid" to Key.PROXY_INVALID,
        "socket_failed" to Key.SOCKET_FAILED,
        "pairing_failed" to Key.PAIRING_FAILED,
        "pairing_cancelled" to Key.PAIRING_FAILED,
        "pairing_unsupported" to Key.PAIRING_UNSUPPORTED,
        "init_failed" to Key.INIT_FAILED,
        "activation_unsafe" to Key.ACTIVATION_UNSAFE,
        "unlink_incomplete" to Key.UNLINK_INCOMPLETE,
        "retry_exhausted" to Key.RETRY_EXHAUSTED,
        "network_restored" to Key.NONE,
        "unlinked" to Key.NONE,
        "logged_out" to Key.NONE,
        "shutdown" to Key.NONE,
        "paired" to Key.NONE,
        "qr" to Key.NONE,
        "pairing_code" to Key.NONE,
        "initializing" to Key.NONE,
        "open" to Key.NONE,
        "reconnect" to Key.NONE,
        "restart_required" to Key.NONE,
        "consent_accepted" to Key.NONE,
        "terms_not_accepted" to Key.NONE,
        "terms_changed" to Key.NONE,
        "app_updated" to Key.NONE,
        "consent_unreadable" to Key.NONE,
        "manual" to Key.NONE,
        "dashboard" to Key.NONE,
        "command" to Key.NONE,
        "autostart" to Key.NONE,
        "resume-paired" to Key.NONE,
    )

    @Test
    fun knownCodesMapToExpectedKey() {
        for ((code, expected) in knownCodes) {
            assertEquals("code=$code", expected, WhatsAppReasonText.key(code))
        }
        assertEquals(Key.entries.toSet() - Key.UNKNOWN, knownCodes.values.toSet())
    }

    @Test
    fun nullAndBlankMapToNone() {
        assertEquals(Key.NONE, WhatsAppReasonText.key(null))
        assertEquals(Key.NONE, WhatsAppReasonText.key(""))
        assertEquals(Key.NONE, WhatsAppReasonText.key("   "))
        assertEquals(Key.NONE, WhatsAppReasonText.key("\t\n "))
    }

    @Test
    fun unknownCodeAndEnglishSentenceMapToUnknown() {
        val unknownInputs = listOf(
            "unknown_reason_code",
            "connection_closed",
            "Connection Closed",
            "Stream Errored (restart required)",
            "QR refs attempts ended",
            "Device could not reach the WhatsApp server.",
        )
        for (input in unknownInputs) {
            assertEquals("input=$input", Key.UNKNOWN, WhatsAppReasonText.key(input))
        }
    }

    @Test
    fun trimmingWhitespaceStillMatchesKnownCode() {
        assertEquals(Key.OFFLINE, WhatsAppReasonText.key("  offline  "))
        assertEquals(Key.PROXY_INVALID, WhatsAppReasonText.key("\tproxy_invalid\n"))
        assertEquals(Key.RETRY_EXHAUSTED, WhatsAppReasonText.key(" retry_exhausted"))
        assertEquals(Key.NONE, WhatsAppReasonText.key("  open  "))
    }

    @Test
    fun differentCaseMapsToUnknown() {
        val wrongCase = listOf(
            "OFFLINE",
            "Offline",
            "Proxy_Invalid",
            "SOCKET_FAILED",
            "Retry_Exhausted",
            "OPEN",
            "Qr",
        )
        for (input in wrongCase) {
            assertEquals("input=$input", Key.UNKNOWN, WhatsAppReasonText.key(input))
        }
    }
}

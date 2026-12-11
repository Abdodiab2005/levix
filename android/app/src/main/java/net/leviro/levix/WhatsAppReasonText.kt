package net.leviro.levix

/**
 * Pure classification of WhatsApp session reason tokens from Node.
 *
 * Known failure/pause codes map to a typed [Key], benign lifecycle transitions
 * and blank values map to [Key.NONE], and unrecognized values (including raw
 * Baileys disconnect descriptions) map to [Key.UNKNOWN].
 */
object WhatsAppReasonText {
    enum class Key {
        OFFLINE,
        PROXY_INVALID,
        SOCKET_FAILED,
        PAIRING_FAILED,
        PAIRING_UNSUPPORTED,
        INIT_FAILED,
        ACTIVATION_UNSAFE,
        UNLINK_INCOMPLETE,
        RETRY_EXHAUSTED,
        NONE,
        UNKNOWN,
    }

    private val byCode = mapOf(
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

    fun key(reason: String?): Key {
        val trimmed = reason?.trim().orEmpty()
        if (trimmed.isEmpty()) return Key.NONE
        return byCode[trimmed] ?: Key.UNKNOWN
    }
}

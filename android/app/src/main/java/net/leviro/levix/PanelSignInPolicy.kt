package net.leviro.levix

import java.net.URI

/** When fingerprint sign-in is offered and when the stored password is deleted. */
object PanelSignInPolicy {
    enum class Result { SIGNED_IN, REJECTED, THROTTLED, FAILED }

    /** Only the panel's own origin: http://127.0.0.1:3001. */
    fun isLocalPanel(url: String?): Boolean = try {
        val uri = URI(url.orEmpty())
        val panel = URI(PanelHttp.ORIGIN)
        uri.scheme == panel.scheme && uri.host == panel.host && uri.port == panel.port &&
            uri.userInfo == null
    } catch (_: Exception) {
        false
    }

    /** A recreated activity stays quiet, so a rotation does not prompt again. */
    fun shouldOffer(url: String?, stored: Boolean, recreated: Boolean): Boolean =
        stored && !recreated && isLocalPanel(url)

    /** GET /login stays on /login only without a valid session and with a password set. */
    fun sessionNeeded(status: Int, finalUrl: String): Boolean =
        status == 200 && isLocalPanel(finalUrl) && URI(finalUrl).rawPath == "/login"

    /** POST /login: 401 is a wrong password, 409 means the panel has none. */
    fun result(status: Int): Result = when (status) {
        200 -> Result.SIGNED_IN
        401, 409 -> Result.REJECTED
        429 -> Result.THROTTLED
        else -> Result.FAILED
    }

    fun dropsStored(result: Result): Boolean = result == Result.REJECTED
}

package net.leviro.levix

import org.json.JSONObject
import java.io.File

/**
 * The panel's sign-in requests, sent over the panel socket to the fixed local
 * origin. [PanelHttp] puts the session cookie in the WebView's CookieManager.
 * Both calls block; run them off the main thread.
 */
object PanelLogin {
    private const val URL = "${PanelHttp.ORIGIN}/login"
    private val JSON = mapOf("Accept" to "application/json", "Content-Type" to "application/json")

    fun sessionNeeded(sock: File): Boolean {
        val page = PanelHttp.exchange(sock, "GET", URL, emptyMap(), ByteArray(0))
        return PanelSignInPolicy.sessionNeeded(page.status, page.url)
    }

    /** Exactly one attempt: every failure counts against the server's login throttle. */
    fun post(sock: File, password: ByteArray): PanelSignInPolicy.Result {
        val body = JSONObject().put("password", String(password, Charsets.UTF_8))
            .toString().toByteArray(Charsets.UTF_8)
        return try {
            PanelSignInPolicy.result(PanelHttp.exchange(sock, "POST", URL, JSON, body).status)
        } catch (error: Exception) {
            HostLog.event("panel sign-in request: ${error.javaClass.simpleName}")
            PanelSignInPolicy.Result.FAILED
        } finally {
            body.fill(0)
        }
    }
}

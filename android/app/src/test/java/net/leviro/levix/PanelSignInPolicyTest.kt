package net.leviro.levix

import net.leviro.levix.PanelSignInPolicy.Result
import org.junit.Assert.*
import org.junit.Test

class PanelSignInPolicyTest {
    @Test fun onlyThePanelOriginIsLocal() {
        assertTrue(PanelSignInPolicy.isLocalPanel("http://127.0.0.1:3001/"))
        assertTrue(PanelSignInPolicy.isLocalPanel("http://127.0.0.1:3001/#connection"))
        listOf(
            null, "", "not a url", "http://localhost:3001/", "https://127.0.0.1:3001/",
            "http://127.0.0.1:3002/", "http://127.0.0.1/", "http://a@127.0.0.1:3001/",
            "http://127.0.0.1.example.com:3001/", "http://example.com:3001/",
        ).forEach { assertFalse(it, PanelSignInPolicy.isLocalPanel(it)) }
    }

    @Test fun offeredOnlyWithAStoredPasswordOnAFirstCreation() {
        val url = "http://127.0.0.1:3001/"
        assertTrue(PanelSignInPolicy.shouldOffer(url, stored = true, recreated = false))
        assertFalse(PanelSignInPolicy.shouldOffer(url, stored = false, recreated = false))
        assertFalse(PanelSignInPolicy.shouldOffer(url, stored = true, recreated = true))
        assertFalse(PanelSignInPolicy.shouldOffer("http://example.com/", stored = true, recreated = false))
    }

    @Test fun sessionNeededOnlyWhenLoginIsNotRedirected() {
        assertTrue(PanelSignInPolicy.sessionNeeded(200, "http://127.0.0.1:3001/login"))
        assertFalse(PanelSignInPolicy.sessionNeeded(200, "http://127.0.0.1:3001/"))
        assertFalse(PanelSignInPolicy.sessionNeeded(200, "http://127.0.0.1:3001/setup"))
        assertFalse(PanelSignInPolicy.sessionNeeded(502, "http://127.0.0.1:3001/login"))
    }

    @Test fun onlyARejectedPasswordDeletesIt() {
        assertEquals(Result.SIGNED_IN, PanelSignInPolicy.result(200))
        assertEquals(Result.REJECTED, PanelSignInPolicy.result(401))
        assertEquals(Result.REJECTED, PanelSignInPolicy.result(409))
        assertEquals(Result.THROTTLED, PanelSignInPolicy.result(429))
        assertEquals(Result.FAILED, PanelSignInPolicy.result(403))
        assertEquals(Result.FAILED, PanelSignInPolicy.result(500))
        assertEquals(listOf(Result.REJECTED), Result.entries.filter { PanelSignInPolicy.dropsStored(it) })
    }
}

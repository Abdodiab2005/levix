package net.leviro.levix

import org.junit.Assert.*
import org.junit.Test

class NodeRuntimeSessionParsingTest {
    @Test fun fiveTokenLineKeepsEveryFieldAndTrimsStageAndPairingMethod() {
        val session = parseWhatsAppSessionLine("idle|440|refused| awaiting_code | pairing ")
        assertEquals("idle", session.state)
        assertEquals(440, session.code)
        assertEquals("refused", session.reason)
        assertEquals("awaiting_code", session.stage)
        assertEquals("pairing", session.pairingMethod)
    }

    @Test fun threeTokenLegacyLineKeepsStateCodeAndReasonWithOptionalFieldsNull() {
        val session = parseWhatsAppSessionLine("idle|440|refused")
        assertEquals("idle", session.state)
        assertEquals(440, session.code)
        assertEquals("refused", session.reason)
        assertNull(session.stage)
        assertNull(session.pairingMethod)
    }

    @Test fun pipeInReasonOnLegacyThreeTokenLineCannotBecomeStage() {
        val session = parseWhatsAppSessionLine("idle|440|conflict | replaced")
        assertEquals("idle", session.state)
        assertEquals(440, session.code)
        assertNull(session.stage)
        assertNull(session.pairingMethod)
    }

    @Test fun unknownStageWordIsAbsent() {
        val session = parseWhatsAppSessionLine("idle|440|refused|replaced|qr")
        assertNull(session.stage)
        assertEquals("qr", session.pairingMethod)
    }

    @Test fun unknownPairingMethodIsAbsent() {
        val session = parseWhatsAppSessionLine("idle|440|refused|idle|replaced")
        assertEquals("idle", session.stage)
        assertNull(session.pairingMethod)
    }

    @Test fun blankStageOrPairingMethodIsAbsent() {
        val bothBlank = parseWhatsAppSessionLine("idle|440|refused||")
        assertNull(bothBlank.stage)
        assertNull(bothBlank.pairingMethod)

        val blankStage = parseWhatsAppSessionLine("idle|440|refused||qr")
        assertNull(blankStage.stage)
        assertEquals("qr", blankStage.pairingMethod)

        val blankPairingMethod = parseWhatsAppSessionLine("idle|440|refused|idle|")
        assertEquals("idle", blankPairingMethod.stage)
        assertNull(blankPairingMethod.pairingMethod)
    }

    @Test fun sixTokenLineKeepsSixthInsideFifthFieldAndRejectsUnknownStage() {
        val contaminatedPairing = parseWhatsAppSessionLine("idle|440|refused|idle|qr|extra")
        assertEquals("idle", contaminatedPairing.stage)
        assertNull(contaminatedPairing.pairingMethod) // token 5 is `qr|extra`, not `qr`.

        val unknownStage = parseWhatsAppSessionLine("idle|440|refused|bogus|qr|extra")
        assertNull(unknownStage.stage)
        assertNull(unknownStage.pairingMethod) // token 5 is `qr|extra`, not `qr`.
    }
}

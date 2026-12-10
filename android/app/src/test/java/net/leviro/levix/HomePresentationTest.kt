package net.leviro.levix

import org.junit.Assert.*
import org.junit.Test
import net.leviro.levix.HomePresentation.Action
import net.leviro.levix.HomePresentation.State

class HomePresentationTest {
    private val now = 500_000L
    private fun ready(wa: String? = "idle", stage: String? = null) = HostState.Snapshot(
        running = true, startedAtMs = now - 1_000, nodeAlive = true,
        levixReady = true, panelUrl = "http://127.0.0.1:3001/", whatsAppState = wa,
        whatsAppStage = stage, whatsAppSinceMs = now - 1_000,
    )
    private fun check(s: HostState.Snapshot, state: State, action: Action) {
        val home = HomePresentation.from(s, now)
        assertEquals(state, home.state)
        assertEquals(action, home.action)
    }
    @Test fun stoppedStartsOnly() = check(HostState.Snapshot(), State.STOPPED, Action.START)
    @Test fun pendingRequestCannotStartTwice() {
        val home = HomePresentation.from(HostState.Snapshot(), now, now - 1)
        assertEquals(Action.NONE, home.action)
        assertTrue(home.busy)
    }
    @Test fun pendingRequestTimesOut() {
        val home = HomePresentation.from(HostState.Snapshot(), now, now - HomePresentation.WAIT_MS)
        assertEquals(State.FAILED, home.state)
        assertEquals(Action.START, home.action)
        assertFalse(home.busy)
    }
    @Test fun processIsNotReady() = check(ready("connected").copy(levixReady = false), State.STARTING, Action.NONE)
    @Test fun pairingRequired() {
        for (wa in listOf("idle", "waiting_for_qr")) check(ready(wa), State.PAIRING, Action.CONNECTION)
    }
    @Test fun connectedOpensPanel() = check(ready("connected"), State.READY, Action.PANEL)
    @Test fun reconnectingDoesNotRestartEngine() = check(ready("reconnecting"), State.RECONNECTING, Action.CONNECTION)
    @Test fun pausedDoesNotRestartEngine() = check(ready("paused"), State.PAUSED, Action.CONNECTION)
    @Test fun terminalSessionFailuresOpenConnection() {
        for (wa in listOf("disconnected", "retry_exhausted", "error")) check(ready(wa), State.FAILED, Action.CONNECTION)
    }
    @Test fun loggedOutNeedsPairing() = check(ready("logged_out"), State.EXPIRED, Action.CONNECTION)
    @Test fun termsConsentAsksForTermsBeforeWhatsApp() {
        val home = HomePresentation.from(ready("consent_required"), now)
        assertEquals(State.ATTENTION, home.state)
        assertEquals(Action.CONNECTION, home.action)
        assertEquals(R.string.home_terms, home.title)
        assertEquals(R.string.home_review_terms, home.actionLabel)
        assertFalse(home.busy)
        val unknown = HomePresentation.from(ready("future_state"), now)
        assertEquals(State.UNKNOWN, unknown.state)
        assertEquals(R.string.home_unknown, unknown.title)
    }
    @Test fun startupFailureOpensDiagnostics() = check(ready("connected").copy(nodeError = "failed"), State.FAILED, Action.DIAGNOSTICS)
    @Test fun unknownIsNeverReady() {
        for (wa in listOf(null, "future_state", "")) check(ready(wa), State.UNKNOWN, Action.CONNECTION)
    }
    @Test fun incompleteEngineTimesOut() = check(ready("connected").copy(nodeAlive = false, startedAtMs = now - HomePresentation.WAIT_MS), State.UNKNOWN, Action.DIAGNOSTICS)
    @Test fun linkingTimesOutWithoutDestructiveRecovery() {
        check(ready("linking"), State.STARTING, Action.CONNECTION)
        check(ready("linking").copy(whatsAppSinceMs = now - HomePresentation.WAIT_MS), State.UNKNOWN, Action.CONNECTION)
    }
    @Test fun initializingIsNeverReady() {
        val home = HomePresentation.from(ready("starting", "initializing"), now)
        assertNotEquals(State.READY, home.state)
        assertEquals(State.STARTING, home.state)
        assertEquals(R.string.home_initializing, home.title)
        assertEquals(R.string.home_initializing_body, home.body)
        assertTrue(home.busy)
        // The stage wins over a state that would otherwise read as READY.
        assertNotEquals(State.READY, HomePresentation.from(ready("connected", "initializing"), now).state)
    }
    @Test fun pairingCodeAndQrDoNotShareCopy() {
        val requesting = HomePresentation.from(ready("waiting_for_qr", "requesting_code"), now)
        val waiting = HomePresentation.from(ready("waiting_for_qr", "awaiting_code"), now)
        val qr = HomePresentation.from(ready("waiting_for_qr", "awaiting_qr"), now)
        assertEquals(State.PAIRING, requesting.state)
        assertEquals(State.PAIRING, waiting.state)
        assertEquals(State.PAIRING, qr.state)
        assertEquals(R.string.home_requesting_code, requesting.title)
        assertEquals(R.string.home_waiting_code, waiting.title)
        assertEquals(R.string.home_pairing, qr.title)
        assertNotEquals(requesting.title, waiting.title)
        assertNotEquals(requesting.title, qr.title)
        assertNotEquals(waiting.title, qr.title)
        assertEquals(R.string.home_requesting_code_body, requesting.body)
        assertEquals(R.string.home_waiting_code_body, waiting.body)
        assertEquals(R.string.home_pairing_body, qr.body)
        assertNotEquals(requesting.body, waiting.body)
        assertNotEquals(requesting.body, qr.body)
        assertNotEquals(waiting.body, qr.body)
    }
    @Test fun nullStageKeepsTodaysPresentation() {
        val expected = listOf<Pair<String?, Pair<State, Action>>>(
            null to (State.UNKNOWN to Action.CONNECTION),
            "" to (State.UNKNOWN to Action.CONNECTION),
            "idle" to (State.PAIRING to Action.CONNECTION),
            "waiting_for_qr" to (State.PAIRING to Action.CONNECTION),
            "starting" to (State.STARTING to Action.CONNECTION),
            "linking" to (State.STARTING to Action.CONNECTION),
            "connected" to (State.READY to Action.PANEL),
            "reconnecting" to (State.RECONNECTING to Action.CONNECTION),
            "paused" to (State.PAUSED to Action.CONNECTION),
            "consent_required" to (State.ATTENTION to Action.CONNECTION),
            "logged_out" to (State.EXPIRED to Action.CONNECTION),
            "disconnected" to (State.FAILED to Action.CONNECTION),
            "retry_exhausted" to (State.FAILED to Action.CONNECTION),
            "error" to (State.FAILED to Action.CONNECTION),
            "future_state" to (State.UNKNOWN to Action.CONNECTION),
        )
        for ((wa, want) in expected) {
            val home = HomePresentation.from(ready(wa, null), now)
            assertEquals(want.first, home.state)
            assertEquals(want.second, home.action)
        }
    }
    @Test fun stageChangeKeepsTheStateClock() {
        try {
            HostState.markStarted()
            HostState.setWhatsAppStatus("waiting_for_qr", null, null, "requesting_code", "pairing")
            val first = HostState.snapshot.whatsAppSinceMs
            Thread.sleep(5)
            HostState.setWhatsAppStatus("waiting_for_qr", null, null, "awaiting_code", "pairing")
            assertEquals(first, HostState.snapshot.whatsAppSinceMs)
            assertEquals("awaiting_code", HostState.snapshot.whatsAppStage)
            assertEquals("pairing", HostState.snapshot.whatsAppPairingMethod)
        } finally { HostState.markStopped() }
    }
    @Test fun blankStageIsNullOnTheSnapshot() {
        try {
            HostState.markStarted()
            HostState.setWhatsAppStatus("idle", null, null, "", "")
            assertEquals("idle", HostState.snapshot.whatsAppState)
            assertNull(HostState.snapshot.whatsAppStage)
            assertNull(HostState.snapshot.whatsAppPairingMethod)
        } finally { HostState.markStopped() }
    }
    @Test fun staleConnectionAfterStopCannotWin() = check(ready("connected").copy(running = false), State.STOPPED, Action.START)
    @Test fun stateSequenceRecovers() {
        listOf(ready(), ready("connected"), ready("paused"), ready("reconnecting"), ready("connected"), HostState.Snapshot())
            .zip(listOf(State.PAIRING, State.READY, State.PAUSED, State.RECONNECTING, State.READY, State.STOPPED))
            .forEach { (s, expected) -> assertEquals(expected, HomePresentation.from(s, now).state) }
    }
    @Test fun deadEngineInvalidatesReadinessAndLateEventsAfterStop() {
        try {
            HostState.markStarted()
            HostState.markPanelListening("http://127.0.0.1:3001/")
            HostState.markLevixReady()
            HostState.setWhatsAppStatus("connected", null, null, "ready", "qr")
            HostState.setWhatsAppStatus("error", 405, "refused", "error", null)
            HostState.markNodeError("exit")
            assertFalse(HostState.snapshot.levixReady)
            assertNull(HostState.snapshot.whatsAppState)
            assertNull(HostState.snapshot.whatsAppCode)
            assertNull(HostState.snapshot.whatsAppReason)
            assertNull(HostState.snapshot.whatsAppStage)
            assertNull(HostState.snapshot.whatsAppPairingMethod)
            HostState.markNodeStarting()
            assertNull(HostState.snapshot.panelUrl)
            assertNull(HostState.snapshot.whatsAppStage)
            HostState.markStopped()
            HostState.markLevixReady()
            HostState.markPanelListening("http://127.0.0.1:3001/")
            HostState.setWhatsAppStatus("connected", null, null)
            assertEquals(HostState.Snapshot(), HostState.snapshot)
        } finally { HostState.markStopped() }
    }
}

package net.leviro.levix

import org.junit.Assert.*
import org.junit.Test

class StartPolicyTest {
    private val boot = "android.intent.action.BOOT_COMPLETED"
    private val quickBoot = "android.intent.action.QUICKBOOT_POWERON"
    private val update = "android.intent.action.MY_PACKAGE_REPLACED"

    @Test fun stopWinsOverBothOptions() {
        listOf(boot, quickBoot, update).forEach {
            assertFalse(StartPolicy.shouldStart(it, false, true, true))
        }
    }

    @Test fun eachOptionControlsItsOwnTrigger() {
        listOf(boot, quickBoot).forEach {
            assertTrue(StartPolicy.shouldStart(it, true, true, false))
            assertFalse(StartPolicy.shouldStart(it, true, false, true))
        }
        assertTrue(StartPolicy.shouldStart(update, true, false, true))
        assertFalse(StartPolicy.shouldStart(update, true, true, false))
    }

    @Test fun otherActionsNeverStart() {
        listOf(null, "", "android.intent.action.PACKAGE_REPLACED").forEach {
            assertFalse(StartPolicy.handles(it))
            assertFalse(StartPolicy.shouldStart(it, true, true, true))
        }
    }
}

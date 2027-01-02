package net.leviro.levix

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class AppLockPolicyTest {
    @Test
    fun locksOnlyAfterTheGraceTime() {
        assertFalse(AppLockPolicy.locksOnReturn(null, 100_000L))
        assertFalse(AppLockPolicy.locksOnReturn(10_000L, 10_000L + AppLockPolicy.GRACE_MS))
        assertTrue(AppLockPolicy.locksOnReturn(10_000L, 10_001L + AppLockPolicy.GRACE_MS))
    }
}

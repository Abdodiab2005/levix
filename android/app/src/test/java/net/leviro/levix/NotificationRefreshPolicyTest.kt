package net.leviro.levix

import org.junit.Assert.*
import org.junit.Test

class NotificationRefreshPolicyTest {
    @Test fun firstPostIsAlwaysPosted() {
        assertTrue(NotificationRefreshPolicy.shouldPost(null, "Starting", null, 0L, force = false))
        assertTrue(NotificationRefreshPolicy.shouldPost(null, "Starting", 1_000L, 1_000L, force = false))
        assertTrue(NotificationRefreshPolicy.shouldPost("Starting", "Starting", null, 1_000L, force = false))
    }

    @Test fun sameTextWithinSafetyWindowIsSkipped() {
        assertFalse(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "Connected",
                lastPostedAtMs = 1_000L,
                nowMs = 31_000L,
                force = false,
            ),
        )
    }

    @Test fun changedTextIsPosted() {
        assertTrue(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Starting",
                newText = "Connected",
                lastPostedAtMs = 1_000L,
                nowMs = 2_000L,
                force = false,
            ),
        )
    }

    @Test fun forcePostsEvenWhenUnchanged() {
        assertTrue(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "Connected",
                lastPostedAtMs = 1_000L,
                nowMs = 1_000L,
                force = true,
            ),
        )
    }

    @Test fun safetyRefreshSkipsExactlyAt600sAndPostsJustPast() {
        assertEquals(600_000L, NotificationRefreshPolicy.SAFETY_REFRESH_MS)
        val postedAt = 10_000L
        assertFalse(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "Connected",
                lastPostedAtMs = postedAt,
                nowMs = postedAt + 600_000L,
                force = false,
            ),
        )
        assertTrue(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "Connected",
                lastPostedAtMs = postedAt,
                nowMs = postedAt + 600_001L,
                force = false,
            ),
        )
    }

    @Test fun textChangeWithinSafetyWindowPostsImmediately() {
        assertTrue(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "Reconnecting",
                lastPostedAtMs = 10_000L,
                nowMs = 40_000L,
                force = false,
            ),
        )
        assertTrue(
            NotificationRefreshPolicy.shouldPost(
                lastText = "Connected",
                newText = "متصل",
                lastPostedAtMs = 10_000L,
                nowMs = 15_000L,
                force = false,
            ),
        )
    }

    @Test fun oneHourRunOf120TicksPostsAtMostSixTimes() {
        var lastText: String? = null
        var lastPostedAtMs: Long? = null
        val postTimes = mutableListOf<Long>()

        for (tick in 0 until 120) {
            val nowMs = tick * 30_000L
            if (NotificationRefreshPolicy.shouldPost(lastText, "Connected", lastPostedAtMs, nowMs, force = false)) {
                postTimes.add(nowMs)
                lastText = "Connected"
                lastPostedAtMs = nowMs
            }
        }

        assertTrue("expected at most 6 posts in 120 ticks, got ${postTimes.size}", postTimes.size <= 6)
        assertEquals(6, postTimes.size)
        assertEquals(0L, postTimes.first())
        for (i in 1 until postTimes.size) {
            val gap = postTimes[i] - postTimes[i - 1]
            assertTrue("expected refresh gap > 600_000 ms, got $gap", gap > NotificationRefreshPolicy.SAFETY_REFRESH_MS)
        }
    }
}

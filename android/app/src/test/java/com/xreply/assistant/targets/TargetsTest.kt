package com.xreply.assistant.targets

import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test

class TargetsTest {
    private val now = 10_000_000_000L
    private fun t(key: String, score: Int, postedAgoMin: Long = 30, seenAgoMin: Long = 0) = Target(
        key = key, name = "n", handle = "@h", text = "t", postedAt = now - postedAgoMin * 60_000,
        views = 0, likes = 0, replies = 0, score = score, reasons = emptyList(), speed = "",
        seenAt = now - seenAgoMin * 60_000,
    )

    @Test fun keyIgnoresCaseAndWhitespace() {
        assertEquals(targetKey("@Ada", "Hello   World"), targetKey("@ada", "hello world"))
    }

    @Test fun mergeKeepsUserFlagsAndFirstSeen() {
        val existing = t("a", 60).copy(draft = "my draft", replied = true, firstSeenAt = now - 5_000)
        val merged = mergeTargets(listOf(existing), listOf(t("a", 75)), now)
        assertEquals(1, merged.size)
        assertEquals(75, merged[0].score)
        assertEquals("my draft", merged[0].draft)
        assertTrue(merged[0].replied)
        assertEquals(now - 5_000, merged[0].firstSeenAt)
    }

    @Test fun mergeDropsOldAndStaleTargets() {
        val old = t("old", 90, postedAgoMin = 7 * 60)
        val stale = t("stale", 90, seenAgoMin = 121)
        val merged = mergeTargets(listOf(old, stale), listOf(t("new", 60)), now)
        assertEquals(listOf("new"), merged.map { it.key })
    }

    @Test fun panelSortsOpenFirstThenByScoreAndHidesDismissed() {
        val list = listOf(
            t("low", 55), t("high", 90), t("done", 99).copy(replied = true), t("gone", 95).copy(dismissed = true),
        )
        assertEquals(listOf("high", "low", "done"), panelTargets(list, now).map { it.key })
    }

    @Test fun repositoryJsonRoundTrips() {
        val original = t("k", 61).copy(draft = "d", reasons = listOf("recent", "asks a question"))
        assertEquals(listOf(original), TargetRepository.fromJson(TargetRepository.toJson(listOf(original))))
    }
}

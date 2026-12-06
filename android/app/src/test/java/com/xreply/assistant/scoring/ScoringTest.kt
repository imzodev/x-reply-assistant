package com.xreply.assistant.scoring

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

class ScoringTest {
    @Test fun parsesAges() {
        assertEquals(47 / 60.0, parseAgeHours("47m")!!, 1e-9)
        assertEquals(3.0, parseAgeHours("3h")!!, 0.0)
        assertEquals(48.0, parseAgeHours("2d")!!, 0.0)
        assertNull(parseAgeHours("Dec 4"))
    }

    // Expected values worked out by hand from scoring.js tiers.
    @Test fun fastFreshQuestionScoresHigh() {
        // 30 min old: age 20; 3000 views / 30 min = 100/min: 35 speed; 5 replies: 20 room; "?" 10 = 85
        val r = scoreTarget("What do you think?", views = 3000, likes = 10, replies = 5, ageHours = 0.5)
        assertEquals(85, r.score)
        assertEquals(listOf("just posted", "rising fast", "few replies yet", "asks a question"), r.reasons)
        assertEquals("100 views/min", r.speed)
    }

    @Test fun likesAreUsedWhenViewsAreHidden() {
        // 1h old (age tier 12 for <3h): 60 likes / 60 min = 1/min: 30 speed ("rising fast"); 10 replies: 20 room = 62
        val r = scoreTarget("hello", views = 0, likes = 60, replies = 10, ageHours = 1.0)
        assertEquals(62, r.score)
        assertEquals("1.0 likes/min", r.speed)
    }

    @Test fun minimumAgeStopsTinyPostsLookingViral() {
        val r = speedOf(views = 50, likes = 0, ageHours = 0.01)!!
        assertEquals(10.0, r.rate, 1e-9) // 50 views / 5 minutes
    }

    @Test fun oldPostsGetNoSpeedPoints() {
        val r = scoreTarget("x", views = 1_000_000, likes = 0, replies = 0, ageHours = 13.0)
        assertEquals(0, r.score)
    }

    @Test fun opinionBaitAndCapAt100() {
        val r = scoreTarget("Hot take: tabs beat spaces?", views = 100_000, likes = 0, replies = 0, ageHours = 0.2)
        assertTrue(r.reasons.contains("invites takes"))
        assertEquals(100, r.score)
    }

    @Test fun unknownAgeScoresOnlyTextSignals() {
        val r = scoreTarget("why?", views = 100, likes = 1, replies = 0, ageHours = null)
        assertEquals(10, r.score)
        assertEquals("", r.speed)
    }
}

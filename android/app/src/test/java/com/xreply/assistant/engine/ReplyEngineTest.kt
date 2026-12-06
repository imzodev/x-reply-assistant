package com.xreply.assistant.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class ReplyEngineTest {
    private val post = Post(name = "Ada", handle = "@ada", text = "Ship early.")

    @Test fun cleanReplyStripsThinkLabelsAndQuotes() {
        assertEquals("hello there", cleanReply("<think>hmm</think>Reply: \"hello there\"", 240))
        assertEquals("hi", cleanReply("```text\nhi\n```", 240))
    }

    @Test fun cleanReplyTruncatesByCodePoint() {
        val result = cleanReply("😀".repeat(10), 4)
        assertEquals(4, result.codePointCount(0, result.length))
    }

    @Test fun cleanReplyRejectsReasoningOnly() {
        try {
            cleanReply("<think>only thoughts</think>", 240)
            fail()
        } catch (e: ReplyException) {
            assertTrue(e.message!!.contains("reasoning"))
        }
    }

    @Test fun removeDashesMatchesJs() {
        assertEquals("in app buy", removeDashes("in-app buy"))
        assertEquals("yes, no", removeDashes("yes — , no").replace(" ,", ","))
        assertEquals("a b", removeDashes("a — b"))
        assertFalse(containsDash(removeDashes("x–y - z")))
    }

    @Test fun promptContainsRulesAndPost() {
        val msgs = buildMessages(post, Settings(maxChars = 200), "funny")
        assertEquals("system", msgs.first().role)
        assertTrue(msgs.first().content.contains("no more than 200 characters"))
        assertTrue(msgs.first().content.contains("genuinely funny"))
        assertTrue(msgs.last().content.contains("Author: Ada @ada"))
        assertTrue(msgs.last().content.contains("<post>\nShip early.\n</post>"))
    }

    @Test fun unknownToneFallsBackToSettingsThenGeneral() {
        val msgs = buildMessages(post, Settings(tone = "hype"), "nonsense")
        assertTrue(msgs.first().content.contains("enthusiastic"))
        val general = buildMessages(post, Settings(tone = "bogus"), null)
        assertTrue(general.first().content.contains("natural, thoughtful"))
    }

    @Test fun examplesBecomeTurnsOldestFirst() {
        val turns = buildExampleTurns(listOf(Example("new post", "new reply"), Example("old post", "old reply")))
        assertEquals(4, turns.size)
        assertTrue(turns[0].content.contains("old post"))
        assertEquals("new reply", turns[3].content)
        val msgs = buildMessages(post, Settings(), null, turns)
        assertTrue(msgs.first().content.contains("earlier replies in this conversation"))
        assertEquals(6, msgs.size)
    }

    @Test fun maxCharsIsClamped() {
        assertEquals(280, getMaxChars(Settings(maxChars = 9999)))
        assertEquals(40, getMaxChars(Settings(maxChars = 1)))
    }

    @Test fun retriesDashesOnceThenStrips() {
        var calls = 0
        val api = ChatApi { _, _ -> calls++; Completion("stop", "well-known fact") }
        assertEquals("well known fact", generateReply(api, post, Settings()))
        assertEquals(2, calls)
    }

    @Test fun retriesEmptyThenSucceeds() {
        var calls = 0
        val api = ChatApi { _, temp ->
            calls++
            if (calls == 1) Completion("stop", "") else {
                assertTrue(temp > 0.9)
                Completion("stop", "nice one")
            }
        }
        assertEquals("nice one", generateReply(api, post, Settings()))
    }

    @Test fun authAndRateLimitErrorsAreNotRetried() {
        var calls = 0
        val api = ChatApi { _, _ -> calls++; throw ApiException(401, "bad key") }
        try { generateReply(api, post, Settings()); fail() } catch (e: ReplyException) {
            assertTrue(e.message!!.contains("Authentication failed"))
        }
        assertEquals(1, calls)
    }

    @Test fun buildApiRequiresKeyAndHttps() {
        try { buildApi(Settings()); fail() } catch (e: ReplyException) {
            assertTrue(e.message!!.contains("No API key"))
        }
        try {
            buildApi(Settings(apiKeys = mapOf("openai" to "k"), baseUrls = mapOf("openai" to "http://x")))
            fail()
        } catch (e: ReplyException) {
            assertTrue(e.message!!.contains("HTTPS"))
        }
    }
}

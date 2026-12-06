package com.xreply.assistant.engine

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Assert.fail
import org.junit.Test

class StyleTest {
    private fun ex(post: String, sample: String, reply: String) = Example(post = post, reply = reply, sample = sample)

    @Test fun onlyEditedDraftsCount() {
        val list = listOf(ex("p1", "same", "same"), ex("p2", "draft", "mine"), ex("p3", "", "typed"), ex("", "a", "b"))
        assertEquals(listOf("p2"), editedExamples(list).map { it.post })
    }

    @Test fun noEditedExamplesMeansNoUpdate() {
        assertNull(styleMessages("rules", listOf(ex("p", "same", "same"))))
        var called = false
        assertNull(summarizeStyle({ _, _ -> called = true; Completion("stop", "x") }, "", emptyList()))
        assertTrue(!called)
    }

    @Test fun messagesIncludeDraftReplyAndCurrentRules() {
        val msgs = styleMessages("- no emojis", listOf(ex("the post", "ai draft", "my reply")))!!
        assertTrue(msgs[0].content.contains("at most 10 short rules"))
        val user = msgs[1].content
        assertTrue(user.startsWith("Current rules:\n<rules>\n- no emojis\n</rules>"))
        assertTrue(user.contains("<ai-draft>\nai draft\n</ai-draft>"))
        assertTrue(user.contains("<their-reply>\nmy reply\n</their-reply>"))
    }

    @Test fun summaryStripsThinkingAndRejectsEmpty() {
        val e = listOf(ex("p", "a", "b"))
        assertEquals("- rule", summarizeStyle({ _, _ -> Completion("stop", "<think>x</think>\n- rule\n") }, "", e))
        try { summarizeStyle({ _, _ -> Completion("stop", "<think>x</think>") }, "", e); fail() } catch (_: ReplyException) {}
    }
}

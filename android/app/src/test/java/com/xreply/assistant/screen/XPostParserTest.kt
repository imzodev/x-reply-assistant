package com.xreply.assistant.screen

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertNull
import org.junit.Assert.assertTrue
import org.junit.Test

/** Parses the text dumps written by XAccessibilityService.dumpScreen. */
private fun loadDump(name: String): UiNode {
    val lines = XPostParserTest::class.java.getResource("/x-dumps/$name")!!.readText().lines()
    val header = Regex("""^(\s*)(\S+) id=(\S+) \[(-?\d+),(-?\d+),(-?\d+),(-?\d+)](.*)$""", RegexOption.DOT_MATCHES_ALL)
    val attr = Regex("""( click)?( edit)?( scroll)?(?: text="(.*?)")?(?: desc="(.*)")?$""", RegexOption.DOT_MATCHES_ALL)

    // Multi-line text continues on lines that are not node lines.
    val merged = mutableListOf<String>()
    for (line in lines.drop(1)) {
        if (line.isBlank() && merged.isEmpty()) continue
        if (Regex("""^\s*\S+ id=\S+ \[-?\d+,""").containsMatchIn(line)) merged += line else if (merged.isNotEmpty()) merged[merged.lastIndex] += "\n$line"
    }

    var root: UiNode? = null
    val stack = ArrayList<UiNode>()
    for (line in merged) {
        val m = header.matchEntire(line)!!
        val depth = m.groupValues[1].length / 2
        val a = attr.find(m.groupValues[8].trim().let { " $it" })!!
        val node = UiNode(
            cls = m.groupValues[2],
            id = m.groupValues[3].takeIf { it != "null" },
            text = a.groups[4]?.value,
            desc = a.groups[5]?.value,
            left = m.groupValues[4].toInt(), top = m.groupValues[5].toInt(),
            right = m.groupValues[6].toInt(), bottom = m.groupValues[7].toInt(),
            clickable = a.groups[1] != null,
            editable = a.groups[2] != null,
        )
        while (stack.size > depth) stack.removeAt(stack.lastIndex)
        if (stack.isEmpty()) root = node else stack.last().add(node)
        stack += node
    }
    return root!!
}

class XPostParserTest {
    @Test fun parsesCounts() {
        assertEquals(340L, XPostParser.parseCount("340"))
        assertEquals(5_200_000L, XPostParser.parseCount("5.2M"))
        assertEquals(1_234L, XPostParser.parseCount("1,234"))
        assertEquals(12_500L, XPostParser.parseCount("12.5K"))
        assertNull(XPostParser.parseCount("Show more"))
    }

    @Test fun readsPostsFromFeed() {
        val posts = XPostParser.parse(loadDump("feed.txt"))
        assertTrue("expected several posts", posts.size >= 2)
        val first = posts.first()
        assertEquals("@Jackoffical09", first.post.handle)
        assertEquals("Jack⚡", first.post.name)
        assertEquals("47m", first.age)
        assertTrue(first.post.text.startsWith("Python vs Golang vs JavaScript"))
        assertTrue(first.post.text.contains("Which one are you choosing?"))
        assertEquals(2L, first.metrics.reposts)
        assertEquals(3L, first.metrics.likes)
        assertTrue(first.hasImage)
        assertNotNull(first.replyButton)
    }

    @Test fun skipsPromotedPostWithoutHeader() {
        val posts = XPostParser.parse(loadDump("feed.txt"))
        assertTrue(posts.none { it.post.text.contains("Trade Republic") })
    }

    @Test fun readsRepliesOnDetailScreen() {
        val posts = XPostParser.parse(loadDump("detail.txt"))
        val reply = posts.first { it.post.handle == "@tylerarentsen" }
        assertEquals("39m", reply.age)
        assertEquals("I grew up on JavaScript🤷🏽‍♂️I’m biased", reply.post.text)
        assertEquals(2L, reply.metrics.likes)
    }

    @Test fun findsComposer() {
        val composer = XPostParser.findComposer(loadDump("composer.txt"))
        assertNotNull(composer)
        assertEquals("EditText", composer!!.cls)
    }

    @Test fun picksPostAtScreenCentre() {
        val posts = XPostParser.parse(loadDump("feed.txt"))
        val chosen = XPostParser.pickCentral(posts, 2400)!!
        assertTrue(1200 in chosen.top..chosen.bottom || posts.none { 1200 in it.top..it.bottom })
    }
}

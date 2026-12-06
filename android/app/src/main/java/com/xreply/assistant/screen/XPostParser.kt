package com.xreply.assistant.screen

import com.xreply.assistant.engine.Post

/**
 * A snapshot of one accessibility node. The parser works on this instead of
 * AccessibilityNodeInfo so it can be tested against dumps from a real phone.
 */
class UiNode(
    val cls: String,
    val id: String?,
    val text: String?,
    val desc: String?,
    val left: Int,
    val top: Int,
    val right: Int,
    val bottom: Int,
    val clickable: Boolean = false,
    val editable: Boolean = false,
    /** The live node, used by the service to click and type. Null in tests. */
    val source: Any? = null,
) {
    val children = mutableListOf<UiNode>()
    var parent: UiNode? = null

    fun add(child: UiNode): UiNode {
        child.parent = this
        children += child
        return child
    }

    fun walk(): Sequence<UiNode> = sequence {
        yield(this@UiNode)
        for (child in children) yieldAll(child.walk())
    }
}

data class Metrics(
    val replies: Long? = null,
    val reposts: Long? = null,
    val likes: Long? = null,
    val views: Long? = null,
)

/** A post found on screen. */
class ScreenPost(
    val post: Post,
    val age: String,
    val metrics: Metrics,
    val hasImage: Boolean,
    val top: Int,
    val bottom: Int,
    /** The header row (name, handle, age); chips are drawn beside it. */
    val headerTop: Int,
    val headerBottom: Int,
    /** The "Reply" button node in this post's action row. */
    val replyButton: UiNode?,
)

/**
 * Reads posts out of the X app's accessibility tree. X draws its timeline with
 * Jetpack Compose, so there are almost no view ids; posts are recognised by
 * structure. Every selector lives here.
 */
object XPostParser {
    private const val HEADER_ID = "timeline_post"
    private val HANDLE = Regex("^@\\w{1,15}$")
    private val AGE = Regex("^·\\s*(\\d+\\s*[smhdw]|[A-Z][a-z]{2} \\d{1,2}.*)$")
    private val COUNT = Regex("^([\\d.,]+)\\s*([KMB])?$", RegexOption.IGNORE_CASE)

    fun parse(root: UiNode): List<ScreenPost> =
        root.walk()
            .filter { it.id == HEADER_ID }
            .mapNotNull { header -> header.parent?.let { parsePost(header, it) } }
            .toList()

    private fun parsePost(header: UiNode, container: UiNode): ScreenPost? {
        val headerTexts = header.walk().mapNotNull { it.text }.toList()
        val handle = headerTexts.firstOrNull { HANDLE.matches(it.trim()) } ?: return null
        val name = headerTexts.firstOrNull { it != handle && !AGE.matches(it.trim()) }.orEmpty()
        val age = headerTexts.firstOrNull { AGE.matches(it.trim()) }.orEmpty().trimStart('·', ' ')

        // Body text: direct TextViews of the container that sit below the header.
        val headerBottom = header.bottom
        val bodies = container.children
            .filter { it.cls == "TextView" && !it.text.isNullOrBlank() && it.top >= headerBottom - 4 }
        val body = bodies.joinToString("\n") { it.text!!.trim() }
            .removeSuffix("Show more").trim()

        // Quoted post and image alt text live deeper in the container.
        val images = container.walk().filter { it.cls == "ImageView" && it.desc == "Image" }.toList()
        val alts = container.walk()
            .filter { it.cls == "ImageView" && it.desc != null && it.desc != "Image" && it.desc != name && it.left > 100 }
            .mapNotNull { it.desc }.toList()

        val replyButton = actionNode(container, "Reply")
        val metrics = Metrics(
            replies = countFor(container, "Reply"),
            reposts = countFor(container, "Repost"),
            likes = countFor(container, "Like"),
            views = countFor(container, "Impressions"),
        )

        return ScreenPost(
            post = Post(name = name, handle = handle, text = body, imageAlts = alts),
            age = age,
            metrics = metrics,
            hasImage = images.isNotEmpty(),
            top = container.top,
            bottom = container.bottom,
            headerTop = header.top,
            headerBottom = header.bottom,
            replyButton = replyButton,
        )
    }

    private fun actionNode(container: UiNode, label: String): UiNode? =
        container.walk().firstOrNull { it.desc == label }

    private fun countFor(container: UiNode, label: String): Long? {
        val node = actionNode(container, label) ?: return null
        var group: UiNode? = node
        while (group != null && group !== container && !group.clickable) group = group.parent
        if (group == null || group === container) return null
        val text = group.walk().firstNotNullOfOrNull { n ->
            n.text?.trim()?.takeIf { n.cls == "TextView" && COUNT.matches(it) }
        } ?: return null
        return parseCount(text)
    }

    fun parseCount(text: String): Long? {
        val m = COUNT.matchEntire(text.trim()) ?: return null
        val number = m.groupValues[1].replace(",", "").toDoubleOrNull() ?: return null
        val factor = when (m.groupValues[2].uppercase()) {
            "K" -> 1_000.0
            "M" -> 1_000_000.0
            "B" -> 1_000_000_000.0
            else -> 1.0
        }
        return Math.round(number * factor)
    }

    /** The post whose vertical span contains the screen centre, else the closest one. */
    fun pickCentral(posts: List<ScreenPost>, screenHeight: Int): ScreenPost? {
        val center = screenHeight / 2
        return posts.minByOrNull { p ->
            if (center in p.top..p.bottom) 0 else minOf(kotlin.math.abs(p.top - center), kotlin.math.abs(p.bottom - center))
        }
    }

    /** The reply box shown after tapping Reply: the only editable node on screen. */
    fun findComposer(root: UiNode): UiNode? = root.walk().firstOrNull { it.editable }
}

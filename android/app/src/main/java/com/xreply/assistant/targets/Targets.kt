package com.xreply.assistant.targets

import com.xreply.assistant.engine.Post
import com.xreply.assistant.scoring.parseAgeHours
import com.xreply.assistant.scoring.scoreTarget
import com.xreply.assistant.screen.ScreenPost

// Ported from src/targets.js: good reply targets the user scrolled past, kept
// so they can come back to them.

const val QUEUE_MIN_SCORE = 50
const val MAX_TARGETS = 40
const val TARGET_MAX_AGE_HOURS = 6
/** Dropped when not seen again for this long (its numbers are stale by then). */
const val TARGET_STALE_MINUTES = 120
const val PANEL_LIMIT = 15

data class Target(
    /** The X app exposes no post id, so posts are keyed by handle plus the start of the text. */
    val key: String,
    val name: String,
    val handle: String,
    val text: String,
    val postedAt: Long,
    val views: Long,
    val likes: Long,
    val replies: Long,
    val score: Int,
    val reasons: List<String>,
    val speed: String,
    val seenAt: Long,
    val firstSeenAt: Long = seenAt,
    val draft: String = "",
    val replied: Boolean = false,
    val dismissed: Boolean = false,
) {
    fun toPost() = Post(name = name, handle = handle, text = text)
}

fun targetKey(handle: String, text: String): String =
    handle.lowercase() + "|" + text.trim().replace(Regex("\\s+"), " ").take(80).lowercase()

/** Scores a post read from the screen. Null when there is nothing to reply to. */
fun evaluate(screen: ScreenPost, now: Long): Target? {
    val post = screen.post
    if (post.text.isBlank() || post.handle.isBlank()) return null
    val ageHours = parseAgeHours(screen.age)
    val m = screen.metrics
    val result = scoreTarget(post.text, m.views ?: 0, m.likes ?: 0, m.replies ?: 0, ageHours)
    return Target(
        key = targetKey(post.handle, post.text),
        name = post.name,
        handle = post.handle,
        text = post.text.take(4_000),
        postedAt = if (ageHours != null) now - (ageHours * 3_600_000).toLong() else now,
        views = m.views ?: 0,
        likes = m.likes ?: 0,
        replies = m.replies ?: 0,
        score = result.score,
        reasons = result.reasons,
        speed = result.speed,
        seenAt = now,
    )
}

private fun isLive(t: Target, now: Long) =
    now - t.postedAt < TARGET_MAX_AGE_HOURS * 3_600_000L && now - t.seenAt < TARGET_STALE_MINUTES * 60_000L

/** Upserts freshly seen targets, keeping the user's flags and when each was first seen. */
fun mergeTargets(list: List<Target>, incoming: List<Target>, now: Long): List<Target> {
    val byKey = LinkedHashMap<String, Target>()
    list.filter { isLive(it, now) }.forEach { byKey[it.key] = it }
    for (t in incoming) {
        val previous = byKey[t.key]
        byKey[t.key] = t.copy(
            seenAt = now,
            firstSeenAt = previous?.firstSeenAt ?: now,
            draft = previous?.draft.orEmpty(),
            replied = previous?.replied ?: false,
            dismissed = previous?.dismissed ?: false,
        )
    }
    return byKey.values.sortedByDescending { it.seenAt }.take(MAX_TARGETS)
}

/** What the list shows: live, not dismissed; open targets first (best score first), then replied ones. */
fun panelTargets(list: List<Target>, now: Long): List<Target> =
    list.filter { isLive(it, now) && !it.dismissed }
        .sortedWith(compareBy<Target> { it.replied }.thenByDescending { it.score }.thenByDescending { it.postedAt })
        .take(PANEL_LIMIT)

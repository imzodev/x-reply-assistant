package com.xreply.assistant.scoring

import kotlin.math.max
import kotlin.math.min
import kotlin.math.roundToInt

// Ported from src/scoring.js (author and watchlist signals are left out for now).
// The best targets are posts taking off right now that still have few replies.

const val GOOD_TARGET_THRESHOLD = 60

private val OPINION_REGEX = Regex(
    "\\b(hot take|unpopular|change my mind|convince me|am i the only|controversial take)\\b",
    RegexOption.IGNORE_CASE,
)

// Posts younger than this are treated as this old, so a 1-minute-old post
// with a handful of views doesn't look viral.
private const val MIN_AGE_MINUTES = 5.0
private const val MAX_SPEED_AGE_HOURS = 12.0

// (max age in hours, points, reason)
private val AGE_TIERS = listOf(Triple(1.0, 20, "just posted"), Triple(3.0, 12, "recent"), Triple(6.0, 5, null))
private val VIEW_SPEED_TIERS = listOf(100.0 to 35, 30.0 to 30, 10.0 to 20, 3.0 to 10)
private val LIKE_SPEED_TIERS = listOf(2.0 to 35, 0.6 to 30, 0.2 to 20, 0.06 to 10)
private const val FAST_SPEED_POINTS = 30
private const val ROOM_MIN_SPEED_POINTS = 20
// (fewer than N replies, points, reason)
private val ROOM_TIERS = listOf(Triple(20, 20, "few replies yet"), Triple(50, 12, "room near the top"), Triple(150, 5, null))
private const val QUESTION_POINTS = 10
private const val OPINION_POINTS = 15

data class Speed(val rate: Double, val byViews: Boolean, val label: String)

data class ScoreResult(val score: Int, val reasons: List<String>, val speed: String, val rate: Double?)

private fun tierPoints(tiers: List<Pair<Double, Int>>, value: Double): Int =
    tiers.firstOrNull { value >= it.first }?.second ?: 0

fun formatRate(rate: Double): String =
    if (rate >= 10) rate.roundToInt().toString() else String.format(java.util.Locale.US, "%.1f", rate)

/** Views (or likes) per minute since posting. Null when the age is unknown. */
fun speedOf(views: Long, likes: Long, ageHours: Double?): Speed? {
    if (ageHours == null || ageHours < 0) return null
    val minutes = max(MIN_AGE_MINUTES, ageHours * 60)
    val byViews = views > 0
    val rate = (if (byViews) views else likes) / minutes
    return Speed(rate, byViews, "${formatRate(rate)} ${if (byViews) "views" else "likes"}/min")
}

/** "47m", "3h", "2d", "1w" as hours. Null for dates ("Dec 4") and anything else. */
fun parseAgeHours(age: String): Double? {
    val m = Regex("^(\\d+)\\s*([smhdw])$").matchEntire(age.trim()) ?: return null
    val n = m.groupValues[1].toDouble()
    return when (m.groupValues[2]) {
        "s" -> n / 3600
        "m" -> n / 60
        "h" -> n
        "d" -> n * 24
        else -> n * 168
    }
}

fun scoreTarget(text: String, views: Long, likes: Long, replies: Long, ageHours: Double?): ScoreResult {
    val reasons = mutableListOf<String>()
    var score = 0
    val lower = text.lowercase()

    if (ageHours != null && ageHours >= 0) {
        AGE_TIERS.firstOrNull { ageHours < it.first }?.let {
            score += it.second
            it.third?.let(reasons::add)
        }
    }

    val speed = speedOf(views, likes, ageHours)
    var speedPoints = 0
    if (speed != null && ageHours!! < MAX_SPEED_AGE_HOURS) {
        speedPoints = tierPoints(if (speed.byViews) VIEW_SPEED_TIERS else LIKE_SPEED_TIERS, speed.rate)
    }
    if (speedPoints > 0) {
        score += speedPoints
        reasons += if (speedPoints >= FAST_SPEED_POINTS) "rising fast" else "picking up"
    }
    if (speedPoints >= ROOM_MIN_SPEED_POINTS) {
        ROOM_TIERS.firstOrNull { replies < it.first }?.let {
            score += it.second
            it.third?.let(reasons::add)
        }
    }

    if ("?" in lower) {
        score += QUESTION_POINTS
        reasons += "asks a question"
    }
    if (OPINION_REGEX.containsMatchIn(lower)) {
        score += OPINION_POINTS
        reasons += "invites takes"
    }
    return ScoreResult(min(100, score), reasons, speed?.label.orEmpty(), speed?.rate)
}

package com.xreply.assistant.targets

import android.content.Context
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

/** Shared by the accessibility service and the app screens (same process). Persisted as JSON. */
object TargetRepository {
    private var file: File? = null
    private val state = MutableStateFlow<List<Target>>(emptyList())
    val targets: StateFlow<List<Target>> = state

    @Synchronized
    fun init(context: Context) {
        if (file != null) return
        file = File(context.applicationContext.filesDir, "targets.json")
        state.value = runCatching { fromJson(file!!.readText()) }.getOrDefault(emptyList())
    }

    @Synchronized
    fun addSightings(sightings: List<Target>, now: Long = System.currentTimeMillis()) {
        val queued = sightings.filter { it.score >= QUEUE_MIN_SCORE }
        if (queued.isEmpty()) return
        update(mergeTargets(state.value, queued, now))
    }

    @Synchronized
    fun patch(key: String, change: (Target) -> Target) =
        update(state.value.map { if (it.key == key) change(it) else it })

    private fun update(next: List<Target>) {
        state.value = next
        runCatching { file?.writeText(toJson(next)) }
    }

    fun toJson(list: List<Target>): String = JSONArray().also { array ->
        list.forEach { t ->
            array.put(
                JSONObject()
                    .put("key", t.key).put("name", t.name).put("handle", t.handle).put("text", t.text)
                    .put("postedAt", t.postedAt).put("views", t.views).put("likes", t.likes)
                    .put("replies", t.replies).put("score", t.score).put("speed", t.speed)
                    .put("reasons", JSONArray(t.reasons)).put("seenAt", t.seenAt)
                    .put("firstSeenAt", t.firstSeenAt).put("draft", t.draft)
                    .put("replied", t.replied).put("dismissed", t.dismissed),
            )
        }
    }.toString()

    fun fromJson(json: String): List<Target> {
        val array = JSONArray(json)
        return (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            Target(
                key = o.getString("key"), name = o.optString("name"), handle = o.getString("handle"),
                text = o.getString("text"), postedAt = o.getLong("postedAt"), views = o.optLong("views"),
                likes = o.optLong("likes"), replies = o.optLong("replies"), score = o.getInt("score"),
                reasons = o.optJSONArray("reasons")?.let { r -> (0 until r.length()).map(r::getString) }.orEmpty(),
                speed = o.optString("speed"), seenAt = o.getLong("seenAt"),
                firstSeenAt = o.optLong("firstSeenAt", o.getLong("seenAt")), draft = o.optString("draft"),
                replied = o.optBoolean("replied"), dismissed = o.optBoolean("dismissed"),
            )
        }
    }
}

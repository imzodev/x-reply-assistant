package com.xreply.assistant.voice

import android.content.Context
import com.xreply.assistant.engine.Example
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import org.json.JSONArray
import org.json.JSONObject
import java.io.File

const val MAX_EXAMPLES = 50

/** Training examples, newest first. Shared by the service and the app screens. */
object ExampleRepository {
    private var file: File? = null
    private val state = MutableStateFlow<List<Example>>(emptyList())
    val examples: StateFlow<List<Example>> = state

    @Synchronized
    fun init(context: Context) {
        if (file != null) return
        file = File(context.applicationContext.filesDir, "examples.json")
        state.value = runCatching { fromJson(file!!.readText()) }.getOrDefault(emptyList())
    }

    @Synchronized
    fun add(example: Example) = update(listOf(example.copy(createdAt = System.currentTimeMillis())) + state.value)

    @Synchronized
    fun replace(id: String, reply: String) =
        update(state.value.map { if (it.id == id) it.copy(reply = reply.trim()) else it })

    @Synchronized
    fun delete(id: String) = update(state.value.filter { it.id != id })

    private fun update(next: List<Example>) {
        state.value = next.take(MAX_EXAMPLES)
        runCatching { file?.writeText(toJson(state.value)) }
    }

    fun toJson(list: List<Example>): String = JSONArray().also { array ->
        list.forEach {
            array.put(
                JSONObject().put("id", it.id).put("createdAt", it.createdAt)
                    .put("post", it.post).put("sample", it.sample).put("reply", it.reply),
            )
        }
    }.toString()

    fun fromJson(json: String): List<Example> {
        val array = JSONArray(json)
        return (0 until array.length()).map { i ->
            val o = array.getJSONObject(i)
            Example(
                post = o.getString("post"), reply = o.getString("reply"), sample = o.optString("sample"),
                id = o.getString("id"), createdAt = o.optLong("createdAt"),
            )
        }
    }
}

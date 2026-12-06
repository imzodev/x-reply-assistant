package com.xreply.assistant.engine

import org.json.JSONObject
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ModelsTest {
    private val msgs = listOf(ChatMessage("user", "hi"))
    private fun body(provider: String, model: String, effort: String) =
        JSONObject(requestBody(provider, model, effort, msgs, 0.9))

    @Test fun openAiNoReasoningSendsTemperature() {
        val b = body("openai", "gpt-6-luna", "none")
        assertEquals("none", b.getString("reasoning_effort"))
        assertEquals(0.9, b.getDouble("temperature"), 0.0)
        assertEquals(600, b.getInt("max_completion_tokens"))
        assertFalse(b.has("max_tokens"))
    }

    @Test fun openAiReasoningOmitsTemperatureAndGrowsBudget() {
        val b = body("openai", "gpt-6.2-sol", "high")
        assertEquals("high", b.getString("reasoning_effort"))
        assertFalse(b.has("temperature"))
        assertEquals(4000, b.getInt("max_completion_tokens"))
    }

    @Test fun deepSeekTogglesThinking() {
        val off = body("deepseek", "deepseek-flash", "none")
        assertEquals("disabled", off.getJSONObject("thinking").getString("type"))
        assertFalse(off.has("reasoning_effort"))
        assertTrue(off.has("temperature"))
        val on = body("deepseek", "deepseek-v4-pro", "max")
        assertEquals("enabled", on.getJSONObject("thinking").getString("type"))
        assertEquals("max", on.getString("reasoning_effort"))
        assertFalse(on.has("temperature"))
    }

    @Test fun miniMaxKeepsThinkingOutOfContent() {
        val b = body("minimax", "MiniMax-M4", "low")
        assertEquals("low", b.getString("reasoning_effort"))
        assertTrue(b.getBoolean("reasoning_split"))
        assertFalse(b.has("temperature"))
        val m3 = body("minimax", "MiniMax-M3", "none")
        assertEquals("disabled", m3.getJSONObject("thinking").getString("type"))
        assertFalse(m3.has("reasoning_effort"))
    }

    @Test fun selectionFallsBackToValidDefaults() {
        val s = Settings(provider = "openai", models = mapOf("openai" to "gone-model"))
        assertEquals("gpt-6-luna", selectedModel(s).id)
        assertEquals("none", selectedEffort(s))
        val bad = Settings(provider = "openai", models = mapOf("openai" to "gpt-6.2-sol"), efforts = mapOf("openai:gpt-6.2-sol" to "none"))
        assertEquals("low", selectedEffort(bad)) // Sol does not accept none
        val ok = Settings(provider = "openai", models = mapOf("openai" to "gpt-6.2-sol"), efforts = mapOf("openai:gpt-6.2-sol" to "max"))
        assertEquals("max", selectedEffort(ok))
    }

    @Test fun everyDefaultEffortIsValid() {
        MODELS.values.flatten().forEach { assertTrue(it.id, it.defaultEffort in it.efforts) }
    }
}

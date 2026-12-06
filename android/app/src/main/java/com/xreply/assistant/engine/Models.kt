package com.xreply.assistant.engine

import org.json.JSONArray
import org.json.JSONObject

/**
 * Models offered in the app, from each provider's own docs (checked Dec 2026).
 * [efforts] are the values the model accepts, lowest first. "none" means no
 * reasoning. An empty list means the model has no effort setting.
 */
data class ModelOption(
    val id: String,
    val label: String,
    val efforts: List<String>,
    val defaultEffort: String,
)

private val OPENAI_FULL = listOf("low", "medium", "high", "xhigh", "max")
private val OPENAI_WITH_NONE = listOf("none") + OPENAI_FULL

val MODELS: Map<String, List<ModelOption>> = mapOf(
    "openai" to listOf(
        ModelOption("gpt-6-luna", "GPT-6 Luna (cheapest, fast)", OPENAI_WITH_NONE, "none"),
        ModelOption("gpt-6.1-terra", "GPT-6.1 Terra (balanced)", OPENAI_WITH_NONE, "none"),
        ModelOption("gpt-6.2-sol", "GPT-6.2 Sol (everyday)", OPENAI_FULL, "low"),
        ModelOption("gpt-6.2-astra", "GPT-6.2 Astra (most capable)", OPENAI_FULL, "low"),
    ),
    "deepseek" to listOf(
        ModelOption("deepseek-flash", "DeepSeek V4.1 Flash (cheapest)", listOf("none", "low", "high", "max"), "none"),
        ModelOption("deepseek-v4-pro", "DeepSeek V4 Pro", listOf("none", "low", "high", "max"), "none"),
    ),
    "minimax" to listOf(
        ModelOption("MiniMax-M4", "MiniMax M4 (flagship)", listOf("low", "medium", "high", "xhigh", "max"), "low"),
        ModelOption("MiniMax-M3.1-Flash", "MiniMax M3.1 Flash", listOf("low", "medium", "high", "xhigh", "max"), "low"),
        ModelOption("MiniMax-M3", "MiniMax M3", listOf("none"), "none"),
    ),
)

fun defaultModel(providerId: String): ModelOption = MODELS.getValue(providerId).first()

/** The model chosen in [settings] for its provider, falling back to the provider's first model. */
fun selectedModel(settings: Settings): ModelOption {
    val options = MODELS[settings.provider] ?: return defaultModel("openai")
    return options.firstOrNull { it.id == settings.models[settings.provider] } ?: options.first()
}

/** The effort chosen for the selected model, or its default when unset or no longer valid. */
fun selectedEffort(settings: Settings): String {
    val model = selectedModel(settings)
    val chosen = settings.efforts["${settings.provider}:${model.id}"]
    return if (chosen != null && chosen in model.efforts) chosen else model.defaultEffort
}

/** Reasoning models spend tokens thinking before the reply, so they need a larger budget. */
fun outputTokenBudget(effort: String) = if (effort == "none") 600 else 4_000

/**
 * Builds the chat completions request for a provider. Each provider spells the
 * reasoning controls differently, and several reject temperature while
 * reasoning is on, so those parameters are decided here in one place.
 */
fun requestBody(
    providerId: String,
    model: String,
    effort: String,
    messages: List<ChatMessage>,
    temperature: Double,
): String {
    val body = JSONObject().put("model", model).put(
        "messages",
        JSONArray().also { array ->
            messages.forEach { array.put(JSONObject().put("role", it.role).put("content", it.content)) }
        },
    )
    val budget = outputTokenBudget(effort)
    when (providerId) {
        "openai" -> {
            body.put("max_completion_tokens", budget)
            if (effort == "none") body.put("temperature", temperature)
            body.put("reasoning_effort", effort)
        }
        "deepseek" -> {
            body.put("max_tokens", budget)
            if (effort == "none") {
                body.put("thinking", JSONObject().put("type", "disabled"))
                body.put("temperature", temperature)
            } else {
                body.put("thinking", JSONObject().put("type", "enabled"))
                body.put("reasoning_effort", effort)
            }
        }
        "minimax" -> {
            // Temperature is fixed by MiniMax. Keep thinking out of `content`.
            body.put("max_tokens", budget)
            body.put("reasoning_split", true)
            if (effort == "none") body.put("thinking", JSONObject().put("type", "disabled"))
            else body.put("reasoning_effort", effort)
        }
        else -> {
            body.put("max_tokens", budget)
            body.put("temperature", temperature)
        }
    }
    return body.toString()
}

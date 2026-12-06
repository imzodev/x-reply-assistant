package com.xreply.assistant.engine

import okhttp3.MediaType.Companion.toMediaType
import okhttp3.OkHttpClient
import okhttp3.Request
import okhttp3.RequestBody.Companion.toRequestBody
import org.json.JSONObject
import java.io.IOException
import java.util.concurrent.TimeUnit

/** One chat completion call. Swappable so the retry logic can be tested. */
fun interface ChatApi {
    /** Returns (finish_reason, content). Throws [ApiException] for HTTP errors. */
    fun complete(messages: List<ChatMessage>, temperature: Double): Completion
}

data class Completion(val finishReason: String?, val content: String?)

class ApiException(val status: Int, message: String) : Exception(message)

class OpenAiCompatibleApi(
    private val providerId: String,
    private val baseUrl: String,
    private val apiKey: String,
    private val model: String,
    private val effort: String,
    private val http: OkHttpClient = OkHttpClient.Builder()
        .callTimeout(30, TimeUnit.SECONDS)
        .build(),
) : ChatApi {
    override fun complete(messages: List<ChatMessage>, temperature: Double): Completion {
        val body = requestBody(providerId, model, effort, messages, temperature)
        val request = Request.Builder()
            .url("${baseUrl.trimEnd('/')}/chat/completions")
            .header("Authorization", "Bearer $apiKey")
            .post(body.toRequestBody("application/json".toMediaType()))
            .build()
        http.newCall(request).execute().use { response ->
            val text = response.body.string()
            if (!response.isSuccessful) {
                val detail = runCatching {
                    JSONObject(text).optJSONObject("error")?.optString("message")
                }.getOrNull()
                throw ApiException(response.code, detail?.takeIf { it.isNotBlank() } ?: "HTTP ${response.code}")
            }
            val choice = JSONObject(text).optJSONArray("choices")?.optJSONObject(0)
                ?: throw ReplyException("The API returned no choices.")
            return Completion(
                choice.optString("finish_reason").ifEmpty { null },
                choice.optJSONObject("message")?.optString("content"),
            )
        }
    }
}

/** Validates the configured provider and returns an API client for it. */
fun buildApi(settings: Settings): Pair<ChatApi, String> {
    val provider = PROVIDERS.firstOrNull { it.id == settings.provider }
        ?: throw ReplyException("Unknown provider: ${settings.provider}")
    val apiKey = settings.apiKeys[provider.id].orEmpty().trim()
    if (apiKey.isEmpty()) {
        throw ReplyException("No API key is set for ${provider.label}. Open the app and add one.")
    }
    val baseUrl = settings.baseUrls[provider.id].orEmpty().trim().ifEmpty { provider.baseUrl }
    if (!baseUrl.startsWith("https://", ignoreCase = true)) {
        throw ReplyException("The API base URL must use HTTPS.")
    }
    val model = selectedModel(settings).id
    return OpenAiCompatibleApi(provider.id, baseUrl, apiKey, model, selectedEffort(settings)) to model
}

/** Same retry behaviour as generateReply in background.js. */
fun generateReply(
    api: ChatApi,
    post: Post,
    settings: Settings,
    tone: String? = null,
    examples: List<Example> = emptyList(),
): String {
    val maxChars = getMaxChars(settings)
    val baseTemperature = settings.temperature.coerceIn(0.0, 2.0)
    val exampleTurns = buildExampleTurns(examples)
    val maxAttempts = 3
    var lastError: Exception? = null
    var dashRetried = false

    for (attempt in 1..maxAttempts) {
        val temperature =
            if (attempt == 1) baseTemperature else minOf(1.5, baseTemperature + 0.2 * (attempt - 1))
        val completion = try {
            api.complete(buildMessages(post, settings, tone, exampleTurns), temperature)
        } catch (e: ApiException) {
            when (e.status) {
                401 -> throw ReplyException("Authentication failed for ${settings.provider}. Check the API key.")
                429 -> throw ReplyException("Rate limit reached. Wait a moment and try again.")
            }
            if (e.status == 400 && Regex("content[_-]?filter|policy", RegexOption.IGNORE_CASE).containsMatchIn(e.message.orEmpty())) {
                throw ReplyException("The model refused the request due to a content filter. Try a different tone or a different post.")
            }
            lastError = e
            if (attempt < maxAttempts) continue
            throw e
        } catch (e: IOException) {
            lastError = e
            if (attempt < maxAttempts) continue
            throw e
        } catch (e: ReplyException) {
            lastError = e
            if (attempt < maxAttempts) continue
            throw e
        }

        if (completion.finishReason == "content_filter") {
            throw ReplyException("The model refused the request due to a content filter. Try a different tone.")
        }

        val reply = try {
            cleanReply(completion.content, maxChars)
        } catch (e: ReplyException) {
            lastError = e
            if (attempt < maxAttempts) continue
            throw e
        }

        if (!containsDash(reply)) return reply
        if (!dashRetried && attempt < maxAttempts) {
            dashRetried = true
            continue
        }
        return removeDashes(reply)
    }
    throw lastError ?: ReplyException("The model returned an empty reply.")
}

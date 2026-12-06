package com.xreply.assistant.engine

// Ported from src/shared.js.

data class Provider(
    val id: String,
    val label: String,
    val baseUrl: String,
)

val PROVIDERS = listOf(
    Provider("openai", "OpenAI", "https://api.openai.com/v1"),
    Provider("deepseek", "DeepSeek", "https://api.deepseek.com"),
    Provider("minimax", "MiniMax", "https://api.minimax.io/v1"),
)

data class Tone(val id: String, val label: String, val prompt: String)

val TONES = listOf(
    Tone("general", "General", "a natural, thoughtful reply that adds something to the conversation."),
    Tone("funny", "Funny", "a genuinely funny, light-hearted reply. Use humor, wordplay, or an unexpected observation. Be playful, never mean."),
    Tone("sarcastic", "Sarcastic", "a dry, sarcastic reply with sharp wit and deadpan delivery. Be clever, not cruel. Do not use emojis."),
    Tone("supportive", "Supportive", "a warm, encouraging, empathetic reply that makes the author feel heard and appreciated. Be sincere, not saccharine."),
    Tone("hot_take", "Hot take", "a bold, provocative hot take that challenges the conventional view of the post. Be confident, punchy, and designed to spark discussion."),
    Tone("insightful", "Insightful", "an insightful reply that adds a non-obvious perspective, useful fact, or nuance. Be smart but accessible."),
    Tone("question", "Curious question", "a genuinely curious follow-up question that invites the author to elaborate. Ask one question only."),
    Tone("contrarian", "Contrarian", "a respectful but firm disagreement with the post that gives one strong counter-argument."),
    Tone("hype", "Hype", "an enthusiastic, high-energy reply that hypes up the post. Keep it short and punchy; at most one emoji."),
    Tone("professional", "Professional", "a polished, professional reply suitable for a business or industry context. Do not use slang or emojis."),
    Tone("custom", "Custom…", ""),
)

fun toneById(id: String): Tone? = TONES.firstOrNull { it.id == id }

data class Settings(
    val provider: String = "openai",
    val apiKeys: Map<String, String> = emptyMap(),
    val models: Map<String, String> = emptyMap(),
    val baseUrls: Map<String, String> = emptyMap(),
    /** Reasoning effort per "provider:model". */
    val efforts: Map<String, String> = emptyMap(),
    val tone: String = "general",
    val customTone: String = "",
    val persona: String = "",
    val language: String = "auto",
    val maxChars: Int = 240,
    val temperature: Double = 0.9,
    val styleNotes: String = "",
)

/** A saved training example: a post and the reply the user would actually write. */
data class Example(
    val post: String,
    val reply: String,
    /** The AI draft the reply was edited from (not sent to the model as a turn). */
    val sample: String = "",
    val id: String = java.util.UUID.randomUUID().toString(),
    val createdAt: Long = 0,
)

const val EXAMPLES_IN_PROMPT = 8

/** The post as read from the screen. */
data class Post(
    val name: String = "",
    val handle: String = "",
    val text: String = "",
    val quoted: String = "",
    val imageAlts: List<String> = emptyList(),
)

package com.xreply.assistant.engine

// Ported from summarizeStyle in src/background.js: the model compares each AI
// draft with the reply the person actually wrote and turns the differences
// into a short list of style rules that go into every prompt.

private val STYLE_PROMPT = listOf(
    "You study how one person rewrites AI-drafted social media replies, so that an AI can write like them from the start.",
    "For each example you get the post, the AI's draft, and the reply the person actually posted. Compare each draft with their reply and work out exactly what they changed: what they add, cut, reword, or keep, and their openers, closers, length, punctuation, capitalization, spelling, emoji use, tone, and attitude.",
    "Turn those differences into at most 10 short rules another AI can follow. Be concrete: quote their exact recurring words and phrases instead of general descriptions like \"casual tone\". Prefer patterns that repeat across examples and never invent ones that are not there.",
    "You may also get their current rules, which they may have edited by hand. Keep the rules the examples still support, fix or drop the ones the examples contradict, and add new ones.",
    "Output only the rules as a bullet list.",
).joinToString("\n")

/** Examples where the person changed the AI's draft. Only these teach anything about their style. */
fun editedExamples(examples: List<Example>): List<Example> =
    examples.filter {
        it.post.isNotBlank() && it.sample.isNotBlank() && it.reply.isNotBlank() &&
            it.sample.trim() != it.reply.trim()
    }.take(30)

/** Null when there are no edited drafts to learn from yet. */
fun styleMessages(currentNotes: String, examples: List<Example>): List<ChatMessage>? {
    val edited = editedExamples(examples)
    if (edited.isEmpty()) return null
    val text = edited.mapIndexed { i, e ->
        listOf(
            "Example ${i + 1} (X)",
            "<post>\n${truncate(e.post, 600).trim()}\n</post>",
            "<ai-draft>\n${truncate(e.sample, 600).trim()}\n</ai-draft>",
            "<their-reply>\n${truncate(e.reply, 600).trim()}\n</their-reply>",
        ).joinToString("\n")
    }.joinToString("\n\n")
    val notes = truncate(currentNotes, 2_000).trim()
    val content = if (notes.isNotEmpty()) "Current rules:\n<rules>\n$notes\n</rules>\n\n$text" else text
    return listOf(ChatMessage("system", STYLE_PROMPT), ChatMessage("user", content))
}

fun summarizeStyle(api: ChatApi, currentNotes: String, examples: List<Example>): String? {
    val messages = styleMessages(currentNotes, examples) ?: return null
    val raw = api.complete(messages, 0.3).content.orEmpty()
    val notes = raw.replace(Regex("<think>[\\s\\S]*?</think>", RegexOption.IGNORE_CASE), "").trim()
    if (notes.isEmpty()) throw ReplyException("The model returned no style notes. Try again.")
    return truncate(notes, 2_000)
}

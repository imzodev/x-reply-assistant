package com.xreply.assistant.voice

import com.xreply.assistant.SettingsStore
import com.xreply.assistant.engine.buildApi
import com.xreply.assistant.engine.summarizeStyle
import kotlinx.coroutines.flow.MutableStateFlow
import kotlinx.coroutines.flow.StateFlow
import java.util.concurrent.Executors

/**
 * Rewrites the style notes from the saved examples. One update runs at a time;
 * changes that arrive meanwhile trigger one more run, so the notes always
 * reflect the latest examples.
 */
object StyleUpdater {
    private val executor = Executors.newSingleThreadExecutor()
    private var running = false
    private var queued = false
    private val message = MutableStateFlow("")
    val status: StateFlow<String> = message

    fun refresh(store: SettingsStore) {
        synchronized(this) {
            if (running) { queued = true; return }
            running = true
        }
        executor.execute {
            try {
                do {
                    synchronized(this) { queued = false }
                    runOnce(store)
                } while (synchronized(this) { queued })
            } finally {
                synchronized(this) { running = false }
            }
        }
    }

    private fun runOnce(store: SettingsStore) {
        val settings = store.load()
        try {
            val (api, _) = buildApi(settings)
            message.value = "Updating style notes…"
            val notes = summarizeStyle(api, settings.styleNotes, ExampleRepository.examples.value)
            if (notes == null) { message.value = ""; return }
            // Reload so settings saved while the model was working are not lost.
            store.save(store.load().copy(styleNotes = notes))
            message.value = "Style notes updated."
        } catch (e: Exception) {
            message.value = "Style notes update failed: ${e.message}"
        }
    }
}

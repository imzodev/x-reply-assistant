package com.xreply.assistant.ui

import android.content.ClipData
import android.content.ClipboardManager
import android.content.Context
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.Button
import androidx.compose.material3.Card
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.unit.dp
import com.xreply.assistant.SettingsStore
import com.xreply.assistant.engine.buildApi
import com.xreply.assistant.engine.generateReply
import com.xreply.assistant.targets.Target
import com.xreply.assistant.targets.TargetRepository
import com.xreply.assistant.targets.panelTargets
import com.xreply.assistant.voice.ExampleRepository
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun TargetsScreen(store: SettingsStore) {
    val all by TargetRepository.targets.collectAsState()
    val targets = panelTargets(all, System.currentTimeMillis())

    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Fresh targets", style = MaterialTheme.typography.headlineSmall)
        Text(
            "Posts scoring 50+ that you scrolled past in X, best first. They drop off after 6 hours. " +
                "Draft a reply here, then paste it into the post, or find the post in X and tap ✨.",
            style = MaterialTheme.typography.bodySmall,
        )
        if (targets.isEmpty()) Text("Nothing yet. Scroll your X feed with the accessibility service on.")
        targets.forEach { TargetCard(it, store) }
    }
}

@Composable
private fun TargetCard(t: Target, store: SettingsStore) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    var status by remember { mutableStateOf("") }
    var drafting by remember { mutableStateOf(false) }
    val ageMinutes = ((System.currentTimeMillis() - t.postedAt) / 60_000).coerceAtLeast(0)
    val age = if (ageMinutes < 60) "${ageMinutes}m" else "${ageMinutes / 60}h"

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(
                "${t.score}  ${t.handle}  ·  $age${if (t.replied) "  ✓ replied" else ""}",
                style = MaterialTheme.typography.titleMedium,
            )
            Text(
                listOf(t.speed, "${t.replies} replies").filter { it.isNotBlank() }.joinToString("  ·  ") +
                    (if (t.reasons.isNotEmpty()) "\n" + t.reasons.joinToString(", ") else ""),
                style = MaterialTheme.typography.bodySmall,
            )
            Text(t.text, maxLines = 6, style = MaterialTheme.typography.bodyMedium)
            if (t.draft.isNotEmpty()) Text(t.draft, style = MaterialTheme.typography.bodyLarge)

            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                if (t.draft.isEmpty()) {
                    Button(enabled = !drafting, onClick = {
                        drafting = true
                        status = "Drafting…"
                        scope.launch {
                            val result = withContext(Dispatchers.IO) {
                                runCatching {
                                    val settings = store.load()
                                    generateReply(buildApi(settings).first, t.toPost(), settings, examples = ExampleRepository.examples.value)
                                }
                            }
                            drafting = false
                            result.onSuccess { reply ->
                                status = ""
                                TargetRepository.patch(t.key) { it.copy(draft = reply) }
                            }.onFailure { status = it.message ?: "Drafting failed." }
                        }
                    }) { Text("Draft") }
                } else {
                    Button(onClick = {
                        context.getSystemService(ClipboardManager::class.java)
                            .setPrimaryClip(ClipData.newPlainText("reply", t.draft))
                        status = "Copied."
                    }) { Text("Copy") }
                }
                OutlinedButton(onClick = { TargetRepository.patch(t.key) { it.copy(replied = !it.replied) } }) {
                    Text(if (t.replied) "Undo done" else "Done")
                }
                OutlinedButton(onClick = { TargetRepository.patch(t.key) { it.copy(dismissed = true) } }) {
                    Text("Dismiss")
                }
            }
            if (status.isNotEmpty()) Text(status, style = MaterialTheme.typography.bodySmall)
        }
    }
}

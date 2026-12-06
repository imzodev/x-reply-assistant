package com.xreply.assistant.ui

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
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.collectAsState
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.unit.dp
import com.xreply.assistant.SettingsStore
import com.xreply.assistant.engine.Example
import com.xreply.assistant.engine.Post
import com.xreply.assistant.engine.buildApi
import com.xreply.assistant.engine.generateReply
import com.xreply.assistant.voice.ExampleRepository
import com.xreply.assistant.voice.StyleUpdater
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

@Composable
fun VoiceScreen(store: SettingsStore) {
    val examples by ExampleRepository.examples.collectAsState()
    val status by StyleUpdater.status.collectAsState()

    Column(Modifier.verticalScroll(rememberScrollState()), verticalArrangement = Arrangement.spacedBy(12.dp)) {
        Text("Your voice", style = MaterialTheme.typography.headlineSmall)
        Text(
            "When you edit a draft in X and send it, the post and your version are saved here automatically. " +
                "The 8 newest examples are shown to the model, and it keeps a short list of style rules from how you change its drafts.",
            style = MaterialTheme.typography.bodySmall,
        )

        // Re-read when an update finishes so the rules the model wrote appear.
        var notes by remember(status) { mutableStateOf(store.load().styleNotes) }
        Text("Style notes", style = MaterialTheme.typography.titleMedium)
        OutlinedTextField(
            value = notes,
            onValueChange = { notes = it },
            placeholder = { Text("Rules appear here after you send an edited draft.") },
            modifier = Modifier.fillMaxWidth(),
            minLines = 4,
        )
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = { store.save(store.load().copy(styleNotes = notes.trim())) }) { Text("Save notes") }
            OutlinedButton(onClick = { StyleUpdater.refresh(store) }) { Text("Update from examples") }
        }
        if (status.isNotEmpty()) Text(status, style = MaterialTheme.typography.bodySmall)

        AddExample(store)

        Text("Examples (${examples.size})", style = MaterialTheme.typography.titleMedium)
        if (examples.isEmpty()) Text("None yet.")
        examples.forEach { ExampleCard(it, store) }
    }
}

@Composable
private fun AddExample(store: SettingsStore) {
    var post by remember { mutableStateOf("") }
    var sample by remember { mutableStateOf("") }
    var reply by remember { mutableStateOf("") }
    var message by remember { mutableStateOf("") }
    var working by remember { mutableStateOf(false) }
    val scope = rememberCoroutineScope()

    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
            Text("Add an example", style = MaterialTheme.typography.titleMedium)
            OutlinedTextField(
                value = post, onValueChange = { post = it }, label = { Text("Paste a post") },
                modifier = Modifier.fillMaxWidth(), minLines = 3,
            )
            OutlinedButton(enabled = post.isNotBlank() && !working, onClick = {
                working = true
                message = "Drafting…"
                scope.launch {
                    val result = withContext(Dispatchers.IO) {
                        runCatching {
                            val settings = store.load()
                            generateReply(buildApi(settings).first, Post(text = post), settings, examples = ExampleRepository.examples.value)
                        }
                    }
                    working = false
                    result.onSuccess { sample = it; reply = it; message = "Edit the reply until it sounds like you." }
                        .onFailure { message = it.message ?: "Drafting failed." }
                }
            }) { Text("Generate sample") }
            OutlinedTextField(
                value = reply, onValueChange = { reply = it }, label = { Text("Your reply") },
                modifier = Modifier.fillMaxWidth(), minLines = 2,
            )
            Button(enabled = post.isNotBlank() && reply.isNotBlank(), onClick = {
                ExampleRepository.add(Example(post = post.trim(), reply = reply.trim(), sample = sample.trim()))
                StyleUpdater.refresh(store)
                post = ""; sample = ""; reply = ""; message = "Saved."
            }) { Text("Save example") }
            if (message.isNotEmpty()) Text(message, style = MaterialTheme.typography.bodySmall)
        }
    }
}

@Composable
private fun ExampleCard(example: Example, store: SettingsStore) {
    var reply by remember(example.id, example.reply) { mutableStateOf(example.reply) }
    Card(Modifier.fillMaxWidth()) {
        Column(Modifier.padding(12.dp), verticalArrangement = Arrangement.spacedBy(6.dp)) {
            Text(example.post, maxLines = 4, style = MaterialTheme.typography.bodySmall)
            OutlinedTextField(
                value = reply, onValueChange = { reply = it }, label = { Text("Reply") },
                modifier = Modifier.fillMaxWidth(),
            )
            Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                Button(enabled = reply.isNotBlank() && reply.trim() != example.reply, onClick = {
                    ExampleRepository.replace(example.id, reply)
                    StyleUpdater.refresh(store)
                }) { Text("Save") }
                OutlinedButton(onClick = {
                    ExampleRepository.delete(example.id)
                    StyleUpdater.refresh(store)
                }) { Text("Delete") }
            }
        }
    }
}

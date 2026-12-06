package com.xreply.assistant

import android.os.Bundle
import androidx.activity.ComponentActivity
import androidx.activity.compose.setContent
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.safeDrawingPadding
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.verticalScroll
import androidx.compose.foundation.layout.Box
import androidx.compose.material3.Button
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.FilterChip
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedTextField
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.ui.Modifier
import androidx.compose.ui.text.input.PasswordVisualTransformation
import androidx.compose.ui.unit.dp
import com.xreply.assistant.engine.MODELS
import com.xreply.assistant.engine.PROVIDERS
import com.xreply.assistant.engine.selectedEffort
import com.xreply.assistant.engine.selectedModel
import com.xreply.assistant.engine.Post
import com.xreply.assistant.engine.TONES
import com.xreply.assistant.targets.TargetRepository
import com.xreply.assistant.ui.TargetsScreen
import com.xreply.assistant.ui.VoiceScreen
import com.xreply.assistant.voice.ExampleRepository
import com.xreply.assistant.engine.buildApi
import com.xreply.assistant.engine.generateReply
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

class MainActivity : ComponentActivity() {
    override fun onCreate(savedInstanceState: Bundle?) {
        super.onCreate(savedInstanceState)
        val store = SettingsStore(applicationContext)
        TargetRepository.init(applicationContext)
        ExampleRepository.init(applicationContext)
        setContent { MaterialTheme { Root(store) } }
    }
}

@Composable
private fun SettingsScreen(store: SettingsStore) {
    var settings by remember { mutableStateOf(store.load()) }
    var status by remember { mutableStateOf("") }
    val scope = rememberCoroutineScope()
    val providerId = settings.provider

    Column(
        Modifier.verticalScroll(rememberScrollState()).padding(16.dp),
        verticalArrangement = Arrangement.spacedBy(12.dp),
    ) {
        Text("X Reply Assistant", style = MaterialTheme.typography.headlineSmall)

        Text("Provider")
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            PROVIDERS.forEach { p ->
                FilterChip(
                    selected = p.id == providerId,
                    onClick = { settings = settings.copy(provider = p.id) },
                    label = { Text(p.label) },
                )
            }
        }
        OutlinedTextField(
            value = settings.apiKeys[providerId].orEmpty(),
            onValueChange = { settings = settings.copy(apiKeys = settings.apiKeys + (providerId to it)) },
            label = { Text("API key") },
            visualTransformation = PasswordVisualTransformation(),
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        val provider = PROVIDERS.first { it.id == providerId }
        val model = selectedModel(settings)
        Dropdown(
            label = "Model",
            selected = model.label,
            options = MODELS.getValue(providerId).map { it.id to it.label },
            onSelect = { settings = settings.copy(models = settings.models + (providerId to it)) },
        )
        if (model.efforts.size > 1) {
            Dropdown(
                label = "Reasoning effort",
                selected = effortLabel(selectedEffort(settings)),
                options = model.efforts.map { it to effortLabel(it) },
                onSelect = { settings = settings.copy(efforts = settings.efforts + ("$providerId:${model.id}" to it)) },
            )
            Text(
                "Higher effort is slower and costs more. Replies rarely need more than low.",
                style = MaterialTheme.typography.bodySmall,
            )
        } else {
            Text("This model has no reasoning setting.", style = MaterialTheme.typography.bodySmall)
        }
        OutlinedTextField(
            value = settings.baseUrls[providerId].orEmpty(),
            onValueChange = { settings = settings.copy(baseUrls = settings.baseUrls + (providerId to it)) },
            label = { Text("Base URL (default ${provider.baseUrl})") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )

        Text("Tone")
        Column(verticalArrangement = Arrangement.spacedBy(4.dp)) {
            TONES.chunked(3).forEach { row ->
                Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    row.forEach { t ->
                        FilterChip(
                            selected = t.id == settings.tone,
                            onClick = { settings = settings.copy(tone = t.id) },
                            label = { Text(t.label) },
                        )
                    }
                }
            }
        }
        if (settings.tone == "custom") {
            OutlinedTextField(
                value = settings.customTone,
                onValueChange = { settings = settings.copy(customTone = it) },
                label = { Text("Custom tone") },
                modifier = Modifier.fillMaxWidth(),
            )
        }
        OutlinedTextField(
            value = settings.persona,
            onValueChange = { settings = settings.copy(persona = it) },
            label = { Text("About you (persona)") },
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = settings.language,
            onValueChange = { settings = settings.copy(language = it) },
            label = { Text("Language (auto = same as post)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )
        OutlinedTextField(
            value = settings.maxChars.toString(),
            onValueChange = { v -> v.toIntOrNull()?.let { settings = settings.copy(maxChars = it) } },
            label = { Text("Max characters (40 to 280)") },
            singleLine = true,
            modifier = Modifier.fillMaxWidth(),
        )

        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            Button(onClick = {
                store.save(settings.copy(styleNotes = store.load().styleNotes))
                status = "Saved."
            }) { Text("Save") }
            Button(onClick = {
                store.save(settings.copy(styleNotes = store.load().styleNotes))
                status = "Testing…"
                scope.launch {
                    status = withContext(Dispatchers.IO) {
                        runCatching {
                            val (api, _) = buildApi(settings)
                            val sample = Post(
                                handle = "@test",
                                text = "Just shipped my first Android app. Took way longer than I expected.",
                            )
                            "OK: " + generateReply(api, sample, settings)
                        }.getOrElse { "Failed: ${it.message}" }
                    }
                }
            }) { Text("Test connection") }
        }
        if (status.isNotEmpty()) Text(status)
    }
}

private fun effortLabel(effort: String) = if (effort == "none") "Off (fastest)" else effort.replaceFirstChar { it.uppercase() }

@Composable
private fun Dropdown(
    label: String,
    selected: String,
    options: List<Pair<String, String>>,
    onSelect: (String) -> Unit,
) {
    var open by remember { mutableStateOf(false) }
    Column {
        Text(label, style = MaterialTheme.typography.labelMedium)
        Box {
            OutlinedButton(onClick = { open = true }, modifier = Modifier.fillMaxWidth()) {
                Text("$selected  ▾")
            }
            DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
                options.forEach { (id, text) ->
                    DropdownMenuItem(text = { Text(text) }, onClick = { onSelect(id); open = false })
                }
            }
        }
    }
}

@Composable
private fun Root(store: SettingsStore) {
    var tab by remember { mutableStateOf(0) }
    Column(Modifier.safeDrawingPadding()) {
        Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            FilterChip(selected = tab == 0, onClick = { tab = 0 }, label = { Text("Settings") })
            FilterChip(selected = tab == 1, onClick = { tab = 1 }, label = { Text("🎯 Targets") })
            FilterChip(selected = tab == 2, onClick = { tab = 2 }, label = { Text("🗣 Voice") })
        }
        if (tab == 0) SettingsScreen(store)
        else Column(Modifier.padding(16.dp)) { if (tab == 1) TargetsScreen(store) else VoiceScreen(store) }
    }
}

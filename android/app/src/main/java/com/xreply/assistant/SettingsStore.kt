package com.xreply.assistant

import android.content.Context
import androidx.security.crypto.EncryptedSharedPreferences
import androidx.security.crypto.MasterKey
import com.xreply.assistant.engine.MODELS
import com.xreply.assistant.engine.PROVIDERS
import com.xreply.assistant.engine.Settings

/** Settings live in encrypted preferences because they include API keys. */
class SettingsStore(context: Context) {
    private val prefs = EncryptedSharedPreferences.create(
        context,
        "settings",
        MasterKey.Builder(context).setKeyScheme(MasterKey.KeyScheme.AES256_GCM).build(),
        EncryptedSharedPreferences.PrefKeyEncryptionScheme.AES256_SIV,
        EncryptedSharedPreferences.PrefValueEncryptionScheme.AES256_GCM,
    )

    fun load(): Settings {
        val defaults = Settings()
        fun perProvider(prefix: String) =
            PROVIDERS.associate { it.id to prefs.getString("$prefix.${it.id}", "").orEmpty() }
        return Settings(
            provider = prefs.getString("provider", defaults.provider).orEmpty(),
            apiKeys = perProvider("apiKey"),
            models = perProvider("model"),
            baseUrls = perProvider("baseUrl"),
            efforts = allModelIds().associateWith { prefs.getString("effort.$it", "").orEmpty() }.filterValues { it.isNotEmpty() },
            tone = prefs.getString("tone", defaults.tone).orEmpty(),
            customTone = prefs.getString("customTone", "").orEmpty(),
            persona = prefs.getString("persona", "").orEmpty(),
            language = prefs.getString("language", defaults.language).orEmpty(),
            maxChars = prefs.getInt("maxChars", defaults.maxChars),
            temperature = prefs.getFloat("temperature", defaults.temperature.toFloat()).toDouble(),
            styleNotes = prefs.getString("styleNotes", "").orEmpty(),
        )
    }

    fun save(s: Settings) {
        prefs.edit().apply {
            putString("provider", s.provider)
            PROVIDERS.forEach {
                putString("apiKey.${it.id}", s.apiKeys[it.id].orEmpty())
                putString("model.${it.id}", s.models[it.id].orEmpty())
                putString("baseUrl.${it.id}", s.baseUrls[it.id].orEmpty())
                MODELS[it.id].orEmpty().forEach { m -> putString("effort.${it.id}:${m.id}", s.efforts["${it.id}:${m.id}"].orEmpty()) }
            }
            putString("tone", s.tone)
            putString("customTone", s.customTone)
            putString("persona", s.persona)
            putString("language", s.language)
            putInt("maxChars", s.maxChars)
            putFloat("temperature", s.temperature.toFloat())
            putString("styleNotes", s.styleNotes)
        }.apply()
    }
}

private fun allModelIds() = MODELS.flatMap { (provider, models) -> models.map { "$provider:${it.id}" } }

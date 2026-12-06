package com.xreply.assistant.engine

import com.xreply.assistant.voice.ExampleRepository
import org.junit.Assert.assertEquals
import org.junit.Test

class ExampleRepositoryTest {
    @Test fun jsonRoundTrips() {
        val list = listOf(Example(post = "p", reply = "r", sample = "s", id = "1", createdAt = 5))
        assertEquals(list, ExampleRepository.fromJson(ExampleRepository.toJson(list)))
    }
}

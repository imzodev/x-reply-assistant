package com.xreply.assistant.overlay

import android.content.Context
import android.graphics.Canvas
import android.graphics.Color
import android.graphics.Paint
import android.graphics.RectF
import android.view.View
import com.xreply.assistant.scoring.GOOD_TARGET_THRESHOLD

data class Chip(val score: Int, val label: String, /** Screen coordinates: right edge and vertical centre. */ val right: Int, val centerY: Int)

/**
 * Draws a score chip next to each post's header. The view ignores touches, so
 * X keeps working underneath it.
 */
class ChipsView(context: Context) : View(context) {
    private var chips: List<Chip> = emptyList()
    private val density = resources.displayMetrics.density
    private val fill = Paint(Paint.ANTI_ALIAS_FLAG)
    private val text = Paint(Paint.ANTI_ALIAS_FLAG).apply {
        color = Color.WHITE
        textSize = 13 * density
        isFakeBoldText = true
        textAlign = Paint.Align.CENTER
    }
    private val origin = IntArray(2)

    fun show(next: List<Chip>) {
        chips = next
        invalidate()
    }

    fun clear() = show(emptyList())

    override fun onDraw(canvas: Canvas) {
        // The window may not start at the top of the screen (status bar, cutout).
        getLocationOnScreen(origin)
        val h = 24 * density
        for (chip in chips) {
            val label = chip.label
            val w = text.measureText(label) + 20 * density
            val x = chip.right - origin[0].toFloat()
            val y = chip.centerY - origin[1].toFloat()
            fill.color = when {
                chip.score >= GOOD_TARGET_THRESHOLD -> Color.parseColor("#E61B8A4B")
                chip.score >= 40 -> Color.parseColor("#E6C77D0A")
                else -> Color.parseColor("#B0555555")
            }
            canvas.drawRoundRect(RectF(x - w, y - h / 2, x, y + h / 2), h / 2, h / 2, fill)
            canvas.drawText(label, x - w / 2, y + text.textSize / 3, text)
        }
    }
}

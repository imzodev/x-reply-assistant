package com.xreply.assistant

import android.accessibilityservice.AccessibilityService
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.IntentFilter
import android.graphics.Color
import android.graphics.PixelFormat
import android.graphics.Rect
import android.graphics.drawable.GradientDrawable
import android.os.Bundle
import android.os.Handler
import android.os.Looper
import android.view.Gravity
import android.view.MotionEvent
import android.view.View
import android.widget.LinearLayout
import android.widget.ScrollView
import com.xreply.assistant.engine.TONES
import com.xreply.assistant.engine.toneById
import android.view.WindowManager
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.widget.TextView
import android.widget.Toast
import com.xreply.assistant.engine.buildApi
import com.xreply.assistant.engine.generateReply
import com.xreply.assistant.screen.UiNode
import com.xreply.assistant.overlay.Chip
import com.xreply.assistant.overlay.ChipsView
import com.xreply.assistant.scoring.GOOD_TARGET_THRESHOLD
import com.xreply.assistant.screen.XPostParser
import com.xreply.assistant.targets.TargetRepository
import com.xreply.assistant.targets.evaluate
import com.xreply.assistant.voice.ExampleRepository
import com.xreply.assistant.voice.StyleUpdater
import com.xreply.assistant.engine.Example
import java.io.File
import java.util.concurrent.Executors

/**
 * Floats a button over the X app. Tapping it drafts a reply to the post in the
 * middle of the screen and types the draft into X's reply box. It never taps
 * X's own Reply (send) button.
 */
class XAccessibilityService : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private val worker = Executors.newSingleThreadExecutor()
    private lateinit var store: SettingsStore
    private var button: TextView? = null
    private var chips: ChipsView? = null
    private val chipRightEdge get() = (resources.displayMetrics.widthPixels * 0.8).toInt()
    private var busy = false
    private var draftedPostText = ""

    /** A draft typed into the reply box, waiting to see whether the user sends it (edited). */
    private class PendingDraft(val post: String, val sample: String, val at: Long) {
        var lastText = sample
        var composerSeen = false
        var closedAt = 0L
        var dialogSeenAt = 0L
    }
    private var pending: PendingDraft? = null

    private val dumpReceiver = object : BroadcastReceiver() {
        override fun onReceive(context: Context, intent: Intent) = dumpScreen()
    }

    private val visibilityCheck = object : Runnable {
        override fun run() {
            val inX = rootInActiveWindow?.packageName == X_PACKAGE
            if (!inX) dismissTonePicker()
            button?.visibility = if (inX) android.view.View.VISIBLE else android.view.View.GONE
            chips?.visibility = if (inX) android.view.View.VISIBLE else android.view.View.GONE
            main.postDelayed(this, 1_000)
        }
    }

    override fun onServiceConnected() {
        store = SettingsStore(applicationContext)
        TargetRepository.init(applicationContext)
        ExampleRepository.init(applicationContext)
        // Development helper: `adb shell am broadcast -a com.xreply.assistant.DUMP`
        registerReceiver(dumpReceiver, IntentFilter(ACTION_DUMP), RECEIVER_EXPORTED)
        addChips()
        addButton()
        main.post(visibilityCheck)
    }

    override fun onDestroy() {
        main.removeCallbacksAndMessages(null)
        dismissTonePicker()
        runCatching { unregisterReceiver(dumpReceiver) }
        button?.let { runCatching { getSystemService(WindowManager::class.java).removeView(it) } }
        button = null
        chips?.let { runCatching { getSystemService(WindowManager::class.java).removeView(it) } }
        chips = null
        worker.shutdownNow()
        super.onDestroy()
    }

    private var scanPending = false
    private val scanRunnable = Runnable { scanPending = false; scanScreen() }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) {
        if (event?.packageName != X_PACKAGE || !::store.isInitialized) return
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_TEXT_CHANGED) {
            // Keep the newest text right away: the box can close before the next scan.
            pending?.let { d -> if (event.source?.isEditable == true) d.lastText = event.source?.text?.toString() ?: d.lastText }
        }
        if (event.eventType == AccessibilityEvent.TYPE_VIEW_SCROLLED) {
            // Chips would float at stale positions while the feed moves: hide them and
            // rescan shortly after the last scroll event.
            chips?.clear()
            main.removeCallbacks(scanRunnable)
            scanPending = true
            main.postDelayed(scanRunnable, 350)
        } else if (!scanPending) {
            scanPending = true
            main.postDelayed(scanRunnable, 700)
        }
    }

    /**
     * Scores every post on screen, draws a chip on each, queues the good ones,
     * and shows the middle post's score on the button.
     */
    private fun scanScreen() {
        val root = rootInActiveWindow?.takeIf { it.packageName == X_PACKAGE } ?: return
        val now = System.currentTimeMillis()

        val ui = toUiNode(root, null)
        trackDraft(ui, now)
        val posts = XPostParser.parse(ui)
        val scored = posts.mapNotNull { post -> evaluate(post, now)?.let { post to it } }
        TargetRepository.addSightings(scored.map { it.second }, now)
        chips?.show(
            scored.map { (post, target) ->
                val good = target.score >= GOOD_TARGET_THRESHOLD
                Chip(
                    score = target.score,
                    label = if (good && target.speed.isNotEmpty()) "${target.score} · ${target.speed}" else "${target.score}",
                    right = chipRightEdge,
                    centerY = (post.headerTop + post.headerBottom) / 2,
                )
            },
        )
        val central = XPostParser.pickCentral(posts, resources.displayMetrics.heightPixels)
        val score = central?.let { evaluate(it, now)?.score } ?: 0
        showScore(score)
    }

    private fun showScore(score: Int) {
        val good = score >= GOOD_TARGET_THRESHOLD
        button?.text = if (good) "✨$score" else "✨"
        button?.textSize = if (good) 16f else 22f
        (button?.background as? GradientDrawable)?.setColor(Color.parseColor(if (good) "#E61B8A4B" else "#E6663399"))
    }

    /**
     * Follows a draft we typed into X's reply box. X's buttons don't report real taps, so
     * instead of waiting for a click we watch the box: the last text in it is what the
     * user would send, and once the box closes, X's "Your reply was sent" message tells a
     * send from a cancel. Edited sends become training examples (unedited ones teach nothing).
     */
    private fun trackDraft(ui: UiNode, now: Long) {
        val draft = pending ?: return
        val composer = XPostParser.findComposer(ui)
        if (composer != null) {
            draft.composerSeen = true
            draft.closedAt = 0
            draft.dialogSeenAt = 0
            composer.text?.let { draft.lastText = it }
            return
        }
        if (!draft.composerSeen) {
            if (now - draft.at > 5_000) pending = null
            return
        }
        if (draft.closedAt == 0L) {
            draft.closedAt = now
            // Rescan while the confirmation is on screen.
            main.postDelayed({ if (!scanPending) { scanPending = true; scanRunnable.run() } }, 800)
            main.postDelayed({ if (!scanPending) { scanPending = true; scanRunnable.run() } }, 2_500)
        }
        val texts = ui.walk().mapNotNull { it.text ?: it.desc }.filter { it.length < 80 }.toList()
        // Leaving the box with text in it makes X ask what to do with the draft.
        if (texts.any { it.trim().lowercase() in DRAFT_DIALOG_WORDS }) {
            draft.dialogSeenAt = now
            draft.closedAt = now
        }
        val confirmed = texts.any { SENT_MESSAGE.containsMatchIn(it) }
        when {
            // A send closes the box and no dialog ever appears.
            draft.dialogSeenAt == 0L && (confirmed || now - draft.closedAt >= 2_200) -> {
                pending = null
                val reply = draft.lastText.trim()
                if (reply.isNotBlank() && reply != draft.sample.trim()) {
                    ExampleRepository.add(Example(post = draft.post, reply = reply, sample = draft.sample))
                    StyleUpdater.refresh(store)
                }
            }
            draft.dialogSeenAt != 0L && now - draft.dialogSeenAt > 4_000 -> pending = null // discarded or saved as a draft
        }
    }

    override fun onInterrupt() = Unit

    /* ---------- overlay ---------- */

    /** A full-screen, touch-transparent layer that the score chips are drawn on. */
    private fun addChips() {
        val view = ChipsView(this)
        val params = WindowManager.LayoutParams(
            WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.MATCH_PARENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_NOT_TOUCHABLE or
                WindowManager.LayoutParams.FLAG_LAYOUT_IN_SCREEN or WindowManager.LayoutParams.FLAG_LAYOUT_NO_LIMITS,
            PixelFormat.TRANSLUCENT,
        ).apply { gravity = Gravity.TOP or Gravity.START }
        getSystemService(WindowManager::class.java).addView(view, params)
        chips = view
    }

    private fun addButton() {
        val size = (56 * resources.displayMetrics.density).toInt()
        val view = TextView(this).apply {
            text = "✨"
            textSize = 22f
            gravity = Gravity.CENTER
            background = GradientDrawable().apply {
                shape = GradientDrawable.OVAL
                setColor(Color.parseColor("#E6663399"))
            }
            visibility = android.view.View.GONE
        }
        val params = WindowManager.LayoutParams(
            size, size,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = resources.displayMetrics.widthPixels - size - 16
            y = resources.displayMetrics.heightPixels / 2
        }
        val wm = getSystemService(WindowManager::class.java)

        // Drag to move; a tap with little movement drafts a reply.
        var startX = 0f; var startY = 0f; var originX = 0; var originY = 0; var moved = false; var longPressed = false
        // Holding the button opens the tone picker.
        val longPress = Runnable { if (!moved) { longPressed = true; showTonePicker(params) } }
        view.setOnTouchListener { v, e ->
            when (e.action) {
                MotionEvent.ACTION_DOWN -> {
                    startX = e.rawX; startY = e.rawY; originX = params.x; originY = params.y; moved = false; longPressed = false
                    main.postDelayed(longPress, 450)
                }
                MotionEvent.ACTION_MOVE -> {
                    val dx = e.rawX - startX; val dy = e.rawY - startY
                    if (kotlin.math.abs(dx) > 12 || kotlin.math.abs(dy) > 12) { moved = true; main.removeCallbacks(longPress) }
                    if (moved) {
                        params.x = originX + dx.toInt(); params.y = originY + dy.toInt()
                        wm.updateViewLayout(v, params)
                    }
                }
                MotionEvent.ACTION_UP -> { main.removeCallbacks(longPress); if (!moved && !longPressed) draftReply() }
            }
            true
        }
        wm.addView(view, params)
        button = view
    }

    private fun toast(message: String) {
        main.post { Toast.makeText(applicationContext, message, Toast.LENGTH_SHORT).show() }
    }

    /* ---------- tone picker ---------- */

    private var tonePicker: View? = null

    private fun dismissTonePicker() {
        tonePicker?.let { runCatching { getSystemService(WindowManager::class.java).removeView(it) } }
        tonePicker = null
    }

    /** A list of tones beside the button. Picking one drafts a reply in that tone, once. */
    private fun showTonePicker(anchor: WindowManager.LayoutParams) {
        dismissTonePicker()
        val density = resources.displayMetrics.density
        val settings = store.load()
        val tones = TONES.filter { it.id != "custom" || settings.customTone.isNotBlank() }
        val defaultLabel = toneById(settings.tone)?.label ?: "General"

        val list = LinearLayout(this).apply {
            orientation = LinearLayout.VERTICAL
            setPadding((8 * density).toInt(), (8 * density).toInt(), (8 * density).toInt(), (8 * density).toInt())
            background = GradientDrawable().apply {
                setColor(Color.parseColor("#F2222222"))
                cornerRadius = 16 * density
            }
        }
        fun row(label: String, tone: String?) = TextView(this).apply {
            text = label
            textSize = 16f
            setTextColor(Color.WHITE)
            setPadding((16 * density).toInt(), (11 * density).toInt(), (16 * density).toInt(), (11 * density).toInt())
            setOnClickListener {
                dismissTonePicker()
                draftReply(tone)
            }
            list.addView(this)
        }
        row("Default ($defaultLabel)", null)
        tones.forEach { row(it.label, it.id) }

        val scroll = ScrollView(this).apply {
            addView(list)
            // Tapping outside the list closes it.
            setOnTouchListener { _, e -> if (e.action == MotionEvent.ACTION_OUTSIDE) dismissTonePicker(); false }
        }
        val screen = resources.displayMetrics
        val width = (200 * density).toInt()
        val maxHeight = (screen.heightPixels * 0.7).toInt()
        val params = WindowManager.LayoutParams(
            width, WindowManager.LayoutParams.WRAP_CONTENT,
            WindowManager.LayoutParams.TYPE_ACCESSIBILITY_OVERLAY,
            WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE or WindowManager.LayoutParams.FLAG_WATCH_OUTSIDE_TOUCH,
            PixelFormat.TRANSLUCENT,
        ).apply {
            gravity = Gravity.TOP or Gravity.START
            x = (anchor.x - width - (8 * density).toInt()).coerceAtLeast(0)
            y = (screen.heightPixels * 0.15).toInt()
        }
        scroll.measure(
            View.MeasureSpec.makeMeasureSpec(width, View.MeasureSpec.EXACTLY),
            View.MeasureSpec.makeMeasureSpec(maxHeight, View.MeasureSpec.AT_MOST),
        )
        params.height = minOf(scroll.measuredHeight, maxHeight)
        getSystemService(WindowManager::class.java).addView(scroll, params)
        tonePicker = scroll
    }

    /* ---------- drafting ---------- */

    private fun draftReply(tone: String? = null) {
        if (busy) return
        val root = rootInActiveWindow
        if (root == null || root.packageName != X_PACKAGE) return toast("Open the X app first.")

        val posts = XPostParser.parse(toUiNode(root, null))
        val screenHeight = resources.displayMetrics.heightPixels
        val target = XPostParser.pickCentral(posts, screenHeight)
        if (target == null || target.post.text.isBlank()) {
            return toast("No readable post in the middle of the screen.")
        }

        busy = true
        draftedPostText = target.post.text
        button?.alpha = 0.5f
        toast("Drafting a reply to ${target.post.handle}…")
        val replyNode = target.replyButton?.source as? AccessibilityNodeInfo

        worker.execute {
            val outcome = runCatching {
                val settings = store.load()
                val (api, _) = buildApi(settings)
                generateReply(api, target.post, settings, tone, ExampleRepository.examples.value)
            }
            main.post {
                outcome
                    .onSuccess { reply -> insertReply(reply, replyNode) }
                    .onFailure { error ->
                        finish()
                        toast(error.message ?: "Drafting failed.")
                    }
            }
        }
    }

    private fun finish() {
        busy = false
        button?.alpha = 1f
    }

    /** Opens X's reply box for the post, then types the draft into it. */
    private fun insertReply(reply: String, replyNode: AccessibilityNodeInfo?) {
        // The reply box may already be open (the user tapped Reply while waiting).
        if (findComposer() == null) {
            if (replyNode == null || !clickWithAncestors(replyNode)) {
                finish()
                return copyToClipboard(reply, "Couldn't open the reply box.")
            }
        }
        waitForComposer(reply, attemptsLeft = 20)
    }

    private fun waitForComposer(reply: String, attemptsLeft: Int) {
        val composer = findComposer()
        if (composer != null) {
            composer.performAction(AccessibilityNodeInfo.ACTION_FOCUS)
            val args = Bundle().apply {
                putCharSequence(AccessibilityNodeInfo.ACTION_ARGUMENT_SET_TEXT_CHARSEQUENCE, reply)
            }
            val ok = composer.performAction(AccessibilityNodeInfo.ACTION_SET_TEXT, args)
            if (ok) pending = PendingDraft(draftedPostText, reply, System.currentTimeMillis())
            finish()
            if (!ok) copyToClipboard(reply, "Couldn't type into the reply box.") else toast("Draft ready. Review it, then tap Reply.")
            return
        }
        if (attemptsLeft <= 0) {
            finish()
            return copyToClipboard(reply, "The reply box didn't open.")
        }
        main.postDelayed({ waitForComposer(reply, attemptsLeft - 1) }, 150)
    }

    private fun findComposer(): AccessibilityNodeInfo? {
        val root = rootInActiveWindow ?: return null
        if (root.packageName != X_PACKAGE) return null
        return XPostParser.findComposer(toUiNode(root, null))?.source as? AccessibilityNodeInfo
    }

    private fun clickWithAncestors(node: AccessibilityNodeInfo): Boolean {
        var current: AccessibilityNodeInfo? = node
        while (current != null) {
            if (current.isClickable && current.performAction(AccessibilityNodeInfo.ACTION_CLICK)) return true
            current = current.parent
        }
        return false
    }

    private fun copyToClipboard(reply: String, reason: String) {
        val clipboard = getSystemService(android.content.ClipboardManager::class.java)
        clipboard.setPrimaryClip(android.content.ClipData.newPlainText("reply", reply))
        toast("$reason Draft copied to the clipboard.")
    }

    /* ---------- tree conversion and dumping ---------- */

    private fun toUiNode(node: AccessibilityNodeInfo, parent: UiNode?): UiNode {
        val bounds = Rect().also { node.getBoundsInScreen(it) }
        val ui = UiNode(
            cls = node.className?.toString()?.substringAfterLast('.').orEmpty(),
            id = node.viewIdResourceName?.substringAfter(":id/"),
            text = node.text?.toString(),
            desc = node.contentDescription?.toString(),
            left = bounds.left, top = bounds.top, right = bounds.right, bottom = bounds.bottom,
            clickable = node.isClickable,
            editable = node.isEditable,
            source = node,
        )
        parent?.add(ui)
        for (i in 0 until node.childCount) {
            val child = node.getChild(i) ?: continue
            toUiNode(child, ui)
        }
        return ui
    }

    private fun dumpScreen() {
        val out = File(filesDir, "dump.txt")
        val root = rootInActiveWindow
        if (root == null) {
            out.writeText("no active window\n")
            return
        }
        val sb = StringBuilder("package=${root.packageName}\n")
        writeNode(toUiNode(root, null), 0, sb)
        out.writeText(sb.toString())
    }

    private fun writeNode(node: UiNode, depth: Int, sb: StringBuilder) {
        fun esc(s: String) = s.replace("\r", "\\r").replace("\n", "\\n")
        sb.append("  ".repeat(depth)).append(node.cls).append(" id=").append(node.id)
            .append(" [").append(node.left).append(',').append(node.top).append(',')
            .append(node.right).append(',').append(node.bottom).append(']')
        if (node.clickable) sb.append(" click")
        if (node.editable) sb.append(" edit")
        node.text?.let { sb.append(" text=\"").append(esc(it)).append('"') }
        node.desc?.let { sb.append(" desc=\"").append(esc(it)).append('"') }
        sb.append('\n')
        node.children.forEach { writeNode(it, depth + 1, sb) }
    }

    companion object {
        const val ACTION_DUMP = "com.xreply.assistant.DUMP"
        const val X_PACKAGE = "com.twitter.android"
        private val DRAFT_DIALOG_WORDS = setOf("discard", "save", "save draft", "delete", "don't save", "cancel")
        private val SENT_MESSAGE = Regex("""^your .{0,20}\bwas (sent|posted)""", RegexOption.IGNORE_CASE)
    }
}

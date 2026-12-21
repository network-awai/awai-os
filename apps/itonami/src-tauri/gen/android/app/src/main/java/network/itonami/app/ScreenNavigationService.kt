package network.itonami.app

import android.accessibilityservice.AccessibilityService
import android.content.Intent
import android.os.Build
import android.os.Handler
import android.os.Looper
import android.view.KeyEvent
import android.view.accessibility.AccessibilityEvent
import android.view.accessibility.AccessibilityNodeInfo
import android.view.accessibility.AccessibilityWindowInfo
import org.json.JSONObject
import java.util.concurrent.Executor

/**
 * Exposes the Android Recents action and, since AWAI-4477, a one-shot redacted hierarchy
 * snapshot. Both run only after explicit activation in system settings and a per-call
 * confirmation in Itonami. Nothing is sent off the device here; the snapshot is returned to
 * the local WebView, and any remote use is a separate, freshly approved operation.
 */
class ScreenNavigationService : AccessibilityService() {
    private val main = Handler(Looper.getMainLooper())
    private val mainExecutor = Executor { main.post(it) }
    private var lastEscDownEventTimeMs = -1L

    override fun onServiceConnected() {
        connected = this
        lastEscDownEventTimeMs = -1L
    }

    override fun onAccessibilityEvent(event: AccessibilityEvent?) = Unit
    override fun onInterrupt() = Unit

    /**
     * AWAI-4477 / AWAI-4581: global Esc x2 safe stop trigger.
     * Single Esc and all other keys always return false so foreground apps remain unaffected.
     */
    override fun onKeyEvent(event: KeyEvent?): Boolean {
        if (event == null || event.action != KeyEvent.ACTION_DOWN) {
            return false
        }
        if (event.keyCode != KeyEvent.KEYCODE_ESCAPE) {
            lastEscDownEventTimeMs = -1L
            return false
        }
        if (event.repeatCount > 0) {
            return false
        }
        val now = event.eventTime
        if (lastEscDownEventTimeMs >= 0L && now >= lastEscDownEventTimeMs
            && now - lastEscDownEventTimeMs <= ESC_DOUBLE_TAP_WINDOW_MS
        ) {
            lastEscDownEventTimeMs = -1L
            dispatchEscStop()
            return false
        }
        lastEscDownEventTimeMs = now
        return false
    }

    private fun dispatchEscStop() {
        try {
            val stopIntent = Intent(ACTION_ESC_X2_STOP).setPackage(AGENT_ACCESS_PACKAGE)
            sendBroadcast(stopIntent)
        } catch (_: Exception) {
            // Best-effort fail-safe signal; never interrupt foreground input.
        }
    }

    override fun onDestroy() {
        if (connected === this) connected = null
        lastEscDownEventTimeMs = -1L
        super.onDestroy()
    }

    /** Walks interactive windows and probes each for FLAG_SECURE before any text is kept. */
    private fun captureHierarchy(done: (JSONObject?) -> Unit) {
        val targets = try {
            windows.sortedByDescending { it.layer }.take(ScreenHierarchyPolicy.MAX_WINDOWS)
        } catch (_: Exception) {
            done(null); return
        }
        val bounds = try {
            getSystemService(android.view.WindowManager::class.java).maximumWindowMetrics.bounds
        } catch (_: Exception) {
            done(null); return
        }
        val secure = HashMap<Int, ScreenHierarchyPolicy.Secure>()
        var finished = false
        fun finish() {
            if (finished) return
            finished = true
            val raw = targets.map { w ->
                val root = w.root
                ScreenHierarchyPolicy.RawWindow(
                    id = w.id,
                    type = windowType(w.type),
                    layer = w.layer,
                    packageName = root?.packageName?.toString(),
                    secure = secure[w.id] ?: ScreenHierarchyPolicy.Secure.UNKNOWN,
                    root = root?.let { read(it, 0) },
                )
            }
            done(try {
                ScreenHierarchyPolicy.snapshot(raw, bounds.width(), bounds.height())
            } catch (_: Exception) { null })
        }
        // Without the per-window probe (API < 34) every window stays UNKNOWN, so no text leaves.
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.UPSIDE_DOWN_CAKE || targets.isEmpty()) {
            finish(); return
        }
        main.postDelayed({ finish() }, PROBE_TIMEOUT_MS)
        fun probe(index: Int, attempt: Int) {
            if (finished) return
            if (index >= targets.size) { finish(); return }
            val id = targets[index].id
            try {
                takeScreenshotOfWindow(id, mainExecutor, object : TakeScreenshotCallback {
                    override fun onSuccess(result: ScreenshotResult) {
                        // The pixels are never read; only the secure verdict is used.
                        try { result.hardwareBuffer.close() } catch (_: Exception) {}
                        secure[id] = ScreenHierarchyPolicy.Secure.NOT_SECURE
                        probe(index + 1, 0)
                    }

                    override fun onFailure(errorCode: Int) {
                        when {
                            errorCode == ERROR_TAKE_SCREENSHOT_SECURE_WINDOW -> {
                                secure[id] = ScreenHierarchyPolicy.Secure.SECURE
                                probe(index + 1, 0)
                            }
                            errorCode == ERROR_TAKE_SCREENSHOT_INTERVAL_TIME_SHORT && attempt < 2 ->
                                main.postDelayed({ probe(index, attempt + 1) }, 350)
                            else -> probe(index + 1, 0) // stays UNKNOWN -> redacted
                        }
                    }
                })
            } catch (_: Exception) {
                probe(index + 1, 0)
            }
        }
        probe(0, 0)
    }

    private fun read(node: AccessibilityNodeInfo, depth: Int): ScreenHierarchyPolicy.RawNode {
        val r = android.graphics.Rect()
        node.getBoundsInScreen(r)
        val children = if (depth >= ScreenHierarchyPolicy.MAX_DEPTH) emptyList() else
            (0 until minOf(node.childCount, 64)).mapNotNull { i ->
                node.getChild(i)?.let { read(it, depth + 1) }
            }
        return ScreenHierarchyPolicy.RawNode(
            className = node.className?.toString(),
            left = r.left, top = r.top, right = r.right, bottom = r.bottom,
            text = node.text?.toString(),
            description = node.contentDescription?.toString(),
            viewId = node.viewIdResourceName,
            clickable = node.isClickable,
            editable = node.isEditable,
            password = node.isPassword,
            visible = node.isVisibleToUser,
            children = children,
        )
    }

    private fun windowType(t: Int) = when (t) {
        AccessibilityWindowInfo.TYPE_APPLICATION -> "application"
        AccessibilityWindowInfo.TYPE_INPUT_METHOD -> "input-method"
        AccessibilityWindowInfo.TYPE_SYSTEM -> "system"
        AccessibilityWindowInfo.TYPE_ACCESSIBILITY_OVERLAY -> "accessibility-overlay"
        AccessibilityWindowInfo.TYPE_SPLIT_SCREEN_DIVIDER -> "divider"
        AccessibilityWindowInfo.TYPE_MAGNIFICATION_OVERLAY -> "magnification"
        else -> "other"
    }

    companion object {
        private const val PROBE_TIMEOUT_MS = 3000L
        private const val ESC_DOUBLE_TAP_WINDOW_MS = 600L
        private const val ACTION_ESC_X2_STOP = "network.awai.agentaccess.action.ESC_X2_STOP"
        private const val AGENT_ACCESS_PACKAGE = "network.awai.agentaccess"

        // Accessed only on the Android main thread.
        private var connected: ScreenNavigationService? = null

        fun showRecents(): Boolean =
            connected?.performGlobalAction(GLOBAL_ACTION_RECENTS) == true

        fun available(): Boolean = connected != null

        /** Main thread only. Calls [done] once with the snapshot, or null when unavailable. */
        fun hierarchy(done: (JSONObject?) -> Unit) {
            val service = connected ?: return done(null)
            service.captureHierarchy(done)
        }
    }
}

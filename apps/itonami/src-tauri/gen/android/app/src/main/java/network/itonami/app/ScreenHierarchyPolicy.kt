package network.itonami.app

import org.json.JSONArray
import org.json.JSONObject

/**
 * AWAI-4477 (ADR-0016 Phase 2): bounded, redacted accessibility hierarchy snapshot.
 *
 * Pure policy with no Android imports so it can be tested on a JVM. The service walks
 * AccessibilityNodeInfo into [RawNode]s; this object decides what leaves the device process.
 * Bounds are normalized to the Layer A overlay coordinate system (viewBox 0 0 1000 1000).
 *
 * Redaction is fail-closed:
 *  - a window whose secure state is not confirmed false (FLAG_SECURE probe failed, unsupported
 *    or returned "secure") keeps only structure: no text, description or view ID;
 *  - password and editable fields never carry text;
 *  - text is truncated and node/depth counts are capped.
 */
object ScreenHierarchyPolicy {
    const val SCHEMA = "awai.screen-hierarchy.v1"
    const val VIEWBOX = 1000
    const val MAX_NODES = 400
    const val MAX_DEPTH = 32
    const val MAX_WINDOWS = 8
    const val MAX_TEXT = 80

    /** Result of the per-window FLAG_SECURE probe. Only [NOT_SECURE] allows text. */
    enum class Secure { SECURE, NOT_SECURE, UNKNOWN }

    data class RawNode(
        val className: String?,
        val left: Int, val top: Int, val right: Int, val bottom: Int,
        val text: String?,
        val description: String?,
        val viewId: String?,
        val clickable: Boolean,
        val editable: Boolean,
        val password: Boolean,
        val visible: Boolean,
        val children: List<RawNode>,
    )

    data class RawWindow(
        val id: Int,
        val type: String,
        val layer: Int,
        val packageName: String?,
        val secure: Secure,
        val root: RawNode?,
    )

    fun snapshot(windows: List<RawWindow>, displayWidth: Int, displayHeight: Int): JSONObject {
        require(displayWidth > 0 && displayHeight > 0) { "invalid-display" }
        var budget = MAX_NODES
        var truncated = windows.size > MAX_WINDOWS
        var redactedCount = 0
        val out = JSONArray()
        for (w in windows.take(MAX_WINDOWS)) {
            val textAllowed = w.secure == Secure.NOT_SECURE
            val nodes = JSONArray()
            // Iterative DFS keeps depth bounded without recursion on hostile trees.
            val stack = ArrayDeque<Triple<RawNode, Int, Int>>()
            w.root?.let { stack.addLast(Triple(it, -1, 0)) }
            while (stack.isNotEmpty()) {
                val (node, parent, depth) = stack.removeLast()
                if (budget <= 0) { truncated = true; break }
                if (depth > MAX_DEPTH) { truncated = true; continue }
                if (!node.visible) continue
                val id = nodes.length()
                budget--
                val o = JSONObject()
                    .put("id", id)
                    .put("parent", parent)
                    .put("role", role(node.className))
                    .put("b", JSONArray(normalize(node, displayWidth, displayHeight)))
                if (node.clickable) o.put("clickable", true)
                if (node.editable) o.put("editable", true)
                val hidesText = !textAllowed || node.password || node.editable
                val hasText = !node.text.isNullOrEmpty() || !node.description.isNullOrEmpty()
                if (hidesText) {
                    if (hasText) { o.put("redacted", true); redactedCount++ }
                } else {
                    clip(node.text)?.let { o.put("text", it) }
                    clip(node.description)?.let { o.put("desc", it) }
                    node.viewId?.takeIf { VIEW_ID.matches(it) }?.let { o.put("viewId", it) }
                }
                nodes.put(o)
                for (child in node.children.asReversed()) stack.addLast(Triple(child, id, depth + 1))
            }
            out.put(JSONObject()
                .put("id", w.id)
                .put("type", w.type)
                .put("layer", w.layer)
                .put("package", w.packageName?.takeIf { PACKAGE.matches(it) } ?: JSONObject.NULL)
                .put("secure", when (w.secure) {
                    Secure.SECURE -> "secure"
                    Secure.NOT_SECURE -> "not-secure"
                    Secure.UNKNOWN -> "unknown"
                })
                .put("nodes", nodes))
        }
        return JSONObject()
            .put("schema", SCHEMA)
            .put("viewBox", JSONArray(listOf(0, 0, VIEWBOX, VIEWBOX)))
            .put("windows", out)
            .put("nodeCount", MAX_NODES - budget)
            .put("redactedCount", redactedCount)
            .put("truncated", truncated)
            .put("egressPermitted", false)
    }

    fun normalize(n: RawNode, w: Int, h: Int): List<Int> {
        fun x(v: Int) = ((v.toLong().coerceIn(0, w.toLong()) * VIEWBOX) / w).toInt()
        fun y(v: Int) = ((v.toLong().coerceIn(0, h.toLong()) * VIEWBOX) / h).toInt()
        return listOf(x(n.left), y(n.top), x(n.right), y(n.bottom))
    }

    fun role(className: String?): String {
        val simple = className?.substringAfterLast('.')?.take(48) ?: return "View"
        return if (ROLE.matches(simple)) simple else "View"
    }

    fun clip(s: String?): String? {
        if (s.isNullOrBlank()) return null
        val cleaned = s.replace(CONTROL, " ").trim()
        if (cleaned.isEmpty()) return null
        return if (cleaned.length <= MAX_TEXT) cleaned else cleaned.take(MAX_TEXT - 1) + "…"
    }

    private val ROLE = Regex("[A-Za-z][A-Za-z0-9_$]{0,47}")
    private val VIEW_ID = Regex("[A-Za-z0-9_.]{1,64}:id/[A-Za-z0-9_]{1,64}")
    private val PACKAGE = Regex("[A-Za-z][A-Za-z0-9_]*(\\.[A-Za-z][A-Za-z0-9_]*)+")
    private val CONTROL = Regex("[\\p{Cntrl}\\u2028\\u2029]")
}

package network.itonami.app

import network.itonami.app.ScreenHierarchyPolicy.RawNode
import network.itonami.app.ScreenHierarchyPolicy.RawWindow
import network.itonami.app.ScreenHierarchyPolicy.Secure
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ScreenHierarchyPolicyTest {
    private fun node(
        text: String? = null, password: Boolean = false, editable: Boolean = false,
        visible: Boolean = true, children: List<RawNode> = emptyList(),
        l: Int = 0, t: Int = 0, r: Int = 1920, b: Int = 1080,
    ) = RawNode("android.widget.TextView", l, t, r, b, text, null, "app:id/x", false, editable, password, visible, children)

    private fun window(secure: Secure, root: RawNode) = RawWindow(1, "application", 0, "network.example", secure, root)

    @Test fun secureWindowKeepsStructureButNoText() {
        val s = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.SECURE, node("SECRET-1", children = listOf(node("SECRET-2"))))), 1920, 1080)
        val json = s.toString()
        assertFalse(json.contains("SECRET"))
        assertFalse(json.contains("app:id/x"))
        assertEquals(2, s.getInt("nodeCount"))
        assertEquals(2, s.getInt("redactedCount"))
        assertEquals("secure", s.getJSONArray("windows").getJSONObject(0).getString("secure"))
        assertFalse(s.getBoolean("egressPermitted"))
    }

    @Test fun unknownSecureStateIsRedacted() {
        val json = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.UNKNOWN, node("MAYBE-SECRET"))), 1920, 1080).toString()
        assertFalse(json.contains("MAYBE-SECRET"))
    }

    @Test fun passwordAndEditableTextNeverLeave() {
        val root = node("Label", children = listOf(node("hunter2", password = true), node("draft", editable = true)))
        val s = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.NOT_SECURE, root)), 1920, 1080)
        val json = s.toString()
        assertTrue(json.contains("Label"))
        assertFalse(json.contains("hunter2"))
        assertFalse(json.contains("draft"))
        assertEquals(2, s.getInt("redactedCount"))
    }

    @Test fun boundsUseLayerAViewBox() {
        val s = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.NOT_SECURE, node("x", l = 960, t = 540, r = 3000, b = -5))), 1920, 1080)
        val b = s.getJSONArray("windows").getJSONObject(0).getJSONArray("nodes").getJSONObject(0).getJSONArray("b")
        assertEquals(listOf(500, 500, 1000, 0), (0 until 4).map { b.getInt(it) })
    }

    @Test fun nodeBudgetAndInvisibleNodes() {
        val many = (0 until 1000).map { node("n$it") } + node("hidden", visible = false)
        val s = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.NOT_SECURE, node("root", children = many))), 1920, 1080)
        assertEquals(ScreenHierarchyPolicy.MAX_NODES, s.getInt("nodeCount"))
        assertTrue(s.getBoolean("truncated"))
        assertFalse(s.toString().contains("hidden"))
    }

    @Test fun depthIsBounded() {
        var n = node("leaf")
        repeat(100) { n = node("d$it", children = listOf(n)) }
        val s = ScreenHierarchyPolicy.snapshot(listOf(window(Secure.NOT_SECURE, n)), 1920, 1080)
        assertEquals(ScreenHierarchyPolicy.MAX_DEPTH + 1, s.getInt("nodeCount"))
        assertTrue(s.getBoolean("truncated"))
    }

    @Test fun textIsClippedAndControlCharsRemoved() {
        assertEquals(ScreenHierarchyPolicy.MAX_TEXT, ScreenHierarchyPolicy.clip("a".repeat(500))!!.length)
        assertEquals("a b", ScreenHierarchyPolicy.clip("a\u0000b"))
        assertEquals("View", ScreenHierarchyPolicy.role("bad class<script>"))
        assertEquals("Button", ScreenHierarchyPolicy.role("android.widget.Button"))
    }
}

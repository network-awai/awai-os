package network.itonami.app

import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class EscDoubleTapPolicyTest {
    @Test fun singleEscDoesNotTrigger() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
    }

    @Test fun actionUpDoesNotResetPendingEscDown() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
        assertFalse(policy.onKeyEvent(1, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1050L))
        assertTrue(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1400L))
    }

    @Test fun autoRepeatIsIgnored() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 1, 1100L))
        assertTrue(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1500L))
    }

    @Test fun doubleEscAtBoundaryTriggersAndResets() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
        assertTrue(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L + EscDoubleTapPolicy.WINDOW_MS))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1700L))
    }

    @Test fun doubleEscOutsideWindowDoesNotTriggerButStartsFreshWindow() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L + EscDoubleTapPolicy.WINDOW_MS + 1L))
        assertTrue(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 2000L))
    }

    @Test fun interveningKeyAndResetClearPendingTap() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1000L))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, 4, 0, 1100L))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1200L))
        policy.reset()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1300L))
    }

    @Test fun nonMonotonicTimestampDoesNotTrigger() {
        val policy = EscDoubleTapPolicy()
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 2000L))
        assertFalse(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 1900L))
        assertTrue(policy.onKeyEvent(EscDoubleTapPolicy.ACTION_DOWN, EscDoubleTapPolicy.KEYCODE_ESCAPE, 0, 2200L))
    }
}

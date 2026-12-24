/*
 * AWAI-4477 / AWAI-4581: pure-Java global Esc x2 safe stop detector for ScreenNavigationService.
 *
 * Zero Android framework imports so plain javac/java and JUnit tests cover every edge case:
 *   - Only ACTION_DOWN (0) with repeatCount == 0 for KEYCODE_ESCAPE (111) counts as a tap.
 *   - Two distinct taps within WINDOW_MS (600 ms, inclusive) trigger the stop intent and reset.
 *   - ACTION_UP and other non-DOWN actions are ignored without resetting a pending Esc tap.
 *   - Any intervening non-Escape ACTION_DOWN resets pending state so normal keyboard use never false-triggers.
 *   - Non-monotonic timestamps (delta < 0) never trigger.
 */
package network.itonami.app;

final class EscDoubleTapPolicy {
    static final int ACTION_DOWN = 0;
    static final int KEYCODE_ESCAPE = 111;
    static final long WINDOW_MS = 600L;
    static final String ACTION_ESC_X2_STOP = "network.awai.agentaccess.action.ESC_X2_STOP";
    static final String AGENT_ACCESS_PACKAGE = "network.awai.agentaccess";
    static final String ESC_STOP_RECEIVER_CLASS = "network.awai.agentaccess.EscStopReceiver";

    private long mLastEscDownElapsedMs = -1L;

    boolean onKeyEvent(int action, int keyCode, int repeatCount, long eventElapsedMs) {
        if (action != ACTION_DOWN) {
            return false;
        }
        if (keyCode != KEYCODE_ESCAPE) {
            mLastEscDownElapsedMs = -1L;
            return false;
        }
        if (repeatCount > 0) {
            return false;
        }
        if (mLastEscDownElapsedMs >= 0L) {
            long delta = eventElapsedMs - mLastEscDownElapsedMs;
            if (delta >= 0L && delta <= WINDOW_MS) {
                mLastEscDownElapsedMs = -1L;
                return true;
            }
        }
        mLastEscDownElapsedMs = eventElapsedMs;
        return false;
    }

    void reset() {
        mLastEscDownElapsedMs = -1L;
    }
}

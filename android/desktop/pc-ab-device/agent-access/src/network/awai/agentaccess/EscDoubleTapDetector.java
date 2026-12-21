/*
 * AWAI-4477 / AWAI-4581: pure-Java Esc x2 safe stop detector.
 *
 * Trigger rules:
 *   - Only ACTION_DOWN (0) with repeatCount == 0 for KEYCODE_ESCAPE (111) counts as a tap.
 *   - Two distinct taps within WINDOW_MS (600 ms) trigger the safe stop and reset state.
 *   - Any intervening non-Escape key resets pending state so normal keyboard use never false-triggers.
 *   - Single Esc always returns false (never consumed).
 */
package network.awai.agentaccess;

final class EscDoubleTapDetector {
    static final int ACTION_DOWN = 0;
    static final int KEYCODE_ESCAPE = 111;
    static final long WINDOW_MS = 600L;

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

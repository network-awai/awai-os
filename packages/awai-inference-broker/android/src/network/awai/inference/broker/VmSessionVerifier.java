package network.awai.inference.broker;

/**
 * Verifies VM session binding for broker requests.
 */
public interface VmSessionVerifier {
    /**
     * Returns true iff sessionId refers to an active, non-expired session bound to the current VM.
     */
    boolean isSessionValid(String sessionId, long nowEpochMs);

    /**
     * Returns the current VM instance identifier (non-sensitive metadata).
     */
    String getVmInstanceId();

    /**
     * Returns an active, non-expired VM session ID bound to this VM at nowEpochMs, or "" if none.
     */
    default String getActiveSessionId(long nowEpochMs) {
        return "";
    }
}

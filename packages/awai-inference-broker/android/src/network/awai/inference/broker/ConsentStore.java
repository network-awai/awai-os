package network.awai.inference.broker;

/**
 * Explicit user consent verification boundary.
 */
public interface ConsentStore {
    /**
     * Verifies that an explicit, non-revoked, non-expired consent record exists for the exact
     * (consentId, callerPackage, operation, modelId, vmSessionId) tuple at nowEpochMs.
     */
    boolean verifyConsent(
            String consentId,
            String callerPackage,
            InferenceOperation operation,
            String modelId,
            String vmSessionId,
            long nowEpochMs);

    /**
     * Stores an explicit per-operation consent record granted via the broker's consent UI.
     * Read-only stores return false (fail closed).
     */
    default boolean recordExplicitConsent(ConsentRecord record) {
        return false;
    }
}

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
}

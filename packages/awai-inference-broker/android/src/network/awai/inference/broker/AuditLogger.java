package network.awai.inference.broker;

/**
 * Redacting structured audit logger for the inference broker.
 *
 * Security invariant (AWAI-4309 v0.2): MUST NEVER accept or record prompt text, generated response
 * text, tokens, consent token IDs, or credentials.
 */
public interface AuditLogger {
    void recordDecision(
            long timestampEpochMs,
            String requestId,
            String operation,
            int callingUid,
            String callerPackage,
            String modelId,
            String outcome,
            long durationMs);
}

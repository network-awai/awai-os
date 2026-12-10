package network.awai.inference.broker;

import java.util.Objects;

/**
 * Explicit user consent record bound to a specific caller package, operation, model (for
 * generation), and active VM session.
 *
 * Never embeds prompt text or outputs, and toString() never reveals consentId token material.
 */
public final class ConsentRecord {
    private final String consentId;
    private final String callerPackage;
    private final InferenceOperation operation;
    private final String modelId;
    private final String vmSessionId;
    private final long grantedAtEpochMs;
    private final long expiresAtEpochMs;
    private final boolean revoked;
    private final boolean oneTime;

    public ConsentRecord(
            String consentId,
            String callerPackage,
            InferenceOperation operation,
            String modelId,
            String vmSessionId,
            long grantedAtEpochMs,
            long expiresAtEpochMs,
            boolean revoked) {
        this(consentId, callerPackage, operation, modelId, vmSessionId,
                grantedAtEpochMs, expiresAtEpochMs, revoked, false);
    }

    public ConsentRecord(
            String consentId,
            String callerPackage,
            InferenceOperation operation,
            String modelId,
            String vmSessionId,
            long grantedAtEpochMs,
            long expiresAtEpochMs,
            boolean revoked,
            boolean oneTime) {
        this.consentId = Objects.requireNonNull(consentId, "consentId").trim();
        this.callerPackage = Objects.requireNonNull(callerPackage, "callerPackage").trim();
        this.operation = Objects.requireNonNull(operation, "operation");
        this.modelId = modelId == null ? "" : modelId.trim();
        this.vmSessionId = Objects.requireNonNull(vmSessionId, "vmSessionId").trim();
        if (this.consentId.isEmpty() || this.callerPackage.isEmpty() || this.vmSessionId.isEmpty()) {
            throw new IllegalArgumentException("consentId, callerPackage, vmSessionId must be non-empty");
        }
        this.grantedAtEpochMs = grantedAtEpochMs;
        this.expiresAtEpochMs = expiresAtEpochMs;
        this.revoked = revoked;
        this.oneTime = oneTime;
    }

    public String getConsentId() {
        return consentId;
    }

    public String getCallerPackage() {
        return callerPackage;
    }

    public InferenceOperation getOperation() {
        return operation;
    }

    public String getModelId() {
        return modelId;
    }

    public String getVmSessionId() {
        return vmSessionId;
    }

    public long getGrantedAtEpochMs() {
        return grantedAtEpochMs;
    }

    public long getExpiresAtEpochMs() {
        return expiresAtEpochMs;
    }

    public boolean isRevoked() {
        return revoked;
    }

    public boolean isOneTime() {
        return oneTime;
    }

    public boolean matches(
            String targetCallerPackage,
            InferenceOperation targetOperation,
            String targetModelId,
            String targetVmSessionId,
            long nowEpochMs) {
        if (revoked) {
            return false;
        }
        if (nowEpochMs < grantedAtEpochMs || nowEpochMs >= expiresAtEpochMs) {
            return false;
        }
        if (!callerPackage.equals(targetCallerPackage)
                || operation != targetOperation
                || !vmSessionId.equals(targetVmSessionId)) {
            return false;
        }
        if (targetOperation == InferenceOperation.GENERATE) {
            return !modelId.isEmpty() && modelId.equals(targetModelId);
        }
        return true;
    }

    @Override
    public String toString() {
        return "ConsentRecord{callerPackage='" + callerPackage + "', operation=" + operation
                + ", modelId='" + modelId + "', revoked=" + revoked + "}";
    }
}

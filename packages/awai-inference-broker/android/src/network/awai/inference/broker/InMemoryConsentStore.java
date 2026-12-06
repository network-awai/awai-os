package network.awai.inference.broker;

import java.util.Map;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Thread-safe in-memory consent store supporting explicit grant, lookup, and revocation.
 */
public final class InMemoryConsentStore implements ConsentStore {
    private final Map<String, ConsentRecord> records = new ConcurrentHashMap<>();

    public void put(ConsentRecord record) {
        if (record == null) {
            throw new IllegalArgumentException("record must not be null");
        }
        records.put(record.getConsentId(), record);
    }

    public void revoke(String consentId) {
        if (consentId == null) {
            return;
        }
        ConsentRecord existing = records.get(consentId);
        if (existing != null) {
            records.put(consentId, new ConsentRecord(
                    existing.getConsentId(),
                    existing.getCallerPackage(),
                    existing.getOperation(),
                    existing.getModelId(),
                    existing.getVmSessionId(),
                    existing.getGrantedAtEpochMs(),
                    existing.getExpiresAtEpochMs(),
                    true));
        }
    }

    @Override
    public boolean verifyConsent(
            String consentId,
            String callerPackage,
            InferenceOperation operation,
            String modelId,
            String vmSessionId,
            long nowEpochMs) {
        if (consentId == null || consentId.isEmpty()) {
            return false;
        }
        ConsentRecord record = records.get(consentId);
        if (record == null) {
            return false;
        }
        return record.matches(callerPackage, operation, modelId, vmSessionId, nowEpochMs);
    }
}

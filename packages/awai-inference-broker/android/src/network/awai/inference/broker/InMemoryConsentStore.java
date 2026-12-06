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

    @Override
    public boolean recordExplicitConsent(ConsentRecord record) {
        if (record == null) {
            return false;
        }
        put(record);
        return true;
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
                    true,
                    existing.isOneTime()));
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
        if (!record.matches(callerPackage, operation, modelId, vmSessionId, nowEpochMs)) {
            return false;
        }
        if (record.isOneTime()) {
            ConsentRecord consumed = new ConsentRecord(
                    record.getConsentId(),
                    record.getCallerPackage(),
                    record.getOperation(),
                    record.getModelId(),
                    record.getVmSessionId(),
                    record.getGrantedAtEpochMs(),
                    record.getExpiresAtEpochMs(),
                    true,
                    true);
            return records.replace(consentId, record, consumed);
        }
        return true;
    }
}

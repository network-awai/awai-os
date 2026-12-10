package network.awai.inference.broker;

import java.util.Objects;

/**
 * Active VM session binding. Every brokered inference operation must match an active,
 * non-expired VM session bound to this guest VM instance.
 */
public final class VmSession {
    private final String sessionId;
    private final String vmInstanceId;
    private final long issuedAtEpochMs;
    private final long expiresAtEpochMs;
    private final boolean active;
    private final String guestGpuBackend;

    public VmSession(
            String sessionId,
            String vmInstanceId,
            long issuedAtEpochMs,
            long expiresAtEpochMs,
            boolean active,
            String guestGpuBackend) {
        this.sessionId = Objects.requireNonNull(sessionId, "sessionId").trim();
        this.vmInstanceId = Objects.requireNonNull(vmInstanceId, "vmInstanceId").trim();
        if (this.sessionId.isEmpty() || this.vmInstanceId.isEmpty()) {
            throw new IllegalArgumentException("sessionId and vmInstanceId must not be empty");
        }
        this.issuedAtEpochMs = issuedAtEpochMs;
        this.expiresAtEpochMs = expiresAtEpochMs;
        this.active = active;
        this.guestGpuBackend = guestGpuBackend == null ? "unknown" : guestGpuBackend.trim();
    }

    public String getSessionId() {
        return sessionId;
    }

    public String getVmInstanceId() {
        return vmInstanceId;
    }

    public long getIssuedAtEpochMs() {
        return issuedAtEpochMs;
    }

    public long getExpiresAtEpochMs() {
        return expiresAtEpochMs;
    }

    public boolean isActive() {
        return active;
    }

    public String getGuestGpuBackend() {
        return guestGpuBackend;
    }

    public boolean isValidAt(long nowEpochMs, String expectedVmInstanceId) {
        return active
                && expectedVmInstanceId != null
                && expectedVmInstanceId.equals(vmInstanceId)
                && nowEpochMs >= issuedAtEpochMs
                && nowEpochMs < expiresAtEpochMs;
    }
}

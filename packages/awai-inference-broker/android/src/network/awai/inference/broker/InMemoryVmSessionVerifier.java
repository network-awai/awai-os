package network.awai.inference.broker;

import java.util.Map;
import java.util.Objects;
import java.util.concurrent.ConcurrentHashMap;

/**
 * Thread-safe VM session registry bound to a single guest VM instance ID.
 */
public final class InMemoryVmSessionVerifier implements VmSessionVerifier {
    private final String vmInstanceId;
    private final Map<String, VmSession> sessions = new ConcurrentHashMap<>();

    public InMemoryVmSessionVerifier(String vmInstanceId) {
        this.vmInstanceId = Objects.requireNonNull(vmInstanceId, "vmInstanceId").trim();
        if (this.vmInstanceId.isEmpty()) {
            throw new IllegalArgumentException("vmInstanceId must not be empty");
        }
    }

    public void register(VmSession session) {
        if (session == null) {
            throw new IllegalArgumentException("session must not be null");
        }
        sessions.put(session.getSessionId(), session);
    }

    public void invalidate(String sessionId) {
        if (sessionId != null) {
            sessions.remove(sessionId);
        }
    }

    @Override
    public boolean isSessionValid(String sessionId, long nowEpochMs) {
        if (sessionId == null || sessionId.isEmpty()) {
            return false;
        }
        VmSession session = sessions.get(sessionId);
        return session != null && session.isValidAt(nowEpochMs, vmInstanceId);
    }

    @Override
    public String getVmInstanceId() {
        return vmInstanceId;
    }

    @Override
    public String getActiveSessionId(long nowEpochMs) {
        String selected = null;
        for (VmSession session : sessions.values()) {
            if (session != null && session.isValidAt(nowEpochMs, vmInstanceId)) {
                String id = session.getSessionId();
                if (selected == null || id.compareTo(selected) < 0) {
                    selected = id;
                }
            }
        }
        return selected == null ? "" : selected;
    }
}

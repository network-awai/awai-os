package network.awai.providerhost;

import java.util.Map;
import network.awai.inference.broker.BrokerJson;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.SignerPinConfig;

/**
 * Host-only bridge from the provider's local inference port to the independently signed
 * Binder broker. The real Android client is reused from packages/awai-inference-broker and
 * remains the single owner of package, current-certificate SHA-256, component, bind,
 * disconnect, and invalidation checks. This class only maps the provider's bounded request
 * to the existing broker request and maps fixed broker errors back to fixed provider errors.
 */
public final class MurakumoBrokerBoundary implements ProviderHostPorts.BrokerBoundary {
    public interface Client {
        boolean isBrokerTrustedAndInstalled();
        boolean bind(long timeoutMillis);
        String getBrokerStatusJson();
        String generateJson(InferenceRequest request);
        void close();
    }

    public interface ClientFactory {
        Client open(SignerPinConfig.BuildProfile profile, String expectedBrokerSignerSha256);
    }

    private static final long BIND_TIMEOUT_MILLIS = 800L;

    private final SignerPinConfig.BuildProfile profile;
    private final String expectedBrokerSignerSha256;
    private final ClientFactory clients;
    private Client client;

    public MurakumoBrokerBoundary(SignerPinConfig.BuildProfile profile,
                                  String expectedBrokerSignerSha256,
                                  ClientFactory clients) {
        this.profile = profile == null ? SignerPinConfig.BuildProfile.RELEASE : profile;
        this.expectedBrokerSignerSha256 = expectedBrokerSignerSha256 == null
                ? "" : expectedBrokerSignerSha256.trim();
        if (clients == null) throw new IllegalArgumentException("broker-client-factory-required");
        this.clients = clients;
    }

    @Override public synchronized boolean isTrustedAndInstalled() {
        try {
            return ensureClient().isBrokerTrustedAndInstalled();
        } catch (RuntimeException refused) {
            close();
            return false;
        }
    }

    @Override public synchronized boolean bind() {
        if (SignerPinConfig.validatePinForProfile(profile, expectedBrokerSignerSha256) != null) {
            close();
            return false;
        }
        try {
            Client next = ensureClient();
            if (next.isBrokerTrustedAndInstalled() && next.bind(BIND_TIMEOUT_MILLIS)) {
                return true;
            }
        } catch (RuntimeException refused) {
            // Fixed provider error below; never expose a host, package, or certificate detail.
        }
        close();
        return false;
    }

    @Override public synchronized String statusJson() {
        if (client == null) return null;
        try {
            return client.getBrokerStatusJson();
        } catch (RuntimeException failed) {
            close();
            return null;
        }
    }

    @Override public synchronized String generateJson(String requestJson) {
        if (client == null || requestJson == null || requestJson.isEmpty()) return null;
        final InferenceRequest request;
        try {
            request = InferenceRequest.parseJson(requestJson);
        } catch (RuntimeException invalid) {
            return null;
        }
        try {
            return client.generateJson(request);
        } catch (RuntimeException failed) {
            close();
            return null;
        }
    }

    /** Generates one bounded provider request using the explicit broker consent grant. */
    public synchronized String generateWithConsent(String prompt, int maxTokens, String model,
                                                   String consentId, String sessionId) {
        if (client == null || prompt == null || prompt.trim().isEmpty()
                || maxTokens < 1 || maxTokens > 256 || model == null || model.trim().isEmpty()
                || consentId == null || consentId.trim().isEmpty()
                || sessionId == null || sessionId.trim().isEmpty()) {
            return null;
        }
        try {
            InferenceRequest request = new InferenceRequest(
                    java.util.UUID.randomUUID().toString()
                            .toLowerCase(java.util.Locale.ROOT),
                    network.awai.inference.broker.InferenceOperation.GENERATE.getWireName(),
                    ProviderHostConfig.PROVIDER_HOST_PACKAGE,
                    sessionId.trim(),
                    consentId.trim(),
                    model.trim(),
                    prompt,
                    maxTokens,
                    0.0,
                    null);
            return client.generateJson(request);
        } catch (RuntimeException failed) {
            close();
            return null;
        }
    }

    @Override public synchronized void close() {
        Client current = client;
        client = null;
        if (current != null) {
            try { current.close(); } catch (RuntimeException ignored) { }
        }
    }

    private Client ensureClient() {
        if (client == null) {
            client = clients.open(profile, expectedBrokerSignerSha256);
            if (client == null) throw new IllegalStateException("broker-client-required");
        }
        return client;
    }

    static BrokerStatus readStatus(String raw) {
        if (raw == null || raw.trim().isEmpty()) return BrokerStatus.unavailable();
        try {
            Map<String, Object> value = BrokerJson.parseObject(raw);
            if (!Boolean.TRUE.equals(value.get("ok"))
                    || !Boolean.FALSE.equals(value.get("remote"))
                    || !Boolean.TRUE.equals(value.get("runtimeReachable"))) {
                return BrokerStatus.unavailable();
            }
            Object session = value.get("activeSessionId");
            String sessionId = session instanceof String ? (String) session : "";
            if (sessionId.trim().isEmpty()) return BrokerStatus.unavailable();
            return new BrokerStatus(true, sessionId);
        } catch (RuntimeException invalid) {
            return BrokerStatus.unavailable();
        }
    }

    static ProviderHostPorts.InferenceResult readResult(String raw, long startedAt) {
        if (raw == null || raw.trim().isEmpty()) throw new IllegalStateException("broker-unavailable");
        try {
            Map<String, Object> value = BrokerJson.parseObject(raw);
            if (!Boolean.TRUE.equals(value.get("ok"))
                    || !Boolean.FALSE.equals(value.get("remote"))) {
                throw new IllegalStateException("broker-unavailable");
            }
            Object text = value.get("text");
            Object tokens = value.get("outputTokens");
            if (!(text instanceof String) || !(tokens instanceof Long)) {
                throw new IllegalStateException("inference-failed");
            }
            long outputTokens = (Long) tokens;
            if (outputTokens < 0 || outputTokens > 256) {
                throw new IllegalStateException("inference-failed");
            }
            return new ProviderHostPorts.InferenceResult((String) text, (int) outputTokens,
                    startedAt, System.currentTimeMillis(), ProviderHostConfig.LOCAL_ENGINE);
        } catch (IllegalStateException fixed) {
            throw fixed;
        } catch (RuntimeException invalid) {
            throw new IllegalStateException("inference-failed");
        }
    }

    static String fixedBrokerError(String raw) {
        if (raw == null || raw.trim().isEmpty()) return "broker-unavailable";
        try {
            Map<String, Object> value = BrokerJson.parseObject(raw);
            Object error = value.get("error");
            if (!(error instanceof Map)) return "broker-unavailable";
            Object code = ((Map<?, ?>) error).get("code");
            if ("CONSENT_REQUIRED".equals(code)) return "broker-consent-required";
            if ("SESSION_EXPIRED".equals(code)) return "broker-session-expired";
            if ("MODEL_NOT_ALLOWED".equals(code)) return "model-not-allowed";
            if ("INVALID_REQUEST".equals(code)) return "invalid-request";
            if ("UNAUTHORIZED_CALLER".equals(code)) return "caller-denied";
            if ("RUNTIME_UNAVAILABLE".equals(code)) return "runtime-unavailable";
            return "broker-unavailable";
        } catch (RuntimeException invalid) {
            return "broker-unavailable";
        }
    }

    static final class BrokerStatus {
        final boolean available;
        final String sessionId;

        BrokerStatus(boolean available, String sessionId) {
            this.available = available;
            this.sessionId = sessionId;
        }

        static BrokerStatus unavailable() { return new BrokerStatus(false, ""); }
    }
}

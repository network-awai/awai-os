package network.awai.providerhost;

import java.nio.charset.StandardCharsets;
import java.util.Map;
import network.awai.inference.broker.BrokerJson;
import network.awai.inference.broker.SignerPinConfig;

/**
 * Device-local adapter for the existing Murakumo text inference boundary.
 *
 * The injected Boundary is deliberately narrow: it has no URL, host, socket, or remote-provider
 * argument. {@link MurakumoBrokerBoundary} is the Android implementation over the existing
 * independently signed Binder inference broker. This class adds only the provider host's fixed
 * input/output bounds and fixed engine check; it does not add a network path or reimplement
 * admission, prompt confirmation, or model loading.
 */
public final class MurakumoLocalInference implements ProviderHostPorts.LocalInference {
    static final int MAX_PROMPT_BYTES = 8192;
    static final int MAX_OUTPUT_BYTES = 65536;
    static final int MAX_TOKENS = 256;

    /** Narrow local-only boundary, injected by the Android host. */
    public interface Boundary {
        ProviderHostPorts.InferenceResult generate(String prompt, int maxTokens, String model,
                                                   String engine);
    }

    /** Host-side broker adapter reused by the Android composition and host tests. */
    public static ProviderHostPorts.BrokerBoundary brokerBoundary(
            SignerPinConfig.BuildProfile profile, String expectedPin,
            MurakumoBrokerBoundary.ClientFactory clients) {
        return new MurakumoBrokerBoundary(profile, expectedPin, clients);
    }

    /** Adapts the broker boundary into the provider's narrow local inference seam. */
    public static Boundary fromBroker(final ProviderHostPorts.BrokerBoundary broker,
                                      final ProviderHostPorts.BrokerConsent consent) {
        if (broker == null) throw new IllegalArgumentException("broker-boundary-required");
        if (consent == null) throw new IllegalArgumentException("broker-consent-required");
        return new Boundary() {
            @Override public ProviderHostPorts.InferenceResult generate(
                    String prompt, int maxTokens, String model, String engine) {
                if (!broker.isTrustedAndInstalled() || !broker.bind()) {
                    throw new IllegalStateException("broker-unavailable");
                }
                String statusRaw = broker.statusJson();
                MurakumoBrokerBoundary.BrokerStatus status =
                        MurakumoBrokerBoundary.readStatus(statusRaw);
                if (!status.available) {
                    broker.close();
                    throw new IllegalStateException("broker-unavailable");
                }
                ProviderHostPorts.BrokerConsentGrant grant;
                try {
                    grant = consent.request(model);
                } catch (RuntimeException refused) {
                    broker.close();
                    throw new IllegalStateException("broker-consent-required");
                }
                if (grant == null || grant.consentId == null
                        || grant.consentId.trim().isEmpty()
                        || grant.vmSessionId == null
                        || grant.vmSessionId.trim().isEmpty()
                        || grant.modelId == null || !model.equals(grant.modelId)) {
                    broker.close();
                    throw new IllegalStateException("broker-consent-required");
                }
                if (!status.sessionId.equals(grant.vmSessionId)) {
                    broker.close();
                    throw new IllegalStateException("broker-session-expired");
                }
                long startedAt = System.currentTimeMillis() / 1000L;
                String raw;
                try {
                    raw = broker.generateWithConsent(prompt, maxTokens, model,
                            grant.consentId, status.sessionId);
                } catch (RuntimeException failed) {
                    broker.close();
                    throw new IllegalStateException("broker-unavailable");
                }
                if (raw == null) {
                    broker.close();
                    throw new IllegalStateException("broker-unavailable");
                }
                Map<String, Object> response;
                try {
                    response = BrokerJson.parseObject(raw);
                } catch (RuntimeException malformed) {
                    broker.close();
                    throw new IllegalStateException("inference-failed");
                }
                if (!Boolean.TRUE.equals(response.get("ok"))) {
                    String fixed = MurakumoBrokerBoundary.fixedBrokerError(raw);
                    broker.close();
                    throw new IllegalStateException(fixed);
                }
                try {
                    ProviderHostPorts.InferenceResult result =
                            MurakumoBrokerBoundary.readResult(raw, startedAt);
                    broker.close();
                    return result;
                } catch (RuntimeException failed) {
                    broker.close();
                    throw failed;
                }
            }
        };
    }

    private final Boundary boundary;

    public MurakumoLocalInference(Boundary boundary) {
        if (boundary == null) throw new IllegalArgumentException("local-boundary-required");
        this.boundary = boundary;
    }

    @Override
    public ProviderHostPorts.InferenceResult infer(String prompt, int maxTokens, String model,
                                                   String engine) {
        if (prompt == null || prompt.trim().length() == 0
                || prompt.getBytes(StandardCharsets.UTF_8).length > MAX_PROMPT_BYTES) {
            throw new IllegalArgumentException("prompt-limit");
        }
        if (maxTokens < 1 || maxTokens > MAX_TOKENS) {
            throw new IllegalArgumentException("token-limit");
        }
        if (model == null || model.trim().length() == 0
                || !ProviderHostConfig.LOCAL_ENGINE.equals(engine)) {
            throw new IllegalArgumentException("local-model-or-engine-refused");
        }
        ProviderHostPorts.InferenceResult result = boundary.generate(prompt, maxTokens, model, engine);
        if (result == null || result.text == null
                || result.text.getBytes(StandardCharsets.UTF_8).length > MAX_OUTPUT_BYTES
                || result.outputTokens < 0 || result.outputTokens > maxTokens
                || result.finishedAt < result.startedAt
                || !ProviderHostConfig.LOCAL_ENGINE.equals(result.engine)
                || !ProviderHostConfig.LOCAL_ENGINE.equals(engine)) {
            throw new IllegalStateException("local-inference-result");
        }
        return result;
    }
}

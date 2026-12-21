package network.awai.providerhost;

import android.content.Context;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.SignerPinConfig;
import network.awai.inference.broker.android.AwaiInferenceBrokerClient;

/** Android adapter over the existing independent-signer Binder broker client. */
final class AndroidBrokerBoundary implements ProviderHostPorts.BrokerBoundary {
    private final SignerPinConfig.BuildProfile profile;
    private final String expectedBrokerSignerSha256;
    private final Context context;
    private AwaiInferenceBrokerClient client;

    AndroidBrokerBoundary(Context context, String profile, String expectedBrokerSignerSha256) {
        this.context = context.getApplicationContext();
        this.profile = SignerPinConfig.BuildProfile.parseFailClosed(profile);
        this.expectedBrokerSignerSha256 = expectedBrokerSignerSha256 == null
                ? "" : expectedBrokerSignerSha256.trim();
    }

    private AwaiInferenceBrokerClient client() {
        if (client == null) {
            client = new AwaiInferenceBrokerClient(context, profile, expectedBrokerSignerSha256);
        }
        return client;
    }

    @Override public synchronized boolean isTrustedAndInstalled() {
        try { return client().isBrokerTrustedAndInstalled(); }
        catch (RuntimeException refused) { close(); return false; }
    }

    @Override public synchronized boolean bind() {
        try { return client().bind(800L); }
        catch (RuntimeException refused) { close(); return false; }
    }

    @Override public synchronized String statusJson() {
        if (client == null) return null;
        try { return client.getBrokerStatusJson(); }
        catch (RuntimeException failed) { close(); return null; }
    }

    @Override public synchronized String generateJson(String requestJson) {
        if (client == null || requestJson == null) return null;
        try {
            return client.generateJson(InferenceRequest.parseJson(requestJson));
        } catch (RuntimeException failed) {
            close();
            return null;
        }
    }

    @Override public synchronized String generateWithConsent(String prompt, int maxTokens,
                                                             String model, String consentId,
                                                             String sessionId) {
        if (client == null) return null;
        try {
            return client.generateJson(new InferenceRequest(
                    java.util.UUID.randomUUID().toString().toLowerCase(java.util.Locale.ROOT),
                    network.awai.inference.broker.InferenceOperation.GENERATE.getWireName(),
                    ProviderHostConfig.PROVIDER_HOST_PACKAGE, sessionId, consentId, model,
                    prompt, maxTokens, 0.0, null));
        } catch (RuntimeException failed) {
            close();
            return null;
        }
    }

    @Override public synchronized void close() {
        if (client != null) {
            try { client.close(); } catch (RuntimeException ignored) { }
            client = null;
        }
    }
}

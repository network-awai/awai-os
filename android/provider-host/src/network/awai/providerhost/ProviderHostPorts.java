package network.awai.providerhost;

/** Closed native ports.  Their implementations are injected by the host; none lives here. */
final class ProviderHostPorts {
    private ProviderHostPorts() {}

    interface MailboxTransport {
        void subscribe(String origin, String topic, MessageCallback callback, int timeoutMillis);
        void post(String origin, String topic, byte[] sealedBody);
        /** Pause, withdraw and service stop cancel an active outbound pull. */
        void cancel();
    }

    interface MessageCallback { void onMessage(String ciphertext); }

    interface LocalInference {
        InferenceResult infer(String prompt, int maxTokens, String model, String engine);
    }

    /** Local-only bridge to the independently signed Binder inference broker. */
    interface BrokerBoundary {
        boolean bind();
        boolean isTrustedAndInstalled();
        String statusJson();
        String generateJson(String requestJson);
        String generateWithConsent(String prompt, int maxTokens, String model,
                                   String consentId, String sessionId);
        void close();
    }

    /** Explicit broker per-operation consent; no default grant or synthesized token exists. */
    interface BrokerConsent {
        BrokerConsentGrant request(String model);
    }

    static final class BrokerConsentGrant {
        public final String consentId;
        public final String vmSessionId;
        public final String modelId;

        public BrokerConsentGrant(String consentId, String vmSessionId, String modelId) {
            this.consentId = consentId;
            this.vmSessionId = vmSessionId;
            this.modelId = modelId;
        }
    }

    static final class InferenceResult {
        public final String text;
        public final int outputTokens;
        public final long startedAt;
        public final long finishedAt;
        public final String engine;

        public String text() { return text; }
        public int outputTokens() { return outputTokens; }
        public long startedAt() { return startedAt; }
        public long finishedAt() { return finishedAt; }
        public String engine() { return engine; }

        InferenceResult(String text, int outputTokens, long startedAt, long finishedAt) {
            this(text, outputTokens, startedAt, finishedAt, "llama.cpp");
        }

        InferenceResult(String text, int outputTokens, long startedAt, long finishedAt,
                        String engine) {
            this.text = text;
            this.outputTokens = outputTokens;
            this.startedAt = startedAt;
            this.finishedAt = finishedAt;
            this.engine = engine;
        }

    }

    /** A signer returns a signature and DID only; there is no private-key export method. */
    interface NonExportableSigner {
        String did();
        byte[] sign(byte[] canonicalReceipt);
    }

    /** The X25519 seal key is read at the bridge boundary and never stored as evidence. */
    interface SealKeyAccess { Object privateKey(); }

    interface ForegroundControl {
        void show();
        void hide();
        void cancelPolling();
    }

    static final class ConsentView {
        final String origin;
        final String topic;
        final String expiry;
        final String ticket;

        ConsentView(String origin, String topic, String expiry, String ticket) {
            this.origin = origin;
            this.topic = topic;
            this.expiry = expiry;
            this.ticket = ticket;
        }
    }
}

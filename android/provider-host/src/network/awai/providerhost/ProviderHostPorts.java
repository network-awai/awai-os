package network.awai.providerhost;

/** Closed native ports.  Their implementations are injected by the host; none lives here. */
final class ProviderHostPorts {
    private ProviderHostPorts() {}

    interface MailboxTransport {
        void subscribe(String origin, String topic, MessageCallback callback, int timeoutMillis);
        void post(String origin, String topic, byte[] sealedBody);
    }

    interface MessageCallback { void onMessage(String ciphertext); }

    interface LocalInference {
        InferenceResult infer(String prompt, int maxTokens, String model, String engine);
    }

    static final class InferenceResult {
        final String text;
        final int outputTokens;
        final long startedAt;
        final long finishedAt;

        InferenceResult(String text, int outputTokens, long startedAt, long finishedAt) {
            this.text = text;
            this.outputTokens = outputTokens;
            this.startedAt = startedAt;
            this.finishedAt = finishedAt;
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

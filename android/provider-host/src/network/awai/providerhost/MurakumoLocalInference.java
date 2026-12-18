package network.awai.providerhost;

import java.nio.charset.StandardCharsets;

/**
 * Device-local adapter for the existing Murakumo text inference boundary.
 *
 * The injected Boundary is deliberately narrow: it has no URL, host, socket, or remote-provider
 * argument. Its implementation is expected to bind to the existing device-local
 * {@code packages/awai-inference} contract (the native Murakumo Activity/broker boundary). This
 * class adds only the provider host's fixed input/output bounds and fixed engine check; it does
 * not add a network path or reimplement admission, prompt confirmation, or model loading.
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
        if (model == null || model.trim().length() == 0 || !"llama.cpp".equals(engine)) {
            throw new IllegalArgumentException("local-model-or-engine-refused");
        }
        ProviderHostPorts.InferenceResult result = boundary.generate(prompt, maxTokens, model, engine);
        if (result == null || result.text == null
                || result.text.getBytes(StandardCharsets.UTF_8).length > MAX_OUTPUT_BYTES
                || result.outputTokens < 0 || result.outputTokens > maxTokens
                || result.finishedAt < result.startedAt
                || !"llama.cpp".equals(result.engine)
                || !"llama.cpp".equals(engine)) {
            throw new IllegalStateException("local-inference-result");
        }
        return result;
    }
}

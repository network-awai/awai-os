package network.awai.inference.broker;

import java.util.List;

/**
 * Local-only transport interface between the Binder inference broker and the in-VM Vulkan
 * inference engine (e.g. in-VM Ollama OLLAMA_VULKAN=1 / ggml-vulkan worker).
 *
 * Implementations MUST communicate exclusively inside the guest VM (guest Unix domain socket or
 * private broker-owned loopback) and MUST NEVER fall back to host macOS or remote cloud endpoints.
 */
public interface InferenceRuntimeClient {
    /**
     * Returns the runtime backend descriptor (e.g. "in-vm-ollama-vulkan").
     */
    String getBackendName();

    /**
     * Optional hardware accelerator descriptor exposed to allowlisted callers
     * (e.g. "In-VM Vulkan (Apple M4 via Binder)"). Empty string when unspecified.
     */
    default String getAcceleratorLabel() {
        return "";
    }

    /**
     * Checks whether the in-VM runtime is reachable right now.
     */
    boolean isReachable();

    /**
     * Lists models currently registered in the in-VM runtime.
     */
    List<String> listModels() throws RuntimeUnavailableException;

    /**
     * Executes text generation for a policy-pinned model inside the guest VM.
     */
    GenerationResult generate(
            PinnedModel model,
            String prompt,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException;

    final class GenerationResult {
        private final String text;
        private final int promptTokens;
        private final int outputTokens;

        public GenerationResult(String text, int promptTokens, int outputTokens) {
            this.text = text == null ? "" : text;
            this.promptTokens = Math.max(0, promptTokens);
            this.outputTokens = Math.max(0, outputTokens);
        }

        public String getText() {
            return text;
        }

        public int getPromptTokens() {
            return promptTokens;
        }

        public int getOutputTokens() {
            return outputTokens;
        }
    }

    final class RuntimeUnavailableException extends Exception {
        private static final long serialVersionUID = 1L;

        public RuntimeUnavailableException(String message) {
            super(message);
        }

        public RuntimeUnavailableException(String message, Throwable cause) {
            super(message, cause);
        }
    }
}

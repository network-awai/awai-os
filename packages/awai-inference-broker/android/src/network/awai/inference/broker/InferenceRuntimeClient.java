package network.awai.inference.broker;

import java.util.Collections;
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
     * Lists models currently loaded in memory inside the in-VM runtime (/api/ps).
     */
    default List<String> listLoadedModels() throws RuntimeUnavailableException {
        return Collections.emptyList();
    }

    /**
     * Unloads a policy-pinned model from in-VM runtime memory (keep_alive: 0).
     */
    default boolean unloadModel(PinnedModel model) throws RuntimeUnavailableException {
        return true;
    }

    /**
     * Executes text generation for a policy-pinned model inside the guest VM.
     */
    GenerationResult generate(
            PinnedModel model,
            String prompt,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException;

    /**
     * Executes structured multi-turn chat generation when messages are provided, falling back to
     * single-turn prompt generation when messages is null or empty.
     */
    default GenerationResult generate(
            PinnedModel model,
            String prompt,
            List<InferenceRequest.ChatMessage> messages,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException {
        return generate(model, prompt, maxTokens, temperature, seed);
    }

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

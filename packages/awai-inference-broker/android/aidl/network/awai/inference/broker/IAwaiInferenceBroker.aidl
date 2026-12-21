package network.awai.inference.broker;

/**
 * Authenticated In-VM Binder Inference Broker AIDL contract (AWAI-4309 v0.2).
 *
 * Callers bind over Android Binder IPC guarded by signature-level permission
 * network.awai.permission.INFERENCE_BROKER. Callers (such as Murakumo and Itonami)
 * require zero INTERNET permission and zero WebView loopback CSP.
 *
 * All operations enforce OS-attested Binder.getCallingUid() + PackageManager signing
 * certificate SHA-256 + fixed operation/model allowlists + active VM session binding +
 * explicit user consent before invoking the in-VM Vulkan inference runtime.
 */
interface IAwaiInferenceBroker {
    /**
     * Lists policy-pinned models currently available in the in-VM Vulkan inference runtime.
     *
     * @param requestJson canonical awai.vm.inference.request.v1 JSON with operation="inference.models.list"
     * @return canonical awai.vm.inference.response.v1 JSON
     */
    String listModels(String requestJson);

    /**
     * Executes bounded text generation for a policy-pinned model inside the guest VM.
     *
     * @param requestJson canonical awai.vm.inference.request.v1 JSON with operation="inference.generate"
     * @return canonical awai.vm.inference.response.v1 JSON
     */
    String generate(String requestJson);

    /**
     * Returns non-sensitive readiness metadata (awai.vm.inference.status.v1) for allowlisted callers.
     * Never returns prompts, outputs, tokens, or live caller timing secrets.
     */
    /**
     * Lists policy-pinned models currently loaded in the in-VM runtime memory (/api/ps).
     *
     * @param requestJson canonical awai.vm.inference.request.v1 JSON with operation="inference.models.loaded"
     * @return canonical awai.vm.inference.response.v1 JSON
     */
    String getLoadedModels(String requestJson);

    /**
     * Unloads a policy-pinned model from in-VM runtime memory (keep_alive: 0) to reclaim RAM/VRAM.
     *
     * @param requestJson canonical awai.vm.inference.request.v1 JSON with operation="inference.model.unload"
     * @return canonical awai.vm.inference.response.v1 JSON
     */
    String unloadModel(String requestJson);

    String getBrokerStatus();
}

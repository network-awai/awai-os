package network.awai.inference.broker;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * Canonical Binder inference broker response (schema: awai.vm.inference.response.v1).
 *
 * toString() NEVER emits generated response text or tokens.
 */
public final class InferenceResponse {
    public static final String SCHEMA = "awai.vm.inference.response.v1";

    private final boolean ok;
    private final String requestId;
    private final String operation;
    private final String modelId;
    private final String runtimeBackend;
    private final List<String> models;
    private final String text;
    private final int promptTokens;
    private final int outputTokens;
    private final long durationMs;
    private final InferenceError error;

    private InferenceResponse(
            boolean ok,
            String requestId,
            String operation,
            String modelId,
            String runtimeBackend,
            List<String> models,
            String text,
            int promptTokens,
            int outputTokens,
            long durationMs,
            InferenceError error) {
        this.ok = ok;
        this.requestId = requestId == null ? "" : requestId;
        this.operation = operation == null ? "" : operation;
        this.modelId = modelId;
        this.runtimeBackend = runtimeBackend;
        this.models = models == null
                ? Collections.<String>emptyList()
                : Collections.unmodifiableList(new ArrayList<>(models));
        this.text = text;
        this.promptTokens = promptTokens;
        this.outputTokens = outputTokens;
        this.durationMs = durationMs;
        this.error = error;
    }

    public static InferenceResponse loadedModelsOk(
            String requestId,
            String runtimeBackend,
            List<String> models,
            long durationMs) {
        return new InferenceResponse(
                true,
                requestId,
                InferenceOperation.LOADED_MODELS_LIST.getWireName(),
                null,
                runtimeBackend,
                models,
                null,
                0,
                0,
                durationMs,
                null);
    }

    public static InferenceResponse unloadOk(
            String requestId,
            String modelId,
            String runtimeBackend,
            long durationMs) {
        return new InferenceResponse(
                true,
                requestId,
                InferenceOperation.MODEL_UNLOAD.getWireName(),
                modelId,
                runtimeBackend,
                null,
                null,
                0,
                0,
                durationMs,
                null);
    }

    public static InferenceResponse modelsListOk(
            String requestId,
            String runtimeBackend,
            List<String> models,
            long durationMs) {
        return new InferenceResponse(
                true,
                requestId,
                InferenceOperation.MODELS_LIST.getWireName(),
                null,
                runtimeBackend,
                models,
                null,
                0,
                0,
                durationMs,
                null);
    }

    public static InferenceResponse generateOk(
            String requestId,
            String modelId,
            String runtimeBackend,
            String text,
            int promptTokens,
            int outputTokens,
            long durationMs) {
        return new InferenceResponse(
                true,
                requestId,
                InferenceOperation.GENERATE.getWireName(),
                modelId,
                runtimeBackend,
                null,
                text,
                promptTokens,
                outputTokens,
                durationMs,
                null);
    }

    public static InferenceResponse failure(
            String requestId,
            String operation,
            InferenceErrorCode code,
            String detail,
            long durationMs) {
        return new InferenceResponse(
                false,
                requestId,
                operation,
                null,
                "in-vm-vulkan",
                null,
                null,
                0,
                0,
                durationMs,
                new InferenceError(code, detail));
    }

    public boolean isOk() {
        return ok;
    }

    public String getRequestId() {
        return requestId;
    }

    public String getOperation() {
        return operation;
    }

    public String getModelId() {
        return modelId;
    }

    public String getRuntimeBackend() {
        return runtimeBackend;
    }

    public List<String> getModels() {
        return models;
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

    public long getDurationMs() {
        return durationMs;
    }

    public InferenceError getError() {
        return error;
    }

    public String toJson() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("schema", SCHEMA);
        map.put("ok", ok);
        map.put("requestId", requestId);
        map.put("operation", operation);
        map.put("remote", false);
        map.put("runtimeBackend", runtimeBackend == null ? "in-vm-vulkan" : runtimeBackend);
        map.put("durationMs", durationMs);
        if (ok) {
            if (InferenceOperation.MODELS_LIST.getWireName().equals(operation)
                    || InferenceOperation.LOADED_MODELS_LIST.getWireName().equals(operation)) {
                map.put("models", models);
            } else if (InferenceOperation.MODEL_UNLOAD.getWireName().equals(operation)) {
                map.put("modelId", modelId);
                map.put("unloaded", Boolean.TRUE);
            } else {
                map.put("modelId", modelId);
                map.put("text", text == null ? "" : text);
                map.put("promptTokens", promptTokens);
                map.put("outputTokens", outputTokens);
            }
        } else if (error != null) {
            Map<String, Object> errMap = new LinkedHashMap<>();
            errMap.put("code", error.getCode().name());
            errMap.put("detail", error.getDetail());
            map.put("error", errMap);
        }
        return BrokerJson.stringify(map);
    }

    @Override
    public String toString() {
        return "InferenceResponse{ok=" + ok + ", requestId='" + requestId + "', operation='"
                + operation + "', modelId='" + modelId + "', outputTokens=" + outputTokens
                + ", error=" + (error == null ? "none" : error.getCode()) + "}";
    }
}

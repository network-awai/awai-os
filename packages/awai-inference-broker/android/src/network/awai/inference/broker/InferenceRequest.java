package network.awai.inference.broker;

import java.nio.charset.StandardCharsets;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashSet;
import java.util.LinkedHashMap;
import java.util.Map;
import java.util.Set;
import java.util.regex.Pattern;

/**
 * Canonical Binder inference broker request (schema: awai.vm.inference.request.v1).
 *
 * Security invariants:
 * - Strictly allowlists top-level JSON keys; rejects arbitrary URLs, hosts, ports, endpoints,
 *   model paths, or discovery metadata paths (e.g. /data/local/tmp/awai-host-inference.json).
 * - toString() never reveals prompt contents or consent token material.
 */
public final class InferenceRequest {
    public static final String SCHEMA = "awai.vm.inference.request.v1";

    private static final Pattern UUID_PATTERN =
            Pattern.compile("^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$");
    private static final Pattern SAFE_ID_PATTERN =
            Pattern.compile("^[A-Za-z0-9._:-]{1,96}$");

    private static final Set<String> ALLOWED_KEYS = Collections.unmodifiableSet(new HashSet<>(Arrays.asList(
            "schema",
            "requestId",
            "operation",
            "declaredPackage",
            "vmSessionId",
            "consentId",
            "modelId",
            "prompt",
            "maxTokens",
            "temperature",
            "seed"
    )));

    private final String requestId;
    private final String operationWire;
    private final String declaredPackage;
    private final String vmSessionId;
    private final String consentId;
    private final String modelId;
    private final String prompt;
    private final int maxTokens;
    private final double temperature;
    private final Integer seed;

    public InferenceRequest(
            String requestId,
            String operationWire,
            String declaredPackage,
            String vmSessionId,
            String consentId,
            String modelId,
            String prompt,
            int maxTokens,
            double temperature,
            Integer seed) {
        this.requestId = requestId;
        this.operationWire = operationWire;
        this.declaredPackage = declaredPackage;
        this.vmSessionId = vmSessionId;
        this.consentId = consentId;
        this.modelId = modelId;
        this.prompt = prompt;
        this.maxTokens = maxTokens;
        this.temperature = temperature;
        this.seed = seed;
    }

    public String getRequestId() {
        return requestId;
    }

    public String getOperationWire() {
        return operationWire;
    }

    public String getDeclaredPackage() {
        return declaredPackage;
    }

    public String getVmSessionId() {
        return vmSessionId;
    }

    public String getConsentId() {
        return consentId;
    }

    public String getModelId() {
        return modelId;
    }

    public String getPrompt() {
        return prompt;
    }

    public int getMaxTokens() {
        return maxTokens;
    }

    public double getTemperature() {
        return temperature;
    }

    public Integer getSeed() {
        return seed;
    }

    public String toJson() {
        Map<String, Object> map = new LinkedHashMap<>();
        map.put("schema", SCHEMA);
        map.put("requestId", requestId);
        map.put("operation", operationWire);
        if (declaredPackage != null) {
            map.put("declaredPackage", declaredPackage);
        }
        map.put("vmSessionId", vmSessionId);
        map.put("consentId", consentId);
        if (modelId != null) {
            map.put("modelId", modelId);
        }
        if (prompt != null) {
            map.put("prompt", prompt);
        }
        if (maxTokens > 0) {
            map.put("maxTokens", maxTokens);
        }
        map.put("temperature", temperature);
        if (seed != null) {
            map.put("seed", seed);
        }
        return BrokerJson.stringify(map);
    }

    /**
     * Parses a canonical JSON request and fails closed on unknown keys, URL/discovery injection,
     * or malformed structure.
     */
    public static InferenceRequest parseJson(String rawJson) {
        Map<String, Object> obj = BrokerJson.parseObject(rawJson);
        for (String key : obj.keySet()) {
            if (!ALLOWED_KEYS.contains(key)) {
                throw new IllegalArgumentException("unrecognized request field: " + key);
            }
        }
        String schema = requireString(obj, "schema");
        if (!SCHEMA.equals(schema)) {
            throw new IllegalArgumentException("unsupported schema");
        }
        String requestId = requireString(obj, "requestId");
        String operation = requireString(obj, "operation");
        String declaredPackage = optionalString(obj, "declaredPackage");
        String vmSessionId = optionalString(obj, "vmSessionId");
        String consentId = optionalString(obj, "consentId");
        String modelId = optionalString(obj, "modelId");
        String prompt = optionalString(obj, "prompt");

        int maxTokens = 0;
        if (obj.containsKey("maxTokens") && obj.get("maxTokens") != null) {
            Object rawMax = obj.get("maxTokens");
            if (!(rawMax instanceof Long)) {
                throw new IllegalArgumentException("maxTokens must be integer");
            }
            long v = (Long) rawMax;
            if (v < Integer.MIN_VALUE || v > Integer.MAX_VALUE) {
                throw new IllegalArgumentException("maxTokens out of range");
            }
            maxTokens = (int) v;
        }

        double temperature = 0.0;
        if (obj.containsKey("temperature") && obj.get("temperature") != null) {
            Object rawTemp = obj.get("temperature");
            if (!(rawTemp instanceof Number)) {
                throw new IllegalArgumentException("temperature must be numeric");
            }
            temperature = ((Number) rawTemp).doubleValue();
        }

        Integer seed = null;
        if (obj.containsKey("seed") && obj.get("seed") != null) {
            Object rawSeed = obj.get("seed");
            if (!(rawSeed instanceof Long)) {
                throw new IllegalArgumentException("seed must be integer");
            }
            long sv = (Long) rawSeed;
            if (sv < Integer.MIN_VALUE || sv > Integer.MAX_VALUE) {
                throw new IllegalArgumentException("seed out of range");
            }
            seed = (int) sv;
        }

        return new InferenceRequest(
                requestId,
                operation,
                declaredPackage,
                vmSessionId,
                consentId,
                modelId,
                prompt,
                maxTokens,
                temperature,
                seed);
    }

    public static boolean isValidRequestId(String id) {
        return id != null && UUID_PATTERN.matcher(id).matches();
    }

    public static boolean containsForbiddenUrlOrPath(String value) {
        if (value == null) {
            return false;
        }
        String lower = value.toLowerCase();
        return lower.contains("://")
                || lower.contains("..")
                || lower.contains("/data/local/tmp")
                || lower.contains("awai-host-inference")
                || lower.contains("127.0.0.1")
                || lower.contains("localhost")
                || value.indexOf('/') >= 0
                || value.indexOf('\\') >= 0;
    }

    public static boolean isSafeTokenId(String value) {
        return value != null
                && SAFE_ID_PATTERN.matcher(value).matches()
                && !containsForbiddenUrlOrPath(value);
    }

    public int promptUtf8Length() {
        return prompt == null ? 0 : prompt.getBytes(StandardCharsets.UTF_8).length;
    }

    private static String requireString(Map<String, Object> map, String key) {
        Object val = map.get(key);
        if (!(val instanceof String) || ((String) val).isEmpty()) {
            throw new IllegalArgumentException("missing or non-string field: " + key);
        }
        return (String) val;
    }

    private static String optionalString(Map<String, Object> map, String key) {
        Object val = map.get(key);
        if (val == null) {
            return null;
        }
        if (!(val instanceof String)) {
            throw new IllegalArgumentException("non-string field: " + key);
        }
        return (String) val;
    }

    @Override
    public String toString() {
        return "InferenceRequest{requestId='" + requestId + "', operation='" + operationWire
                + "', modelId='" + modelId + "', maxTokens=" + maxTokens
                + ", promptBytes=" + promptUtf8Length() + "}";
    }
}

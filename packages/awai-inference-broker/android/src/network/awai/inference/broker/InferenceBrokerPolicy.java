package network.awai.inference.broker;

import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Immutable fail-closed policy governing caller allowlist (package + signing cert SHA-256),
 * pinned model allowlist, operation allowlist, and bounded token/prompt limits.
 */
public final class InferenceBrokerPolicy {
    public static final int DEFAULT_MAX_PROMPT_BYTES = 8192;
    public static final int DEFAULT_MAX_OUTPUT_TOKENS = 512;

    private final Map<String, Set<String>> allowedCallerCertsByPackage;
    private final Map<String, PinnedModel> pinnedModelsById;
    private final int maxPromptBytes;
    private final int maxOutputTokens;

    private InferenceBrokerPolicy(
            Map<String, Set<String>> allowedCallerCertsByPackage,
            Map<String, PinnedModel> pinnedModelsById,
            int maxPromptBytes,
            int maxOutputTokens) {
        this.allowedCallerCertsByPackage = Collections.unmodifiableMap(allowedCallerCertsByPackage);
        this.pinnedModelsById = Collections.unmodifiableMap(pinnedModelsById);
        this.maxPromptBytes = maxPromptBytes;
        this.maxOutputTokens = maxOutputTokens;
    }

    public boolean isAuthorizedCaller(CallerIdentity identity) {
        if (identity == null) {
            return false;
        }
        Set<String> allowedCerts = allowedCallerCertsByPackage.get(identity.getPackageName());
        if (allowedCerts == null || allowedCerts.isEmpty()) {
            return false;
        }
        return allowedCerts.contains(identity.getSigningCertSha256());
    }

    public PinnedModel findPinnedModel(String modelId) {
        if (modelId == null || modelId.isEmpty()) {
            return null;
        }
        return pinnedModelsById.get(modelId);
    }

    public Set<String> getAllowedModelIds() {
        return Collections.unmodifiableSet(pinnedModelsById.keySet());
    }

    public int getMaxPromptBytes() {
        return maxPromptBytes;
    }

    public int getMaxOutputTokens() {
        return maxOutputTokens;
    }

    public static Builder builder() {
        return new Builder();
    }

    public static final class Builder {
        private final Map<String, Set<String>> callers = new HashMap<>();
        private final Map<String, PinnedModel> models = new HashMap<>();
        private int maxPromptBytes = DEFAULT_MAX_PROMPT_BYTES;
        private int maxOutputTokens = DEFAULT_MAX_OUTPUT_TOKENS;

        public Builder allowCaller(String packageName, String signingCertSha256) {
            if (packageName == null || packageName.trim().isEmpty()) {
                throw new IllegalArgumentException("packageName must not be empty");
            }
            if ("*".equals(packageName.trim())) {
                throw new IllegalArgumentException("wildcard caller allowlist is forbidden");
            }
            String cert = signingCertSha256 == null ? "" : signingCertSha256.trim().toLowerCase(Locale.ROOT);
            if (!CallerIdentity.isSha256Hex(cert)) {
                throw new IllegalArgumentException("signingCertSha256 must be 64 hex chars");
            }
            callers.computeIfAbsent(packageName.trim(), k -> new HashSet<String>()).add(cert);
            return this;
        }

        /**
         * Applies a validated SignerPinConfig to this policy builder. When the config is fail-closed
         * (e.g. RELEASE profile with missing/invalid/dev-QA pin), adds ZERO callers.
         */
        public Builder allowSigners(SignerPinConfig pinConfig) {
            if (pinConfig == null || pinConfig.isFailClosed()) {
                return this;
            }
            for (Map.Entry<String, Set<String>> entry : pinConfig.getAllowedCallerPins().entrySet()) {
                for (String cert : entry.getValue()) {
                    allowCaller(entry.getKey(), cert);
                }
            }
            return this;
        }

        public Builder allowModel(PinnedModel model) {
            if (model == null) {
                throw new IllegalArgumentException("model must not be null");
            }
            models.put(model.getModelId(), model);
            return this;
        }

        public Builder maxPromptBytes(int bytes) {
            if (bytes < 1 || bytes > 65536) {
                throw new IllegalArgumentException("maxPromptBytes out of range");
            }
            this.maxPromptBytes = bytes;
            return this;
        }

        public Builder maxOutputTokens(int tokens) {
            if (tokens < 1 || tokens > 4096) {
                throw new IllegalArgumentException("maxOutputTokens out of range");
            }
            this.maxOutputTokens = tokens;
            return this;
        }

        public InferenceBrokerPolicy build() {
            Map<String, Set<String>> frozenCallers = new HashMap<>();
            for (Map.Entry<String, Set<String>> e : callers.entrySet()) {
                frozenCallers.put(e.getKey(), Collections.unmodifiableSet(new HashSet<>(e.getValue())));
            }
            return new InferenceBrokerPolicy(
                    frozenCallers,
                    new HashMap<>(models),
                    maxPromptBytes,
                    maxOutputTokens);
        }
    }
}

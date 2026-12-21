package network.awai.inference.broker;

import java.util.Locale;
import java.util.Objects;

/**
 * Immutable allowlisted model entry pinned by ID and expected GGUF/blob SHA-256 digest.
 */
public final class PinnedModel {
    private final String modelId;
    private final String runtimeModelName;
    private final String expectedSha256;
    private final int maxTokensCeiling;

    public PinnedModel(
            String modelId,
            String runtimeModelName,
            String expectedSha256,
            int maxTokensCeiling) {
        this.modelId = requireSafeIdentifier(modelId, "modelId");
        this.runtimeModelName = requireSafeIdentifier(runtimeModelName, "runtimeModelName");
        this.expectedSha256 = Objects.requireNonNull(expectedSha256, "expectedSha256")
                .trim()
                .toLowerCase(Locale.ROOT);
        if (!CallerIdentity.isSha256Hex(this.expectedSha256)) {
            throw new IllegalArgumentException("expectedSha256 must be 64 lowercase hex chars");
        }
        if (maxTokensCeiling < 1 || maxTokensCeiling > 4096) {
            throw new IllegalArgumentException("maxTokensCeiling out of range: " + maxTokensCeiling);
        }
        this.maxTokensCeiling = maxTokensCeiling;
    }

    public String getModelId() {
        return modelId;
    }

    public String getRuntimeModelName() {
        return runtimeModelName;
    }

    public String getExpectedSha256() {
        return expectedSha256;
    }

    public int getMaxTokensCeiling() {
        return maxTokensCeiling;
    }

    static String requireSafeIdentifier(String value, String fieldName) {
        if (value == null || value.isEmpty() || value.length() > 96) {
            throw new IllegalArgumentException("invalid " + fieldName);
        }
        if (value.contains("..") || value.contains("/") || value.contains("\\") || value.contains("://")) {
            throw new IllegalArgumentException("unsafe " + fieldName);
        }
        for (int i = 0; i < value.length(); i++) {
            char c = value.charAt(i);
            boolean ok = (c >= 'a' && c <= 'z')
                    || (c >= 'A' && c <= 'Z')
                    || (c >= '0' && c <= '9')
                    || c == '-' || c == '_' || c == '.' || c == ':';
            if (!ok) {
                throw new IllegalArgumentException("invalid character in " + fieldName);
            }
        }
        return value;
    }
}

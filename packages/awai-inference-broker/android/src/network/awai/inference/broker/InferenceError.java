package network.awai.inference.broker;

import java.util.Objects;

/**
 * Sanitized fail-closed error returned by the inference broker.
 *
 * Never carries prompt text, model output, tokens, credentials, or caller-supplied URLs.
 */
public final class InferenceError {
    private final InferenceErrorCode code;
    private final String detail;

    public InferenceError(InferenceErrorCode code, String detail) {
        this.code = Objects.requireNonNull(code, "code");
        this.detail = sanitize(detail);
    }

    public InferenceErrorCode getCode() {
        return code;
    }

    public String getDetail() {
        return detail;
    }

    private static String sanitize(String raw) {
        if (raw == null || raw.isEmpty()) {
            return "";
        }
        String clean = raw.replace('\r', ' ').replace('\n', ' ').trim();
        return clean.length() > 160 ? clean.substring(0, 160) : clean;
    }

    @Override
    public String toString() {
        return "InferenceError{code=" + code + ", detail='" + detail + "'}";
    }
}

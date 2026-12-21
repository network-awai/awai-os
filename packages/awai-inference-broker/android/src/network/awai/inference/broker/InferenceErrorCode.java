package network.awai.inference.broker;

/**
 * Fail-closed error codes for the Awai in-VM Binder inference broker (AWAI-4309 v0.2).
 *
 * Every refusal terminates before invoking the in-VM inference runtime and never falls back to
 * external/cloud endpoints.
 */
public enum InferenceErrorCode {
    UNAUTHORIZED_CALLER,
    CONSENT_REQUIRED,
    SESSION_EXPIRED,
    MODEL_NOT_ALLOWED,
    INVALID_REQUEST,
    RUNTIME_UNAVAILABLE
}

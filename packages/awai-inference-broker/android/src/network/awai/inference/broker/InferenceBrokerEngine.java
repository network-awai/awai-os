package network.awai.inference.broker;

import java.util.ArrayList;
import java.util.Collections;
import java.util.List;
import java.util.Objects;

/**
 * Core fail-closed enforcement engine for the Awai In-VM Binder Inference Broker (AWAI-4309 v0.2).
 *
 * Enforcement order (every refusal returns before touching InferenceRuntimeClient -> 0 backend
 * executions on any policy/auth/session/consent/input failure):
 *   1. OS-attested caller identity (callingUid + package + signing certificate SHA-256 allowlist)
 *   2. Canonical request schema, fixed operation allowlist, and URL/path/discovery injection rejection
 *   3. Active, non-expired VM session binding
 *   4. Pinned model allowlist (for inference.generate)
 *   5. Explicit, non-revoked, non-expired user consent bound to (caller, operation, model, session)
 *   6. Local in-VM Vulkan runtime invocation (fail-closed RUNTIME_UNAVAILABLE; zero cloud fallback)
 *
 * Audit logging strictly redacts prompts, outputs, tokens, and consent IDs.
 */
public final class InferenceBrokerEngine {
    public interface Clock {
        long nowEpochMs();
    }

    private final InferenceBrokerPolicy policy;
    private final CallerVerifier callerVerifier;
    private final VmSessionVerifier sessionVerifier;
    private final ConsentStore consentStore;
    private final InferenceRuntimeClient runtimeClient;
    private final AuditLogger auditLogger;
    private final Clock clock;

    public InferenceBrokerEngine(
            InferenceBrokerPolicy policy,
            CallerVerifier callerVerifier,
            VmSessionVerifier sessionVerifier,
            ConsentStore consentStore,
            InferenceRuntimeClient runtimeClient,
            AuditLogger auditLogger,
            Clock clock) {
        this.policy = Objects.requireNonNull(policy, "policy");
        this.callerVerifier = Objects.requireNonNull(callerVerifier, "callerVerifier");
        this.sessionVerifier = Objects.requireNonNull(sessionVerifier, "sessionVerifier");
        this.consentStore = Objects.requireNonNull(consentStore, "consentStore");
        this.runtimeClient = Objects.requireNonNull(runtimeClient, "runtimeClient");
        this.auditLogger = Objects.requireNonNull(auditLogger, "auditLogger");
        this.clock = Objects.requireNonNull(clock, "clock");
    }

    /**
     * Processes a raw JSON Binder request with kernel-attested callingUid and expected operation.
     */
    public InferenceResponse handleJsonRequest(
            int callingUid,
            InferenceOperation expectedOperation,
            String rawRequestJson) {
        long startMs = clock.nowEpochMs();
        String expectedOpWire = expectedOperation == null ? "" : expectedOperation.getWireName();

        // Pre-parse declaredPackage hint if JSON is well-formed; never trust it without UID check.
        InferenceRequest request;
        try {
            request = InferenceRequest.parseJson(rawRequestJson);
        } catch (RuntimeException parseErr) {
            // Even on malformed input, check caller first so unauthorized probes cannot probe schema.
            CallerIdentity identity = callerVerifier.verifyCallingUid(callingUid, null);
            if (!policy.isAuthorizedCaller(identity)) {
                return deny(startMs, "", expectedOpWire, callingUid, null, null,
                        InferenceErrorCode.UNAUTHORIZED_CALLER, "caller uid or signature not allowed");
            }
            return deny(startMs, "", expectedOpWire, callingUid, identity.getPackageName(), null,
                    InferenceErrorCode.INVALID_REQUEST, "malformed or unallowed request fields");
        }

        return handleRequest(callingUid, expectedOperation, request, startMs);
    }

    public InferenceResponse handleRequest(
            int callingUid,
            InferenceOperation expectedOperation,
            InferenceRequest request) {
        return handleRequest(callingUid, expectedOperation, request, clock.nowEpochMs());
    }

    private InferenceResponse handleRequest(
            int callingUid,
            InferenceOperation expectedOperation,
            InferenceRequest request,
            long startMs) {
        String reqId = request != null && InferenceRequest.isValidRequestId(request.getRequestId())
                ? request.getRequestId()
                : "";
        String opWire = request != null && request.getOperationWire() != null
                ? request.getOperationWire()
                : (expectedOperation == null ? "" : expectedOperation.getWireName());

        // 1. OS-attested caller verification (UID -> PackageManager package + signing cert SHA-256).
        String declaredPkg = request == null ? null : request.getDeclaredPackage();
        CallerIdentity caller = callerVerifier.verifyCallingUid(callingUid, declaredPkg);
        if (!policy.isAuthorizedCaller(caller)) {
            return deny(startMs, reqId, opWire, callingUid, null, null,
                    InferenceErrorCode.UNAUTHORIZED_CALLER, "caller uid, package, or signing certificate rejected");
        }
        if (declaredPkg != null && !declaredPkg.equals(caller.getPackageName())) {
            return deny(startMs, reqId, opWire, callingUid, caller.getPackageName(), null,
                    InferenceErrorCode.UNAUTHORIZED_CALLER, "declared package does not match attested uid");
        }

        // 2. Request & fixed operation validation (reject arbitrary URLs / discovery paths / traversal).
        if (request == null || !InferenceRequest.isValidRequestId(request.getRequestId())) {
            return deny(startMs, reqId, opWire, callingUid, caller.getPackageName(), null,
                    InferenceErrorCode.INVALID_REQUEST, "invalid requestId");
        }
        InferenceOperation parsedOp = InferenceOperation.fromWireName(request.getOperationWire());
        if (parsedOp == null || (expectedOperation != null && parsedOp != expectedOperation)) {
            return deny(startMs, reqId, opWire, callingUid, caller.getPackageName(), null,
                    InferenceErrorCode.INVALID_REQUEST, "operation not in fixed allowlist");
        }
        if (InferenceRequest.containsForbiddenUrlOrPath(request.getVmSessionId())
                || InferenceRequest.containsForbiddenUrlOrPath(request.getConsentId())
                || InferenceRequest.containsForbiddenUrlOrPath(request.getDeclaredPackage())) {
            return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(), null,
                    InferenceErrorCode.INVALID_REQUEST, "forbidden url or discovery path in request");
        }

        // 3. Active VM session binding & expiry check.
        long nowMs = clock.nowEpochMs();
        if (!InferenceRequest.isSafeTokenId(request.getVmSessionId())
                || !sessionVerifier.isSessionValid(request.getVmSessionId(), nowMs)) {
            return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(), null,
                    InferenceErrorCode.SESSION_EXPIRED, "vm session missing, mismatched, or expired");
        }

        // 4. Pinned model allowlist & parameter bounds check (for generate).
        PinnedModel pinnedModel = null;
        int boundedMaxTokens = 0;
        if (parsedOp == InferenceOperation.GENERATE) {
            String requestedModel = request.getModelId();
            if (requestedModel == null || requestedModel.isEmpty()
                    || InferenceRequest.containsForbiddenUrlOrPath(requestedModel)) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(), null,
                        InferenceErrorCode.MODEL_NOT_ALLOWED, "model id rejected");
            }
            pinnedModel = policy.findPinnedModel(requestedModel);
            if (pinnedModel == null) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(), null,
                        InferenceErrorCode.MODEL_NOT_ALLOWED, "model not in pinned allowlist");
            }
            String prompt = request.getPrompt();
            if (prompt == null || prompt.trim().isEmpty()) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                        pinnedModel.getModelId(), InferenceErrorCode.INVALID_REQUEST, "prompt must not be blank");
            }
            if (request.promptUtf8Length() > policy.getMaxPromptBytes()) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                        pinnedModel.getModelId(), InferenceErrorCode.INVALID_REQUEST, "prompt exceeds byte limit");
            }
            int tokenCeiling = Math.min(policy.getMaxOutputTokens(), pinnedModel.getMaxTokensCeiling());
            if (request.getMaxTokens() < 1 || request.getMaxTokens() > tokenCeiling) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                        pinnedModel.getModelId(), InferenceErrorCode.INVALID_REQUEST, "maxTokens out of allowed range");
            }
            if (Double.isNaN(request.getTemperature()) || Double.isInfinite(request.getTemperature())
                    || request.getTemperature() < 0.0 || request.getTemperature() > 2.0) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                        pinnedModel.getModelId(), InferenceErrorCode.INVALID_REQUEST, "temperature out of range");
            }
            boundedMaxTokens = request.getMaxTokens();
        }

        // 5. Explicit user consent check bound to (caller, operation, model, vmSessionId).
        String modelIdForConsent = pinnedModel == null ? "" : pinnedModel.getModelId();
        if (!InferenceRequest.isSafeTokenId(request.getConsentId())
                || !consentStore.verifyConsent(
                        request.getConsentId(),
                        caller.getPackageName(),
                        parsedOp,
                        modelIdForConsent,
                        request.getVmSessionId(),
                        nowMs)) {
            return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                    pinnedModel == null ? null : pinnedModel.getModelId(),
                    InferenceErrorCode.CONSENT_REQUIRED, "explicit active consent required");
        }

        // 6. Execute strictly against local in-VM Vulkan runtime (never fall back to cloud).
        try {
            if (parsedOp == InferenceOperation.MODELS_LIST) {
                List<String> runtimeModels = runtimeClient.listModels();
                List<String> intersected = new ArrayList<>();
                for (String allowedId : policy.getAllowedModelIds()) {
                    PinnedModel pm = policy.findPinnedModel(allowedId);
                    if (pm != null && runtimeHasModel(runtimeModels, pm.getRuntimeModelName())) {
                        intersected.add(pm.getModelId());
                    }
                }
                Collections.sort(intersected);
                long duration = Math.max(0L, clock.nowEpochMs() - startMs);
                auditLogger.recordDecision(
                        clock.nowEpochMs(), reqId, parsedOp.getWireName(),
                        callingUid, caller.getPackageName(), null, "OK", duration);
                return InferenceResponse.modelsListOk(reqId, runtimeClient.getBackendName(), intersected, duration);
            }

            InferenceRuntimeClient.GenerationResult result = runtimeClient.generate(
                    pinnedModel,
                    request.getPrompt(),
                    boundedMaxTokens,
                    request.getTemperature(),
                    request.getSeed());
            long duration = Math.max(0L, clock.nowEpochMs() - startMs);
            auditLogger.recordDecision(
                    clock.nowEpochMs(), reqId, parsedOp.getWireName(),
                    callingUid, caller.getPackageName(), pinnedModel.getModelId(), "OK", duration);
            return InferenceResponse.generateOk(
                    reqId,
                    pinnedModel.getModelId(),
                    runtimeClient.getBackendName(),
                    result.getText(),
                    result.getPromptTokens(),
                    result.getOutputTokens(),
                    duration);
        } catch (InferenceRuntimeClient.RuntimeUnavailableException e) {
            return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                    pinnedModel == null ? null : pinnedModel.getModelId(),
                    InferenceErrorCode.RUNTIME_UNAVAILABLE, "in-vm vulkan inference runtime unavailable");
        }
    }

    /**
     * Returns non-sensitive broker readiness metadata for an OS-attested allowlisted caller.
     */
    public String getBrokerStatusJson(int callingUid) {
        CallerIdentity caller = callerVerifier.verifyCallingUid(callingUid, null);
        if (!policy.isAuthorizedCaller(caller)) {
            return InferenceResponse.failure(
                    "", "broker.status", InferenceErrorCode.UNAUTHORIZED_CALLER,
                    "caller not allowed", 0L).toJson();
        }
        List<String> allowedModels = new ArrayList<>(policy.getAllowedModelIds());
        Collections.sort(allowedModels);
        java.util.Map<String, Object> status = new java.util.LinkedHashMap<>();
        status.put("schema", "awai.vm.inference.status.v1");
        status.put("ok", Boolean.TRUE);
        status.put("remote", Boolean.FALSE);
        status.put("transport", "android-binder");
        status.put("runtimeBackend", runtimeClient.getBackendName());
        status.put("accelerator", runtimeClient.getAcceleratorLabel() == null ? "" : runtimeClient.getAcceleratorLabel());
        status.put("runtimeReachable", runtimeClient.isReachable());
        status.put("vmInstanceId", sessionVerifier.getVmInstanceId());
        status.put("allowedModels", allowedModels);
        return BrokerJson.stringify(status);
    }

    private static boolean runtimeHasModel(List<String> runtimeModels, String runtimeModelName) {
        if (runtimeModels == null) {
            return false;
        }
        String withLatest = runtimeModelName.contains(":") ? runtimeModelName : runtimeModelName + ":latest";
        for (String m : runtimeModels) {
            if (runtimeModelName.equals(m) || withLatest.equals(m)) {
                return true;
            }
        }
        return false;
    }

    private InferenceResponse deny(
            long startMs,
            String requestId,
            String operation,
            int callingUid,
            String callerPackage,
            String modelId,
            InferenceErrorCode code,
            String detail) {
        long duration = Math.max(0L, clock.nowEpochMs() - startMs);
        auditLogger.recordDecision(
                clock.nowEpochMs(), requestId, operation, callingUid, callerPackage, modelId,
                code.name(), duration);
        return InferenceResponse.failure(requestId, operation, code, detail, duration);
    }
}

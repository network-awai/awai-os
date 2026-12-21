package network.awai.inference.broker;

import java.security.SecureRandom;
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
    private final SecureRandom random = new SecureRandom();

    /**
     * Result of an explicit broker-UI per-operation consent grant.
     * toString() never reveals consentId token material.
     */
    public static final class ConsentGrant {
        private final boolean ok;
        private final InferenceErrorCode errorCode;
        private final String consentId;
        private final String vmSessionId;
        private final String modelId;

        private ConsentGrant(
                boolean ok,
                InferenceErrorCode errorCode,
                String consentId,
                String vmSessionId,
                String modelId) {
            this.ok = ok;
            this.errorCode = errorCode;
            this.consentId = consentId;
            this.vmSessionId = vmSessionId;
            this.modelId = modelId;
        }

        public static ConsentGrant granted(String consentId, String vmSessionId, String modelId) {
            return new ConsentGrant(true, null, consentId, vmSessionId, modelId);
        }

        public static ConsentGrant denied(InferenceErrorCode errorCode) {
            return new ConsentGrant(false, Objects.requireNonNull(errorCode, "errorCode"), "", "", "");
        }

        public boolean isOk() {
            return ok;
        }

        public InferenceErrorCode getErrorCode() {
            return errorCode;
        }

        public String getConsentId() {
            return consentId;
        }

        public String getVmSessionId() {
            return vmSessionId;
        }

        public String getModelId() {
            return modelId;
        }

        @Override
        public String toString() {
            return "ConsentGrant{ok=" + ok + ", errorCode=" + errorCode + ", modelId='" + modelId + "'}";
        }
    }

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

        // 1. Always authenticate OS-attested callingUid + package + current signer pin BEFORE
        // parsing any untrusted request JSON, issuing consent, listing models, or running inference.
        CallerIdentity preAuthIdentity = callerVerifier.verifyCallingUid(callingUid, null);
        if (!policy.isAuthorizedCaller(preAuthIdentity)) {
            return deny(startMs, "", expectedOpWire, callingUid, null, null,
                    InferenceErrorCode.UNAUTHORIZED_CALLER, "caller uid, package, or signing certificate rejected");
        }

        InferenceRequest request;
        try {
            request = InferenceRequest.parseJson(rawRequestJson);
        } catch (RuntimeException parseErr) {
            return deny(startMs, "", expectedOpWire, callingUid, preAuthIdentity.getPackageName(), null,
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

        // 4. Pinned model allowlist & parameter bounds check (for generate and model unload).
        PinnedModel pinnedModel = null;
        int boundedMaxTokens = 0;
        if (parsedOp == InferenceOperation.GENERATE || parsedOp == InferenceOperation.MODEL_UNLOAD) {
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
        }
        if (parsedOp == InferenceOperation.GENERATE) {
            if (!request.hasInputContent()) {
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
                List<String> intersected = intersectPolicyModels(runtimeClient.listModels());
                long duration = Math.max(0L, clock.nowEpochMs() - startMs);
                auditLogger.recordDecision(
                        clock.nowEpochMs(), reqId, parsedOp.getWireName(),
                        callingUid, caller.getPackageName(), null, "OK", duration);
                return InferenceResponse.modelsListOk(reqId, runtimeClient.getBackendName(), intersected, duration);
            }

            if (parsedOp == InferenceOperation.LOADED_MODELS_LIST) {
                List<String> loaded = intersectPolicyModels(runtimeClient.listLoadedModels());
                long duration = Math.max(0L, clock.nowEpochMs() - startMs);
                auditLogger.recordDecision(
                        clock.nowEpochMs(), reqId, parsedOp.getWireName(),
                        callingUid, caller.getPackageName(), null, "OK", duration);
                return InferenceResponse.loadedModelsOk(reqId, runtimeClient.getBackendName(), loaded, duration);
            }

            if (parsedOp == InferenceOperation.MODEL_UNLOAD) {
                runtimeClient.unloadModel(pinnedModel);
                long duration = Math.max(0L, clock.nowEpochMs() - startMs);
                auditLogger.recordDecision(
                        clock.nowEpochMs(), reqId, parsedOp.getWireName(),
                        callingUid, caller.getPackageName(), pinnedModel.getModelId(), "OK", duration);
                return InferenceResponse.unloadOk(
                        reqId, pinnedModel.getModelId(), runtimeClient.getBackendName(), duration);
            }

            // Verify pinned model is actually installed in the in-VM runtime before generating (AWAI-4361 item 3).
            List<String> runtimeModels = runtimeClient.listModels();
            if (!runtimeHasModel(runtimeModels, pinnedModel.getRuntimeModelName())) {
                return deny(startMs, reqId, parsedOp.getWireName(), callingUid, caller.getPackageName(),
                        pinnedModel.getModelId(), InferenceErrorCode.MODEL_NOT_ALLOWED,
                        "pinned model not installed in runtime");
            }

            InferenceRuntimeClient.GenerationResult result = runtimeClient.generate(
                    pinnedModel,
                    request.getPrompt(),
                    request.getMessages(),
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
        boolean reachable = runtimeClient.isReachable();
        List<String> allowedModels = Collections.emptyList();
        List<String> loadedModels = Collections.emptyList();
        if (reachable) {
            try {
                allowedModels = intersectPolicyModels(runtimeClient.listModels());
                loadedModels = intersectPolicyModels(runtimeClient.listLoadedModels());
            } catch (InferenceRuntimeClient.RuntimeUnavailableException e) {
                reachable = false;
                allowedModels = Collections.emptyList();
                loadedModels = Collections.emptyList();
            }
        }
        long nowMs = clock.nowEpochMs();
        String activeSessionId = sessionVerifier.getActiveSessionId(nowMs);
        java.util.Map<String, Object> status = new java.util.LinkedHashMap<>();
        status.put("schema", "awai.vm.inference.status.v1");
        status.put("ok", Boolean.TRUE);
        status.put("remote", Boolean.FALSE);
        status.put("transport", "android-binder");
        status.put("runtimeBackend", runtimeClient.getBackendName());
        status.put("accelerator", runtimeClient.getAcceleratorLabel() == null ? "" : runtimeClient.getAcceleratorLabel());
        status.put("runtimeReachable", reachable);
        status.put("vmInstanceId", sessionVerifier.getVmInstanceId());
        status.put("activeSessionId", activeSessionId == null ? "" : activeSessionId);
        status.put("allowedModels", allowedModels);
        status.put("loadedModels", loadedModels);
        return BrokerJson.stringify(status);
    }

    /**
     * Validates caller identity, pinned model, and active VM session before displaying the
     * broker's explicit user consent Activity. Returns null when all preconditions hold.
     */
    public InferenceErrorCode validateConsentPreconditions(
            int callingUid,
            String declaredPackage,
            InferenceOperation operation,
            String modelId) {
        CallerIdentity caller = callerVerifier.verifyCallingUid(callingUid, declaredPackage);
        if (!policy.isAuthorizedCaller(caller)
                || (declaredPackage != null && !declaredPackage.equals(caller.getPackageName()))) {
            return InferenceErrorCode.UNAUTHORIZED_CALLER;
        }
        if (operation == null) {
            return InferenceErrorCode.INVALID_REQUEST;
        }
        if (operation == InferenceOperation.GENERATE || operation == InferenceOperation.MODEL_UNLOAD) {
            if (modelId == null || modelId.isEmpty()
                    || InferenceRequest.containsForbiddenUrlOrPath(modelId)) {
                return InferenceErrorCode.MODEL_NOT_ALLOWED;
            }
            PinnedModel pm = policy.findPinnedModel(modelId);
            if (pm == null) {
                return InferenceErrorCode.MODEL_NOT_ALLOWED;
            }
            if (operation == InferenceOperation.GENERATE) {
                try {
                    if (!runtimeHasModel(runtimeClient.listModels(), pm.getRuntimeModelName())) {
                        return InferenceErrorCode.MODEL_NOT_ALLOWED;
                    }
                } catch (InferenceRuntimeClient.RuntimeUnavailableException e) {
                    return InferenceErrorCode.RUNTIME_UNAVAILABLE;
                }
            }
        }
        long nowMs = clock.nowEpochMs();
        String activeSessionId = sessionVerifier.getActiveSessionId(nowMs);
        if (!InferenceRequest.isSafeTokenId(activeSessionId)
                || !sessionVerifier.isSessionValid(activeSessionId, nowMs)) {
            return InferenceErrorCode.SESSION_EXPIRED;
        }
        return null;
    }

    /**
     * Issues a fresh one-time, short-lived consent token strictly inside the broker process
     * after explicit user confirmation in AwaiInferenceConsentActivity. Never exposed over AIDL.
     */
    public ConsentGrant issuePerOperationConsent(
            int callingUid,
            String declaredPackage,
            InferenceOperation operation,
            String modelId,
            long ttlMs) {
        long startMs = clock.nowEpochMs();
        InferenceErrorCode err = validateConsentPreconditions(callingUid, declaredPackage, operation, modelId);
        if (err != null) {
            auditLogger.recordDecision(
                    clock.nowEpochMs(), "", "consent.grant", callingUid,
                    declaredPackage, modelId, err.name(), Math.max(0L, clock.nowEpochMs() - startMs));
            return ConsentGrant.denied(err);
        }
        CallerIdentity caller = callerVerifier.verifyCallingUid(callingUid, declaredPackage);
        long nowMs = clock.nowEpochMs();
        String activeSessionId = sessionVerifier.getActiveSessionId(nowMs);
        String resolvedModel = (operation == InferenceOperation.GENERATE || operation == InferenceOperation.MODEL_UNLOAD) ? modelId.trim() : "";
        long boundedTtl = Math.max(1_000L, Math.min(300_000L, ttlMs));
        byte[] bytes = new byte[16];
        random.nextBytes(bytes);
        StringBuilder hex = new StringBuilder("consent-");
        for (byte b : bytes) {
            hex.append(String.format("%02x", b & 0xff));
        }
        String consentId = hex.toString();
        ConsentRecord record = new ConsentRecord(
                consentId,
                caller.getPackageName(),
                operation,
                resolvedModel,
                activeSessionId,
                nowMs,
                nowMs + boundedTtl,
                false,
                true);
        if (!consentStore.recordExplicitConsent(record)) {
            auditLogger.recordDecision(
                    clock.nowEpochMs(), "", "consent.grant", callingUid,
                    caller.getPackageName(), resolvedModel, InferenceErrorCode.CONSENT_REQUIRED.name(),
                    Math.max(0L, clock.nowEpochMs() - startMs));
            return ConsentGrant.denied(InferenceErrorCode.CONSENT_REQUIRED);
        }
        auditLogger.recordDecision(
                clock.nowEpochMs(), "", "consent.grant", callingUid,
                caller.getPackageName(), resolvedModel, "OK",
                Math.max(0L, clock.nowEpochMs() - startMs));
        return ConsentGrant.granted(consentId, activeSessionId, resolvedModel);
    }

    private List<String> intersectPolicyModels(List<String> runtimeModels) {
        List<String> intersected = new ArrayList<>();
        for (String allowedId : policy.getAllowedModelIds()) {
            PinnedModel pm = policy.findPinnedModel(allowedId);
            if (pm != null && runtimeHasModel(runtimeModels, pm.getRuntimeModelName())) {
                intersected.add(pm.getModelId());
            }
        }
        Collections.sort(intersected);
        return intersected;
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

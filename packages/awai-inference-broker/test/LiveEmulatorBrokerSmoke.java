package network.awai.inference.broker;

import java.util.ArrayList;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * Live Android ART guest verification harness executed inside Awai VM (via app_process) against
 * the running in-VM Ollama (OLLAMA_VULKAN=1) on Goldfish GFXStream (Apple M4).
 *
 * Proves:
 *   1. Positive path: Authenticated caller -> InferenceBrokerEngine -> InVmOllamaRuntimeClient
 *      (127.0.0.1:11434 inside VM) -> real Vulkan GPU inference on gemma3-4b-local.
 *   2. All 5 AWAI-4309 v0.2 negative cases fail closed with 0 backend invocations.
 *   3. Zero prompt/output/consent leakage into audit logs.
 */
public final class LiveEmulatorBrokerSmoke {
    private static final String CERT =
            "1111111111111111111111111111111111111111111111111111111111111111";
    private static final String BAD_CERT =
            "aaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaaa";
    private static final String MODEL_SHA =
            "f06e91e18fc74295d0c781bf91622508c75655e2c18ed869d52447ffe1e667e1";
    private static final String PROMPT =
            "Explain in two concise sentences how Vulkan compute shaders accelerate local LLM inference inside a virtual machine.";
    private static final String REQ_ID = "12345678-1234-1234-1234-1234567890ab";

    public static void main(String[] args) {
        String socketPath = args.length > 0
                ? args[0]
                : InVmOllamaRuntimeClient.DEFAULT_ANDROID_SOCKET_PATH;
        long now = System.currentTimeMillis();

        InferenceBrokerPolicy policy = InferenceBrokerPolicy.builder()
                .allowCaller("network.awai.murakumo", CERT)
                .allowModel(new PinnedModel("gemma3-4b-local", "gemma3-4b-local", MODEL_SHA, 256))
                .build();

        Map<Integer, CallerIdentity> callers = new HashMap<>();
        callers.put(10123, new CallerIdentity(10123, "network.awai.murakumo", CERT));
        callers.put(10456, new CallerIdentity(10456, "network.awai.murakumo", BAD_CERT));

        CallerVerifier verifier = (uid, hint) -> {
            CallerIdentity id = callers.get(uid);
            if (id == null) return null;
            if (hint != null && !hint.isEmpty() && !hint.equals(id.getPackageName())) return null;
            return id;
        };

        InMemoryVmSessionVerifier sessions = new InMemoryVmSessionVerifier("awai-vm-live-arm64-api37");
        sessions.register(new VmSession("vmsess-live-1", "awai-vm-live-arm64-api37",
                now - 60_000L, now + 600_000L, true, "Goldfish GFXStream (Apple M4)"));

        InMemoryConsentStore consents = new InMemoryConsentStore();
        consents.put(new ConsentRecord("consent-live-list", "network.awai.murakumo",
                InferenceOperation.MODELS_LIST, "", "vmsess-live-1", now - 10_000L, now + 600_000L, false));
        consents.put(new ConsentRecord("consent-live-gen", "network.awai.murakumo",
                InferenceOperation.GENERATE, "gemma3-4b-local", "vmsess-live-1", now - 10_000L, now + 600_000L, false));

        InVmOllamaRuntimeClient realClient = InVmOllamaRuntimeClient.forBrokerUnixSocket(
                socketPath, InVmOllamaRuntimeClient.DEFAULT_ACCELERATOR_LABEL);
        AtomicInteger backendCount = new AtomicInteger(0);
        InferenceRuntimeClient countingRealClient = new InferenceRuntimeClient() {
            @Override public String getBackendName() { return realClient.getBackendName(); }
            @Override public boolean isReachable() { return realClient.isReachable(); }
            @Override public List<String> listModels() throws RuntimeUnavailableException {
                backendCount.incrementAndGet();
                return realClient.listModels();
            }
            @Override public GenerationResult generate(PinnedModel m, String p, int maxT, double temp, Integer seed)
                    throws RuntimeUnavailableException {
                backendCount.incrementAndGet();
                return realClient.generate(m, p, maxT, temp, seed);
            }
        };

        List<String> auditLines = new ArrayList<>();
        AuditLogger audit = (ts, reqId, op, uid, pkg, model, outcome, ms) ->
                auditLines.add("op=" + op + " uid=" + uid + " pkg=" + pkg + " model=" + model + " outcome=" + outcome + " ms=" + ms);

        InferenceBrokerEngine engine = new InferenceBrokerEngine(
                policy, verifier, sessions, consents, countingRealClient, audit, System::currentTimeMillis);

        // Negative checks FIRST -> assert backendCount stays 0!
        InferenceRequest validGen = new InferenceRequest(
                REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                "vmsess-live-1", "consent-live-gen", "gemma3-4b-local", PROMPT, 51, 0.0, 42);

        InferenceResponse negA = engine.handleJsonRequest(10456, InferenceOperation.GENERATE, validGen.toJson());
        InferenceResponse negB = engine.handleJsonRequest(10123, InferenceOperation.GENERATE,
                "{\"schema\":\"awai.vm.inference.request.v1\",\"requestId\":\"" + REQ_ID
                        + "\",\"operation\":\"inference.generate\",\"declaredPackage\":\"network.awai.murakumo\","
                        + "\"vmSessionId\":\"vmsess-live-1\",\"consentId\":\"consent-live-gen\","
                        + "\"modelId\":\"gemma3-4b-local\",\"prompt\":\"hi\",\"maxTokens\":16,"
                        + "\"endpoint\":\"http://127.0.0.1:11434\"}");
        InferenceResponse negD = engine.handleJsonRequest(10123, InferenceOperation.GENERATE,
                new InferenceRequest(REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                        "vmsess-expired", "consent-live-gen", "gemma3-4b-local", PROMPT, 51, 0.0, 42).toJson());
        InferenceResponse negE = engine.handleJsonRequest(10123, InferenceOperation.GENERATE,
                new InferenceRequest(REQ_ID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                        "vmsess-live-1", "", "gemma3-4b-local", PROMPT, 51, 0.0, 42).toJson());

        if (backendCount.get() != 0
                || negA.getError().getCode() != InferenceErrorCode.UNAUTHORIZED_CALLER
                || negB.getError().getCode() != InferenceErrorCode.INVALID_REQUEST
                || negD.getError().getCode() != InferenceErrorCode.SESSION_EXPIRED
                || negE.getError().getCode() != InferenceErrorCode.CONSENT_REQUIRED) {
            System.err.println("LIVE_FAIL: negative case violated zero-execution invariant count=" + backendCount.get());
            System.exit(2);
        }
        System.out.println("LIVE_NEGATIVES_OK: 0 backend invocations across unapproved caller, URL injection, expired session, missing consent");

        // Negative case C against absent broker-private UDS path
        InferenceBrokerEngine deadEngine = new InferenceBrokerEngine(
                policy, verifier, sessions, consents,
                InVmOllamaRuntimeClient.forBrokerUnixSocket(
                        "/data/user/0/network.awai.inference.broker/files/runtime/absent.sock",
                        InVmOllamaRuntimeClient.DEFAULT_ACCELERATOR_LABEL),
                audit, System::currentTimeMillis);
        InferenceResponse negC = deadEngine.handleJsonRequest(10123, InferenceOperation.GENERATE, validGen.toJson());
        if (negC.isOk() || negC.getError().getCode() != InferenceErrorCode.RUNTIME_UNAVAILABLE) {
            System.err.println("LIVE_FAIL: negC expected RUNTIME_UNAVAILABLE got " + negC);
            System.exit(3);
        }
        System.out.println("LIVE_NEG_C_OK: disconnected runtime returned RUNTIME_UNAVAILABLE");

        // Live positive path -> in-VM Ollama Vulkan
        InferenceRequest listReq = new InferenceRequest(
                REQ_ID, InferenceOperation.MODELS_LIST.getWireName(), "network.awai.murakumo",
                "vmsess-live-1", "consent-live-list", null, null, 0, 0.0, null);
        InferenceResponse liveList = engine.handleJsonRequest(10123, InferenceOperation.MODELS_LIST, listReq.toJson());
        InferenceResponse liveGen = engine.handleJsonRequest(10123, InferenceOperation.GENERATE, validGen.toJson());

        if (!liveList.isOk() || !liveList.getModels().contains("gemma3-4b-local")) {
            System.err.println("LIVE_FAIL: listModels failed: " + liveList.toJson());
            System.exit(4);
        }
        if (!liveGen.isOk() || liveGen.getText() == null || !liveGen.getText().contains("Vulkan")) {
            System.err.println("LIVE_FAIL: generate failed: " + liveGen.toJson());
            System.exit(5);
        }
        for (String line : auditLines) {
            if (line.contains("Vulkan compute shaders") || line.contains("consent-live-gen")
                    || line.contains(liveGen.getText())) {
                System.err.println("LIVE_FAIL: audit leak detected");
                System.exit(6);
            }
        }

        System.out.println("LIVE_POSITIVE_OK: models=" + liveList.getModels()
                + " promptTokens=" + liveGen.getPromptTokens()
                + " outputTokens=" + liveGen.getOutputTokens()
                + " durationMs=" + liveGen.getDurationMs());
        System.out.println("LIVE_OUTPUT: " + liveGen.getText().trim());
        System.out.println("LIVE_AUDIT_ENTRIES: " + auditLines.size() + " (zero secrets/prompts/outputs)");
    }
}

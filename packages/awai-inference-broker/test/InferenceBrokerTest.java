package network.awai.inference.broker;

import com.sun.net.httpserver.HttpExchange;
import com.sun.net.httpserver.HttpHandler;
import com.sun.net.httpserver.HttpServer;
import java.io.IOException;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Automated unit + AWAI-4309 v0.2 negative-case test suite for the Awai In-VM Binder Inference Broker.
 * Runs directly on host JDK 17/21 with zero external dependencies.
 */
public final class InferenceBrokerTest {
    private static final String VALID_CERT_MURAKUMO =
            "1111111111111111111111111111111111111111111111111111111111111111";
    private static final String WRONG_CERT =
            "2222222222222222222222222222222222222222222222222222222222222222";
    private static final String MODEL_SHA256 =
            "f06e91e18fc74295d0c781bf91622508c75655e2c18ed869d52447ffe1e667e1";
    private static final String MODEL_ID = "gemma3-4b-local";
    private static final String VM_INSTANCE_ID = "awai-vm-arm64-api37-test";
    private static final String SESSION_ID = "vmsess-2026-12-06-0001";
    private static final String CONSENT_GEN_ID = "consent-secret-gen-9911";
    private static final String CONSENT_LIST_ID = "consent-secret-list-9912";
    private static final String REQ_UUID = "12345678-1234-1234-1234-1234567890ab";
    private static final String SECRET_PROMPT = "SENSITIVE-PHI-PROMPT-DO-NOT-LOG-42";
    private static final String SECRET_OUTPUT = "SENSITIVE-MODEL-OUTPUT-DO-NOT-LOG-99";
    private static final int UID_MURAKUMO = 10123;
    private static final int UID_ROGUE_APP = 10999;
    private static final int UID_WRONG_SIG = 10456;

    private static int passed = 0;
    private static int failed = 0;

    private static void check(String name, boolean condition, String detail) {
        if (condition) {
            passed++;
            System.out.println("PASS: " + name);
        } else {
            failed++;
            System.err.println("FAIL: " + name + " (" + detail + ")");
        }
    }

    private static final class RecordingAuditLogger implements AuditLogger {
        final List<String> entries = new ArrayList<>();

        @Override
        public void recordDecision(
                long timestampEpochMs,
                String requestId,
                String operation,
                int callingUid,
                String callerPackage,
                String modelId,
                String outcome,
                long durationMs) {
            entries.add("ts=" + timestampEpochMs
                    + " req=" + requestId
                    + " op=" + operation
                    + " uid=" + callingUid
                    + " pkg=" + callerPackage
                    + " model=" + modelId
                    + " outcome=" + outcome
                    + " ms=" + durationMs);
        }
    }

    private static final class CountingRuntimeClient implements InferenceRuntimeClient {
        final AtomicInteger listCalls = new AtomicInteger(0);
        final AtomicInteger generateCalls = new AtomicInteger(0);
        volatile boolean available = true;

        @Override
        public String getBackendName() {
            return "in-vm-ollama-vulkan";
        }

        @Override
        public boolean isReachable() {
            return available;
        }

        @Override
        public List<String> listModels() throws RuntimeUnavailableException {
            listCalls.incrementAndGet();
            if (!available) {
                throw new RuntimeUnavailableException("in-vm daemon stopped");
            }
            return Arrays.asList("gemma3-4b-local:latest", "unpinned-rogue-model:latest");
        }

        @Override
        public GenerationResult generate(
                PinnedModel model,
                String prompt,
                int maxTokens,
                double temperature,
                Integer seed) throws RuntimeUnavailableException {
            generateCalls.incrementAndGet();
            if (!available) {
                throw new RuntimeUnavailableException("in-vm daemon stopped");
            }
            return new GenerationResult(SECRET_OUTPUT, 12, 18);
        }

        int totalCalls() {
            return listCalls.get() + generateCalls.get();
        }
    }

    private static final class Fixture {
        final AtomicLong now = new AtomicLong(1_800_000_000_000L);
        final InferenceBrokerPolicy policy;
        final Map<Integer, CallerIdentity> uidMap = new HashMap<>();
        final InMemoryVmSessionVerifier sessions = new InMemoryVmSessionVerifier(VM_INSTANCE_ID);
        final InMemoryConsentStore consents = new InMemoryConsentStore();
        final CountingRuntimeClient runtime = new CountingRuntimeClient();
        final RecordingAuditLogger audit = new RecordingAuditLogger();
        final InferenceBrokerEngine engine;

        Fixture() {
            policy = InferenceBrokerPolicy.builder()
                    .allowCaller("network.awai.murakumo", VALID_CERT_MURAKUMO)
                    .allowCaller("network.itonami.app", VALID_CERT_MURAKUMO)
                    .allowModel(new PinnedModel(MODEL_ID, "gemma3-4b-local", MODEL_SHA256, 256))
                    .build();

            uidMap.put(UID_MURAKUMO, new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo", VALID_CERT_MURAKUMO));
            uidMap.put(UID_WRONG_SIG, new CallerIdentity(UID_WRONG_SIG, "network.awai.murakumo", WRONG_CERT));
            uidMap.put(UID_ROGUE_APP, new CallerIdentity(UID_ROGUE_APP, "com.evil.unapproved", VALID_CERT_MURAKUMO));

            long t = now.get();
            sessions.register(new VmSession(SESSION_ID, VM_INSTANCE_ID, t - 60_000L, t + 600_000L, true, "Goldfish GFXStream (Apple M4)"));
            consents.put(new ConsentRecord(CONSENT_GEN_ID, "network.awai.murakumo", InferenceOperation.GENERATE,
                    MODEL_ID, SESSION_ID, t - 10_000L, t + 300_000L, false));
            consents.put(new ConsentRecord(CONSENT_LIST_ID, "network.awai.murakumo", InferenceOperation.MODELS_LIST,
                    "", SESSION_ID, t - 10_000L, t + 300_000L, false));

            CallerVerifier verifier = (callingUid, declaredHint) -> {
                CallerIdentity id = uidMap.get(callingUid);
                if (id == null) {
                    return null;
                }
                if (declaredHint != null && !declaredHint.isEmpty() && !declaredHint.equals(id.getPackageName())) {
                    return null;
                }
                return id;
            };

            engine = new InferenceBrokerEngine(policy, verifier, sessions, consents, runtime, audit, now::get);
        }

        InferenceRequest validGenerateRequest() {
            return new InferenceRequest(
                    REQ_UUID,
                    InferenceOperation.GENERATE.getWireName(),
                    "network.awai.murakumo",
                    SESSION_ID,
                    CONSENT_GEN_ID,
                    MODEL_ID,
                    SECRET_PROMPT,
                    51,
                    0.0,
                    42);
        }

        InferenceRequest validListRequest() {
            return new InferenceRequest(
                    REQ_UUID,
                    InferenceOperation.MODELS_LIST.getWireName(),
                    "network.awai.murakumo",
                    SESSION_ID,
                    CONSENT_LIST_ID,
                    null,
                    null,
                    0,
                    0.0,
                    null);
        }
    }

    private static void testNegativeCaseA_UnapprovedCallerAndWrongCert() {
        Fixture f = new Fixture();

        // Unknown UID
        InferenceResponse r1 = f.engine.handleJsonRequest(99999, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a1: unknown UID rejected UNAUTHORIZED_CALLER with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        // Wrong signing certificate for allowlisted package name
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_WRONG_SIG, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a2: wrong signing cert rejected UNAUTHORIZED_CALLER with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        // Unapproved package even with valid cert
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_ROGUE_APP, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a3: unapproved package rejected UNAUTHORIZED_CALLER with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());

        // Spoofed declaredPackage mismatching kernel UID
        InferenceRequest spoof = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.itonami.app",
                SESSION_ID, CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r4 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, spoof.toJson());
        check("neg-a4: spoofed declaredPackage rejected UNAUTHORIZED_CALLER with 0 executions",
                !r4.isOk() && r4.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r4 + " calls=" + f.runtime.totalCalls());
    }

    private static void testNegativeCaseB_TamperedDiscoveryAndUrlInjection() {
        Fixture f = new Fixture();

        // Arbitrary endpoint / discovery file injection in JSON payload
        String tamperedDiscoveryJson = "{"
                + "\"schema\":\"awai.vm.inference.request.v1\","
                + "\"requestId\":\"" + REQ_UUID + "\","
                + "\"operation\":\"inference.generate\","
                + "\"declaredPackage\":\"network.awai.murakumo\","
                + "\"vmSessionId\":\"" + SESSION_ID + "\","
                + "\"consentId\":\"" + CONSENT_GEN_ID + "\","
                + "\"modelId\":\"" + MODEL_ID + "\","
                + "\"prompt\":\"" + SECRET_PROMPT + "\","
                + "\"maxTokens\":51,"
                + "\"discoveryPath\":\"/data/local/tmp/awai-host-inference.json\","
                + "\"endpoint\":\"http://127.0.0.1:11434/api/generate\""
                + "}";
        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, tamperedDiscoveryJson);
        check("neg-b1: tampered discovery/endpoint fields rejected INVALID_REQUEST with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.INVALID_REQUEST
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        // Arbitrary URL / path traversal in modelId
        InferenceRequest urlModelReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, "https://evil.example/model.gguf", SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, urlModelReq.toJson());
        check("neg-b2: arbitrary URL in modelId rejected MODEL_NOT_ALLOWED with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        // Path traversal / /data/local/tmp in modelId
        InferenceRequest pathModelReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, "../../data/local/tmp/evil.gguf", SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, pathModelReq.toJson());
        check("neg-b3: path traversal in modelId rejected MODEL_NOT_ALLOWED with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());

        // Disallowed operation (arbitrary proxy)
        InferenceRequest badOp = new InferenceRequest(
                REQ_UUID, "inference.http.proxy", "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r4 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, badOp.toJson());
        check("neg-b4: unapproved operation rejected INVALID_REQUEST with 0 executions",
                !r4.isOk() && r4.getError().getCode() == InferenceErrorCode.INVALID_REQUEST
                        && f.runtime.totalCalls() == 0,
                "resp=" + r4 + " calls=" + f.runtime.totalCalls());

        // Unpinned local model name
        InferenceRequest unpinnedModel = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, "unpinned-rogue-model", SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r5 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, unpinnedModel.toJson());
        check("neg-b5: unpinned model rejected MODEL_NOT_ALLOWED with 0 executions",
                !r5.isOk() && r5.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r5 + " calls=" + f.runtime.totalCalls());
    }

    private static void testNegativeCaseC_DisconnectedRuntimeNoCloudFallback() throws IOException {
        Fixture f = new Fixture();
        f.runtime.available = false;

        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-c1: disconnected runtime returns explicit RUNTIME_UNAVAILABLE (no fallback)",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.RUNTIME_UNAVAILABLE
                        && r1.getText() == null,
                "resp=" + r1);

        // Also test real InVmOllamaRuntimeClient against a closed loopback port (zero external fallback)
        HttpServer tmp = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
        int closedPort = tmp.getAddress().getPort();
        tmp.stop(0);

        InVmOllamaRuntimeClient realClient = new InVmOllamaRuntimeClient("127.0.0.1", closedPort, 500, 1000);
        InferenceBrokerEngine realEngine = new InferenceBrokerEngine(
                f.policy,
                (uid, hint) -> f.uidMap.get(uid),
                f.sessions,
                f.consents,
                realClient,
                f.audit,
                f.now::get);
        InferenceResponse r2 = realEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-c2: real InVmOllamaRuntimeClient returns RUNTIME_UNAVAILABLE when daemon absent",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.RUNTIME_UNAVAILABLE
                        && !realClient.isReachable(),
                "resp=" + r2);
    }

    private static void testNegativeCaseD_ExpiredOrMismatchedVmSession() {
        Fixture f = new Fixture();

        // Unknown / mismatched VM session ID
        InferenceRequest wrongSession = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                "vmsess-wrong-id", CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, wrongSession.toJson());
        check("neg-d1: mismatched VM session rejected SESSION_EXPIRED with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.SESSION_EXPIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        // Session bound to a different VM instance
        long t = f.now.get();
        f.sessions.register(new VmSession("vmsess-other-vm", "other-vm-id", t - 10_000L, t + 600_000L, true, "Vulkan"));
        InferenceRequest otherVm = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                "vmsess-other-vm", CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, otherVm.toJson());
        check("neg-d2: cross-VM session binding rejected SESSION_EXPIRED with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.SESSION_EXPIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        // Advance clock past session expiry
        f.now.set(t + 700_000L);
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-d3: expired VM session rejected SESSION_EXPIRED with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.SESSION_EXPIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());
    }

    private static void testNegativeCaseE_MissingRevokedOrMismatchedConsent() {
        Fixture f = new Fixture();

        // Missing consent ID
        InferenceRequest missingConsent = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, "", MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, missingConsent.toJson());
        check("neg-e1: missing consent rejected CONSENT_REQUIRED with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        // Replaying models.list consent for generate operation
        InferenceRequest wrongOpConsent = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_LIST_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, wrongOpConsent.toJson());
        check("neg-e2: wrong-operation consent rejected CONSENT_REQUIRED with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        // Revoked consent
        f.consents.revoke(CONSENT_GEN_ID);
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-e3: revoked consent rejected CONSENT_REQUIRED with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());
    }

    private static void testTransportGuardrails() {
        String[] forbiddenHosts = {
                "ollama.com", "api.openai.com", "0.0.0.0", "192.168.1.5", "localhost", "10.0.2.2"
        };
        for (String h : forbiddenHosts) {
            boolean rejected = false;
            try {
                new InVmOllamaRuntimeClient(h, 11434, 1000, 5000);
            } catch (IllegalArgumentException expected) {
                rejected = true;
            }
            check("transport-host: rejects non-guest-loopback host " + h, rejected, "accepted " + h);
        }

        String[] forbiddenSockets = {
                "/data/local/tmp/ollama.sock",
                "/sdcard/ollama.sock",
                "/data/misc/../local/tmp/ollama.sock",
                "relative/ollama.sock"
        };
        for (String s : forbiddenSockets) {
            boolean rejected = false;
            try {
                InVmOllamaRuntimeClient.validateBrokerOwnedUnixSocketPath(s);
            } catch (IllegalArgumentException expected) {
                rejected = true;
            }
            check("transport-uds: rejects unsafe unix socket path " + s, rejected, "accepted " + s);
        }
        String okSocket = InVmOllamaRuntimeClient.validateBrokerOwnedUnixSocketPath(
                "/data/user/0/network.awai.inference.broker/files/ollama.sock");
        check("transport-uds: accepts broker-private unix socket path",
                okSocket.endsWith("/ollama.sock"), okSocket);
    }

    private static void testPositivePathAndZeroSecretLogging() throws IOException {
        Fixture f = new Fixture();

        // 1. Positive path with mock counting runtime + verify pinned model intersection filters rogue model
        InferenceResponse listResp = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.MODELS_LIST,
                f.validListRequest().toJson());
        check("pos-1: models.list succeeds and returns only policy-pinned model",
                listResp.isOk() && listResp.getModels().equals(Collections.singletonList(MODEL_ID)),
                "resp=" + listResp + " models=" + listResp.getModels());

        InferenceResponse genResp = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("pos-2: generate succeeds through broker",
                genResp.isOk() && SECRET_OUTPUT.equals(genResp.getText())
                        && genResp.getOutputTokens() == 18 && f.runtime.generateCalls.get() == 1,
                "resp=" + genResp);

        // 2. Zero prompt/response/token/consent-secret logging invariant
        boolean leaked = false;
        for (String entry : f.audit.entries) {
            if (entry.contains(SECRET_PROMPT) || entry.contains(SECRET_OUTPUT)
                    || entry.contains(CONSENT_GEN_ID) || entry.contains(CONSENT_LIST_ID)) {
                leaked = true;
            }
        }
        String reqStr = f.validGenerateRequest().toString();
        String respStr = genResp.toString();
        if (reqStr.contains(SECRET_PROMPT) || reqStr.contains(CONSENT_GEN_ID)
                || respStr.contains(SECRET_OUTPUT)) {
            leaked = true;
        }
        check("privacy-1: audit logs and toString() contain zero prompts, outputs, or consent IDs",
                !leaked && f.audit.entries.size() >= 2,
                "entries=" + f.audit.entries);

        // 3. End-to-end positive path over real loopback HTTP to local mock in-VM Ollama
        HttpServer mockOllama = HttpServer.create(new InetSocketAddress(InetAddress.getByName("127.0.0.1"), 0), 0);
        int port = mockOllama.getAddress().getPort();
        mockOllama.createContext("/api/tags", new HttpHandler() {
            @Override
            public void handle(HttpExchange ex) throws IOException {
                byte[] out = "{\"models\":[{\"name\":\"gemma3-4b-local:latest\"}]}"
                        .getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(200, out.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(out);
                }
            }
        });
        mockOllama.createContext("/api/generate", new HttpHandler() {
            @Override
            public void handle(HttpExchange ex) throws IOException {
                byte[] out = ("{\"model\":\"gemma3-4b-local\",\"response\":\"Vulkan compute verified\","
                        + "\"done\":true,\"prompt_eval_count\":21,\"eval_count\":51}")
                        .getBytes(StandardCharsets.UTF_8);
                ex.getResponseHeaders().add("Content-Type", "application/json");
                ex.sendResponseHeaders(200, out.length);
                try (OutputStream os = ex.getResponseBody()) {
                    os.write(out);
                }
            }
        });
        mockOllama.start();
        try {
            InVmOllamaRuntimeClient httpClient = new InVmOllamaRuntimeClient("127.0.0.1", port, 1000, 5000);
            InferenceBrokerEngine httpEngine = new InferenceBrokerEngine(
                    f.policy,
                    (uid, hint) -> f.uidMap.get(uid),
                    f.sessions,
                    f.consents,
                    httpClient,
                    f.audit,
                    f.now::get);
            InferenceResponse liveList = httpEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.MODELS_LIST,
                    f.validListRequest().toJson());
            InferenceResponse liveGen = httpEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                    f.validGenerateRequest().toJson());
            check("pos-3: real loopback InVmOllamaRuntimeClient list + generate succeed",
                    liveList.isOk() && liveList.getModels().equals(Collections.singletonList(MODEL_ID))
                            && liveGen.isOk() && "Vulkan compute verified".equals(liveGen.getText())
                            && liveGen.getOutputTokens() == 51,
                    "list=" + liveList + " gen=" + liveGen);

            Map<String, Object> brokerStatus = BrokerJson.parseObject(httpEngine.getBrokerStatusJson(UID_MURAKUMO));
            check("pos-4: getBrokerStatusJson exposes transport, accelerator, activeSessionId, remote=false for allowlisted caller",
                    Boolean.TRUE.equals(brokerStatus.get("ok"))
                            && Boolean.FALSE.equals(brokerStatus.get("remote"))
                            && "android-binder".equals(brokerStatus.get("transport"))
                            && "in-vm-ollama-vulkan".equals(brokerStatus.get("runtimeBackend"))
                            && "In-VM Vulkan (Ollama)".equals(brokerStatus.get("accelerator"))
                            && SESSION_ID.equals(brokerStatus.get("activeSessionId"))
                            && Boolean.TRUE.equals(brokerStatus.get("runtimeReachable")),
                    brokerStatus.toString());

            Map<String, Object> deniedStatus = BrokerJson.parseObject(httpEngine.getBrokerStatusJson(UID_ROGUE_APP));
            check("neg-status: getBrokerStatusJson refuses unapproved caller",
                    Boolean.FALSE.equals(deniedStatus.get("ok")),
                    deniedStatus.toString());
        } finally {
            mockOllama.stop(0);
        }
    }

    private static void testPerOperationOneTimeConsentFlow() {
        Fixture f = new Fixture();

        // 1. Unapproved caller cannot obtain per-operation consent
        InferenceBrokerEngine.ConsentGrant badCaller = f.engine.issuePerOperationConsent(
                UID_ROGUE_APP, "com.evil.unapproved", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-1: unapproved caller denied UNAUTHORIZED_CALLER",
                !badCaller.isOk() && badCaller.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                badCaller.toString());

        // 2. Unpinned model cannot obtain per-operation consent
        InferenceBrokerEngine.ConsentGrant badModel = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, "unpinned-model", 60_000L);
        check("consent-2: unpinned model denied MODEL_NOT_ALLOWED",
                !badModel.isOk() && badModel.getErrorCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                badModel.toString());

        // 3. Valid allowlisted caller + pinned model + active session receives a one-time consent
        InferenceBrokerEngine.ConsentGrant grant = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-3: valid caller receives one-time consent bound to active session",
                grant.isOk() && grant.getConsentId().startsWith("consent-")
                        && SESSION_ID.equals(grant.getVmSessionId())
                        && MODEL_ID.equals(grant.getModelId())
                        && !grant.toString().contains(grant.getConsentId()),
                grant.toString());

        // 4. First generate using one-time consent succeeds
        InferenceRequest oneTimeReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                grant.getVmSessionId(), grant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse first = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, oneTimeReq.toJson());
        check("consent-4: one-time consent succeeds on first generate",
                first.isOk() && SECRET_OUTPUT.equals(first.getText()) && f.runtime.generateCalls.get() == 1,
                first.toString());

        // 5. Replaying the exact same one-time consent fails closed with CONSENT_REQUIRED and 0 extra executions
        InferenceResponse replay = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, oneTimeReq.toJson());
        check("consent-5: replaying one-time consent fails closed CONSENT_REQUIRED with 0 extra executions",
                !replay.isOk() && replay.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.generateCalls.get() == 1,
                replay + " calls=" + f.runtime.generateCalls.get());

        // 6. Audit logs never contain the minted consent token
        boolean leakedConsent = false;
        for (String entry : f.audit.entries) {
            if (entry.contains(grant.getConsentId())) {
                leakedConsent = true;
            }
        }
        check("consent-6: minted consent token never logged in audit trail", !leakedConsent, f.audit.entries.toString());

        // 7. Expired VM session refuses consent issuance with SESSION_EXPIRED
        f.now.set(f.now.get() + 700_000L);
        InferenceBrokerEngine.ConsentGrant expiredSess = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-7: expired VM session refuses consent issuance SESSION_EXPIRED",
                !expiredSess.isOk() && expiredSess.getErrorCode() == InferenceErrorCode.SESSION_EXPIRED,
                expiredSess.toString());

        // 8. localLoopback factory preserves accelerator label and rejects invalid port
        InVmOllamaRuntimeClient labeled = InVmOllamaRuntimeClient.localLoopback(
                11434, "In-VM Vulkan (Ollama · Apple M4 via Binder)");
        check("loopback-1: localLoopback sets custom accelerator label and backend",
                "in-vm-ollama-vulkan".equals(labeled.getBackendName())
                        && "In-VM Vulkan (Ollama · Apple M4 via Binder)".equals(labeled.getAcceleratorLabel()),
                labeled.getAcceleratorLabel());
        boolean badPortRejected = false;
        try {
            InVmOllamaRuntimeClient.localLoopback(80, "bad");
        } catch (IllegalArgumentException expected) {
            badPortRejected = true;
        }
        check("loopback-2: localLoopback rejects privileged port < 1024", badPortRejected, "port 80 allowed");
    }

    public static void main(String[] args) throws Exception {
        testNegativeCaseA_UnapprovedCallerAndWrongCert();
        testNegativeCaseB_TamperedDiscoveryAndUrlInjection();
        testNegativeCaseC_DisconnectedRuntimeNoCloudFallback();
        testNegativeCaseD_ExpiredOrMismatchedVmSession();
        testNegativeCaseE_MissingRevokedOrMismatchedConsent();
        testTransportGuardrails();
        testPositivePathAndZeroSecretLogging();
        testPerOperationOneTimeConsentFlow();

        System.out.println("SUMMARY: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }
}

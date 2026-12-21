package network.awai.inference.broker;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.OutputStream;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.ByteBuffer;
import java.nio.channels.Channels;
import java.nio.channels.ServerSocketChannel;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.nio.file.attribute.PosixFilePermissions;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.Collections;
import java.util.HashMap;
import java.util.List;
import java.util.Map;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicLong;

/**
 * Automated unit + AWAI-4309 v0.3 negative-case & real AF_UNIX 0600 UDS test suite for the
 * Awai In-VM Binder Inference Broker. Runs directly on host JDK 17/21 with zero external deps
 * and zero TCP sockets.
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
            return "in-vm-ollama-vulkan-uds";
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

    /**
     * Minimal zero-TCP AF_UNIX HTTP/1.1 mock Ollama server for host JDK 21 UDS tests.
     */
    private static final class MockUnixOllamaServer implements AutoCloseable {
        final Path dir;
        final Path socketPath;
        final ServerSocketChannel server;
        final AtomicBoolean running = new AtomicBoolean(true);
        final AtomicInteger handledRequests = new AtomicInteger(0);
        volatile boolean useChunkedForGenerate = false;
        volatile boolean forceRedirect = false;
        volatile boolean modelInstalled = true;
        volatile boolean modelLoaded = true;
        volatile String lastChatBody = "";
        volatile String lastUnloadBody = "";
        final Thread acceptThread;

        MockUnixOllamaServer() throws IOException {
            this.dir = Files.createTempDirectory("au");
            Files.setPosixFilePermissions(dir, PosixFilePermissions.fromString("rwx------"));
            this.socketPath = dir.resolve("ollama.sock");
            this.server = ServerSocketChannel.open(StandardProtocolFamily.UNIX);
            this.server.bind(UnixDomainSocketAddress.of(socketPath));
            Files.setPosixFilePermissions(socketPath, PosixFilePermissions.fromString("rw-------"));
            this.acceptThread = new Thread(this::acceptLoop, "mock-uds-ollama");
            this.acceptThread.setDaemon(true);
            this.acceptThread.start();
        }

        private void acceptLoop() {
            while (running.get()) {
                try (SocketChannel client = server.accept()) {
                    handleConnection(client);
                } catch (IOException e) {
                    if (!running.get()) {
                        return;
                    }
                }
            }
        }

        private void handleConnection(SocketChannel client) throws IOException {
            handledRequests.incrementAndGet();
            BufferedInputStream in = new BufferedInputStream(Channels.newInputStream(client));
            String reqLine = readLine(in);
            if (reqLine == null) {
                return;
            }
            int contentLength = 0;
            while (true) {
                String hdr = readLine(in);
                if (hdr == null || hdr.isEmpty()) {
                    break;
                }
                int colon = hdr.indexOf(':');
                if (colon > 0 && "content-length".equalsIgnoreCase(hdr.substring(0, colon).trim())) {
                    contentLength = Integer.parseInt(hdr.substring(colon + 1).trim());
                }
            }
            String bodyStr = "";
            if (contentLength > 0) {
                byte[] body = new byte[contentLength];
                int off = 0;
                while (off < contentLength) {
                    int n = in.read(body, off, contentLength - off);
                    if (n < 0) {
                        break;
                    }
                    off += n;
                }
                bodyStr = new String(body, StandardCharsets.UTF_8);
            }

            OutputStream out = Channels.newOutputStream(client);
            if (forceRedirect) {
                String resp = "HTTP/1.1 302 Found\r\nLocation: http://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }
            if (reqLine.startsWith("GET /api/tags ")) {
                String json = modelInstalled
                        ? "{\"models\":[{\"name\":\"gemma3-4b-local:latest\"},{\"name\":\"unpinned-extra:latest\"}]}"
                        : "{\"models\":[]}";
                byte[] payload = json.getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + payload.length + "\r\nConnection: close\r\n\r\n";
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                out.write(payload);
                out.flush();
            } else if (reqLine.startsWith("GET /api/ps ")) {
                String json = modelLoaded
                        ? "{\"models\":[{\"name\":\"gemma3-4b-local:latest\"},{\"name\":\"unpinned-extra:latest\"}]}"
                        : "{\"models\":[]}";
                byte[] payload = json.getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + payload.length + "\r\nConnection: close\r\n\r\n";
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                out.write(payload);
                out.flush();
            } else if (reqLine.startsWith("POST /api/chat ")) {
                lastChatBody = bodyStr;
                byte[] payload = ("{\"model\":\"gemma3-4b-local\",\"message\":{\"role\":\"assistant\",\"content\":\"Vulkan UDS compute verified\"},"
                        + "\"done\":true,\"prompt_eval_count\":21,\"eval_count\":51}")
                        .getBytes(StandardCharsets.UTF_8);
                if (useChunkedForGenerate) {
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nTransfer-Encoding: chunked\r\nConnection: close\r\n\r\n";
                    out.write(headers.getBytes(StandardCharsets.US_ASCII));
                    int split = payload.length / 2;
                    writeChunk(out, payload, 0, split);
                    writeChunk(out, payload, split, payload.length - split);
                    out.write("0\r\n\r\n".getBytes(StandardCharsets.US_ASCII));
                    out.flush();
                } else {
                    String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                            + payload.length + "\r\nConnection: close\r\n\r\n";
                    out.write(headers.getBytes(StandardCharsets.US_ASCII));
                    out.write(payload);
                    out.flush();
                }
            } else if (reqLine.startsWith("POST /api/generate ")) {
                lastUnloadBody = bodyStr;
                if (bodyStr.contains("\"keep_alive\":0")) {
                    modelLoaded = false;
                }
                byte[] payload = "{\"model\":\"gemma3-4b-local\",\"done\":true,\"done_reason\":\"unload\"}"
                        .getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + payload.length + "\r\nConnection: close\r\n\r\n";
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                out.write(payload);
                out.flush();
            } else {
                String resp = "HTTP/1.1 404 Not Found\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.US_ASCII));
                out.flush();
            }
        }

        private static void writeChunk(OutputStream out, byte[] data, int off, int len) throws IOException {
            out.write((Integer.toHexString(len) + "\r\n").getBytes(StandardCharsets.US_ASCII));
            out.write(data, off, len);
            out.write("\r\n".getBytes(StandardCharsets.US_ASCII));
        }

        private static String readLine(BufferedInputStream in) throws IOException {
            ByteArrayOutputStream buf = new ByteArrayOutputStream();
            int b;
            while ((b = in.read()) != -1) {
                if (b == '\n') {
                    byte[] arr = buf.toByteArray();
                    int len = arr.length;
                    if (len > 0 && arr[len - 1] == '\r') {
                        len--;
                    }
                    return new String(arr, 0, len, StandardCharsets.US_ASCII);
                }
                buf.write(b);
            }
            return buf.size() == 0 ? null : new String(buf.toByteArray(), StandardCharsets.US_ASCII);
        }

        @Override
        public void close() throws IOException {
            running.set(false);
            try {
                server.close();
            } catch (IOException ignored) {
            }
            Files.deleteIfExists(socketPath);
            Files.deleteIfExists(dir);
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

        InferenceResponse r1 = f.engine.handleJsonRequest(99999, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a1: unknown UID rejected UNAUTHORIZED_CALLER with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        InferenceResponse r2 = f.engine.handleJsonRequest(UID_WRONG_SIG, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a2: wrong signing cert rejected UNAUTHORIZED_CALLER with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        InferenceResponse r3 = f.engine.handleJsonRequest(UID_ROGUE_APP, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-a3: unapproved package rejected UNAUTHORIZED_CALLER with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());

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

        InferenceRequest urlModelReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, "https://evil.example/model.gguf", SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, urlModelReq.toJson());
        check("neg-b2: arbitrary URL in modelId rejected MODEL_NOT_ALLOWED with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        InferenceRequest pathModelReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, "../../data/local/tmp/evil.gguf", SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, pathModelReq.toJson());
        check("neg-b3: path traversal in modelId rejected MODEL_NOT_ALLOWED with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());

        InferenceRequest badOp = new InferenceRequest(
                REQ_UUID, "inference.http.proxy", "network.awai.murakumo",
                SESSION_ID, CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r4 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, badOp.toJson());
        check("neg-b4: unapproved operation rejected INVALID_REQUEST with 0 executions",
                !r4.isOk() && r4.getError().getCode() == InferenceErrorCode.INVALID_REQUEST
                        && f.runtime.totalCalls() == 0,
                "resp=" + r4 + " calls=" + f.runtime.totalCalls());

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

        // Real InVmOllamaRuntimeClient against a missing UDS file inside a 0700 temp directory
        Path emptyDir = Files.createTempDirectory("au");
        Files.setPosixFilePermissions(emptyDir, PosixFilePermissions.fromString("rwx------"));
        try {
            InVmOllamaRuntimeClient realClient = InVmOllamaRuntimeClient.forUnixSocket(
                    emptyDir, "ollama.sock", 500, 1000, InVmOllamaRuntimeClient.DEFAULT_ACCELERATOR_LABEL);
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
            check("neg-c2: real UDS InVmOllamaRuntimeClient returns RUNTIME_UNAVAILABLE when socket absent",
                    !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.RUNTIME_UNAVAILABLE
                            && !realClient.isReachable(),
                    "resp=" + r2);
        } finally {
            Files.deleteIfExists(emptyDir);
        }
    }

    private static void testNegativeCaseD_ExpiredOrMismatchedVmSession() {
        Fixture f = new Fixture();

        InferenceRequest wrongSession = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                "vmsess-wrong-id", CONSENT_GEN_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, wrongSession.toJson());
        check("neg-d1: mismatched VM session rejected SESSION_EXPIRED with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.SESSION_EXPIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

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

        InferenceRequest missingConsent = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, "", MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r1 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, missingConsent.toJson());
        check("neg-e1: missing consent rejected CONSENT_REQUIRED with 0 executions",
                !r1.isOk() && r1.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r1 + " calls=" + f.runtime.totalCalls());

        InferenceRequest wrongOpConsent = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                SESSION_ID, CONSENT_LIST_ID, MODEL_ID, SECRET_PROMPT, 51, 0.0, 42);
        InferenceResponse r2 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, wrongOpConsent.toJson());
        check("neg-e2: wrong-operation consent rejected CONSENT_REQUIRED with 0 executions",
                !r2.isOk() && r2.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r2 + " calls=" + f.runtime.totalCalls());

        f.consents.revoke(CONSENT_GEN_ID);
        InferenceResponse r3 = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                f.validGenerateRequest().toJson());
        check("neg-e3: revoked consent rejected CONSENT_REQUIRED with 0 executions",
                !r3.isOk() && r3.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.totalCalls() == 0,
                "resp=" + r3 + " calls=" + f.runtime.totalCalls());
    }

    private static void testUdsTransportGuardrails() throws IOException {
        String[] forbiddenSockets = {
                "/data/local/tmp/ollama.sock",
                "/sdcard/ollama.sock",
                "/storage/emulated/0/ollama.sock",
                "/data/misc/../local/tmp/ollama.sock",
                "/data/user/0/network.awai.murakumo/files/runtime/ollama.sock",
                "/data/user/0/network.awai.inference.broker/files/runtime/../ollama.sock",
                "relative/ollama.sock",
                "http://127.0.0.1:11434"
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
                "/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock");
        check("transport-uds: accepts broker-private unix socket path",
                okSocket.equals("/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock"), okSocket);

        // Permission & symlink enforcement against a live AF_UNIX server socket
        try (MockUnixOllamaServer srv = new MockUnixOllamaServer()) {
            InVmOllamaRuntimeClient client = InVmOllamaRuntimeClient.forUnixSocket(
                    srv.dir, "ollama.sock", 1000, 3000, "In-VM Vulkan (Ollama)");

            // 1. Loose socket permissions (0644) MUST fail closed with 0 handled requests
            Files.setPosixFilePermissions(srv.socketPath, PosixFilePermissions.fromString("rw-r--r--"));
            check("transport-uds-perm1: rejects 0644 socket mode with 0 connects",
                    !client.isReachable() && srv.handledRequests.get() == 0,
                    "handled=" + srv.handledRequests.get());
            Files.setPosixFilePermissions(srv.socketPath, PosixFilePermissions.fromString("rw-------"));

            // 2. Loose parent dir permissions (0755) MUST fail closed with 0 handled requests
            Files.setPosixFilePermissions(srv.dir, PosixFilePermissions.fromString("rwxr-xr-x"));
            check("transport-uds-perm2: rejects 0755 parent directory mode with 0 connects",
                    !client.isReachable() && srv.handledRequests.get() == 0,
                    "handled=" + srv.handledRequests.get());
            Files.setPosixFilePermissions(srv.dir, PosixFilePermissions.fromString("rwx------"));

            // 3. Symlink socket MUST fail closed with 0 handled requests
            Path linkDir = Files.createTempDirectory("al");
            Files.setPosixFilePermissions(linkDir, PosixFilePermissions.fromString("rwx------"));
            Path sockLink = linkDir.resolve("ollama.sock");
            Files.createSymbolicLink(sockLink, srv.socketPath);
            try {
                InVmOllamaRuntimeClient linkClient = InVmOllamaRuntimeClient.forUnixSocket(
                        linkDir, "ollama.sock", 1000, 3000, "In-VM Vulkan (Ollama)");
                check("transport-uds-symlink1: rejects symlink socket with 0 connects",
                        !linkClient.isReachable() && srv.handledRequests.get() == 0,
                        "handled=" + srv.handledRequests.get());
            } finally {
                Files.deleteIfExists(sockLink);
                Files.deleteIfExists(linkDir);
            }

            // 4. Symlink parent dir MUST fail closed with 0 handled requests
            Path holder = Files.createTempDirectory("ah");
            Path dirLink = holder.resolve("rt");
            Files.createSymbolicLink(dirLink, srv.dir);
            try {
                InVmOllamaRuntimeClient dirLinkClient = InVmOllamaRuntimeClient.forUnixSocket(
                        dirLink, "ollama.sock", 1000, 3000, "In-VM Vulkan (Ollama)");
                check("transport-uds-symlink2: rejects symlink parent directory with 0 connects",
                        !dirLinkClient.isReachable() && srv.handledRequests.get() == 0,
                        "handled=" + srv.handledRequests.get());
            } finally {
                Files.deleteIfExists(dirLink);
                Files.deleteIfExists(holder);
            }

            // 5. HTTP 302 redirect over UDS MUST fail closed (never follow redirects)
            srv.forceRedirect = true;
            check("transport-uds-redirect: rejects HTTP 302 redirect over UDS",
                    !client.isReachable(), "accepted redirect");
            srv.forceRedirect = false;
        }
    }

    private static void testPositivePathAndRealUnixSocketRoundTrip() throws IOException {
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

        // 3. Real AF_UNIX 0600 UDS round-trip (zero TCP sockets) — Content-Length & chunked encoding
        try (MockUnixOllamaServer udsOllama = new MockUnixOllamaServer()) {
            InVmOllamaRuntimeClient udsClient = InVmOllamaRuntimeClient.forUnixSocket(
                    udsOllama.dir, "ollama.sock", 1000, 5000, InVmOllamaRuntimeClient.DEFAULT_ACCELERATOR_LABEL);
            RecordingAuditLogger udsAudit = new RecordingAuditLogger();
            InferenceBrokerEngine udsEngine = new InferenceBrokerEngine(
                    f.policy,
                    (uid, hint) -> f.uidMap.get(uid),
                    f.sessions,
                    f.consents,
                    udsClient,
                    udsAudit,
                    f.now::get);

            InferenceResponse liveList = udsEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.MODELS_LIST,
                    f.validListRequest().toJson());
            InferenceResponse liveGen = udsEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                    f.validGenerateRequest().toJson());
            check("pos-3: real AF_UNIX 0600 UDS list + generate succeed (zero TCP sockets)",
                    liveList.isOk() && liveList.getModels().equals(Collections.singletonList(MODEL_ID))
                            && liveGen.isOk() && "Vulkan UDS compute verified".equals(liveGen.getText())
                            && liveGen.getOutputTokens() == 51,
                    "list=" + liveList + " gen=" + liveGen);

            udsOllama.useChunkedForGenerate = true;
            InferenceResponse chunkedGen = udsEngine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE,
                    f.validGenerateRequest().toJson());
            check("pos-3b: real AF_UNIX 0600 UDS handles HTTP/1.1 Transfer-Encoding: chunked",
                    chunkedGen.isOk() && "Vulkan UDS compute verified".equals(chunkedGen.getText())
                            && chunkedGen.getPromptTokens() == 21 && chunkedGen.getOutputTokens() == 51,
                    "chunked=" + chunkedGen);

            boolean udsLeaked = false;
            for (String entry : udsAudit.entries) {
                if (entry.contains(SECRET_PROMPT) || entry.contains("Vulkan UDS compute verified")
                        || entry.contains(CONSENT_GEN_ID) || entry.contains(CONSENT_LIST_ID)) {
                    udsLeaked = true;
                }
            }
            check("privacy-2: UDS audit log leaks zero prompts, outputs, or consent IDs",
                    !udsLeaked && udsAudit.entries.size() >= 3,
                    udsAudit.entries.toString());

            Map<String, Object> brokerStatus = BrokerJson.parseObject(udsEngine.getBrokerStatusJson(UID_MURAKUMO));
            check("pos-4: getBrokerStatusJson exposes UDS backend, accelerator, activeSessionId, remote=false",
                    Boolean.TRUE.equals(brokerStatus.get("ok"))
                            && Boolean.FALSE.equals(brokerStatus.get("remote"))
                            && "android-binder".equals(brokerStatus.get("transport"))
                            && "in-vm-ollama-vulkan-uds".equals(brokerStatus.get("runtimeBackend"))
                            && "In-VM Vulkan (Ollama)".equals(brokerStatus.get("accelerator"))
                            && SESSION_ID.equals(brokerStatus.get("activeSessionId"))
                            && Boolean.TRUE.equals(brokerStatus.get("runtimeReachable")),
                    brokerStatus.toString());

            Map<String, Object> deniedStatus = BrokerJson.parseObject(udsEngine.getBrokerStatusJson(UID_ROGUE_APP));
            check("neg-status: getBrokerStatusJson refuses unapproved caller",
                    Boolean.FALSE.equals(deniedStatus.get("ok")),
                    deniedStatus.toString());
        }
    }

    private static void testPerOperationOneTimeConsentFlow() {
        Fixture f = new Fixture();

        InferenceBrokerEngine.ConsentGrant badCaller = f.engine.issuePerOperationConsent(
                UID_ROGUE_APP, "com.evil.unapproved", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-1: unapproved caller denied UNAUTHORIZED_CALLER",
                !badCaller.isOk() && badCaller.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && f.runtime.totalCalls() == 0,
                badCaller.toString());

        InferenceBrokerEngine.ConsentGrant badModel = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, "unpinned-model", 60_000L);
        check("consent-2: unpinned model denied MODEL_NOT_ALLOWED",
                !badModel.isOk() && badModel.getErrorCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                        && f.runtime.totalCalls() == 0,
                badModel.toString());

        InferenceBrokerEngine.ConsentGrant grant = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-3: valid caller receives one-time consent bound to active session",
                grant.isOk() && grant.getConsentId().startsWith("consent-")
                        && SESSION_ID.equals(grant.getVmSessionId())
                        && MODEL_ID.equals(grant.getModelId())
                        && !grant.toString().contains(grant.getConsentId()),
                grant.toString());

        InferenceRequest oneTimeReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                grant.getVmSessionId(), grant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse first = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, oneTimeReq.toJson());
        check("consent-4: one-time consent succeeds on first generate",
                first.isOk() && SECRET_OUTPUT.equals(first.getText()) && f.runtime.generateCalls.get() == 1,
                first.toString());

        InferenceResponse replay = f.engine.handleJsonRequest(UID_MURAKUMO, InferenceOperation.GENERATE, oneTimeReq.toJson());
        check("consent-5: replaying one-time consent fails closed CONSENT_REQUIRED with 0 extra executions",
                !replay.isOk() && replay.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && f.runtime.generateCalls.get() == 1,
                replay + " calls=" + f.runtime.generateCalls.get());

        boolean leakedConsent = false;
        for (String entry : f.audit.entries) {
            if (entry.contains(grant.getConsentId())) {
                leakedConsent = true;
            }
        }
        check("consent-6: minted consent token never logged in audit trail", !leakedConsent, f.audit.entries.toString());

        f.now.set(f.now.get() + 700_000L);
        InferenceBrokerEngine.ConsentGrant expiredSess = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("consent-7: expired VM session refuses consent issuance SESSION_EXPIRED",
                !expiredSess.isOk() && expiredSess.getErrorCode() == InferenceErrorCode.SESSION_EXPIRED,
                expiredSess.toString());

        InVmOllamaRuntimeClient labeled = InVmOllamaRuntimeClient.forBrokerUnixSocket(
                "/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock",
                "In-VM Vulkan (Ollama · Apple M4 via Binder)");
        check("uds-factory-1: forBrokerUnixSocket sets custom accelerator label and UDS backend",
                "in-vm-ollama-vulkan-uds".equals(labeled.getBackendName())
                        && "In-VM Vulkan (Ollama · Apple M4 via Binder)".equals(labeled.getAcceleratorLabel()),
                labeled.getAcceleratorLabel());
    }

    private static void testUdsSingleWriteFramingAndBufferEfficiency() throws Exception {
        final AtomicInteger writeCalls = new AtomicInteger(0);
        final ByteArrayOutputStream capturedRequest = new ByteArrayOutputStream();
        final String fakeJson = "{\"model\":\"gemma3-4b-local\",\"message\":{\"role\":\"assistant\",\"content\":\"Single write UDS ok\"},\"done\":true,\"prompt_eval_count\":21,\"eval_count\":5}";
        final byte[] fakeResponse = ("HTTP/1.1 200 OK\r\n"
                + "Content-Type: application/json\r\n"
                + "X-Runtime: awai-vulkan-uds\r\n"
                + "Connection: close\r\n"
                + "Content-Length: " + fakeJson.getBytes(StandardCharsets.UTF_8).length + "\r\n\r\n"
                + fakeJson)
                .getBytes(StandardCharsets.UTF_8);

        InVmOllamaRuntimeClient.UnixSocketConnector spyConnector =
                new InVmOllamaRuntimeClient.UnixSocketConnector() {
                    @Override
                    public InVmOllamaRuntimeClient.UnixStreamConnection connect(
                            String socketPath, int connectTimeoutMs, int readTimeoutMs) {
                        return new InVmOllamaRuntimeClient.UnixStreamConnection() {
                            @Override
                            public java.io.InputStream getInputStream() {
                                return new java.io.ByteArrayInputStream(fakeResponse);
                            }

                            @Override
                            public OutputStream getOutputStream() {
                                return new OutputStream() {
                                    @Override
                                    public void write(int b) {
                                        writeCalls.incrementAndGet();
                                        capturedRequest.write(b);
                                    }

                                    @Override
                                    public void write(byte[] b, int off, int len) {
                                        writeCalls.incrementAndGet();
                                        capturedRequest.write(b, off, len);
                                    }
                                };
                            }

                            @Override
                            public void close() {
                            }
                        };
                    }

                    @Override
                    public InVmOllamaRuntimeClient.StatInfo lstat(Path path) {
                        if (path.toString().endsWith("ollama.sock")) {
                            return new InVmOllamaRuntimeClient.StatInfo(0140600, 10156);
                        }
                        return new InVmOllamaRuntimeClient.StatInfo(0040700, 10156);
                    }

                    @Override
                    public int currentProcessUid() {
                        return 10156;
                    }
                };

        InVmOllamaRuntimeClient spyClient = InVmOllamaRuntimeClient.forBrokerUnixSocket(
                "/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock",
                1500,
                5000,
                "In-VM Vulkan (Ollama)",
                spyConnector);
        PinnedModel model = new PinnedModel(MODEL_ID, "gemma3-4b-local", MODEL_SHA256, 256);
        InferenceRuntimeClient.GenerationResult res = spyClient.generate(model, "test prompt", 16, 0.0, 42);
        String sent = capturedRequest.toString(StandardCharsets.UTF_8);
        check("uds-perf-1: POST /api/chat coalesces headers + body into a single UDS write() with zero raw:true",
                writeCalls.get() == 1
                        && sent.startsWith("POST /api/chat HTTP/1.1\r\n")
                        && sent.contains("\r\n\r\n{\"model\":\"gemma3-4b-local\",\"messages\":[{\"role\":\"user\",\"content\":\"test prompt\"}]")
                        && !sent.contains("\"raw\":true")
                        && "Single write UDS ok".equals(res.getText())
                        && res.getPromptTokens() == 21
                        && res.getOutputTokens() == 5,
                "writeCalls=" + writeCalls.get() + " sent=" + sent + " text=" + res.getText());
    }

    private static void testSignerPinInjectionAndReleaseFailClosed() {
        String prodPin = "a1b2c3d4e5f60718293a4b5c6d7e8f90123456789abcdef0123456789abcdef0";
        String drivePin = "99887766554433221100ffeeddccbbaa99887766554433221100ffeeddccbbaa";
        java.util.List<String> pkgs = java.util.Arrays.asList("network.awai.murakumo", "network.itonami.app");

        SignerPinConfig relMissing = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.RELEASE, "", pkgs);
        check("pin-1: RELEASE with empty pin fails closed (0 callers admitted)",
                relMissing.isFailClosed()
                        && "release-pin-missing".equals(relMissing.getRefusalReason())
                        && relMissing.getAllowedCallerPins().isEmpty(),
                relMissing.getRefusalReason());

        SignerPinConfig relDevQa = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.RELEASE, SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256, pkgs);
        check("pin-2: RELEASE with dev-QA debug SHA-256 fails closed",
                relDevQa.isFailClosed()
                        && "release-pin-dev-qa-forbidden".equals(relDevQa.getRefusalReason())
                        && relDevQa.getAllowedCallerPins().isEmpty(),
                relDevQa.getRefusalReason());

        SignerPinConfig relPlaceholder = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.RELEASE,
                "0000000000000000000000000000000000000000000000000000000000000000",
                pkgs);
        check("pin-3: RELEASE with all-zero placeholder fails closed",
                relPlaceholder.isFailClosed()
                        && "release-pin-placeholder-forbidden".equals(relPlaceholder.getRefusalReason()),
                relPlaceholder.getRefusalReason());

        SignerPinConfig relWildcard = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.RELEASE, "*", pkgs);
        check("pin-4: RELEASE with wildcard pin fails closed",
                relWildcard.isFailClosed()
                        && "release-pin-invalid-format".equals(relWildcard.getRefusalReason()),
                relWildcard.getRefusalReason());

        InferenceBrokerPolicy failClosedPolicy = InferenceBrokerPolicy.builder()
                .allowSigners(relDevQa)
                .build();
        check("pin-5: fail-closed RELEASE config admits ZERO callers into policy",
                !failClosedPolicy.isAuthorizedCaller(
                        new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo",
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256))
                        && !failClosedPolicy.isAuthorizedCaller(
                                new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo", prodPin)),
                "failClosedPolicy unexpectedly authorized caller");

        SignerPinConfig relValid = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.RELEASE, prodPin, pkgs);
        InferenceBrokerPolicy validPolicy = InferenceBrokerPolicy.builder().allowSigners(relValid).build();
        check("pin-6: RELEASE with valid injected production pin admits exact package+cert only",
                !relValid.isFailClosed()
                        && validPolicy.isAuthorizedCaller(
                                new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo", prodPin))
                        && !validPolicy.isAuthorizedCaller(
                                new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo",
                                        SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256))
                        && !validPolicy.isAuthorizedCaller(
                                new CallerIdentity(10199, "com.example.rogue", prodPin)),
                "relValid failClosed=" + relValid.isFailClosed());

        SignerPinConfig devQaValid = SignerPinConfig.forProfile(
                SignerPinConfig.BuildProfile.DEV_QA, SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256, pkgs);
        check("pin-7: DEV_QA profile allows dev-QA debug SHA-256 for emulator QA",
                !devQaValid.isFailClosed()
                        && InferenceBrokerPolicy.builder().allowSigners(devQaValid).build().isAuthorizedCaller(
                                new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo",
                                        SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256)),
                "devQaValid failClosed=" + devQaValid.isFailClosed());

        check("pin-8: client broker pin check refuses empty/dev-QA/mismatch in RELEASE & empty in DEV_QA and accepts exact match",
                !SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, "", prodPin)
                        && !SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256)
                        && !SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE, prodPin, drivePin)
                        && SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE, prodPin, prodPin)
                        && !SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.DEV_QA, "", SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256)
                        && SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.DEV_QA,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256),
                "client pin check mismatch");

        SignerPinConfig multiSpec = SignerPinConfig.fromPackagePinSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + prodPin + ",network.awai.drive=" + drivePin);
        InferenceBrokerPolicy multiPolicy = InferenceBrokerPolicy.builder().allowSigners(multiSpec).build();
        check("pin-9: per-package CSV pin spec supports distinct publisher keys per package",
                !multiSpec.isFailClosed()
                        && multiPolicy.isAuthorizedCaller(new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo", prodPin))
                        && !multiPolicy.isAuthorizedCaller(new CallerIdentity(UID_MURAKUMO, "network.awai.murakumo", drivePin))
                        && multiPolicy.isAuthorizedCaller(new CallerIdentity(10200, "network.awai.drive", drivePin)),
                "multiSpec failClosed=" + multiSpec.isFailClosed());

        SignerPinConfig badSpec = SignerPinConfig.fromPackagePinSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + prodPin + ",network.awai.drive=" + SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256);
        check("pin-10: per-package CSV pin spec fails closed if ANY entry uses dev-QA pin in RELEASE",
                badSpec.isFailClosed() && "release-pin-dev-qa-forbidden".equals(badSpec.getRefusalReason()),
                badSpec.getRefusalReason());

        SignerPinConfig providerMissing = SignerPinConfig.forProviderHostSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + prodPin, prodPin);
        SignerPinConfig providerMismatch = SignerPinConfig.forProviderHostSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + prodPin + ",network.awai.providerhost=" + prodPin,
                drivePin);
        SignerPinConfig providerInvalid = SignerPinConfig.forProviderHostSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.providerhost=" + prodPin, "");
        SignerPinConfig providerValid = SignerPinConfig.forProviderHostSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + prodPin + ",network.awai.providerhost=" + prodPin,
                prodPin);
        InferenceBrokerPolicy providerPolicy = InferenceBrokerPolicy.builder()
                .allowSigners(providerValid).build();
        check("pin-11: providerhost pin contract refuses missing/mismatched/empty pins and accepts exact package+cert while retaining existing allowlist",
                providerMissing.isFailClosed()
                        && "providerhost-pin-missing".equals(providerMissing.getRefusalReason())
                        && providerMismatch.isFailClosed()
                        && "providerhost-pin-mismatch".equals(providerMismatch.getRefusalReason())
                        && providerInvalid.isFailClosed()
                        && providerValid != null && !providerValid.isFailClosed()
                        && providerPolicy.isAuthorizedCaller(new CallerIdentity(
                                UID_MURAKUMO, "network.awai.providerhost", prodPin))
                        && providerPolicy.isAuthorizedCaller(new CallerIdentity(
                                UID_MURAKUMO, "network.awai.murakumo", prodPin))
                        && !providerPolicy.isAuthorizedCaller(new CallerIdentity(
                                UID_MURAKUMO, "network.awai.providerhost", drivePin)),
                "providerhost pin contract did not fail closed or retain allowlist");
    }

    private static void testIndependentSignerMutualAuthAndInvalidation() {
        final byte[] brokerCertA = "BROKER-SYNTHETIC-CERT-A-KEY-ROLE".getBytes(StandardCharsets.UTF_8);
        final byte[] murakumoCertB = "MURAKUMO-SYNTHETIC-CERT-B-KEY-ROLE".getBytes(StandardCharsets.UTF_8);
        final byte[] rogueCertC = "ROGUE-SYNTHETIC-CERT-C-UNAPPROVED".getBytes(StandardCharsets.UTF_8);
        final String pinBrokerA = SigningCertValidator.extractSingleCurrentSignerSha256(
                false, new byte[][]{brokerCertA});
        final String pinMurakumoB = SigningCertValidator.extractSingleCurrentSignerSha256(
                false, new byte[][]{murakumoCertB});
        final String pinRogueC = SigningCertValidator.extractSingleCurrentSignerSha256(
                false, new byte[][]{rogueCertC});

        check("indep-1: distinct independent certs A != B extract valid 64-hex digests",
                pinBrokerA != null && pinMurakumoB != null && pinRogueC != null
                        && !pinBrokerA.equals(pinMurakumoB) && !pinMurakumoB.equals(pinRogueC),
                "A=" + pinBrokerA + " B=" + pinMurakumoB);

        // Multi-signer and empty/malformed current signer checks
        check("indep-2: SigningCertValidator rejects multi-signer (hasMultipleSigners=true or length!=1)",
                SigningCertValidator.extractSingleCurrentSignerSha256(true, new byte[][]{murakumoCertB}) == null
                        && SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[][]{murakumoCertB, brokerCertA}) == null
                        && SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[0][]) == null
                        && SigningCertValidator.extractSingleCurrentSignerSha256(false, null) == null
                        && SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[][]{new byte[0]}) == null,
                "multi-signer or empty cert unexpectedly accepted");

        // Broker-side CallerIdentityResolver tests (shared UID, unresolvable UID, cross-user, multi-signer, past-cert-only)
        final int uidValidB = 10201;
        final int uidSameCertA = 10202;
        final int uidShared = 10203;
        final int uidUnresolvable = 10204;
        final int uidCrossUser = 110201;
        final int uidMultiSigner = 10205;
        final int uidPastCertOnly = 10206;
        final int uidRoguePkgValidB = 10207;

        CallerIdentityResolver resolver = new CallerIdentityResolver(new CallerIdentityResolver.PlatformLookup() {
            @Override
            public boolean isSameAndroidUser(int callingUid) {
                return callingUid != uidCrossUser;
            }

            @Override
            public String[] getPackagesForUid(int callingUid) {
                switch (callingUid) {
                    case uidValidB:
                    case uidSameCertA:
                    case uidMultiSigner:
                    case uidPastCertOnly:
                        return new String[]{"network.awai.murakumo"};
                    case uidShared:
                        return new String[]{"network.awai.murakumo", "com.evil.shared"};
                    case uidRoguePkgValidB:
                        return new String[]{"com.evil.unallowlisted"};
                    case uidUnresolvable:
                    default:
                        return new String[0];
                }
            }

            @Override
            public CallerIdentityResolver.CurrentSigners getCurrentApkSigners(String packageName) {
                // Controlled via currentUid hack? Better: distinguish by distinct package names below
                return null;
            }
        });
        check("indep-3: shared UID rejected unconditionally even when declaredPackageHint matches",
                resolver.verifyCallingUid(uidShared, "network.awai.murakumo") == null
                        && resolver.verifyCallingUid(uidShared, null) == null
                        && resolver.verifyCallingUid(uidUnresolvable, null) == null
                        && resolver.verifyCallingUid(-1, null) == null
                        && resolver.verifyCallingUid(uidCrossUser, "network.awai.murakumo") == null,
                "shared/unresolvable/cross-user UID unexpectedly accepted");

        // Full Broker-side engine test with independent pins (Broker=A, Murakumo=B, A != B)
        final AtomicLong now = new AtomicLong(1_800_000_000_000L);
        final Map<Integer, String[]> uidToPkgs = new HashMap<>();
        final Map<String, CallerIdentityResolver.CurrentSigners> pkgToCurrentSigners = new HashMap<>();

        uidToPkgs.put(uidValidB, new String[]{"network.awai.murakumo"});
        uidToPkgs.put(uidSameCertA, new String[]{"network.awai.murakumo.samecert"});
        uidToPkgs.put(uidShared, new String[]{"network.awai.murakumo", "com.evil.shared"});
        uidToPkgs.put(uidMultiSigner, new String[]{"network.awai.murakumo.multi"});
        uidToPkgs.put(uidPastCertOnly, new String[]{"network.awai.murakumo.rotated"});
        uidToPkgs.put(uidRoguePkgValidB, new String[]{"com.evil.unallowlisted"});

        pkgToCurrentSigners.put("network.awai.murakumo",
                new CallerIdentityResolver.CurrentSigners(false, new byte[][]{murakumoCertB}));
        pkgToCurrentSigners.put("network.awai.murakumo.samecert",
                new CallerIdentityResolver.CurrentSigners(false, new byte[][]{brokerCertA}));
        pkgToCurrentSigners.put("network.awai.murakumo.multi",
                new CallerIdentityResolver.CurrentSigners(true, new byte[][]{murakumoCertB, brokerCertA}));
        // Past-cert-only: history would have held murakumoCertB, but current apkContentsSigners holds rogueCertC!
        pkgToCurrentSigners.put("network.awai.murakumo.rotated",
                new CallerIdentityResolver.CurrentSigners(false, new byte[][]{rogueCertC}));
        pkgToCurrentSigners.put("com.evil.unallowlisted",
                new CallerIdentityResolver.CurrentSigners(false, new byte[][]{murakumoCertB}));

        CallerIdentityResolver fullResolver = new CallerIdentityResolver(new CallerIdentityResolver.PlatformLookup() {
            @Override
            public boolean isSameAndroidUser(int callingUid) {
                return callingUid != uidCrossUser;
            }

            @Override
            public String[] getPackagesForUid(int callingUid) {
                return uidToPkgs.get(callingUid);
            }

            @Override
            public CallerIdentityResolver.CurrentSigners getCurrentApkSigners(String packageName) {
                return pkgToCurrentSigners.get(packageName);
            }
        });

        SignerPinConfig brokerPins = SignerPinConfig.fromPackagePinSpec(
                SignerPinConfig.BuildProfile.RELEASE,
                "network.awai.murakumo=" + pinMurakumoB
                        + ",network.awai.murakumo.samecert=" + pinMurakumoB
                        + ",network.awai.murakumo.multi=" + pinMurakumoB
                        + ",network.awai.murakumo.rotated=" + pinMurakumoB);
        InferenceBrokerPolicy indepPolicy = InferenceBrokerPolicy.builder()
                .allowSigners(brokerPins)
                .allowModel(new PinnedModel(MODEL_ID, "gemma3-4b-local", MODEL_SHA256, 256))
                .build();
        InMemoryVmSessionVerifier sessions = new InMemoryVmSessionVerifier(VM_INSTANCE_ID);
        sessions.register(new VmSession(SESSION_ID, VM_INSTANCE_ID, now.get() - 60_000L, now.get() + 600_000L, true, "Vulkan"));
        InMemoryConsentStore consents = new InMemoryConsentStore();
        CountingRuntimeClient runtime = new CountingRuntimeClient();
        RecordingAuditLogger audit = new RecordingAuditLogger();
        InferenceBrokerEngine indepEngine = new InferenceBrokerEngine(
                indepPolicy, fullResolver, sessions, consents, runtime, audit, now::get);

        // Positive: Murakumo signed by independent key B passes consent + generate even though Broker is signed by A
        InferenceBrokerEngine.ConsentGrant okGrant = indepEngine.issuePerOperationConsent(
                uidValidB, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        InferenceResponse okGen = okGrant.isOk()
                ? indepEngine.handleJsonRequest(uidValidB, InferenceOperation.GENERATE,
                        new InferenceRequest(REQ_UUID, InferenceOperation.GENERATE.getWireName(),
                                "network.awai.murakumo", okGrant.getVmSessionId(), okGrant.getConsentId(),
                                MODEL_ID, "hello", 16, 0.0, null).toJson())
                : null;
        check("indep-4: Broker (pin B) accepts independent Murakumo (signed B != Broker A) for consent + generate",
                okGrant.isOk() && okGen != null && okGen.isOk() && runtime.generateCalls.get() == 1,
                "grant=" + okGrant + " gen=" + okGen);
        int callsAfterIndep4 = runtime.totalCalls();

        // Negative: same-cert as Broker (A) rejected when Murakumo pin is B (0 executions, consent denied)
        InferenceBrokerEngine.ConsentGrant sameCertDenied = indepEngine.issuePerOperationConsent(
                uidSameCertA, "network.awai.murakumo.samecert", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        InferenceResponse sameCertGen = indepEngine.handleJsonRequest(
                uidSameCertA, InferenceOperation.GENERATE, "{\"broken\":");
        check("indep-5: Broker rejects caller signed with Broker's own cert A when distinct pin B expected (0 exec)",
                !sameCertDenied.isOk() && sameCertDenied.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && !sameCertGen.isOk() && sameCertGen.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && runtime.generateCalls.get() == 1,
                sameCertDenied + " / " + sameCertGen);

        // Negative: multi-signer APK rejected before consent & inference
        InferenceBrokerEngine.ConsentGrant multiDenied = indepEngine.issuePerOperationConsent(
                uidMultiSigner, "network.awai.murakumo.multi", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("indep-6: Broker rejects multi-signer APK before consent issuance",
                !multiDenied.isOk() && multiDenied.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER,
                multiDenied.toString());

        // Negative: past-cert-only (current signer rotated to C != B) rejected before consent & inference
        InferenceBrokerEngine.ConsentGrant pastDenied = indepEngine.issuePerOperationConsent(
                uidPastCertOnly, "network.awai.murakumo.rotated", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("indep-7: Broker rejects past-cert-only caller whose current apkContentsSigner != pinned B",
                !pastDenied.isOk() && pastDenied.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER,
                pastDenied.toString());

        // Negative: valid Murakumo signer B on non-allowlisted package rejected before consent & inference
        InferenceBrokerEngine.ConsentGrant roguePkgDenied = indepEngine.issuePerOperationConsent(
                uidRoguePkgValidB, "com.evil.unallowlisted", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        InferenceResponse rogueList = indepEngine.handleJsonRequest(
                uidRoguePkgValidB, InferenceOperation.MODELS_LIST, "{}");
        check("indep-8: Broker rejects valid signer B on non-allowlisted package (0 backend executions)",
                !roguePkgDenied.isOk() && roguePkgDenied.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && !rogueList.isOk() && rogueList.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && runtime.totalCalls() == callsAfterIndep4,
                roguePkgDenied + " / " + rogueList);

        // Negative: shared UID rejected before consent & model list
        InferenceBrokerEngine.ConsentGrant sharedDenied = indepEngine.issuePerOperationConsent(
                uidShared, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        InferenceResponse sharedList = indepEngine.handleJsonRequest(
                uidShared, InferenceOperation.MODELS_LIST, "{}");
        check("indep-9: Broker rejects shared-UID caller before consent & model listing (0 backend executions)",
                !sharedDenied.isOk() && sharedDenied.getErrorCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && !sharedList.isOk() && sharedList.getError().getCode() == InferenceErrorCode.UNAUTHORIZED_CALLER
                        && runtime.totalCalls() == callsAfterIndep4,
                sharedDenied + " / " + sharedList);

        // Client-side (Murakumo) BrokerTrustState verification: pre-bind, on-connect, wrong pin, disconnect, package update
        String brokerPkg = "network.awai.inference.broker";
        String brokerCls = "network.awai.inference.broker.android.AwaiInferenceBrokerService";
        BrokerTrustState clientTrust = new BrokerTrustState(
                SignerPinConfig.BuildProfile.RELEASE, pinBrokerA, brokerPkg, brokerCls);

        BrokerTrustState.BrokerIdentitySnapshot snapValidA =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 1L, pinBrokerA, true, true);
        BrokerTrustState.BrokerIdentitySnapshot snapWrongCertB =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 1L, pinMurakumoB, true, true);
        BrokerTrustState.BrokerIdentitySnapshot snapUpgradedV2 =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 2L, pinBrokerA, true, true);
        BrokerTrustState.BrokerIdentitySnapshot snapReinstalledUid =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10199, 1L, pinBrokerA, true, true);
        BrokerTrustState.BrokerIdentitySnapshot snapDisabled =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 1L, pinBrokerA, false, true);

        check("indep-10: Client rejects Broker signed by Murakumo's own cert B when pinned to Broker cert A",
                !clientTrust.recordPreBind(snapWrongCertB) && clientTrust.getConnectedSnapshot() == null,
                "wrong Broker cert B unexpectedly accepted");

        long epochBeforeBind = clientTrust.getInvalidationEpoch();
        boolean preBindOk = clientTrust.recordPreBind(snapValidA);
        boolean wrongCompOnConnect = clientTrust.verifyOnConnect(brokerPkg, "com.evil.FakeService", snapValidA);
        check("indep-11: Client rejects wrong ComponentName on-connect and bumps invalidationEpoch",
                preBindOk && !wrongCompOnConnect
                        && clientTrust.getConnectedSnapshot() == null
                        && clientTrust.getInvalidationEpoch() > epochBeforeBind,
                "wrong component on-connect unexpectedly accepted");

        clientTrust.recordPreBind(snapValidA);
        boolean swappedOnConnect = clientTrust.verifyOnConnect(brokerPkg, brokerCls, snapUpgradedV2);
        check("indep-12: Client rejects Broker version/instance change between pre-bind and on-connect",
                !swappedOnConnect && clientTrust.getConnectedSnapshot() == null,
                "swapped Broker between pre-bind and on-connect unexpectedly accepted");

        boolean preBindOk2 = clientTrust.recordPreBind(snapValidA);
        boolean onConnectOk = clientTrust.verifyOnConnect(brokerPkg, brokerCls, snapValidA);
        boolean unchangedOk = clientTrust.verifyConnectedUnchanged(snapValidA);
        long epochConnected = clientTrust.getInvalidationEpoch();
        check("indep-13: Client accepts Broker signed by independent cert A on both pre-bind and on-connect",
                preBindOk2 && onConnectOk && unchangedOk && clientTrust.getConnectedSnapshot() != null,
                "valid independent Broker A failed pre-bind/on-connect");

        boolean afterUpgrade = clientTrust.verifyConnectedUnchanged(snapUpgradedV2);
        long epochAfterUpgrade = clientTrust.getInvalidationEpoch();
        check("indep-14: Client invalidates cached connection & consent epoch on Broker longVersionCode update",
                !afterUpgrade && clientTrust.getConnectedSnapshot() == null && epochAfterUpgrade > epochConnected,
                "Broker longVersionCode update did not invalidate connection");

        clientTrust.recordPreBind(snapValidA);
        clientTrust.verifyOnConnect(brokerPkg, brokerCls, snapValidA);
        long epochBeforeUidChange = clientTrust.getInvalidationEpoch();
        boolean afterUidChange = clientTrust.verifyConnectedUnchanged(snapReinstalledUid);
        check("indep-15: Client invalidates cached connection & consent epoch on Broker UID change",
                !afterUidChange && clientTrust.getConnectedSnapshot() == null
                        && clientTrust.getInvalidationEpoch() > epochBeforeUidChange,
                "Broker UID change did not invalidate connection");

        clientTrust.recordPreBind(snapValidA);
        clientTrust.verifyOnConnect(brokerPkg, brokerCls, snapValidA);
        long epochBeforeDisable = clientTrust.getInvalidationEpoch();
        boolean afterDisable = clientTrust.verifyConnectedUnchanged(snapDisabled);
        check("indep-16: Client invalidates cached connection on Broker disabled",
                !afterDisable && clientTrust.getConnectedSnapshot() == null
                        && clientTrust.getInvalidationEpoch() > epochBeforeDisable,
                "Broker disable did not invalidate connection");

        clientTrust.recordPreBind(snapValidA);
        clientTrust.verifyOnConnect(brokerPkg, brokerCls, snapValidA);
        long epochBeforeDisc = clientTrust.getInvalidationEpoch();
        clientTrust.invalidate();
        check("indep-17: Service disconnect invalidates connectedSnapshot and bumps consent invalidationEpoch",
                clientTrust.getConnectedSnapshot() == null
                        && clientTrust.getInvalidationEpoch() > epochBeforeDisc,
                "disconnect did not invalidate connection");
    }

    private static void testItonamiDirectCallerVerificationAndConsentIndependence() {
        final int uidItonami = 10202;
        final int uidMurakumo = 10201;
        final byte[] itonamiCert = "SYNTHETIC-ITONAMI-PUBLISHER-CERT-C".getBytes(StandardCharsets.UTF_8);
        final byte[] murakumoCert = "SYNTHETIC-MURAKUMO-PUBLISHER-CERT-B".getBytes(StandardCharsets.UTF_8);
        final String itonamiPin = SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[][] { itonamiCert });
        final String murakumoPin = SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[][] { murakumoCert });

        final String pinSpec = "network.awai.murakumo=" + murakumoPin + ",network.itonami.app=" + itonamiPin;
        SignerPinConfig pinConfig = SignerPinConfig.fromPackagePinSpec(
                SignerPinConfig.BuildProfile.RELEASE, pinSpec);
        InferenceBrokerPolicy policy = InferenceBrokerPolicy.builder()
                .allowSigners(pinConfig)
                .allowModel(new PinnedModel(MODEL_ID, MODEL_ID, MODEL_SHA256, 256))
                .build();

        CallerIdentityResolver resolver = new CallerIdentityResolver(new CallerIdentityResolver.PlatformLookup() {
            @Override
            public boolean isSameAndroidUser(int callingUid) {
                return true;
            }

            @Override
            public String[] getPackagesForUid(int callingUid) {
                if (callingUid == uidItonami) return new String[] { "network.itonami.app" };
                if (callingUid == uidMurakumo) return new String[] { "network.awai.murakumo" };
                return null;
            }

            @Override
            public CallerIdentityResolver.CurrentSigners getCurrentApkSigners(String packageName) {
                if ("network.itonami.app".equals(packageName)) {
                    return new CallerIdentityResolver.CurrentSigners(false, new byte[][] { itonamiCert });
                }
                if ("network.awai.murakumo".equals(packageName)) {
                    return new CallerIdentityResolver.CurrentSigners(false, new byte[][] { murakumoCert });
                }
                return null;
            }
        });

        CountingRuntimeClient runtime = new CountingRuntimeClient();
        InMemoryVmSessionVerifier sessions = new InMemoryVmSessionVerifier(VM_INSTANCE_ID);
        AtomicLong now = new AtomicLong(1_760_000_000_000L);
        sessions.register(new VmSession(SESSION_ID, VM_INSTANCE_ID, now.get() - 10_000L, now.get() + 600_000L, true, "Apple M4"));
        InMemoryConsentStore consents = new InMemoryConsentStore();
        RecordingAuditLogger audit = new RecordingAuditLogger();
        InferenceBrokerEngine engine = new InferenceBrokerEngine(
                policy, resolver::verifyCallingUid, sessions, consents, runtime, audit, now::get);

        // 1. Itonami status probe succeeds without granting inference consent (0 runtime calls).
        String statusJson = engine.getBrokerStatusJson(uidItonami);
        check("itonami-1: direct Itonami status probe succeeds alongside Murakumo with 0 runtime generate calls",
                statusJson.contains("\"ok\":true") && statusJson.contains("\"runtimeReachable\":true")
                        && statusJson.contains(MODEL_ID) && runtime.generateCalls.get() == 0,
                statusJson);

        // 2. Without per-operation user consent (e.g. Deny/Cancel), generate fails closed with 0 executions.
        InferenceRequest noConsentReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.itonami.app",
                SESSION_ID, "consent-not-granted", MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse denied = engine.handleJsonRequest(uidItonami, InferenceOperation.GENERATE, noConsentReq.toJson());
        check("itonami-2: generate without per-operation consent fails closed CONSENT_REQUIRED with 0 executions",
                !denied.isOk() && denied.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && runtime.generateCalls.get() == 0,
                denied + " calls=" + runtime.generateCalls.get());

        // 3. Per-operation consent minted for Itonami succeeds exactly once, and cannot be used by Murakumo.
        InferenceBrokerEngine.ConsentGrant grant = engine.issuePerOperationConsent(
                uidItonami, "network.itonami.app", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        check("itonami-3: Itonami per-operation consent grant succeeds",
                grant.isOk() && grant.getConsentId() != null && !grant.getConsentId().isEmpty(),
                grant.toString());

        InferenceRequest crossPkgReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                grant.getVmSessionId(), grant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse crossPkgResp = engine.handleJsonRequest(uidMurakumo, InferenceOperation.GENERATE, crossPkgReq.toJson());
        check("itonami-4: Itonami consent cannot be consumed by Murakumo (0 executions)",
                !crossPkgResp.isOk() && crossPkgResp.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                        && runtime.generateCalls.get() == 0,
                crossPkgResp.toString());

        InferenceRequest validItonamiReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.itonami.app",
                grant.getVmSessionId(), grant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse okResp = engine.handleJsonRequest(uidItonami, InferenceOperation.GENERATE, validItonamiReq.toJson());
        check("itonami-5: authenticated Itonami generate with per-operation consent succeeds (1 execution)",
                okResp.isOk() && SECRET_OUTPUT.equals(okResp.getText()) && runtime.generateCalls.get() == 1,
                okResp.toString());

        // 4. Fail-closed default BrokerBuildConfig refuses Itonami (0 callers admitted).
        SignerPinConfig emptyConfig = SignerPinConfig.fromPackagePinSpec(
                SignerPinConfig.BuildProfile.RELEASE, "");
        InferenceBrokerPolicy emptyPolicy = InferenceBrokerPolicy.builder().allowSigners(emptyConfig).build();
        check("itonami-6: fail-closed empty Broker allowlist refuses network.itonami.app",
                emptyConfig.isFailClosed()
                        && !emptyPolicy.isAuthorizedCaller(new CallerIdentity(uidItonami, "network.itonami.app", itonamiPin)),
                emptyConfig.getRefusalReason());
    }

    private static void testBindRegistrationVsConnectedStateAndExactOnceUnbind() {
        final byte[] brokerCert = "SYNTHETIC-BROKER-SLICE43-CERT".getBytes(StandardCharsets.UTF_8);
        final String brokerPin = SigningCertValidator.extractSingleCurrentSignerSha256(false, new byte[][]{brokerCert});
        final String brokerPkg = "network.awai.inference.broker";
        final String brokerCls = "network.awai.inference.broker.android.AwaiInferenceBrokerService";
        final BrokerTrustState.BrokerIdentitySnapshot snapV1 =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 1L, brokerPin, true, true);
        final BrokerTrustState.BrokerIdentitySnapshot snapV2 =
                new BrokerTrustState.BrokerIdentitySnapshot(brokerPkg, 10156, 2L, brokerPin, true, true);

        // Helper harness mirroring AwaiInferenceBrokerClient's exact bind/disconnect/close contract.
        final class SimulatedBinderHandle {
            final BrokerTrustState state = new BrokerTrustState(
                    SignerPinConfig.BuildProfile.RELEASE, brokerPin, brokerPkg, brokerCls);
            final AtomicInteger unbindCount = new AtomicInteger(0);
            final AtomicInteger remoteExecutions = new AtomicInteger(0);
            Runnable disconnectListener;

            boolean bind(boolean bindServiceResult, boolean deliverConnect) {
                if (!state.recordPreBind(snapV1)) {
                    return false;
                }
                if (!state.markBindInitiated()) {
                    return false;
                }
                if (!bindServiceResult) {
                    state.markDisconnected();
                    if (state.consumePendingUnbind()) {
                        unbindCount.incrementAndGet();
                    }
                    return false;
                }
                if (deliverConnect) {
                    return state.verifyOnConnect(brokerPkg, brokerCls, snapV1);
                }
                return true;
            }

            void onServiceDisconnected() {
                state.markDisconnected();
                if (disconnectListener != null) {
                    disconnectListener.run();
                }
            }

            void onBindingDied() {
                state.markDisconnected();
                if (disconnectListener != null) {
                    disconnectListener.run();
                }
            }

            void onNullBinding() {
                state.markDisconnected();
                if (disconnectListener != null) {
                    disconnectListener.run();
                }
            }

            boolean executeStaleCheck() {
                if (!state.isConnected()) {
                    return false;
                }
                remoteExecutions.incrementAndGet();
                return true;
            }

            void close() {
                disconnectListener = null;
                if (state.closeAndConsumeUnbind()) {
                    unbindCount.incrementAndGet();
                }
            }
        }

        // 1a. After onServiceDisconnected, bindRegistered stays true until close() calls unbindService exactly once.
        SimulatedBinderHandle hDisc = new SimulatedBinderHandle();
        check("unbind-1a: connected handle starts with bindRegistered=true and connected=true",
                hDisc.bind(true, true) && hDisc.state.isBindRegistered() && hDisc.state.isConnected(),
                "bindRegistered=" + hDisc.state.isBindRegistered() + " connected=" + hDisc.state.isConnected());
        long epochBeforeDisc = hDisc.state.getInvalidationEpoch();
        hDisc.onServiceDisconnected();
        check("unbind-1b: onServiceDisconnected clears connected + bumps epoch WITHOUT clearing bindRegistered",
                !hDisc.state.isConnected() && hDisc.state.isBindRegistered()
                        && hDisc.state.getInvalidationEpoch() > epochBeforeDisc
                        && hDisc.unbindCount.get() == 0,
                "connected=" + hDisc.state.isConnected() + " bindReg=" + hDisc.state.isBindRegistered()
                        + " unbinds=" + hDisc.unbindCount.get());
        hDisc.close();
        check("unbind-1c: close() after onServiceDisconnected calls unbindService strictly once (count==1)",
                hDisc.unbindCount.get() == 1 && !hDisc.state.isBindRegistered() && hDisc.state.isClosed(),
                "unbinds=" + hDisc.unbindCount.get());

        // 1b. After onBindingDied (with listener calling close() + extra cleanup close()), count == 1.
        SimulatedBinderHandle hDied = new SimulatedBinderHandle();
        hDied.disconnectListener = hDied::close;
        hDied.bind(true, true);
        hDied.onBindingDied();
        hDied.close(); // repeated close on cleanup
        check("unbind-2: onBindingDied + listener close() + extra close() calls unbindService strictly once (count==1)",
                hDied.unbindCount.get() == 1 && !hDied.state.isBindRegistered() && !hDied.state.isConnected(),
                "unbinds=" + hDied.unbindCount.get());

        // 1c. After onNullBinding, close() calls unbindService strictly once (count == 1).
        SimulatedBinderHandle hNull = new SimulatedBinderHandle();
        hNull.bind(true, false);
        long epochBeforeNull = hNull.state.getInvalidationEpoch();
        hNull.onNullBinding();
        check("unbind-3a: onNullBinding keeps bindRegistered=true and bumps epoch",
                !hNull.state.isConnected() && hNull.state.isBindRegistered()
                        && hNull.state.getInvalidationEpoch() > epochBeforeNull,
                "bindReg=" + hNull.state.isBindRegistered());
        hNull.close();
        hNull.close();
        check("unbind-3b: close() twice after onNullBinding calls unbindService strictly once (count==1)",
                hNull.unbindCount.get() == 1 && !hNull.state.isBindRegistered(),
                "unbinds=" + hNull.unbindCount.get());

        // 2. Calling close() twice on an active connected handle is 100% idempotent (count == 1).
        SimulatedBinderHandle hDoubleClose = new SimulatedBinderHandle();
        hDoubleClose.bind(true, true);
        hDoubleClose.close();
        hDoubleClose.close();
        check("unbind-4: calling close() twice on connected handle calls unbindService strictly once (count==1)",
                hDoubleClose.unbindCount.get() == 1 && !hDoubleClose.state.isBindRegistered()
                        && !hDoubleClose.state.isConnected(),
                "unbinds=" + hDoubleClose.unbindCount.get());

        // 2b. bindService() returning false cleans up immediately (count == 1) and subsequent close() is a no-op.
        SimulatedBinderHandle hBindFail = new SimulatedBinderHandle();
        boolean failBindResult = hBindFail.bind(false, false);
        hBindFail.close();
        check("unbind-5: bindService()==false cleans up once and subsequent close() does not double-unbind (count==1)",
                !failBindResult && hBindFail.unbindCount.get() == 1 && !hBindFail.state.isBindRegistered(),
                "unbinds=" + hBindFail.unbindCount.get());

        // 2c. close() on a never-bound handle (e.g. resolveConsentIntent helper) calls unbindService 0 times.
        SimulatedBinderHandle hNeverBound = new SimulatedBinderHandle();
        hNeverBound.close();
        check("unbind-6: close() on never-bound handle calls unbindService 0 times",
                hNeverBound.unbindCount.get() == 0 && hNeverBound.state.isClosed(),
                "unbinds=" + hNeverBound.unbindCount.get());

        // 3. Stale handle after disconnect / package-update fails closed with 0 executions and invalidates consent epoch.
        SimulatedBinderHandle hStale = new SimulatedBinderHandle();
        hStale.bind(true, true);
        long epochConnected = hStale.state.getInvalidationEpoch();
        boolean pkgChanged = hStale.state.verifyConnectedUnchanged(snapV2);
        long epochAfterPkg = hStale.state.getInvalidationEpoch();
        boolean staleExec1 = hStale.executeStaleCheck();
        hStale.close();
        boolean staleExec2 = hStale.executeStaleCheck();
        boolean lateConnectAfterClose = hStale.state.verifyOnConnect(brokerPkg, brokerCls, snapV1);
        check("unbind-7: stale handle after package update/close fails closed (0 executions), bumps epoch, rejects late connect, unbinds once",
                !pkgChanged && epochAfterPkg > epochConnected
                        && !staleExec1 && !staleExec2 && hStale.remoteExecutions.get() == 0
                        && !lateConnectAfterClose && !hStale.state.isConnected()
                        && hStale.unbindCount.get() == 1,
                "execs=" + hStale.remoteExecutions.get() + " unbinds=" + hStale.unbindCount.get());

        // 3b. Broker restart / session rotation after disconnect invalidates pre-disconnect consent (fresh consent required).
        Fixture f = new Fixture();
        InferenceBrokerEngine.ConsentGrant preDiscGrant = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        // Simulate Broker process restart: old VM session invalidated / new VM session registered.
        f.sessions.invalidate(SESSION_ID);
        String newSessionId = "vmsess-2026-12-08-reconnected";
        long t = f.now.get();
        f.sessions.register(new VmSession(newSessionId, VM_INSTANCE_ID, t - 1_000L, t + 600_000L, true, "Apple M4"));

        InferenceRequest staleConsentReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                preDiscGrant.getVmSessionId(), preDiscGrant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse staleResp = f.engine.handleJsonRequest(
                UID_MURAKUMO, InferenceOperation.GENERATE, staleConsentReq.toJson());
        check("unbind-8a: pre-disconnect consent fails closed after reconnect with 0 runtime executions",
                !staleResp.isOk() && staleResp.getError().getCode() == InferenceErrorCode.SESSION_EXPIRED
                        && f.runtime.generateCalls.get() == 0,
                "resp=" + staleResp + " calls=" + f.runtime.generateCalls.get());

        InferenceBrokerEngine.ConsentGrant freshGrant = f.engine.issuePerOperationConsent(
                UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
        InferenceRequest freshReq = new InferenceRequest(
                REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                freshGrant.getVmSessionId(), freshGrant.getConsentId(), MODEL_ID, SECRET_PROMPT, 32, 0.0, null);
        InferenceResponse freshResp = f.engine.handleJsonRequest(
                UID_MURAKUMO, InferenceOperation.GENERATE, freshReq.toJson());
        check("unbind-8b: fresh per-operation consent after reconnect executes exactly once (count==1)",
                freshGrant.isOk() && newSessionId.equals(freshGrant.getVmSessionId())
                        && freshResp.isOk() && f.runtime.generateCalls.get() == 1,
                "grant=" + freshGrant + " resp=" + freshResp + " calls=" + f.runtime.generateCalls.get());
    }

    private static void testAwai4361ModelCheckLoadedUnloadAndStructuredChat() throws Exception {
        Fixture f = new Fixture();
        try (MockUnixOllamaServer udsOllama = new MockUnixOllamaServer()) {
            InVmOllamaRuntimeClient udsClient = InVmOllamaRuntimeClient.forUnixSocket(
                    udsOllama.dir, "ollama.sock", 1500, 5000, "In-VM Vulkan (Ollama)");
            InferenceBrokerEngine udsEngine = new InferenceBrokerEngine(
                    f.policy,
                    (uid, hint) -> f.uidMap.get(uid),
                    f.sessions,
                    f.consents,
                    udsClient,
                    f.audit,
                    f.now::get);

            Map<String, Object> stBefore = BrokerJson.parseObject(udsEngine.getBrokerStatusJson(UID_MURAKUMO));
            check("awai4361-status-1: status exposes policy-intersected allowedModels and loadedModels",
                    Boolean.TRUE.equals(stBefore.get("ok"))
                            && Collections.singletonList(MODEL_ID).equals(stBefore.get("allowedModels"))
                            && Collections.singletonList(MODEL_ID).equals(stBefore.get("loadedModels")),
                    stBefore.toString());

            InferenceBrokerEngine.ConsentGrant loadedGrant = udsEngine.issuePerOperationConsent(
                    UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.LOADED_MODELS_LIST, "", 60_000L);
            InferenceRequest loadedReq = new InferenceRequest(
                    REQ_UUID, InferenceOperation.LOADED_MODELS_LIST.getWireName(), "network.awai.murakumo",
                    loadedGrant.getVmSessionId(), loadedGrant.getConsentId(), null, null, 0, 0.0, null);
            InferenceResponse loadedResp = udsEngine.handleJsonRequest(
                    UID_MURAKUMO, InferenceOperation.LOADED_MODELS_LIST, loadedReq.toJson());
            check("awai4361-loaded-1: getLoadedModels returns policy-pinned loaded model from /api/ps",
                    loadedResp.isOk() && Collections.singletonList(MODEL_ID).equals(loadedResp.getModels()),
                    loadedResp.toString());

            InferenceRequest noConsentUnload = new InferenceRequest(
                    REQ_UUID, InferenceOperation.MODEL_UNLOAD.getWireName(), "network.awai.murakumo",
                    SESSION_ID, "consent-missing", MODEL_ID, null, 0, 0.0, null);
            InferenceResponse deniedUnload = udsEngine.handleJsonRequest(
                    UID_MURAKUMO, InferenceOperation.MODEL_UNLOAD, noConsentUnload.toJson());
            check("awai4361-unload-1: unloadModel without consent fails closed CONSENT_REQUIRED",
                    !deniedUnload.isOk() && deniedUnload.getError().getCode() == InferenceErrorCode.CONSENT_REQUIRED
                            && udsOllama.modelLoaded,
                    deniedUnload.toString());

            InferenceBrokerEngine.ConsentGrant unloadGrant = udsEngine.issuePerOperationConsent(
                    UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.MODEL_UNLOAD, MODEL_ID, 60_000L);
            InferenceRequest unloadReq = new InferenceRequest(
                    REQ_UUID, InferenceOperation.MODEL_UNLOAD.getWireName(), "network.awai.murakumo",
                    unloadGrant.getVmSessionId(), unloadGrant.getConsentId(), MODEL_ID, null, 0, 0.0, null);
            InferenceResponse unloadResp = udsEngine.handleJsonRequest(
                    UID_MURAKUMO, InferenceOperation.MODEL_UNLOAD, unloadReq.toJson());
            Map<String, Object> stAfterUnload = BrokerJson.parseObject(udsEngine.getBrokerStatusJson(UID_MURAKUMO));
            check("awai4361-unload-2: unloadModel sends keep_alive:0 and clears /api/ps loadedModels",
                    unloadResp.isOk()
                            && udsOllama.lastUnloadBody.contains("\"keep_alive\":0")
                            && !udsOllama.modelLoaded
                            && Collections.emptyList().equals(stAfterUnload.get("loadedModels")),
                    "resp=" + unloadResp + " body=" + udsOllama.lastUnloadBody + " status=" + stAfterUnload);

            InferenceBrokerEngine.ConsentGrant chatGrant = udsEngine.issuePerOperationConsent(
                    UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
            java.util.List<InferenceRequest.ChatMessage> turns = Arrays.asList(
                    new InferenceRequest.ChatMessage("user", "Hello"),
                    new InferenceRequest.ChatMessage("assistant", "Hi there"),
                    new InferenceRequest.ChatMessage("user", "Capital of Japan?"));
            InferenceRequest chatReq = new InferenceRequest(
                    REQ_UUID, InferenceOperation.GENERATE.getWireName(), "network.awai.murakumo",
                    chatGrant.getVmSessionId(), chatGrant.getConsentId(), MODEL_ID, null, turns, 32, 0.0, 7);
            InferenceResponse chatResp = udsEngine.handleJsonRequest(
                    UID_MURAKUMO, InferenceOperation.GENERATE, chatReq.toJson());
            check("awai4361-chat-1: structured multi-turn messages post cleanly to /api/chat with zero raw:true",
                    chatResp.isOk()
                            && "Vulkan UDS compute verified".equals(chatResp.getText())
                            && udsOllama.lastChatBody.contains("\"role\":\"assistant\",\"content\":\"Hi there\"")
                            && udsOllama.lastChatBody.contains("\"content\":\"Capital of Japan?\"")
                            && !udsOllama.lastChatBody.contains("\"raw\":true"),
                    "resp=" + chatResp + " body=" + udsOllama.lastChatBody);

            boolean invalidRoleRejected = false;
            try {
                InferenceRequest.parseJson("{\"schema\":\"awai.vm.inference.request.v1\",\"requestId\":\"" + REQ_UUID
                        + "\",\"operation\":\"inference.generate\",\"vmSessionId\":\"" + SESSION_ID
                        + "\",\"consentId\":\"consent-x\",\"modelId\":\"" + MODEL_ID
                        + "\",\"messages\":[{\"role\":\"tool\",\"content\":\"nope\"}],\"maxTokens\":16}");
            } catch (IllegalArgumentException expected) {
                invalidRoleRejected = true;
            }
            check("awai4361-chat-2: unrecognized chat role fails closed", invalidRoleRejected, "accepted invalid role");

            udsOllama.modelInstalled = false;
            Map<String, Object> stMissing = BrokerJson.parseObject(udsEngine.getBrokerStatusJson(UID_MURAKUMO));
            InferenceBrokerEngine.ConsentGrant missingGrant = udsEngine.issuePerOperationConsent(
                    UID_MURAKUMO, "network.awai.murakumo", InferenceOperation.GENERATE, MODEL_ID, 60_000L);
            InferenceResponse missingGen = udsEngine.handleJsonRequest(
                    UID_MURAKUMO, InferenceOperation.GENERATE, f.validGenerateRequest().toJson());
            check("awai4361-listcheck-1: uninstalled pinned model omitted from status and rejected MODEL_NOT_ALLOWED",
                    Collections.emptyList().equals(stMissing.get("allowedModels"))
                            && !missingGrant.isOk() && missingGrant.getErrorCode() == InferenceErrorCode.MODEL_NOT_ALLOWED
                            && !missingGen.isOk() && missingGen.getError().getCode() == InferenceErrorCode.MODEL_NOT_ALLOWED,
                    "status=" + stMissing + " grant=" + missingGrant + " gen=" + missingGen);
        }
    }

    public static void main(String[] args) throws Exception {
        testNegativeCaseA_UnapprovedCallerAndWrongCert();
        testNegativeCaseB_TamperedDiscoveryAndUrlInjection();
        testNegativeCaseC_DisconnectedRuntimeNoCloudFallback();
        testNegativeCaseD_ExpiredOrMismatchedVmSession();
        testNegativeCaseE_MissingRevokedOrMismatchedConsent();
        testUdsTransportGuardrails();
        testPositivePathAndRealUnixSocketRoundTrip();
        testPerOperationOneTimeConsentFlow();
        testUdsSingleWriteFramingAndBufferEfficiency();
        testSignerPinInjectionAndReleaseFailClosed();
        testIndependentSignerMutualAuthAndInvalidation();
        testItonamiDirectCallerVerificationAndConsentIndependence();
        testBindRegistrationVsConnectedStateAndExactOnceUnbind();
        testAwai4361ModelCheckLoadedUnloadAndStructuredChat();

        System.out.println("SUMMARY: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }
}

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
            }

            OutputStream out = Channels.newOutputStream(client);
            if (forceRedirect) {
                String resp = "HTTP/1.1 302 Found\r\nLocation: http://evil.example/\r\nContent-Length: 0\r\nConnection: close\r\n\r\n";
                out.write(resp.getBytes(StandardCharsets.US_ASCII));
                out.flush();
                return;
            }
            if (reqLine.startsWith("GET /api/tags ")) {
                byte[] payload = "{\"models\":[{\"name\":\"gemma3-4b-local:latest\"}]}"
                        .getBytes(StandardCharsets.UTF_8);
                String headers = "HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: "
                        + payload.length + "\r\nConnection: close\r\n\r\n";
                out.write(headers.getBytes(StandardCharsets.US_ASCII));
                out.write(payload);
                out.flush();
            } else if (reqLine.startsWith("POST /api/generate ")) {
                byte[] payload = ("{\"model\":\"gemma3-4b-local\",\"response\":\"Vulkan UDS compute verified\","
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
        final String fakeJson = "{\"model\":\"gemma3-4b-local\",\"response\":\"Single write UDS ok\",\"done\":true,\"prompt_eval_count\":21,\"eval_count\":5}";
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
        check("uds-perf-1: POST /api/generate coalesces headers + body into a single UDS write()",
                writeCalls.get() == 1
                        && sent.startsWith("POST /api/generate HTTP/1.1\r\n")
                        && sent.contains("\r\n\r\n{\"model\":\"gemma3-4b-local\"")
                        && "Single write UDS ok".equals(res.getText())
                        && res.getPromptTokens() == 21
                        && res.getOutputTokens() == 5,
                "writeCalls=" + writeCalls.get() + " text=" + res.getText());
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

        check("pin-8: client broker pin check refuses empty/dev-QA/mismatch in RELEASE and accepts exact match",
                !SignerPinConfig.isValidBrokerSignerPin(SignerPinConfig.BuildProfile.RELEASE, "", prodPin)
                        && !SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256,
                                SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256)
                        && !SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE, prodPin, drivePin)
                        && SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.RELEASE, prodPin, prodPin)
                        && SignerPinConfig.isValidBrokerSignerPin(
                                SignerPinConfig.BuildProfile.DEV_QA, "", SignerPinConfig.DEV_QA_DEBUG_SIGNER_SHA256),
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

        System.out.println("SUMMARY: " + passed + " passed, " + failed + " failed");
        if (failed > 0) {
            System.exit(1);
        }
    }
}

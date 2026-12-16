package network.awai.inference.broker;

import java.io.BufferedInputStream;
import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.File;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.lang.reflect.Constructor;
import java.lang.reflect.Field;
import java.lang.reflect.InvocationTargetException;
import java.lang.reflect.Method;
import java.net.ProtocolFamily;
import java.net.SocketAddress;
import java.net.SocketTimeoutException;
import java.net.StandardProtocolFamily;
import java.nio.ByteBuffer;
import java.nio.channels.SelectionKey;
import java.nio.channels.Selector;
import java.nio.channels.SocketChannel;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.LinkOption;
import java.nio.file.Path;
import java.nio.file.Paths;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Locale;
import java.util.Map;
import java.util.regex.Pattern;

/**
 * In-VM local-only Vulkan inference runtime client over a broker-owned 0600 Unix Domain Socket.
 *
 * Security invariants (AWAI-4309 v0.3):
 * - Zero TCP/IP sockets, zero loopback port usage, zero android.permission.INTERNET.
 * - Transports HTTP/1.1 JSON exclusively over a filesystem AF_UNIX socket inside the broker's
 *   private app directory (e.g. /data/user/0/network.awai.inference.broker/files/runtime/ollama.sock).
 * - Rejects /data/local/tmp, /sdcard, /storage, /mnt, relative paths, path traversal (".."),
 *   symlinks, non-0700 parent directories, non-0600 sockets, non-socket files, and UID mismatches.
 * - Fixed endpoint allowlist (/api/tags and /api/generate only); rejects HTTP redirects and
 *   non-2xx responses; bounds header and response sizes; zero cloud fallback.
 * - Never logs prompts, responses, or tokens.
 */
public final class InVmOllamaRuntimeClient implements InferenceRuntimeClient {
    public static final String DEFAULT_RUNTIME_SUBDIR = "runtime";
    public static final String DEFAULT_SOCKET_FILENAME = "ollama.sock";
    public static final String DEFAULT_ANDROID_SOCKET_PATH =
            "/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock";
    public static final String DEFAULT_ACCELERATOR_LABEL = "In-VM Vulkan (Ollama)";
    public static final int DEFAULT_CONNECT_TIMEOUT_MS = 1500;
    public static final int DEFAULT_READ_TIMEOUT_MS = 60000;

    private static final int IO_BUFFER_BYTES = 16384;
    private static final int MAX_HEADER_LINE_BYTES = 4096;
    private static final int MAX_HEADER_BYTES = 16384;
    private static final int MAX_RESPONSE_BYTES = 131072;
    private static final int MAX_UNIX_PATH_BYTES = 103;
    private static final int S_IFMT = 0170000;
    private static final int S_IFDIR = 0040000;
    private static final int S_IFLNK = 0120000;
    private static final int S_IFSOCK = 0140000;
    private static final int PERM_MASK = 0777;
    private static final int REQUIRED_DIR_MODE = 0700;
    private static final int REQUIRED_SOCKET_MODE = 0600;

    private static final Pattern ANDROID_BROKER_PRIVATE_PREFIX = Pattern.compile(
            "^/data/(?:user/[0-9]+|data)/network\\.awai\\.inference\\.broker/files/.+");
    private static final Pattern SAFE_SOCKET_NAME = Pattern.compile("^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$");

    /**
     * Platform-specific AF_UNIX stream connection abstraction so Android builds use
     * android.net.LocalSocket directly while host JDK 16+/21 tests use NIO AF_UNIX SocketChannel.
     */
    public interface UnixStreamConnection extends Closeable {
        InputStream getInputStream() throws IOException;

        OutputStream getOutputStream() throws IOException;
    }

    public interface UnixSocketConnector {
        UnixStreamConnection connect(String socketPath, int connectTimeoutMs, int readTimeoutMs)
                throws IOException;

        /**
         * Returns non-symlink lstat metadata for {@code path}.
         */
        StatInfo lstat(Path path) throws IOException;

        /**
         * Returns the current process UID, or {@code -1} if unavailable on this platform.
         */
        int currentProcessUid();
    }

    public static final class StatInfo {
        private final int mode;
        private final int uid;

        public StatInfo(int mode, int uid) {
            this.mode = mode;
            this.uid = uid;
        }

        public int getMode() {
            return mode;
        }

        public int getUid() {
            return uid;
        }

        public boolean isSymlink() {
            return (mode & S_IFMT) == S_IFLNK;
        }

        public boolean isDirectory() {
            return (mode & S_IFMT) == S_IFDIR;
        }

        public boolean isSocket() {
            return (mode & S_IFMT) == S_IFSOCK;
        }

        public int permissionBits() {
            return mode & PERM_MASK;
        }
    }

    private final Path privateDir;
    private final Path socketPath;
    private final int connectTimeoutMs;
    private final int readTimeoutMs;
    private final String acceleratorLabel;
    private final UnixSocketConnector connector;

    private InVmOllamaRuntimeClient(
            Path privateDir,
            Path socketPath,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceleratorLabel,
            UnixSocketConnector connector) {
        if (connectTimeoutMs < 100 || connectTimeoutMs > 30000) {
            throw new IllegalArgumentException("connectTimeoutMs out of range");
        }
        if (readTimeoutMs < 200 || readTimeoutMs > 120000) {
            throw new IllegalArgumentException("readTimeoutMs out of range");
        }
        this.privateDir = privateDir;
        this.socketPath = socketPath;
        this.connectTimeoutMs = connectTimeoutMs;
        this.readTimeoutMs = readTimeoutMs;
        String cleanLabel = acceleratorLabel == null ? "" : acceleratorLabel.trim();
        this.acceleratorLabel = cleanLabel.isEmpty() ? DEFAULT_ACCELERATOR_LABEL : cleanLabel;
        this.connector = connector != null ? connector : PlatformUnixSocketConnector.INSTANCE;
    }

    /**
     * Default Android broker-private UDS endpoint (/data/user/0/network.awai.inference.broker/files/runtime/ollama.sock).
     */
    public static InVmOllamaRuntimeClient defaultLocal() {
        return forBrokerUnixSocket(DEFAULT_ANDROID_SOCKET_PATH, DEFAULT_ACCELERATOR_LABEL);
    }

    /**
     * Creates a client strictly bound to a broker-private Android UDS path inside
     * /data/user/&lt;userId&gt;/network.awai.inference.broker/files/ (or /data/data/.../files/).
     */
    public static InVmOllamaRuntimeClient forBrokerUnixSocket(String socketPath, String acceleratorLabel) {
        return forBrokerUnixSocket(
                socketPath,
                DEFAULT_CONNECT_TIMEOUT_MS,
                DEFAULT_READ_TIMEOUT_MS,
                acceleratorLabel,
                null);
    }

    public static InVmOllamaRuntimeClient forBrokerUnixSocket(
            String socketPath,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceleratorLabel,
            UnixSocketConnector connector) {
        String validated = validateBrokerOwnedUnixSocketPath(socketPath);
        Path sock = Paths.get(validated);
        Path parent = sock.getParent();
        if (parent == null) {
            throw new IllegalArgumentException("unix socket path missing parent directory");
        }
        return new InVmOllamaRuntimeClient(
                parent, sock, connectTimeoutMs, readTimeoutMs, acceleratorLabel, connector);
    }

    /**
     * Creates a client bound to {@code socketFileName} strictly inside {@code privateDir}.
     * Used both by Android's {@code AwaiInferenceBrokerService} (passing {@code new File(getFilesDir(), "runtime")})
     * and by host JDK unit tests (passing a 0700 test directory).
     */
    public static InVmOllamaRuntimeClient forUnixSocket(
            Path privateDir,
            String socketFileName,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceleratorLabel) {
        return forUnixSocket(privateDir, socketFileName, connectTimeoutMs, readTimeoutMs, acceleratorLabel, null);
    }

    public static InVmOllamaRuntimeClient forUnixSocket(
            Path privateDir,
            String socketFileName,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceleratorLabel,
            UnixSocketConnector connector) {
        if (privateDir == null) {
            throw new IllegalArgumentException("privateDir must not be null");
        }
        String dirStr = privateDir.toString();
        validateBaseUnixPathSafety(dirStr);
        if (socketFileName == null || !SAFE_SOCKET_NAME.matcher(socketFileName).matches()) {
            throw new IllegalArgumentException("unsafe unix socket filename");
        }
        Path sock = privateDir.resolve(socketFileName);
        String sockStr = sock.toString();
        validateBaseUnixPathSafety(sockStr);
        if (sockStr.getBytes(StandardCharsets.UTF_8).length > MAX_UNIX_PATH_BYTES) {
            throw new IllegalArgumentException("unix socket path exceeds sun_path limit");
        }
        if (!privateDir.equals(sock.getParent())) {
            throw new IllegalArgumentException("socket must reside directly inside privateDir");
        }
        return new InVmOllamaRuntimeClient(
                privateDir, sock, connectTimeoutMs, readTimeoutMs, acceleratorLabel, connector);
    }

    public static InVmOllamaRuntimeClient forBrokerPrivateDir(
            File runtimeDir,
            String socketFileName,
            String acceleratorLabel,
            UnixSocketConnector connector) {
        if (runtimeDir == null) {
            throw new IllegalArgumentException("runtimeDir must not be null");
        }
        String fullPath = new File(runtimeDir, socketFileName).getPath();
        validateBrokerOwnedUnixSocketPath(fullPath);
        return forUnixSocket(
                runtimeDir.toPath(),
                socketFileName,
                DEFAULT_CONNECT_TIMEOUT_MS,
                DEFAULT_READ_TIMEOUT_MS,
                acceleratorLabel,
                connector);
    }

    /**
     * Validates an Android broker-private filesystem Unix Domain Socket path.
     * Rejects /data/local/tmp, /sdcard, /storage, /mnt, relative paths, path traversal (".."),
     * control characters, and any path outside network.awai.inference.broker's private files dir.
     */
    public static String validateBrokerOwnedUnixSocketPath(String socketPath) {
        validateBaseUnixPathSafety(socketPath);
        if (socketPath.getBytes(StandardCharsets.UTF_8).length > MAX_UNIX_PATH_BYTES) {
            throw new IllegalArgumentException("unix socket path exceeds sun_path limit");
        }
        if (!ANDROID_BROKER_PRIVATE_PREFIX.matcher(socketPath).matches()) {
            throw new IllegalArgumentException(
                    "unix socket path must reside inside network.awai.inference.broker private files directory");
        }
        Path sock = Paths.get(socketPath);
        Path fileName = sock.getFileName();
        if (fileName == null || !SAFE_SOCKET_NAME.matcher(fileName.toString()).matches()) {
            throw new IllegalArgumentException("unsafe unix socket filename");
        }
        return socketPath;
    }

    private static void validateBaseUnixPathSafety(String path) {
        if (path == null || path.isEmpty()) {
            throw new IllegalArgumentException("unix socket path must not be empty");
        }
        if (!path.startsWith("/") || path.endsWith("/") || path.contains("//") || path.contains("..")) {
            throw new IllegalArgumentException("unsafe unix socket path");
        }
        for (int i = 0; i < path.length(); i++) {
            char c = path.charAt(i);
            if (c < 0x20 || c == 0x7F) {
                throw new IllegalArgumentException("control character in unix socket path");
            }
        }
        String lower = path.toLowerCase(Locale.ROOT);
        if (lower.startsWith("/data/local/tmp")
                || lower.startsWith("/sdcard")
                || lower.startsWith("/storage")
                || lower.startsWith("/mnt")
                || lower.startsWith("/proc")
                || lower.startsWith("/sys")
                || lower.startsWith("/dev")) {
            throw new IllegalArgumentException("shared or world-writable socket path is forbidden");
        }
    }

    public String getSocketPath() {
        return socketPath.toString();
    }

    @Override
    public String getBackendName() {
        return "in-vm-ollama-vulkan-uds";
    }

    @Override
    public String getAcceleratorLabel() {
        return acceleratorLabel;
    }

    @Override
    public boolean isReachable() {
        try {
            String body = doRequest("GET", "/api/tags", null);
            return body != null && !body.isEmpty();
        } catch (RuntimeUnavailableException e) {
            return false;
        }
    }

    @Override
    @SuppressWarnings("unchecked")
    public List<String> listModels() throws RuntimeUnavailableException {
        String raw = doRequest("GET", "/api/tags", null);
        try {
            Map<String, Object> parsed = BrokerJson.parseObject(raw);
            Object modelsObj = parsed.get("models");
            List<String> result = new ArrayList<>();
            if (modelsObj instanceof List) {
                for (Object item : (List<Object>) modelsObj) {
                    if (item instanceof Map) {
                        Object name = ((Map<String, Object>) item).get("name");
                        if (name instanceof String && !((String) name).isEmpty()) {
                            result.add((String) name);
                        }
                    }
                }
            }
            return result;
        } catch (RuntimeException e) {
            throw new RuntimeUnavailableException("malformed runtime tags response", e);
        }
    }

    @Override
    @SuppressWarnings("unchecked")
    public List<String> listLoadedModels() throws RuntimeUnavailableException {
        String raw = doRequest("GET", "/api/ps", null);
        try {
            Map<String, Object> parsed = BrokerJson.parseObject(raw);
            Object modelsObj = parsed.get("models");
            List<String> result = new ArrayList<>();
            if (modelsObj instanceof List) {
                for (Object item : (List<Object>) modelsObj) {
                    if (item instanceof Map) {
                        Object name = ((Map<String, Object>) item).get("name");
                        if (name instanceof String && !((String) name).isEmpty()) {
                            result.add((String) name);
                        }
                    }
                }
            }
            return result;
        } catch (RuntimeException e) {
            throw new RuntimeUnavailableException("malformed runtime ps response", e);
        }
    }

    @Override
    public boolean unloadModel(PinnedModel model) throws RuntimeUnavailableException {
        if (model == null) {
            throw new IllegalArgumentException("model must not be null");
        }
        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("model", model.getRuntimeModelName());
        payload.put("keep_alive", 0);
        payload.put("stream", Boolean.FALSE);
        String raw = doRequest("POST", "/api/generate", BrokerJson.stringify(payload));
        try {
            BrokerJson.parseObject(raw);
            return true;
        } catch (RuntimeException e) {
            throw new RuntimeUnavailableException("malformed runtime unload response", e);
        }
    }

    @Override
    public GenerationResult generate(
            PinnedModel model,
            String prompt,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException {
        return generate(model, prompt, null, maxTokens, temperature, seed);
    }

    @Override
    @SuppressWarnings("unchecked")
    public GenerationResult generate(
            PinnedModel model,
            String prompt,
            List<InferenceRequest.ChatMessage> messages,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException {
        Map<String, Object> options = new LinkedHashMap<>();
        options.put("num_predict", maxTokens);
        options.put("temperature", temperature);
        if (seed != null) {
            options.put("seed", seed);
        }

        List<Map<String, Object>> wireMessages = new ArrayList<>();
        if (messages != null && !messages.isEmpty()) {
            for (InferenceRequest.ChatMessage msg : messages) {
                Map<String, Object> entry = new LinkedHashMap<>();
                entry.put("role", msg.getRole());
                entry.put("content", msg.getContent());
                wireMessages.add(entry);
            }
        } else {
            Map<String, Object> single = new LinkedHashMap<>();
            single.put("role", "user");
            single.put("content", prompt == null ? "" : prompt);
            wireMessages.add(single);
        }

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("model", model.getRuntimeModelName());
        payload.put("messages", wireMessages);
        payload.put("stream", Boolean.FALSE);
        payload.put("options", options);

        String raw = doRequest("POST", "/api/chat", BrokerJson.stringify(payload));
        try {
            Map<String, Object> parsed = BrokerJson.parseObject(raw);
            String respText = null;
            Object msgObj = parsed.get("message");
            if (msgObj instanceof Map) {
                Object contentObj = ((Map<String, Object>) msgObj).get("content");
                if (contentObj instanceof String) {
                    respText = (String) contentObj;
                }
            }
            if (respText == null) {
                throw new RuntimeUnavailableException("runtime chat response missing message.content");
            }
            int promptTokens = readInt(parsed.get("prompt_eval_count"));
            int outputTokens = readInt(parsed.get("eval_count"));
            return new GenerationResult(respText, promptTokens, outputTokens);
        } catch (RuntimeUnavailableException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new RuntimeUnavailableException("malformed runtime chat response", e);
        }
    }

    private static int readInt(Object value) {
        if (value instanceof Number) {
            return ((Number) value).intValue();
        }
        return 0;
    }

    /**
     * Verifies pre-connect UDS filesystem invariants:
     * - Parent directory is NOT a symlink, IS a directory, mode is strictly 0700, owned by broker UID.
     * - Socket path is NOT a symlink, IS a Unix domain socket, mode is strictly 0600, owned by broker UID.
     */
    void verifyPrivateSocketSecurity() throws RuntimeUnavailableException {
        try {
            StatInfo dirStat = connector.lstat(privateDir);
            if (dirStat.isSymlink() || !dirStat.isDirectory()) {
                throw new RuntimeUnavailableException("runtime socket parent is not a real private directory");
            }
            if (dirStat.permissionBits() != REQUIRED_DIR_MODE) {
                throw new RuntimeUnavailableException(
                        "runtime socket parent directory permissions must be 0700 (found 0"
                                + Integer.toOctalString(dirStat.permissionBits()) + ")");
            }

            StatInfo sockStat = connector.lstat(socketPath);
            if (sockStat.isSymlink() || !sockStat.isSocket()) {
                throw new RuntimeUnavailableException("runtime endpoint is not a real non-symlink unix socket");
            }
            if (sockStat.permissionBits() != REQUIRED_SOCKET_MODE) {
                throw new RuntimeUnavailableException(
                        "runtime unix socket permissions must be 0600 (found 0"
                                + Integer.toOctalString(sockStat.permissionBits()) + ")");
            }

            if (dirStat.getUid() != sockStat.getUid()) {
                throw new RuntimeUnavailableException("runtime socket owner UID does not match private directory UID");
            }
            int myUid = connector.currentProcessUid();
            if (myUid >= 0 && (dirStat.getUid() != myUid || sockStat.getUid() != myUid)) {
                throw new RuntimeUnavailableException("runtime socket is not owned by broker process UID");
            }
        } catch (RuntimeUnavailableException e) {
            throw e;
        } catch (IOException e) {
            throw new RuntimeUnavailableException("in-vm runtime unix socket absent or inaccessible", e);
        }
    }

    private String doRequest(String method, String path, String jsonBody) throws RuntimeUnavailableException {
        if (!"/api/tags".equals(path) && !"/api/ps".equals(path) && !"/api/chat".equals(path) && !"/api/generate".equals(path)) {
            throw new IllegalArgumentException("unallowed runtime path");
        }
        if (!"GET".equals(method) && !"POST".equals(method)) {
            throw new IllegalArgumentException("unallowed runtime method");
        }

        verifyPrivateSocketSecurity();

        try (UnixStreamConnection conn = connector.connect(
                socketPath.toString(), connectTimeoutMs, readTimeoutMs)) {
            byte[] bodyBytes = jsonBody == null ? null : jsonBody.getBytes(StandardCharsets.UTF_8);
            StringBuilder req = new StringBuilder(256);
            req.append(method).append(' ').append(path).append(" HTTP/1.1\r\n");
            req.append("Host: localhost\r\n");
            req.append("Accept: application/json\r\n");
            req.append("Connection: close\r\n");
            if (bodyBytes != null) {
                req.append("Content-Type: application/json; charset=utf-8\r\n");
                req.append("Content-Length: ").append(bodyBytes.length).append("\r\n");
            }
            req.append("\r\n");

            byte[] headerBytes = req.toString().getBytes(StandardCharsets.US_ASCII);
            OutputStream out = conn.getOutputStream();
            if (bodyBytes != null && bodyBytes.length > 0) {
                byte[] frame = new byte[headerBytes.length + bodyBytes.length];
                System.arraycopy(headerBytes, 0, frame, 0, headerBytes.length);
                System.arraycopy(bodyBytes, 0, frame, headerBytes.length, bodyBytes.length);
                out.write(frame);
            } else {
                out.write(headerBytes);
            }
            out.flush();

            BufferedInputStream in = new BufferedInputStream(conn.getInputStream(), IO_BUFFER_BYTES);
            return readHttpResponse(in);
        } catch (RuntimeUnavailableException e) {
            throw e;
        } catch (IOException e) {
            throw new RuntimeUnavailableException("in-vm runtime unreachable over broker UDS", e);
        }
    }

    private static String readHttpResponse(BufferedInputStream in)
            throws IOException, RuntimeUnavailableException {
        byte[] lineBuf = new byte[MAX_HEADER_LINE_BYTES];
        String statusLine = readCrlfLine(in, lineBuf, 1024);
        if (statusLine == null || !statusLine.startsWith("HTTP/1.")) {
            throw new RuntimeUnavailableException("malformed HTTP status line from in-vm runtime");
        }
        String[] parts = statusLine.split(" ");
        if (parts.length < 2) {
            throw new RuntimeUnavailableException("missing HTTP status code from in-vm runtime");
        }
        int status;
        try {
            status = Integer.parseInt(parts[1]);
        } catch (NumberFormatException e) {
            throw new RuntimeUnavailableException("invalid HTTP status code from in-vm runtime", e);
        }

        boolean chunked = false;
        long contentLength = -1L;
        int headerBytes = statusLine.length() + 2;
        while (true) {
            String line = readCrlfLine(in, lineBuf, MAX_HEADER_LINE_BYTES);
            if (line == null) {
                throw new RuntimeUnavailableException("truncated HTTP headers from in-vm runtime");
            }
            headerBytes += line.length() + 2;
            if (headerBytes > MAX_HEADER_BYTES) {
                throw new RuntimeUnavailableException("in-vm runtime response headers exceeded byte limit");
            }
            if (line.isEmpty()) {
                break;
            }
            int colon = line.indexOf(':');
            if (colon > 0) {
                String name = line.substring(0, colon).trim().toLowerCase(Locale.ROOT);
                String val = line.substring(colon + 1).trim();
                if ("transfer-encoding".equals(name) && val.toLowerCase(Locale.ROOT).contains("chunked")) {
                    chunked = true;
                } else if ("content-length".equals(name)) {
                    try {
                        contentLength = Long.parseLong(val);
                    } catch (NumberFormatException e) {
                        throw new RuntimeUnavailableException("invalid Content-Length from in-vm runtime", e);
                    }
                }
            }
        }

        if (status < 200 || status >= 300) {
            throw new RuntimeUnavailableException("in-vm runtime returned HTTP " + status);
        }

        if (chunked) {
            return readChunkedUtf8(in, lineBuf);
        }
        if (contentLength >= 0) {
            if (contentLength > MAX_RESPONSE_BYTES) {
                throw new RuntimeUnavailableException("in-vm runtime response exceeded byte limit");
            }
            return readExactUtf8(in, (int) contentLength);
        }
        return readBoundedUtf8(in);
    }

    private static String readCrlfLine(InputStream in, byte[] lineBuf, int maxLen)
            throws IOException, RuntimeUnavailableException {
        int limit = Math.min(maxLen, lineBuf.length);
        int len = 0;
        int prev = -1;
        int b;
        while ((b = in.read()) != -1) {
            if (b == '\n') {
                int end = (len > 0 && lineBuf[len - 1] == '\r') ? len - 1 : len;
                return new String(lineBuf, 0, end, StandardCharsets.US_ASCII);
            }
            if (len >= limit) {
                throw new RuntimeUnavailableException("HTTP line exceeded limit");
            }
            lineBuf[len++] = (byte) b;
            prev = b;
        }
        if (len == 0 && prev == -1) {
            return null;
        }
        return new String(lineBuf, 0, len, StandardCharsets.US_ASCII);
    }

    private static String readChunkedUtf8(InputStream in, byte[] lineBuf)
            throws IOException, RuntimeUnavailableException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(4096);
        byte[] buf = new byte[IO_BUFFER_BYTES];
        int total = 0;
        while (true) {
            String sizeLine = readCrlfLine(in, lineBuf, 128);
            if (sizeLine == null) {
                throw new RuntimeUnavailableException("truncated chunked response");
            }
            int semi = sizeLine.indexOf(';');
            String hex = (semi >= 0 ? sizeLine.substring(0, semi) : sizeLine).trim();
            int chunkSize;
            try {
                chunkSize = Integer.parseInt(hex, 16);
            } catch (NumberFormatException e) {
                throw new RuntimeUnavailableException("invalid chunk size", e);
            }
            if (chunkSize < 0) {
                throw new RuntimeUnavailableException("negative chunk size");
            }
            if (chunkSize == 0) {
                // Consume optional trailing headers until blank line.
                while (true) {
                    String trailer = readCrlfLine(in, lineBuf, 1024);
                    if (trailer == null || trailer.isEmpty()) {
                        break;
                    }
                }
                return new String(out.toByteArray(), StandardCharsets.UTF_8);
            }
            total += chunkSize;
            if (total > MAX_RESPONSE_BYTES) {
                throw new RuntimeUnavailableException("in-vm runtime response exceeded byte limit");
            }
            int remaining = chunkSize;
            while (remaining > 0) {
                int n = in.read(buf, 0, Math.min(buf.length, remaining));
                if (n < 0) {
                    throw new RuntimeUnavailableException("truncated chunk body");
                }
                out.write(buf, 0, n);
                remaining -= n;
            }
            String crlf = readCrlfLine(in, lineBuf, 8);
            if (crlf == null || !crlf.isEmpty()) {
                throw new RuntimeUnavailableException("malformed chunk terminator");
            }
        }
    }

    private static String readExactUtf8(InputStream in, int length)
            throws IOException, RuntimeUnavailableException {
        byte[] data = new byte[length];
        int offset = 0;
        while (offset < length) {
            int n = in.read(data, offset, length - offset);
            if (n < 0) {
                throw new RuntimeUnavailableException("truncated HTTP body from in-vm runtime");
            }
            offset += n;
        }
        return new String(data, StandardCharsets.UTF_8);
    }

    private static String readBoundedUtf8(InputStream in) throws IOException, RuntimeUnavailableException {
        ByteArrayOutputStream out = new ByteArrayOutputStream(4096);
        byte[] buf = new byte[IO_BUFFER_BYTES];
        int total = 0;
        int n;
        while ((n = in.read(buf)) >= 0) {
            total += n;
            if (total > MAX_RESPONSE_BYTES) {
                throw new RuntimeUnavailableException("in-vm runtime response exceeded byte limit");
            }
            out.write(buf, 0, n);
        }
        return new String(out.toByteArray(), StandardCharsets.UTF_8);
    }

    /**
     * Auto-selecting AF_UNIX connector that uses android.net.LocalSocket + android.system.Os on
     * Android ART and java.net.StandardProtocolFamily.UNIX + SocketChannel on host JDK 16+/21,
     * while remaining compatible with --release 11 compilation against android.jar.
     */
    private static final class PlatformUnixSocketConnector implements UnixSocketConnector {
        static final PlatformUnixSocketConnector INSTANCE = new PlatformUnixSocketConnector();

        private static final boolean HAS_ANDROID_LOCAL_SOCKET = classExists("android.net.LocalSocket");

        private static boolean classExists(String name) {
            try {
                Class.forName(name);
                return true;
            } catch (ClassNotFoundException | LinkageError e) {
                return false;
            }
        }

        @Override
        public UnixStreamConnection connect(String socketPath, int connectTimeoutMs, int readTimeoutMs)
                throws IOException {
            if (HAS_ANDROID_LOCAL_SOCKET) {
                return connectAndroidLocalSocket(socketPath, readTimeoutMs);
            }
            return connectJdkUnixChannel(socketPath, connectTimeoutMs, readTimeoutMs);
        }

        @Override
        public StatInfo lstat(Path path) throws IOException {
            if (HAS_ANDROID_LOCAL_SOCKET) {
                return lstatAndroid(path);
            }
            Map<String, Object> attrs = Files.readAttributes(path, "unix:mode,uid", LinkOption.NOFOLLOW_LINKS);
            Object modeObj = attrs.get("mode");
            Object uidObj = attrs.get("uid");
            if (!(modeObj instanceof Number) || !(uidObj instanceof Number)) {
                throw new IOException("unix file attributes unavailable");
            }
            return new StatInfo(((Number) modeObj).intValue(), ((Number) uidObj).intValue());
        }

        @Override
        public int currentProcessUid() {
            if (HAS_ANDROID_LOCAL_SOCKET) {
                try {
                    Class<?> procClass = Class.forName("android.os.Process");
                    Method myUid = procClass.getMethod("myUid");
                    return ((Number) myUid.invoke(null)).intValue();
                } catch (Exception e) {
                    return -1;
                }
            }
            return -1;
        }

        private static StatInfo lstatAndroid(Path path) throws IOException {
            try {
                Class<?> osClass = Class.forName("android.system.Os");
                Method lstat = osClass.getMethod("lstat", String.class);
                Object st = lstat.invoke(null, path.toString());
                Field modeField = st.getClass().getField("st_mode");
                Field uidField = st.getClass().getField("st_uid");
                return new StatInfo(modeField.getInt(st), uidField.getInt(st));
            } catch (InvocationTargetException e) {
                Throwable cause = e.getCause();
                throw new IOException("lstat failed", cause != null ? cause : e);
            } catch (Exception e) {
                throw new IOException("android.system.Os.lstat unavailable", e);
            }
        }

        private static UnixStreamConnection connectAndroidLocalSocket(String socketPath, int readTimeoutMs)
                throws IOException {
            try {
                Class<?> localSocketClass = Class.forName("android.net.LocalSocket");
                Class<?> addrClass = Class.forName("android.net.LocalSocketAddress");
                @SuppressWarnings({"unchecked", "rawtypes"})
                Class<? extends Enum> nsClass =
                        (Class<? extends Enum>) Class.forName("android.net.LocalSocketAddress$Namespace");
                @SuppressWarnings("unchecked")
                Object fsNs = Enum.valueOf(nsClass, "FILESYSTEM");

                Constructor<?> addrCtor = addrClass.getConstructor(String.class, nsClass);
                Object addr = addrCtor.newInstance(socketPath, fsNs);

                int streamType = localSocketClass.getField("SOCKET_STREAM").getInt(null);
                Object socket = localSocketClass.getConstructor(int.class).newInstance(streamType);
                try {
                    localSocketClass.getMethod("connect", addrClass).invoke(socket, addr);
                    localSocketClass.getMethod("setSoTimeout", int.class).invoke(socket, readTimeoutMs);
                    InputStream in = (InputStream) localSocketClass.getMethod("getInputStream").invoke(socket);
                    OutputStream out = (OutputStream) localSocketClass.getMethod("getOutputStream").invoke(socket);
                    Closeable closeable = (Closeable) socket;
                    return new UnixStreamConnection() {
                        @Override
                        public InputStream getInputStream() {
                            return in;
                        }

                        @Override
                        public OutputStream getOutputStream() {
                            return out;
                        }

                        @Override
                        public void close() throws IOException {
                            closeable.close();
                        }
                    };
                } catch (Exception e) {
                    try {
                        ((Closeable) socket).close();
                    } catch (IOException ignored) {
                    }
                    throw e;
                }
            } catch (InvocationTargetException e) {
                Throwable cause = e.getCause();
                if (cause instanceof IOException) {
                    throw (IOException) cause;
                }
                throw new IOException("LocalSocket connect failed", cause != null ? cause : e);
            } catch (Exception e) {
                throw new IOException("Android LocalSocket unavailable", e);
            }
        }

        private static UnixStreamConnection connectJdkUnixChannel(
                String socketPath, int connectTimeoutMs, int readTimeoutMs) throws IOException {
            SocketChannel channel = null;
            try {
                ProtocolFamily unixFamily = StandardProtocolFamily.valueOf("UNIX");
                Class<?> unixAddrClass = Class.forName("java.net.UnixDomainSocketAddress");
                Method ofMethod = unixAddrClass.getMethod("of", Path.class);
                SocketAddress addr = (SocketAddress) ofMethod.invoke(null, Paths.get(socketPath));

                Method openMethod = SocketChannel.class.getMethod("open", ProtocolFamily.class);
                channel = (SocketChannel) openMethod.invoke(null, unixFamily);
                channel.configureBlocking(false);
                if (!channel.connect(addr)) {
                    try (Selector sel = Selector.open()) {
                        channel.register(sel, SelectionKey.OP_CONNECT);
                        int ready = sel.select(connectTimeoutMs);
                        if (ready == 0 || !channel.finishConnect()) {
                            throw new SocketTimeoutException("UDS connect timed out");
                        }
                    }
                }
                return new TimeoutUnixChannelConnection(channel, readTimeoutMs);
            } catch (InvocationTargetException e) {
                closeQuietly(channel);
                Throwable cause = e.getCause();
                if (cause instanceof IOException) {
                    throw (IOException) cause;
                }
                throw new IOException("AF_UNIX connect failed", cause != null ? cause : e);
            } catch (IOException e) {
                closeQuietly(channel);
                throw e;
            } catch (Exception e) {
                closeQuietly(channel);
                throw new IOException("Host JDK AF_UNIX SocketChannel unavailable", e);
            }
        }

        private static void closeQuietly(Closeable c) {
            if (c != null) {
                try {
                    c.close();
                } catch (IOException ignored) {
                }
            }
        }
    }

    private static final class TimeoutUnixChannelConnection implements UnixStreamConnection {
        private final SocketChannel channel;
        private final int readTimeoutMs;

        TimeoutUnixChannelConnection(SocketChannel channel, int readTimeoutMs) {
            this.channel = channel;
            this.readTimeoutMs = readTimeoutMs;
        }

        @Override
        public InputStream getInputStream() {
            return new InputStream() {
                private final byte[] single = new byte[1];

                @Override
                public int read() throws IOException {
                    int n = read(single, 0, 1);
                    return n < 0 ? -1 : (single[0] & 0xFF);
                }

                @Override
                public int read(byte[] b, int off, int len) throws IOException {
                    if (len == 0) {
                        return 0;
                    }
                    ByteBuffer buf = ByteBuffer.wrap(b, off, len);
                    long deadline = System.nanoTime() + (long) readTimeoutMs * 1_000_000L;
                    while (true) {
                        int n = channel.read(buf);
                        if (n != 0) {
                            return n;
                        }
                        long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
                        if (remainingMs <= 0) {
                            throw new SocketTimeoutException("UDS read timed out");
                        }
                        try (Selector sel = Selector.open()) {
                            channel.register(sel, SelectionKey.OP_READ);
                            if (sel.select(remainingMs) == 0) {
                                throw new SocketTimeoutException("UDS read timed out");
                            }
                        }
                    }
                }
            };
        }

        @Override
        public OutputStream getOutputStream() {
            return new OutputStream() {
                private final byte[] single = new byte[1];

                @Override
                public void write(int b) throws IOException {
                    single[0] = (byte) b;
                    write(single, 0, 1);
                }

                @Override
                public void write(byte[] b, int off, int len) throws IOException {
                    ByteBuffer buf = ByteBuffer.wrap(b, off, len);
                    long deadline = System.nanoTime() + (long) readTimeoutMs * 1_000_000L;
                    while (buf.hasRemaining()) {
                        int n = channel.write(buf);
                        if (n > 0) {
                            continue;
                        }
                        long remainingMs = (deadline - System.nanoTime()) / 1_000_000L;
                        if (remainingMs <= 0) {
                            throw new SocketTimeoutException("UDS write timed out");
                        }
                        try (Selector sel = Selector.open()) {
                            channel.register(sel, SelectionKey.OP_WRITE);
                            if (sel.select(remainingMs) == 0) {
                                throw new SocketTimeoutException("UDS write timed out");
                            }
                        }
                    }
                }
            };
        }

        @Override
        public void close() throws IOException {
            channel.close();
        }
    }
}

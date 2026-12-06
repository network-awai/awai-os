package network.awai.inference.broker;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.InetAddress;
import java.net.Proxy;
import java.net.URI;
import java.net.URISyntaxException;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;

/**
 * In-VM local-only Ollama runtime client (OLLAMA_VULKAN=1).
 *
 * Security invariants (AWAI-4309 v0.2):
 * - Binds strictly to guest-local loopback (127.0.0.1) on a broker-pinned port; rejects any
 *   non-loopback hostname/IP, arbitrary URLs, proxies, HTTP redirects, or /data/local/tmp
 *   discovery paths.
 * - Never sends requests to external networks or cloud endpoints; failures surface as explicit
 *   RuntimeUnavailableException (mapped to RUNTIME_UNAVAILABLE).
 * - Never logs prompts, responses, or tokens.
 */
public final class InVmOllamaRuntimeClient implements InferenceRuntimeClient {
    public static final String DEFAULT_HOST = "127.0.0.1";
    public static final int DEFAULT_PORT = 11434;
    public static final String DEFAULT_ACCELERATOR_LABEL = "In-VM Vulkan (Ollama)";
    private static final int MAX_RESPONSE_BYTES = 131072;

    private final String host;
    private final int port;
    private final int connectTimeoutMs;
    private final int readTimeoutMs;
    private final String acceleratorLabel;

    public InVmOllamaRuntimeClient(String host, int port, int connectTimeoutMs, int readTimeoutMs) {
        this(host, port, connectTimeoutMs, readTimeoutMs, DEFAULT_ACCELERATOR_LABEL);
    }

    public InVmOllamaRuntimeClient(
            String host,
            int port,
            int connectTimeoutMs,
            int readTimeoutMs,
            String acceleratorLabel) {
        validateLoopbackHost(host);
        if (port < 1024 || port > 65535) {
            throw new IllegalArgumentException("port must be in 1024..65535");
        }
        if (connectTimeoutMs < 100 || connectTimeoutMs > 30000) {
            throw new IllegalArgumentException("connectTimeoutMs out of range");
        }
        if (readTimeoutMs < 200 || readTimeoutMs > 120000) {
            throw new IllegalArgumentException("readTimeoutMs out of range");
        }
        this.host = host;
        this.port = port;
        this.connectTimeoutMs = connectTimeoutMs;
        this.readTimeoutMs = readTimeoutMs;
        String cleanLabel = acceleratorLabel == null ? "" : acceleratorLabel.trim();
        this.acceleratorLabel = cleanLabel.isEmpty() ? DEFAULT_ACCELERATOR_LABEL : cleanLabel;
    }

    public static InVmOllamaRuntimeClient defaultLocal() {
        return new InVmOllamaRuntimeClient(DEFAULT_HOST, DEFAULT_PORT, 1500, 60000, DEFAULT_ACCELERATOR_LABEL);
    }

    public static InVmOllamaRuntimeClient localLoopback(int port, String acceleratorLabel) {
        return new InVmOllamaRuntimeClient(DEFAULT_HOST, port, 1500, 60000, acceleratorLabel);
    }

    /**
     * Validates a guest-local Unix domain socket path for future UDS deployments.
     * Rejects /data/local/tmp, relative paths, and path traversal.
     */
    public static String validateBrokerOwnedUnixSocketPath(String socketPath) {
        if (socketPath == null || socketPath.isEmpty()) {
            throw new IllegalArgumentException("socketPath must not be empty");
        }
        if (!socketPath.startsWith("/") || socketPath.contains("..") || socketPath.contains("\0")) {
            throw new IllegalArgumentException("unsafe unix socket path");
        }
        if (socketPath.startsWith("/data/local/tmp") || socketPath.startsWith("/sdcard")) {
            throw new IllegalArgumentException("world-writable discovery/socket path is forbidden");
        }
        return socketPath;
    }

    static void validateLoopbackHost(String host) {
        if (host == null || host.isEmpty()) {
            throw new IllegalArgumentException("host must not be empty");
        }
        if (!"127.0.0.1".equals(host) && !"::1".equals(host)) {
            throw new IllegalArgumentException("only explicit guest loopback IP (127.0.0.1 or ::1) is allowed");
        }
        try {
            InetAddress addr = InetAddress.getByName(host);
            if (!addr.isLoopbackAddress()) {
                throw new IllegalArgumentException("non-loopback address rejected");
            }
        } catch (IOException e) {
            throw new IllegalArgumentException("invalid loopback host", e);
        }
    }

    @Override
    public String getBackendName() {
        return "in-vm-ollama-vulkan";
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
    public GenerationResult generate(
            PinnedModel model,
            String prompt,
            int maxTokens,
            double temperature,
            Integer seed) throws RuntimeUnavailableException {
        Map<String, Object> options = new LinkedHashMap<>();
        options.put("num_predict", maxTokens);
        options.put("temperature", temperature);
        if (seed != null) {
            options.put("seed", seed);
        }

        Map<String, Object> payload = new LinkedHashMap<>();
        payload.put("model", model.getRuntimeModelName());
        payload.put("prompt", prompt);
        payload.put("raw", Boolean.TRUE);
        payload.put("stream", Boolean.FALSE);
        payload.put("options", options);

        String raw = doRequest("POST", "/api/generate", BrokerJson.stringify(payload));
        try {
            Map<String, Object> parsed = BrokerJson.parseObject(raw);
            Object respText = parsed.get("response");
            if (!(respText instanceof String)) {
                throw new RuntimeUnavailableException("runtime response missing text");
            }
            int promptTokens = readInt(parsed.get("prompt_eval_count"));
            int outputTokens = readInt(parsed.get("eval_count"));
            return new GenerationResult((String) respText, promptTokens, outputTokens);
        } catch (RuntimeUnavailableException e) {
            throw e;
        } catch (RuntimeException e) {
            throw new RuntimeUnavailableException("malformed runtime generate response", e);
        }
    }

    private static int readInt(Object value) {
        if (value instanceof Number) {
            return ((Number) value).intValue();
        }
        return 0;
    }

    private String doRequest(String method, String path, String jsonBody) throws RuntimeUnavailableException {
        if (!path.equals("/api/tags") && !path.equals("/api/generate")) {
            throw new IllegalArgumentException("unallowed runtime path");
        }
        HttpURLConnection conn = null;
        try {
            URL url = new URI("http", null, host, port, path, null, null).toURL();
            conn = (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
            conn.setInstanceFollowRedirects(false);
            conn.setConnectTimeout(connectTimeoutMs);
            conn.setReadTimeout(readTimeoutMs);
            conn.setRequestMethod(method);
            conn.setRequestProperty("Accept", "application/json");
            if (jsonBody != null) {
                byte[] bytes = jsonBody.getBytes(StandardCharsets.UTF_8);
                conn.setDoOutput(true);
                conn.setRequestProperty("Content-Type", "application/json; charset=utf-8");
                conn.setFixedLengthStreamingMode(bytes.length);
                try (OutputStream out = conn.getOutputStream()) {
                    out.write(bytes);
                }
            }
            int status = conn.getResponseCode();
            if (status < 200 || status >= 300) {
                throw new RuntimeUnavailableException("in-vm runtime returned HTTP " + status);
            }
            try (InputStream in = conn.getInputStream()) {
                return readBoundedUtf8(in);
            }
        } catch (RuntimeUnavailableException e) {
            throw e;
        } catch (IOException | URISyntaxException e) {
            throw new RuntimeUnavailableException("in-vm runtime unreachable", e);
        } finally {
            if (conn != null) {
                conn.disconnect();
            }
        }
    }

    private static String readBoundedUtf8(InputStream in) throws IOException, RuntimeUnavailableException {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        byte[] buf = new byte[4096];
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
}

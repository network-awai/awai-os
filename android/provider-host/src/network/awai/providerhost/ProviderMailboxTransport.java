package network.awai.providerhost;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.HttpURLConnection;
import java.net.Proxy;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledFuture;
import java.util.concurrent.ScheduledThreadPoolExecutor;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicBoolean;
import java.util.concurrent.atomic.AtomicLong;
import java.util.concurrent.atomic.AtomicReference;
import java.util.regex.Pattern;

/**
 * Outbound HTTPS transport for the owner-internal provider mailbox.
 *
 * The transport accepts only the fixed mailbox origin and the mailbox's 32-hex topic shape. It
 * performs no admission or cryptography: sealed bytes are sent unchanged and received ciphertext
 * is handed to the injected callback unchanged. Nothing in this class logs or persists prompts,
 * outputs, keys, topics or bodies. There is no alternate origin, redirect, proxy, or remote model
 * route.
 */
public final class ProviderMailboxTransport implements ProviderHostPorts.MailboxTransport {
    static final int MAX_BODY_BYTES = 64 * 1024;
    static final int MIN_BODY_BYTES = 64;
    static final int MAX_TIMEOUT_MILLIS = ProviderHostConfig.MAX_POLL_MILLIS;
    static final int MAX_LINE_BYTES = MAX_BODY_BYTES + 4096;
    static final int MAX_STREAM_BYTES = MAX_BODY_BYTES * 2;
    private static final Pattern TOPIC = Pattern.compile("^[0-9a-f]{32}$");
    private static final Pattern BASE64URL = Pattern.compile("^[A-Za-z0-9_-]+$");

    /** Public callback shape for the ClojureScript bridge's map-shaped transport adapter. */
    public interface MessageListener {
        void onMessage(String ciphertext);
    }

    public void subscribe(String origin, String topic, MessageListener listener,
                          int timeoutMillis) {
        if (listener == null) throw new IllegalArgumentException("listener-required");
        subscribe(origin, topic, new ProviderHostPorts.MessageCallback() {
            @Override public void onMessage(String ciphertext) { listener.onMessage(ciphertext); }
        }, timeoutMillis);
    }

    /** Test seam. The default path uses the fixed HTTPS URL with an explicit no-proxy connection. */
    interface ConnectionFactory {
        HttpURLConnection open(URI target, String method, int timeoutMillis) throws IOException;
    }

    private final ConnectionFactory connections;
    private final ExecutorService executor = Executors.newSingleThreadExecutor();
    private final ExecutorService posts = Executors.newSingleThreadExecutor();
    private final ScheduledThreadPoolExecutor deadlines =
            new ScheduledThreadPoolExecutor(1);
    private final AtomicReference<HttpURLConnection> active =
            new AtomicReference<HttpURLConnection>();
    private final AtomicReference<HttpURLConnection> activePost =
            new AtomicReference<HttpURLConnection>();
    private final AtomicLong generation = new AtomicLong();
    private final AtomicBoolean closed = new AtomicBoolean();

    public ProviderMailboxTransport() {
        this(new ConnectionFactory() {
            @Override public HttpURLConnection open(URI target, String method, int timeoutMillis)
                    throws IOException {
                URL url = target.toURL();
                HttpURLConnection connection =
                        (HttpURLConnection) url.openConnection(Proxy.NO_PROXY);
                connection.setRequestMethod(method);
                connection.setInstanceFollowRedirects(false);
                connection.setUseCaches(false);
                connection.setConnectTimeout(timeoutMillis);
                connection.setReadTimeout(timeoutMillis);
                connection.setRequestProperty("cache-control", "no-store");
                return connection;
            }
        });
    }

    ProviderMailboxTransport(ConnectionFactory connections) {
        if (connections == null) throw new IllegalArgumentException("connection-factory-required");
        this.connections = connections;
    }

    @Override
    public void subscribe(String origin, final String topic,
                          final ProviderHostPorts.MessageCallback callback,
                          final int timeoutMillis) {
        requireTarget(origin, topic);
        if (callback == null) throw new IllegalArgumentException("callback-required");
        if (timeoutMillis < 1 || timeoutMillis > MAX_TIMEOUT_MILLIS) {
            throw new IllegalArgumentException("timeout-out-of-range");
        }
        requireOpen();
        final String fixedOrigin = ProviderHostConfig.MAILBOX_ORIGIN;
        final long run = generation.incrementAndGet();
        executor.submit(new Runnable() {
            @Override public void run() {
                HttpURLConnection connection = null;
                ScheduledFuture<?> deadline = null;
                try {
                    connection = connect(fixedOrigin + "/" + topic + "/json", "GET", timeoutMillis);
                    active.set(connection);
                    final HttpURLConnection current = connection;
                    deadline = deadlines.schedule(new Runnable() {
                        @Override public void run() { current.disconnect(); }
                    }, timeoutMillis, TimeUnit.MILLISECONDS);
                    int status = connection.getResponseCode();
                    if (status != 200) throw new IllegalStateException("mailbox-status-" + status);
                    InputStream input = connection.getInputStream();
                    try {
                        readStream(input, callback, run,
                                System.nanoTime() + timeoutMillis * 1000000L);
                    } finally {
                        input.close();
                    }
                } catch (IOException failed) {
                    if (!closed.get() && generation.get() == run) {
                        throw new IllegalStateException("mailbox-subscribe-failed");
                    }
                } catch (RuntimeException refused) {
                    if (!closed.get() && generation.get() == run) throw refused;
                } finally {
                    active.compareAndSet(connection, null);
                    if (deadline != null) deadline.cancel(false);
                    if (connection != null) connection.disconnect();
                }
            }
        });
    }

    @Override
    public void post(final String origin, final String topic, byte[] sealedBody) {
        requireTarget(origin, topic);
        if (sealedBody == null || sealedBody.length < MIN_BODY_BYTES
                || sealedBody.length > MAX_BODY_BYTES) {
            throw new IllegalArgumentException("body-size-out-of-range");
        }
        String encoded = new String(sealedBody, StandardCharsets.US_ASCII);
        if (!BASE64URL.matcher(encoded).matches()) throw new IllegalArgumentException("body-not-sealed");
        requireOpen();
        final String fixedOrigin = ProviderHostConfig.MAILBOX_ORIGIN;
        final byte[] body = sealedBody.clone();
        Future<Integer> result = posts.submit(new Callable<Integer>() {
            @Override public Integer call() throws Exception {
                HttpURLConnection connection = null;
                ScheduledFuture<?> deadline = null;
                try {
                    connection = connect(fixedOrigin + "/" + topic, "POST", MAX_TIMEOUT_MILLIS);
                    activePost.set(connection);
                    final HttpURLConnection current = connection;
                    deadline = deadlines.schedule(new Runnable() {
                        @Override public void run() { current.disconnect(); }
                    }, MAX_TIMEOUT_MILLIS, TimeUnit.MILLISECONDS);
                    connection.setDoOutput(true);
                    connection.setRequestProperty("content-type", "text/plain");
                    connection.setFixedLengthStreamingMode(body.length);
                    connection.getOutputStream().write(body);
                    int status = connection.getResponseCode();
                    if (status < 200 || status >= 300) {
                        throw new IllegalStateException("mailbox-status-" + status);
                    }
                    return status;
                } finally {
                    activePost.compareAndSet(connection, null);
                    if (deadline != null) deadline.cancel(false);
                    if (connection != null) connection.disconnect();
                }
            }
        });
        try {
            result.get(MAX_TIMEOUT_MILLIS + 1000L, TimeUnit.MILLISECONDS);
        } catch (Exception failed) {
            result.cancel(true);
            throw new IllegalStateException("mailbox-post-failed");
        }
    }

    /** Cancel the current subscription and refuse later requests from the same host. */
    public void close() {
        closed.set(true);
        generation.incrementAndGet();
        executor.shutdownNow();
        posts.shutdownNow();
        deadlines.shutdownNow();
    }

    @Override
    public void cancel() {
        generation.incrementAndGet();
        HttpURLConnection connection = active.getAndSet(null);
        if (connection != null) connection.disconnect();
        HttpURLConnection posting = activePost.getAndSet(null);
        if (posting != null) posting.disconnect();
    }

    /** Bridge convenience for a base64url ciphertext string; delegates to the same port method. */
    public void postBase64(String origin, String topic, String sealedBase64Url) {
        if (sealedBase64Url == null) throw new IllegalArgumentException("body-required");
        post(origin, topic, sealedBase64Url.getBytes(StandardCharsets.US_ASCII));
    }

    private HttpURLConnection connect(String target, String method, int timeoutMillis)
            throws IOException {
        URI uri = URI.create(target);
        if (!"https".equals(uri.getScheme()) || uri.getRawUserInfo() != null
                || uri.getRawQuery() != null || uri.getRawFragment() != null
                || uri.getPort() != -1 || !ProviderHostConfig.MAILBOX_HOST.equals(uri.getHost())
                || !ProviderHostConfig.MAILBOX_ORIGIN.equals(uri.getScheme() + "://" + uri.getHost())) {
            throw new IllegalArgumentException("origin-or-path-refused");
        }
        return connections.open(uri, method, timeoutMillis);
    }

    private void readStream(InputStream input, ProviderHostPorts.MessageCallback callback, long run,
                            long deadlineNanos)
            throws IOException {
        byte[] buffer = new byte[4096];
        ByteArrayOutputStream line = new ByteArrayOutputStream();
        int total = 0;
        int count;
        while ((count = input.read(buffer)) != -1) {
            if (Thread.currentThread().isInterrupted() || generation.get() != run
                    || System.nanoTime() > deadlineNanos) return;
            total += count;
            if (total > MAX_STREAM_BYTES) throw new IllegalStateException("mailbox-stream-too-large");
            for (int i = 0; i < count; i++) {
                byte value = buffer[i];
                if (value == '\n') {
                    if (handleLine(line.toString(StandardCharsets.UTF_8.name()), callback)) return;
                    line.reset();
                } else if (value != '\r') {
                    if (line.size() >= MAX_LINE_BYTES) {
                        throw new IllegalStateException("mailbox-line-too-large");
                    }
                    line.write(value);
                }
            }
        }
    }

    static boolean handleLine(String text, ProviderHostPorts.MessageCallback callback) {
        if (text.isEmpty() || text.indexOf("\"event\":\"message\"") < 0) return false;
        int marker = text.indexOf("\"message\":\"");
        if (marker < 0) return false;
        int start = marker + "\"message\":\"".length();
        int end = text.indexOf('"', start);
        if (end < 0) return false;
        String message = text.substring(start, end);
        if (message.length() < MIN_BODY_BYTES || message.length() > MAX_BODY_BYTES
                || !BASE64URL.matcher(message).matches()) return false;
        callback.onMessage(message);
        return true;
    }

    private static void requireTarget(String origin, String topic) {
        if (!ProviderHostConfig.isAllowedOrigin(origin)) {
            throw new IllegalArgumentException("origin-not-allowed");
        }
        if (topic == null || !TOPIC.matcher(topic).matches()) {
            throw new IllegalArgumentException("topic-not-allowed");
        }
    }

    private void requireOpen() {
        if (closed.get()) throw new IllegalStateException("transport-closed");
    }
}

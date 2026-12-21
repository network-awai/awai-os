package network.awai.providerhost;

import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.HttpURLConnection;
import java.net.URI;
import java.net.URL;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import java.util.concurrent.atomic.AtomicInteger;
import java.util.concurrent.atomic.AtomicReference;
import network.awai.inference.broker.InferenceRequest;
import network.awai.inference.broker.SignerPinConfig;

/** Pure-JVM checks for the concrete host-side mailbox and local inference adapters. */
public final class HostAdapterTest {
    private static int passed;
    private static int failed;
    private static final String ORIGIN = ProviderHostConfig.MAILBOX_ORIGIN;
    private static final String TOPIC = "11111111111111111111111111111111";
    private static final String CIPHER = repeat("A", 80);

    public static void main(String[] args) throws Exception {
        final AtomicInteger opens = new AtomicInteger();
        final AtomicReference<URI> seen = new AtomicReference<URI>();
        final AtomicInteger timeout = new AtomicInteger();
        final AtomicReference<String> method = new AtomicReference<String>();
        ProviderMailboxTransport.ConnectionFactory factory =
                new ProviderMailboxTransport.ConnectionFactory() {
                    @Override public HttpURLConnection open(URI target, String verb, int millis)
                            throws IOException {
                        opens.incrementAndGet();
                        seen.set(target);
                        method.set(verb);
                        timeout.set(millis);
                        return new FakeConnection(target.toURL(), verb,
                                ("{\"event\":\"message\",\"message\":\"" + CIPHER + "\"}\n")
                                        .getBytes(StandardCharsets.UTF_8));
                    }
                };

        ProviderMailboxTransport transport = new ProviderMailboxTransport(factory);
        final List<String> received = new ArrayList<String>();
        transport.subscribe(ORIGIN, TOPIC, new ProviderHostPorts.MessageCallback() {
            @Override public void onMessage(String ciphertext) { received.add(ciphertext); }
        }, 1234);
        await(new Check() { public boolean ok() { return !received.isEmpty(); } });
        check("one outbound pull", opens.get() == 1);
        check("pull uses GET /<topic>/json", "GET".equals(method.get())
                && seen.get().toString().equals(ORIGIN + "/" + TOPIC + "/json"));
        check("timeout is forwarded bounded", timeout.get() == 1234);
        check("received ciphertext is unchanged", CIPHER.equals(received.get(0)));
        check("no plaintext is emitted", !received.toString().contains("Summarise")
                && !received.toString().contains("Three meetings"));
        transport.close();

        final AtomicInteger failedOpens = new AtomicInteger();
        ProviderMailboxTransport failing = new ProviderMailboxTransport(
                new ProviderMailboxTransport.ConnectionFactory() {
                    @Override public HttpURLConnection open(URI target, String verb, int millis)
                            throws IOException {
                        failedOpens.incrementAndGet();
                        throw new IOException("offline");
                    }
                });
        final AtomicReference<String> failedCallback = new AtomicReference<String>();
        failing.subscribe(ORIGIN, TOPIC, new ProviderHostPorts.MessageCallback() {
            @Override public void onMessage(String value) { failedCallback.set(value); }
        }, 100);
        await(new Check() { public boolean ok() { return failedOpens.get() == 1; } });
        Thread.sleep(50);
        check("failed pull has no fallback origin", failedOpens.get() == 1);
        check("failed pull delivers no fabricated message", failedCallback.get() == null);
        failing.close();

        final AtomicReference<FakeConnection> blocked = new AtomicReference<FakeConnection>();
        ProviderMailboxTransport cancellable = new ProviderMailboxTransport(
                new ProviderMailboxTransport.ConnectionFactory() {
                    @Override public HttpURLConnection open(URI target, String verb, int millis)
                            throws IOException {
                        FakeConnection connection =
                                new FakeConnection(target.toURL(), verb, new byte[0], true);
                        blocked.set(connection);
                        return connection;
                    }
                });
        cancellable.subscribe(ORIGIN, TOPIC, new ProviderHostPorts.MessageCallback() {
            @Override public void onMessage(String value) { }
        }, 1000);
        await(new Check() { public boolean ok() { return blocked.get() != null; } });
        cancellable.cancel();
        await(new Check() { public boolean ok() { return blocked.get().disconnected; } });
        check("cancel disconnects the active pull", blocked.get().disconnected);
        cancellable.close();

        ProviderMailboxTransport bounded = new ProviderMailboxTransport(factory);
        check("successful pull opens exactly once", opens.get() == 1);

        bounded.post(ORIGIN, TOPIC, CIPHER.getBytes(StandardCharsets.US_ASCII));
        check("sealed post opens once", opens.get() == 2);
        check("post uses fixed same-origin topic", "POST".equals(method.get())
                && seen.get().toString().equals(ORIGIN + "/" + TOPIC));
        check("post is bounded", timeout.get() == ProviderMailboxTransport.MAX_TIMEOUT_MILLIS);
        bounded.close();

        expectRefused("wrong origin", new Runnable() { public void run() {
            new ProviderMailboxTransport(factory).subscribe("https://evil.example", TOPIC,
                    new ProviderHostPorts.MessageCallback() {
                        @Override public void onMessage(String value) { }
                    }, 1000);
        }});
        expectRefused("cleartext origin", new Runnable() { public void run() {
            new ProviderMailboxTransport(factory).post("http://mailbox.awai.network", TOPIC,
                    CIPHER.getBytes(StandardCharsets.US_ASCII));
        }});
        expectRefused("bad topic", new Runnable() { public void run() {
            new ProviderMailboxTransport(factory).post(ORIGIN, "../bad",
                    CIPHER.getBytes(StandardCharsets.US_ASCII));
        }});
        expectRefused("bad timeout", new Runnable() { public void run() {
            new ProviderMailboxTransport(factory).subscribe(ORIGIN, TOPIC,
                    new ProviderHostPorts.MessageCallback() {
                        @Override public void onMessage(String value) { }
                    }, 30001);
        }});
        expectRefused("plaintext body", new Runnable() { public void run() {
            new ProviderMailboxTransport(factory).post(ORIGIN, TOPIC,
                    "Summarise this prompt".getBytes(StandardCharsets.UTF_8));
        }});

        final AtomicInteger localCalls = new AtomicInteger();
        final AtomicReference<String> localInput = new AtomicReference<String>();
        MurakumoLocalInference local = new MurakumoLocalInference(
                new MurakumoLocalInference.Boundary() {
                    @Override public ProviderHostPorts.InferenceResult generate(
                            String prompt, int maxTokens, String model, String engine) {
                        localCalls.incrementAndGet();
                        localInput.set(prompt + "|" + maxTokens + "|" + model + "|" + engine);
                        return new ProviderHostPorts.InferenceResult("Three meetings.", 4, 10, 12,
                                "llama.cpp");
                    }
                });
        ProviderHostPorts.InferenceResult result = local.infer("Summarise the week.", 16,
                "qwen3", "llama.cpp");
        check("local adapter delegates once", localCalls.get() == 1);
        check("local adapter preserves bounded result", "Three meetings.".equals(result.text)
                && result.outputTokens == 4 && result.finishedAt == 12);
        check("local adapter has no remote argument", "Summarise the week.|16|qwen3|llama.cpp"
                .equals(localInput.get()));
        expectRefused("local adapter refuses non-local engine", new Runnable() { public void run() {
            local.infer("prompt", 16, "qwen3", "remote-http");
        }});
        expectRefused("local adapter bounds prompt", new Runnable() { public void run() {
            local.infer(repeat("a", 8193), 16, "qwen3", "llama.cpp");
        }});
        expectRefused("local adapter bounds tokens", new Runnable() { public void run() {
            local.infer("prompt", 257, "qwen3", "llama.cpp");
        }});

        final String pin = repeat("a", 64);
        final AtomicInteger generateCalls = new AtomicInteger();
        final AtomicInteger bindCalls = new AtomicInteger();
        final AtomicInteger closeCalls = new AtomicInteger();
        final AtomicReference<String> seenConsent = new AtomicReference<String>();
        final MurakumoBrokerBoundary.Client healthy = new MurakumoBrokerBoundary.Client() {
            @Override public boolean isBrokerTrustedAndInstalled() { return true; }
            @Override public boolean bind(long timeoutMillis) {
                bindCalls.incrementAndGet(); return true;
            }
            @Override public String getBrokerStatusJson() {
                return "{\"ok\":true,\"remote\":false,\"runtimeReachable\":true,\"activeSessionId\":\"session-1\"}";
            }
            @Override public String generateJson(InferenceRequest request) {
                generateCalls.incrementAndGet();
                seenConsent.set(request.getConsentId());
                return "{\"ok\":true,\"remote\":false,\"text\":\"Three meetings.\",\"outputTokens\":4}";
            }
            @Override public void close() { closeCalls.incrementAndGet(); }
        };
        final AtomicInteger factoryCalls = new AtomicInteger();
        final ProviderHostPorts.BrokerBoundary broker = MurakumoLocalInference.brokerBoundary(
                SignerPinConfig.BuildProfile.RELEASE, pin,
                new MurakumoBrokerBoundary.ClientFactory() {
                    @Override public MurakumoBrokerBoundary.Client open(
                            SignerPinConfig.BuildProfile profile, String expectedPin) {
                        factoryCalls.incrementAndGet(); return healthy;
                    }
                });
        final ProviderHostPorts.BrokerConsent consent = new ProviderHostPorts.BrokerConsent() {
            @Override public ProviderHostPorts.BrokerConsentGrant request(String model) {
                return new ProviderHostPorts.BrokerConsentGrant("consent-1", "session-1", model);
            }
        };
        MurakumoLocalInference brokered = new MurakumoLocalInference(
                MurakumoLocalInference.fromBroker(broker, consent));
        ProviderHostPorts.InferenceResult viaBroker = brokered.infer(
                "Summarise the week.", 16, "qwen3", "llama.cpp");
        check("broker boundary makes one model call", generateCalls.get() == 1);
        check("broker boundary binds once and carries explicit consent", bindCalls.get() == 1
                && "consent-1".equals(seenConsent.get()));
        check("broker boundary returns the local result", "Three meetings.".equals(viaBroker.text));
        check("broker boundary closes after one call", closeCalls.get() == 1);

        final AtomicInteger refusedCalls = new AtomicInteger();
        MurakumoLocalInference missingConsent = new MurakumoLocalInference(
                MurakumoLocalInference.fromBroker(broker, new ProviderHostPorts.BrokerConsent() {
                    @Override public ProviderHostPorts.BrokerConsentGrant request(String model) {
                        return null;
                    }
                }));
        expectRefused("missing broker consent refuses before model call", new Runnable() {
            public void run() { missingConsent.infer("prompt", 16, "qwen3", "llama.cpp"); }
        });
        check("missing consent made zero additional model calls", generateCalls.get() == 1);

        final AtomicInteger staleCalls = new AtomicInteger();
        final ProviderHostPorts.BrokerBoundary stale = MurakumoLocalInference.brokerBoundary(
                SignerPinConfig.BuildProfile.RELEASE, pin,
                new MurakumoBrokerBoundary.ClientFactory() {
                    @Override public MurakumoBrokerBoundary.Client open(
                            SignerPinConfig.BuildProfile profile, String expectedPin) {
                        return new MurakumoBrokerBoundary.Client() {
                            @Override public boolean isBrokerTrustedAndInstalled() { return true; }
                            @Override public boolean bind(long timeoutMillis) { return true; }
                            @Override public String getBrokerStatusJson() {
                                return "{\"ok\":true,\"remote\":false,\"runtimeReachable\":true,\"activeSessionId\":\"new-session\"}";
                            }
                            @Override public String generateJson(InferenceRequest request) {
                                staleCalls.incrementAndGet(); return null;
                            }
                            @Override public void close() { }
                        };
                    }
                });
        MurakumoLocalInference staleConsent = new MurakumoLocalInference(
                MurakumoLocalInference.fromBroker(stale, new ProviderHostPorts.BrokerConsent() {
                    @Override public ProviderHostPorts.BrokerConsentGrant request(String model) {
                        return new ProviderHostPorts.BrokerConsentGrant("old-consent", "old-session", model);
                    }
                }));
        expectRefused("stale broker session is refused before model call", new Runnable() {
            public void run() { staleConsent.infer("prompt", 16, "qwen3", "llama.cpp"); }
        });
        check("stale session made zero model calls", staleCalls.get() == 0);

        final AtomicInteger untrustedCalls = new AtomicInteger();
        final ProviderHostPorts.BrokerBoundary untrusted = MurakumoLocalInference.brokerBoundary(
                SignerPinConfig.BuildProfile.RELEASE, "",
                new MurakumoBrokerBoundary.ClientFactory() {
                    @Override public MurakumoBrokerBoundary.Client open(
                            SignerPinConfig.BuildProfile profile, String expectedPin) {
                        untrustedCalls.incrementAndGet(); return healthy;
                    }
                });
        check("missing broker pin refuses before bind or model call", !untrusted.bind());
        check("missing broker pin opens no client and makes zero model calls",
                untrustedCalls.get() == 0 && generateCalls.get() == 1);

        check("remote broker response is refused", MurakumoBrokerBoundary.readStatus(
                "{\"ok\":true,\"remote\":true,\"runtimeReachable\":true,\"activeSessionId\":\"s\"}").available == false);
        check("broker error maps to fixed code", "broker-consent-required".equals(
                MurakumoBrokerBoundary.fixedBrokerError(
                        "{\"ok\":false,\"error\":{\"code\":\"CONSENT_REQUIRED\"}}")));

        final AtomicInteger wrongModelCalls = new AtomicInteger();
        final ProviderHostPorts.BrokerBoundary wrongModel = MurakumoLocalInference.brokerBoundary(
                SignerPinConfig.BuildProfile.RELEASE, pin,
                new MurakumoBrokerBoundary.ClientFactory() {
                    @Override public MurakumoBrokerBoundary.Client open(
                            SignerPinConfig.BuildProfile profile, String expectedPin) {
                        return new MurakumoBrokerBoundary.Client() {
                            @Override public boolean isBrokerTrustedAndInstalled() { return true; }
                            @Override public boolean bind(long timeoutMillis) { return true; }
                            @Override public String getBrokerStatusJson() {
                                return "{\"ok\":true,\"remote\":false,\"runtimeReachable\":true,\"activeSessionId\":\"session-1\"}";
                            }
                            @Override public String generateJson(InferenceRequest request) {
                                wrongModelCalls.incrementAndGet(); return null;
                            }
                            @Override public void close() { }
                        };
                    }
                });
        MurakumoLocalInference mismatchedGrant = new MurakumoLocalInference(
                MurakumoLocalInference.fromBroker(wrongModel, new ProviderHostPorts.BrokerConsent() {
                    @Override public ProviderHostPorts.BrokerConsentGrant request(String model) {
                        return new ProviderHostPorts.BrokerConsentGrant("consent-1", "session-1", "other-model");
                    }
                }));
        expectRefused("consent grant for a different model is refused before model call", new Runnable() {
            public void run() { mismatchedGrant.infer("prompt", 16, "qwen3", "llama.cpp"); }
        });
        check("model-mismatched consent made zero model calls", wrongModelCalls.get() == 0);

        expectRefused("closed transport refuses polling", new Runnable() { public void run() {
            failing.subscribe(ORIGIN, TOPIC, new ProviderHostPorts.MessageCallback() {
                @Override public void onMessage(String value) { }
            }, 1000);
        }});

        System.out.println("HostAdapterTest: " + passed + " passed, " + failed + " failed");
        if (failed != 0) System.exit(1);
    }

    private static void check(String name, boolean ok) {
        if (ok) passed++; else { failed++; System.out.println("FAIL " + name); }
    }

    private static void expectRefused(String name, Runnable action) {
        try { action.run(); check(name, false); }
        catch (RuntimeException expected) { check(name, true); }
    }

    private static void await(Check check) throws Exception {
        for (int i = 0; i < 200; i++) {
            if (check.ok()) return;
            Thread.sleep(10);
        }
        throw new AssertionError("timed out");
    }

    private static String repeat(String value, int count) {
        StringBuilder out = new StringBuilder();
        for (int i = 0; i < count; i++) out.append(value);
        return out.toString();
    }

    private interface Check { boolean ok(); }

    private static final class FakeConnection extends HttpURLConnection {
        private final byte[] input;
        private final ByteArrayOutputStream output = new ByteArrayOutputStream();
        private final boolean blocking;
        volatile boolean disconnected;

        FakeConnection(URL url, String method, byte[] input) {
            this(url, method, input, false);
        }

        FakeConnection(URL url, String method, byte[] input, boolean blocking) {
            super(url);
            this.input = input;
            this.method = method;
            this.blocking = blocking;
        }

        @Override public void disconnect() {
            disconnected = true;
            synchronized (this) { notifyAll(); }
        }
        @Override public boolean usingProxy() { return false; }
        @Override public void connect() { }
        @Override public int getResponseCode() { return 200; }
        @Override public InputStream getInputStream() throws IOException {
            if (blocking) {
                synchronized (this) {
                    while (!disconnected) {
                        try { wait(); } catch (InterruptedException interrupted) {
                            Thread.currentThread().interrupt();
                            throw new IOException("cancelled");
                        }
                    }
                }
                throw new IOException("cancelled");
            }
            return new ByteArrayInputStream(input);
        }
        @Override public OutputStream getOutputStream() { return output; }
        @Override public void setFixedLengthStreamingMode(int length) { }
    }
}

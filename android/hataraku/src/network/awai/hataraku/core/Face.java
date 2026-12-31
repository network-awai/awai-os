package network.awai.hataraku.core;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.util.List;
import java.util.Map;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Semaphore;
import java.util.concurrent.atomic.AtomicInteger;

/** The owner's own door: the agent API for programs on this machine. It listens on 127.0.0.1 and nowhere else. */
public final class Face implements AutoCloseable {
    public static final int PORT = 18900, MAX_TOKENS = 8192;
    private static final int CALLERS = 8;

    public interface Inside {
        Model.Found model();
        /** The owner's own engine, or null while it is not ready. */
        Chat.Engine engine();
        /** The first question of this machine began, or the last one ended. */
        default void busy(boolean yes) {}
    }
    private final Inside inside;
    private final ServerSocket door;
    private final ExecutorService callers = Executors.newFixedThreadPool(CALLERS);
    private final Semaphore room = new Semaphore(CALLERS);
    private final AtomicInteger asking = new AtomicInteger();
    /** One question is seldom alone. For this long after it no job of others is taken. */
    static final long QUIET_MS = 30_000;
    private volatile long askedAt = Long.MIN_VALUE / 2;

    public Face(Inside inside, int port) throws IOException {
        this.inside = inside;
        door = new ServerSocket();
        door.setReuseAddress(true);
        door.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), port), 16);
        Thread t = new Thread(this::open, "own-door");
        t.setDaemon(true);
        t.start();
    }
    public int port() { return door.getLocalPort(); }
    /** A question of this machine is being answered right now. */
    public boolean asking() { return asking.get() > 0; }
    /** The owner is using the machine, so jobs of others wait. */
    public boolean inUse() { return asking() || System.nanoTime() / 1_000_000 - askedAt < QUIET_MS; }
    public boolean closed() { return door.isClosed(); }
    @Override public void close() { try { door.close(); } catch (IOException e) { /* closed is closed */ } callers.shutdownNow(); }

    private synchronized void count(int by) { int n = asking.addAndGet(by); if (by > 0 ? n == 1 : n == 0) inside.busy(n > 0); }
    private void open() {
        while (!door.isClosed()) {
            Socket s = null;
            try {
                s = door.accept();
                s.setSoTimeout(30_000);
                if (!room.tryAcquire()) { Http.answer(s.getOutputStream(), 503, error("too-many-callers")); s.close(); continue; }
                Socket c = s;
                callers.execute(() -> { try (c) { serve(c); } catch (IOException | RuntimeException e) { /* the caller went away */ } finally { room.release(); } });
            } catch (IOException | RuntimeException e) { if (s != null) try { s.close(); } catch (IOException again) { /* gone */ } }
        }
    }
    static String error(String why) { return Json.text(Json.of("error", Json.of("message", why, "type", "awai", "code", why))); }

    private void serve(Socket c) throws IOException {
        InputStream in = new BufferedInputStream(c.getInputStream());
        OutputStream out = c.getOutputStream();
        try {
            Http.Head h = Http.head(in);
            if (h == null) return;
            Door.Answer may = Door.check(c.getInetAddress(), c.getLocalAddress(), port(), h, null);
            if (may.status() != 200) { Http.answer(out, may.status(), error(may.why())); return; }
            Model.Found m = inside.model();
            boolean ready = m.problem() == null && inside.engine() != null;
            String path = h.path().split("\\?", 2)[0], what = h.method() + " " + path;
            switch (what) {
                case "GET /health" -> Http.answer(out, ready ? 200 : 503, Json.text(Json.of("status", ready ? "ok" : m.problem() != null ? m.problem() : "engine-not-ready")));
                case "GET /v1/models" -> Http.answer(out, 200, Json.text(Json.of("object", "list", "data", m.problem() != null ? List.of() : List.of(Json.of("id", m.id(), "object", "model", "owned_by", "this-machine")))));
                case "GET /.well-known/agent-card.json" -> Http.answer(out, 200, Json.text(card(m, port())));
                case "POST /v1/chat/completions" -> {
                    if (!ready) { Http.answer(out, 503, error(m.problem() != null ? m.problem() : "engine-not-ready")); return; }
                    byte[] q;
                    try { q = Chat.request(Json.object(new String(Http.body(in, h, Chat.MAX_BODY), StandardCharsets.UTF_8)), MAX_TOKENS, true); }
                    catch (IllegalArgumentException e) { Http.answer(out, 400, error("request-not-valid")); return; }
                    count(1);
                    try { Chat.relay(inside.engine(), q, out); } finally { askedAt = System.nanoTime() / 1_000_000; count(-1); }
                }
                default -> Http.answer(out, List.of("/health", "/v1/models", "/v1/chat/completions", "/.well-known/agent-card.json").contains(path) ? 405 : 404, error("not-here"));
            }
        } catch (Http.Refused e) { Http.answer(out, e.status, error(e.getMessage())); }
    }
    /** Says what this agent is, in the form of an A2A agent card. It speaks the OpenAI chat form, not A2A's own calls. */
    static Map<String, Object> card(Model.Found m, int port) {
        String at = "http://127.0.0.1:" + port + "/v1/chat/completions";
        return Json.of("protocolVersion", "0.3.0", "name", "Hataraku", "description", "A language model on this machine. Reads and answers text. It keeps no text.", "version", "0.1.0", "url", at, "preferredTransport", "OPENAI-CHAT-COMPLETIONS",
            "capabilities", Json.of("streaming", true, "pushNotifications", false), "defaultInputModes", List.of("text/plain"), "defaultOutputModes", List.of("text/plain"),
            "skills", List.of(Json.of("id", "chat", "name", "Chat", "description", "Answers a conversation.", "tags", m.problem() == null ? List.of("chat", m.id()) : List.of("chat"))));
    }
}

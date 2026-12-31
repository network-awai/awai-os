package network.awai.hataraku.core;

import java.io.BufferedInputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.charset.StandardCharsets;
import java.util.HashMap;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.ScheduledExecutorService;
import java.util.concurrent.Semaphore;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicInteger;

/**
 * The owner's own door: the agent API for programs on this machine. It listens on 127.0.0.1. When the owner opened it to
 * their network, it listens on the one address of this computer there too ({@link #network}), never on all addresses.
 */
public final class Face implements AutoCloseable {
    public static final int PORT = 18900, MAX_TOKENS = 8192;
    private static final int CALLERS = 8;
    /** Places of other computers. They are beside those of this machine's own programs. */
    private static final int OTHERS = 4;
    /** So many may stand in the door to the network without having shown a key, and so many of one address. They hold none of the places, or one computer without a key could keep everybody else out. */
    static final int KNOCKING = 16, KNOCKING_ALIKE = 4;
    /** So many may come within {@link #LATELY_MS} and leave without having shown a key, in all and from one address. Each of them costs a signature in the key store, which the machine's own key needs too. */
    static final int LATELY = 60, LATELY_ALIKE = 20, LATELY_MS = 10_000;
    /** How long a question may take to arrive. A caller that sends one letter at a time does not hold a place for longer. */
    static final int ARRIVE_MS = 30_000;
    /** Another computer has to show its key within this time. */
    static final int KEY_MS = 5_000;
    /** The most the engine writes and works for one question of another computer. A program of this machine may be waiting. */
    static final int OTHERS_TOKENS = 2048, OTHERS_MS = 3 * 60_000;

    public interface Inside {
        Model.Found model();
        /** The owner's own engine, or null while it is not ready. */
        Chat.Engine engine();
        /** Whether the key with this digest opens the door to the network at this moment. A key that was taken back does not, also while the door itself has not been closed yet. */
        default boolean opens(String digest) { return true; }
        /** The first question began, or the last one ended. */
        default void busy(boolean yes) {}
    }
    private final Inside inside;
    private final ServerSocket door;
    /** The door to the network: everybody who is in it goes when it closes. */
    private record Gate(ServerSocket door, Lan.Place place, String digest, Tls tls, Set<Guest> in, Strangers strangers) {}
    /** Who came lately and has not shown a key. Guarded by {@link Gate#in}. */
    private static final class Strangers {
        private final Map<InetAddress, Integer> of = new HashMap<>();
        private long since;
        private int all;
        boolean comes(InetAddress a, long now) {
            if (now - since >= LATELY_MS) { of.clear(); all = 0; since = now; }
            if (all >= LATELY || of.getOrDefault(a, 0) >= LATELY_ALIKE) return false;
            all++; of.merge(a, 1, Integer::sum); return true;
        }
        /** They showed the key. */
        void known(InetAddress a) { if (of.getOrDefault(a, 0) > 0) { all--; of.merge(a, -1, Integer::sum); } }
    }
    /** Another computer that is inside, with the line to the engine while its question is there. */
    private static final class Guest {
        private final Socket socket;
        private Chat.Line line;
        private boolean gone;
        /** Has shown the key. Read and written with the lock of the gate's list. */
        private boolean known;
        Guest(Socket s) { socket = s; }
        synchronized Chat.Line holds(Chat.Line l) throws IOException { if (gone) { l.close(); throw new IOException("closed"); } return line = l; }
        /** Ends the work of the engine too. An answer that comes as a whole is written nowhere before it is complete, so the engine would not notice. */
        synchronized void end() { gone = true; if (line != null) line.close(); try { socket.close(); } catch (IOException e) { /* gone */ } }
    }
    private volatile Gate gate;
    private Thread gateListens;
    /** Only one question of other computers is at the engine, so a program of this machine waits for one answer at most. */
    private final Semaphore others = new Semaphore(OTHERS), turn = new Semaphore(1, true);
    private final ExecutorService callers = Executors.newFixedThreadPool(CALLERS), guests = Executors.newFixedThreadPool(KNOCKING + OTHERS);
    private final ScheduledExecutorService clock = Executors.newSingleThreadScheduledExecutor(r -> { Thread t = new Thread(r, "door-clock"); t.setDaemon(true); return t; });
    private final Semaphore room = new Semaphore(CALLERS);
    private final AtomicInteger asking = new AtomicInteger();
    /** One question is seldom alone. For this long after it no job of others is taken. */
    static final long QUIET_MS = 30_000;
    private volatile long askedAt = Long.MIN_VALUE / 2;
    /** The engine that may still know a question of another computer. Until it has forgotten it, own questions reuse nothing: one of them may already wait inside the engine, before the call to forget. */
    private volatile Chat.Engine knowsOthers;

    public Face(Inside inside, int port) throws IOException {
        this.inside = inside;
        door = new ServerSocket();
        door.setReuseAddress(true);
        door.bind(new InetSocketAddress(InetAddress.getByAddress(new byte[] {127, 0, 0, 1}), port), 16);
        listen(door, null, "own-door");
    }
    private Thread listen(ServerSocket at, Gate g, String name) { Thread t = new Thread(() -> open(at, g), name); t.setDaemon(true); t.start(); return t; }

    /**
     * Opens the door to the owner's network, or closes it when one of the first two is null. With another address, another key
     * or another way of speaking the old door closes first, and a question that came through it is cut off.
     *
     * @param line speaks TLS. Without it the encrypted way stays closed; it never becomes the other one. A door speaks one of the
     *     two, so nobody can talk a caller out of the encrypted one.
     */
    public synchronized void network(Lan.Place place, Lan.Way way, Tls line) throws IOException {
        Tls tls = way == null || way.plain() ? null : line;
        String digest = way == null || !way.plain() && tls == null ? null : way.digest();
        Gate g = gate;
        if (g == null ? place == null || digest == null : g.place.equals(place) && g.digest.equals(digest) && g.tls == tls) return;
        gate = null;
        if (g != null) {
            // Everybody inside goes, also when the system does not close the door as it should.
            try { g.door.close(); } finally { synchronized (g.in) { g.in.forEach(Guest::end); g.in.clear(); } }
            // The address is free only when the thread that was listening has let go of it.
            try { gateListens.join(2000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        }
        if (place == null || digest == null || door.isClosed()) return;
        ServerSocket at = new ServerSocket();
        try { at.setReuseAddress(true); at.bind(new InetSocketAddress(place.here(), port()), 16); } catch (IOException e) { at.close(); throw e; }
        gate = new Gate(at, place, digest, tls, new HashSet<>(), new Strangers());
        gateListens = listen(at, gate, "network-door");
    }
    /** The address other computers use, or null while the door to the network is closed. */
    public String networkAddress() { Gate g = gate; return g == null ? null : where(g); }
    private String where(Gate g) { return (g.tls == null ? "http://" : "https://") + g.place.here().getHostAddress() + ":" + port(); }
    public int port() { return door.getLocalPort(); }
    /** A question of this machine is being answered right now. */
    public boolean asking() { return asking.get() > 0; }
    /** The owner is using the machine, so jobs of others wait. */
    public boolean inUse() { return asking() || System.nanoTime() / 1_000_000 - askedAt < QUIET_MS; }
    public boolean closed() { return door.isClosed(); }
    /** The own door first: once it is closed, nobody opens the one to the network again. */
    @Override public void close() {
        try { door.close(); } catch (IOException e) { /* closed is closed */ }
        try { network(null, null, null); } catch (IOException e) { /* closed is closed */ }
        callers.shutdownNow(); guests.shutdownNow(); clock.shutdownNow();
    }

    private synchronized void count(int by) { int n = asking.addAndGet(by); if (by > 0 ? n == 1 : n == 0) inside.busy(n > 0); }
    private void open(ServerSocket at, Gate g) {
        while (!at.isClosed()) {
            Socket s = null;
            try {
                s = at.accept();
                s.setSoTimeout(ARRIVE_MS);
                // Somebody who is not of this network does not get a place, and no answer either.
                if (g != null && !g.place.near(s.getInetAddress())) { s.close(); continue; }
                Guest who = g == null ? null : new Guest(s);
                // Words without TLS would only look like a broken connection there.
                if (g == null ? !room.tryAcquire() : !knocks(g, who)) { if (g != null && g.tls != null) s.close(); else full(s); continue; }
                Socket c = s;
                Runnable leave = () -> { if (g == null) room.release(); else synchronized (g.in) { g.in.remove(who); } };
                // Whatever goes wrong with one caller, also an Error, must not end the app.
                try { (g == null ? callers : guests).execute(() -> { try (c) { serve(c, g, who); } catch (Throwable e) { /* the caller went away */ } finally { leave.run(); } }); }
                catch (RuntimeException e) { leave.run(); throw e; }
            } catch (IOException | RuntimeException e) { if (s != null) try { s.close(); } catch (IOException again) { /* gone */ } }
        }
    }
    /** Lets somebody of the network stand in the door until they show the key. */
    private boolean knocks(Gate g, Guest who) throws IOException {
        synchronized (g.in) {
            // After the door closed nobody is let in any more, also not the one that stood in it.
            if (gate != g) throw new IOException("closed");
            int all = 0, alike = 0;
            for (Guest o : g.in) if (!o.known) { all++; if (o.socket.getInetAddress().equals(who.socket.getInetAddress())) alike++; }
            return all < KNOCKING && alike < KNOCKING_ALIKE && (g.tls == null || g.strangers.comes(who.socket.getInetAddress(), System.nanoTime() / 1_000_000)) && g.in.add(who);
        }
    }
    private static void full(Socket s) throws IOException { try (s) { Http.answer(s.getOutputStream(), 503, error("too-many-callers")); } }
    /** Reads from a caller until the time in `end` is over. */
    private static InputStream until(Socket c, long[] end) throws IOException {
        InputStream in = c.getInputStream();
        return new InputStream() {
            @Override public int read() throws IOException { byte[] b = new byte[1]; return read(b, 0, 1) < 0 ? -1 : b[0] & 0xff; }
            @Override public int read(byte[] b, int from, int n) throws IOException {
                long left = end[0] - System.nanoTime() / 1_000_000;
                if (left <= 0) throw new SocketTimeoutException();
                c.setSoTimeout((int) left);
                return in.read(b, from, n);
            }
        };
    }
    static String error(String why) { return Json.text(Json.of("error", Json.of("message", why, "type", "awai", "code", why))); }

    private void serve(Socket c, Gate g, Guest who) throws IOException {
        long now = System.nanoTime() / 1_000_000;
        long[] end = {now + (g == null ? ARRIVE_MS : KEY_MS)};
        // A handshake in many small pieces is not one read, so the time for it is kept here. The line is cut below TLS, where nothing waits for the other side.
        Future<?> strange = g == null ? null : clock.schedule(() -> { synchronized (g.in) { if (who.known) return; } who.end(); }, KEY_MS, TimeUnit.MILLISECONDS);
        Socket line = g == null || g.tls == null ? c : g.tls.on(c);
        InputStream in = new BufferedInputStream(until(line, end));
        OutputStream out = line.getOutputStream();
        boolean placed = false;
        try {
            Http.Head h = Http.head(in);
            if (h == null) return;
            Door.Answer may = Door.check(c.getInetAddress(), c.getLocalAddress(), port(), h, g == null ? null : g.place, g == null ? null : g.digest);
            String challenge = may.status() == 401 && g.tls != null ? Tls.challenge(h) : null;
            if (challenge != null) { Http.answer(out, 200, Json.text(Json.of("proof", g.tls.proof(g.digest, challenge)))); return; }
            if (may.status() != 200) { Http.answer(out, may.status(), error(may.why())); return; }
            if (g != null) {
                // Only now, because this reads the whole state, and nobody without a key should make this computer do that.
                if (!inside.opens(g.digest)) return;
                synchronized (g.in) { who.known = true; g.strangers.known(c.getInetAddress()); }
                if (!(placed = others.tryAcquire())) { Http.answer(out, 503, error("too-many-callers")); return; }
            }
            end[0] = now + ARRIVE_MS;
            Model.Found m = inside.model();
            boolean ready = m.problem() == null && inside.engine() != null;
            String path = h.path().split("\\?", 2)[0], what = h.method() + " " + path;
            switch (what) {
                case "GET /health" -> Http.answer(out, ready ? 200 : 503, Json.text(Json.of("status", ready ? "ok" : m.problem() != null ? m.problem() : "engine-not-ready")));
                case "GET /v1/models" -> Http.answer(out, 200, Json.text(Json.of("object", "list", "data", m.problem() != null ? List.of() : List.of(Json.of("id", m.id(), "object", "model", "owned_by", "this-machine")))));
                case "GET /.well-known/agent-card.json" -> Http.answer(out, 200, Json.text(card(m, g == null ? "http://127.0.0.1:" + port() : where(g), g != null)));
                case "POST /v1/chat/completions" -> {
                    if (!ready) { Http.answer(out, 503, error(m.problem() != null ? m.problem() : "engine-not-ready")); return; }
                    byte[] q;
                    try {
                        Map<String, Object> asked = Json.object(new String(Http.body(in, h, Chat.MAX_BODY), StandardCharsets.UTF_8));
                        // The engine makes a grammar of these. Nobody has checked how long a bad one keeps it, and own programs wait for the same engine.
                        if (g != null && (asked.containsKey("tools") || asked.containsKey("response_format"))) { Http.answer(out, 400, error("tools-and-formats-are-for-own-programs")); return; }
                        // The engine says how much of a question it still knew from the last one. Another computer could find out with that what was asked here.
                        q = Chat.request(asked, g == null ? MAX_TOKENS : OTHERS_TOKENS, g == null && (knowsOthers == null || knowsOthers != inside.engine()));
                    } catch (IllegalArgumentException e) { Http.answer(out, 400, error("request-not-valid")); return; }
                    if (g != null) try { turn.acquire(); } catch (InterruptedException e) { return; }
                    try {
                        // It may have waited long. Its door can be closed by now, its key taken back, or the engine gone.
                        Chat.Engine e = inside.engine();
                        if (g != null && (gate != g || !inside.opens(g.digest))) return;
                        if (e == null) { Http.answer(out, 503, error("engine-not-ready")); return; }
                        Future<?> late = g == null ? null : clock.schedule(who::end, OTHERS_MS, TimeUnit.MILLISECONDS);
                        count(1);
                        if (g != null) knowsOthers = e;
                        try { Chat.relay(g == null ? e : () -> who.holds(e.open()), q, out); }
                        finally {
                            if (late != null) late.cancel(false);
                            // And own programs do not find out what the other computer asked.
                            if (g != null && Chat.forget(e)) knowsOthers = null;
                            askedAt = System.nanoTime() / 1_000_000; count(-1);
                        }
                    } finally { if (g != null) turn.release(); }
                }
                default -> Http.answer(out, List.of("/health", "/v1/models", "/v1/chat/completions", "/.well-known/agent-card.json").contains(path) ? 405 : 404, error("not-here"));
            }
        } catch (Http.Refused e) { Http.answer(out, e.status, error(e.getMessage())); }
        finally {
            if (strange != null) strange.cancel(false);
            if (placed) others.release();
            // Says goodbye, so that the caller can tell a whole answer from one that was cut off. It does not wait for one who no longer reads.
            if (line != c) { Future<?> late = clock.schedule(who::end, KEY_MS, TimeUnit.MILLISECONDS); try { line.close(); } finally { late.cancel(false); } }
        }
    }
    /** Says what this agent is, in the form of an A2A agent card. It speaks the OpenAI chat form, not A2A's own calls. */
    static Map<String, Object> card(Model.Found m, String where, boolean key) {
        String at = where + "/v1/chat/completions";
        Map<String, Object> card = Json.of("protocolVersion", "0.3.0", "name", "Hataraku", "description", "A language model on this machine. Reads and answers text. It keeps no text.", "version", "0.1.0", "url", at, "preferredTransport", "OPENAI-CHAT-COMPLETIONS",
            "capabilities", Json.of("streaming", true, "pushNotifications", false), "defaultInputModes", List.of("text/plain"), "defaultOutputModes", List.of("text/plain"),
            "skills", List.of(Json.of("id", "chat", "name", "Chat", "description", "Answers a conversation.", "tags", m.problem() == null ? List.of("chat", m.id()) : List.of("chat"))));
        if (key) { card.put("securitySchemes", Json.of("key", Json.of("type", "http", "scheme", "bearer"))); card.put("security", List.of(Json.of("key", List.of()))); }
        return card;
    }
}

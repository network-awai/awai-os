package network.awai.hataraku.core;

import java.io.IOException;
import java.util.ArrayDeque;
import java.util.ArrayList;
import java.util.Deque;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.Executor;

/**
 * The machine's side of the loop: what the owner agreed to, which jobs it takes, and the receipts it signs. The rules are
 * those of `ai-server-loop.mts`; the desk plays the same records through that file and has the last word.
 *
 * Every step is on the disk before anything follows from it. A record for the desk stays in the outbox until the desk has
 * answered it, so a cut line or a power cut loses none. The text of a job is only ever in memory, and so is the answer;
 * the disk gets digests and the answer sealed to the asker, for the case that the asker did not get it.
 */
public final class Node {
    /** What the program around this class gives it. */
    public interface Ports {
        long now();
        Records.Signer key();
        long freeBytes();
        /** powerW, tempC, osHeat, personIsUsingIt (`ServerReading`). */
        Map<String, Object> reading();
        /** The model that is loaded for jobs, or one with a problem. */
        Model.Found model();
        /** The engine for jobs, or null while none is ready. It is not the one the owner's own door uses. */
        Chat.Engine engine();
        void post(String topic, String sealed, long until) throws IOException;
        void sleep(long ms);
    }
    /** Fixed when the app is built: whose ledger, where it reads, and who may ask. */
    public record Net(String loop, String desk, Mail.Box deskBox, Set<String> buyers) {}

    public static final long MIN_FREE = 64L << 20, RESEND_SEC = 30, REPORT_SEC = 90, HELLO_SEC = 2700, KEEP_JOB_SEC = 86_400;
    public static final int MAX_TOKENS = 1024, MAX_WAITING = 4, MAX_RECORDS = 32, MAX_RECORD_BYTES = 40_000;

    /** The owner's own use. Everything below is about lending: jobs of others, which take the owner's signature. */
    public final Own own;
    private final Store store;
    private final Ports ports;
    private final Net net;
    private final Executor worker;
    private final Hpke.Pair box;
    private final String topic, unit;
    /** Jobs that are being worked on or wait for it, by this process. */
    private final Set<String> active = new HashSet<>();
    private volatile Chat.Line line;
    private long sentAt = -1, saidAt = -1, hurriedAt = -1;
    /** Whether the last report had an offer. */
    private boolean offered;
    /** The digests of the records whose answer is on the way. */
    private final Set<String> said = new HashSet<>();
    /** Why the last job or letter was not taken; for the screen. */
    public volatile String lastProblem;

    public Node(Store store, Ports ports, Net net, Executor worker) throws IOException {
        own = new Own(store); this.store = store; this.ports = ports; this.net = net; this.worker = worker;
        if (Json.map(store.read().get("self")) == null) {
            Hpke.Pair p = Hpke.generate();
            store.write(s -> s.put("self", Json.of("topic", Crypto.random(16), "secret", Crypto.hex(p.secret()), "open", Crypto.hex(p.open()))));
        }
        Map<String, Object> self = Json.map(store.read().get("self"));
        box = new Hpke.Pair(Crypto.unhex(Json.str(self, "secret")), Crypto.unhex(Json.str(self, "open")));
        topic = Json.str(self, "topic");
        unit = unitOf(ports.key().did());
    }
    public static String unitOf(String did) { return "unit-" + Crypto.sha256Hex(did).substring(0, 16); }
    public String topic() { return topic; }
    public String unit() { return unit; }
    public Map<String, Object> state() { return store.read(); }

    // ---------------------------------------------------------------- the owner

    /** Of the lending. */
    public static String run(Map<String, Object> s) { String r = Json.str(s, "run"); return r == null ? "new" : r; }
    /** The stop the owner pressed, from the press on. It counts before the disk has it, and also while the disk does not take it. */
    private final Press halt = new Press();
    private final Object stopping = new Object();
    /** The same as `run` of the state, but a stop that is not on the disk yet counts. */
    public String run() { return run(counted()); }
    /** For the screen: the state with a stop in it that the disk does not have yet. */
    public Map<String, Object> shown() { return counted(); }
    /** The state with the stop in it. The stop is asked first: asked after, it could be gone already and the state still the old one. */
    private Map<String, Object> counted() { String h = halt.what(); Map<String, Object> s = store.read(); if (h != null && ends(h, run(s))) { s.put("run", h.equals("withdraw") ? "stopped" : "paused"); for (Object o : jobs(s).values()) if ("taken".equals(Json.str(Json.map(o), "status"))) Json.map(o).put("status", "abandoned"); } return s; }
    /** Whether the mailbox must be read: jobs may come, or something that was said or done is not settled yet. */
    public boolean needsLine() { return needsLine(store.read(), ports.now()); }
    private boolean needsLine(Map<String, Object> s, long now) {
        if (halt.what() != null || run(s).equals("on") || !outbox(s).isEmpty()) return true;
        for (Object o : jobs(s).values()) { Map<String, Object> j = Json.map(o); if (Set.of("taken", "delivered").contains(Json.str(j, "status")) && !Set.of("settled", "refunded").contains(String.valueOf(j.get("ledger"))) && now < Json.num(j, "until", 0) + 3600) return true; }
        return false;
    }
    /** Why nothing may run now, whatever it is; empty when the owner's agreement holds. */
    public List<String> againstRunning() { return againstRunning(counted(), ports.now()); }
    private List<String> againstRunning(Map<String, Object> s, long now) {
        String run = run(s);
        if (!run.equals("on")) return List.of(switch (run) { case "paused" -> "paused-by-owner"; case "stopped" -> "stopped"; default -> "no-signed-consent"; });
        if (now + 120 < Json.num(s, "lastSeen", 0)) return List.of("clock-goes-back");
        return Consent.against(Json.map(s.get("consent")), Json.str(s, "account"), ports.key().did(), Json.num(s, "signedAt", -1), now, false);
    }
    /** Take it when the owner presses, before the screen lock and the signature, and hand it to {@link #agree} or {@link #resume}. */
    public int pressed() { return halt.count(); }
    /** The owner says no. An agreement or a resume that is being signed does not count any more; what runs goes on. */
    public void cancel() { halt.cancel(); }
    /** Whether the disk would bring back what was stopped. */
    public boolean unsettled() { String h = halt.what(); return h != null && ends(h, run(store.read())); }
    private static boolean ends(String kind, String run) { return run.equals("on") || kind.equals("withdraw") && run.equals("paused"); }
    /**
     * What the owner signed on the first screen. `claim` is null when the machine is theirs already. Throws only before
     * anything has changed.
     */
    public void agree(Map<String, Object> claim, Map<String, Object> consent, int pressed) throws IOException {
        long now = ports.now();
        Map<String, Object> s0 = store.read(), d = Json.map(consent.get("delegation"));
        String account = claim == null ? Json.str(s0, "account") : Json.str(Json.map(claim.get("binding")), "account");
        // A machine has one owner. Somebody else at the screen, with another lock, does not take it over.
        if (Json.str(s0, "account") != null && !Json.str(s0, "account").equals(account)) throw new IllegalArgumentException("not-the-owner");
        List<String> no = Consent.against(d, account, ports.key().did(), Json.num(s0, "signedAt", -1), now, true);
        if (!no.isEmpty()) throw new IllegalArgumentException(no.get(0));
        synchronized (stopping) { halt.still(pressed); store.write(s -> {
            s.put("asked", true); s.put("askers", new ArrayList<>(new java.util.TreeSet<>(net.buyers()))); s.put("account", account); s.put("consent", d); s.put("run", "on"); s.put("signedAt", Consent.seconds(Json.str(d, "issuedAt")));
            s.put("wallet", Json.map(d.get("server")).get("wallet")); for (String k : List.of("refused", "signAgain", "signLate", "walletNext", "resumedAt")) s.remove(k); s.put("offerUntil", 0L); s.put("lastSeen", now);
            // A stop that never left the machine is over with this signature. Said later, it would end the new agreement.
            outbox(s).removeIf(o -> Set.of("withdraw", "pause", "start-serving").contains(String.valueOf(Records.stepOf(Json.map(o)))));
            if (claim != null) put(s, claim);
            put(s, consent);
        }); halt.written(pressed); }
        // It is agreed from here on. What does not work now is done by the next tick.
        try { serve(); } catch (IOException | RuntimeException later) { lastProblem = "disk-or-line"; }
    }
    /**
     * One press. `kind` is "pause" (going on takes the owner's signature) or "withdraw" (starting takes a new agreement). The
     * work ends at once, and nothing here waits. {@link #record} puts the stop on the disk and says it.
     */
    public void stop(String kind) {
        halt.stop(kind);
        Chat.Line l = line;
        if (l != null) l.close();
    }
    /** Throws when the disk does not take the stop. It holds all the same, and {@link #tick} writes it later. */
    public void record() throws IOException { settle(); flush(); }
    private void settle() throws IOException { synchronized (stopping) {
        int n = halt.count();
        String kind = halt.what();
        if (kind == null) return;
        if (!ends(kind, run(store.read()))) { halt.written(n); return; }
        long now = ports.now();
        store.write(s -> {
            s.put("run", kind.equals("pause") ? "paused" : "stopped");
            s.put("offerUntil", 0L); s.put("lastSeen", now);
            for (Map.Entry<String, Object> e : jobs(s).entrySet()) if ("taken".equals(Json.str(Json.map(e.getValue()), "status"))) {
                Json.map(e.getValue()).put("status", "abandoned");
                put(s, say(Json.of("type", "abandon-job", "job", e.getKey())));
            }
            if (kind.equals("pause")) put(s, say(Json.of("type", "pause", "unit", unit, "from", "owner")));
            else { s.put("signedAt", now); s.remove("consent"); s.remove("askers"); put(s, say(Json.of("type", "withdraw", "unit", unit))); }
        });
        halt.written(n);
    } }
    /** @param order made with {@link Records#resume} */
    public void resume(Map<String, Object> order, int pressed) throws IOException {
        Map<String, Object> o = Json.map(order.get("order"));
        synchronized (stopping) { halt.still(pressed); store.write(s -> { if (run(s).equals("paused")) { s.put("run", "on"); s.put("offerUntil", Consent.seconds(Json.str(o, "offerUntil"))); s.put("resumedAt", o.get("issuedAt")); s.remove("signAgain"); s.remove("signLate"); outbox(s).removeIf(x -> "pause".equals(Records.stepOf(Json.map(x)))); put(s, order); } }); halt.written(pressed); }
        flush();
    }
    /** The old wallet stays until the ledger has taken the new one. @param record made with {@link Records#wallet} */
    public void changeWallet(Map<String, Object> record) throws IOException {
        Map<String, Object> c = Json.map(record.get("change")), body = Consent.unsigned(c);
        long at = Consent.seconds(Json.str(c, "issuedAt"));
        store.write(s -> {
            if (!Consent.signed(Json.str(s, "account"), Consent.payload("wallet", body), Json.map(c.get("passkey"))) || at <= Math.max(Json.num(s, "signedAt", -1), Json.num(s, "walletAt", -1))) throw new IllegalArgumentException("not-signed-by-the-owner");
            s.put("walletNext", c.get("wallet")); s.put("walletAt", at); s.remove("signAgain"); s.remove("signLate");
            put(s, record);
        });
        flush();
    }

    // ---------------------------------------------------------------- the desk

    private Map<String, Object> say(Map<String, Object> step) { return Records.message(ports.key(), net.loop(), ports.now(), step); }
    @SuppressWarnings("unchecked") private static List<Object> outbox(Map<String, Object> s) { return (List<Object>) s.computeIfAbsent("outbox", k -> new ArrayList<>()); }
    private static void put(Map<String, Object> s, Map<String, Object> record) { outbox(s).add(record); }
    /** Reasons that go away by themselves while the machine starts. */
    private static final Set<String> NOT_YET = Set.of("engine-not-ready", "model-not-checked", "no-open-offer");
    private static Map<String, Object> jobs(Map<String, Object> s) { return Json.map(s.computeIfAbsent("jobs", k -> Json.of())); }
    public static String digest(Map<String, Object> record) { return Crypto.sha256Hex(Json.canonical(record)); }

    /** Call once when the program starts: the power may have been off. */
    public void started() throws IOException {
        if (!Set.of("on", "paused").contains(run(store.read()))) return;
        store.write(s -> { s.put("offerUntil", 0L); put(s, say(Json.of("type", "restart", "unit", unit))); });
        serve();
    }
    /** Makes or renews the offer when the agreement holds, the model is there and the ledger has not said no. */
    private void serve() throws IOException {
        Map<String, Object> s0 = counted();
        long now = ports.now(), end = Consent.seconds(Json.str(Json.map(s0.get("consent")), "validUntil")), until = Math.min(now + Records.OFFER_SEC, end);
        if (!againstRunning(s0, now).isEmpty() || s0.get("refused") != null || ports.model().problem() != null) return;
        if (Json.num(s0, "offerUntil", 0) - now > Records.OFFER_SEC / 2 || Json.num(s0, "offerUntil", 0) == end) return;
        store.write(s -> { if (halt.what() != null || !run(s).equals("on")) return; s.put("offerUntil", until); s.put("lastSeen", now); put(s, say(Json.of("type", "start-serving", "unit", unit, "offerUntil", until))); });
        flush();
    }
    private interface Step { void run() throws IOException; }
    /** Call about every ten seconds. Each part is tried, also when the disk did not take the one before. */
    public void tick() {
        for (Step x : List.<Step>of(this::settle, this::serve, this::clean)) try { x.run(); } catch (IOException | RuntimeException e) { lastProblem = "disk-or-line"; }
        flush();
    }
    /** Whether {@link #clean} has something to do. */
    public boolean toClean() { return toClean(store.read(), ports.now()); }
    private boolean toClean(Map<String, Object> s, long now) {
        boolean silent = !needsLine(s, now);
        for (Object o : jobs(s).values()) { Map<String, Object> j = Json.map(o); long until = Json.num(j, "until", 0); if ("taken".equals(Json.str(j, "status")) && now >= until || now > until + KEEP_JOB_SEC || silent && j.get("reply") != null) return true; }
        return false;
    }
    /**
     * Deletes the jobs of yesterday with their sealed answers. After a stop, when nothing is open any more and no letter is
     * read, the answers go at once: nobody can ask for them. Call it whether or not the machine takes jobs.
     */
    public void clean() throws IOException {
        long now = ports.now();
        if (toClean(store.read(), now)) store.write(s -> {
            boolean silent = !needsLine(s, now);
            jobs(s).values().removeIf(o -> now > Json.num(Json.map(o), "until", 0) + KEEP_JOB_SEC);
            for (Object o : jobs(s).values()) { Map<String, Object> j = Json.map(o); if ("taken".equals(Json.str(j, "status")) && now >= Json.num(j, "until", 0)) j.put("status", "late"); if (silent) j.remove("reply"); }
        });
    }
    /** Sends what the desk has not answered yet, in order. */
    private synchronized void flush() {
        List<Object> first = new ArrayList<>();
        try {
            long now = ports.now();
            Map<String, Object> s = store.read();
            List<Object> out = outbox(s);
            // With a stop that is not on the disk yet the state still says "on". Nothing is offered any more all the same.
            // Nor is it while the engine still starts: whoever came then would be refused. Once it can answer, the desk hears so at once.
            Model.Found m = ports.model();
            boolean offers = run().equals("on") && Json.num(s, "offerUntil", 0) > now && m.problem() == null && ports.engine() != null && ports.freeBytes() >= MIN_FREE, hello = offers && (!offered || now - saidAt >= HELLO_SEC);
            // An offer the machine can no longer keep is taken back, or the desk would go on sending people here. Not at once: an engine that ends and starts all the time would fill the mailbox.
            boolean tells = hello || offered && !offers && now - saidAt >= RESEND_SEC;
            if (!tells && out.isEmpty()) return;
            // A message counts for ten minutes. After a long cut it is said again with the time of now.
            List<Object> fresh = new ArrayList<>();
            boolean again = false;
            int size = 0;
            for (Object o : out) {
                Map<String, Object> r = Json.map(o), b = Json.map(r.get("body"));
                boolean old = "message".equals(Json.str(r, "kind")) && Math.abs(now - Consent.seconds(Json.str(b, "at"))) > Records.SIGNED_WITHIN_SEC / 2;
                Map<String, Object> f = old ? say(Json.map(b.get("step"))) : r;
                fresh.add(f);
                again |= old;
                // A letter has room for so much. The rest goes when these are answered.
                size += Json.canonical(f).length();
                if (first.isEmpty() || first.size() < MAX_RECORDS && size <= MAX_RECORD_BYTES && first.size() == fresh.size() - 1) first.add(f);
            }
            // The same words are not sent twice while their answer is on the way. The mailbox keeps sixteen letters for one box.
            if (!tells && now - sentAt < RESEND_SEC && first.stream().allMatch(o -> said.contains(digest(Json.map(o))))) return;
            if (again) store.write(t -> { if (Json.canonical(outbox(t)).equals(Json.canonical(out))) t.put("outbox", fresh); });
            sentAt = now;
            said.clear();
            first.forEach(o -> said.add(digest(Json.map(o))));
            Map<String, Object> offer = !offers ? null : Json.of("model", m.id(), "sha256", m.sha256(), "maxTokens", (long) MAX_TOKENS, "unitsPerToken", 1L);
            ports.post(net.deskBox().topic(), Mail.seal(ports.key(), net.deskBox(), Json.of("kind", "report", "at", Consent.iso(now), "unit", unit, "box", new Mail.Box(topic, box.open()).json(), "offer", offer, "records", first)), now + REPORT_SEC);
            saidAt = now;
            offered = offers;
        } catch (IOException | RuntimeException e) { said.clear(); lastProblem = "desk-not-reached"; }
    }
    private void onStatement(Map<String, Object> b) throws IOException {
        Map<String, Object> answers = Json.map(b.get("answers"));
        long now = ports.now();
        List<String> again = new ArrayList<>();
        store.write(s -> {
            List<Object> left = new ArrayList<>();
            for (Object o : outbox(s)) {
                Map<String, Object> r = Json.map(o);
                if (!(answers.get(digest(r)) instanceof List<?> no)) { left.add(o); continue; }
                boolean bad = !no.isEmpty() && !no.equals(List.of("taken-before")), late = no.equals(List.of("not-signed-now"));
                String kind = Json.str(r, "kind");
                switch (kind) {
                    // What the machine itself says only came too late, a stop above all. It is said again.
                    case "message" -> {
                        if (late) { Map<String, Object> f = say(Json.map(Json.map(r.get("body")).get("step"))); left.add(f); again.add(digest(f)); }
                        else if (bad && "payout".equals(Records.stepOf(r))) s.put("payoutAfter", now + 3600);
                    }
                    case "consent", "claim" -> { if (bad) s.put("refused", new ArrayList<>(no)); }
                    // What the owner signed cannot be said again without the owner. The machine goes back to what the ledger has.
                    case "wallet" -> {
                        if (bad) { s.put("signAgain", "wallet"); s.put("signLate", late); } else if (s.get("walletNext") != null) s.put("wallet", s.get("walletNext"));
                        s.remove("walletNext");
                    }
                    case "order" -> {
                        if (bad && run(s).equals("on") && String.valueOf(s.get("resumedAt")).equals(Json.str(Json.map(r.get("order")), "issuedAt"))) { s.put("run", "paused"); s.put("offerUntil", 0L); s.put("signAgain", "resume"); s.put("signLate", late); }
                    }
                    case "receipt" -> {
                        Map<String, Object> j = Json.map(jobs(s).get(Json.str(Json.map(Json.map(r.get("receipt")).get("body")), "jobId")));
                        if (j != null) { if (bad) j.put("refused", new ArrayList<>(no)); else j.put("desk", "delivered"); }
                    }
                    default -> { }
                }
            }
            s.put("outbox", left);
            if (Json.map(b.get("jobs")) != null) Json.map(b.get("jobs")).forEach((id, x) -> {
                Map<String, Object> j = Json.map(jobs(s).get(id)), l = Json.map(x);
                if (j != null && l != null) { j.put("ledger", l.get("status")); j.put("earned", l.get("earned")); }
            });
            // An older letter that comes late must not put an older balance on the screen.
            Map<String, Object> had = Json.map(s.get("account-now"));
            long n = Json.num(b, "n", -1);
            if (had != null && n <= Json.num(had, "n", -1)) return;
            s.put("account-now", Json.of("n", n, "at", b.get("at"), "status", b.get("status"), "balance", b.get("balance"), "paidOut", b.get("paidOut"), "settled", b.get("settled"), "refunded", b.get("refunded")));
            long balance = Json.num(b, "balance", 0);
            String to = Json.str(Json.map(s.get("wallet")), "address");
            boolean asked = outbox(s).stream().anyMatch(o -> "payout".equals(Records.stepOf(Json.map(o))) || "wallet".equals(Json.str(Json.map(o), "kind")));
            if (balance > 0 && to != null && !asked && now >= Json.num(s, "payoutAfter", 0)) put(s, say(Json.of("type", "payout", "unit", unit, "to", to, "amount", balance, "chainId", Records.CHAIN)));
        });
        // At once, but only once in a while: with a wrong clock they come too late every time.
        synchronized (this) { if (now - hurriedAt < RESEND_SEC) said.addAll(again); else if (!again.isEmpty()) hurriedAt = now; }
    }

    // ---------------------------------------------------------------- jobs

    /** Why the machine takes no new job now. */
    public List<String> againstWork() {
        Map<String, Object> s = counted();
        long now = ports.now();
        List<String> no = new ArrayList<>(againstRunning(s, now));
        if (!no.isEmpty()) return no;
        if (s.get("refused") instanceof List<?> r) r.forEach(x -> no.add("ledger-says-" + x));
        Model.Found m = ports.model();
        if (m.problem() != null) no.add(m.problem()); else if (ports.engine() == null) no.add("engine-not-ready");
        if (ports.freeBytes() < MIN_FREE) no.add("disk-full");
        if (now >= Json.num(s, "offerUntil", 0)) no.add("no-open-offer");
        if (m.problem() == null) no.addAll(Records.againstWorkingNow(Json.map(Json.map(s.get("consent")).get("server")), m.id(), ports.reading(), now));
        return no;
    }
    private List<String> againstAsker(String buyer, String data) {
        Map<String, Object> s = store.read(), d = Json.map(s.get("consent")), t = d == null ? null : Json.map(d.get("server"));
        if (t == null) return List.of("no-signed-consent");
        boolean own = t.get("ownKeys") instanceof List<?> k && k.contains(buyer);
        List<String> no = new ArrayList<>();
        // Whoever came onto the list of a newer version was not in what the owner agreed to.
        if (!own && !("anyone".equals(Json.str(t, "askers")) && net.buyers().contains(buyer) && s.get("askers") instanceof List<?> then && then.contains(buyer))) no.add("asker-not-allowed");
        if (!(t.get("data") instanceof List<?> l && l.contains(data)) || !own && !"public".equals(data)) no.add("data-not-allowed");
        return no;
    }

    /** One letter from the mailbox. Never throws for what the letter says. */
    public void onLetter(String sealed) {
        Mail.Letter l = Mail.open(box, topic, sealed);
        if (l == null) return;
        try {
            if (l.from().equals(net.desk()) && "statement".equals(l.kind())) { onStatement(l.body()); flush(); return; }
            long at = Consent.seconds(Json.str(l.body(), "at")), now = ports.now();
            Mail.Box back = Mail.Box.of(Json.map(l.body().get("box")));
            if ("ask".equals(l.kind()) && Math.abs(now - at) <= Records.SIGNED_WITHIN_SEC) onAsk(l, back, now);
            else if ("job".equals(l.kind())) onJob(l, back, now);
        } catch (IOException e) { lastProblem = "disk-or-line"; } catch (RuntimeException e) { lastProblem = "letter-not-understood"; }
    }
    private void answer(Mail.Box to, Map<String, Object> body, long until) throws IOException { ports.post(to.topic(), Mail.seal(ports.key(), to, body), until); }

    /** A question for the price. The answer is the machine's signed quote; the asker hands it to the desk with the payment. */
    private void onAsk(Mail.Letter l, Mail.Box back, long now) throws IOException {
        String job = Json.str(l.body(), "job"), data = Json.str(l.body(), "data");
        long tokens = Json.num(l.body(), "maxTokens", 0);
        // Whoever is not on the list learns nothing, not even that there is a machine.
        List<String> no = againstAsker(l.from(), data);
        if (no.contains("asker-not-allowed") || no.contains("no-signed-consent")) { lastProblem = no.get(0); return; }
        // The mailbox hands out old letters again after a cut. This one has had its answer.
        if (job != null && jobs(store.read()).containsKey(job)) return;
        no = new ArrayList<>(no);
        no.addAll(againstWork());
        if (job == null || !job.matches("[a-z0-9-]{8,80}") || tokens < 1 || tokens > MAX_TOKENS) no.add("ask-not-valid");
        synchronized (active) { if (active.size() >= MAX_WAITING) no.add("too-much-waiting"); }
        answer(back, no.isEmpty()
            ? Json.of("kind", "quote", "job", job, "record", say(Json.of("type", "quote-job", "job", job, "unit", unit, "buyer", l.from(), "data", data, "amount", tokens)))
            : Json.of("kind", "refusal", "about", "ask", "job", job, "reasons", no), now + 300);
    }

    /** The desk says that the price of this job lies on the ledger for this machine. */
    private boolean paid(Map<String, Object> ticket, String job, String buyer, String data, long tokens) {
        Map<String, Object> b = ticket == null ? null : Json.map(ticket.get("body"));
        return b != null && net.desk().equals(Json.str(ticket, "did")) && Crypto.signedBy(net.desk(), Crypto.utf8("awai.agent-server.ticket.v1\n" + Json.canonical(b)), Json.str(ticket, "sig"))
            && net.loop().equals(Json.str(b, "loop")) && job.equals(Json.str(b, "job")) && buyer.equals(Json.str(b, "buyer")) && data.equals(Json.str(b, "data"))
            && ports.key().did().equals(Json.str(b, "node")) && Json.num(b, "amount", -1) == tokens && Json.num(b, "chainId", -1) == Records.CHAIN;
    }
    private void onJob(Mail.Letter l, Mail.Box back, long now) throws IOException {
        Map<String, Object> b = l.body(), input = Json.map(b.get("input"));
        String job = Json.str(b, "job"), data = Json.str(b, "data"), buyer = l.from();
        long tokens = Json.num(input, "maxTokens", 0);
        if (job == null || input == null || data == null || tokens < 1 || tokens > MAX_TOKENS || !paid(Json.map(b.get("ticket")), job, buyer, data, tokens)) { lastProblem = "job-not-paid"; return; }
        long until = Json.num(Json.map(Json.map(b.get("ticket")).get("body")), "until", 0);
        Map<String, Object> known = Json.map(jobs(store.read()).get(job));
        String status = known == null ? null : Json.str(known, "status");
        // The same job again: the same answer and the same receipt, never a second piece of work.
        if ("delivered".equals(status)) { if (now < until + Records.OFFER_SEC && known.get("reply") != null) ports.post(Json.str(known, "topic"), Json.str(known, "reply"), now + 600); return; }
        if (status != null && !status.equals("taken") || now >= until) return;
        List<String> no = new ArrayList<>(againstAsker(buyer, data));
        no.addAll(againstWork());
        no.remove("user-is-active");
        // After a power cut the engine needs a while. The asker sends its letter again, and then the job goes on.
        if (status != null && no.stream().anyMatch(NOT_YET::contains)) return;
        synchronized (active) {
            if (active.contains(job)) return;
            if (active.size() >= MAX_WAITING) no.add("too-much-waiting");
            if (no.isEmpty()) active.add(job);
        }
        if (!no.isEmpty()) { giveBack(job, buyer, tokens, until, now); answer(back, Json.of("kind", "refusal", "about", "job", "job", job, "reasons", no), now + 600); return; }
        try {
            if (known == null) store.write(s -> {
                jobs(s).put(job, Json.of("status", "taken", "buyer", buyer, "amount", tokens, "until", until, "at", now, "topic", back.topic(), "key", Crypto.hex(back.key())));
                s.put("lastSeen", now);
                put(s, say(Json.of("type", "take-job", "job", job)));
            });
        } catch (IOException | RuntimeException e) { synchronized (active) { active.remove(job); } throw e; }
        flush();
        worker.execute(() -> {
            try { work(job, buyer, input, tokens, until, back); }
            catch (IOException | RuntimeException e) { lastProblem = "job-failed"; }
            finally { Chat.Engine e = ports.engine(); if (e != null) Chat.forget(e); synchronized (active) { active.remove(job); } }
        });
    }
    /** The money goes back at once instead of after the deadline. */
    private void giveBack(String job, String buyer, long amount, long until, long now) throws IOException {
        Map<String, Object> r = say(Json.of("type", "abandon-job", "job", job));
        try { store.write(s -> { jobs(s).put(job, Json.of("status", "abandoned", "buyer", buyer, "amount", amount, "until", until, "at", now)); put(s, r); }); }
        catch (IOException full) {
            // No room to remember it. It is said anyway, once. That letter takes the offer back too.
            synchronized (this) { ports.post(net.deskBox().topic(), Mail.seal(ports.key(), net.deskBox(), Json.of("kind", "report", "at", Consent.iso(now), "unit", unit, "box", new Mail.Box(topic, box.open()).json(), "offer", null, "records", List.of(r))), now + REPORT_SEC); offered = false; }
        }
        flush();
    }
    private void work(String job, String buyer, Map<String, Object> input, long tokens, long until, Mail.Box back) throws IOException {
        // The owner's own questions go first; a job that is paid waits for its turn. The job may have waited for an hour, so the owner's limits are asked again.
        List<String> no = againstWork();
        while (no.contains("user-is-active") && ports.now() < until - 60) { ports.sleep(500); no = againstWork(); }
        no.remove("no-open-offer");
        if (!no.isEmpty()) {
            long at = ports.now();
            if (at < until && "taken".equals(Json.str(Json.map(jobs(store.read()).get(job)), "status"))) { giveBack(job, buyer, tokens, until, at); answer(back, Json.of("kind", "refusal", "about", "job", "job", job, "reasons", no), at + 600); }
            return;
        }
        Model.Found m = ports.model();
        Chat.Engine engine = ports.engine();
        long from = System.nanoTime();
        Chat.Answer a = null;
        java.util.Timer end = new java.util.Timer(true);
        try {
            if (engine == null) throw new IOException("engine-gone");
            // Always the likeliest word, so that a checker who repeats the job gets the same text.
            byte[] q = Chat.request(Json.of("messages", input.get("messages"), "max_tokens", tokens, "temperature", 0L, "seed", 1L, "chat_template_kwargs", Json.of("enable_thinking", false)), MAX_TOKENS, false);
            end.schedule(new java.util.TimerTask() { @Override public void run() { Chat.Line l = line; if (l != null) l.close(); } }, Math.max(1, (until - ports.now() - 2) * 1000));
            a = Chat.ask(() -> {
                Chat.Line l = line = engine.open();
                // A stop closes `line`; one that came just before finds none, and is seen here.
                if (!againstRunning().isEmpty()) { l.close(); throw new IOException("stopped"); }
                return l;
            }, q);
        } catch (IOException | RuntimeException e) { lastProblem = "engine-gave-no-answer"; }
        finally { end.cancel(); line = null; }
        long now = ports.now(), ms = (System.nanoTime() - from) / 1_000_000;
        Map<String, Object> j0 = Json.map(jobs(store.read()).get(job));
        if (j0 == null || !"taken".equals(Json.str(j0, "status"))) return;
        if (now >= until) { store.write(s -> Json.map(jobs(s).get(job)).put("status", "late")); return; }
        // An empty answer is none. Nobody pays for it. Nor for one that was complete just when somebody stopped.
        List<String> stopped = halt.what() == null ? List.of() : againstRunning();
        if (!stopped.isEmpty() || a == null || a.status() != 200 || a.text() == null || a.text().isBlank()) { giveBack(job, buyer, tokens, until, now); answer(back, Json.of("kind", "refusal", "about", "job", "job", job, "reasons", stopped.isEmpty() ? List.of("no-answer-from-the-model") : stopped), now + 600); return; }

        Map<String, Object> power = Json.map(ports.reading().get("powerW"));
        Map<String, Object> evidence = Json.of("job", job, "model", m.id(), "tokensIn", a.tokensIn(), "tokensOut", a.tokensOut(), "ms", ms, "power", power == null ? "not-measured" : power);
        Map<String, Object> body = Json.of("kind", "useful-compute", "category", "useful-compute", "jobId", job, "orderId", job, "providerDid", ports.key().did(), "requesterDid", buyer, "policyVersion", Records.POLICY,
            "inputDigest", Crypto.sha256Hex(Json.canonical(input)), "artifactDigest", m.sha256(), "outputDigest", Crypto.sha256Hex(a.text()), "evidenceDigest", Crypto.sha256Hex(Json.canonical(evidence)),
            "check", "re-execution", "nonce", Crypto.random(16), "amount", Json.of("unit", Records.UNIT, "ledger", Records.LEDGER, "raw", Long.toString(tokens)), "issuedAt", Consent.iso(now), "expiresAt", Consent.iso(now + 7 * 86_400));
        Map<String, Object> receipt = Json.of("body", body, "provider", Json.of("did", ports.key().did(), "sig", ports.key().sign(Records.receiptPayload(body))), "checker", null);
        String reply = Mail.seal(ports.key(), back, Json.of("kind", "answer", "job", job, "text", a.text(), "receipt", receipt, "evidence", evidence));
        long in = Math.max(0, a.tokensIn()), out = Math.max(0, a.tokensOut());
        boolean[] mine = {false};
        // The receipt leaves the machine only after it is on the disk. When the disk refuses, the job is done again later.
        store.write(s -> {
            Map<String, Object> j = Json.map(jobs(s).get(job));
            if (j == null || !"taken".equals(Json.str(j, "status")) || halt.what() != null) return;
            mine[0] = true;
            Map<String, Object> t = Json.map(s.computeIfAbsent("tally", k -> Json.of()));
            j.put("status", "delivered"); j.put("receipt", Records.receiptId(body)); j.put("reply", reply); j.put("topic", back.topic()); j.put("ms", ms); j.put("tokensOut", out);
            t.put("jobs", Json.num(t, "jobs", 0) + 1); t.put("tokensIn", Json.num(t, "tokensIn", 0) + in); t.put("tokensOut", Json.num(t, "tokensOut", 0) + out); t.put("ms", Json.num(t, "ms", 0) + ms);
            put(s, Json.of("kind", "receipt", "receipt", receipt));
        });
        if (!mine[0]) return;
        flush();
        ports.post(back.topic(), reply, now + 600);
    }
    /** The newest jobs for the screen: when, how long, what came of it. Never who asked or what. */
    public static List<Object> recent(Map<String, Object> s, int most) {
        List<Object> all = new ArrayList<>();
        for (Object o : jobs(s).values()) { Map<String, Object> j = Json.map(o); all.add(Json.of("at", j.get("at"), "tokens", j.get("tokensOut"), "status", j.get("status"), "ledger", j.get("ledger"), "earned", j.get("earned"))); }
        all.sort((a, b) -> Long.compare(Json.num(Json.map(b), "at", 0), Json.num(Json.map(a), "at", 0)));
        return new ArrayList<>(all.subList(0, Math.min(most, all.size())));
    }
    public int working() { synchronized (active) { return active.size(); } }
}

package network.awai.hataraku;

import android.app.KeyguardManager;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.UserManager;
import android.util.Log;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.IOException;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import network.awai.hataraku.core.Chat;
import network.awai.hataraku.core.Consent;
import network.awai.hataraku.core.Face;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Mail;
import network.awai.hataraku.core.Model;
import network.awai.hataraku.core.Node;
import network.awai.hataraku.core.Own;
import network.awai.hataraku.core.Records;
import network.awai.hataraku.core.Runner;
import network.awai.hataraku.core.Store;

/**
 * Holds together what runs: the owner's own door with its engine, and, once the owner agreed, the mailbox with an engine of
 * its own. One thread looks every two seconds what should run and starts or ends it. Everything it needs lies in the storage
 * that is open before the screen lock is.
 */
final class Machine {
    private static final String TAG = "hataraku";
    private static final int OWN_CONTEXT = 8192, JOB_CONTEXT = 4096;
    private static final long MAX_TEMP_C = 85, LOOK_FOR_MODEL_SEC = 30, DAYS_90 = 90L * 86_400;
    private static Machine one;
    static synchronized Machine of(Context c) throws IOException { return one == null ? one = new Machine(c.getApplicationContext()) : one; }

    final Here here;
    /** Null when the machine cannot lend: this build knows no desk, or the key store gives no key. `lendingProblem` says which. */
    final Node node;
    final String lendingProblem;
    private final Context credentialStorage;
    private final Store store;
    private final Own ownUse;
    private final File folder;
    private final Records.Signer key;
    private final Mail mail;
    private final List<Object> catalogue = new ArrayList<>();
    private final List<File> folders;
    private volatile Model.Found model = new Model.Found(null, null, null, 0, "model-not-checked");
    private long lookedAt = Long.MIN_VALUE / 2;
    private volatile Engine own, jobs;
    private volatile Face face;
    private volatile Runner runner;
    private volatile ExecutorService worker;
    private volatile String ownProblem;
    private boolean started;

    private Machine(Context c) throws IOException {
        credentialStorage = c;
        Context open = c.createDeviceProtectedStorageContext();
        folder = open.getFilesDir();
        // The second folder is where an image of Awai OS brings a model along.
        folders = List.of(new File(folder, "models"), new File("/product/etc/hataraku/models"));
        here = new Here(c);
        store = new Store(new File(folder, "state.json"));
        // The biggest model first, but only one that fits twice, beside everything else.
        for (Object o : (List<?>) Json.object(Here.asset(c, "catalog.json")).get("models")) if (Json.num(Json.map(o), "bytes", Long.MAX_VALUE / 4) * 2 + (2L << 30) <= here.ram) catalogue.add(o);
        catalogue.sort((a, b) -> Long.compare(Json.num(Json.map(b), "bytes", 0), Json.num(Json.map(a), "bytes", 0)));

        Records.Signer k = null;
        Mail m = null;
        Node n = null;
        String problem = null;
        try {
            Map<String, Object> net = Json.object(Here.asset(c, "network.json"));
            m = new Mail(Json.str(net, "origin"), here.debug);
            k = Keys.machine();
            String did = k.did();
            // With another key it is another machine. What was agreed for the old one does not count for it.
            if (!did.equals(Json.str(store.read(), "machine"))) store.write(s -> { s.keySet().retainAll(Set.of("schema", "own", "models", "gpuBad")); s.put("machine", did); });
            Set<String> buyers = new HashSet<>();
            for (Object o : (List<?>) net.get("buyers")) buyers.add((String) o);
            n = new Node(store, new Ports(k, m), new Node.Net(Json.str(net, "loop"), Json.str(net, "desk"), Mail.Box.of(Json.map(net.get("box"))), buyers), r -> worker.execute(r));
        } catch (FileNotFoundException e) { problem = "no-desk"; }
        catch (GeneralSecurityException e) { problem = "no-machine-key"; Log.w(TAG, "the key store gives no key", e); }
        key = k; mail = m; node = n; lendingProblem = problem;
        ownUse = n == null ? new Own(store) : n.own;

        c.getSystemService(ConnectivityManager.class).registerDefaultNetworkCallback(new ConnectivityManager.NetworkCallback() {
            @Override public void onAvailable(Network network) { Runner r = runner; if (r != null) r.again(); }
        });
        Thread t = new Thread(() -> { while (true) { look(); synchronized (bell) { try { bell.wait(2000); } catch (InterruptedException e) { return; } } } }, "machine");
        t.setDaemon(true);
        t.start();
    }
    private final Object bell = new Object();
    void lookNow() { synchronized (bell) { bell.notifyAll(); } }

    private final class Ports implements Node.Ports {
        private final Records.Signer key;
        private final Mail mail;
        Ports(Records.Signer key, Mail mail) { this.key = key; this.mail = mail; }
        @Override public long now() { return System.currentTimeMillis() / 1000; }
        @Override public Records.Signer key() { return key; }
        @Override public long freeBytes() { return folder.getUsableSpace(); }
        @Override public Map<String, Object> reading() { Face f = face; return here.reading(f != null && f.inUse()); }
        @Override public Model.Found model() { return model; }
        @Override public Chat.Engine engine() { Engine e = jobs; return e != null && e.ready() ? e : null; }
        @Override public void post(String topic, String sealed, long until) throws IOException { mail.post(topic, sealed, until); }
        @Override public void sleep(long ms) { android.os.SystemClock.sleep(ms); }
    }

    // ---------------------------------------------------------------- what runs

    boolean ownUse() { return ownUse.on(); }
    /** Whether anything should run on this machine at all. */
    boolean wanted() { return here.isServer() && (ownUse() || ownUse.unsettled() || node != null && node.needsLine()); }
    private boolean lends() { return node != null && node.againstRunning().isEmpty(); }

    private void look() {
        // A stop the disk did not take. It holds already.
        try { ownUse.settle(); } catch (IOException full) { /* again in two seconds */ }
        try {
            boolean server = here.isServer(), forOwn = server && ownUse(), forJobs = server && lends();
            if (!forOwn && face != null) { face.close(); face = null; }
            if (forOwn && face == null) open();
            long now = System.nanoTime() / 1_000_000_000;
            if ((forOwn || forJobs) && now - lookedAt >= LOOK_FOR_MODEL_SEC) { lookedAt = now; model = Model.find(catalogue, folders, store); }
            Model.Found m = model;
            own = fit(own, forOwn && m.problem() == null, "own", OWN_CONTEXT, m);
            // The owner's own engine comes up first; two at once would make both late.
            Engine o = own;
            Face f = face;
            boolean quiet = (o == null || o.ready()) && (f == null || !f.asking());
            jobs = fit(jobs, forJobs && m.problem() == null && (jobs != null || quiet), "jobs", JOB_CONTEXT, m);
            if (server && node != null && node.needsLine()) line(); else if (runner != null) { runner.close(); worker.shutdownNow(); runner = null; }
        } catch (IOException | RuntimeException e) { Log.w(TAG, "could not start or end a part", e); }
    }
    private void open() {
        try {
            face = new Face(new Face.Inside() {
                @Override public Model.Found model() { return model; }
                @Override public Chat.Engine engine() { Engine e = own; return e != null && e.ready() ? e : null; }
                @Override public void busy(boolean yes) { Engine e = jobs; if (e != null) e.hold(yes); }
            }, Face.PORT);
            ownProblem = null;
        } catch (IOException e) { ownProblem = "door-is-taken"; }
    }
    private Engine fit(Engine e, boolean wanted, String name, int context, Model.Found m) {
        if (e != null && (!wanted || !e.model.sha256().equals(m.sha256()))) { e.close(); e = null; }
        if (e != null || !wanted) return e;
        int cores = Runtime.getRuntime().availableProcessors();
        return new Engine(name, m, new File(credentialStorage.getApplicationInfo().nativeLibraryDir), folder, context, cores > 4 ? cores / 2 : cores, new Engine.GpuNote() {
            // A new version of the app or of the system gets a new try.
            private final String here = "1/" + android.os.Build.FINGERPRINT;
            @Override public boolean bad() { return here.equals(Json.str(store.read(), "gpuBad")); }
            @Override public void setBad() { try { store.write(s -> s.put("gpuBad", here)); } catch (IOException again) { /* found out again next time */ } }
        });
    }
    private void line() throws IOException {
        if (runner != null) return;
        worker = Runner.oneAtATime();
        if (!started) { started = true; node.started(); }
        runner = new Runner(node, mail, worker);
    }

    // ---------------------------------------------------------------- the owner

    void ownUse(boolean on) throws IOException { try { ownUse.set(on); } finally { lookNow(); } }
    /** `kind` as in {@link Node#stop}. A stop holds from here on, whatever the disk or the line does. */
    void stopLending(String kind) { try { if (node != null) node.stop(kind); } catch (IOException e) { Log.w(TAG, "the stop holds, but the disk did not take it yet", e); } finally { lookNow(); } }
    /** One press ends everything: the own door, and the lending until the owner signs again. */
    void stopAll() {
        try { ownUse(false); } catch (IOException e) { Log.w(TAG, "the stop holds, but the disk did not take it yet", e); }
        stopLending("pause");
    }

    /** Why the owner cannot be asked to lend this machine; empty when they can. */
    List<String> againstLending() {
        List<String> no = new ArrayList<>();
        if (!here.isServer()) no.add("not-a-machine-at-the-mains");
        if (lendingProblem != null) no.add(lendingProblem);
        if (here.watt == null) no.add("power-not-known");
        if (model.problem() != null) no.add(model.problem());
        if (!credentialStorage.getSystemService(KeyguardManager.class).isDeviceSecure()) no.add("no-screen-lock");
        // The wallet lies in the storage that opens with the lock.
        if (!credentialStorage.getSystemService(UserManager.class).isUserUnlocked()) no.add("lock-not-opened-yet");
        return no;
    }
    /** What the owner reads on the screen and signs. @param hours from, to and utcOffsetMinutes, or null for the whole day */
    void agree(Map<String, Object> hours) throws Exception {
        List<String> no = againstLending();
        if (!no.isEmpty()) throw new IllegalStateException(no.get(0));
        boolean first = Json.str(store.read(), "account") == null;
        Consent.OwnerKey owner = Keys.owner(first);
        Keys.Wallet wallet = Keys.testWallet(credentialStorage);
        long now = System.currentTimeMillis() / 1000;
        Map<String, Object> terms = Json.of("runs", List.of(model.id()), "hours", hours, "maxPowerW", here.watt, "maxTempC", MAX_TEMP_C, "data", List.of("public"), "askers", "anyone", "ownKeys", List.of(), "wallet", wallet.json());
        Map<String, Object> d = Json.of("account", Consent.accountOf(owner.point()), "nodeDid", key.did(), "scope", List.of("compute"), "limits", Json.of("cpuPercent", 80L, "ramPercent", 50L, "diskPercent", 10L, "transferGBMonth", 30L, "apps", "public-data"),
            "issuedAt", Consent.iso(now), "validUntil", Consent.iso(now + Consent.MAX_SEC), "server", terms);
        Map<String, Object> consent = Records.consent(owner, node.unit(), d, Records.payee(key, wallet.payee(), now + DAYS_90));
        node.agree(first ? Records.claim(key, owner, node.unit(), now) : null, consent);
        lookNow();
    }
    void resume() throws Exception {
        long now = System.currentTimeMillis() / 1000, end = Consent.seconds(Json.str(Json.map(store.read().get("consent")), "validUntil"));
        node.resume(Records.resume(Keys.owner(false), node.unit(), key.did(), Math.min(now + Records.OFFER_SEC, end), now));
        lookNow();
    }

    /** For the screen, the check on a virtual device and the measurements. Never the text of a question. */
    Map<String, Object> report() {
        Engine o = own, j = jobs;
        Runner r = runner;
        Map<String, Object> s = store.read();
        return Json.of("server", here.isServer(), "cpu", here.cpu, "watt", here.watt, "reading", here.reading(false), "model", Json.of("id", model.id(), "problem", model.problem()),
            "own", Json.of("on", ownUse(), "door", face == null ? null : (long) face.port(), "problem", ownProblem, "engine", engine(o)),
            "lending", Json.of("problem", lendingProblem, "canAsk", againstLending(), "run", node == null ? "new" : node.run(), "unit", node == null ? null : node.unit(), "against", node == null ? null : node.againstWork(), "last", node == null ? null : node.lastProblem, "line", r != null && r.connected, "working", node == null ? 0L : (long) node.working(),
                "tally", s.get("tally"), "account", s.get("account-now"), "waiting", s.get("outbox") instanceof List<?> l ? (long) l.size() : 0L, "engine", engine(j)));
    }
    private static Map<String, Object> engine(Engine e) { return e == null ? null : Json.of("ready", e.ready(), "firstAnswerMs", e.readySince, "gpuLayers", (long) e.gpuLayers); }
}

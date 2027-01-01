package network.awai.hataraku;

import android.app.KeyguardManager;
import android.content.Context;
import android.net.ConnectivityManager;
import android.net.Network;
import android.os.UserManager;
import android.util.Log;
import java.io.File;
import java.io.FileNotFoundException;
import java.io.FileOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.security.GeneralSecurityException;
import java.util.ArrayList;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import java.util.concurrent.ExecutorService;
import network.awai.hataraku.core.Chat;
import network.awai.hataraku.core.Consent;
import network.awai.hataraku.core.Crypto;
import network.awai.hataraku.core.Face;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Lan;
import network.awai.hataraku.core.Mail;
import network.awai.hataraku.core.Model;
import network.awai.hataraku.core.Node;
import network.awai.hataraku.core.Own;
import network.awai.hataraku.core.Records;
import network.awai.hataraku.core.Runner;
import network.awai.hataraku.core.Store;
import network.awai.hataraku.core.Tls;

/**
 * Holds together what runs: the owner's own door with its engine, and, once the owner agreed, the mailbox with an engine of
 * its own. One thread looks every two seconds what should run and starts or ends it. Everything it needs lies in the storage
 * that is open before the screen lock is.
 */
final class Machine {
    private static final String TAG = "hataraku";
    private static final int OWN_CONTEXT = 8192, JOB_CONTEXT = 4096;
    private static final long LOOK_FOR_MODEL_SEC = 30, DAYS_90 = 90L * 86_400;
    private static Machine one;
    static synchronized Machine of(Context c) throws IOException { return one == null ? one = new Machine(c.getApplicationContext()) : one; }

    final Here here;
    /** Null when the machine cannot lend: this build knows no desk, or the key store gives no key. `lendingProblem` says which. */
    final Node node;
    final String lendingProblem;
    private final Context credentialStorage;
    private final Store store;
    private final Own ownUse;
    private final Lan lan;
    private final Place place;
    private final Model models;
    private final File folder;
    private final Records.Signer key;
    private final Mail mail;
    private final List<Object> catalogue = new ArrayList<>();
    private final List<File> folders;
    private volatile Model.Found model = new Model.Found(null, null, null, 0, "model-not-checked");
    private volatile long lookedAt = Long.MIN_VALUE / 2;
    private volatile Engine own, jobs;
    private volatile Face face;
    private volatile Runner runner;
    private volatile ExecutorService worker;
    private volatile String ownProblem, lanProblem;
    private boolean started;
    /** Where the mailbox is, for the agreement; null without a desk. */
    final String origin;
    /** How much of a model file is copied, in percent; -1 when none is, and why the last one was not taken. */
    private volatile int copied = -1;
    private volatile String copyProblem;
    private volatile boolean checking;
    /** When its own programs got the first answer after the power came on; -1 when this program was not started by that. */
    private volatile long firstAnswer = -1;
    private int ownStarts;
    /** Set by the receiver that hears the start of the system. */
    volatile boolean powerOn;

    private Machine(Context c) throws IOException {
        credentialStorage = c;
        Context open = c.createDeviceProtectedStorageContext();
        folder = open.getFilesDir();
        // The second folder is where an image of Awai OS brings a model along.
        folders = List.of(new File(folder, "models"), new File("/product/etc/hataraku/models"));
        here = new Here(c);
        store = new Store(new File(folder, "state.json"));
        models = new Model(store);
        // The biggest model first, but only one that fits twice, beside everything else.
        for (Object o : (List<?>) Json.object(Here.asset(c, "catalog.json")).get("models")) if (Json.num(Json.map(o), "bytes", Long.MAX_VALUE / 4) * 2 + (2L << 30) <= here.ram) catalogue.add(o);
        catalogue.sort((a, b) -> Long.compare(Json.num(Json.map(b), "bytes", 0), Json.num(Json.map(a), "bytes", 0)));

        Records.Signer k = null;
        Mail m = null;
        Node n = null;
        String problem = null, where = null;
        try {
            Map<String, Object> net = Json.object(Here.asset(c, "network.json"));
            where = Json.str(net, "origin");
            m = new Mail(where, here.debug);
            k = Keys.machine();
            String did = k.did();
            // With another key it is another machine. What was agreed for the old one does not count for it.
            if (!did.equals(Json.str(store.read(), "machine"))) store.write(s -> { s.keySet().retainAll(Set.of("schema", "own", "asked", "models", "gpuBad")); s.put("machine", did); });
            Set<String> buyers = new HashSet<>();
            for (Object o : (List<?>) net.get("buyers")) buyers.add((String) o);
            n = new Node(store, new Ports(k, m), new Node.Net(Json.str(net, "loop"), Json.str(net, "desk"), Mail.Box.of(Json.map(net.get("box"))), buyers), r -> worker.execute(r));
        } catch (FileNotFoundException e) { problem = "no-desk"; }
        catch (GeneralSecurityException e) { problem = "no-machine-key"; Log.w(TAG, "the key store gives no key", e); }
        key = k; mail = m; node = n; lendingProblem = problem; origin = where;
        ownUse = n == null ? new Own(store) : n.own;
        lan = new Lan(store);
        place = new Place(c, this::lookNow);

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
    boolean wanted() { return here.isServer() && (ownUse() || ownUse.unsettled() || lan.unsettled() || node != null && (node.needsLine() || node.toClean())); }
    private boolean lends() { return node != null && node.againstRunning().isEmpty(); }

    private void look() {
        // A stop the disk did not take. It holds already.
        try { ownUse.settle(); lan.settle(); } catch (IOException full) { /* again in two seconds */ }
        // Also when no mailbox is read: what was kept for a day goes after a day.
        try { if (node != null) node.clean(); } catch (IOException full) { /* again in two seconds */ }
        try {
            boolean server = here.isServer();
            if (face != null && (face.closed() || !server || !ownUse())) { face.close(); face = null; }
            if (server && ownUse() && face == null) open();
            network();
            long now = System.nanoTime() / 1_000_000_000;
            for (Engine e : new Engine[] {own, jobs}) if (e != null && e.doubt) { models.forget(e.model.file()); e.doubt = false; lookedAt = Long.MIN_VALUE / 2; }
            if (server && now - lookedAt >= LOOK_FOR_MODEL_SEC) { lookedAt = now; model = models.find(catalogue, folders); checking = false; }
            // Reading a big model takes a while. What was wanted before that may not be wanted any more.
            Model.Found m = model;
            Engine before = own;
            own = fit(before, server && ownUse() && m.problem() == null, "own", OWN_CONTEXT, m);
            if (own != null && own != before) ownStarts++;
            if (powerOn && ownStarts == 1 && firstAnswer < 0 && own != null) firstAnswer = own.readySince;
            // The owner's own engine comes up first; two at once would make both late.
            Engine o = own;
            Face f = face;
            boolean quiet = (o == null || o.ready()) && (f == null || !f.asking());
            jobs = fit(jobs, server && lends() && m.problem() == null && (jobs != null || quiet), "jobs", JOB_CONTEXT, m);
            endStopped();
            if (server && node != null && node.needsLine()) line(); else if (runner != null) { runner.close(); worker.shutdownNow(); runner = null; }
        } catch (IOException | RuntimeException e) { Log.w(TAG, "could not start or end a part", e); }
    }
    /** Ends what was stopped. A stop calls it itself, because the thread above may be reading a model just then. */
    private void endStopped() {
        Face f = face;
        Engine o = own, j = jobs;
        if (!ownUse()) { if (f != null) f.close(); if (o != null) o.close(); }
        // One at a time with network(), or that could open again what was closed a moment ago.
        else if (f != null) synchronized (hinge) { if (lan.digest() == null) try { f.network(null, null, null); } catch (IOException e) { Log.w(TAG, "the door to the network", e); } }
        if (j != null && node != null && !"on".equals(node.run())) j.close();
    }
    private void open() {
        try {
            face = new Face(new Face.Inside() {
                @Override public Model.Found model() { return model; }
                @Override public Chat.Engine engine() { Engine e = own; return ownUse() && e != null && e.ready() ? e : null; }
                @Override public boolean opens(String digest) { return digest.equals(lan.digest()); }
                @Override public void busy(boolean yes) { Engine e = jobs; if (e != null) e.hold(yes); }
            }, Face.PORT);
            ownProblem = null;
        } catch (IOException e) { ownProblem = "door-is-taken"; }
    }
    /** Held while the door to the network opens or closes. Not `lan` itself: that is held while the disk writes, and a stop must not wait for it. */
    private final Object hinge = new Object();
    /** Lets the other computers of the network in while the owner wants it, at the address this computer has there right now. */
    private void network() {
        Lan.Place at = place.now();
        Lan.Way way = lan.way();
        Tls tls = null;
        // Before the lock below: the key store may take its time, and a stop waits for that lock.
        if (at != null && way != null && !way.plain()) try { tls = line(at); } catch (GeneralSecurityException | RuntimeException e) { Log.w(TAG, "no certificate", e); }
        // One at a time with {@link #endStopped}, or this could open again what was closed a moment ago.
        synchronized (hinge) {
            Face f = face;
            if (f == null) return;
            // It may have been closed or changed since. Whoever did that looks again after it.
            if (way != null && !way.equals(lan.way())) way = null;
            // Without a certificate it stays closed. It never opens the way that is not encrypted instead.
            boolean may = way != null && (way.plain() || tls != null);
            try {
                f.network(at, way, tls);
                lanProblem = way == null ? null : !place.allowed() ? "not-allowed" : at == null ? "no-network" : may ? null : "no-certificate";
            } catch (IOException e) { lanProblem = "door-is-taken"; }
        }
    }
    private final Object making = new Object();
    private Lan.Place lineAt;
    private Tls line;
    /** The certificate for this address. The same one as long as the address is the same, or the door would close and open each time. */
    private Tls line(Lan.Place at) throws GeneralSecurityException {
        synchronized (making) {
            if (at.equals(lineAt)) return line;
            String before = Json.str(store.read(), "certificate");
            Tls now = Keys.line(at.here(), before == null ? null : Crypto.unb64u(before));
            String it = Crypto.b64u(now.certificate().getEncoded());
            // It is public. When the disk does not take it, the next start makes another one, and only a program that keeps it in a file notices.
            if (!it.equals(before)) try { store.write(s -> s.put("certificate", it)); } catch (IOException e) { Log.w(TAG, "the certificate is not kept", e); }
            line = now; lineAt = at;
            return now;
        }
    }
    private Engine fit(Engine e, boolean wanted, String name, int context, Model.Found m) {
        if (e != null && (!wanted || e.closed() || !e.model.sha256().equals(m.sha256()))) { e.close(); e = null; }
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
        if (!started) { started = true; try { node.started(); } catch (IOException full) { Log.w(TAG, "the start is not on the disk", full); } }
        runner = new Runner(node, mail, worker);
    }

    // ---------------------------------------------------------------- the owner

    /**
     * How often something was stopped until now. Take it when the person presses and hand it in with what they pressed for: a
     * stop that comes later wins, also while they type their PIN, while it is signed and while the disk is slow.
     */
    int ownPressed() { return ownUse.pressed(); }
    int networkPressed() { return lan.pressed(); }
    int lendPressed() { return node == null ? 0 : node.pressed(); }
    static boolean stopped(Exception e) { return e instanceof IllegalStateException && "stopped-meanwhile".equals(e.getMessage()); }

    void startOwn(int pressed) throws IOException { try { ownUse.start(pressed); } finally { lookNow(); } }
    void stopOwn() { stop(true, null); }
    /** `kind` as in {@link Node#stop}. */
    void stopLending(String kind) { stop(false, kind); }
    /**
     * Only after the screen lock was opened. The key stays readable for the owner, in the storage that opens with the lock.
     *
     * @param plain not encrypted. The owner read on the page what that means.
     * @param pressed {@link #networkPressed} when the owner pressed
     */
    void openNetwork(boolean plain, int pressed) throws IOException {
        String no = !credentialStorage.getSystemService(KeyguardManager.class).isDeviceSecure() ? "no-screen-lock" : !ownUse() ? "own-use-is-off" : null;
        if (no != null) throw new IllegalStateException(no);
        String key = Lan.newKey(), before = networkKey();
        // Both, because the old one goes on when the disk does not take the next step.
        new Store(new File(credentialStorage.getFilesDir(), "network-key.json")).write(s -> { s.put("key", key); s.put("before", before); });
        try { lan.open(key, plain, pressed); } finally { lookNow(); }
        // Not only through the thread that looks: it may be reading a model, and until then the old key would open.
        network();
    }
    /** The key for other computers, or null when a new one has to be made. Asked for only right after the screen lock was opened. */
    String networkKey() throws IOException {
        Map<String, Object> s = new Store(new File(credentialStorage.getFilesDir(), "network-key.json")).read();
        for (String k : new String[] {"key", "before"}) if (lan.opens(Json.str(s, k))) return Json.str(s, k);
        return null;
    }
    void closeNetwork() {
        lan.close();
        endStopped();
        try { lan.settle(); } catch (IOException e) { Log.w(TAG, "the stop holds, but the disk did not take it yet", e); }
        lookNow();
    }
    /** One press ends everything: the own door, and the lending until the owner signs again. */
    void stopAll() { stop(true, "pause"); }
    /** Everything is stopped and ended before the disk or the line is asked. The report says while the disk has not taken it. */
    private void stop(boolean all, String kind) {
        // The door to the network too, so that it does not open again by itself when own use goes on.
        if (all) { ownUse.stop(); lan.close(); }
        if (kind != null && node != null) node.stop(kind);
        endStopped();
        try { if (all) { ownUse.settle(); lan.settle(); } } catch (IOException e) { Log.w(TAG, "the stop holds, but the disk did not take it yet", e); }
        try { if (kind != null && node != null) node.record(); } catch (IOException e) { Log.w(TAG, "the stop holds, but the disk did not take it yet", e); }
        lookNow();
    }
    /** The owner does not want to lend, or not again. What is being signed does not count. */
    void decline() throws IOException { if (node != null) node.cancel(); store.write(s -> s.put("asked", true)); }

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
    /**
     * What the owner read on the screen and signs, and nothing that did not stand there.
     *
     * @param hours from, to and utcOffsetMinutes, or null for the whole day
     * @param shown the model on the page
     * @param until the end on the page
     * @param pressed {@link #lendPressed} when the owner pressed
     */
    void agree(Map<String, Object> hours, String shown, long until, int pressed) throws Exception {
        List<String> no = againstLending();
        if (!no.isEmpty()) throw new IllegalStateException(no.get(0));
        if (!model.id().equals(shown)) throw new IllegalStateException("another-model-now");
        boolean first = Json.str(store.read(), "account") == null;
        Consent.OwnerKey owner = Keys.owner(first);
        Keys.Wallet wallet = Keys.testWallet(credentialStorage, Json.str(Json.map(store.read().get("wallet")), "address"));
        long now = System.currentTimeMillis() / 1000;
        Map<String, Object> terms = Json.of("runs", List.of(shown), "hours", hours, "maxPowerW", here.watt, "maxTempC", null, "data", List.of("public"), "askers", "anyone", "ownKeys", List.of(), "wallet", wallet.json());
        Map<String, Object> d = Json.of("account", Consent.accountOf(owner.point()), "nodeDid", key.did(), "scope", List.of("compute"), "issuedAt", Consent.iso(now), "validUntil", Consent.iso(until), "server", terms);
        Map<String, Object> consent = Records.consent(owner, node.unit(), d, Records.payee(key, wallet.payee(), now + DAYS_90));
        node.agree(first ? Records.claim(key, owner, node.unit(), now) : null, consent, pressed);
        lookNow();
    }
    void resume(int pressed) throws Exception {
        long now = System.currentTimeMillis() / 1000, end = Consent.seconds(Json.str(Json.map(store.read().get("consent")), "validUntil"));
        node.resume(Records.resume(Keys.owner(false), node.unit(), key.did(), Math.min(now + Records.OFFER_SEC, end), now), pressed);
        lookNow();
    }

    /** The next earnings go to a new test wallet, once the ledger has taken the change. */
    void newWallet() throws Exception {
        long now = System.currentTimeMillis() / 1000;
        Consent.OwnerKey owner = Keys.owner(false);
        Keys.Wallet wallet = Keys.testWallet(credentialStorage, null);
        node.changeWallet(Records.wallet(owner, node.unit(), key.did(), wallet.json(), Records.payee(key, wallet.payee(), now + DAYS_90), now));
        lookNow();
    }
    /** The hours of the choice "only at night", in the time of this computer as it is now. */
    static Map<String, Object> night() { return Json.of("from", 22 * 60L, "to", 7 * 60L, "utcOffsetMinutes", java.util.TimeZone.getDefault().getOffset(System.currentTimeMillis()) / 60_000L); }
    /** Whether the agreement was on the screen once and the person did not want it. */
    boolean asked() { return Boolean.TRUE.equals(store.read().get("asked")); }
    void said(String notice) throws IOException { store.write(s -> s.put("said", notice)); }

    /**
     * Copies a file the person chose to where models lie. Only a file as long as one of the catalogue is copied, and it is
     * used only after its digest was right ({@link Model#find}).
     */
    void takeModel(InputStream from, long bytes) throws IOException {
        Map<String, Object> entry = null;
        for (Object o : catalogue) if (Json.num(Json.map(o), "bytes", -1) == bytes) entry = Json.map(o);
        copyProblem = entry == null ? "wrong-model-file" : folder.getUsableSpace() < bytes + Node.MIN_FREE ? "disk-full" : null;
        if (copyProblem != null) return;
        File dir = folders.get(0), part = new File(dir, "copy.part");
        dir.mkdirs();
        copied = 0;
        try {
            try (OutputStream out = new FileOutputStream(part)) {
                byte[] b = new byte[1 << 20];
                long done = 0;
                for (int n; (n = from.read(b)) > 0 && done <= bytes; ) { out.write(b, 0, n); done += n; copied = (int) (done * 100 / bytes); }
                ((FileOutputStream) out).getFD().sync();
            }
            if (part.length() != bytes || !part.renameTo(new File(dir, Json.str(entry, "file")))) throw new IOException("not-copied");
            checking = true;
            lookedAt = Long.MIN_VALUE / 2;
        } catch (IOException e) { copyProblem = "not-copied"; throw e; }
        finally { part.delete(); copied = -1; lookNow(); }
    }
    /** The chosen file could not be opened or read. The person has to see that. */
    void notTaken() { if (copyProblem == null) copyProblem = "not-copied"; lookNow(); }
    /** The file the person is asked for: the best one this computer has room for. */
    String wantedFile() { return catalogue.isEmpty() ? "—" : Json.str(Json.map(catalogue.get(0)), "file"); }
    Map<String, Object> modelEntry() { for (Object o : catalogue) if (Json.map(o).get("id").equals(model.id())) return Json.map(o); return null; }

    /** For the screen, the check on a virtual device and the measurements. Never the text of a question. */
    Map<String, Object> report() {
        Engine o = own, j = jobs;
        Runner r = runner;
        Face f = face;
        Lan.Way way = lan.way();
        Map<String, Object> s = node == null ? store.read() : node.shown();
        return Json.of("server", here.isServer(), "cpu", here.cpu, "watt", here.watt, "reading", here.reading(false), "model", Json.of("id", model.id(), "problem", model.problem(), "copied", (long) copied, "copyProblem", copyProblem, "checking", checking), "asked", s.get("asked"), "unsaved", ownUse.unsettled() || lan.unsettled() || node != null && node.unsettled(),
            "own", Json.of("on", ownUse(), "door", f == null || f.closed() ? null : (long) f.port(), "problem", ownProblem, "firstAnswerMs", firstAnswer, "engine", engine(o)),
            "network", Json.of("on", way != null, "plain", way != null && way.plain(), "at", f == null || f.closed() ? null : f.networkAddress(), "problem", lanProblem),
            "lending", Json.of("problem", lendingProblem, "canAsk", againstLending(), "run", node == null ? "new" : node.run(), "unit", node == null ? null : node.unit(), "against", node == null ? null : node.againstWork(), "last", node == null ? null : node.lastProblem, "line", r != null && r.connected, "working", node == null ? 0L : (long) node.working(),
                "tally", s.get("tally"), "account", s.get("account-now"), "until", Consent.seconds(Json.str(Json.map(s.get("consent")), "validUntil")), "night", hours(s) != null, "wallet", Json.str(Json.map(s.get("wallet")), "address"), "walletNext", s.get("walletNext") != null, "signAgain", s.get("signAgain"), "signLate", s.get("signLate"), "open", node != null && node.needsLine(), "jobs", Node.recent(s, 6), "waiting", s.get("outbox") instanceof List<?> l ? (long) l.size() : 0L, "engine", engine(j)));
    }
    private static Object hours(Map<String, Object> s) { Map<String, Object> d = Json.map(s.get("consent")), t = d == null ? null : Json.map(d.get("server")); return t == null ? null : t.get("hours"); }
    private static Map<String, Object> engine(Engine e) { return e == null ? null : Json.of("ready", e.ready(), "firstAnswerMs", e.readySince, "gpuLayers", (long) e.gpuLayers, "failed", (long) e.failed, "wrongCpu", e.wrongCpu); }
}

import java.io.BufferedReader;
import java.io.File;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.PKCS8EncodedKeySpec;
import java.util.HashSet;
import java.util.List;
import java.util.Map;
import java.util.Set;
import network.awai.hataraku.core.*;

/**
 * The machine without Android: the same classes, with keys in files and an engine the test provides. One command per line on
 * standard input, one JSON line back. `now.json` in the folder says what the machine measures, so a test can change it.
 */
public final class Host {
    static Path dir;
    /** The engine's last answer was read. With `stopLate` in now.json the owner stops right then, before it is written down. */
    static volatile boolean answered;
    static Runnable stop = () -> { };
    static String read(String f) throws Exception { return Files.readString(dir.resolve(f)); }
    static Map<String, Object> now() { try { return Json.object(read("now.json")); } catch (Exception e) { return Json.of(); } }
    record Soft(String did, PrivateKey key) implements Records.Signer {
        public String sign(byte[] p) { try { Signature s = Signature.getInstance("Ed25519"); s.initSign(key); s.update(p); return Crypto.b64u(s.sign()); } catch (Exception e) { throw new IllegalStateException(e); } }
    }
    static Soft soft(String name) throws Exception {
        Path f = dir.resolve(name), n = dir.resolve(name + ".did");
        if (!Files.exists(f)) { KeyPair p = KeyPairGenerator.getInstance("Ed25519").generateKeyPair(); Files.write(f, p.getPrivate().getEncoded()); Files.writeString(n, Crypto.didOf(Crypto.ed25519Raw(p.getPublic()))); }
        return new Soft(Files.readString(n), KeyFactory.getInstance("Ed25519").generatePrivate(new PKCS8EncodedKeySpec(Files.readAllBytes(f))));
    }
    static Consent.OwnerKey owner() throws Exception {
        Path f = dir.resolve("owner"), n = dir.resolve("owner.point");
        if (!Files.exists(f)) { KeyPairGenerator g = KeyPairGenerator.getInstance("EC"); g.initialize(new ECGenParameterSpec("secp256r1")); KeyPair p = g.generateKeyPair(); byte[] e = p.getPublic().getEncoded(); Files.write(f, p.getPrivate().getEncoded()); Files.write(n, java.util.Arrays.copyOfRange(e, e.length - 65, e.length)); }
        PrivateKey k = KeyFactory.getInstance("EC").generatePrivate(new PKCS8EncodedKeySpec(Files.readAllBytes(f)));
        byte[] point = Files.readAllBytes(n);
        return new Consent.OwnerKey() {
            public byte[] point() { return point; }
            public byte[] sign(byte[] d) throws Exception { Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(k); s.update(d); return s.sign(); }
        };
    }
    public static void main(String[] a) throws Exception {
        dir = Path.of(a[0]);
        Map<String, Object> net = Json.object(read("network.json"));
        String origin = Json.str(net, "origin");
        Set<String> buyers = new HashSet<>();
        for (Object o : (List<?>) net.get("buyers")) buyers.add((String) o);
        Soft key = soft("machine");
        Store store = new Store(new File(dir.toFile(), "state.json"));
        Model models = new Model(store);
        Mail mail = new Mail(origin, true);
        List<Object> catalogue = List.of(Json.of("id", "test-model", "file", "model.bin", "sha256", Crypto.sha256Hex("model"), "bytes", 5L));
        Chat.Engine engine = () -> {
            Socket s = new Socket("127.0.0.1", (int) Json.num(now(), "engine", 0));
            return new Chat.Line() { public InputStream in() throws java.io.IOException { return s.getInputStream(); } public OutputStream out() throws java.io.IOException { return s.getOutputStream(); } public void close() { answered = true; try { s.close(); } catch (java.io.IOException e) { /* gone */ } } };
        };
        Face[] face = {null};
        Node.Ports ports = new Node.Ports() {
            public long now() { return System.currentTimeMillis() / 1000 + Json.num(Host.now(), "clock", 0); }
            public Records.Signer key() { return key; }
            public long freeBytes() { return Json.num(Host.now(), "free", 1L << 30); }
            public Map<String, Object> reading() { if (answered && Json.num(Host.now(), "stopLate", 0) > 0) { answered = false; stop.run(); } return Json.of("powerW", Json.of("watt", Json.num(Host.now(), "watt", 45L), "basis", "hardware-limit"), "osHeat", "none", "personIsUsingIt", face[0] != null && face[0].inUse() || Json.num(Host.now(), "inUse", 0) > 0); }
            public Model.Found model() { return models.find(catalogue, List.of(dir.toFile())); }
            public Chat.Engine engine() { return Json.num(Host.now(), "loading", 0) > 0 ? null : engine; }
            public void post(String t, String s, long until) throws java.io.IOException { mail.post(t, s, until); }
            public void sleep(long ms) { try { Thread.sleep(ms); } catch (InterruptedException e) { Thread.currentThread().interrupt(); } }
        };
        var jobs = Runner.oneAtATime();
        Node node = new Node(store, ports, new Node.Net(Json.str(net, "loop"), Json.str(net, "desk"), Mail.Box.of(Json.map(net.get("box"))), buyers), jobs);
        stop = () -> node.stop("pause");
        node.started();
        Runner runner = new Runner(node, mail, jobs);
        face[0] = new Face(new Face.Inside() { public Model.Found model() { return ports.model(); } public Chat.Engine engine() { return node.own.on() ? engine : null; } }, 0);
        System.out.println(Json.text(Json.of("ready", true, "unit", node.unit(), "door", face[0].port())));
        BufferedReader in = new BufferedReader(new InputStreamReader(System.in));
        for (String l; (l = in.readLine()) != null; ) {
            Object back;
            try {
                String[] w = l.split(" ");
                long now = ports.now();
                int pressed = node.pressed();
                switch (w[0]) {
                    case "agree", "wallet" -> {
                        Soft payee = soft("wallet" + (w.length > 1 ? w[1] : ""));
                        Map<String, Object> wallet = Json.of("payeeDid", payee.did(), "address", "0x" + Crypto.sha256Hex(payee.did()).substring(0, 40)), proof = Records.payee(key, payee, now + 90 * 86_400);
                        if (w[0].equals("wallet")) { node.changeWallet(Records.wallet(owner(), node.unit(), key.did(), wallet, proof, now)); break; }
                        Map<String, Object> terms = Json.of("runs", List.of("test-model"), "hours", w.length > 2 ? Json.of("from", Json.num(Json.object(w[2]), "from", 0), "to", Json.num(Json.object(w[2]), "to", 0), "utcOffsetMinutes", 0L) : null, "maxPowerW", 60L, "maxTempC", null, "data", List.of("public"), "askers", "anyone", "ownKeys", List.of(), "wallet", wallet);
                        Map<String, Object> d = Json.of("account", Consent.accountOf(owner().point()), "nodeDid", key.did(), "scope", List.of("compute"),
                            "issuedAt", Consent.iso(now), "validUntil", Consent.iso(now + Consent.MAX_SEC), "server", terms);
                        node.agree(!Consent.accountOf(owner().point()).equals(node.state().get("account")) ? Records.claim(key, owner(), node.unit(), now) : null, Records.consent(owner(), node.unit(), d, proof), pressed);
                    }
                    case "own" -> { if (w[1].equals("on")) node.own.start(node.own.pressed()); else { node.own.stop(); node.own.settle(); } }
                    // Somebody else at the same machine, with a key of their own.
                    case "other" -> { Files.move(dir.resolve("owner"), dir.resolve("owner.0")); Files.move(dir.resolve("owner.point"), dir.resolve("owner.0.point")); }
                    case "back" -> { Files.move(dir.resolve("owner.0"), dir.resolve("owner"), java.nio.file.StandardCopyOption.REPLACE_EXISTING); Files.move(dir.resolve("owner.0.point"), dir.resolve("owner.point"), java.nio.file.StandardCopyOption.REPLACE_EXISTING); }
                    case "pause", "withdraw" -> { node.stop(w[0]); node.record(); }
                    case "resume" -> node.resume(Records.resume(owner(), node.unit(), key.did(), now + 3600, now), pressed);
                    case "restarts" -> { for (int i = Integer.parseInt(w[1]); i > 0; i--) node.started(); }
                    case "letter" -> node.onLetter(w[1]);
                    case "crash" -> Runtime.getRuntime().halt(9);
                    default -> { }
                }
                back = Json.of("state", node.state(), "against", node.againstWork(), "problem", node.lastProblem, "run", node.run(), "line", node.needsLine(), "own", node.own.on(), "working", (long) node.working(), "connected", runner.connected);
            } catch (Exception e) { back = Json.of("error", String.valueOf(e.getMessage())); }
            System.out.println(Json.text(back));
        }
        Runtime.getRuntime().halt(0);
    }
}

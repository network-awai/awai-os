import java.net.InetAddress;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.ArrayList;
import java.util.Arrays;
import java.util.LinkedHashMap;
import java.util.List;
import java.util.Map;
import network.awai.hataraku.core.*;

/** The rules of the app on the build machine, held to `vectors.json`. Run by `check.mts`. */
public final class CoreTest {
    static int failed = 0, ran = 0;
    static void is(String what, Object want, Object got) {
        ran++;
        if (!(want == null ? got == null : want.equals(got))) { failed++; System.out.println("FAIL " + what + "\n  want " + want + "\n  got  " + got); }
    }
    static void refuses(String what, Runnable r) { ran++; try { r.run(); failed++; System.out.println("FAIL " + what + ": taken"); } catch (RuntimeException e) { /* as it should */ } }
    static Map<String, Object> m(Map<String, Object> o, String k) { return Json.map(o.get(k)); }
    static String s(Map<String, Object> o, String k) { return Json.str(o, k); }

    public static void main(String[] a) throws Exception {
        Map<String, Object> v = Json.object(new String(Files.readAllBytes(Path.of(a[0])), StandardCharsets.UTF_8));
        json(v);
        records(v);
        signatures(v);
        hpke(m(v, "hpke"));
        door();
        chat(); evm(); show(); own(); stops(); answers(); model(); policy(m(v, "policy"));
        System.out.println(ran + " checks, " + failed + " failed");
        if (failed > 0) System.exit(1);
    }
    static void json(Map<String, Object> v) {
        int i = 0;
        for (Object o : (List<?>) v.get("canonical")) is("canonical " + i++, s(Json.map(o), "canonical"), Json.canonical(Json.parse(s(Json.map(o), "json"))));
        for (String bad : new String[] {"{\"a\":1,\"a\":2}", "{\"a\":1}x", "{\"a\":01}", "[1,]", "{\"a\"}", "\"\n\"", "nul", "", "[".repeat(100)}) refuses("json " + bad, () -> Json.parse(bad));
        refuses("a fraction is not signed", () -> Json.canonical(Json.parse("{\"a\":1.5}")));
        refuses("a number JavaScript cannot hold is not signed", () -> Json.canonical(Json.parse("9007199254740993")));
        is("a fraction goes on as written", "{\"a\":1.50}", Json.text(Json.parse("{\"a\":1.50}")));
    }
    /** The bytes this app signs for a record, by the name of the signature. */
    static Map<String, byte[]> payloads(Map<String, Object> r) {
        Map<String, byte[]> p = new LinkedHashMap<>();
        switch (s(r, "kind")) {
            case "message" -> p.put("sig", Records.messagePayload(m(r, "body")));
            case "receipt", "check" -> p.put("receipt.provider.sig, receipt.checker.sig", Records.receiptPayload(m(m(r, "receipt"), "body")));
            case "claim" -> { Map<String, Object> b = Consent.unsigned(m(r, "binding")); b.remove("nodeSig"); p.put("binding.nodeSig, binding.passkey", Consent.payload("binding", b)); }
            case "consent" -> { p.put("delegation.passkey", Consent.payload("delegation", Consent.unsigned(m(r, "delegation")))); p.put("payee.providerSig, payee.payeeSig", Records.payeePayload(m(r, "payee"))); }
            case "wallet" -> { p.put("change.passkey", Consent.payload("wallet", Consent.unsigned(m(r, "change")))); p.put("payee.providerSig, payee.payeeSig", Records.payeePayload(m(r, "payee"))); }
            case "order" -> p.put("order.passkey", Consent.payload("order", Consent.unsigned(m(r, "order"))));
            default -> { }
        }
        return p;
    }
    static void records(Map<String, Object> v) {
        int good = 0, bad = 0;
        for (Object o : (List<?>) v.get("records")) {
            Map<String, Object> x = Json.map(o), r = m(x, "record"), want = m(x, "signed");
            Map<String, String> got = new LinkedHashMap<>();
            payloads(r).forEach((k, b) -> got.put(k, Crypto.hex(b)));
            is("signed bytes of a " + s(r, "kind"), new java.util.TreeMap<>(want), new java.util.TreeMap<>(got));
            is("digest of a " + s(r, "kind"), s(x, "digest"), Node.digest(r));
            if ("message".equals(s(r, "kind"))) { if (Crypto.signedBy(s(r, "did"), Records.messagePayload(m(r, "body")), s(r, "sig"))) good++; else bad++; }
        }
is("every message of the ontology is signed by the key it names", List.of(true, 0), List.of(good > 60, bad));
        for (Object o : (List<?>) v.get("working")) {
            Map<String, Object> x = Json.map(o), reading = m(x, "reading");
            is("working now " + Json.canonical(reading), x.get("reasons"), Records.againstWorkingNow(m(x, "terms"), s(x, "model"), reading, Consent.seconds(s(reading, "at"))));
        }
    }
    static void signatures(Map<String, Object> v) {
        Map<String, Object> d = m(v, "did");
        is("did", s(d, "did"), Crypto.didOf(Crypto.unhex(s(d, "raw"))));
        is("key of did", s(d, "raw"), Crypto.hex(Crypto.keyOf(s(d, "did"))));
        is("no key in another did", null, Crypto.keyOf("did:key:zDnaerx9CtbPJ1q36T5Ln5wYt3MQYeGRG5ehnPAmxcf5mDZpv"));
        Map<String, Object> r = null, change = null, order = null, receipt = null;
        for (Object o : (List<?>) v.get("records")) { Map<String, Object> x = m(Json.map(o), "record"); switch (s(x, "kind")) { case "consent" -> r = r == null ? x : r; case "wallet" -> change = change == null ? x : change; case "order" -> order = order == null ? x : order; case "receipt" -> receipt = receipt == null ? x : receipt; default -> { } } }
        Map<String, Object> rb = m(m(receipt, "receipt"), "body");
        String sig = s(m(m(receipt, "receipt"), "provider"), "sig"), by = s(rb, "providerDid");
        is("receipt signature", true, Crypto.signedBy(by, Records.receiptPayload(rb), sig));
        byte[] p = Records.receiptPayload(rb); p[40] ^= 1;
        is("changed receipt", false, Crypto.signedBy(by, p, sig));
        is("wallet change, signed", true, Consent.signed(s(m(change, "change"), "account"), Consent.payload("wallet", Consent.unsigned(m(change, "change"))), m(m(change, "change"), "passkey")));
        is("a wallet change is no order", false, Consent.signed(s(m(change, "change"), "account"), Consent.payload("order", Consent.unsigned(m(change, "change"))), m(m(change, "change"), "passkey")));
        is("order, signed", true, Consent.signed(s(m(order, "order"), "account"), Consent.payload("order", Consent.unsigned(m(order, "order"))), m(m(order, "order"), "passkey")));

        Map<String, Object> signed = m(r, "delegation");
        long at = Consent.seconds(s(signed, "issuedAt")), end = Consent.seconds(s(signed, "validUntil"));
        String account = s(signed, "account"), node = s(signed, "nodeDid");
        is("consent holds", List.of(), Consent.against(signed, account, node, at, at + 5, false));
        is("consent, new", List.of(), Consent.against(signed, account, node, -1, at + 5, true));
        is("consent holds until its last second", List.of(), Consent.against(signed, account, node, at, end - 1, false));
        is("consent ends", List.of("consent-ended"), Consent.against(signed, account, node, at, end, false));
        is("consent signed long ago", List.of("not-signed-now"), Consent.against(signed, account, node, -1, at + 601, true));
        is("consent from before the stop", List.of("signed-before-the-last-one"), Consent.against(signed, account, node, at + 1, at + 5, false));
        is("consent for another machine", List.of("other-machine"), Consent.against(signed, account, account, at, at + 5, false));
        is("no consent", List.of("no-signed-consent"), Consent.against(null, account, node, -1, at, false));
        for (String k : List.of("validUntil", "server")) {
            Map<String, Object> wider = Json.object(Json.canonical(signed));
            if (k.equals("validUntil")) wider.put(k, Consent.iso(end - 86_400)); else m(wider, k).put("maxPowerW", 2000L);
            is("consent with another " + k, List.of("no-signed-consent"), Consent.against(wider, account, node, at, at + 5, false));
        }
        is("times", "2026-12-31T00:00:00Z", Consent.iso(Consent.seconds("2026-12-31T00:00:00Z")));
        is("a time with a fraction is none", -1L, Consent.seconds("2026-12-31T00:00:00.000Z"));
    }
    static void hpke(Map<String, Object> h) throws Exception {
        byte[] info = Crypto.unhex(s(h, "info")), pt = Crypto.unhex(s(h, "pt"));
        Hpke.Pair e = new Hpke.Pair(Crypto.unhex(s(h, "skE")), Crypto.unhex(s(h, "pkE"))), r = new Hpke.Pair(Crypto.unhex(s(h, "skR")), Crypto.unhex(s(h, "pkR")));
        java.lang.reflect.Method seal = Hpke.class.getDeclaredMethod("seal", Hpke.Pair.class, byte[].class, byte[].class, byte[].class);
        seal.setAccessible(true);
        byte[] sealed = (byte[]) seal.invoke(null, e, r.open(), info, pt);
        is("hpke, RFC 9180 A.2.1", s(h, "pkE") + s(h, "ct"), Crypto.hex(Arrays.copyOf(sealed, 32 + pt.length)));
        is("hpke opens", s(h, "pt"), Crypto.hex(Hpke.open(r, info, sealed)));
        is("hpke, other purpose", null, Hpke.open(r, new byte[1], sealed));
        is("hpke, other key", null, Hpke.open(Hpke.generate(), info, sealed));
        sealed[40] ^= 1;
        is("hpke, changed", null, Hpke.open(r, info, sealed));
        is("hpke, too short", null, Hpke.open(r, info, new byte[47]));
        byte[] fresh = Hpke.seal(r.open(), info, pt);
        is("hpke, fresh", s(h, "pt"), Crypto.hex(Hpke.open(r, info, fresh)));
    }
    static Http.Head head(String... kv) { Map<String, String> h = new LinkedHashMap<>(); for (int i = 0; i < kv.length; i += 2) h.put(kv[i], kv[i + 1]); return new Http.Head("POST /v1/chat/completions HTTP/1.1", h); }
    static InetAddress at(int... b) throws Exception { return InetAddress.getByAddress(new byte[] {(byte) b[0], (byte) b[1], (byte) b[2], (byte) b[3]}); }
    static void door() throws Exception {
        InetAddress lo = InetAddress.getByName("127.0.0.1"), here = at(192, 168, 1, 20), near = at(192, 168, 1, 30), far = InetAddress.getByName("8.8.8.8"), overlay = at(100, 64, 0, 9);
        String key = "k".repeat(43), at = here.getHostAddress() + ":18900";
        List<Object[]> cases = new ArrayList<>();
        cases.add(new Object[] {"the machine itself", 200, lo, lo, head("host", "127.0.0.1:18900"), null});
        cases.add(new Object[] {"the machine itself, by name", 200, lo, lo, head("host", "localhost:18900"), null});
        cases.add(new Object[] {"a page on the machine", 403, lo, lo, head("host", "127.0.0.1:18900", "origin", "https://example.com"), null});
        cases.add(new Object[] {"a link on a page", 403, lo, lo, head("host", "127.0.0.1:18900", "sec-fetch-site", "cross-site"), null});
        cases.add(new Object[] {"a name that points here", 403, lo, lo, head("host", "evil.example:18900"), null});
        cases.add(new Object[] {"no host", 403, lo, lo, head(), null});
        cases.add(new Object[] {"network, closed", 403, near, here, head("host", at, "authorization", "Bearer " + key), null});
        cases.add(new Object[] {"network, no key", 401, near, here, head("host", at), key});
        cases.add(new Object[] {"network, wrong key", 401, near, here, head("host", at, "authorization", "Bearer " + "j".repeat(43)), key});
        cases.add(new Object[] {"network, key", 200, near, here, head("host", at, "authorization", "Bearer " + key), key});
        cases.add(new Object[] {"network, key, page", 403, near, here, head("host", at, "authorization", "Bearer " + key, "origin", "http://" + near.getHostAddress()), key});
        cases.add(new Object[] {"internet, key", 403, far, here, head("host", at, "authorization", "Bearer " + key), key});
        cases.add(new Object[] {"overlay network, key", 403, overlay, here, head("host", at, "authorization", "Bearer " + key), key});
        for (Object[] c : cases) is("door: " + c[0], c[1], Door.check((InetAddress) c[2], (InetAddress) c[3], 18900, (Http.Head) c[4], (String) c[5]).status());
    }
    /** The known addresses of the secrets 1, 2 and of the first account of Anvil, and the known digests of nothing and of a text longer than one block. */
    static void evm() {
        is("keccak of nothing", "c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470", Crypto.hex(Evm.keccak256(new byte[0])));
        is("address of 1", "0x7e5f4552091a69125d5dfcb7b8c2659029395bdf", Evm.address(Crypto.unhex("0".repeat(63) + "1")));
        is("address of 2", "0x2b5ad5c4795c026514f8317c7a215e218dccd6cf", Evm.address(Crypto.unhex("0".repeat(63) + "2")));
        is("address of a full secret", "0xf39fd6e51aad88f6f4ce6ab8827279cfffb92266", Evm.address(Crypto.unhex("ac0974bec39a17e36ba4a6b4d238ff944bacb478cbed5efcae784d7bf4f2ff80")));
        refuses("the secret 0", () -> Evm.address(new byte[32]));
        is("a new secret", 32, Evm.secret().length);
    }
    /** What the page says about money and time, and what the ledger does. */
    static void policy(Map<String, Object> p) { is("policy", List.of(Records.POLICY, Records.FEE_PERCENT, Records.ANSWER_SEC, Records.OFFER_SEC, Records.SIGNED_WITHIN_SEC, Consent.MAX_SEC), List.of(p.get("version"), p.get("feePercent"), p.get("answerSec"), p.get("offerSec"), p.get("signedWithinSec"), p.get("consentSec"))); }
    static void chat() {
        Map<String, Object> q = Json.object("{\"messages\":[{\"role\":\"user\",\"content\":\"x\"}],\"max_tokens\":9999,\"temperature\":0.5,\"id_slot\":3,\"lora\":[],\"cache_prompt\":true,\"grammar\":\"x\"}");
        is("only known fields reach the engine", "{\"cache_prompt\":false,\"max_tokens\":256,\"messages\":[{\"content\":\"x\",\"role\":\"user\"}],\"temperature\":0.5}", new String(Chat.request(q, 256, false), StandardCharsets.UTF_8));
        refuses("no messages", () -> Chat.request(Json.object("{}"), 256, false));
    }

    // ---------------------------------------------------------------- a disk that is slow or full

    static final class Folder implements AutoCloseable {
        final Path dir = Files.createTempDirectory("awai-4961-core");
        final Store store = new Store(dir.resolve("state.json").toFile());
        private java.util.concurrent.CountDownLatch free;
        private Thread disk;
        Folder() throws java.io.IOException { }
        /** The next write waits until {@link #go}. */
        void slow() throws Exception {
            var busy = new java.util.concurrent.CountDownLatch(1); var f = free = new java.util.concurrent.CountDownLatch(1);
            disk = new Thread(() -> { try { store.write(s -> { busy.countDown(); try { f.await(); } catch (InterruptedException e) { throw new IllegalStateException(e); } }); } catch (java.io.IOException e) { throw new IllegalStateException(e); } });
            disk.start(); busy.await();
        }
        void go() throws Exception { free.countDown(); disk.join(); }
        /** Nothing can be written: a folder lies where the new file goes. Works for root too. */
        void full(boolean yes) throws java.io.IOException { Path p = dir.resolve("state.json.new"); if (yes) Files.createDirectory(p); else Files.delete(p); }
        public void close() throws java.io.IOException { try (var all = Files.walk(dir)) { for (Path p : all.sorted(java.util.Comparator.reverseOrder()).toList()) Files.delete(p); } }
    }
    interface Risky { void run() throws Exception; }
    /** Begins it on a thread of its own and comes back when it waits for a lock. The message of what it threw is left in the array. */
    static Thread waiting(String[] said, Risky r) throws Exception {
        Thread t = new Thread(() -> { try { r.run(); said[0] = "done"; } catch (Exception e) { said[0] = e.getMessage(); } });
        t.start(); while (t.isAlive() && t.getState() != Thread.State.BLOCKED) Thread.sleep(1);
        return t;
    }
    static String said(Risky r) { try { r.run(); return "done"; } catch (Exception e) { return e.getMessage(); } }

    static void model() throws Exception { try (Folder d = new Folder()) {
        Path f = Files.write(d.dir.resolve("m.gguf"), new byte[] {1, 2, 3});
        List<Object> all = List.of(Json.of("id", "m", "file", "m.gguf", "bytes", 3L, "sha256", "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81"));
        List<java.io.File> in = List.of(d.dir.toFile());
        Model model = new Model(d.store);
        is("the right model", null, model.find(all, in).problem());
        spoil(f, 9);
        is("a file that spoiled is not seen from outside", null, new Model(d.store).find(all, in).problem());
        model.forget(f.toFile());
        is("after a wrong answer it is read again", "wrong-model-file", model.find(all, in).problem());
        is("also after a start", "wrong-model-file", new Model(d.store).find(all, in).problem());
        Files.delete(f); is("no model", "no-model-file", model.find(all, in).problem());

        // The disk takes nothing: a good file stays a good file, it is not read again each time, and a spoiled one is still found out.
        d.full(true); Files.write(f, new byte[] {1, 2, 3});
        Model other = new Model(d.store);
        is("the right model on a full disk", null, other.find(all, in).problem());
        spoil(f, 9); is("it was read once", null, other.find(all, in).problem());
        other.forget(f.toFile()); is("and again after a wrong answer", "wrong-model-file", other.find(all, in).problem());
        d.full(false);
    } }
    /** Changes the content and nothing that is seen from outside. */
    static void spoil(Path f, int with) throws java.io.IOException {
        java.nio.file.attribute.FileTime at = Files.getLastModifiedTime(f);
        try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f.toFile(), "rw")) { r.write(with); }
        Files.setLastModifiedTime(f, at);
    }

    static void own() throws Exception { try (Folder d = new Folder()) {
        Own own = new Own(d.store);
        String[] on = {null}, off = {null};
        // The stop comes while "on" waits for the disk.
        d.slow();
        int pressed = own.pressed();
        Thread a = waiting(on, () -> own.start(pressed)); own.stop(); Thread b = waiting(off, own::settle);
        is("a stop counts at once, also while the disk is slow", false, own.on());
        d.go(); a.join(); b.join();
        is("and is the last word", List.of(false, false, "off"), List.of(own.on(), own.unsettled(), String.valueOf(d.store.read().get("own"))));
        // It comes before "on" gets to the disk at all, because another press is worked on.
        int before = own.pressed(); own.stop(); own.settle();
        is("an on that was pressed before the stop does nothing", "stopped-meanwhile", said(() -> own.start(before))); is("it stays off", false, own.on());
        own.start(own.pressed()); is("on again", true, own.on());
        d.full(true); own.stop();
        is("the disk does not take it", true, said(own::settle).contains("state.json")); is("it holds, and it is known that it is not stored", List.of(false, true), List.of(own.on(), own.unsettled()));
        d.full(false); own.settle(); is("stored", List.of(false, false), List.of(own.on(), own.unsettled()));
    } }

    /** A machine with keys in memory, nothing on the line and no engine. */
    static final class Alone implements AutoCloseable {
        final Folder d = new Folder();
        final java.security.PrivateKey machine, owner;
        final String did;
        final byte[] point;
        long now = 1_800_000_000;
        Risky beforeTheOffer = () -> { };
        /** What it wanted to send. The line is cut each time. */
        final List<Map<String, Object>> letters = new ArrayList<>();
        final Hpke.Pair desk = Hpke.generate();
        final Node node;
        Alone() throws Exception {
            var e = java.security.KeyPairGenerator.getInstance("Ed25519").generateKeyPair(); machine = e.getPrivate(); did = Crypto.didOf(Crypto.ed25519Raw(e.getPublic()));
            var g = java.security.KeyPairGenerator.getInstance("EC"); g.initialize(new java.security.spec.ECGenParameterSpec("secp256r1"));
            var p = g.generateKeyPair(); owner = p.getPrivate(); byte[] spki = p.getPublic().getEncoded(); point = Arrays.copyOfRange(spki, spki.length - 65, spki.length);
            node = node();
        }
        Node node() throws java.io.IOException {
            return new Node(d.store, new Node.Ports() {
                public long now() { return now; }
                public Records.Signer key() { return signer(did, machine); }
                public long freeBytes() { return 1L << 30; }
                public Map<String, Object> reading() { return Json.of("powerW", Json.of("watt", 45L, "basis", "hardware-limit"), "tempC", null, "osHeat", "none", "personIsUsingIt", false); }
                public Model.Found model() { try { beforeTheOffer.run(); } catch (Exception e) { throw new IllegalStateException(e); } return new Model.Found("m", null, "00", 1, null); }
                public Chat.Engine engine() { return null; }
                public void post(String t, String s, long until) throws java.io.IOException { letters.add(Mail.open(desk, t, s).body()); throw new java.io.IOException("no line"); }
                public void sleep(long ms) { }
            }, new Node.Net("loop", did, new Mail.Box("t", desk.open()), java.util.Set.of(did)), Runnable::run);
        }
        static Records.Signer signer(String did, java.security.PrivateKey k) { return new Records.Signer() {
            public String did() { return did; }
            public String sign(byte[] p) { try { var s = java.security.Signature.getInstance("Ed25519"); s.initSign(k); s.update(p); return Crypto.b64u(s.sign()); } catch (java.security.GeneralSecurityException e) { throw new IllegalStateException(e); } }
        }; }
        Consent.OwnerKey key() { return new Consent.OwnerKey() { public byte[] point() { return point; } public byte[] sign(byte[] b) throws Exception { var s = java.security.Signature.getInstance("SHA256withECDSA"); s.initSign(owner); s.update(b); return s.sign(); } }; }
        /** Signs an agreement and hands it in with the count of an earlier moment. */
        Risky agree(int pressed) throws Exception {
            boolean first = node.state().get("account") == null;
            Map<String, Object> d = Json.of("account", Consent.accountOf(point), "nodeDid", did, "scope", List.of("compute"), "issuedAt", Consent.iso(now), "validUntil", Consent.iso(now + Consent.MAX_SEC), "server", Json.of("runs", List.of("m"), "hours", null, "maxPowerW", 60L, "maxTempC", null, "data", List.of("public"), "askers", "anyone", "ownKeys", List.of(), "wallet", Json.of("payeeDid", did, "address", "0x" + "11".repeat(20))));
            Map<String, Object> c = Records.consent(key(), node.unit(), d, Json.of()), claim = first ? Records.claim(signer(did, machine), key(), node.unit(), now) : null;
            return () -> node.agree(claim, c, pressed);
        }
        Risky resume(int pressed) throws Exception { Map<String, Object> o = Records.resume(key(), node.unit(), did, now + 3600, now); return () -> node.resume(o, pressed); }
        String stored() { return Node.run(d.store.read()); }
        List<String> steps() { List<String> l = new ArrayList<>(); for (Object o : (List<?>) node.state().get("outbox")) l.add(String.valueOf(Records.stepOf(Json.map(o)) == null ? s(Json.map(o), "kind") : Records.stepOf(Json.map(o)))); return l; }
        public void close() throws java.io.IOException { d.close(); }
    }
    /** Every way in which a stop could get lost. */
    static void stops() throws Exception {
        String[] a = {null}, b = {null};
        try (Alone m = new Alone()) {
            // While the first agreement is signed there is nothing yet that a stop could end.
            Risky yes = m.agree(m.node.pressed());
            m.node.stop("pause"); m.node.record();
            is("a stop while the first agreement is signed", "stopped-meanwhile", said(yes)); is("nothing was agreed", List.of("new", "new"), List.of(m.node.run(), m.stored()));
            is("and nothing is left over", false, m.node.unsettled());
            yes = m.agree(m.node.pressed()); m.node.cancel();
            is("no is a stop too", "stopped-meanwhile", said(yes)); is("still nothing", "new", m.node.run());

            // The agreement waits for the disk, and then the stop comes.
            Risky slow = m.agree(m.node.pressed());
            m.d.slow(); Thread x = waiting(a, slow); m.node.stop("pause");
            Thread y = waiting(b, m.node::record); m.d.go(); x.join(); y.join();
            is("a stop while the agreement waits for the disk", List.of("paused", "paused"), List.of(m.node.run(), m.stored())); is("the desk hears of it last", "pause", m.steps().get(m.steps().size() - 1));

            // Going on waits for a stop that is being written, and another stop comes.
            m.now += 10; m.d.slow(); m.node.stop("withdraw"); x = waiting(a, m.node::record);
            Risky on = m.resume(m.node.pressed()); y = waiting(b, on); m.node.stop("pause");
            m.d.go(); x.join(); y.join(); m.node.tick();
            is("a stop while going on waits for the lock", List.of("stopped-meanwhile", "stopped", "stopped"), List.of(b[0], m.node.run(), m.stored()));
        }
        try (Alone m = new Alone()) {
            m.agree(m.node.pressed()).run(); is("agreed", List.of("on", "on"), List.of(m.node.run(), m.stored())); is("said and offered", List.of("claim", "consent", "start-serving"), m.steps());
            m.node.stop("pause"); m.node.record(); m.now += 10;
            Risky on = m.resume(m.node.pressed()); m.node.stop("pause"); m.node.record();
            is("a stop while going on is signed", "stopped-meanwhile", said(on)); is("it stays stopped", List.of("paused", "paused"), List.of(m.node.run(), m.stored()));
            m.letters.clear(); m.resume(m.node.pressed()).run(); is("going on without one", "on", m.stored()); is("and it is offered again", true, m.letters.get(0).get("offer") != null);
            // "No" to another agreement does not end the one that runs.
            m.now += 10; Risky again = m.agree(m.node.pressed()); m.node.cancel(); is("no to a new one", "stopped-meanwhile", said(again)); is("the old one goes on", "on", m.node.run());

            m.d.store.write(s -> s.put("jobs", Json.of("a", Json.of("status", "taken", "until", m.now + 600))));
            m.d.full(true); m.node.stop("pause");
            is("a stopped job is not shown as worked on", "r_back_wait", Show.job(Json.map(m(m.node.shown(), "jobs").get("a"))));
            is("the disk does not take the stop", true, said(m.node::record).contains("state.json")); is("it holds, and it is known that it is not stored", List.of("paused", "on", true), List.of(m.node.run(), m.stored(), m.node.unsettled()));
            m.letters.clear(); m.node.tick(); is("nothing is offered from the stop on", List.of(true, false), List.of(m.letters.size() > 0, m.letters.stream().anyMatch(l -> l.get("offer") != null)));
            m.d.full(false); m.node.tick(); is("stored as soon as there is room", List.of("paused", false), List.of(m.stored(), m.node.unsettled()));
        }
        try (Alone m = new Alone()) {
            // The disk is full right after the agreement reached it. It is agreed, so it must not say that it is not.
            boolean[] once = {true};
            m.beforeTheOffer = () -> { if (once[0]) { once[0] = false; m.d.full(true); } };
            is("agreed, with a disk that takes no more", "done", said(m.agree(m.node.pressed()))); is("it is on", "on", m.stored()); is("without an offer yet", List.of("claim", "consent"), m.steps());
            m.d.full(false); m.node.tick(); is("the offer follows", List.of("claim", "consent", "start-serving"), m.steps());
        }
    }
    static void answers() throws Exception { try (Alone m = new Alone()) {
        m.agree(m.node.pressed()).run();
        long until = m.now + 3600;
        m.d.store.write(s -> s.put("jobs", Json.of("a", Json.of("status", "delivered", "ledger", "settled", "until", until, "reply", "sealed"), "b", Json.of("status", "delivered", "ledger", "delivered", "until", until, "reply", "sealed"))));
        m.node.clean(); is("kept for the askers", 2L, replies(m));
        m.node.stop("pause"); m.node.record(); m.d.store.write(s -> s.put("outbox", new ArrayList<>()));
        m.node.clean(); is("one is still open, so letters are read", 2L, replies(m));
        m.d.store.write(s -> Json.map(Json.map(s.get("jobs")).get("b")).put("ledger", "settled"));
        is("nobody can ask any more", true, m.node.toClean()); m.node.clean(); is("both are gone", 0L, replies(m)); is("the jobs are still on the page", 2, m(m.node.state(), "jobs").size());
        m.now = until + Node.KEEP_JOB_SEC; m.node.clean(); is("a day later", 2, m(m.node.state(), "jobs").size()); m.now++; m.node.clean(); is("and then not", 0, m(m.node.state(), "jobs").size());
    } }
    static long replies(Alone m) { return m(m.node.state(), "jobs").values().stream().filter(o -> Json.map(o).get("reply") != null).count(); }

    // ---------------------------------------------------------------- what the screen says

    /** A report of a machine at work; `own` and `lend` change it. */
    static Show.Page page(Map<String, Object> own, Map<String, Object> lend, String model) {
        Map<String, Object> good = Json.of("ready", true, "failed", 0L), o = Json.of("on", true, "problem", null, "engine", good), l = Json.of("problem", null, "run", "on", "against", List.of(), "until", 100L * 86_400, "line", true, "working", 0L, "engine", good);
        o.putAll(own); l.putAll(lend);
        return Show.of(Json.of("server", true, "model", Json.of("problem", model), "own", o, "lending", l), 86_400);
    }
    static void lend(String what, String chip, String body, String act, String banner, Map<String, Object> l) {
        Show.Page p = page(Json.of(), l, null);
        is(what, List.of(chip, body, String.valueOf(act), String.valueOf(banner)), List.of(p.lend().chip(), p.lend().body(), String.valueOf(p.lend().act()), p.banners().isEmpty() ? "null" : p.banners().get(0).title()));
    }
    static Map<String, Object> no(String... why) { return Json.of("against", List.of(why)); }
    static void show() {
        lend("takes jobs", "c_waiting", "b_ready", "stop", null, Json.of());
        lend("does one", "c_working", "b_ready", "stop", null, Json.of("working", 1L));
        lend("own work first, with a job waiting", "c_rest", "b_in_use", "stop", null, Json.of("working", 1L, "against", List.of("user-is-active")));
        lend("own work first", "c_rest", "b_in_use", "stop", null, no("user-is-active"));
        lend("by day with the night chosen", "c_rest", "b_night", "stop", null, no("outside-the-hours"));
        lend("hot", "c_rest", "b_heat", "stop", null, no("over-the-heat-limit"));
        lend("starting", "c_starting", "b_starting", "stop", null, Json.of("against", List.of("engine-not-ready", "no-open-offer"), "line", false));
        lend("no line", "c_offline", "b_wait", "stop", "p_offline", Json.of("against", List.of("no-open-offer"), "line", false));
        lend("stopped by the owner", "c_paused", "b_paused", "again", null, Json.of("run", "paused", "against", List.of("paused-by-owner")));
        lend("never agreed", "c_not_lending", "b_not_lending", "look", null, Json.of("run", "new"));
        lend("agreement taken back, not all sent", "c_not_lending", "b_sending", "look", null, Json.of("run", "stopped", "open", true));
        lend("agreement taken back, not known", "c_not_lending", "b_sending", "look", null, Json.of("run", "stopped"));
        lend("agreement taken back, all sent", "c_not_lending", "b_all_sent", "look", null, Json.of("run", "stopped", "open", false));
        lend("no desk in this build", "c_not_lending", "b_no_desk", null, null, Json.of("problem", "no-desk", "run", "new"));
        lend("agreement over", "c_not_lending", "b_wait", "look", "p_ended", Json.of("against", List.of("consent-ended"), "until", 86_000L));
        lend("ends in seven days less a second", "c_waiting", "b_ready", "stop", "p_soon", Json.of("until", 8L * 86_400 - 1));
        lend("ends in seven days", "c_waiting", "b_ready", "stop", null, Json.of("until", 8L * 86_400));
        lend("the ledger says no", "c_attention", "b_wait", "stop", "p_refused", no("ledger-says-not-the-owner"));
        lend("disk full", "c_attention", "b_wait", "stop", "p_disk", no("disk-full"));
        lend("clock", "c_attention", "b_wait", "stop", "p_clock", no("clock-goes-back"));
        lend("other model", "c_attention", "b_wait", "stop", "p_other_model", no("not-allowed-to-run"));
        lend("no heat", "c_attention", "b_wait", "stop", "p_heat", no("heat-not-measured"));
        lend("something new is never shown as running", "c_attention", "b_wait", "stop", null, no("what-nobody-knows"));
        lend("no answer from the engine", "c_attention", "b_wait", "stop", "p_engine", Json.of("against", List.of("engine-not-ready"), "engine", Json.of("ready", false, "failed", 1L)));
        lend("the owner has to sign again", "c_waiting", "b_ready", "stop", "p_sign_again", Json.of("signAgain", "wallet", "signLate", true));
        lend("the ledger did not want the change", "c_waiting", "b_ready", "stop", "p_not_taken", Json.of("signAgain", "wallet", "signLate", false));
        Show.Page full = Show.of(Json.of("server", true, "unsaved", true, "model", Json.of(), "own", Json.of("on", false), "lending", Json.of("run", "paused")), 0);
        is("a stop that is not stored", List.of("p_unsaved", "c_paused", "c_paused"), List.of(full.banners().get(0).title(), full.own().chip(), full.lend().chip()));

        is("own use off", new Show.Part("off", "c_paused", "b_own_off", "start"), page(Json.of("on", false), Json.of(), null).own());
        is("own use on", new Show.Part("good", "c_on", "b_own", "stop"), page(Json.of(), Json.of(), null).own());
        is("own use starts", "c_starting", page(Json.of("engine", null), Json.of(), null).own().chip());
        is("the door is taken", "b_door", page(Json.of("problem", "door-is-taken"), Json.of(), null).own().body());
        Show.Page none = page(Json.of("engine", null), no("no-model-file"), "no-model-file");
        is("no model", List.of("p_no_model", "c_attention", "c_attention"), List.of(none.banners().get(0).title(), none.own().chip(), none.lend().chip()));
        is("a wrong one", "p_wrong_model", page(Json.of(), Json.of(), "wrong-model-file").banners().get(0).title());
        is("nothing on, so nothing is asked for", 0, page(Json.of("on", false), Json.of("run", "new"), "no-model-file").banners().size());
        Show.Page phone = Show.of(Json.of("server", false), 0);
        is("a device with a battery", List.of("p_not_server", true), List.of(phone.banners().get(0).title(), phone.own() == null && phone.lend() == null));
        for (String[] j : new String[][] {{"delivered", "settled", "r_done"}, {"delivered", "null", "r_waiting"}, {"delivered", "refunded", "r_back"}, {"abandoned", "null", "r_back_wait"}, {"late", "taken", "r_back_wait"}, {"abandoned", "refunded", "r_back"}, {"taken", "null", "r_working"}}) is("job " + j[0] + " " + j[1], j[2], Show.job(Json.of("status", j[0], "ledger", j[1])));
    }
}

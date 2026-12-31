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
        door(); network();
        chat(); evm(); show(); stops(); model();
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
        Lan.Place place = new Lan.Place(here, 24);
        String key = Lan.newKey(), at = here.getHostAddress() + ":18900";
        List<Object[]> cases = new ArrayList<>();
        cases.add(new Object[] {"the machine itself", 200, lo, lo, head("host", "127.0.0.1:18900"), null});
        cases.add(new Object[] {"the machine itself, by name", 200, lo, lo, head("host", "localhost:18900"), null});
        cases.add(new Object[] {"a page on the machine", 403, lo, lo, head("host", "127.0.0.1:18900", "origin", "https://example.com"), null});
        cases.add(new Object[] {"a link on a page", 403, lo, lo, head("host", "127.0.0.1:18900", "sec-fetch-site", "cross-site"), null});
        cases.add(new Object[] {"a name that points here", 403, lo, lo, head("host", "evil.example:18900"), null});
        cases.add(new Object[] {"no host", 403, lo, lo, head(), null});
        cases.add(new Object[] {"network, closed", 403, near, here, head("host", at, "authorization", "Bearer " + key), null});
        cases.add(new Object[] {"network, no key", 401, near, here, head("host", at), key});
        cases.add(new Object[] {"network, wrong key", 401, near, here, head("host", at, "authorization", "Bearer " + Lan.newKey()), key});
        cases.add(new Object[] {"network, key", 200, near, here, head("host", at, "authorization", "Bearer " + key), key});
        cases.add(new Object[] {"network, key, page", 403, near, here, head("host", at, "authorization", "Bearer " + key, "origin", "http://" + near.getHostAddress()), key});
        cases.add(new Object[] {"internet, key", 403, far, here, head("host", at, "authorization", "Bearer " + key), key});
        cases.add(new Object[] {"the network next door, key", 403, at(192, 168, 2, 30), here, head("host", at, "authorization", "Bearer " + key), key});
        cases.add(new Object[] {"overlay network, key", 403, overlay, here, head("host", at, "authorization", "Bearer " + key), key});
        for (Object[] c : cases) is("door: " + c[0], c[1], Door.check((InetAddress) c[2], (InetAddress) c[3], 18900, (Http.Head) c[4], c[5] == null ? null : place, c[5] == null ? null : digest(c[5])).status());
        // near() alone, as the door asks it before it reads a word.
        Object[][] peers = {{near, true}, {at(192, 168, 1, 255), true}, {at(192, 168, 2, 30), false}, {at(10, 0, 0, 1), false}, {far, false}, {overlay, false}, {lo, false}, {InetAddress.getByName("::1"), false}, {InetAddress.getByName("fe80::1"), false}};
        for (Object[] x : peers) is("near " + x[0], x[1], place.near((InetAddress) x[0]));
        is("a /16", true, new Lan.Place(at(172, 16, 1, 1), 16).near(at(172, 16, 200, 9)));
        is("a network of everybody", false, new Lan.Place(here, 0).near(near));
        is("a public address of its own", false, new Lan.Place(at(8, 8, 4, 4), 16).near(far));
        is("a key", true, key.matches("([0-9a-hjkmnp-tv-z]{4}-){7}[0-9a-hjkmnp-tv-z]{4}"));
        is("another key each time", false, key.equals(Lan.newKey()));
        is("a key as somebody types it", digest(key), digest(" " + key.toUpperCase().replace("-", "").replace('0', 'O').replace('1', 'l')));
    }
    static String digest(Object key) { Path f = null; try { f = Files.createTempFile("lan", ".json"); Files.delete(f); Lan l = new Lan(new Store(f.toFile())); l.open((String) key); return l.digest(); } catch (java.io.IOException e) { throw new IllegalStateException(e); } finally { if (f != null) f.toFile().delete(); } }

    /** Asks like a program on another computer: status and text, or -1 when nobody answers. */
    static Object[] ask(java.net.Socket s, String host, String key, String path, String body) {
        try (s) {
            s.setSoTimeout(5000);
            s.getOutputStream().write(Crypto.utf8((body == null ? "GET " : "POST ") + path + " HTTP/1.1\r\nHost: " + host + "\r\n" + (key == null ? "" : "Authorization: Bearer " + key + "\r\n") + "Content-Length: " + (body == null ? 0 : body.length()) + "\r\n\r\n" + (body == null ? "" : body)));
            String t = new String(s.getInputStream().readAllBytes(), StandardCharsets.UTF_8);
            return new Object[] {t.isEmpty() ? -1 : Integer.parseInt(t.split(" ")[1]), t};
        } catch (java.io.IOException e) { return new Object[] {-1, String.valueOf(e)}; }
    }
    static java.net.Socket to(String at) throws java.io.IOException { String[] p = at.split(":"); java.net.Socket s = new java.net.Socket(); s.connect(new java.net.InetSocketAddress(p[0], Integer.parseInt(p[1])), 3000); return s; }
    static int status(String at, String host, String key) { try { return (int) ask(to(at), host, key, "/v1/models", null)[0]; } catch (java.io.IOException e) { return -1; } }
    /** Whether a caller from this computer arrives under its own address. The bridges of containers and virtual devices write another one. */
    static boolean keeps(InetAddress a) {
        try (java.net.ServerSocket d = new java.net.ServerSocket(); java.net.Socket c = new java.net.Socket()) {
            d.bind(new java.net.InetSocketAddress(a, 0)); c.connect(d.getLocalSocketAddress(), 2000);
            try (java.net.Socket p = d.accept()) { return p.getInetAddress().equals(a); }
        } catch (java.io.IOException e) { return false; }
    }
    /** The open door, on the address this computer really has in its network. */
    static void network() throws Exception {
        Lan.Place place = null;
        for (java.net.NetworkInterface n : java.util.Collections.list(java.net.NetworkInterface.getNetworkInterfaces())) if (n.isUp()) for (java.net.InterfaceAddress a : n.getInterfaceAddresses()) if (place == null && Lan.isPrivate(a.getAddress()) && a.getNetworkPrefixLength() >= 8 && a.getNetworkPrefixLength() <= 30 && keeps(a.getAddress())) place = new Lan.Place(a.getAddress(), a.getNetworkPrefixLength());
        if (place == null) { System.out.println("SKIPPED the door to the network: this computer has no private address"); return; }
        // An engine that answers in two halves, the second one when the test says so.
        java.util.concurrent.Semaphore go = new java.util.concurrent.Semaphore(0, true), began = new java.util.concurrent.Semaphore(0);
        java.util.concurrent.atomic.AtomicInteger ended = new java.util.concurrent.atomic.AtomicInteger();
        Chat.Engine engine = () -> new Chat.Line() {
            private final byte[] half = Crypto.utf8("HTTP/1.1 200 OK\r\nConnection: close\r\n\r\nhalf");
            private int part;
            public java.io.InputStream in() { return new java.io.InputStream() {
                public int read() { throw new UnsupportedOperationException(); }
                public int read(byte[] b, int from, int n) { if (part++ == 0) { began.release(); System.arraycopy(half, 0, b, from, half.length); return half.length; } if (part > 2) return -1; go.acquireUninterruptibly(); b[from] = '!'; return 1; }
            }; }
            public java.io.OutputStream out() { return java.io.OutputStream.nullOutputStream(); }
            public void close() { ended.incrementAndGet(); }
        };
        Path f = Files.createTempFile("lan", ".json"); Files.delete(f);
        Lan lan = new Lan(new Store(f.toFile()));
        Model.Found model = new Model.Found("m", null, null, 0, null);
        String key = Lan.newKey(), q = "{\"messages\":[{\"role\":\"user\",\"content\":\"x\"}]}";
        java.util.concurrent.ExecutorService all = java.util.concurrent.Executors.newCachedThreadPool();
        try (Face face = new Face(new Face.Inside() { public Model.Found model() { return model; } public Chat.Engine engine() { return engine; } }, 20_000 + new java.util.Random().nextInt(10_000))) { // below the ports a system gives out by itself
            String own = "127.0.0.1:" + face.port(), at = place.here().getHostAddress() + ":" + face.port();
            is("network, closed from the start", -1, status(at, at, key));
            face.network(place, lan.digest()); is("network, never switched on", -1, status(at, at, key));
            lan.open(key); face.network(place, lan.digest());
            is("network, where", at, face.networkAddress());
            is("network, no key", 401, status(at, at, null));
            is("network, wrong key", 401, status(at, at, Lan.newKey()));
            is("network, a name that points here", 403, status(at, "ai.example:" + face.port(), key));
            is("network, key", 200, status(at, at, key));
            long since = System.nanoTime();
            try (java.net.Socket slow = to(at)) { slow.setSoTimeout(20_000); slow.getOutputStream().write(Crypto.utf8("GET /v1/models HTTP/1.1\r\nHost: ")); is("no key within the time", -1, slow.getInputStream().read()); }
            is("and that is five seconds", true, System.nanoTime() - since < 9_000_000_000L);
            is("own programs need no key", 200, status(own, own, null));
            String card = (String) ask(to(at), at, key, "/.well-known/agent-card.json", null)[1];
            is("the card says where, and that a key is needed", true, card.contains("http://" + at + "/v1/") && card.contains("\"bearer\""));
            is("the key is in no file", false, Files.readString(f).contains(key));

            // Five questions from the network: one at the engine, three wait, the fifth finds no place. Own programs still get in.
            List<java.util.concurrent.Future<Object[]>> asked = new ArrayList<>();
            for (int i = 0; i < 4; i++) { java.net.Socket s = to(at); asked.add(all.submit(() -> ask(s, at, key, "/v1/chat/completions", q))); }
            began.acquire(); Thread.sleep(300);
            is("only one of them at the engine", 0, began.availablePermits());
            is("no fifth place", 503, status(at, at, key));
            is("room for own programs", 200, status(own, own, null));
            var mine = all.submit(() -> ask(to(own), own, null, "/v1/chat/completions", q));
            began.acquire(); while (go.getQueueLength() < 2) Thread.sleep(10); // both wait for their second half, and get it in this order
            go.release(2);
            is("the own question is answered while others wait", true, ((String) mine.get()[1]).endsWith("half!"));

            // Another key ends the old one, also for whoever is inside right now.
            began.acquire();
            String next = Lan.newKey(); lan.open(next); face.network(place, lan.digest());
            is("the old key", 401, status(at, at, key)); is("the new key", 200, status(at, at, next));
            go.release(9);
            int whole = 0; for (var x : asked) if (((String) x.get()[1]).endsWith("half!")) whole++;
            is("answers that came through before the old key ended", 1, whole);

            while (go.availablePermits() > 8) Thread.sleep(10); // the one that was cut off has left the engine
            go.drainPermits(); began.drainPermits();
            var last = all.submit(() -> ask(to(at), at, next, "/v1/chat/completions", q));
            began.acquire();
            int before = ended.get();
            lan.close(); is("closed from the press on", null, lan.digest()); face.network(place, lan.digest());
            is("the engine stops working for the one that was cut off", true, ended.get() > before);
            is("a question is cut off when the door closes", false, ((String) last.get()[1]).endsWith("half!"));
            is("network, closed again", -1, status(at, at, next)); is("where, when closed", null, face.networkAddress());
            is("own programs go on", 200, status(own, own, null));
            is("the disk does not know it yet", true, Json.str(new Store(f.toFile()).read(), "lan") != null);
            lan.settle(); is("closed after a power cut too", null, new Lan(new Store(f.toFile())).digest());
            is("a key that is no longer the one", false, lan.opens(next));
            go.release(9);
        } finally { all.shutdownNow(); f.toFile().delete(); }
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
    static void chat() {
        Map<String, Object> q = Json.object("{\"messages\":[{\"role\":\"user\",\"content\":\"x\"}],\"max_tokens\":9999,\"temperature\":0.5,\"id_slot\":3,\"lora\":[],\"cache_prompt\":true,\"grammar\":\"x\"}");
        is("only known fields reach the engine", "{\"cache_prompt\":false,\"max_tokens\":256,\"messages\":[{\"content\":\"x\",\"role\":\"user\"}],\"temperature\":0.5}", new String(Chat.request(q, 256, false), StandardCharsets.UTF_8));
        refuses("no messages", () -> Chat.request(Json.object("{}"), 256, false));
    }

    /** The disk is held up by another write while "on" waits for it and "off" is pressed after that. */
    static void model() throws Exception {
        Path d = Files.createTempDirectory("awai-4961-model"), f = Files.write(d.resolve("m.gguf"), new byte[] {1, 2, 3}), g = d.resolve("state.json");
        List<Object> all = List.of(Json.of("id", "m", "file", "m.gguf", "bytes", 3L, "sha256", "039058c6f2c0cb492c533b0a4d14ef77cc0f78abccced5287d84a1a2011cfb81"));
        Store store = new Store(g.toFile());
        is("the right model", null, Model.find(all, List.of(d.toFile()), store).problem());
        java.nio.file.attribute.FileTime at = Files.getLastModifiedTime(f);
        try (java.io.RandomAccessFile r = new java.io.RandomAccessFile(f.toFile(), "rw")) { r.write(9); }
        Files.setLastModifiedTime(f, at);
        is("a file that spoiled is not seen from outside", null, Model.find(all, List.of(d.toFile()), store).problem());
        Model.forget(f.toFile(), store);
        is("after a wrong answer it is read again", "wrong-model-file", Model.find(all, List.of(d.toFile()), store).problem());
        Files.delete(f); is("no model", "no-model-file", Model.find(all, List.of(d.toFile()), store).problem());
        Files.delete(g); Files.delete(d);
    }
    static void stops() throws Exception {
        java.io.File f = java.io.File.createTempFile("hataraku", ".json");
        Files.delete(f.toPath());
        Store store = new Store(f);
        Own own = new Own(store);
        java.util.concurrent.CountDownLatch busy = new java.util.concurrent.CountDownLatch(1), free = new java.util.concurrent.CountDownLatch(1);
        Thread disk = new Thread(() -> { try { store.write(s -> { busy.countDown(); try { free.await(); } catch (InterruptedException e) { throw new IllegalStateException(e); } }); } catch (java.io.IOException e) { throw new IllegalStateException(e); } });
        disk.start(); busy.await();
        Thread on = new Thread(() -> { try { own.set(true); } catch (java.io.IOException e) { throw new IllegalStateException(e); } }), off = new Thread(() -> { try { own.set(false); } catch (java.io.IOException e) { throw new IllegalStateException(e); } });
        on.start(); while (on.getState() != Thread.State.BLOCKED) Thread.sleep(1);
        off.start(); while (off.getState() != Thread.State.BLOCKED) Thread.sleep(1);
        is("an off that is pressed while on is written counts at once", true, own.unsettled());
        free.countDown(); disk.join(); on.join(); off.join();
        is("and is the last word", List.of(false, false, "off"), List.of(own.on(), own.unsettled(), String.valueOf(store.read().get("own"))));
        own.set(true); is("on again", true, own.on());
        Files.delete(f.toPath());
    }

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
        lend("agreement taken back", "c_not_lending", "b_not_lending", "look", null, Json.of("run", "stopped"));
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
        lend("the owner has to sign again", "c_waiting", "b_ready", "stop", "p_sign_again", Json.of("signAgain", "wallet"));

        is("own use off", new Show.Part("off", "c_paused", "b_own_off", "start"), page(Json.of("on", false), Json.of(), null).own());
        is("own use on", new Show.Part("good", "c_on", "b_own", "stop"), page(Json.of(), Json.of(), null).own());
        is("own use starts", "c_starting", page(Json.of("engine", null), Json.of(), null).own().chip());
        is("the door is taken", "b_door", page(Json.of("problem", "door-is-taken"), Json.of(), null).own().body());
        for (Object[] x : new Object[][] {{null, Json.of("on", false)}, {null, Json.of("on", false, "problem", "no-network")}, {"b_net", Json.of("on", true, "at", "192.168.1.20:18900")}, {"b_net_none", Json.of("on", true, "problem", "no-network")},
            {"b_net_not_allowed", Json.of("on", true, "problem", "not-allowed")}, {"b_net_taken", Json.of("on", true, "problem", "door-is-taken")}, {"b_net_taken", Json.of("on", true, "at", "192.168.1.20:18900", "problem", "what-nobody-knows")}}) {
            Show.Part n = Show.network(Json.of("network", x[1]));
            is("other computers " + x[1], x[0], n == null ? null : n.body());
        }
        is("other computers, not open yet", "c_starting", Show.network(Json.of("network", Json.of("on", true))).chip());
        Show.Page none = page(Json.of("engine", null), no("no-model-file"), "no-model-file");
        is("no model", List.of("p_no_model", "c_attention", "c_attention"), List.of(none.banners().get(0).title(), none.own().chip(), none.lend().chip()));
        is("a wrong one", "p_wrong_model", page(Json.of(), Json.of(), "wrong-model-file").banners().get(0).title());
        is("nothing on, so nothing is asked for", 0, page(Json.of("on", false), Json.of("run", "new"), "no-model-file").banners().size());
        Show.Page phone = Show.of(Json.of("server", false), 0);
        is("a device with a battery", List.of("p_not_server", true), List.of(phone.banners().get(0).title(), phone.own() == null && phone.lend() == null));
        for (String[] j : new String[][] {{"delivered", "settled", "r_done"}, {"delivered", "null", "r_waiting"}, {"delivered", "refunded", "r_back"}, {"abandoned", "null", "r_back"}, {"taken", "null", "r_working"}}) is("job " + j[0] + " " + j[1], j[2], Show.job(Json.of("status", j[0], "ledger", j[1])));
    }
}

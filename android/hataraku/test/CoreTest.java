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
        chat(); evm();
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
    static void chat() {
        Map<String, Object> q = Json.object("{\"messages\":[{\"role\":\"user\",\"content\":\"x\"}],\"max_tokens\":9999,\"temperature\":0.5,\"id_slot\":3,\"lora\":[],\"cache_prompt\":true,\"grammar\":\"x\"}");
        is("only known fields reach the engine", "{\"cache_prompt\":false,\"max_tokens\":256,\"messages\":[{\"content\":\"x\",\"role\":\"user\"}],\"temperature\":0.5}", new String(Chat.request(q, 256, false), StandardCharsets.UTF_8));
        refuses("no messages", () -> Chat.request(Json.object("{}"), 256, false));
    }
}

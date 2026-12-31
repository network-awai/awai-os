import java.io.BufferedReader;
import java.io.ByteArrayInputStream;
import java.io.ByteArrayOutputStream;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.InterfaceAddress;
import java.net.NetworkInterface;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Base64;
import java.util.Collections;
import network.awai.hataraku.core.*;

/** The door to the network with TLS, for `connect.test.mts`. An engine that says every question back. One command per line, one JSON line back. */
public final class Front {
    private static KeyPair pair() throws Exception { KeyPairGenerator g = KeyPairGenerator.getInstance("EC"); g.initialize(new ECGenParameterSpec("secp256r1")); return g.generateKeyPair(); }
    private static Tls tls(KeyPair p, InetAddress here) throws Exception { return tls(p, here, null); }
    private static Tls tls(KeyPair p, InetAddress here, byte[] before) throws Exception { return new Tls(p.getPublic(), p.getPrivate(), d -> { Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(p.getPrivate()); s.update(d); return s.sign(); }, here, before); }
    private static String pem(String what, byte[] b) { return "-----BEGIN " + what + "-----\n" + Base64.getMimeEncoder(64, new byte[] {'\n'}).encodeToString(b) + "\n-----END " + what + "-----\n"; }
    static final class Line implements Chat.Line {
        private final ByteArrayOutputStream got = new ByteArrayOutputStream();
        private InputStream says;
        public OutputStream out() { return got; }
        public InputStream in() {
            String q = got.toString(StandardCharsets.UTF_8);
            byte[] body = Crypto.utf8(q.startsWith("POST /slots/") ? "{}" : q.substring(q.indexOf("\r\n\r\n") + 4));
            return says != null ? says : (says = new ByteArrayInputStream(Crypto.join(Crypto.utf8("HTTP/1.1 200 OK\r\nContent-Type: application/json\r\nContent-Length: " + body.length + "\r\n\r\n"), body)));
        }
        public void close() { }
    }
    public static void main(String[] a) throws Exception {
        Lan.Place place = null;
        for (NetworkInterface n : Collections.list(NetworkInterface.getNetworkInterfaces())) if (n.isUp()) for (InterfaceAddress i : n.getInterfaceAddresses()) if (place == null && Lan.isPrivate(i.getAddress()) && i.getNetworkPrefixLength() >= 8 && i.getNetworkPrefixLength() <= 30 && CoreTest.keeps(i.getAddress())) place = new Lan.Place(i.getAddress(), i.getNetworkPrefixLength());
        if (place == null) { System.out.println("{\"at\":null}"); return; }
        Path f = Files.createTempFile("front", ".json"); Files.delete(f);
        Lan lan = new Lan(new Store(f.toFile()));
        String key = Lan.newKey();
        lan.open(key, false, lan.pressed());
        Model.Found model = new Model.Found("m", null, null, 0, null);
        KeyPair mine = pair();
        Tls tls = tls(mine, place.here());
        try (Face face = new Face(new Face.Inside() { public Model.Found model() { return model; } public Chat.Engine engine() { return Line::new; } public boolean opens(String digest) { return digest.equals(lan.digest()); } }, 20_000 + new java.util.Random().nextInt(10_000));
             BufferedReader in = new BufferedReader(new InputStreamReader(System.in, StandardCharsets.UTF_8))) {
            face.network(place, lan.way(), tls);
            System.out.println(Json.text(Json.of("at", face.networkAddress(), "key", key, "certificate", pem("CERTIFICATE", tls.certificate().getEncoded()))));
            for (String c; (c = in.readLine()) != null; ) {
                switch (c) {
                    case "another key" -> { key = Lan.newKey(); lan.open(key, false, lan.pressed()); }
                    case "another certificate" -> tls = tls(pair(), place.here());
                    // As after a start of the app: with the certificate of the last time, without it, with that of another address and with that of another key.
                    case "start again" -> { byte[] last = tls(mine, place.here()).certificate().getEncoded(); InetAddress there = InetAddress.getByAddress(new byte[] {(byte) 192, 0, 2, 7}); System.out.println(Json.text(Json.of("last", Crypto.hex(last), "kept", Crypto.hex(tls(mine, place.here(), last).certificate().getEncoded()), "none", Crypto.hex(tls(mine, place.here()).certificate().getEncoded()), "elsewhere", Crypto.hex(tls(mine, there, last).certificate().getEncoded()), "other", Crypto.hex(tls(pair(), place.here(), last).certificate().getEncoded()), "broken", Crypto.hex(tls(mine, place.here(), new byte[] {1, 2}).certificate().getEncoded())))); continue; }
                    case "plain" -> { lan.open(key, true, lan.pressed()); tls = null; }
                    case "somebody else" -> { KeyPair p = pair(); System.out.println(Json.text(Json.of("certificate", pem("CERTIFICATE", tls(p, place.here()).certificate().getEncoded()), "secret", pem("PRIVATE KEY", p.getPrivate().getEncoded())))); continue; }
                    default -> throw new IllegalArgumentException(c);
                }
                face.network(place, lan.way(), tls);
                System.out.println(Json.text(Json.of("at", face.networkAddress(), "key", key)));
            }
        } finally { f.toFile().delete(); }
    }
}

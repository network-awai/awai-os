package network.awai.hataraku.core;

import java.io.ByteArrayInputStream;
import java.io.IOException;
import java.net.InetAddress;
import java.net.Socket;
import java.security.GeneralSecurityException;
import java.security.Principal;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.cert.CertificateFactory;
import java.security.cert.X509Certificate;
import java.util.Arrays;
import javax.crypto.Mac;
import javax.crypto.spec.SecretKeySpec;
import javax.net.ssl.KeyManager;
import javax.net.ssl.SSLContext;
import javax.net.ssl.SSLEngine;
import javax.net.ssl.SSLSocket;
import javax.net.ssl.X509ExtendedKeyManager;

/**
 * The encrypted way from other computers. The machine makes its certificate itself, so nobody can know it beforehand. What
 * makes it trustworthy is the key the owner reads on the screen: whoever has it asks the machine for a proof
 * ({@link #proof}) before they send anything. Another machine that took the address cannot give that proof, and one that
 * passes the question on to the real machine gets a proof for a certificate it does not have. Nobody has to compare a
 * fingerprint, and the keys that were given out stay (AWAI-5011).
 */
public final class Tls {
    /** Where a caller asks for the proof. It is the one question the door answers without the key. */
    static final String PROOF = "/v1/proof?challenge=";
    private final SSLContext context;
    private final X509Certificate certificate;

    /** Signs with SHA-256 and ECDSA. The key itself stays where it is, in the key store of Android. */
    public interface Signer { byte[] sign(byte[] data) throws GeneralSecurityException; }

    /**
     * @param secret an EC key on the curve P-256, which only the TLS of the system uses
     * @param before the certificate of the last time, or null. It stays when it is for this key and this address: a program that
     *     keeps it in a file takes no other one, and every signature is different.
     */
    public Tls(PublicKey open, PrivateKey secret, Signer signer, InetAddress here, byte[] before) throws GeneralSecurityException {
        X509Certificate old = before == null ? null : fits(before, open, here);
        certificate = old != null ? old : certificate(open, signer, here);
        X509Certificate[] chain = {certificate};
        context = SSLContext.getInstance("TLS");
        context.init(new KeyManager[] {new X509ExtendedKeyManager() {
            @Override public String[] getClientAliases(String type, Principal[] by) { return null; }
            @Override public String chooseClientAlias(String[] types, Principal[] by, Socket s) { return null; }
            @Override public String[] getServerAliases(String type, Principal[] by) { return type.startsWith("EC") ? new String[] {"machine"} : null; }
            @Override public String chooseServerAlias(String type, Principal[] by, Socket s) { return type.startsWith("EC") ? "machine" : null; }
            @Override public String chooseEngineServerAlias(String type, Principal[] by, SSLEngine e) { return chooseServerAlias(type, by, null); }
            @Override public X509Certificate[] getCertificateChain(String alias) { return chain.clone(); }
            @Override public PrivateKey getPrivateKey(String alias) { return secret; }
        }}, null, null);
    }
    private static X509Certificate fits(byte[] before, PublicKey open, InetAddress here) {
        try {
            X509Certificate c = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(before));
            c.verify(open);
            return Arrays.equals(c.getPublicKey().getEncoded(), open.getEncoded()) && c.getSubjectAlternativeNames() != null && c.getSubjectAlternativeNames().stream().anyMatch(n -> here.getHostAddress().equals(n.get(1))) ? c : null;
        } catch (GeneralSecurityException | RuntimeException e) { return null; }
    }
    /** Speaks TLS on a line that is there. The handshake comes with the first word that is read. */
    SSLSocket on(Socket s) throws IOException {
        SSLSocket t = (SSLSocket) context.getSocketFactory().createSocket(s, null, s.getPort(), true);
        t.setUseClientMode(false);
        // 1.2 is there for programs that use the TLS of an older Windows.
        t.setEnabledProtocols(new String[] {"TLSv1.3", "TLSv1.2"});
        return t;
    }
    public X509Certificate certificate() { return certificate; }

    /**
     * Shows that this certificate belongs to the machine that knows the key. It says nothing about the key: that has 160
     * random bits, so nobody finds it by trying.
     *
     * @param digest that of the key, as {@link Lan#digest} gives it; @param challenge 64 hex letters the caller made up
     */
    String proof(String digest, String challenge) {
        try {
            Mac m = Mac.getInstance("HmacSHA256");
            m.init(new SecretKeySpec(Crypto.unhex(digest), "HmacSHA256"));
            return Crypto.hex(m.doFinal(Crypto.utf8("awai-hataraku-certificate-v1\n" + challenge + "\n" + Crypto.sha256Hex(certificate.getPublicKey().getEncoded()))));
        } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
    /** What the caller made up, or null when the path is not that question. */
    static String challenge(Http.Head h) {
        if (!h.method().equals("GET") || !h.path().startsWith(PROOF)) return null;
        String c = h.path().substring(PROOF.length());
        return c.matches("[0-9a-f]{64}") ? c : null;
    }

    // ---------------------------------------------------------------- the certificate (RFC 5280), signed by itself

    private static byte[] der(int tag, byte[]... parts) {
        byte[] in = Crypto.join(parts);
        byte[] n = in.length < 128 ? new byte[] {(byte) in.length} : in.length < 256 ? new byte[] {(byte) 0x81, (byte) in.length} : new byte[] {(byte) 0x82, (byte) (in.length >> 8), (byte) in.length};
        return Crypto.join(new byte[] {(byte) tag}, n, in);
    }
    private static byte[] hex(String s) { return Crypto.unhex(s); }
    private static byte[] extension(String id, boolean critical, byte[] value) { return der(0x30, der(6, hex(id)), critical ? hex("0101ff") : new byte[0], der(4, value)); }
    /**
     * For one address, because programs that check a certificate by themselves look for it there. It names no person and no
     * company. The dates are fixed: a computer whose clock is wrong must not make one that is not valid.
     */
    private static X509Certificate certificate(PublicKey open, Signer signer, InetAddress here) throws GeneralSecurityException {
        byte[] spki = open.getEncoded(), id = Arrays.copyOf(Crypto.sha256(spki), 20), number = Arrays.copyOf(Crypto.sha256(Crypto.join(spki, here.getAddress())), 16);
        number[0] = (byte) (number[0] & 0x7f | 0x40);
        byte[] how = der(0x30, der(6, hex("2a8648ce3d040302"))), name = der(0x30, der(0x31, der(0x30, der(6, hex("550403")), der(0x0c, Crypto.utf8("Hataraku")))));
        byte[] body = der(0x30, der(0xa0, der(2, new byte[] {2})), der(2, number), how, name, der(0x30, der(0x17, Crypto.utf8("260101000000Z")), der(0x17, Crypto.utf8("491231235959Z"))), name, spki,
            der(0xa3, der(0x30,
                extension("551d13", true, der(0x30)),                                                     // speaks for nobody else
                extension("551d0f", true, der(3, new byte[] {7, (byte) 0x80})),                           // signs handshakes only
                extension("551d25", false, der(0x30, der(6, hex("2b06010505070301")))),                   // as a server
                extension("551d0e", false, der(4, id)), extension("551d23", false, der(0x30, der(0x80, id))),
                extension("551d11", false, der(0x30, der(0x87, here.getAddress()))))));
        X509Certificate c = (X509Certificate) CertificateFactory.getInstance("X.509").generateCertificate(new ByteArrayInputStream(der(0x30, body, how, der(3, new byte[1], signer.sign(body)))));
        c.verify(open);
        return c;
    }
}

import java.io.BufferedReader;
import java.io.InputStream;
import java.io.InputStreamReader;
import java.io.OutputStream;
import java.net.StandardProtocolFamily;
import java.net.UnixDomainSocketAddress;
import java.nio.channels.Channels;
import java.nio.channels.SocketChannel;
import java.nio.file.Files;
import java.nio.file.Path;
import java.security.InvalidKeyException;
import java.security.Key;
import java.security.KeyStore;
import java.security.KeyStoreSpi;
import java.security.MessageDigest;
import java.security.PrivateKey;
import java.security.Provider;
import java.security.PublicKey;
import java.security.SignatureException;
import java.security.SignatureSpi;
import java.security.cert.Certificate;
import java.security.cert.CertificateFactory;
import java.util.Collections;
import java.util.Date;
import java.util.Enumeration;
import java.util.HexFormat;
import java.util.regex.Matcher;
import java.util.regex.Pattern;

/**
 * The key store and RSA signatures of signapk during a signing session (AWAI-4885). A key here is only the name of a role.
 * To sign, it sends the digest to the socket of AWAI_SIGN_SOCKET, as remote_signer.py does; the key stays on the owner's Mac.
 */
public final class AwaiRemote extends Provider {
    public AwaiRemote() {
        super("AwaiRemote", "1.0", "RSA signatures from the signing agent");
        put("KeyStore.AWAI", Store.class.getName());
        for (String digest : new String[] {"SHA256", "SHA512"}) {
            put("Signature." + digest + "withRSA", (digest.equals("SHA256") ? Sha256.class : Sha512.class).getName());
            put("Signature." + digest + "withRSA SupportedKeyClasses", RoleKey.class.getName());
        }
    }

    public record RoleKey(String role) implements PrivateKey {
        @Override public String getAlgorithm() { return "RSA"; }
        @Override public String getFormat() { return null; }
        @Override public byte[] getEncoded() { return null; }
    }

    public static final class Store extends KeyStoreSpi {
        /** signapk names the key file it would read, NAME.pk8; the certificate next to it is NAME.x509.pem and NAME is the role. */
        @Override public KeyStore.Entry engineGetEntry(String alias, KeyStore.ProtectionParameter protection) {
            String base = alias.endsWith(".pk8") ? alias.substring(0, alias.length() - 4) : alias;
            try (InputStream in = Files.newInputStream(Path.of(base + ".x509.pem"))) {
                Certificate certificate = CertificateFactory.getInstance("X.509").generateCertificate(in);
                return new KeyStore.PrivateKeyEntry(new RoleKey(Path.of(base).getFileName().toString()), new Certificate[] {certificate});
            } catch (java.io.IOException | java.security.cert.CertificateException e) {
                throw new IllegalStateException("no certificate for " + alias, e);
            }
        }
        @Override public Key engineGetKey(String alias, char[] password) { throw new UnsupportedOperationException(); }
        @Override public boolean engineContainsAlias(String alias) { return true; }
        @Override public boolean engineIsKeyEntry(String alias) { return true; }
        @Override public void engineLoad(InputStream in, char[] password) {}
        @Override public Certificate[] engineGetCertificateChain(String alias) { return null; }
        @Override public Certificate engineGetCertificate(String alias) { return null; }
        @Override public Date engineGetCreationDate(String alias) { return null; }
        @Override public Enumeration<String> engineAliases() { return Collections.emptyEnumeration(); }
        @Override public int engineSize() { return 0; }
        @Override public boolean engineIsCertificateEntry(String alias) { return false; }
        @Override public String engineGetCertificateAlias(Certificate certificate) { return null; }
        @Override public void engineSetKeyEntry(String a, Key k, char[] p, Certificate[] c) { throw new UnsupportedOperationException(); }
        @Override public void engineSetKeyEntry(String a, byte[] k, Certificate[] c) { throw new UnsupportedOperationException(); }
        @Override public void engineSetCertificateEntry(String a, Certificate c) { throw new UnsupportedOperationException(); }
        @Override public void engineDeleteEntry(String alias) { throw new UnsupportedOperationException(); }
        @Override public void engineStore(OutputStream out, char[] password) { throw new UnsupportedOperationException(); }
    }

    public abstract static class Remote extends SignatureSpi {
        private final String name;
        private final MessageDigest digest;
        private String role;

        Remote(String name, String algorithm) {
            this.name = name;
            try {
                digest = MessageDigest.getInstance(algorithm);
            } catch (java.security.NoSuchAlgorithmException e) {
                throw new IllegalStateException(e);
            }
        }

        @Override protected void engineInitSign(PrivateKey key) throws InvalidKeyException {
            if (!(key instanceof RoleKey r)) throw new InvalidKeyException("not a key of the signing agent");
            role = r.role();
            digest.reset();
        }
        @Override protected void engineInitVerify(PublicKey key) throws InvalidKeyException { throw new InvalidKeyException("signs only"); }
        @Override protected void engineUpdate(byte b) { digest.update(b); }
        @Override protected void engineUpdate(byte[] b, int off, int len) { digest.update(b, off, len); }
        @Override protected boolean engineVerify(byte[] signature) { throw new UnsupportedOperationException(); }
        @Override protected void engineSetParameter(String p, Object v) { throw new UnsupportedOperationException(); }
        @Override protected Object engineGetParameter(String p) { throw new UnsupportedOperationException(); }

        @Override protected byte[] engineSign() throws SignatureException {
            if (!role.matches("[A-Za-z0-9._-]+")) throw new SignatureException("invalid role name");
            String request = "{\"role\":\"" + role + "\",\"digest\":\"" + name + "\",\"value\":\"" + HexFormat.of().formatHex(digest.digest()) + "\"}\n";
            String wait = System.getenv("AWAI_SIGN_WAIT");
            long deadline = System.currentTimeMillis() + 1000L * Integer.parseInt(wait == null ? "1800" : wait);
            while (true) {
                String line = null;
                try (SocketChannel peer = SocketChannel.open(StandardProtocolFamily.UNIX)) {
                    peer.connect(UnixDomainSocketAddress.of(System.getenv("AWAI_SIGN_SOCKET")));
                    peer.write(java.nio.ByteBuffer.wrap(request.getBytes(java.nio.charset.StandardCharsets.UTF_8)));
                    line = new BufferedReader(new InputStreamReader(Channels.newInputStream(peer))).readLine();
                } catch (java.io.IOException e) {
                    // The connection to the Mac is down: ask again until the deadline.
                }
                if (line != null) {
                    Matcher m = Pattern.compile("\"signature\": ?\"([0-9a-f]+)\"").matcher(line);
                    if (m.find()) return HexFormat.of().parseHex(m.group(1));
                    throw new SignatureException("the signing agent refused " + role + ": " + line);
                }
                if (System.currentTimeMillis() > deadline) throw new SignatureException("the signing agent is not connected");
                try {
                    Thread.sleep(2000);
                } catch (InterruptedException e) {
                    throw new SignatureException(e);
                }
            }
        }
    }

    public static final class Sha256 extends Remote { public Sha256() { super("sha256", "SHA-256"); } }
    public static final class Sha512 extends Remote { public Sha512() { super("sha512", "SHA-512"); } }
}

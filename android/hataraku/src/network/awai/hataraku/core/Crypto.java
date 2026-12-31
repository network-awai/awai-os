package network.awai.hataraku.core;

import java.math.BigInteger;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.Signature;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.Base64;
import java.util.regex.Pattern;

/** Digests, did:key names and signature checks, byte for byte as `economy-units.mts` and `contribution-floor.mts` do them. */
public final class Crypto {
    private Crypto() {}
    private static final String B58 = "123456789ABCDEFGHJKLMNPQRSTUVWXYZabcdefghijkmnopqrstuvwxyz";
    private static final Pattern DID = Pattern.compile("did:key:z[1-9A-HJ-NP-Za-km-z]{40,60}");
    private static final Pattern SIG = Pattern.compile("[A-Za-z0-9_-]{86}");
    /** SubjectPublicKeyInfo of an Ed25519 key without its last 32 bytes, the key. */
    private static final byte[] ED25519_SPKI = unhex("302a300506032b6570032100"), P256_SPKI = unhex("3059301306072a8648ce3d020106082a8648ce3d030107034200");

    public static byte[] utf8(String s) { return s.getBytes(StandardCharsets.UTF_8); }
    public static byte[] sha256(byte[] b) {
        try { return MessageDigest.getInstance("SHA-256").digest(b); } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
    public static String sha256Hex(byte[] b) { return hex(sha256(b)); }
    public static String sha256Hex(String s) { return sha256Hex(utf8(s)); }
    public static String hex(byte[] b) {
        StringBuilder s = new StringBuilder(b.length * 2);
        for (byte x : b) s.append(Character.forDigit((x >> 4) & 15, 16)).append(Character.forDigit(x & 15, 16));
        return s.toString();
    }
    public static byte[] unhex(String s) {
        if (!s.matches("([0-9a-f]{2})*")) throw new IllegalArgumentException("not-hex");
        byte[] b = new byte[s.length() / 2];
        for (int i = 0; i < b.length; i++) b[i] = (byte) Integer.parseInt(s.substring(2 * i, 2 * i + 2), 16);
        return b;
    }
    private static final java.security.SecureRandom RANDOM = new java.security.SecureRandom();
    /** That many random bytes, as hex. */
    public static String random(int bytes) { byte[] b = new byte[bytes]; RANDOM.nextBytes(b); return hex(b); }
    public static String b64u(byte[] b) { return Base64.getUrlEncoder().withoutPadding().encodeToString(b); }
    public static byte[] unb64u(String s) { return Base64.getUrlDecoder().decode(s); }
    public static byte[] join(byte[]... parts) {
        int n = 0;
        for (byte[] p : parts) n += p.length;
        byte[] out = new byte[n];
        n = 0;
        for (byte[] p : parts) { System.arraycopy(p, 0, out, n, p.length); n += p.length; }
        return out;
    }

    public static String didOf(byte[] ed25519) {
        if (ed25519.length != 32) throw new IllegalArgumentException("not-an-ed25519-key");
        BigInteger n = new BigInteger(1, join(new byte[] {(byte) 0xed, 1}, ed25519)), base = BigInteger.valueOf(58);
        StringBuilder s = new StringBuilder();
        for (; n.signum() > 0; n = n.divide(base)) s.append(B58.charAt(n.mod(base).intValue()));
        return "did:key:z" + s.reverse();
    }
    /** The 32 bytes of the key, or null when the name is not a did:key of an Ed25519 key. */
    public static byte[] keyOf(String did) {
        if (did == null || !DID.matcher(did).matches()) return null;
        BigInteger n = BigInteger.ZERO, base = BigInteger.valueOf(58);
        for (char c : did.substring(9).toCharArray()) n = n.multiply(base).add(BigInteger.valueOf(B58.indexOf(c)));
        byte[] b = n.toByteArray();
        if (b.length == 35 && b[0] == 0) b = Arrays.copyOfRange(b, 1, 35);
        return b.length == 34 && b[0] == (byte) 0xed && b[1] == 1 ? Arrays.copyOfRange(b, 2, 34) : null;
    }
    public static byte[] ed25519Raw(PublicKey k) {
        byte[] e = k.getEncoded();
        return Arrays.copyOfRange(e, e.length - 32, e.length);
    }
    public static boolean signedBy(String did, byte[] payload, String sig) {
        byte[] raw = keyOf(did);
        if (raw == null || sig == null || !SIG.matcher(sig).matches()) return false;
        try {
            Signature v = Signature.getInstance("Ed25519");
            v.initVerify(KeyFactory.getInstance("Ed25519").generatePublic(new X509EncodedKeySpec(join(ED25519_SPKI, raw))));
            v.update(payload);
            return v.verify(unb64u(sig));
        } catch (GeneralSecurityException | RuntimeException e) { return false; }
    }
    /** A P-256 signature in DER over SHA-256, by the raw point `04 || x || y`. */
    public static boolean p256Signed(byte[] point, byte[] payload, byte[] der) {
        if (point.length != 65 || point[0] != 4) return false;
        try {
            Signature v = Signature.getInstance("SHA256withECDSA");
            v.initVerify(KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(join(P256_SPKI, point))));
            v.update(payload);
            return v.verify(der);
        } catch (GeneralSecurityException | RuntimeException e) { return false; }
    }
    public static boolean same(String a, String b) { return a != null && b != null && MessageDigest.isEqual(utf8(a), utf8(b)); }
}

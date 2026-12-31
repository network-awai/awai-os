package network.awai.hataraku.core;

import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.PrivateKey;
import java.security.PublicKey;
import java.security.spec.PKCS8EncodedKeySpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.IvParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * HPKE base mode (RFC 9180) with DHKEM(X25519, HKDF-SHA256), HKDF-SHA256 and ChaCha20-Poly1305: the seal of ADR 0051 D3, the
 * same as `dapps/sanka/host/sanka/hpke.cljs`. One message per context. Checked against the vector of RFC 9180 A.2.1.
 */
public final class Hpke {
    private Hpke() {}
    private static final byte[] KEM = {'K', 'E', 'M', 0, 0x20}, SUITE = {'H', 'P', 'K', 'E', 0, 0x20, 0, 1, 0, 3}, NONE = new byte[0];
    private static final byte[] SPKI = Crypto.unhex("302a300506032b656e032100"), PKCS8 = Crypto.unhex("302e020100300506032b656e04220420");

    /** Raw 32-byte keys. */
    public record Pair(byte[] secret, byte[] open) {}
    public static Pair generate() {
        try {
            KeyPair k = KeyPairGenerator.getInstance("XDH").generateKeyPair();
            byte[] s = k.getPrivate().getEncoded(), p = k.getPublic().getEncoded();
            return new Pair(Arrays.copyOfRange(s, s.length - 32, s.length), Arrays.copyOfRange(p, p.length - 32, p.length));
        } catch (GeneralSecurityException first) {
            // The JDK names the generator by its curve.
            try {
                KeyPair k = KeyPairGenerator.getInstance("X25519").generateKeyPair();
                byte[] s = k.getPrivate().getEncoded(), p = k.getPublic().getEncoded();
                return new Pair(Arrays.copyOfRange(s, s.length - 32, s.length), Arrays.copyOfRange(p, p.length - 32, p.length));
            } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
        }
    }

    /** The encapsulated key followed by the ciphertext. */
    public static byte[] seal(byte[] recipient, byte[] info, byte[] plain) { return seal(generate(), recipient, info, plain); }
    static byte[] seal(Pair ephemeral, byte[] recipient, byte[] info, byte[] plain) {
        try {
            byte[] shared = shared(dh(ephemeral.secret(), recipient), ephemeral.open(), recipient);
            return Crypto.join(ephemeral.open(), aead(Cipher.ENCRYPT_MODE, shared, info, plain));
        } catch (GeneralSecurityException e) { throw new IllegalStateException(e); }
    }
    /** The text, or null when the message does not open with this key and this info. */
    public static byte[] open(Pair own, byte[] info, byte[] message) {
        if (message.length < 48) return null;
        try {
            byte[] enc = Arrays.copyOf(message, 32);
            return aead(Cipher.DECRYPT_MODE, shared(dh(own.secret(), enc), enc, own.open()), info, Arrays.copyOfRange(message, 32, message.length));
        } catch (GeneralSecurityException | RuntimeException e) { return null; }
    }

    private static byte[] dh(byte[] secret, byte[] open) throws GeneralSecurityException {
        KeyFactory f = KeyFactory.getInstance("XDH");
        PrivateKey s = f.generatePrivate(new PKCS8EncodedKeySpec(Crypto.join(PKCS8, secret)));
        PublicKey p = f.generatePublic(new X509EncodedKeySpec(Crypto.join(SPKI, open)));
        KeyAgreement a = KeyAgreement.getInstance("XDH");
        a.init(s);
        a.doPhase(p, true);
        byte[] out = a.generateSecret();
        if (Arrays.equals(out, new byte[32])) throw new GeneralSecurityException("all-zero shared secret");
        return out;
    }
    private static byte[] hmac(byte[] key, byte[]... data) throws GeneralSecurityException {
        Mac m = Mac.getInstance("HmacSHA256");
        m.init(new SecretKeySpec(key.length == 0 ? new byte[32] : key, "HmacSHA256"));
        for (byte[] d : data) m.update(d);
        return m.doFinal();
    }
    private static byte[] extract(byte[] suite, byte[] salt, String label, byte[] ikm) throws GeneralSecurityException {
        return hmac(salt, Crypto.utf8("HPKE-v1"), suite, Crypto.utf8(label), ikm);
    }
    private static byte[] expand(byte[] suite, byte[] prk, String label, byte[] info, int length) throws GeneralSecurityException {
        // One block of SHA-256 is enough: no output here is longer than 32 bytes.
        return Arrays.copyOf(hmac(prk, new byte[] {(byte) (length >> 8), (byte) length}, Crypto.utf8("HPKE-v1"), suite, Crypto.utf8(label), info, new byte[] {1}), length);
    }
    private static byte[] shared(byte[] dh, byte[] enc, byte[] recipient) throws GeneralSecurityException {
        return expand(KEM, extract(KEM, NONE, "eae_prk", dh), "shared_secret", Crypto.join(enc, recipient), 32);
    }
    private static byte[] aead(int mode, byte[] shared, byte[] info, byte[] data) throws GeneralSecurityException {
        byte[] context = Crypto.join(new byte[] {0}, extract(SUITE, NONE, "psk_id_hash", NONE), extract(SUITE, NONE, "info_hash", info));
        byte[] secret = extract(SUITE, shared, "secret", NONE);
        Cipher c = Cipher.getInstance("ChaCha20-Poly1305");
        c.init(mode, new SecretKeySpec(expand(SUITE, secret, "key", context, 32), "ChaCha20"), new IvParameterSpec(expand(SUITE, secret, "base_nonce", context, 12)));
        return c.doFinal(data);
    }
}

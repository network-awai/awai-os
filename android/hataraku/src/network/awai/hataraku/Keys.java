package network.awai.hataraku;

import android.content.Context;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import java.io.File;
import java.io.IOException;
import java.net.InetAddress;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.cert.Certificate;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.Map;
import network.awai.hataraku.core.Consent;
import network.awai.hataraku.core.Crypto;
import network.awai.hataraku.core.Evm;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Records;
import network.awai.hataraku.core.Store;
import network.awai.hataraku.core.Tls;

/**
 * Four keys that are never the same. The machine's key signs quotes and receipts by itself. The owner's key signs what only
 * the owner may decide, and the key store lets it work only within {@link #PRESENT_SEC} after the screen lock was opened.
 * The wallet gets what was earned. The fourth is for the encrypted way from other computers. All but the wallet never leave the key store.
 */
final class Keys {
    private Keys() {}
    private static final String STORE = "AndroidKeyStore", MACHINE = "machine", OWNER = "owner", LINE = "line";
    static final int PRESENT_SEC = 30;

    private static KeyStore store() throws GeneralSecurityException {
        KeyStore k = KeyStore.getInstance(STORE);
        try { k.load(null); } catch (IOException e) { throw new GeneralSecurityException(e); }
        return k;
    }
    private static PrivateKey make(String alias, KeyGenParameterSpec spec) throws GeneralSecurityException {
        KeyPairGenerator g = KeyPairGenerator.getInstance(KeyProperties.KEY_ALGORITHM_EC, STORE);
        g.initialize(spec);
        return g.generateKeyPair().getPrivate();
    }

    /** Works before anybody has opened the screen lock, so the machine can go on by itself after a power cut. */
    static Records.Signer machine() throws GeneralSecurityException {
        if (!store().containsAlias(MACHINE)) make(MACHINE, new KeyGenParameterSpec.Builder(MACHINE, KeyProperties.PURPOSE_SIGN).setAlgorithmParameterSpec(new ECGenParameterSpec("ed25519")).setDigests(KeyProperties.DIGEST_NONE).build());
        KeyStore k = store();
        PrivateKey key = (PrivateKey) k.getKey(MACHINE, null);
        Certificate c = k.getCertificate(MACHINE);
        if (key == null || c == null) throw new GeneralSecurityException("no-machine-key");
        return new Ed(Crypto.didOf(Crypto.ed25519Raw(c.getPublicKey())), key);
    }
    private record Ed(String did, PrivateKey key) implements Records.Signer {
        @Override public String sign(byte[] payload) {
            try { Signature s = Signature.getInstance("Ed25519"); s.initSign(key); s.update(payload); return Crypto.b64u(s.sign()); }
            catch (GeneralSecurityException e) { throw new IllegalStateException("machine-key-does-not-sign", e); }
        }
    }

    /**
     * Throws UserNotAuthenticatedException on signing when the lock was not opened just now. That is what makes "present and
     * verified" in {@link Consent#passkey} true.
     *
     * @param first only for a machine that has no owner yet: makes the key. When the key of an owner is gone, because the
     *     screen lock was removed, a new one would be another owner, so none is made.
     */
    static Consent.OwnerKey owner(boolean first) throws GeneralSecurityException {
        if (first) make(OWNER, new KeyGenParameterSpec.Builder(OWNER, KeyProperties.PURPOSE_SIGN).setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256)
            .setUserAuthenticationRequired(true).setUserAuthenticationParameters(PRESENT_SEC, KeyProperties.AUTH_DEVICE_CREDENTIAL | KeyProperties.AUTH_BIOMETRIC_STRONG).build());
        else if (!store().containsAlias(OWNER)) throw new GeneralSecurityException("no-owner-key");
        KeyStore k = store();
        PrivateKey key = (PrivateKey) k.getKey(OWNER, null);
        byte[] spki = k.getCertificate(OWNER).getPublicKey().getEncoded(), point = Arrays.copyOfRange(spki, spki.length - 65, spki.length);
        return new Consent.OwnerKey() {
            @Override public byte[] point() { return point; }
            @Override public byte[] sign(byte[] data) throws GeneralSecurityException { Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(key); s.update(data); return s.sign(); }
        };
    }

    /** Works before anybody has opened the screen lock, like that of the machine: other computers go on after a power cut. The TLS of Android makes the digest itself. */
    static Tls line(InetAddress here, byte[] before) throws GeneralSecurityException {
        if (!store().containsAlias(LINE)) make(LINE, new KeyGenParameterSpec.Builder(LINE, KeyProperties.PURPOSE_SIGN).setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_NONE, KeyProperties.DIGEST_SHA256).build());
        KeyStore k = store();
        PrivateKey key = (PrivateKey) k.getKey(LINE, null);
        Certificate c = k.getCertificate(LINE);
        if (key == null || c == null) throw new GeneralSecurityException("no-key-for-the-line");
        return new Tls(c.getPublicKey(), key, data -> { Signature s = Signature.getInstance("SHA256withECDSA"); s.initSign(key); s.update(data); return s.sign(); }, here, before);
    }

    record Wallet(Records.Signer payee, String address) {
        Map<String, Object> json() { return Json.of("payeeDid", payee.did(), "address", address); }
    }
    /**
     * A wallet for the test ledger only. It lies in the storage that opens with the screen lock, not in a key store: Android
     * has no key store for the curve of Ethereum. Nothing with a value may ever go to its address.
     *
     * @param address of the wallet to go on with. Null, or one that is not here, makes a new one; no old one is ever removed.
     */
    static Wallet testWallet(Context credentialStorage, String address) throws GeneralSecurityException, IOException {
        Store file = new Store(new File(credentialStorage.getFilesDir(), "test-wallets.json"));
        Map<String, Object> w = address == null ? null : Json.map(file.read().get(address));
        if (w == null) {
            java.security.KeyPair p = KeyPairGenerator.getInstance("Ed25519").generateKeyPair();
            byte[] evm = Evm.secret();
            address = Evm.address(evm);
            String at = address;
            Map<String, Object> made = w = Json.of("evm", Crypto.hex(evm), "payee", Crypto.b64u(p.getPrivate().getEncoded()), "payeeDid", Crypto.didOf(Crypto.ed25519Raw(p.getPublic())));
            file.write(s -> s.put(at, made));
        }
        PrivateKey payee = java.security.KeyFactory.getInstance("Ed25519").generatePrivate(new java.security.spec.PKCS8EncodedKeySpec(Crypto.unb64u(Json.str(w, "payee"))));
        return new Wallet(new Ed(Json.str(w, "payeeDid"), payee), address);
    }
}

package network.awai.home;

import java.io.ByteArrayOutputStream;
import java.io.Closeable;
import java.io.DataOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.net.Socket;
import java.net.SocketTimeoutException;
import java.nio.ByteBuffer;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyFactory;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.MessageDigest;
import java.security.PublicKey;
import java.security.SecureRandom;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.security.spec.X509EncodedKeySpec;
import java.util.Arrays;
import java.util.HashSet;
import java.util.Locale;
import java.util.Set;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.FutureTask;
import javax.crypto.Cipher;
import javax.crypto.KeyAgreement;
import javax.crypto.Mac;
import javax.crypto.spec.GCMParameterSpec;
import javax.crypto.spec.SecretKeySpec;

/**
 * One pairing between two devices over a socket that is not trusted (AWAI-4342).
 *
 * <pre>
 * browser  -> token it saw, hash of (its one-time key and nonce)
 * shower   -> its one-time key and nonce
 * browser  -> its one-time key and nonce            both compute the 6 digits; two people compare them
 * both     -> "yes", proven with the shared secret   nothing else is sent before both said yes
 * both     -> device key and signature, encrypted
 * both     -> "stored", encrypted
 * one      -> one message, encrypted; the other answers "took"
 * </pre>
 *
 * The hash comes first so that nobody in the middle can try keys until the six digits agree. A refusal, a wrong
 * code or a timeout closes the socket and sends nothing.
 */
final class PairSession implements Closeable {
    static final long MAX_MS = 120_000; // owner decision 2026-11-17
    static final int MAX_MESSAGE = 60_000;
    private static final int MAX_FRAME = 1024, RANDOM = 16;
    private static final byte[] NAME = bytes("awai-nearby-pair-v1");

    enum Refusal { NOT_APPROVED, EXPIRED, TOKEN, NONCE_REPLAYED, KEY_CHANGED, SIGNATURE, MALFORMED, PEER_LEFT }

    static final class Refused extends Exception {
        final Refusal why;
        Refused(Refusal why) { super(why.name()); this.why = why; }
    }

    /** The device key. It never leaves its store; only its public part and signatures do. */
    interface Identity {
        byte[] publicKey();
        byte[] sign(byte[] message) throws GeneralSecurityException;
    }

    interface Clock { long now(); }

    /** The random value one device shows on the network. It opens one session, within two minutes. */
    static final class Token {
        final byte[] value = random();
        final long openedAt;
        private boolean used;
        Token(Clock clock) { openedAt = clock.now(); }
        private synchronized void use(byte[] seen, long now) throws Refused {
            if (used || !MessageDigest.isEqual(value, seen)) throw new Refused(Refusal.TOKEN);
            used = true;
            if (now < openedAt || now - openedAt >= MAX_MS) throw new Refused(Refusal.EXPIRED);
        }
    }

    /** Nonces of peers this process has seen. */
    static final class Nonces {
        private final Set<ByteBuffer> seen = new HashSet<>();
        private synchronized void use(byte[] nonce) throws Refused {
            if (!seen.add(ByteBuffer.wrap(nonce.clone()))) throw new Refused(Refusal.NONCE_REPLAYED);
        }
    }

    private final Socket socket;
    private final Identity identity;
    private final Nonces nonces;
    private final Clock clock;
    private final Token shown; // null on the device that browsed
    private final byte[] seen;
    private long deadline;
    private boolean paired, used;
    private byte[] transcript, secret;
    private final FutureTask<byte[]> peerYes = new FutureTask<>(() -> receive(32));

    private PairSession(Socket socket, Identity identity, Nonces nonces, Clock clock, Token shown, byte[] seen) {
        this.socket = socket;
        this.identity = identity;
        this.nonces = nonces;
        this.clock = clock;
        this.shown = shown;
        this.seen = seen;
        deadline = (shown == null ? clock.now() : shown.openedAt) + MAX_MS;
    }

    static PairSession show(Socket socket, Identity identity, Nonces nonces, Clock clock, Token token) {
        return new PairSession(socket, identity, nonces, clock, token, null);
    }

    static PairSession browse(Socket socket, Identity identity, Nonces nonces, Clock clock, byte[] seenToken) {
        return new PairSession(socket, identity, nonces, clock, null, seenToken.clone());
    }

    /** Exchanges one-time keys. Returns the six digits for the person to compare. */
    String code() throws Refused {
        return guarded(() -> {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC");
            generator.initialize(new ECGenParameterSpec("secp256r1"));
            KeyPair mine = generator.generateKeyPair();
            byte[] key = mine.getPublic().getEncoded(), nonce = random(), peerKey, peerNonce, hello;
            if (shown == null) {
                hello = join(seen, sha256(NAME, key, nonce));
                send(hello);
                byte[] answer = receive(key.length + RANDOM);
                peerKey = Arrays.copyOf(answer, key.length);
                peerNonce = Arrays.copyOfRange(answer, key.length, answer.length);
                nonces.use(peerNonce);
                send(join(key, nonce));
            } else {
                hello = receive(RANDOM + 32);
                shown.use(Arrays.copyOf(hello, RANDOM), clock.now());
                send(join(key, nonce));
                byte[] opened = receive(key.length + RANDOM);
                peerKey = Arrays.copyOf(opened, key.length);
                peerNonce = Arrays.copyOfRange(opened, key.length, opened.length);
                if (!MessageDigest.isEqual(Arrays.copyOfRange(hello, RANDOM, hello.length), sha256(NAME, peerKey, peerNonce)))
                    throw new Refused(Refusal.KEY_CHANGED);
                nonces.use(peerNonce);
            }
            KeyAgreement agreement = KeyAgreement.getInstance("ECDH");
            agreement.init(mine.getPrivate());
            agreement.doPhase(p256(peerKey, key), true);
            transcript = shown == null ? sha256(NAME, hello, peerKey, peerNonce, key, nonce)
                    : sha256(NAME, hello, key, nonce, peerKey, peerNonce);
            secret = hmac(transcript, agreement.generateSecret());
            long number = ByteBuffer.wrap(hmac(secret, bytes("code"))).getLong() & Long.MAX_VALUE;
            return String.format(Locale.ROOT, "%06d", number % 1_000_000);
        });
    }

    /** Returns when the peer said yes; refused as soon as it stops or time runs out, while the digits are still on screen. */
    void awaitPeer() throws Refused { guarded(this::peerYes); }

    private byte[] peerYes() throws Exception {
        peerYes.run(); // reads once, whoever asks first
        try { return peerYes.get(); }
        catch (ExecutionException failed) { throw (Exception) failed.getCause(); }
    }

    /** The person's answer to the code. Returns the peer's public device key once both ends have checked each other. */
    byte[] confirm(boolean same) throws Refused {
        return guarded(() -> {
            if (secret == null) throw new Refused(Refusal.MALFORMED);
            if (!same) throw new Refused(Refusal.NOT_APPROVED);
            String me = role(true), peer = role(false);
            send(hmac(secret, bytes("yes " + me)));
            if (!MessageDigest.isEqual(peerYes(), hmac(secret, bytes("yes " + peer)))) throw new Refused(Refusal.NOT_APPROVED);

            byte[] key = identity.publicKey();
            send(seal(me, join(new byte[] {(byte) key.length}, key, identity.sign(statement(me, key)))));
            byte[] said = open(peer, receive(-1));
            int length = said.length == 0 ? 0 : said[0] & 0xff;
            if (said.length <= 1 + length) throw new Refused(Refusal.MALFORMED);
            byte[] peerKey = Arrays.copyOfRange(said, 1, 1 + length);
            if (Arrays.equals(peerKey, key)) throw new Refused(Refusal.SIGNATURE);
            Signature check = Signature.getInstance("SHA256withECDSA");
            check.initVerify(p256(peerKey, key));
            check.update(statement(peer, peerKey));
            boolean valid;
            try { valid = check.verify(Arrays.copyOfRange(said, 1 + length, said.length)); }
            catch (GeneralSecurityException broken) { valid = false; }
            if (!valid) throw new Refused(Refusal.SIGNATURE);

            send(seal(me + " stored", new byte[0]));
            open(peer + " stored", receive(-1));
            paired = true;
            deadline = clock.now() + MAX_MS; // the person needs time to agree to the message, too
            return peerKey;
        });
    }

    /** Sends the one message of this session. Returns when the peer has it. */
    void give(byte[] message) throws Refused {
        guarded(() -> {
            once();
            if (message.length > MAX_MESSAGE) throw new Refused(Refusal.MALFORMED);
            send(seal(role(true) + " gives", message));
            open(role(false) + " took", receive(-1));
            return null;
        });
        close();
    }

    /** Waits for the one message of the peer. */
    byte[] take() throws Refused {
        byte[] message = guarded(() -> {
            once();
            byte[] got = open(role(false) + " gives", receive(-1, MAX_MESSAGE + 16));
            send(seal(role(true) + " took", new byte[0]));
            return got;
        });
        close();
        return message;
    }

    // Before both people agreed there is nobody to talk to; and each key is used for one message only.
    private void once() throws Refused {
        if (!paired || used) throw new Refused(Refusal.NOT_APPROVED);
        used = true;
    }
    private String role(boolean mine) { return shown == null == mine ? "browser" : "shower"; }

    @Override public void close() {
        secret = null;
        try { socket.close(); } catch (IOException ignored) { }
    }

    private interface Step<T> { T run() throws Exception; }

    private <T> T guarded(Step<T> step) throws Refused {
        try {
            left();
            T result = step.run();
            left();
            return result;
        } catch (Refused refused) {
            close();
            throw refused;
        } catch (SocketTimeoutException late) {
            close();
            throw new Refused(Refusal.EXPIRED);
        } catch (IOException gone) {
            close();
            throw new Refused(Refusal.PEER_LEFT);
        } catch (Exception broken) {
            close();
            throw new Refused(Refusal.MALFORMED);
        }
    }

    private int left() throws Refused {
        long left = deadline - clock.now();
        if (left <= 0 || left > MAX_MS) throw new Refused(Refusal.EXPIRED);
        return (int) left;
    }

    private void send(byte[] frame) throws IOException, Refused {
        left();
        DataOutputStream out = new DataOutputStream(socket.getOutputStream());
        out.write(join(new byte[] {(byte) (frame.length >> 8), (byte) frame.length}, frame));
        out.flush();
    }

    private byte[] receive(int expected) throws IOException, Refused { return receive(expected, MAX_FRAME); }
    private byte[] receive(int expected, int most) throws IOException, Refused {
        byte[] head = read(2);
        int length = (head[0] & 0xff) << 8 | head[1] & 0xff;
        if (length > most || expected >= 0 && length != expected) throw new Refused(Refusal.MALFORMED);
        return read(length);
    }

    private byte[] read(int length) throws IOException, Refused {
        byte[] bytes = new byte[length];
        InputStream in = socket.getInputStream();
        for (int at = 0; at < length; ) {
            socket.setSoTimeout(left()); // again for every piece, so a slow sender cannot stretch the session
            int count = in.read(bytes, at, length - at);
            if (count < 0) throw new IOException("closed");
            at += count;
        }
        return bytes;
    }

    // Each label is used for one message, so its key is never used twice and a fixed IV is safe.
    private byte[] crypt(int mode, String label, byte[] data) throws GeneralSecurityException {
        Cipher cipher = Cipher.getInstance("AES/GCM/NoPadding");
        cipher.init(mode, new SecretKeySpec(hmac(secret, bytes("seal " + label)), "AES"), new GCMParameterSpec(128, new byte[12]));
        cipher.updateAAD(transcript);
        return cipher.doFinal(data);
    }
    private byte[] seal(String label, byte[] data) throws GeneralSecurityException { return crypt(Cipher.ENCRYPT_MODE, label, data); }
    private byte[] open(String label, byte[] data) throws GeneralSecurityException { return crypt(Cipher.DECRYPT_MODE, label, data); }

    private byte[] statement(String role, byte[] key) throws GeneralSecurityException {
        return join(NAME, bytes(" " + role + " "), transcript, key);
    }

    /** Only a P-256 key in the one usual encoding; the provider checks that the point is on the curve. */
    private static PublicKey p256(byte[] key, byte[] like) throws GeneralSecurityException, Refused {
        int header = like.length - 65;
        if (key.length != like.length || header < 0 || !Arrays.equals(Arrays.copyOf(key, header + 1), Arrays.copyOf(like, header + 1)))
            throw new Refused(Refusal.MALFORMED);
        return KeyFactory.getInstance("EC").generatePublic(new X509EncodedKeySpec(key));
    }

    static byte[] random() {
        byte[] value = new byte[RANDOM];
        new SecureRandom().nextBytes(value);
        return value;
    }
    static byte[] bytes(String text) { return text.getBytes(StandardCharsets.UTF_8); }
    static byte[] join(byte[]... parts) {
        ByteArrayOutputStream out = new ByteArrayOutputStream();
        for (byte[] part : parts) out.write(part, 0, part.length);
        return out.toByteArray();
    }
    // Every part has a fixed length, so joining them is unambiguous.
    static byte[] sha256(byte[]... parts) throws GeneralSecurityException { return MessageDigest.getInstance("SHA-256").digest(join(parts)); }
    private static byte[] hmac(byte[] key, byte[] data) throws GeneralSecurityException {
        Mac mac = Mac.getInstance("HmacSHA256");
        mac.init(new SecretKeySpec(key, "HmacSHA256"));
        return mac.doFinal(data);
    }
}

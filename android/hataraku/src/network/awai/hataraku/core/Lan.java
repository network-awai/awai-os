package network.awai.hataraku.core;

import java.io.IOException;
import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.Locale;

/**
 * Whether the other computers of the same network may ask this one, and the key they need. Off until the owner switches it
 * on. "Off" counts from the press on, like in {@link Own}. The disk has only the digest of the key, so the door can check a
 * key before anybody has opened the screen lock, and nobody can read it from there.
 *
 * The key is not bound to how it is carried. The way is encrypted ({@link Tls}) unless the owner chose the other one with the
 * same press. A door that was opened before there was a choice stays closed: its key went through the network in the open, and
 * whoever heard it could pose as this computer.
 */
public final class Lan {
    /** The address of this computer in its network, and how many bits of it name the network. */
    public record Place(InetAddress here, int bits) {
        /**
         * Only a private address (RFC 1918) of the very same network. A public address is never near, also with the right key;
         * nor are the addresses of carriers and of overlay networks (RFC 6598), which are not the owner's own place.
         */
        public boolean near(InetAddress peer) {
            if (!isPrivate(here) || !isPrivate(peer) || bits < 8 || bits > 30) return false;
            int mask = -1 << (32 - bits);
            return (number(here) & mask) == (number(peer) & mask);
        }
        private static int number(InetAddress a) { return java.nio.ByteBuffer.wrap(a.getAddress()).getInt(); }
    }
    public static boolean isPrivate(InetAddress a) { return a instanceof Inet4Address && a.isSiteLocalAddress(); }

    private final Store store;
    private final Press halt = new Press();
    public Lan(Store store) { this.store = store; }

    /** The digest of the key, or null while the door is closed to the network. */
    public String digest() { Way w = way(); return w == null ? null : w.digest; }
    /** @param digest that of the key; @param plain not encrypted, because the owner wanted it so */
    public record Way(String digest, boolean plain) {}
    /** How the door is open, or null while it is closed. */
    public Way way() {
        if (halt.what() != null) return null;
        java.util.Map<String, Object> s = store.read();
        return Json.str(s, "lan") != null && s.get("lanPlain") instanceof Boolean plain ? new Way(Json.str(s, "lan"), plain) : null;
    }
    /** Whether the disk would open it again. */
    public boolean unsettled() { return halt.what() != null && store.read().get("lan") != null; }
    /** Take it when the person presses, and hand it to {@link #open}. */
    public int pressed() { return halt.count(); }
    /** Opens the door for this key, and ends the one before. Not when it was closed after the press. */
    public synchronized void open(String key, boolean plain, int pressed) throws IOException { halt.still(pressed); store.write(s -> { s.put("lan", digest(key)); s.put("lanPlain", plain); }); halt.written(pressed); }
    /** Holds at once. {@link #settle} writes it. */
    public void close() { halt.stop("off"); }
    /** Whether this is the key the door asks for. A key whose digest did not reach the disk is not. */
    public boolean opens(String key) { return key != null && Crypto.same(digest(key), digest()); }
    public synchronized void settle() throws IOException { int n = halt.count(); if (unsettled()) store.write(s -> { s.remove("lan"); s.remove("lanPlain"); }); halt.written(n); }

    /** No i, l, o and u, so that nobody mixes them up when they type it. */
    private static final String LETTERS = "0123456789abcdefghjkmnpqrstvwxyz";
    /** 160 random bits, in eight groups of four letters. */
    public static String newKey() {
        byte[] b = Crypto.unhex(Crypto.random(20));
        StringBuilder k = new StringBuilder();
        for (int i = 0, bits = 0, have = 0; k.length() < 39; ) {
            if (k.length() % 5 == 4) { k.append('-'); continue; }
            if (have < 5) { bits = (bits << 8 | b[i++] & 0xff) & 0xffff; have += 8; }
            k.append(LETTERS.charAt(bits >> (have -= 5) & 31));
        }
        return k.toString();
    }
    /** The groups and capital letters are for the reader only. */
    static String digest(String key) { return Crypto.sha256Hex(key.toLowerCase(Locale.ROOT).replaceAll("[\\s-]", "").replace('o', '0').replace('i', '1').replace('l', '1')); }
}

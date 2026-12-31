package network.awai.hataraku.core;

import java.net.Inet4Address;
import java.net.InetAddress;
import java.util.Set;

/**
 * Who may come in at the owner's own door. From the machine itself: everybody but a web page. From the local network: only
 * when the owner opened it, only from a private address, and only with the key that stands on the screen. The door is never
 * for the internet: a public address is refused even when the key is right.
 */
public final class Door {
    private Door() {}
    public record Answer(int status, String why) {}
    public static final Answer OPEN = new Answer(200, "");

    /** @param key the key of the local network, or null while the owner has not opened it */
    public static Answer check(InetAddress peer, InetAddress here, int port, Http.Head h, String key) {
        String host = h.header("host");
        // A page in a browser always says where it comes from, on every POST. No page is a client of this door.
        if (h.header("origin") != null || "cross-site".equals(h.header("sec-fetch-site"))) return new Answer(403, "web-pages-are-not-served");
        if (peer.isLoopbackAddress() && here.isLoopbackAddress()) {
            // A name that was made to point here (DNS rebinding) shows in the Host header.
            return Set.of("127.0.0.1:" + port, "localhost:" + port).contains(host == null ? "" : host) ? OPEN : new Answer(403, "unknown-host-name");
        }
        if (key == null || !isLocal(peer)) return new Answer(403, "not-open-to-the-network");
        if (!(here.getHostAddress() + ":" + port).equals(host)) return new Answer(403, "unknown-host-name");
        String auth = h.header("authorization");
        return auth != null && auth.startsWith("Bearer ") && Crypto.same(auth.substring(7).trim(), key) ? OPEN : new Answer(401, "key-needed");
    }
    /** The three private ranges of RFC 1918. Carrier and overlay networks (RFC 6598) are not the owner's own place. */
    public static boolean isLocal(InetAddress a) { return a instanceof Inet4Address && a.isSiteLocalAddress(); }
}

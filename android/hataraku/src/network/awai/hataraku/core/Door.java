package network.awai.hataraku.core;

import java.net.InetAddress;
import java.util.Set;

/**
 * Who may come in at the owner's own door. From the machine itself: everybody but a web page. From the local network: only
 * when the owner opened it, only from an address of the very same network, and only with the key the owner read on the
 * screen. The door is never for the internet: a public address is refused even when the key is right.
 */
public final class Door {
    private Door() {}
    public record Answer(int status, String why) {}
    public static final Answer OPEN = new Answer(200, "");

    /** @param place where this computer is in its network, and `digest` that of the key; both null at the door for its own programs */
    public static Answer check(InetAddress peer, InetAddress here, int port, Http.Head h, Lan.Place place, String digest) {
        String host = h.header("host");
        // A page in a browser always says where it comes from, on every POST. No page is a client of this door.
        if (h.header("origin") != null || "cross-site".equals(h.header("sec-fetch-site"))) return new Answer(403, "web-pages-are-not-served");
        if (peer.isLoopbackAddress() && here.isLoopbackAddress()) {
            // A name that was made to point here (DNS rebinding) shows in the Host header.
            return Set.of("127.0.0.1:" + port, "localhost:" + port).contains(host == null ? "" : host) ? OPEN : new Answer(403, "unknown-host-name");
        }
        if (place == null || digest == null || !here.equals(place.here()) || !place.near(peer)) return new Answer(403, "not-open-to-the-network");
        if (!(here.getHostAddress() + ":" + port).equals(host)) return new Answer(403, "unknown-host-name");
        String auth = h.header("authorization");
        return auth != null && auth.startsWith("Bearer ") && Crypto.same(Lan.digest(auth.substring(7)), digest) ? OPEN : new Answer(401, "key-needed");
    }
}

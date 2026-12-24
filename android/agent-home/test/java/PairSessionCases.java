package network.awai.home;

import java.io.ByteArrayOutputStream;
import java.io.IOException;
import java.io.InputStream;
import java.io.OutputStream;
import java.net.InetAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.security.KeyPair;
import java.security.KeyPairGenerator;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Arrays;
import java.util.concurrent.Callable;
import java.util.concurrent.ExecutionException;
import java.util.concurrent.ExecutorService;
import java.util.concurrent.Executors;
import java.util.concurrent.Future;
import java.util.concurrent.TimeUnit;
import java.util.concurrent.atomic.AtomicLong;
import network.awai.home.PairSession.Identity;
import network.awai.home.PairSession.Nonces;
import network.awai.home.PairSession.Refusal;
import network.awai.home.PairSession.Refused;
import network.awai.home.PairSession.Token;

/** Two ends on loopback sockets. Prints one line per case; exits with 1 on the first failure. */
public final class PairSessionCases {
    static final ExecutorService pool = Executors.newCachedThreadPool();
    static final AtomicLong time = new AtomicLong(1_000_000);

    static final class Key implements Identity {
        final KeyPair pair, signer;
        Key() throws Exception { pair = make(); signer = pair; }
        Key(KeyPair claimed, KeyPair signer) { pair = claimed; this.signer = signer; }
        static KeyPair make() throws Exception {
            KeyPairGenerator g = KeyPairGenerator.getInstance("EC");
            g.initialize(new ECGenParameterSpec("secp256r1"));
            return g.generateKeyPair();
        }
        public byte[] publicKey() { return pair.getPublic().getEncoded(); }
        public byte[] sign(byte[] message) throws java.security.GeneralSecurityException {
            Signature s = Signature.getInstance("SHA256withECDSA");
            s.initSign(signer.getPrivate());
            s.update(message);
            return s.sign();
        }
    }

    static Socket[] sockets() throws IOException {
        try (ServerSocket server = new ServerSocket(0, 1, InetAddress.getLoopbackAddress())) {
            Socket a = new Socket(server.getInetAddress(), server.getLocalPort());
            return new Socket[] {a, server.accept()};
        }
    }

    /** Everything one side sends, for the "nothing is sent" checks. */
    static final class Tap extends Socket {
        final Socket to;
        final ByteArrayOutputStream sent = new ByteArrayOutputStream();
        Tap(Socket to) { this.to = to; }
        @Override public InputStream getInputStream() throws IOException { return to.getInputStream(); }
        @Override public OutputStream getOutputStream() {
            return new OutputStream() {
                @Override public void write(int b) throws IOException { write(new byte[] {(byte) b}, 0, 1); }
                @Override public void write(byte[] b, int off, int len) throws IOException { sent.write(b, off, len); to.getOutputStream().write(b, off, len); }
            };
        }
        @Override public void setSoTimeout(int ms) throws java.net.SocketException { to.setSoTimeout(ms); }
        @Override public synchronized void close() throws IOException { to.close(); }
    }

    static final class Pair {
        final Key browserKey, showerKey;
        final Token token = new Token(time::get);
        final PairSession browser, shower;
        final Tap browserWire, showerWire;
        Pair() throws Exception { this(new Key(), new Key(), new Nonces(), null); }
        Pair(Key b, Key s, Nonces nonces, byte[] seen) throws Exception {
            browserKey = b; showerKey = s;
            Socket[] wire = sockets();
            browserWire = new Tap(wire[0]); showerWire = new Tap(wire[1]);
            browser = PairSession.browse(browserWire, b, new Nonces(), time::get, seen == null ? token.value : seen);
            shower = PairSession.show(showerWire, s, nonces, time::get, token);
        }
        String[] codes() throws Exception { return both(browser::code, shower::code); }
    }

    @SuppressWarnings("unchecked")
    static <T> T[] both(Callable<T> a, Callable<T> b) throws Exception {
        Future<T> first = pool.submit(a), second = pool.submit(b);
        T x = first.get(10, TimeUnit.SECONDS), y = second.get(10, TimeUnit.SECONDS);
        T[] out = (T[]) java.lang.reflect.Array.newInstance(x.getClass(), 2);
        out[0] = x; out[1] = y;
        return out;
    }

    static Refusal why(Future<?> f) throws Exception {
        try { f.get(10, TimeUnit.SECONDS); return null; }
        catch (ExecutionException e) { if (e.getCause() instanceof Refused r) return r.why; throw e; }
    }

    static void check(boolean ok, String what) {
        if (!ok) { System.out.println("FAIL " + what); System.exit(1); }
        System.out.println("ok " + what);
    }

    static byte[] frame(byte[] body) { return PairSession.join(new byte[] {(byte) (body.length >> 8), (byte) body.length}, body); }
    static byte[] take(InputStream in) throws IOException { byte[] h = in.readNBytes(2); return in.readNBytes((h[0] & 0xff) << 8 | h[1] & 0xff); }

    public static void main(String[] args) throws Exception {
        Pair good = new Pair();
        String[] codes = good.codes();
        check(codes[0].matches("\\d{6}") && codes[0].equals(codes[1]), "both ends show the same six digits");
        byte[][] peers = both(() -> good.browser.confirm(true), () -> good.shower.confirm(true));
        check(Arrays.equals(peers[0], good.showerKey.publicKey()) && Arrays.equals(peers[1], good.browserKey.publicKey()), "each end gets the other's device key");
        check(!contains(good.browserWire.sent.toByteArray(), good.browserKey.publicKey()) && !contains(good.showerWire.sent.toByteArray(), good.showerKey.publicKey()), "device keys do not cross the network in the clear");

        for (boolean browserRefuses : new boolean[] {true, false}) {
            Pair p = new Pair();
            p.codes();
            int before = p.browserWire.sent.size(), beforeShower = p.showerWire.sent.size();
            Future<?> b = pool.submit(() -> p.browser.confirm(!browserRefuses)), s = pool.submit(() -> p.shower.confirm(browserRefuses));
            Refusal wb = why(b), ws = why(s);
            Tap refuser = browserRefuses ? p.browserWire : p.showerWire, other = browserRefuses ? p.showerWire : p.browserWire;
            check((browserRefuses ? wb : ws) == Refusal.NOT_APPROVED && (browserRefuses ? ws : wb) == Refusal.PEER_LEFT, (browserRefuses ? "the browsing" : "the showing") + " end says no: no link on either end");
            check(refuser.sent.size() == (browserRefuses ? before : beforeShower), "  the one who refuses sends nothing more");
            check(other.sent.size() <= (browserRefuses ? beforeShower : before) + 34, "  the other end has sent its yes at most, no device key");
        }

        Pair gone = new Pair();
        gone.codes();
        Future<?> waits = pool.submit(() -> { gone.shower.awaitPeer(); return null; });
        why(pool.submit(() -> gone.browser.confirm(false)));
        check(why(waits) == Refusal.PEER_LEFT, "the digits go away on one end when the other end refuses");
        Pair early = new Pair();
        early.codes();
        Future<?> heard = pool.submit(() -> { early.shower.awaitPeer(); return null; });
        Future<?> yes = pool.submit(() -> early.browser.confirm(true));
        check(why(heard) == null && why(pool.submit(() -> early.shower.confirm(true))) == null && why(yes) == null, "a yes that came early still counts");

        // Somebody in the middle pairs with each end separately: the digits differ, so the person refuses.
        int same = 0;
        for (int i = 0; i < 20; i++) {
            Pair left = new Pair(), right = new Pair();
            if (left.codes()[0].equals(right.codes()[0])) same++;
        }
        check(same == 0, "two separate sessions, as with somebody in the middle, show different digits");

        Pair cheat = new Pair();
        Future<?> shower = pool.submit(cheat.shower::code);
        OutputStream out = cheat.browserWire.getOutputStream();
        byte[] first = Key.make().getPublic().getEncoded(), second = Key.make().getPublic().getEncoded(), nonce = PairSession.random();
        out.write(frame(PairSession.join(cheat.token.value, PairSession.sha256(PairSession.bytes("awai-nearby-pair-v1"), first, nonce))));
        take(cheat.browserWire.getInputStream());
        out.write(frame(PairSession.join(second, nonce)));
        check(why(shower) == Refusal.KEY_CHANGED, "a key chosen after seeing the other one is refused");

        Pair wrong = new Pair(new Key(), new Key(), new Nonces(), PairSession.random());
        Future<?> wb = pool.submit(wrong.browser::code);
        check(why(pool.submit(wrong.shower::code)) == Refusal.TOKEN && why(wb) == Refusal.PEER_LEFT, "an unknown token is refused");

        Pair once = new Pair();
        once.codes();
        Socket[] wire = sockets();
        PairSession again = PairSession.show(wire[1], once.showerKey, new Nonces(), time::get, once.token);
        PairSession late = PairSession.browse(wire[0], once.browserKey, new Nonces(), time::get, once.token.value);
        Future<?> lateCode = pool.submit(late::code);
        check(why(pool.submit(again::code)) == Refusal.TOKEN && why(lateCode) == Refusal.PEER_LEFT, "a token works once");

        Nonces shared = new Nonces();
        byte[] key = Key.make().getPublic().getEncoded(), used = PairSession.random();
        for (int i = 0; i < 2; i++) {
            Pair p = new Pair(new Key(), new Key(), shared, null);
            Future<?> code = pool.submit(p.shower::code);
            OutputStream raw = p.browserWire.getOutputStream();
            raw.write(frame(PairSession.join(p.token.value, PairSession.sha256(PairSession.bytes("awai-nearby-pair-v1"), key, used))));
            take(p.browserWire.getInputStream());
            raw.write(frame(PairSession.join(key, used)));
            check(why(code) == (i == 0 ? null : Refusal.NONCE_REPLAYED), i == 0 ? "a fresh nonce is taken" : "the same nonce again is refused");
        }

        Pair old = new Pair();
        time.addAndGet(PairSession.MAX_MS);
        Future<?> oldBrowser = pool.submit(old.browser::code);
        check(why(pool.submit(old.shower::code)) == Refusal.EXPIRED && why(oldBrowser) == Refusal.EXPIRED, "a session older than two minutes is refused");
        Pair slow = new Pair();
        slow.codes();
        int sent = slow.showerWire.sent.size();
        time.addAndGet(PairSession.MAX_MS);
        check(why(pool.submit(() -> slow.shower.confirm(true))) == Refusal.EXPIRED && slow.showerWire.sent.size() == sent, "a yes after two minutes is refused and sends nothing");

        Pair forged = new Pair(new Key(Key.make(), Key.make()), new Key(), new Nonces(), null);
        forged.codes();
        Future<?> fb = pool.submit(() -> forged.browser.confirm(true));
        check(why(pool.submit(() -> forged.shower.confirm(true))) == Refusal.SIGNATURE && why(fb) == Refusal.PEER_LEFT, "a device key the peer cannot sign with is refused on both ends");

        Pair junk = new Pair();
        Future<?> jc = pool.submit(junk.shower::code);
        junk.browserWire.getOutputStream().write(new byte[] {(byte) 0xff, (byte) 0xff, 1, 2, 3});
        check(why(jc) == Refusal.MALFORMED, "an oversized message is refused");

        // The one message after the pairing.
        byte[] list = new byte[PairSession.MAX_MESSAGE];
        Arrays.fill(list, (byte) 'a');
        Pair gives = paired();
        Future<byte[]> takes = pool.submit(gives.browser::take);
        check(why(pool.submit(() -> { gives.shower.give(list); return null; })) == null && Arrays.equals(takes.get(), list), "a paired device takes one message whole");
        check(!contains(gives.showerWire.sent.toByteArray(), Arrays.copyOf(list, 16)), "the message does not cross the network in the clear");
        check(why(pool.submit(() -> { gives.shower.give(list); return null; })) != null, "a second message needs a new pairing");

        Pair unpaired = new Pair();
        unpaired.codes();
        int quiet = unpaired.showerWire.sent.size();
        check(why(pool.submit(() -> { unpaired.shower.give(list); return null; })) == Refusal.NOT_APPROVED && unpaired.showerWire.sent.size() == quiet, "before both people agreed no message leaves");

        Pair kept = paired();
        int held = kept.showerWire.sent.size();
        Future<byte[]> nothing = pool.submit(kept.browser::take);
        kept.shower.close();
        check(why(nothing) == Refusal.PEER_LEFT && kept.showerWire.sent.size() == held, "the giving person refuses: nothing is sent, the other end hears that it is over");

        Pair tired = paired();
        time.addAndGet(PairSession.MAX_MS);
        int before2 = tired.showerWire.sent.size();
        check(why(pool.submit(() -> { tired.shower.give(list); return null; })) == Refusal.EXPIRED && tired.showerWire.sent.size() == before2, "two minutes after the pairing no message leaves");
        System.exit(0);
    }

    static Pair paired() throws Exception {
        Pair p = new Pair();
        p.codes();
        both(() -> p.browser.confirm(true), () -> p.shower.confirm(true));
        return p;
    }

    static boolean contains(byte[] all, byte[] part) {
        for (int i = 0; i + part.length <= all.length; i++) if (Arrays.equals(Arrays.copyOfRange(all, i, i + part.length), part)) return true;
        return false;
    }
}

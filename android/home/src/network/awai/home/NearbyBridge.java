package network.awai.home;

import android.app.Activity;
import android.content.Context;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Network;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.webkit.JavascriptInterface;
import android.webkit.WebView;
import java.net.InetAddress;
import java.net.InetSocketAddress;
import java.net.ServerSocket;
import java.net.Socket;
import java.nio.charset.StandardCharsets;
import java.security.GeneralSecurityException;
import java.security.KeyPairGenerator;
import java.security.KeyStore;
import java.security.PrivateKey;
import java.security.Signature;
import java.security.spec.ECGenParameterSpec;
import java.util.Collections;
import java.util.LinkedHashMap;
import java.util.Map;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Android's side of pairing two devices on one network (AWAI-4342). Only the packaged Home document may call it, and
 * that page asks the person through the shared consent broker (agent-home/src/nearby.ts) before show, look, connect and
 * give. The page names a device by a token this class found itself, never by an address.
 */
public final class NearbyBridge {
    static final int PERMISSION = 4537;
    private static final String LOCAL_NETWORK = "android.permission.ACCESS_LOCAL_NETWORK"; // Android 17
    private static final String TYPE = "_awai-pair._tcp", KEY = "awai-nearby-device", LINKS = "nearby-links";
    private static final PairSession.Nonces NONCES = new PairSession.Nonces();

    private final Activity owner;
    private final WebView view;
    private final String document;
    private final NsdManager nsd;
    // Everything below is used on the main thread only.
    private final Map<String, NsdServiceInfo> found = new LinkedHashMap<>();
    private NsdManager.RegistrationListener showing;
    private NsdManager.DiscoveryListener browsing;
    private ServerSocket server;
    private PairSession session;
    private String peer; // the key of the paired device, as a hash, while the session lasts
    private Runnable waiting;
    private String waitingId;
    private boolean answered;
    private int round;

    NearbyBridge(Activity owner, WebView view, String document) {
        this.owner = owner;
        this.view = view;
        this.document = document;
        nsd = owner.getSystemService(NsdManager.class);
    }

    @JavascriptInterface public void run(String id, String action, String value) {
        if (id == null || !id.matches("[0-9a-f-]{36}") || action == null || value == null) return;
        owner.runOnUiThread(() -> {
            if (!local() || !owner.hasWindowFocus()) { fail(id, "REFUSED"); return; }
            switch (action) {
                case "show": permitted(id, () -> show(id)); break;
                case "look": permitted(id, () -> look(id)); break;
                case "connect": connect(id, value); break;
                case "confirm": confirm(id, "same".equals(value)); break;
                case "give": give(id, value); break;
                case "take": talk(id, s -> new JSONObject().put("text", new String(s.take(), StandardCharsets.UTF_8))); break;
                default: fail(id, "REFUSED");
            }
        });
    }
    @JavascriptInterface public void stop() { owner.runOnUiThread(this::stopAll); }

    /** The devices this one was paired with: a mark to recognise each by, and when. */
    @JavascriptInterface public String links() {
        JSONArray out = new JSONArray();
        for (Map.Entry<String, ?> link : store().getAll().entrySet())
            out.put(link(link.getKey(), (Long) link.getValue()));
        return out.toString();
    }
    @JavascriptInterface public boolean forget(String id) {
        return id != null && store().contains(id) && store().edit().remove(id).commit();
    }

    void permission(int request, int[] results) {
        if (request != PERMISSION || waiting == null) return;
        Runnable next = waiting;
        String id = waitingId;
        waiting = null;
        if (results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED) next.run();
        else fail(id, "PERMISSION");
    }

    // Without this permission a search finds nothing and gives no error (probe, 2026-11-17).
    private void permitted(String id, Runnable next) {
        stopAll();
        if (owner.checkSelfPermission(LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) { next.run(); return; }
        waiting = next;
        waitingId = id;
        owner.requestPermissions(new String[] {LOCAL_NETWORK}, PERMISSION);
    }

    private void show(String id) {
        int mine = round;
        PairSession.Token token = new PairSession.Token(SystemClock::elapsedRealtime);
        background(id, () -> {
            ServerSocket own = new ServerSocket(0, 1);
            owner.runOnUiThread(() -> {
                if (mine != round) { closeQuietly(own); return; }
                server = own;
                NsdServiceInfo info = new NsdServiceInfo();
                info.setServiceName("Awai"); // no device or owner name
                info.setServiceType(TYPE);
                info.setPort(own.getLocalPort());
                info.setAttribute("v", "1");
                info.setAttribute("t", hex(token.value));
                showing = new Registration(id);
                nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, owner.getMainExecutor(), showing);
            });
            Socket peer = own.accept(); // one connection for one consent
            own.close();
            meet(id, mine, PairSession.show(peer, identity(), NONCES, SystemClock::elapsedRealtime, token));
        });
    }

    private void look(String id) {
        found.clear();
        browsing = new Discovery(id);
        nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, (Network) null, owner.getMainExecutor(), browsing);
    }

    private void found(String id, NsdServiceInfo info) {
        byte[] raw = info.getAttributes().get("t"), version = info.getAttributes().get("v");
        String token = raw == null ? "" : new String(raw, StandardCharsets.US_ASCII);
        if (version == null || !"1".equals(new String(version, StandardCharsets.US_ASCII)) || !token.matches("[0-9a-f]{32}")) return;
        if (address(info) == null || found.size() >= 20 || found.put(token, info) != null || found.size() > 1) return;
        int mine = round;
        // A moment for a second device, then the person chooses.
        view.postDelayed(() -> {
            if (mine != round) return;
            JSONArray peers = new JSONArray();
            for (String peer : found.keySet()) peers.put(peer(peer));
            stopSearch();
            done(id, one("peers", peers));
        }, 2_000);
    }

    /** Only an address of the local network, never one on the internet. */
    private static InetAddress address(NsdServiceInfo info) {
        InetAddress best = null;
        for (InetAddress a : info.getHostAddresses()) {
            byte[] b = a.getAddress();
            boolean near = a.isLinkLocalAddress() || a.isSiteLocalAddress() || b.length == 16 && (b[0] & 0xfe) == 0xfc;
            if (near && (best == null || b.length == 4)) best = a;
        }
        return best;
    }

    private void connect(String id, String token) {
        NsdServiceInfo info = found.get(token);
        if (info == null || session != null) { fail(id, "REFUSED"); return; }
        found.clear(); // one connection for one consent
        InetSocketAddress to = new InetSocketAddress(address(info), info.getPort());
        Network network = info.getNetwork();
        int mine = round;
        background(id, () -> {
            Socket socket = new Socket();
            if (network != null) network.bindSocket(socket); // the network it was found on, not another one
            socket.connect(to, 10_000);
            meet(id, mine, PairSession.browse(socket, identity(), NONCES, SystemClock::elapsedRealtime, bytes(token)));
        });
    }

    private void meet(String id, int mine, PairSession next) throws Exception {
        String code = next.code();
        owner.runOnUiThread(() -> {
            if (mine != round) { background(null, next::close); return; }
            session = next;
            answered = false;
            stopSearch();
            done(id, one("digits", code));
        });
        try { next.awaitPeer(); } // so that the digits do not stay when the other device is gone
        catch (PairSession.Refused refused) {
            owner.runOnUiThread(() -> { if (mine == round && !answered) { stopAll(); fail("ended", refused.why.name()); } });
        }
    }

    /** [value] is the device the person agreed to, a line break and the message. Another device gets nothing. */
    private void give(String id, String value) {
        int end = value.indexOf('\n');
        if (end < 0 || peer == null || !peer.equals(value.substring(0, end))) { fail(id, "REFUSED"); return; }
        byte[] message = value.substring(end + 1).getBytes(StandardCharsets.UTF_8);
        talk(id, s -> { s.give(message); return new JSONObject(); });
    }

    private void confirm(String id, boolean same) {
        answered = true;
        talk(id, s -> {
            String key = hex(PairSession.sha256(s.confirm(same)));
            boolean known = store().contains(key);
            store().edit().putLong(key, System.currentTimeMillis()).commit();
            owner.runOnUiThread(() -> { if (session == s) peer = key; });
            return new JSONObject().put("peer", key).put("mark", mark(key)).put("known", known);
        });
    }

    private interface Step { JSONObject with(PairSession session) throws Exception; }
    private void talk(String id, Step step) {
        PairSession current = session;
        if (current == null) { fail(id, "REFUSED"); return; }
        int mine = round;
        background(id, () -> {
            JSONObject result = step.with(current);
            owner.runOnUiThread(() -> { if (mine == round) done(id, result); });
        });
    }

    private interface Work { void run() throws Exception; }
    private void background(String id, Work work) {
        int mine = round;
        new Thread(() -> {
            String why;
            try { work.run(); return; }
            catch (PairSession.Refused refused) { why = refused.why.name(); }
            catch (Exception failed) { why = "NO_CONNECTION"; }
            String reason = why;
            owner.runOnUiThread(() -> { if (id != null && mine == round) { stopAll(); fail(id, reason); } });
        }, "awai-nearby").start();
    }

    private void done(String id, JSONObject result) { answer(id, result); }
    private void fail(String id, String why) { answer(id, one("why", why)); }
    private void answer(String id, JSONObject result) {
        if (local()) view.evaluateJavascript("window.awaiNearby?.(" + JSONObject.quote(id) + "," + JSONObject.quote(result.toString()) + ")", null);
    }
    private boolean local() { return !owner.isFinishing() && !owner.isDestroyed() && document.equals(view.getUrl()); }

    private static JSONObject one(String name, Object value) { return new JSONObject(Collections.singletonMap(name, value)); }
    private static JSONObject peer(String token) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("peer", token);
        out.put("mark", mark(token));
        return new JSONObject(out);
    }
    private static JSONObject link(String id, long at) {
        Map<String, Object> out = new LinkedHashMap<>();
        out.put("id", id);
        out.put("mark", mark(id));
        out.put("at", at);
        return new JSONObject(out);
    }
    private static String hex(byte[] bytes) {
        StringBuilder out = new StringBuilder();
        for (byte b : bytes) out.append(String.format(java.util.Locale.ROOT, "%02x", b));
        return out.toString();
    }
    private static byte[] bytes(String hex) {
        byte[] out = new byte[hex.length() / 2];
        for (int i = 0; i < out.length; i++) out[i] = (byte) Integer.parseInt(hex.substring(2 * i, 2 * i + 2), 16);
        return out;
    }

    private SharedPreferences store() { return owner.getSharedPreferences(LINKS, Context.MODE_PRIVATE); }
    private static String mark(String hex) { return hex.substring(0, 4).toUpperCase(java.util.Locale.ROOT); }
    private static void closeQuietly(java.io.Closeable c) { try { if (c != null) c.close(); } catch (java.io.IOException ignored) { } }

    private void stopSearch() {
        if (showing != null) try { nsd.unregisterService(showing); } catch (IllegalArgumentException already) { }
        if (browsing != null) try { nsd.stopServiceDiscovery(browsing); } catch (IllegalArgumentException already) { }
        showing = null;
        browsing = null;
    }

    void stopAll() {
        round++;
        stopSearch();
        ServerSocket s = server;
        PairSession p = session;
        server = null;
        session = null;
        peer = null;
        found.clear();
        if (s != null || p != null) new Thread(() -> { closeQuietly(s); closeQuietly(p); }).start();
    }

    /** The device key: made in the Android Keystore, for signatures only. */
    private static PairSession.Identity identity() throws Exception {
        KeyStore store = KeyStore.getInstance("AndroidKeyStore");
        store.load(null);
        if (!store.containsAlias(KEY)) {
            KeyPairGenerator generator = KeyPairGenerator.getInstance("EC", "AndroidKeyStore");
            generator.initialize(new KeyGenParameterSpec.Builder(KEY, KeyProperties.PURPOSE_SIGN)
                    .setAlgorithmParameterSpec(new ECGenParameterSpec("secp256r1")).setDigests(KeyProperties.DIGEST_SHA256).build());
            generator.generateKeyPair();
        }
        PrivateKey key = (PrivateKey) store.getKey(KEY, null);
        byte[] shared = store.getCertificate(KEY).getPublicKey().getEncoded();
        return new PairSession.Identity() {
            @Override public byte[] publicKey() { return shared.clone(); }
            @Override public byte[] sign(byte[] message) throws GeneralSecurityException {
                Signature signature = Signature.getInstance("SHA256withECDSA");
                signature.initSign(key);
                signature.update(message);
                return signature.sign();
            }
        };
    }

    private final class Registration implements NsdManager.RegistrationListener {
        private final String id;
        Registration(String id) { this.id = id; }
        @Override public void onRegistrationFailed(NsdServiceInfo info, int code) {
            if (showing == this) { showing = null; stopAll(); fail(id, "NO_CONNECTION"); }
        }
        @Override public void onUnregistrationFailed(NsdServiceInfo info, int code) { }
        @Override public void onServiceRegistered(NsdServiceInfo info) { }
        @Override public void onServiceUnregistered(NsdServiceInfo info) { }
    }

    private final class Discovery implements NsdManager.DiscoveryListener {
        private final String id;
        Discovery(String id) { this.id = id; }
        @Override public void onServiceFound(NsdServiceInfo info) {
            nsd.resolveService(info, owner.getMainExecutor(), new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo failed, int code) { }
                @Override public void onServiceResolved(NsdServiceInfo resolved) { if (browsing == Discovery.this) found(id, resolved); }
            });
        }
        @Override public void onServiceLost(NsdServiceInfo info) { }
        @Override public void onDiscoveryStarted(String type) { }
        @Override public void onDiscoveryStopped(String type) { }
        @Override public void onStopDiscoveryFailed(String type, int code) { }
        @Override public void onStartDiscoveryFailed(String type, int code) {
            if (browsing == this) { browsing = null; stopAll(); fail(id, "NO_CONNECTION"); }
        }
    }
}

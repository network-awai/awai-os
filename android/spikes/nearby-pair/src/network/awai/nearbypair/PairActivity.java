package network.awai.nearbypair;

import android.Manifest;
import android.app.Activity;
import android.app.AlertDialog;
import android.content.SharedPreferences;
import android.content.pm.PackageManager;
import android.net.Network;
import android.net.nsd.NsdManager;
import android.net.nsd.NsdServiceInfo;
import android.os.Bundle;
import android.os.SystemClock;
import android.security.keystore.KeyGenParameterSpec;
import android.security.keystore.KeyProperties;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;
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
import java.util.HexFormat;
import java.util.LinkedHashMap;
import java.util.Map;

/**
 * Test app for the first transport of AWAI-4342: find and pair on one LAN. Not a product screen: the shared consent
 * broker cannot describe a device on the LAN yet, so this app asks for consent itself and must not ship.
 */
public final class PairActivity extends Activity {
    private static final String TYPE = "_awai-pair._tcp", KEY = "awai-nearby-device";
    private static final PairSession.Nonces NONCES = new PairSession.Nonces();
    private final Map<String, NsdServiceInfo> found = new LinkedHashMap<>();
    private LinearLayout page;
    private NsdManager nsd;
    private NsdManager.RegistrationListener showing;
    private NsdManager.DiscoveryListener browsing;
    private ServerSocket server;
    private PairSession session;
    private volatile boolean answered;
    private boolean ja;
    private int round;

    private String t(String japanese, String english) { return ja ? japanese : english; }

    @Override public void onCreate(Bundle state) {
        super.onCreate(state);
        ja = "ja".equals(getResources().getConfiguration().getLocales().get(0).getLanguage());
        nsd = getSystemService(NsdManager.class);
        page = new LinearLayout(this);
        page.setOrientation(LinearLayout.VERTICAL);
        int side = Math.round(32 * getResources().getDisplayMetrics().density);
        page.setPadding(side, side * 2, side, side);
        ScrollView scroll = new ScrollView(this);
        scroll.addView(page);
        setContentView(scroll);
        start(null);
    }

    @Override protected void onStop() {
        super.onStop();
        // Visible only while the page is open. The permission dialog pauses the page but does not stop it.
        stopAll();
        if (!isFinishing()) start(null);
    }

    private TextView text(String value, int size) {
        TextView view = new TextView(this);
        view.setText(value);
        view.setTextSize(size);
        view.setPadding(0, 12, 0, 12);
        page.addView(view);
        return view;
    }

    private void button(String label, View.OnClickListener action) {
        Button view = new Button(this);
        view.setAllCaps(false);
        view.setText(label);
        view.setOnClickListener(action);
        page.addView(view, new LinearLayout.LayoutParams(-2, -2));
    }

    private void start(String message) {
        round++;
        page.removeAllViews();
        text(t("近くの端末", "Nearby devices"), 28);
        if (message != null) text(message, 18).setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        SharedPreferences links = links();
        for (String peer : links.getAll().keySet()) text(t("ペアリング済み ", "Paired ") + mark(peer), 16);
        button(t("この端末を近くに表示", "Show this device nearby"), v -> consent(
                t("同じネットワークの端末に、この端末があることを知らせます。\n\n送るもの: 今回だけの乱数\n期間: 2 分まで。画面を閉じると止まります",
                  "Tells devices on the same network that this device is here.\n\nSent: a random value for this time only\nFor: up to 2 minutes, or until you leave this screen"),
                this::show));
        button(t("近くの端末を探す", "Look for nearby devices"), v -> consent(
                t("同じネットワークで、表示中の端末を探します。\n\n送るもの: 検索の問い合わせだけ\n期間: 2 分まで。画面を閉じると止まります",
                  "Looks for devices that are showing themselves on the same network.\n\nSent: the search question only\nFor: up to 2 minutes, or until you leave this screen"),
                this::browse));
    }

    private void consent(String what, Runnable allowed) {
        new AlertDialog.Builder(this).setMessage(what)
                .setNegativeButton(t("やめる", "Cancel"), null)
                .setPositiveButton(t("今回だけ許可", "Allow this time"), (d, w) -> {
                    // Without this permission a search finds nothing and gives no error (probe, 2026-11-17).
                    if (checkSelfPermission(Manifest.permission.ACCESS_LOCAL_NETWORK) == PackageManager.PERMISSION_GRANTED) allowed.run();
                    else {
                        waiting = allowed;
                        requestPermissions(new String[] {Manifest.permission.ACCESS_LOCAL_NETWORK}, 1);
                    }
                }).show();
    }
    private Runnable waiting;

    @Override public void onRequestPermissionsResult(int code, String[] names, int[] results) {
        Runnable next = waiting;
        waiting = null;
        if (next == null) return;
        if (results.length == 1 && results[0] == PackageManager.PERMISSION_GRANTED) next.run();
        else start(t("Android の「付近のデバイス」が許可されていないため、何も送っていません。", "Android's Nearby devices permission is off, so nothing was sent."));
    }

    private void waitPage(String message) {
        page.removeAllViews();
        text(message, 22).setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        button(t("やめる", "Cancel"), v -> { stopAll(); start(null); });
        int mine = round;
        page.postDelayed(() -> {
            if (mine == round && session == null) { stopAll(); start(t("2 分たったので終わりました。", "Stopped after two minutes.")); }
        }, PairSession.MAX_MS);
    }

    private void show() {
        waitPage(t("この端末を表示しています…", "Showing this device…"));
        int mine = round;
        PairSession.Token token = new PairSession.Token(SystemClock::elapsedRealtime);
        background(() -> {
            ServerSocket own = new ServerSocket(0, 1);
            runOnUiThread(() -> {
                if (mine != round) { closeQuietly(own); return; }
                server = own;
                NsdServiceInfo info = new NsdServiceInfo();
                info.setServiceName("Awai"); // no device or owner name
                info.setServiceType(TYPE);
                info.setPort(own.getLocalPort());
                info.setAttribute("v", "1");
                info.setAttribute("t", HexFormat.of().formatHex(token.value));
                showing = new Registration();
                nsd.registerService(info, NsdManager.PROTOCOL_DNS_SD, getMainExecutor(), showing);
            });
            Socket peer = own.accept(); // one connection for one consent
            own.close();
            pair(mine, PairSession.show(peer, identity(), NONCES, SystemClock::elapsedRealtime, token));
        });
    }

    private void browse() {
        found.clear();
        waitPage(t("近くの端末を探しています…", "Looking for nearby devices…"));
        browsing = new Discovery();
        nsd.discoverServices(TYPE, NsdManager.PROTOCOL_DNS_SD, (Network) null, getMainExecutor(), browsing);
    }

    private void offer(NsdServiceInfo info) {
        byte[] raw = info.getAttributes().get("t"), version = info.getAttributes().get("v");
        String token = raw == null ? "" : new String(raw, StandardCharsets.US_ASCII);
        if (version == null || !"1".equals(new String(version, StandardCharsets.US_ASCII)) || !token.matches("[0-9a-f]{32}")) return;
        InetAddress address = null;
        for (InetAddress a : info.getHostAddresses()) if (local(a) && (address == null || a.getAddress().length == 4)) address = a;
        if (address == null || found.put(token, info) != null) return;
        InetSocketAddress to = new InetSocketAddress(address, info.getPort());
        String name = t("Awai の端末 ", "Awai device ") + mark(token);
        button(name, v -> consent(
                t(name + " に接続します。\n\n送るもの: 今回だけの鍵。相手が分かる情報は、両方で数字を確かめるまで送りません\n回数: 今回の 1 回",
                  "Connects to " + name + ".\n\nSent: a key for this time only. Nothing that identifies you before both sides checked the digits\nHow often: this once"),
                () -> connect(token, to, info.getNetwork())));
    }

    /** Only an address of the local network, never one on the internet. */
    static boolean local(InetAddress a) {
        byte[] b = a.getAddress();
        return a.isLinkLocalAddress() || a.isSiteLocalAddress() || b.length == 16 && (b[0] & 0xfe) == 0xfc;
    }

    private void connect(String token, InetSocketAddress to, Network network) {
        stopSearch();
        waitPage(t("接続しています…", "Connecting…"));
        int mine = round;
        background(() -> {
            Socket socket = new Socket();
            if (network != null) network.bindSocket(socket); // the network it was found on, not another one
            socket.connect(to, 10_000);
            pair(mine, PairSession.browse(socket, identity(), NONCES, SystemClock::elapsedRealtime, HexFormat.of().parseHex(token)));
        });
    }

    private void pair(int mine, PairSession next) throws PairSession.Refused {
        session = next;
        answered = false;
        if (mine != round) { next.close(); return; }
        String code = next.code();
        runOnUiThread(() -> {
            if (mine != round) return;
            stopSearch();
            page.removeAllViews();
            text(t("両方の画面に同じ数字が出ていますか？", "Do both screens show the same digits?"), 22);
            TextView digits = text(code.substring(0, 3) + " " + code.substring(3), 56);
            digits.setContentDescription(String.join(" ", code.split("")));
            button(t("同じ", "Same"), v -> answer(mine, next, true));
            button(t("違う", "Different"), v -> answer(mine, next, false));
        });
        try { next.awaitPeer(); } // so that this screen does not outlive the other one
        catch (PairSession.Refused refused) { if (!answered) throw refused; }
    }

    private void answer(int mine, PairSession current, boolean same) {
        answered = true;
        page.removeAllViews();
        text(same ? t("相手の確認を待っています…", "Waiting for the other device…") : t("終わっています…", "Stopping…"), 22);
        background(() -> {
            byte[] peer = current.confirm(same);
            String id = HexFormat.of().formatHex(PairSession.sha256(peer));
            links().edit().putLong(id, System.currentTimeMillis()).commit();
            runOnUiThread(() -> { if (mine == round) { stopAll(); start(t("ペアリングしました。", "Paired.")); } });
        });
    }

    private interface Work { void run() throws Exception; }

    private void background(Work work) {
        int mine = round;
        new Thread(() -> {
            String why;
            try { work.run(); return; }
            catch (PairSession.Refused refused) { why = reason(refused.why); }
            catch (Exception failed) { why = t("接続できませんでした。", "Could not connect."); }
            String message = why;
            runOnUiThread(() -> { if (mine == round) { stopAll(); start(message); } });
        }, "awai-nearby").start();
    }

    private String reason(PairSession.Refusal why) {
        return switch (why) {
            case NOT_APPROVED -> t("ペアリングをやめました。端末の情報は送っていません。", "Pairing stopped. Nothing about this device was sent.");
            case PEER_LEFT -> t("相手がやめたか、接続が切れました。ペアリングしていません。", "The other device stopped or the connection was lost. Not paired.");
            case EXPIRED -> t("2 分を過ぎたため、ペアリングしていません。", "More than two minutes passed. Not paired.");
            default -> t("相手を確かめられないため、ペアリングしていません。もう一度最初から行ってください。", "The other device could not be verified. Not paired. Start again from the beginning.");
        };
    }

    private SharedPreferences links() { return getSharedPreferences("links", MODE_PRIVATE); }
    private static String mark(String hex) { return hex.substring(0, 4).toUpperCase(java.util.Locale.ROOT); }
    private static void closeQuietly(java.io.Closeable c) { try { if (c != null) c.close(); } catch (java.io.IOException ignored) { } }

    private void stopSearch() {
        if (showing != null) try { nsd.unregisterService(showing); } catch (IllegalArgumentException already) { }
        if (browsing != null) try { nsd.stopServiceDiscovery(browsing); } catch (IllegalArgumentException already) { }
        showing = null;
        browsing = null;
    }

    private void stopAll() {
        round++;
        stopSearch();
        ServerSocket s = server;
        PairSession p = session;
        server = null;
        session = null;
        new Thread(() -> { closeQuietly(s); closeQuietly(p); }).start();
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
        @Override public void onRegistrationFailed(NsdServiceInfo info, int code) {
            if (showing == this) { stopAll(); start(t("この端末を表示できませんでした。", "Could not show this device.")); }
        }
        @Override public void onUnregistrationFailed(NsdServiceInfo info, int code) { }
        @Override public void onServiceRegistered(NsdServiceInfo info) { }
        @Override public void onServiceUnregistered(NsdServiceInfo info) { }
    }

    private final class Discovery implements NsdManager.DiscoveryListener {
        @Override public void onServiceFound(NsdServiceInfo info) {
            nsd.resolveService(info, getMainExecutor(), new NsdManager.ResolveListener() {
                @Override public void onResolveFailed(NsdServiceInfo failed, int code) { }
                @Override public void onServiceResolved(NsdServiceInfo resolved) { if (browsing == Discovery.this) offer(resolved); }
            });
        }
        @Override public void onServiceLost(NsdServiceInfo info) { }
        @Override public void onDiscoveryStarted(String type) { }
        @Override public void onDiscoveryStopped(String type) { }
        @Override public void onStopDiscoveryFailed(String type, int code) { }
        @Override public void onStartDiscoveryFailed(String type, int code) {
            if (browsing == this) { stopAll(); start(t("検索を始められませんでした。", "Could not start looking.")); }
        }
    }
}

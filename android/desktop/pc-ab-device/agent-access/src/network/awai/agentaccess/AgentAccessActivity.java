/*
 * AWAI-4341: Agent access.
 *
 * Shown once during setup (LineageOS SetupWizard device_specific step) and from Settings > System.
 * Nothing changes until the person at the screen presses "Turn on". Turning on:
 *   1. marks the current network as trusted for wireless debugging (Ethernet needs the
 *      frameworks-base-adb-ethernet.patch; on Wi-Fi the system asks to allow the network),
 *   2. switches developer options and wireless debugging on,
 *   3. once adbd's TLS server is up, starts pairing with a code and shows the code, the pairing
 *      address and the connect address on screen (AWAI-4349 item 1328).
 * While a lease is open, opening this screen (Settings or setup) starts a new pairing session, and
 * leaving it cancels the session, like Settings' "Pair device with pairing code" dialog.
 * "End session" revokes only ephemeral task keys (preserving enrolled controllers if paired).
 * "Turn off and forget agents" / "Forget enrolled controllers" unpairs every paired agent, clears
 * the authorized keys and switches wireless debugging off. adb over TCP 5555 is never touched.
 *
 * AWAI-4477 (ADR-0016 Phase 3) / AWAI-4581: "Turn on" opens a 30-minute lease (AgentLease).
 * Pairing broadcast ordering is handled by PairingSessionState so a pairing port arriving before
 * the pairing code (or duplicate code broadcasts) never resets mPairingPort to 0.
 * Esc x2 while a lease is active immediately triggers AgentLease.revokeEphemeral() with an audit
 * receipt while passing single Esc untouched.
 */
package network.awai.agentaccess;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.graphics.Typeface;
import android.debug.AdbManager;
import android.debug.IAdbManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.os.Handler;
import android.os.Looper;
import android.os.RemoteException;
import android.os.ServiceManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.text.TextUtils;
import android.util.Log;
import android.util.TypedValue;
import android.view.Gravity;
import android.view.KeyEvent;
import android.view.View;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.ScrollView;
import android.widget.TextView;

import java.net.Inet4Address;

public class AgentAccessActivity extends Activity {
    private static final String TAG = "AwaiAgentAccess";
    /** Must match AdbDebuggingManager.AWAI_ETHERNET_BSSID_PREFIX in frameworks-base-adb-ethernet.patch. */
    static final String ETHERNET_BSSID_PREFIX = "awai-ethernet:";
    static final String ACTION_SETUP = "org.lineageos.settings.device.SUW_SETTINGS";
    // Hidden framework constants, spelled out (Context.ADB_SERVICE, ADB_WIFI_ENABLED,
    // Manifest.permission.MANAGE_DEBUGGING).
    static final String ADB_SERVICE = "adb";
    static final String ADB_WIFI_ENABLED = "adb_wifi_enabled";
    static final String MANAGE_DEBUGGING = "android.permission.MANAGE_DEBUGGING";
    /** How often, and how long, to wait for the TLS server before starting a pairing session. */
    static final long READY_POLL_MS = 500;
    static final long READY_TIMEOUT_MS = 20_000;

    private final Handler mMain = new Handler(Looper.getMainLooper());
    private final Runnable mRetry = this::tryStartPairing;
    private final PairingSessionState mPairingState = new PairingSessionState();
    private final EscDoubleTapDetector mEscDetector = new EscDoubleTapDetector();
    private IAdbManager mAdb;
    private TextView mStatus;
    private TextView mCodeLabel;
    private TextView mCode;
    private TextView mPairing;
    private Button mNewCode;
    private Button mEndSession;
    private Button mForgetEnrolled;
    private long mReadyDeadline;
    private boolean mVisible;
    private boolean mReceiverRegistered;

    /**
     * AWAI-4349 item 1328 / AWAI-4581: pairing code, port and result arrive on
     * AdbManager.WIRELESS_DEBUG_PAIRING_RESULT_ACTION; TLS server state arrives on
     * WIRELESS_DEBUG_STATE_CHANGED_ACTION. PairingSessionState preserves the port regardless
     * of broadcast arrival order.
     */
    private final BroadcastReceiver mAdbReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(AdbManager.WIRELESS_STATUS_EXTRA, -1);
            if (AdbManager.WIRELESS_DEBUG_STATE_CHANGED_ACTION.equals(intent.getAction())) {
                if (status == AdbManager.WIRELESS_STATUS_CONNECTED) {
                    // Also after the 20 s wait ran out, e.g. the person answered the Wi-Fi prompt late.
                    if (mPairingState.wanted()) tryStartPairing(); else startPairingIfIdle();
                } else if (status == AdbManager.WIRELESS_STATUS_DISCONNECTED) {
                    mPairingState.onDisconnected();
                }
                showPairing();
                return;
            }
            if (status == AdbManager.WIRELESS_STATUS_PAIRING_CODE) {
                mPairingState.onPairingCode(intent.getStringExtra(AdbManager.WIRELESS_PAIRING_CODE_EXTRA));
            } else if (status == AdbManager.WIRELESS_STATUS_CONNECTED) {
                mPairingState.onPairingPort(intent.getIntExtra(AdbManager.WIRELESS_DEBUG_PORT_EXTRA, 0));
            } else if (status == AdbManager.WIRELESS_STATUS_SUCCESS) {
                mPairingState.onPairingSuccess();
                // Keep a fresh code on screen for the next agent while access is on.
                if (AgentLease.active(AgentAccessActivity.this)) requestPairing();
            } else if (status == AdbManager.WIRELESS_STATUS_FAIL
                    || status == AdbManager.WIRELESS_STATUS_CANCELLED) {
                // No automatic restart: a cancelled session also reports a failure on some trees.
                mPairingState.onPairingFailedOrCancelled();
            }
            showPairing();
        }
    };

    private boolean isSetup() {
        return ACTION_SETUP.equals(getIntent().getAction());
    }

    @Override
    protected void onCreate(Bundle savedInstanceState) {
        super.onCreate(savedInstanceState);
        // Tapjacking defense: no non-system overlay (including our own Layer B bar) over consent.
        getWindow().setHideOverlayWindows(true);
        mAdb = IAdbManager.Stub.asInterface(ServiceManager.getService(ADB_SERVICE));

        int pad = (int) (24 * getResources().getDisplayMetrics().density);
        LinearLayout column = new LinearLayout(this);
        column.setOrientation(LinearLayout.VERTICAL);
        column.setPadding(pad, pad, pad, pad);

        TextView title = new TextView(this);
        title.setText(R.string.title);
        title.setTextAppearance(android.R.style.TextAppearance_DeviceDefault_Headline);
        column.addView(title);

        TextView body = new TextView(this);
        body.setText(R.string.body);
        body.setPadding(0, pad / 2, 0, pad / 2);
        column.addView(body);

        mStatus = new TextView(this);
        mStatus.setTextAppearance(android.R.style.TextAppearance_DeviceDefault_Medium);
        mStatus.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        column.addView(mStatus);

        mCodeLabel = new TextView(this);
        mCodeLabel.setText(R.string.pairing_code_label);
        mCodeLabel.setPadding(0, pad / 2, 0, 0);
        column.addView(mCodeLabel);

        mCode = new TextView(this);
        mCode.setTextIsSelectable(true);
        mCode.setTypeface(Typeface.MONOSPACE, Typeface.BOLD);
        mCode.setTextSize(TypedValue.COMPLEX_UNIT_SP, 40);
        mCode.setLetterSpacing(0.15f);
        mCode.setAccessibilityLiveRegion(View.ACCESSIBILITY_LIVE_REGION_POLITE);
        column.addView(mCode);

        mPairing = new TextView(this);
        mPairing.setTextIsSelectable(true);
        mPairing.setTypeface(Typeface.MONOSPACE);
        mPairing.setPadding(0, pad / 2, 0, pad / 2);
        column.addView(mPairing);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.END);
        Button skip = button(isSetup() ? R.string.not_now : R.string.close, v -> done());
        mForgetEnrolled = button(R.string.forget_enrolled, v -> forgetEnrolled());
        mEndSession = button(R.string.end_session, v -> endSession());
        Button off = button(R.string.turn_off, v -> turnOff());
        mNewCode = button(R.string.new_code, v -> requestPairing());
        Button on = button(R.string.turn_on, v -> turnOn());
        buttons.addView(skip);
        buttons.addView(mForgetEnrolled);
        buttons.addView(mEndSession);
        buttons.addView(off);
        buttons.addView(mNewCode);
        buttons.addView(on);
        column.addView(buttons);

        ScrollView scroll = new ScrollView(this);
        scroll.addView(column);
        setContentView(scroll);
        refresh();
    }

    private Button button(int text, View.OnClickListener listener) {
        Button b = new Button(this);
        b.setText(text);
        // A consent button must not be pressed through an overlay.
        b.setFilterTouchesWhenObscured(true);
        b.setOnClickListener(listener);
        return b;
    }

    private boolean wirelessDebuggingOn() {
        return Settings.Global.getInt(getContentResolver(), ADB_WIFI_ENABLED, 0) == 1;
    }

    /** The adb TLS (connect) port, or 0 while the TLS server is not up. */
    private int connectPort() {
        try {
            return mAdb == null ? 0 : mAdb.getAdbWirelessPort();
        } catch (RemoteException | SecurityException e) {
            Log.w(TAG, "port unavailable", e);
            return 0;
        }
    }

    private void refresh() {
        boolean on = wirelessDebuggingOn();
        boolean lease = on && AgentLease.active(this);
        int enrolled = AgentLease.enrolledCount(this);
        StringBuilder status = new StringBuilder();
        if (!on) {
            status.append(getString(R.string.status_off));
        } else if (lease) {
            long minutes = (AgentLease.remainingMs(this) + 59_999) / 60_000;
            status.append(getString(R.string.status_on)).append('\n')
                    .append(getString(R.string.lease_remaining, minutes));
        } else {
            // On without a lease (e.g. from Developer options): a code needs the consent above.
            status.append(getString(R.string.status_on_no_lease));
        }
        if (enrolled > 0) {
            status.append('\n').append(getString(R.string.enrolled_controllers_active, enrolled));
        }
        int noteRes = noteToStringRes(mPairingState.note());
        if (noteRes != 0 && on) status.append('\n').append(getString(noteRes));
        mStatus.setText(status.toString());
        mNewCode.setVisibility(lease ? View.VISIBLE : View.GONE);
        mEndSession.setVisibility(lease && enrolled > 0 ? View.VISIBLE : View.GONE);
        mForgetEnrolled.setVisibility(enrolled > 0 ? View.VISIBLE : View.GONE);
        showPairing();
    }

    private static int noteToStringRes(PairingSessionState.Note note) {
        switch (note) {
            case PAIRED: return R.string.status_paired;
            case FAILED: return R.string.pairing_failed;
            case UNAVAILABLE: return R.string.pairing_unavailable;
            default: return 0;
        }
    }

    @Override
    protected void onStart() {
        super.onStart();
        mVisible = true;
        registerAdbReceiver();
    }

    @Override
    protected void onResume() {
        super.onResume();
        mEscDetector.reset();
        LeaseOverlayService.consentVisible(this, true);
        // Like Settings' "Pair device with pairing code" dialog: a session runs while this screen is
        // shown. Also when coming back from the system's Wi-Fi prompt.
        startPairingIfIdle();
        refresh();
    }

    /** Starts a session when none runs or waits, inside a lease the person agreed to on this screen. */
    private void startPairingIfIdle() {
        if (mVisible && !mPairingState.active() && !mPairingState.wanted() && wirelessDebuggingOn()
                && AgentLease.active(this)) {
            requestPairing();
        }
    }

    @Override
    protected void onPause() {
        LeaseOverlayService.consentVisible(this, false);
        super.onPause();
    }

    @Override
    protected void onStop() {
        mVisible = false;
        mPairingState.setWanted(false);
        mMain.removeCallbacks(mRetry);
        // The code is valid only while it is on screen.
        if (mPairingState.active()) {
            try {
                mAdb.disablePairing();
            } catch (RemoteException | SecurityException e) {
                Log.w(TAG, "disablePairing failed", e);
            }
        }
        mPairingState.clearPairing();
        unregisterAdbReceiver();
        super.onStop();
    }

    @Override
    public boolean dispatchKeyEvent(KeyEvent event) {
        if (event != null) {
            boolean triggered = EscStopPolicy.evaluateKeyEvent(
                    mEscDetector,
                    AgentLease.active(this),
                    event.getAction(),
                    event.getKeyCode(),
                    event.getRepeatCount(),
                    event.getEventTime());
            if (triggered) {
                endSessionWithReason(EscStopPolicy.REASON_ESC_X2, EscStopPolicy.TRIGGER_ACTIVITY);
                return true;
            }
        }
        return super.dispatchKeyEvent(event);
    }

    private void turnOn() {
        try {
            NetworkInfo net = currentNetwork();
            if (net == null) {
                mStatus.setText(R.string.status_no_network);
                return;
            }
            if (net.ethernet) {
                // Same trust record the system's "Always allow on this network" dialog writes.
                mAdb.allowWirelessDebugging(true, net.bssid, net.ssid);
            }
            Settings.Global.putInt(getContentResolver(), Settings.Global.DEVELOPMENT_SETTINGS_ENABLED, 1);
            Settings.Global.putInt(getContentResolver(), ADB_WIFI_ENABLED, 1);
            AgentLease.open(this);
            Log.i(TAG, "wireless debugging on");
        } catch (RemoteException | SecurityException e) {
            Log.e(TAG, "turn on failed", e);
            mStatus.setText(R.string.status_failed);
            return;
        }
        // AWAI-4349 item 1328: the pairing session starts once adbd's TLS server is up. Started
        // right after adb_wifi_enabled=1, the framework has no persist.adb.wifi.guid yet and the
        // pairing server never starts (no _adb-tls-pairing service, no port).
        requestPairing();
        refresh();
    }

    private void endSession() {
        endSessionWithReason("session-stopped", "consent-ui");
    }

    private void endSessionWithReason(String reason, String trigger) {
        mPairingState.setWanted(false);
        mMain.removeCallbacks(mRetry);
        AgentLease.revokeEphemeral(this, reason, trigger);
        mPairingState.clearPairing();
        mPairingState.setNote(PairingSessionState.Note.NONE);
        refresh();
    }

    private void turnOff() {
        endSessionWithReason("turned-off", "consent-ui");
    }

    private void forgetEnrolled() {
        mPairingState.setWanted(false);
        mMain.removeCallbacks(mRetry);
        AgentLease.forgetAll(this, "forgot-enrolled", "consent-ui");
        mPairingState.clearPairing();
        mPairingState.setNote(PairingSessionState.Note.NONE);
        refresh();
    }

    private void done() {
        if (isSetup()) setResult(RESULT_OK);
        finish();
    }

    /** Asks for a new pairing session; it starts when wireless debugging is ready. */
    private void requestPairing() {
        mPairingState.requestPairing();
        mReadyDeadline = SystemClock.elapsedRealtime() + READY_TIMEOUT_MS;
        tryStartPairing();
    }

    private void tryStartPairing() {
        mMain.removeCallbacks(mRetry);
        if (!mPairingState.wanted() || !mVisible) return;
        if (!AgentLease.active(this)) {
            mPairingState.setWanted(false);
            return;
        }
        if (wirelessDebuggingOn() && connectPort() > 0) {
            mPairingState.setWanted(false);
            try {
                mAdb.enablePairingByPairingCode();
                mPairingState.setActive(true);
                if (mPairingState.note() != PairingSessionState.Note.PAIRED) {
                    mPairingState.setNote(PairingSessionState.Note.NONE);
                }
                Log.i(TAG, "pairing session requested");
            } catch (RemoteException | SecurityException e) {
                Log.e(TAG, "pairing start failed", e);
                mPairingState.setNote(PairingSessionState.Note.UNAVAILABLE);
            }
        } else if (SystemClock.elapsedRealtime() < mReadyDeadline) {
            // On an untrusted Wi-Fi the system asks first; WIRELESS_DEBUG_STATE_CHANGED or onStart
            // resumes this after the person answers.
            mMain.postDelayed(mRetry, READY_POLL_MS);
        } else {
            mPairingState.setWanted(false);
            mPairingState.setNote(PairingSessionState.Note.UNAVAILABLE);
        }
        refresh();
    }

    private void registerAdbReceiver() {
        if (mReceiverRegistered) return;
        IntentFilter filter = new IntentFilter(AdbManager.WIRELESS_DEBUG_PAIRING_RESULT_ACTION);
        filter.addAction(AdbManager.WIRELESS_DEBUG_STATE_CHANGED_ACTION);
        // Only a sender holding MANAGE_DEBUGGING (the system) can deliver these.
        registerReceiver(mAdbReceiver, filter, MANAGE_DEBUGGING, null, Context.RECEIVER_EXPORTED);
        mReceiverRegistered = true;
    }

    private void unregisterAdbReceiver() {
        if (!mReceiverRegistered) return;
        unregisterReceiver(mAdbReceiver);
        mReceiverRegistered = false;
    }

    /** Shows the code, the pairing address and the connect address. No code is logged. */
    private void showPairing() {
        boolean on = wirelessDebuggingOn();
        NetworkInfo net = on ? currentNetwork() : null;
        String host = net == null ? "?" : net.ipv4;
        int connect = on ? connectPort() : 0;
        String code = mPairingState.code();
        boolean waiting = on && (mPairingState.wanted() || (mPairingState.active() && code == null));
        if (code != null) {
            mCodeLabel.setVisibility(View.VISIBLE);
            mCode.setVisibility(View.VISIBLE);
            mCode.setText(code);
            // Read digit by digit.
            mCode.setContentDescription(TextUtils.join(" ", code.split("")));
        } else if (waiting) {
            mCodeLabel.setVisibility(View.VISIBLE);
            mCode.setVisibility(View.VISIBLE);
            mCode.setText("");
            mCode.setContentDescription(null);
        } else {
            mCodeLabel.setVisibility(View.GONE);
            mCode.setVisibility(View.GONE);
        }
        mPairing.setText(mPairingState.formatPairingLines(host, connect, waiting, pairingLabels(this)));
    }

    static PairingSessionState.Labels pairingLabels(Context c) {
        return new PairingSessionState.Labels(
                c.getString(R.string.pairing_starting),
                c.getString(R.string.pairing_address, "%1$s"),
                c.getString(R.string.connect_address, "%1$s"),
                c.getString(R.string.pair_line, "%1$s", "%2$s"),
                c.getString(R.string.connect_line, "%1$s"));
    }

    /** The lines under the code: pairing address, connect address, then the two adb commands. */
    static String pairingLines(Context c, String host, String code, int pairingPort, int connectPort,
            boolean waiting) {
        PairingSessionState state = new PairingSessionState();
        if (code != null) state.onPairingCode(code);
        if (pairingPort > 0) state.onPairingPort(pairingPort);
        return state.formatPairingLines(host, connectPort, waiting, pairingLabels(c));
    }

    /** The active network: Wi-Fi when connected, otherwise the first Ethernet network with IPv4. */
    private NetworkInfo currentNetwork() {
        ConnectivityManager cm = getSystemService(ConnectivityManager.class);
        NetworkInfo ethernet = null;
        for (Network n : cm.getAllNetworks()) {
            NetworkCapabilities caps = cm.getNetworkCapabilities(n);
            LinkProperties lp = cm.getLinkProperties(n);
            if (caps == null || lp == null) continue;
            String ipv4 = null;
            for (LinkAddress a : lp.getLinkAddresses()) {
                if (a.getAddress() instanceof Inet4Address && !a.getAddress().isLoopbackAddress()) {
                    ipv4 = a.getAddress().getHostAddress();
                }
            }
            if (ipv4 == null) continue;
            if (caps.hasTransport(NetworkCapabilities.TRANSPORT_WIFI)) {
                return new NetworkInfo(false, null, null, ipv4);
            }
            if (ethernet == null && caps.hasTransport(NetworkCapabilities.TRANSPORT_ETHERNET)) {
                String iface = lp.getInterfaceName();
                ethernet = new NetworkInfo(true, ETHERNET_BSSID_PREFIX + iface, "Ethernet " + iface, ipv4);
            }
        }
        return ethernet;
    }

    @Override
    protected void onDestroy() {
        mMain.removeCallbacks(mRetry);
        unregisterAdbReceiver();
        super.onDestroy();
    }

    @Override
    public void onBackPressed() {
        done();
    }

    private static final class NetworkInfo {
        final boolean ethernet;
        final String bssid;
        final String ssid;
        final String ipv4;

        NetworkInfo(boolean ethernet, String bssid, String ssid, String ipv4) {
            this.ethernet = ethernet;
            this.bssid = bssid;
            this.ssid = ssid;
            this.ipv4 = ipv4;
        }
    }
}

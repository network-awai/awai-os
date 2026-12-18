/*
 * AWAI-4341: Agent access.
 *
 * Shown once during setup (LineageOS SetupWizard device_specific step) and from Settings > System.
 * Nothing changes until the person at the screen presses "Turn on". Turning on:
 *   1. marks the current network as trusted for wireless debugging (Ethernet needs the
 *      frameworks-base-adb-ethernet.patch; on Wi-Fi the system asks to allow the network),
 *   2. switches developer options and wireless debugging on,
 *   3. starts pairing with a code and shows the code, address and pairing port on screen.
 * "Turn off and forget agents" unpairs every paired agent, clears the authorized keys and
 * switches wireless debugging off. adb over TCP 5555 is never touched (it stays closed in user builds).
 *
 * AWAI-4477 (ADR-0016 Phase 3): "Turn on" opens a 30-minute lease (AgentLease). The lease ends on
 * its alarm, on Stop in the Layer B overlay/notification (LeaseOverlayService), or on reboot, and
 * ending it revokes exactly like "Turn off and forget agents". While this consent screen is shown,
 * the system hides every non-system overlay (setHideOverlayWindows) and the buttons still ignore
 * obscured touches.
 */
package network.awai.agentaccess;

import android.app.Activity;
import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.debug.AdbManager;
import android.debug.IAdbManager;
import android.net.ConnectivityManager;
import android.net.LinkAddress;
import android.net.LinkProperties;
import android.net.Network;
import android.net.NetworkCapabilities;
import android.os.Bundle;
import android.os.RemoteException;
import android.os.ServiceManager;
import android.provider.Settings;
import android.util.Log;
import android.view.Gravity;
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

    private IAdbManager mAdb;
    private TextView mStatus;
    private TextView mPairing;
    private String mPairingCode;
    private int mPairingPort;
    private boolean mReceiverRegistered;

    private final BroadcastReceiver mPairingReceiver = new BroadcastReceiver() {
        @Override
        public void onReceive(Context context, Intent intent) {
            int status = intent.getIntExtra(AdbManager.WIRELESS_STATUS_EXTRA, -1);
            if (status == AdbManager.WIRELESS_STATUS_PAIRING_CODE) {
                mPairingCode = intent.getStringExtra(AdbManager.WIRELESS_PAIRING_CODE_EXTRA);
            } else if (status == AdbManager.WIRELESS_STATUS_CONNECTED) {
                mPairingPort = intent.getIntExtra(AdbManager.WIRELESS_DEBUG_PORT_EXTRA, 0);
            } else if (status == AdbManager.WIRELESS_STATUS_SUCCESS) {
                mPairingCode = null;
                mPairingPort = 0;
                mStatus.setText(R.string.status_paired);
            } else if (status == AdbManager.WIRELESS_STATUS_FAIL
                    || status == AdbManager.WIRELESS_STATUS_CANCELLED) {
                mPairingCode = null;
                mPairingPort = 0;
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
        column.addView(mStatus);

        mPairing = new TextView(this);
        mPairing.setTextIsSelectable(true);
        mPairing.setTypeface(android.graphics.Typeface.MONOSPACE);
        mPairing.setPadding(0, pad / 2, 0, pad / 2);
        column.addView(mPairing);

        LinearLayout buttons = new LinearLayout(this);
        buttons.setGravity(Gravity.END);
        Button skip = button(isSetup() ? R.string.not_now : R.string.close, v -> done());
        Button off = button(R.string.turn_off, v -> turnOff());
        Button on = button(R.string.turn_on, v -> turnOn());
        buttons.addView(skip);
        buttons.addView(off);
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

    private void refresh() {
        if (wirelessDebuggingOn() && AgentLease.active(this)) {
            long minutes = (AgentLease.remainingMs(this) + 59_999) / 60_000;
            mStatus.setText(getString(R.string.status_on) + "\n" + getString(R.string.lease_remaining, minutes));
        } else {
            mStatus.setText(wirelessDebuggingOn() ? R.string.status_on : R.string.status_off);
        }
        showPairing();
    }

    @Override
    protected void onResume() {
        super.onResume();
        LeaseOverlayService.consentVisible(this, true);
        refresh();
    }

    @Override
    protected void onPause() {
        LeaseOverlayService.consentVisible(this, false);
        super.onPause();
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
            registerPairingReceiver();
            mAdb.enablePairingByPairingCode();
            AgentLease.open(this);
            Log.i(TAG, "wireless debugging on, pairing started on " + net.ssid);
        } catch (RemoteException | SecurityException e) {
            Log.e(TAG, "turn on failed", e);
            mStatus.setText(R.string.status_failed);
            return;
        }
        refresh();
    }

    private void turnOff() {
        AgentLease.revoke(this, "turned-off");
        mPairingCode = null;
        mPairingPort = 0;
        refresh();
    }

    private void done() {
        if (isSetup()) setResult(RESULT_OK);
        finish();
    }

    private void registerPairingReceiver() {
        if (mReceiverRegistered) return;
        // Only a sender holding MANAGE_DEBUGGING (the system) can deliver this.
        registerReceiver(mPairingReceiver,
                new IntentFilter(AdbManager.WIRELESS_DEBUG_PAIRING_RESULT_ACTION),
                MANAGE_DEBUGGING, null, Context.RECEIVER_EXPORTED);
        mReceiverRegistered = true;
    }

    private void showPairing() {
        if (!wirelessDebuggingOn()) {
            mPairing.setText("");
            return;
        }
        NetworkInfo net = currentNetwork();
        String address = net == null ? "?" : net.ipv4;
        StringBuilder sb = new StringBuilder();
        try {
            int port = mAdb.getAdbWirelessPort();
            if (port > 0) sb.append(getString(R.string.connect_line, address + ":" + port)).append('\n');
        } catch (RemoteException e) {
            Log.w(TAG, "port unavailable", e);
        }
        if (mPairingCode != null && mPairingPort > 0) {
            sb.append(getString(R.string.pair_line, address + ":" + mPairingPort, mPairingCode));
        } else if (mPairingCode != null) {
            sb.append(getString(R.string.pair_code_only, mPairingCode));
        }
        mPairing.setText(sb.toString());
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
                if (a.getAddress() instanceof Inet4Address) ipv4 = a.getAddress().getHostAddress();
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
        if (mReceiverRegistered) unregisterReceiver(mPairingReceiver);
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

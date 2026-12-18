/*
 * AWAI-4477 (ADR-0016 Phase 3): time-boxed agent access lease.
 *
 * Turning agent access on now opens a lease of LEASE_MS. When the lease ends (alarm), the
 * person presses Stop on the Layer B overlay or notification, or the unit reboots, access is
 * revoked the same way as "Turn off and forget agents". Extending a lease needs the consent
 * screen again; nothing here can start or extend a lease without it.
 *
 * State is kept in device-protected preferences so the boot receiver can read it before the
 * user unlocks. Only times and a flag are stored: no keys, codes or addresses.
 */
package network.awai.agentaccess;

import android.app.AlarmManager;
import android.app.PendingIntent;
import android.content.Context;
import android.content.Intent;
import android.content.SharedPreferences;
import android.debug.FingerprintAndPairDevice;
import android.debug.IAdbManager;
import android.os.RemoteException;
import android.os.ServiceManager;
import android.os.SystemClock;
import android.provider.Settings;
import android.util.Log;

final class AgentLease {
    private static final String TAG = "AwaiAgentLease";
    static final long LEASE_MS = 30L * 60L * 1000L;
    static final String ACTION_EXPIRE = "network.awai.agentaccess.action.LEASE_EXPIRE";
    private static final String PREFS = "agent_lease";
    private static final String KEY_ACTIVE = "active";
    private static final String KEY_STARTED_WALL = "started_wall_ms";
    private static final String KEY_UNTIL_ELAPSED = "until_elapsed_ms";
    private static final String KEY_BOOT = "boot_count";
    private static final String KEY_LAST_END = "last_end_reason";

    private AgentLease() {}

    private static SharedPreferences prefs(Context context) {
        return context.createDeviceProtectedStorageContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static int bootCount(Context context) {
        return Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
    }

    /** Opens a new lease. Call only from the consent screen after "Turn on" succeeded. */
    static void open(Context context) {
        long until = SystemClock.elapsedRealtime() + LEASE_MS;
        prefs(context).edit()
                .putBoolean(KEY_ACTIVE, true)
                .putLong(KEY_STARTED_WALL, System.currentTimeMillis())
                .putLong(KEY_UNTIL_ELAPSED, until)
                .putInt(KEY_BOOT, bootCount(context))
                .remove(KEY_LAST_END)
                .commit();
        AlarmManager alarms = context.getSystemService(AlarmManager.class);
        alarms.setExactAndAllowWhileIdle(AlarmManager.ELAPSED_REALTIME_WAKEUP, until, expiry(context));
        LeaseOverlayService.show(context);
        Log.i(TAG, "lease opened for " + (LEASE_MS / 60000) + " min");
    }

    /** True only while a lease from this boot has time left. */
    static boolean active(Context context) {
        SharedPreferences p = prefs(context);
        return p.getBoolean(KEY_ACTIVE, false)
                && p.getInt(KEY_BOOT, -2) == bootCount(context)
                && remainingMs(context) > 0;
    }

    static long remainingMs(Context context) {
        long left = prefs(context).getLong(KEY_UNTIL_ELAPSED, 0) - SystemClock.elapsedRealtime();
        return Math.max(0, left);
    }

    static String lastEndReason(Context context) {
        return prefs(context).getString(KEY_LAST_END, "none");
    }

    static boolean marked(Context context) {
        return prefs(context).getBoolean(KEY_ACTIVE, false);
    }

    /**
     * Ends the lease and revokes every agent: stops pairing, unpairs, clears authorized keys and
     * switches wireless debugging off. Safe to call more than once.
     */
    static void revoke(Context context, String reason) {
        IAdbManager adb = IAdbManager.Stub.asInterface(ServiceManager.getService(AgentAccessActivity.ADB_SERVICE));
        try {
            if (adb != null) {
                adb.disablePairing();
                FingerprintAndPairDevice[] paired = adb.getPairedDevices();
                if (paired != null) {
                    for (FingerprintAndPairDevice d : paired) adb.unpairDevice(d.keyFingerprint);
                }
                adb.clearDebuggingKeys();
            }
        } catch (RemoteException | SecurityException e) {
            Log.e(TAG, "revoke failed", e);
        }
        Settings.Global.putInt(context.getContentResolver(), AgentAccessActivity.ADB_WIFI_ENABLED, 0);
        prefs(context).edit()
                .putBoolean(KEY_ACTIVE, false)
                .putLong(KEY_UNTIL_ELAPSED, 0)
                .putString(KEY_LAST_END, reason)
                .commit();
        context.getSystemService(AlarmManager.class).cancel(expiry(context));
        LeaseOverlayService.dismiss(context);
        Log.i(TAG, "lease ended (" + reason + "), agents forgotten");
    }

    private static PendingIntent expiry(Context context) {
        Intent i = new Intent(ACTION_EXPIRE).setClass(context, LeaseReceiver.class);
        return PendingIntent.getBroadcast(context, 0, i,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}

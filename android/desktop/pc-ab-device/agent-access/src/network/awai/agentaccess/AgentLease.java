/*
 * AWAI-4477 (ADR-0016 Phase 3) / AWAI-4581: time-boxed agent access lease with
 * dual-tier Enrolled Controller vs Ephemeral AgentLease separation and a bounded,
 * hash-chained, ADR-0093-redacted audit ledger.
 *
 * Turning agent access on opens a lease of LEASE_MS (30 min). When the lease ends (alarm),
 * the person presses Stop on the Layer B overlay or notification, double-taps Esc (Esc x2),
 * or the unit reboots, revokeEphemeral() delegates to EnrolledControllerPolicy:
 *   - If valid, non-revoked, unexpired enrolled controller keys are currently paired, only
 *     ephemeral (non-enrolled) keys are unpaired and wireless debugging stays available.
 *   - If ZERO valid enrolled controllers remain paired, it fails closed to full wipe:
 *     unpairs all devices, calls clearDebuggingKeys(), and sets adb_wifi_enabled=0.
 *
 * Explicit owner action forgetAll() / forgetEnrolledController() clears enrolled controller
 * records immediately and writes a hash-chained audit receipt.
 *
 * State is kept in device-protected preferences so the boot receiver can read it before the
 * user unlocks. Only metadata, fingerprints, digests, and timestamps are stored: never
 * private keys, pairing codes, or addresses.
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

import java.util.ArrayList;
import java.util.List;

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
    private static final String KEY_ENROLLED_CONTROLLERS = "enrolled_controllers";
    private static final String KEY_AUDIT_LEDGER = "audit_ledger";

    private AgentLease() {}

    private static SharedPreferences prefs(Context context) {
        return context.createDeviceProtectedStorageContext()
                .getSharedPreferences(PREFS, Context.MODE_PRIVATE);
    }

    private static int bootCount(Context context) {
        return Settings.Global.getInt(context.getContentResolver(), Settings.Global.BOOT_COUNT, -1);
    }

    private static IAdbManager adbService() {
        return IAdbManager.Stub.asInterface(ServiceManager.getService(AgentAccessActivity.ADB_SERVICE));
    }

    private static List<String> pairedFingerprints(IAdbManager adb) {
        List<String> out = new ArrayList<>();
        if (adb == null) return out;
        try {
            FingerprintAndPairDevice[] paired = adb.getPairedDevices();
            if (paired != null) {
                for (FingerprintAndPairDevice d : paired) {
                    if (d != null && d.keyFingerprint != null) {
                        out.add(d.keyFingerprint);
                    }
                }
            }
        } catch (RemoteException | SecurityException e) {
            Log.w(TAG, "getPairedDevices failed", e);
        }
        return out;
    }

    private static List<EnrolledControllerPolicy.ControllerRecord> loadEnrolled(SharedPreferences p) {
        return EnrolledControllerPolicy.deserializeAll(p.getString(KEY_ENROLLED_CONTROLLERS, ""));
    }

    private static void appendAudit(
            SharedPreferences p,
            String event,
            String reason,
            String scope,
            String trigger,
            int preservedEnrolledCount,
            int revokedEphemeralCount) {
        List<LeaseAuditLedger.Entry> existing =
                LeaseAuditLedger.deserializeAll(p.getString(KEY_AUDIT_LEDGER, ""));
        List<LeaseAuditLedger.Entry> updated = LeaseAuditLedger.append(
                existing,
                System.currentTimeMillis(),
                SystemClock.elapsedRealtime(),
                event,
                reason,
                scope,
                trigger,
                preservedEnrolledCount,
                revokedEphemeralCount);
        p.edit().putString(KEY_AUDIT_LEDGER, LeaseAuditLedger.serializeAll(updated)).commit();
    }

    /** Opens a new lease. Call only from the consent screen after "Turn on" succeeded. */
    static void open(Context context) {
        long until = SystemClock.elapsedRealtime() + LEASE_MS;
        SharedPreferences p = prefs(context);
        p.edit()
                .putBoolean(KEY_ACTIVE, true)
                .putLong(KEY_STARTED_WALL, System.currentTimeMillis())
                .putLong(KEY_UNTIL_ELAPSED, until)
                .putInt(KEY_BOOT, bootCount(context))
                .remove(KEY_LAST_END)
                .commit();
        appendAudit(p, "lease-opened", "consent-turn-on", "ephemeral-lease", "consent-ui",
                enrolledCount(context), 0);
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

    static int enrolledCount(Context context) {
        long now = System.currentTimeMillis();
        int count = 0;
        for (EnrolledControllerPolicy.ControllerRecord r : loadEnrolled(prefs(context))) {
            if (r.isActiveAt(now)) count++;
        }
        return count;
    }

    static int auditEntryCount(Context context) {
        return LeaseAuditLedger.deserializeAll(prefs(context).getString(KEY_AUDIT_LEDGER, "")).size();
    }

    static String lastAuditReceiptSha256(Context context) {
        List<LeaseAuditLedger.Entry> entries =
                LeaseAuditLedger.deserializeAll(prefs(context).getString(KEY_AUDIT_LEDGER, ""));
        return entries.isEmpty() ? LeaseAuditLedger.GENESIS_HASH : entries.get(entries.size() - 1).receiptSha256;
    }

    /** Registers an owner-approved enrolled controller metadata pin (never a private key). */
    static boolean enrollController(
            Context context,
            String controllerId,
            String keyFingerprint,
            String dangoScopeDigest,
            String dangoCaveatDigest,
            long expiresAtWallMs) {
        long now = System.currentTimeMillis();
        EnrolledControllerPolicy.ControllerRecord rec = new EnrolledControllerPolicy.ControllerRecord(
                controllerId, keyFingerprint, dangoScopeDigest, dangoCaveatDigest, now, expiresAtWallMs, false);
        if (!rec.isValidRecord()) {
            return false;
        }
        SharedPreferences p = prefs(context);
        List<EnrolledControllerPolicy.ControllerRecord> updated = new ArrayList<>();
        for (EnrolledControllerPolicy.ControllerRecord existing : loadEnrolled(p)) {
            if (!existing.controllerId.equals(rec.controllerId)) {
                updated.add(existing);
            }
        }
        updated.add(rec);
        p.edit().putString(KEY_ENROLLED_CONTROLLERS, EnrolledControllerPolicy.serializeAll(updated)).commit();
        appendAudit(p, "controller-enrolled", "owner-enroll", "enrolled-controller", "owner-action",
                enrolledCount(context), 0);
        return true;
    }

    /** Revokes one enrolled controller and fails closed if zero valid enrolled controllers remain. */
    static void forgetEnrolledController(Context context, String controllerId, String trigger) {
        SharedPreferences p = prefs(context);
        long now = System.currentTimeMillis();
        List<EnrolledControllerPolicy.ControllerRecord> existing = loadEnrolled(p);
        List<EnrolledControllerPolicy.ControllerRecord> remaining = new ArrayList<>();
        for (EnrolledControllerPolicy.ControllerRecord r : existing) {
            if (!r.controllerId.equals(controllerId)) {
                remaining.add(r);
            }
        }
        IAdbManager adb = adbService();
        List<String> paired = pairedFingerprints(adb);
        EnrolledControllerPolicy.RevocationPlan plan = EnrolledControllerPolicy.planRevocation(
                paired, existing, now, EnrolledControllerPolicy.RevocationMode.FORGET_SINGLE_CONTROLLER, controllerId);
        applyRevocationPlan(context, adb, plan, "forgot-controller", "enrolled-controller", trigger);
        p.edit().putString(KEY_ENROLLED_CONTROLLERS, EnrolledControllerPolicy.serializeAll(remaining)).commit();
    }

    /**
     * Ends the ephemeral lease and unpairs only non-enrolled keys when a valid enrolled controller
     * remains paired; otherwise fails closed to clearing all keys and disabling wireless debugging.
     */
    static void revokeEphemeral(Context context, String reason, String trigger) {
        SharedPreferences p = prefs(context);
        long now = System.currentTimeMillis();
        IAdbManager adb = adbService();
        List<String> paired = pairedFingerprints(adb);
        List<EnrolledControllerPolicy.ControllerRecord> enrolled = loadEnrolled(p);
        EnrolledControllerPolicy.RevocationPlan plan = EnrolledControllerPolicy.planRevocation(
                paired, enrolled, now, EnrolledControllerPolicy.RevocationMode.EPHEMERAL_LEASE_ONLY);
        applyRevocationPlan(context, adb, plan, reason, "ephemeral-lease", trigger);
        p.edit()
                .putBoolean(KEY_ACTIVE, false)
                .putLong(KEY_UNTIL_ELAPSED, 0)
                .putString(KEY_LAST_END, reason)
                .commit();
        context.getSystemService(AlarmManager.class).cancel(expiry(context));
        LeaseOverlayService.dismiss(context);
        Log.i(TAG, "lease ended (" + reason + "), preservedEnrolled="
                + plan.preservedEnrolledFingerprints.size()
                + ", revokedEphemeral=" + plan.fingerprintsToUnpair.size()
                + ", clearedAll=" + plan.clearAllDebuggingKeys);
    }

    /** Ends the ephemeral lease using the dual-tier policy (default path for Stop/expiry/reboot). */
    static void revoke(Context context, String reason) {
        revokeEphemeral(context, reason, reason);
    }

    /** Explicitly forgets all enrolled controllers and ephemeral agents, turning wireless debugging off. */
    static void forgetAll(Context context, String reason, String trigger) {
        SharedPreferences p = prefs(context);
        IAdbManager adb = adbService();
        List<String> paired = pairedFingerprints(adb);
        EnrolledControllerPolicy.RevocationPlan plan = EnrolledControllerPolicy.planRevocation(
                paired, loadEnrolled(p), System.currentTimeMillis(),
                EnrolledControllerPolicy.RevocationMode.FORGET_ALL);
        applyRevocationPlan(context, adb, plan, reason, "all-agents", trigger);
        p.edit()
                .putBoolean(KEY_ACTIVE, false)
                .putLong(KEY_UNTIL_ELAPSED, 0)
                .putString(KEY_LAST_END, reason)
                .remove(KEY_ENROLLED_CONTROLLERS)
                .commit();
        context.getSystemService(AlarmManager.class).cancel(expiry(context));
        LeaseOverlayService.dismiss(context);
        Log.i(TAG, "all agents and enrolled controllers forgotten (" + reason + ")");
    }

    private static void applyRevocationPlan(
            Context context,
            IAdbManager adb,
            EnrolledControllerPolicy.RevocationPlan plan,
            String reason,
            String scope,
            String trigger) {
        try {
            if (adb != null) {
                adb.disablePairing();
                for (String fp : plan.fingerprintsToUnpair) {
                    if (fp != null && !fp.isEmpty()) {
                        adb.unpairDevice(fp);
                    }
                }
                if (plan.clearAllDebuggingKeys) {
                    adb.clearDebuggingKeys();
                }
            }
        } catch (RemoteException | SecurityException e) {
            Log.e(TAG, "revoke failed", e);
        }
        if (!plan.preserveWirelessDebugging) {
            Settings.Global.putInt(context.getContentResolver(), AgentAccessActivity.ADB_WIFI_ENABLED, 0);
        }
        appendAudit(
                prefs(context),
                plan.preserveWirelessDebugging ? "ephemeral-revoked-enrolled-preserved" : "all-revoked",
                reason,
                scope,
                trigger,
                plan.preservedEnrolledFingerprints.size(),
                plan.fingerprintsToUnpair.size());
    }

    private static PendingIntent expiry(Context context) {
        Intent i = new Intent(ACTION_EXPIRE).setClass(context, LeaseReceiver.class);
        return PendingIntent.getBroadcast(context, 0, i,
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
    }
}

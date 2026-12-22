package network.itonami.app;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.content.pm.PermissionInfo;
import android.database.Cursor;
import android.net.Uri;
import android.os.Bundle;

/**
 * Read-only Manimani readiness probe for AwaiHome (AWAI-4534 / AWAI-4683).
 * Answers only {"state": "loaded"|"stored"|"missing"} to the pinned Home package
 * when the signed offline Murakumo pairing is intact.
 */
public final class ManimaniReadinessProvider extends ContentProvider {
    private static final String HOME = "network.awai.home";
    private static final String MODEL = "network.awai.murakumo";
    private static final String INFERENCE = "network.awai.permission.LOCAL_INFERENCE";
    private static final String METHOD = "manimani-readiness-v1";
    private static final String STATE = "state";

    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String arg, Bundle extras) {
        Context c = getContext();
        if (c == null) return null;
        if (!METHOD.equals(method) || arg != null || extras != null) {
            throw new IllegalArgumentException("unsupported-operation");
        }
        String caller = getCallingPackage();
        if (!HOME.equals(caller) || !"network.itonami.app".equals(c.getPackageName())
                || !SessionPublishers.trusted(c, HOME) || !SessionPublishers.trusted(c, MODEL)) {
            throw new SecurityException("caller-denied");
        }
        try {
            PackageManager pm = c.getPackageManager();
            PermissionInfo permission = pm.getPermissionInfo(INFERENCE, 0);
            if (!MODEL.equals(permission.packageName)
                    || permission.getProtection() != PermissionInfo.PROTECTION_SIGNATURE
                    || permission.getProtectionFlags() != 0
                    || pm.checkSignatures(c.getPackageName(), MODEL) != PackageManager.SIGNATURE_MATCH
                    || c.checkSelfPermission(INFERENCE) != PackageManager.PERMISSION_GRANTED) {
                throw new SecurityException("caller-denied");
            }
            Bundle reply = c.getContentResolver().call(Uri.parse("content://" + MODEL + ".engine"), METHOD, null, null);
            String state = reply != null ? reply.getString(STATE) : null;
            if ("loaded".equals(state) || "stored".equals(state) || "missing".equals(state)) {
                Bundle out = new Bundle(1);
                out.putString(STATE, state);
                return out;
            }
            return null;
        } catch (SecurityException denied) {
            throw denied;
        } catch (PackageManager.NameNotFoundException | RuntimeException unavailable) {
            return null;
        }
    }

    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String sortOrder) {
        throw new SecurityException("unsupported");
    }
    @Override public String getType(Uri uri) { return null; }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new SecurityException("unsupported"); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) {
        throw new SecurityException("unsupported");
    }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new SecurityException("unsupported"); }
}

package network.awai.home;

import android.content.ContentProvider;
import android.content.ContentValues;
import android.content.Context;
import android.content.pm.PackageManager;
import android.database.Cursor;
import android.net.Uri;
import android.os.Binder;
import android.os.Bundle;
import network.awai.platform.AccountGate;
import network.awai.platform.AccountGate.Action;
import network.awai.platform.AccountGate.Decision;

/** Same Android user, exact package, same-signer IPC for native control points. */
public final class AccountEligibilityProvider extends ContentProvider {
    @Override public boolean onCreate() { return true; }

    @Override public Bundle call(String method, String id, Bundle target) {
        final Context context = getContext();
        if (!AccountGate.METHOD.equals(method) || context == null || target == null ||
                id == null || id.length() > 160 || !id.matches("[a-z][a-z0-9]*(\\.[a-z][a-z0-9]*)+")) return null;
        final String caller;
        try {
            caller = getCallingPackage();
            if ((!AccountGate.STORE.equals(caller) && !AccountGate.TORIHIKI.equals(caller)) ||
                    !trusted(context, caller)) return null;
        } catch (Exception unauthorized) {
            return null;
        }
        try {
            Action action = Action.valueOf(target.getString("action"));
            boolean allowed = action == Action.USE
                    ? AccountGate.TORIHIKI.equals(caller) && caller.equals(id)
                    : AccountGate.STORE.equals(caller);
            if (!allowed) return null;
            AccountEligibility.Rule rule = AccountEligibility.rule(
                    id, action, target.getLong("version"), target.getString("digest"));
            if (rule == null) return response(Decision.UNCLASSIFIED);
            String key = HostAccountProvider.profileKey(context);
            return response(AccountEligibility.evaluate(AccountProfile.load(context, key), rule, System.currentTimeMillis()));
        } catch (InterruptedException interrupted) {
            Thread.currentThread().interrupt();
            return response(Decision.UNAVAILABLE);
        } catch (Exception unavailable) {
            return response(Decision.UNAVAILABLE);
        }
    }

    private static boolean trusted(Context context, String caller) throws PackageManager.NameNotFoundException {
        PackageManager pm = context.getPackageManager();
        int uid = Binder.getCallingUid();
        return pm.getApplicationInfo(caller, 0).uid == uid &&
                pm.checkSignatures(uid, android.os.Process.myUid()) == PackageManager.SIGNATURE_MATCH;
    }

    private static Bundle response(Decision decision) {
        Bundle result = new Bundle();
        result.putString("decision", decision.name());
        return result;
    }

    @Override public String getType(Uri uri) { throw new UnsupportedOperationException(); }
    @Override public Cursor query(Uri uri, String[] projection, String selection, String[] args, String order) { throw new UnsupportedOperationException(); }
    @Override public Uri insert(Uri uri, ContentValues values) { throw new UnsupportedOperationException(); }
    @Override public int update(Uri uri, ContentValues values, String selection, String[] args) { throw new UnsupportedOperationException(); }
    @Override public int delete(Uri uri, String selection, String[] args) { throw new UnsupportedOperationException(); }
}

package network.awai.platform;
import android.content.*;
import android.content.pm.PackageInstaller;
import android.content.pm.PackageManager;
import java.io.IOException;
import java.util.concurrent.Executor;
import java.util.concurrent.Executors;

/** Private explicit PendingIntent callback, bound to a recorded install session. */
public final class InstallReceiver extends BroadcastReceiver {
    private static final Executor AUTOMATIC_RESULTS = Executors.newSingleThreadExecutor();

    static void resumeAutomaticResults(Context context) {
        AUTOMATIC_RESULTS.execute(() -> AutoInstall.pendingAutomaticResults(context).forEach(
                (session, id) -> automaticResult(context, session, null, id)));
    }

    @Override public void onReceive(Context context,Intent intent){
        int session=intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID,-1);
        int result=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        String id=intent.getStringExtra("package");
        if(intent.getBooleanExtra("auto",false)){
            PendingResult pending = goAsync();
            Context app = context.getApplicationContext();
            AUTOMATIC_RESULTS.execute(() -> {
                try { automaticResult(app, session, result, id); }
                finally { pending.finish(); }
            });
            return;
        }
        if(session<0||session!=context.getSharedPreferences("host",0).getInt("install-session",-2))return;
        if(result==PackageInstaller.STATUS_PENDING_USER_ACTION){
            Intent confirm=intent.getParcelableExtra(Intent.EXTRA_INTENT,Intent.class);
            PendingResult pending = goAsync();
            new Thread(() -> {
                try {
                    if (confirm != null && canConfirm(context, session, id))
                        context.startActivity(confirm.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
                    else {
                        try { context.getPackageManager().getPackageInstaller().abandonSession(session); }
                        catch (RuntimeException alreadyClosed) { /* Still clear our own matching record. */ }
                        clearManualSession(context, session, false, id);
                        context.getSharedPreferences("host",0).edit().putString("message",
                                "このアプリの利用条件を確認できません。追加を停止しました。").apply();
                    }
                } finally {
                    pending.finish();
                }
            }, "awai-installer-eligibility").start();
        }else{
            clearManualSession(context,session,result==PackageInstaller.STATUS_SUCCESS,id);
            context.getSharedPreferences("host",0).edit().putString("message", Strings.get(context, result==PackageInstaller.STATUS_SUCCESS ? "store_msg_install_complete" : "store_msg_install_incomplete")).apply();
            Intent launch=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());if(launch!=null)context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
    }

    private static boolean canConfirm(Context context, int session, String id) {
        try {
            SharedPreferences state = context.getSharedPreferences("host", 0);
            Catalog catalog = new Catalog(context, true);
            PackageInstaller.SessionInfo info = context.getPackageManager().getPackageInstaller().getSessionInfo(session);
            return id != null && info != null && id.equals(info.getAppPackageName()) &&
                    catalog.artifact(id).getString("sha256").equals(state.getString("install-digest", null)) &&
                    AccountGate.store(context, catalog, id, AccountGate.Action.INSTALL) == AccountGate.Decision.ALLOW &&
                    session == state.getInt("install-session", -1);
        } catch (Exception unavailable) { return false; }
    }

    private static void clearManualSession(Context context, int session, boolean success, String id) {
        AutoInstall.finished(context, session, success, id);
        SharedPreferences state = context.getSharedPreferences("host", 0);
        if (session == state.getInt("install-session", -1))
            state.edit().remove("install-session").remove("install-digest").apply();
    }

    private static void automaticResult(Context context, int session, Integer result, String id) {
        AutoInstall.Completion completion = persistAutomaticResult(context, session, result, id);
        if (completion == null) return;
        boolean needsApproval = completion.status == PackageInstaller.STATUS_PENDING_USER_ACTION;
        boolean installed = completion.status == PackageInstaller.STATUS_SUCCESS;
        if (needsApproval) {
            // AWAI-3663: never open the installer screen from the background.
            AutoUpdater.log(context, "needs-approval", id, "android-asked");
        } else {
            AutoUpdater.log(context, installed ? "installed" : "failed", id, installed ? "" : "status-" + completion.status);
        }

        // Record already-committed outcomes even if the job was stopped or the app process
        // restarted. Only the original, still-approved run can emit a new notification.
        if (completion.run == null || (!needsApproval && !installed)) return;
        synchronized (AutoUpdateRun.EFFECTS) {
            try {
                AutoUpdater.requireApproval(context, completion.run, id);
                if (needsApproval) {
                    AutoUpdater.notify(context, completion.run, Strings.get(context, "store_notif_approval_title"), Strings.get(context, "store_notif_approval_android_body"));
                    SharedPreferences.Editor edit = context.getSharedPreferences("host", 0).edit()
                            .putString("message", Strings.get(context, "store_msg_approval_needed"));
                    completion.run.requireEffect();
                    edit.apply();
                } else {
                    String name = id;
                    try {
                        name = String.valueOf(context.getPackageManager().getApplicationLabel(
                                context.getPackageManager().getApplicationInfo(id, 0)));
                    } catch (PackageManager.NameNotFoundException ignored) { }
                    completion.run.check();
                    AutoUpdater.notify(context, completion.run, Strings.get(context, "store_notif_updated_title", name), Strings.get(context, "store_notif_updated_body"));
                }
            } catch (AutoUpdateRun.Stopped | AutoUpdateRun.Excluded ignored) { }
        }
    }

    private static AutoInstall.Completion persistAutomaticResult(Context context, int session, Integer result, String id) {
        for (int attempt = 0; attempt < 3; attempt++) {
            try {
                return AutoInstall.finishAutomatic(context, session, result, id);
            } catch (IOException failure) {
                android.util.Log.w("AwaiAutoInstall", "Could not persist automatic result for session " + session, failure);
            }
        }
        return null;
    }
}

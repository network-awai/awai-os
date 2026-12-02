package network.awai.platform;
import android.content.*;
import android.content.pm.PackageInstaller;

/** Private explicit PendingIntent callback, bound to this app's current session. */
public final class InstallReceiver extends BroadcastReceiver {
    @Override public void onReceive(Context context,Intent intent){
        int session=intent.getIntExtra(PackageInstaller.EXTRA_SESSION_ID,-1);
        int result=intent.getIntExtra(PackageInstaller.EXTRA_STATUS,PackageInstaller.STATUS_FAILURE);
        String id=intent.getStringExtra("package");
        if(intent.getBooleanExtra("auto",false)){
            // AWAI-3663: an automatic update. Never open the installer screen from the background.
            if(session<0||session!=context.getSharedPreferences(AutoInstall.PREFS,0).getInt("auto-session",-2))return;
            if(result==PackageInstaller.STATUS_PENDING_USER_ACTION){
                context.getPackageManager().getPackageInstaller().abandonSession(session);
                AutoInstall.finished(context,session,false,id);
                AutoUpdater.log(context,"needs-approval",id,"android-asked");
                AutoUpdater.notify(context,"更新の確認が必要です","Android が確認を求めました。Store の「更新」から確認してください。");
                context.getSharedPreferences("host",0).edit().putString("message","更新には確認が必要です。「更新」から確認してください。").apply();
            }else{
                boolean ok=result==PackageInstaller.STATUS_SUCCESS;
                AutoInstall.finished(context,session,ok,id);
                AutoUpdater.log(context,ok?"installed":"failed",id,ok?"":"status-"+result);
                if(ok){String name=id;try{name=String.valueOf(context.getPackageManager().getApplicationLabel(context.getPackageManager().getApplicationInfo(id,0)));}catch(Exception ignored){}
                    AutoUpdater.notify(context,name+" を更新しました","自動更新で新しい版を入れました。");}
            }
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
                        context.getPackageManager().getPackageInstaller().abandonSession(session);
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
            context.getSharedPreferences("host",0).edit().putString("message",result==PackageInstaller.STATUS_SUCCESS?"Android の追加処理が完了しました。ライブラリから開けます。":"追加は完了していません。内容を確認してやり直してください。").apply();
            Intent launch=context.getPackageManager().getLaunchIntentForPackage(context.getPackageName());if(launch!=null)context.startActivity(launch.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK));
        }
    }

    private static boolean canConfirm(Context context, int session, String id) {
        try {
            SharedPreferences host = context.getSharedPreferences("host",0);
            Catalog catalog = new Catalog(context);
            return session == host.getInt("install-session",-1) &&
                    catalog.app(id).getLong("versionCode") == host.getLong("install-version",-1) &&
                    catalog.artifact(id).getString("sha256").equals(host.getString("install-digest",null)) &&
                    AccountGate.store(context,catalog,id,AccountGate.Action.INSTALL) == AccountGate.Decision.ALLOW;
        } catch (Exception unavailable) {
            return false;
        }
    }

    static void clearManualSession(Context context, int session, boolean success, String id) {
        SharedPreferences host = context.getSharedPreferences("host",0);
        if (session != host.getInt("install-session",-1)) return;
        AutoInstall.finished(context,session,success,id);
        host.edit().remove("install-session").remove("install-version").remove("install-digest").apply();
    }
}

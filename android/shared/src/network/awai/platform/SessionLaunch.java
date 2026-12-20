package network.awai.platform;

import android.app.Activity;
import android.app.ActivityManager;
import android.app.ActivityOptions;
import android.app.KeyguardManager;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.os.Build;
import android.os.Handler;
import android.os.Looper;
import android.os.Parcel;
import android.os.ResultReceiver;
import android.os.SystemClock;
import android.view.Display;
import android.webkit.WebView;
import java.util.function.Consumer;

/** Launcher handoff. A successful startActivity call alone never confirms foreground use. */
public final class SessionLaunch {
    private static final String HOME = "network.awai.home", STORE = "network.awai.store";
    private static final String ACK = "network.awai.home.extra.APP_VISIBLE";
    static final String STORE_REVIEW = "network.awai.home.extra.REVIEW_SCROLL";
    private static final long LIMIT = 12000;
    private SessionLaunch() {}

    static boolean allowed(Context source, Display display, Intent target) {
        return display != null && display.isValid() && display.getState() == Display.STATE_ON
            && source.getSystemService(ActivityManager.class)
                .isActivityStartAllowedOnDisplay(source, display.getDisplayId(), target);
    }

    private static boolean foreground(Activity owner, WebView web) {
        return web != null && web.isAttachedToWindow() && web.isShown() && web.hasWindowFocus()
            && !owner.isFinishing() && !owner.isDestroyed() && owner.hasWindowFocus()
            && !owner.getSystemService(KeyguardManager.class).isKeyguardLocked()
            && (HostActivity.ORIGIN + "/awai/index.html").equals(web.getUrl());
    }

    // The target APK cannot load Home's anonymous ResultReceiver subclass.
    // Only the framework receiver and its one-use binder cross the process boundary.
    public static ResultReceiver remoteReceiver(ResultReceiver local) {
        Parcel data = Parcel.obtain();
        try {
            local.writeToParcel(data, 0);
            data.setDataPosition(0);
            return ResultReceiver.CREATOR.createFromParcel(data);
        } finally {
            data.recycle();
        }
    }

    private static Intent launcher(PackageManager pm, String pkg) {
        // Only the exported MAIN/LAUNCHER component, never a supplied intent or deep link.
        Intent target = new Intent(Intent.ACTION_MAIN).addCategory(Intent.CATEGORY_LAUNCHER).setPackage(pkg);
        ActivityInfo chosen = null;
        for (ResolveInfo info : pm.queryIntentActivities(target, 0)) {
            ActivityInfo a = info.activityInfo;
            if (a != null && pkg.equals(a.packageName) && a.enabled && a.exported && a.applicationInfo.enabled
                && (a.applicationInfo.flags & ApplicationInfo.FLAG_SUSPENDED) == 0) { chosen = a; break; }
        }
        if (chosen == null) return null;
        return target.setClassName(pkg, chosen.name).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK);
    }

    private static boolean storeTarget(Intent target) {
        return Build.VERSION.SDK_INT >= 35 && STORE.equals(target.getComponent().getPackageName())
            && "network.awai.store.StoreActivity".equals(target.getComponent().getClassName());
    }

    // A screen provider alone does not imply a compatible launcher Activity.
    // Discovery never stands in for an actual on-screen acknowledgement.
    public static boolean supportsScreenLaunch(Context home, String pkg) {
        try {
            if (!HOME.equals(home.getPackageName()) || !AccountGate.canLaunch(home, pkg)) return false;
            PackageManager pm = home.getPackageManager();
            Intent target = launcher(pm, pkg);
            return target != null && (storeTarget(target) ? SessionPublishers.trusted(home, STORE)
                : ScreenVisibility.supports(pm, target.getComponent()));
        } catch (RuntimeException unavailable) { return false; }
    }

    public static void start(Activity home, WebView web, String pkg, Consumer<String> reply) {
        start(home, web, pkg, reply, false, null);
    }

    public static void start(Activity home, WebView web, String pkg, Consumer<String> reply,
                             boolean requireScreenReceipt, java.util.function.BiConsumer<ResultReceiver,Boolean> storeReview) {
        try {
            if (!HOME.equals(home.getPackageName()) || HOME.equals(pkg) || !foreground(home, web)
                || !AccountGate.canLaunch(home, pkg)) { reply.accept("blocked"); return; }
            PackageManager pm = home.getPackageManager();
            Intent target = launcher(pm, pkg);
            if (target == null) { reply.accept("unavailable"); return; }
            Display display = home.getDisplay();
            if (!allowed(home, display, target)) { reply.accept("blocked"); return; }
            ActivityOptions options = ActivityOptions.makeBasic().setLaunchDisplayId(display.getDisplayId());
            boolean observe = Build.VERSION.SDK_INT >= 35 && (
                storeTarget(target)
                || (AccountGate.YOTEI.equals(pkg) && "network.itonami.yotei.YoteiActivity".equals(target.getComponent().getClassName())
                    && SessionPublishers.calendarHome(home)));
            if (STORE.equals(pkg) && !SessionPublishers.trusted(home, pkg)) { reply.accept("blocked"); return; }
            android.content.ComponentName component = target.getComponent();
            boolean screen = !observe && ScreenVisibility.supports(pm, component);
            if (requireScreenReceipt && !screen && !storeTarget(target)) { reply.accept("blocked"); return; }
            // NEW_TASK alone may just restore the top window without delivering
            // the new request. Do not clear or recreate the app's existing task.
            if (screen || (requireScreenReceipt && storeTarget(target))) target.addFlags(Intent.FLAG_ACTIVITY_SINGLE_TOP);
            if (requireScreenReceipt && storeTarget(target)) target.putExtra(STORE_REVIEW, true);
            if (observe || screen) {
                options.setShareIdentityEnabled(true);
                long deadline = SystemClock.elapsedRealtime() + LIMIT;
                target.putExtra(screen ? ScreenVisibility.ACK : ACK, remoteReceiver(new ResultReceiver(new Handler(Looper.getMainLooper())) {
                    private boolean sent;
                    @Override protected void onReceiveResult(int code, android.os.Bundle result) {
                        if (sent || code != Activity.RESULT_OK || SystemClock.elapsedRealtime() >= deadline) return;
                        sent = true;
                        if (screen) {
                            if (result != null && result.getInt(ScreenVisibility.DISPLAY, -1) == display.getDisplayId()
                                && display.isValid() && ScreenVisibility.supports(pm, component)
                                && AccountGate.canLaunch(home, pkg)) reply.accept("screen-foreground");
                            return;
                        }
                        if (STORE.equals(pkg) && requireScreenReceipt && storeReview != null && result != null) {
                            if (!display.isValid() || result.getInt("display", -1) != display.getDisplayId()
                                || !SessionPublishers.trusted(home, STORE) || !AccountGate.canLaunch(home, pkg)) return;
                            ResultReceiver channel = result.getParcelable("review", ResultReceiver.class);
                            if (channel != null) { storeReview.accept(channel, result.getInt("sequenceVersion",0)==1); return; }
                        }
                        if (STORE.equals(pkg) ? SessionPublishers.trusted(home, STORE)
                            : SessionPublishers.calendarHome(home) && AccountGate.canLaunch(home, pkg))
                            reply.accept("foreground");
                    }
                }));
            }
            home.startActivity(target, options.toBundle());
            reply.accept(screen ? "screen-awaiting" : observe ? "awaiting" : "dispatched");
        } catch (SecurityException denied) { reply.accept("blocked"); }
        catch (RuntimeException unavailable) { reply.accept("failed"); }
    }

    // Consume only a fresh binder from the OS-identified launcher. A reused singleTask
    // activity must use the current caller, never the first caller of the old intent.
    static ResultReceiver take(Activity activity, Intent intent, boolean reuse) {
        boolean calendar = AccountGate.YOTEI.equals(activity.getPackageName());
        if (Build.VERSION.SDK_INT < 35 || (!calendar && !STORE.equals(activity.getPackageName())) || intent == null
            || !Intent.ACTION_MAIN.equals(intent.getAction()) || !intent.hasCategory(Intent.CATEGORY_LAUNCHER))
            return null;
        try {
            String caller = reuse ? activity.getCurrentCaller().getPackage() : activity.getLaunchedFromPackage();
            if (!HOME.equals(caller)) return null;
            if (calendar ? !SessionPublishers.calendarHome(activity) : !SessionPublishers.trusted(activity, caller)) return null;
            ResultReceiver receiver = intent.getParcelableExtra(ACK, ResultReceiver.class);
            intent.removeExtra(ACK);
            return receiver;
        } catch (RuntimeException invalid) { return null; }
    }

    static boolean visible(Activity activity, WebView web) {
        Display display = activity.getDisplay();
        return foreground(activity, web) && display != null && display.getState() == Display.STATE_ON
            && web.getWidth() > 0 && web.getHeight() > 0;
    }
}

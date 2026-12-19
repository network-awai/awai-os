package network.awai.platform;

import android.app.Activity;
import android.app.KeyguardManager;
import android.content.ComponentName;
import android.content.Intent;
import android.content.pm.ActivityInfo;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageManager;
import android.content.pm.ProviderInfo;
import android.os.Build;
import android.os.Bundle;
import android.os.ResultReceiver;
import android.view.Display;
import android.view.View;
import android.view.WindowManager;

/** Optional launch acknowledgement for a same-signer MCP screen app.
 * Declare integer metadata network.awai.home.SCREEN_VISIBLE = 1 on its launcher Activity.
 * Take on fresh creation or inside onNewIntent, discard on pause. Call report only
 * after the app content is drawn, while resumed and focused. No conversation data. */
public final class ScreenVisibility {
    private static final String HOME = "network.awai.home";
    static final String ACK = HOME + ".SCREEN_VISIBLE";
    static final String DISPLAY = ACK + ".display";
    private ScreenVisibility() {}

    static boolean supports(PackageManager pm, ComponentName component) {
        if (Build.VERSION.SDK_INT < 35 || component == null) return false;
        String pkg = component.getPackageName();
        // The separately pinned Store and offline calendar must never use this route.
        if (HOME.equals(pkg) || "network.awai.store".equals(pkg) || "network.itonami.yotei".equals(pkg)) return false;
        try {
            ActivityInfo a = pm.getActivityInfo(component, PackageManager.GET_META_DATA);
            if (a.metaData == null || a.metaData.getInt(ACK, 0) != 1 || !a.enabled || !a.exported
                || !pkg.equals(a.packageName) || !a.applicationInfo.enabled
                || (a.applicationInfo.flags & (ApplicationInfo.FLAG_SUSPENDED | ApplicationInfo.FLAG_DEBUGGABLE)) != 0)
                return false;
            ProviderInfo p = pm.resolveContentProvider(pkg + ".mcp.screen", 0);
            return p != null && p.enabled && p.exported && pkg.equals(p.packageName)
                && p.applicationInfo.uid == a.applicationInfo.uid
                && pm.checkSignatures(HOME, pkg) == PackageManager.SIGNATURE_MATCH;
        } catch (PackageManager.NameNotFoundException | RuntimeException missing) { return false; }
    }

    public static ResultReceiver take(Activity activity, Intent intent, boolean reuse) {
        if (Build.VERSION.SDK_INT < 35 || intent == null || !Intent.ACTION_MAIN.equals(intent.getAction())
            || !intent.hasCategory(Intent.CATEGORY_LAUNCHER)
            || !activity.getComponentName().equals(intent.getComponent())) return null;
        try {
            if (!intent.hasExtra(ACK)) return null;
            String caller = reuse ? activity.getCurrentCaller().getPackage() : activity.getLaunchedFromPackage();
            if (!HOME.equals(caller) || !supports(activity.getPackageManager(), intent.getComponent())) return null;
            ResultReceiver receiver = intent.getParcelableExtra(ACK, ResultReceiver.class);
            intent.removeExtra(ACK);
            return receiver;
        } catch (RuntimeException invalid) { return null; }
    }

    public static boolean report(Activity owner, View content, ResultReceiver receiver) {
        Display display = owner.getDisplay();
        if (receiver == null || content == null || display == null || !display.isValid()
            || display.getState() != Display.STATE_ON || owner.isFinishing() || owner.isDestroyed()
            || owner.isInPictureInPictureMode() || !owner.hasWindowFocus() || !content.hasWindowFocus()
            || content.getRootView() != owner.getWindow().getDecorView() || !content.isAttachedToWindow()
            || !content.isShown() || content.getWindowVisibility() != View.VISIBLE
            || !content.getGlobalVisibleRect(new android.graphics.Rect())
            || (owner.getWindow().getAttributes().flags & WindowManager.LayoutParams.FLAG_SECURE) != 0
            || owner.getSystemService(KeyguardManager.class).isKeyguardLocked()) return false;
        Bundle result = new Bundle();
        result.putInt(DISPLAY, display.getDisplayId());
        receiver.send(Activity.RESULT_OK, result);
        return true;
    }
}

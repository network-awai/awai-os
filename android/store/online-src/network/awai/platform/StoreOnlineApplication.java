package network.awai.platform;

import android.app.Activity;
import android.app.Application;
import android.os.Bundle;
import network.awai.webview.FormServiceOff;

/** The online Store may be started by JobScheduler before any activity opens. */
public final class StoreOnlineApplication extends Application {
    @Override public void onCreate() {
        super.onCreate();
        AutoUpdater.configureTransport(new OkHttpUpdateTransport());
        InstallReceiver.resumeAutomaticResults(this);
        // Not here in onCreate: a background update must not load WebView.
        registerActivityLifecycleCallbacks(new ActivityLifecycleCallbacks() {
            @Override public void onActivityPreCreated(Activity activity, Bundle saved) {
                if (activity instanceof HostActivity) FormServiceOff.apply();
            }
            @Override public void onActivityCreated(Activity activity, Bundle saved) {}
            @Override public void onActivityStarted(Activity activity) {}
            @Override public void onActivityResumed(Activity activity) {}
            @Override public void onActivityPaused(Activity activity) {}
            @Override public void onActivityStopped(Activity activity) {}
            @Override public void onActivitySaveInstanceState(Activity activity, Bundle out) {}
            @Override public void onActivityDestroyed(Activity activity) {}
        });
    }
}

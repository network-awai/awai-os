package network.awai.platform;

import android.content.Context;
import android.content.Intent;
import android.content.pm.PackageManager;
import android.content.pm.ResolveInfo;
import android.hardware.camera2.CameraManager;
import android.net.Uri;
import android.os.Handler;
import android.os.Looper;
import org.json.JSONException;
import org.json.JSONObject;

/**
 * The buttons at the bottom of Home that open another app (AWAI-4953). Home shows one only when it leads somewhere: the phone button
 * needs an app that takes a call, the camera button also a camera. A PC usually has neither.
 */
final class DockApps {
    private DockApps() {}

    /** What a button asks Android for. Home shows a button and opens it by the same question. */
    static Intent intent(String category) {
        return "phone".equals(category) ? new Intent(Intent.ACTION_DIAL)
            // A browser's start screen does not declare the default category, so the question is which app opens web links.
            : "browser".equals(category) ? new Intent(Intent.ACTION_VIEW, Uri.fromParts("http", "", null)).addCategory(Intent.CATEGORY_BROWSABLE)
            : "camera".equals(category) ? new Intent("android.media.action.STILL_IMAGE_CAMERA") : null;
    }

    /** The app that a button opens, or null. */
    static String target(Context c, String category) {
        PackageManager packages = c.getPackageManager();
        Intent question = intent(category);
        ResolveInfo found = question == null ? null : packages.resolveActivity(question, PackageManager.MATCH_DEFAULT_ONLY);
        String app = found == null ? null : found.activityInfo.packageName;
        return "browser".equals(category) ? LaunchRule.browser(app, packages.getLaunchIntentForPackage(LaunchRule.BASE_BROWSER) != null) : app;
    }

    private static boolean app(Context c, String category) {
        return c.getPackageManager().resolveActivity(intent(category), PackageManager.MATCH_DEFAULT_ONLY) != null;
    }

    /** The cameras that are there now. The features of the device only say what it may have. */
    private static boolean camera(Context c) {
        try {
            CameraManager cameras = c.getSystemService(CameraManager.class);
            return cameras != null && cameras.getCameraIdList().length > 0;
        } catch (Exception unavailable) {
            return false;
        }
    }

    static JSONObject shown(Context c) throws JSONException {
        return new JSONObject().put("phone", app(c, "phone")).put("camera", camera(c) && app(c, "camera"));
    }

    /** Tells Home, while it is in front, that the first camera was plugged in or the last one unplugged. */
    static final class CameraWatch extends CameraManager.AvailabilityCallback {
        private final Context context;
        private final Runnable changed;
        private boolean had;

        CameraWatch(Context context, Runnable changed) {
            this.context = context;
            this.changed = changed;
        }

        void start() {
            CameraManager cameras = context.getSystemService(CameraManager.class);
            if (cameras == null) return;
            had = camera(context);
            cameras.registerAvailabilityCallback(this, new Handler(Looper.getMainLooper()));
        }

        void stop() {
            CameraManager cameras = context.getSystemService(CameraManager.class);
            if (cameras != null) cameras.unregisterAvailabilityCallback(this);
        }

        // Also called for each camera at the start, and when an app opens or closes one: those change nothing here.
        @Override public void onCameraAvailable(String id) { look(); }
        @Override public void onCameraUnavailable(String id) { look(); }

        private void look() {
            boolean has = camera(context);
            if (has == had) return;
            had = has;
            changed.run();
        }
    }
}

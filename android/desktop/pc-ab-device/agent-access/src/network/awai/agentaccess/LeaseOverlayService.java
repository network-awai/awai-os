/*
 * AWAI-4477 (ADR-0016 Phase 3): Layer B indicator while an agent lease is open.
 *
 * Two surfaces, both with a Stop control that revokes the lease at once:
 *  - an ongoing notification (always), and
 *  - a slim overlay bar at the top of the screen when the overlay app-op is granted.
 * The bar is not focusable and does not take input outside its own Stop button. It is hidden
 * while the consent screen is visible: the consent window also calls setHideOverlayWindows(true),
 * so the system hides every non-system overlay there, and its buttons keep
 * setFilterTouchesWhenObscured(true) (tapjacking defense). System consent dialogs hide
 * non-system overlays on their own.
 *
 * Readback without UI: adb shell dumpsys activity service network.awai.agentaccess/.LeaseOverlayService
 */
package network.awai.agentaccess;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.graphics.PixelFormat;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.provider.Settings;
import android.view.Gravity;
import android.view.View;
import android.view.WindowManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.FileDescriptor;
import java.io.PrintWriter;

public class LeaseOverlayService extends Service {
    static final String ACTION_SHOW = "network.awai.agentaccess.action.OVERLAY_SHOW";
    static final String ACTION_STOP = "network.awai.agentaccess.action.LEASE_STOP";
    static final String ACTION_CONSENT = "network.awai.agentaccess.action.CONSENT_VISIBLE";
    static final String EXTRA_VISIBLE = "visible";
    private static final String CHANNEL = "agent_lease";
    private static final int NOTIFICATION_ID = 4477;
    private static final long TICK_MS = 15_000;

    private final Handler mMain = new Handler(Looper.getMainLooper());
    private WindowManager mWindows;
    private LinearLayout mBar;
    private TextView mBarText;
    private boolean mConsentVisible;
    private String mOverlayState = "not-shown";

    private final Runnable mTick = new Runnable() {
        @Override
        public void run() {
            if (!AgentLease.active(LeaseOverlayService.this)) {
                // The alarm normally ends the lease; this is a second, independent check.
                if (AgentLease.marked(LeaseOverlayService.this)) {
                    AgentLease.revoke(LeaseOverlayService.this, "expired");
                }
                stopSelf();
                return;
            }
            update();
            mMain.postDelayed(this, TICK_MS);
        }
    };

    static void show(Context context) {
        context.startForegroundService(new Intent(ACTION_SHOW).setClass(context, LeaseOverlayService.class));
    }

    static void dismiss(Context context) {
        context.stopService(new Intent(context, LeaseOverlayService.class));
    }

    /** Called by the consent screen on resume/pause; only reaches a running service. */
    static void consentVisible(Context context, boolean visible) {
        if (!AgentLease.active(context)) return;
        context.startForegroundService(new Intent(ACTION_CONSENT).setClass(context, LeaseOverlayService.class)
                .putExtra(EXTRA_VISIBLE, visible));
    }

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        startForeground(NOTIFICATION_ID, notification(),
                ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        String action = intent == null ? null : intent.getAction();
        if (ACTION_STOP.equals(action) || !AgentLease.active(this)) {
            if (AgentLease.marked(this)) AgentLease.revoke(this, ACTION_STOP.equals(action) ? "stopped" : "expired");
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_CONSENT.equals(action)) mConsentVisible = intent.getBooleanExtra(EXTRA_VISIBLE, false);
        attachBar();
        update();
        mMain.removeCallbacks(mTick);
        mMain.postDelayed(mTick, TICK_MS);
        return START_NOT_STICKY;
    }

    private Notification notification() {
        NotificationManager nm = getSystemService(NotificationManager.class);
        nm.createNotificationChannel(new NotificationChannel(CHANNEL,
                getString(R.string.lease_channel), NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 1,
                new Intent(ACTION_STOP).setClass(this, LeaseOverlayService.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        PendingIntent open = PendingIntent.getActivity(this, 2,
                new Intent(this, AgentAccessActivity.class),
                PendingIntent.FLAG_IMMUTABLE | PendingIntent.FLAG_UPDATE_CURRENT);
        return new Notification.Builder(this, CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_warning)
                .setContentTitle(getString(R.string.lease_on))
                .setContentText(remainingText())
                .setOngoing(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, getString(R.string.lease_stop), stop).build())
                .build();
    }

    private String remainingText() {
        long minutes = (AgentLease.remainingMs(this) + 59_999) / 60_000;
        return getString(R.string.lease_remaining, minutes);
    }

    private void attachBar() {
        if (mBar != null) return;
        if (!Settings.canDrawOverlays(this)) {
            mOverlayState = "unavailable-no-overlay-permission";
            return;
        }
        mWindows = getSystemService(WindowManager.class);
        int pad = (int) (8 * getResources().getDisplayMetrics().density);
        mBar = new LinearLayout(this);
        mBar.setOrientation(LinearLayout.HORIZONTAL);
        mBar.setGravity(Gravity.CENTER_VERTICAL);
        mBar.setPadding(pad * 2, pad / 2, pad, pad / 2);
        mBar.setBackgroundColor(0xE6B3261E);
        mBarText = new TextView(this);
        mBarText.setTextColor(0xFFFFFFFF);
        mBar.addView(mBarText, new LinearLayout.LayoutParams(0, LinearLayout.LayoutParams.WRAP_CONTENT, 1f));
        Button stop = new Button(this);
        stop.setText(R.string.lease_stop);
        stop.setFilterTouchesWhenObscured(true);
        stop.setOnClickListener(v -> AgentLease.revoke(this, "stopped"));
        mBar.addView(stop);
        WindowManager.LayoutParams lp = new WindowManager.LayoutParams(
                WindowManager.LayoutParams.MATCH_PARENT, WindowManager.LayoutParams.WRAP_CONTENT,
                WindowManager.LayoutParams.TYPE_APPLICATION_OVERLAY,
                WindowManager.LayoutParams.FLAG_NOT_FOCUSABLE
                        | WindowManager.LayoutParams.FLAG_NOT_TOUCH_MODAL,
                PixelFormat.TRANSLUCENT);
        lp.gravity = Gravity.TOP;
        lp.setTitle("AwaiAgentLease");
        try {
            mWindows.addView(mBar, lp);
            mOverlayState = "shown";
        } catch (RuntimeException e) {
            mBar = null;
            mOverlayState = "unavailable-add-failed";
        }
    }

    private void update() {
        getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification());
        if (mBar == null) return;
        mBarText.setText(getString(R.string.lease_on) + " · " + remainingText());
        mBar.setVisibility(mConsentVisible ? View.GONE : View.VISIBLE);
        mOverlayState = mConsentVisible ? "hidden-consent-visible" : "shown";
    }

    @Override
    public void onDestroy() {
        mMain.removeCallbacks(mTick);
        if (mBar != null) {
            try { mWindows.removeView(mBar); } catch (RuntimeException ignored) { }
            mBar = null;
        }
        mOverlayState = "removed";
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    protected void dump(FileDescriptor fd, PrintWriter out, String[] args) {
        out.println("schema=awai.agent-lease-readback.v1");
        out.println("leaseActive=" + AgentLease.active(this));
        out.println("remainingMs=" + AgentLease.remainingMs(this));
        out.println("leaseMs=" + AgentLease.LEASE_MS);
        out.println("lastEndReason=" + AgentLease.lastEndReason(this));
        out.println("overlay=" + mOverlayState);
        out.println("consentVisible=" + mConsentVisible);
        out.println("canDrawOverlays=" + Settings.canDrawOverlays(this));
        out.println("wirelessDebugging=" + Settings.Global.getInt(getContentResolver(),
                AgentAccessActivity.ADB_WIFI_ENABLED, 0));
        out.println("egressPermitted=false");
    }
}

/*
 * AWAI-4477 (ADR-0016 Phase 3) / AWAI-4581: Layer B indicator while an agent lease is open.
 *
 * Two surfaces, both with a Stop control that revokes the ephemeral lease at once:
 *  - an ongoing notification (always), and
 *  - a slim overlay bar at the top of the screen when the overlay app-op is granted.
 * The bar stays FLAG_NOT_FOCUSABLE | FLAG_NOT_TOUCH_MODAL so background typing/focus is never
 * disrupted; global Esc x2 safe stop is dispatched from network.itonami.app/.ScreenNavigationService
 * (flagRequestFilterKeyEvents) via EscStopReceiver, and AgentAccessActivity also listens directly.
 * Both surfaces speak of Esc only while that service is running.
 *
 * It is hidden while the consent screen is visible: the consent window also calls
 * setHideOverlayWindows(true), and its buttons keep setFilterTouchesWhenObscured(true)
 * (tapjacking defense). System consent dialogs hide non-system overlays on their own.
 *
 * Readback without UI: dumpsys activity service network.awai.agentaccess/.LeaseOverlayService
 */
package network.awai.agentaccess;

import android.accessibilityservice.AccessibilityServiceInfo;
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
import android.view.accessibility.AccessibilityManager;
import android.widget.Button;
import android.widget.LinearLayout;
import android.widget.TextView;

import java.io.FileDescriptor;
import java.io.PrintWriter;
import java.util.ArrayList;
import java.util.List;

public class LeaseOverlayService extends Service {
    static final String ACTION_SHOW = "network.awai.agentaccess.action.OVERLAY_SHOW";
    static final String ACTION_STOP = "network.awai.agentaccess.action.LEASE_STOP";
    static final String ACTION_ESC_X2_STOP = EscStopReceiver.ACTION_ESC_X2_STOP;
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
                    AgentLease.revokeEphemeral(LeaseOverlayService.this, "expired", "overlay-tick");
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
        boolean isEscStop = ACTION_ESC_X2_STOP.equals(action);
        boolean leaseActive = AgentLease.active(this);
        if (!leaseActive) {
            if (AgentLease.marked(this)) {
                AgentLease.revokeEphemeral(this, "expired", "overlay-start-check");
            }
            stopSelf();
            return START_NOT_STICKY;
        }
        if (ACTION_STOP.equals(action) || isEscStop) {
            String reason = isEscStop ? EscStopPolicy.REASON_ESC_X2 : "stopped";
            String trigger = isEscStop ? EscStopPolicy.TRIGGER_ACCESSIBILITY : "layer-b-stop";
            AgentLease.revokeEphemeral(this, reason, trigger);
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
                .setContentText(statusText())
                .setOngoing(true)
                .setContentIntent(open)
                .addAction(new Notification.Action.Builder(null, getString(R.string.lease_stop), stop).build())
                .build();
    }

    private String remainingText() {
        long minutes = (AgentLease.remainingMs(this) + 59_999) / 60_000;
        return getString(R.string.lease_remaining, minutes);
    }

    private String statusText() {
        List<String> running = new ArrayList<>();
        for (AccessibilityServiceInfo service : getSystemService(AccessibilityManager.class)
                .getEnabledAccessibilityServiceList(AccessibilityServiceInfo.FEEDBACK_ALL_MASK)) {
            running.add(service.getId());
        }
        return EscStopPolicy.leaseLine(remainingText(), getString(R.string.lease_esc_hint), running);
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
        stop.setOnClickListener(v -> AgentLease.revokeEphemeral(this, "stopped", "layer-b-overlay-stop"));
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

    private void detachBar(String nextState) {
        if (mBar != null) {
            try { mWindows.removeView(mBar); } catch (RuntimeException ignored) { }
            mBar = null;
            mBarText = null;
        }
        mOverlayState = nextState;
    }

    private void update() {
        getSystemService(NotificationManager.class).notify(NOTIFICATION_ID, notification());
        if (!Settings.canDrawOverlays(this)) {
            detachBar("unavailable-no-overlay-permission");
            return;
        }
        if (mBar == null) {
            attachBar();
        }
        if (mBar == null) return;
        mBarText.setText(getString(R.string.lease_on) + " · " + statusText());
        mBar.setVisibility(mConsentVisible ? View.GONE : View.VISIBLE);
        mOverlayState = mConsentVisible ? "hidden-consent-visible" : "shown";
    }

    @Override
    public void onDestroy() {
        mMain.removeCallbacks(mTick);
        detachBar("removed");
        super.onDestroy();
    }

    @Override
    public IBinder onBind(Intent intent) {
        return null;
    }

    @Override
    protected void dump(FileDescriptor fd, PrintWriter out, String[] args) {
        boolean leaseActive = AgentLease.active(this);
        out.println("schema=awai.agent-lease-readback.v1");
        out.println("leaseActive=" + leaseActive);
        out.println("remainingMs=" + AgentLease.remainingMs(this));
        out.println("leaseMs=" + AgentLease.LEASE_MS);
        out.println("lastEndReason=" + AgentLease.lastEndReason(this));
        out.println("overlay=" + mOverlayState);
        out.println("consentVisible=" + mConsentVisible);
        out.println("canDrawOverlays=" + Settings.canDrawOverlays(this));
        out.println("wirelessDebugging=" + Settings.Global.getInt(getContentResolver(),
                AgentAccessActivity.ADB_WIFI_ENABLED, 0));
        out.println("enrolledControllerCount=" + AgentLease.enrolledCount(this));
        out.println("escX2Armed=" + leaseActive);
        out.println("auditEntryCount=" + AgentLease.auditEntryCount(this));
        out.println("lastAuditReceiptSha256=" + AgentLease.lastAuditReceiptSha256(this));
        out.println("egressPermitted=false");
    }
}

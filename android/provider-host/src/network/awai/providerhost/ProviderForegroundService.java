package network.awai.providerhost;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.Service;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.IBinder;

/** Foreground lifecycle shell.  Polling decisions stay in the injected host state machine. */
public final class ProviderForegroundService extends Service
        implements ProviderHostPorts.ForegroundControl {
    static final String ACTION_START = "network.awai.providerhost.START";
    static final String ACTION_PAUSE = "network.awai.providerhost.PAUSE";
    static final String ACTION_WITHDRAW = "network.awai.providerhost.WITHDRAW";
    static final String ACTION_STOP = "network.awai.providerhost.STOP";

    private ProviderHostController controller;
    private boolean foreground;

    @Override
    public int onStartCommand(Intent intent, int flags, int startId) {
        String action = intent == null ? ACTION_STOP : intent.getAction();
        try { controller = ProviderHostRegistry.require(); }
        catch (RuntimeException missing) { stopSelf(); return START_NOT_STICKY; }
        if (ACTION_START.equals(action)) {
            show();
            controller.attachForeground(this);
            controller.startPolling();
        } else if (ACTION_PAUSE.equals(action)) {
            controller.pause();
            controller.stopPolling();
            hide();
        } else if (ACTION_WITHDRAW.equals(action)) {
            controller.withdraw();
            controller.stopPolling();
            hide();
        } else if (ACTION_STOP.equals(action)) {
            controller.stopPolling();
            hide();
        }
        return START_NOT_STICKY;
    }

    @Override
    public void show() {
        if (foreground) return;
        NotificationManager manager = getSystemService(NotificationManager.class);
        manager.createNotificationChannel(new NotificationChannel(
                ProviderHostConfig.NOTIFICATION_CHANNEL, "Provider polling",
                NotificationManager.IMPORTANCE_LOW));
        Notification notification = new Notification.Builder(this, ProviderHostConfig.NOTIFICATION_CHANNEL)
                .setSmallIcon(android.R.drawable.stat_sys_download)
                .setContentTitle("Awai Provider Host")
                .setContentText("Foreground polling is active")
                .setOngoing(true)
                .setVisibility(Notification.VISIBILITY_PRIVATE)
                .build();
        startForeground(ProviderHostConfig.NOTIFICATION_ID, notification,
                ServiceInfo.FOREGROUND_SERVICE_TYPE_DATA_SYNC);
        foreground = true;
    }

    @Override public void hide() {
        if (foreground) stopForeground(STOP_FOREGROUND_REMOVE);
        foreground = false;
        stopSelf();
    }

    @Override public void cancelPolling() { hide(); }

    @Override public IBinder onBind(Intent intent) { return null; }

    @Override public void onDestroy() {
        if (controller != null) controller.stopPolling();
        foreground = false;
        super.onDestroy();
    }
}

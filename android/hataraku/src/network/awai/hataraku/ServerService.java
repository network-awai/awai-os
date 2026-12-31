package network.awai.hataraku;

import android.app.Notification;
import android.app.NotificationChannel;
import android.app.NotificationManager;
import android.app.PendingIntent;
import android.app.Service;
import android.content.Context;
import android.content.Intent;
import android.content.pm.ServiceInfo;
import android.os.Handler;
import android.os.IBinder;
import android.os.Looper;
import android.os.PowerManager;
import android.util.Log;
import java.io.FileDescriptor;
import java.io.IOException;
import java.io.PrintWriter;
import java.util.Map;
import network.awai.hataraku.core.Json;

/** Keeps the machine at work while the computer is on, and shows that it is. */
public final class ServerService extends Service {
    static final String STOP = "network.awai.hataraku.STOP";
    private static final String CHANNEL = "running";
    private static final long LOOK_MS = 5000;
    private final Handler clock = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock awake;
    private Machine machine;

    static void start(Context c) { c.startForegroundService(new Intent(c, ServerService.class)); }

    @Override public void onCreate() {
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.note_channel), NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, ServerService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        startForeground(1, new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.icon).setContentTitle(getString(R.string.note_title)).setOngoing(true)
            .addAction(new Notification.Action.Builder(null, getString(R.string.note_stop), stop).build()).build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hataraku:running");
        awake.acquire();
        try { machine = Machine.of(this); } catch (IOException | RuntimeException e) { Log.e("hataraku", "cannot start", e); stopSelf(); return; }
        clock.postDelayed(this::endWhenIdle, LOOK_MS);
    }
    private void endWhenIdle() { if (machine.wanted()) clock.postDelayed(this::endWhenIdle, LOOK_MS); else stopSelf(); }
    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (machine == null) return START_NOT_STICKY;
        if (i != null && STOP.equals(i.getAction())) new Thread(() -> { try { machine.stopAll(); } catch (IOException e) { Log.w("hataraku", "could not write the stop", e); } }, "stop").start();
        machine.lookNow();
        return START_STICKY;
    }
    @Override public void onDestroy() { clock.removeCallbacksAndMessages(null); if (awake != null && awake.isHeld()) awake.release(); }
    @Override public IBinder onBind(Intent i) { return null; }

    /** `dumpsys activity service network.awai.hataraku`: the state. A build for tests also takes one command, for checks without the screen. */
    @Override protected void dump(FileDescriptor fd, PrintWriter out, String[] a) {
        if (machine == null) { out.println("{}"); return; }
        String[] said = {null};
        if (machine.here.debug && a.length > 0) {
            Thread t = new Thread(() -> { try { command(a); } catch (Exception e) { said[0] = e.getClass().getSimpleName() + ": " + e.getMessage(); } }, "command");
            t.start();
            try { t.join(20_000); } catch (InterruptedException e) { Thread.currentThread().interrupt(); }
        }
        Map<String, Object> r = machine.report();
        r.put("error", said[0]);
        out.println(Json.text(r));
    }
    private void command(String[] a) throws Exception {
        switch (a[0]) {
            case "own" -> machine.ownUse(a[1].equals("on"));
            case "agree" -> machine.agree(null);
            case "resume" -> machine.resume();
            case "pause", "withdraw" -> machine.node.stop(a[0]);
            case "stop" -> machine.stopAll();
            default -> { }
        }
    }
}

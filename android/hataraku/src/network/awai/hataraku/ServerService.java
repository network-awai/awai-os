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
import java.text.DateFormat;
import java.util.Date;
import java.util.Map;
import network.awai.hataraku.core.Consent;
import network.awai.hataraku.core.Json;
import network.awai.hataraku.core.Show;

/** Keeps the machine at work while the computer is on, and shows that it is. */
public final class ServerService extends Service {
    static final String STOP = "network.awai.hataraku.STOP";
    private static final String CHANNEL = "running", ENDS = "ends";
    private static final long LOOK_MS = 5000;
    private final Handler clock = new Handler(Looper.getMainLooper());
    private PowerManager.WakeLock awake;
    private Machine machine;

    static void start(Context c) { c.startForegroundService(new Intent(c, ServerService.class)); }

    @Override public void onCreate() {
        getSystemService(NotificationManager.class).createNotificationChannel(new NotificationChannel(CHANNEL, getString(R.string.note_channel), NotificationManager.IMPORTANCE_LOW));
        PendingIntent stop = PendingIntent.getService(this, 0, new Intent(this, ServerService.class).setAction(STOP), PendingIntent.FLAG_IMMUTABLE);
        startForeground(1, new Notification.Builder(this, CHANNEL).setSmallIcon(R.drawable.icon).setContentTitle(getString(R.string.note_title)).setContentIntent(open()).setOngoing(true)
            .addAction(new Notification.Action.Builder(null, getString(R.string.note_stop), stop).build()).build(), ServiceInfo.FOREGROUND_SERVICE_TYPE_SPECIAL_USE);
        awake = getSystemService(PowerManager.class).newWakeLock(PowerManager.PARTIAL_WAKE_LOCK, "hataraku:running");
        awake.acquire();
        try { machine = Machine.of(this); } catch (IOException | RuntimeException e) { Log.e("hataraku", "cannot start", e); stopSelf(); return; }
        clock.postDelayed(this::endWhenIdle, LOOK_MS);
    }
    private void endWhenIdle() { sayWhenItEnds(); if (machine.wanted()) clock.postDelayed(this::endWhenIdle, LOOK_MS); else stopSelf(); }
    /** Seven days before the agreement ends, and when it has ended, it says so once each. */
    private void sayWhenItEnds() {
        Map<String, Object> s = machine.node == null ? Json.of() : machine.node.state();
        long until = Consent.seconds(Json.str(Json.map(s.get("consent")), "validUntil")), now = System.currentTimeMillis() / 1000;
        NotificationManager m = getSystemService(NotificationManager.class);
        if (machine.node == null || !"on".equals(machine.node.run()) || until - now >= Show.SOON_SEC) { m.cancel(2); return; }
        String said = until + (now < until ? "/soon" : "/ended");
        if (said.equals(Json.str(s, "said"))) return;
        try { machine.said(said); } catch (IOException e) { return; }
        m.createNotificationChannel(new NotificationChannel(ENDS, getString(R.string.note_ends), NotificationManager.IMPORTANCE_DEFAULT));
        m.notify(2, new Notification.Builder(this, ENDS).setSmallIcon(R.drawable.icon).setContentTitle(now < until ? getString(R.string.p_soon, DateFormat.getDateInstance(DateFormat.LONG).format(new Date(until * 1000))) : getString(R.string.p_ended))
            .setContentText(getString(R.string.p_soon_body)).setStyle(new Notification.BigTextStyle().bigText(getString(R.string.p_soon_body))).setContentIntent(open()).setAutoCancel(true).build());
    }
    private PendingIntent open() { return PendingIntent.getActivity(this, 1, new Intent(this, MainActivity.class), PendingIntent.FLAG_IMMUTABLE); }
    @Override public int onStartCommand(Intent i, int flags, int id) {
        if (machine == null) return START_NOT_STICKY;
        if (i != null && STOP.equals(i.getAction())) new Thread(machine::stopAll, "stop").start();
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
            case "own" -> { if (a[1].equals("on")) machine.startOwn(machine.ownPressed()); else machine.stopOwn(); }
            case "agree" -> machine.agree(a.length > 1 && a[1].equals("night") ? Machine.night() : null, Json.str(machine.modelEntry(), "id"), System.currentTimeMillis() / 1000 + Consent.MAX_SEC, machine.lendPressed());
            case "wallet" -> machine.newWallet();
            case "resume" -> machine.resume(machine.lendPressed());
            case "pause", "withdraw" -> machine.stopLending(a[0]);
            case "close" -> machine.closeNetwork();
            case "stop" -> machine.stopAll();
            default -> { }
        }
    }
}

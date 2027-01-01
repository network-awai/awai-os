package network.awai.hataraku;

import android.app.ActivityManager;
import android.content.Context;
import android.content.Intent;
import android.content.IntentFilter;
import android.content.pm.ApplicationInfo;
import android.os.BatteryManager;
import android.os.Build;
import android.os.PowerManager;
import java.io.IOException;
import java.io.InputStream;
import java.nio.charset.StandardCharsets;
import java.nio.file.Files;
import java.nio.file.Path;
import java.util.List;
import java.util.Map;
import network.awai.hataraku.core.Json;

/** What this machine is and how it is doing. What cannot be known is null, and then no job of others is taken. */
final class Here {
    private static final List<String> HEAT = List.of("none", "light", "moderate", "severe", "critical", "emergency", "shutdown");
    private final Context context;
    final boolean debug, virtual;
    final String cpu;
    /** The most the maker lets the processor take, or null for a machine that is not in machines.json. */
    final Long watt;
    final long ram;

    Here(Context c) throws IOException {
        context = c;
        debug = (c.getApplicationInfo().flags & ApplicationInfo.FLAG_DEBUGGABLE) != 0;
        virtual = Build.HARDWARE.equals("cutf_cvm");
        cpu = Files.readAllLines(Path.of("/proc/cpuinfo")).stream().filter(l -> l.startsWith("model name")).findFirst().map(l -> l.substring(l.indexOf(':') + 1).trim()).orElse("");
        Long w = null;
        for (Object o : (List<?>) Json.object(asset(c, "machines.json")).get("machines")) { Map<String, Object> m = Json.map(o); if (cpu.startsWith(Json.str(m, "cpu"))) w = Json.num(m, "watt", 0); }
        watt = w;
        ActivityManager.MemoryInfo i = new ActivityManager.MemoryInfo();
        c.getSystemService(ActivityManager.class).getMemoryInfo(i);
        ram = i.totalMem;
    }
    static String asset(Context c, String name) throws IOException { try (InputStream in = c.getAssets().open(name)) { return new String(in.readAllBytes(), StandardCharsets.UTF_8); } }

    /**
     * A machine that hangs at the mains all the time. Nothing here runs on a phone, a tablet or a laptop. The virtual device
     * claims a battery that it does not have; a build for tests looks past that.
     */
    boolean isServer() {
        Intent i = context.registerReceiver(null, new IntentFilter(Intent.ACTION_BATTERY_CHANGED));
        return i != null && !i.getBooleanExtra(BatteryManager.EXTRA_PRESENT, true) || debug && virtual;
    }
    /** `ServerReading` of the ontology. The power is the maker's limit, because no meter is there. */
    Map<String, Object> reading(boolean inUse) {
        int heat = context.getSystemService(PowerManager.class).getCurrentThermalStatus();
        return Json.of("powerW", watt == null ? null : Json.of("watt", watt, "basis", "hardware-limit"), "tempC", null, "osHeat", measuresHeat() && heat >= 0 && heat < HEAT.size() ? HEAT.get(heat) : null, "personIsUsingIt", inUse);
    }
    private long askedAt = -1;
    private boolean measures;
    /** Android says "none" too when it has no sensor at all. Only the headroom tells the two apart; it may be asked once in ten seconds. */
    private synchronized boolean measuresHeat() {
        long now = System.nanoTime() / 1_000_000_000;
        if (askedAt >= 0 && now - askedAt < (measures ? 60 : 11)) return measures;
        askedAt = now;
        return measures = !Float.isNaN(context.getSystemService(PowerManager.class).getThermalHeadroom(0));
    }
}

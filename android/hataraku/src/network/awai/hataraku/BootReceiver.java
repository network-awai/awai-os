package network.awai.hataraku;

import android.content.BroadcastReceiver;
import android.content.Context;
import android.content.Intent;
import android.util.Log;
import java.io.IOException;
import java.util.Set;

/** The computer was switched on, or the app was renewed: go on without anybody pressing anything. */
public final class BootReceiver extends BroadcastReceiver {
    private static final Set<String> STARTS = Set.of(Intent.ACTION_LOCKED_BOOT_COMPLETED, Intent.ACTION_BOOT_COMPLETED, Intent.ACTION_MY_PACKAGE_REPLACED);
    @Override public void onReceive(Context c, Intent i) {
        if (!STARTS.contains(i.getAction())) return;
        try {
            Machine m = Machine.of(c);
            if (Intent.ACTION_LOCKED_BOOT_COMPLETED.equals(i.getAction())) m.powerOn = true;
            if (m.wanted()) ServerService.start(c);
        } catch (IOException | RuntimeException e) { Log.e("hataraku", "cannot start", e); }
    }
}

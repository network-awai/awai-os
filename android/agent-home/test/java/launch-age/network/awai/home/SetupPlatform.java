package network.awai.home;

import android.content.Context;

final class SetupPlatform {
    static volatile boolean linked = true, ended;
    static boolean linked(Context context) { return linked; }
    static boolean linkEnded(Context context) { return !linked && ended; }
}

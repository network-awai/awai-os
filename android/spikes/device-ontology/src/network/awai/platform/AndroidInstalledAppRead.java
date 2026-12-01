package network.awai.platform;

import android.content.pm.PackageManager;
import android.os.Process;
import android.os.UserHandle;

/** Native-only prototype entry. Compile separately from the shipped APK sources. */
final class AndroidInstalledAppRead {
    static InstalledAppRead.Result read(HostActivity caller, UserHandle requestedProfile, String target) {
        // HostActivity comes from the in-process caller, and its mode is set by the
        // concrete Activity. A request cannot assert a caller mode or select another context.
        String hostMode = "network.awai.home".equals(caller.getPackageName()) ? caller.mode() : null;
        return InstalledAppRead.read(hostMode, Process.myUserHandle().equals(requestedProfile),
            target, packageId -> {
                try {
                    return caller.getPackageManager().getPackageInfo(packageId, 0).getLongVersionCode();
                } catch (PackageManager.NameNotFoundException absent) {
                    // The APK manifest explicitly makes this target visible in Home.
                    return null;
                }
            });
    }

    private AndroidInstalledAppRead() {}
}

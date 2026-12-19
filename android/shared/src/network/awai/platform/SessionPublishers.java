// Generated from awai-os/android/agent-home/design/session-publishers.mts.
package network.awai.platform;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import java.security.MessageDigest;

public final class SessionPublishers {
    private SessionPublishers() {}

    private static boolean pinned(String name, String digest) {
        if ("network.awai.home".equals(name)) return
            "c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb".equals(digest);
        if ("network.itonami.app".equals(name)) return
            "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4".equals(digest);
        if ("network.awai.murakumo".equals(name)) return
            "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4".equals(digest);
        if ("network.awai.store".equals(name)) return
            "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5".equals(digest);
        return false;
    }

    static boolean accepts(String self, String ownDigest, String peer, String peerDigest) {
        if (!pinned(self, ownDigest) || !pinned(peer, peerDigest)) return false;
        return ("network.awai.home".equals(self) && "network.itonami.app".equals(peer))
            || ("network.awai.home".equals(self) && "network.awai.murakumo".equals(peer))
            || ("network.awai.home".equals(self) && "network.awai.store".equals(peer))
            || ("network.awai.store".equals(self) && "network.awai.home".equals(peer));
    }

    private static String current(PackageManager pm, String name) throws Exception {
        PackageInfo info = pm.getPackageInfo(name, PackageManager.GET_SIGNING_CERTIFICATES);
        ApplicationInfo app = info.applicationInfo;
        if (!name.equals(info.packageName) || app == null || !app.enabled || info.signingInfo == null
            || (app.flags & (ApplicationInfo.FLAG_DEBUGGABLE | ApplicationInfo.FLAG_SUSPENDED)) != 0) return null;
        Signature[] signers = info.signingInfo.getApkContentsSigners();
        if (signers == null || signers.length != 1) return null;
        byte[] digest = MessageDigest.getInstance("SHA-256").digest(signers[0].toByteArray());
        StringBuilder hex = new StringBuilder(64);
        for (byte b : digest) hex.append(Character.forDigit((b >> 4) & 15, 16)).append(Character.forDigit(b & 15, 16));
        return hex.toString();
    }

    // Only for the calendar visibility receipt. Home still verifies the
    // installed Yotei APK against its full offline approval via AccountGate.
    static boolean calendarHome(Context context) {
        String name = "network.awai.home";
        try { return pinned(name, current(context.getPackageManager(), name)); }
        catch (Exception unavailable) { return false; }
    }

    public static boolean trusted(Context context, String peer) {
        try {
            String self = context.getPackageName();
            PackageManager pm = context.getPackageManager();
            return accepts(self, current(pm, self), peer, current(pm, peer));
        } catch (Exception unavailable) { return false; }
    }
}

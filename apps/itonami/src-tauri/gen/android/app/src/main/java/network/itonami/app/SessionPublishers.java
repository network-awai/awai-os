// Generated from awai-os/android/agent-home/design/session-publishers.mts.
package network.itonami.app;

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import java.security.MessageDigest;

public final class SessionPublishers {
    private SessionPublishers() {}

    private static boolean pinned(String name, String digest) {
        if ("network.itonami.app".equals(name)) return
            "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4".equals(digest);
        if ("network.awai.home".equals(name)) return
            "c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb".equals(digest);
        if ("network.awai.murakumo".equals(name)) return
            "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4".equals(digest);
        return false;
    }

    static boolean accepts(String self, String ownDigest, String peer, String peerDigest) {
        if (!pinned(self, ownDigest) || !pinned(peer, peerDigest)) return false;
        return ("network.itonami.app".equals(self) && "network.awai.home".equals(peer))
            || ("network.itonami.app".equals(self) && "network.awai.murakumo".equals(peer));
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

    public static boolean trusted(Context context, String peer) {
        try {
            String self = context.getPackageName();
            PackageManager pm = context.getPackageManager();
            return accepts(self, current(pm, self), peer, current(pm, peer));
        } catch (Exception unavailable) { return false; }
    }
}

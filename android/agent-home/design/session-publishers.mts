// AWAI-4094 publisher records. Home uses the delegated signer's home-apk key,
// Store is the APK publisher (not the repository), and both IPC endpoints share a key.
const ipc = "24cb740848c3fd946decb46f3d0b6b871b7d3ce097a30eb30f5ddcd5d81c67f4";
export const publishers = {
  home: ["home", "network.awai.home", "c1bb6041453636e7c872303e9d3bb7d5e35291b8de79582adc17ba37aedfecfb"],
  store: ["itonami-store", "network.awai.store", "424f814de7f56a3302f38dcb5a72ed14c2eb7692816a435145dfbc4493f849d5"],
  agent: ["itonami", "network.itonami.app", ipc],
  model: ["murakumo", "network.awai.murakumo", ipc],
} as const;
type Role = keyof typeof publishers;
// Directed observations. No transitive trust, including other apps with the IPC key.
export const observations: readonly [Role, Role][] = [
  ["home", "agent"], ["home", "model"], ["home", "store"],
  ["store", "home"], ["agent", "home"], ["agent", "model"],
];

type Entry = {id: string; package: string; signerSha256: string};
// Read-only role check. stage-standard-apps still has to verify each actual APK against this lock.
export function checkSessionPublishers(lock: {schema: string; home: Entry; apps: Entry[]}) {
  if (lock?.schema !== "awai.desktop.standard-apps.v1" || !Array.isArray(lock.apps)) return false;
  const entries = [lock.home, ...lock.apps];
  return Object.values(publishers).every(([id, pkg, cert]) => {
    const matches = entries.filter(p => p?.id === id || p?.package === pkg);
    return matches.length === 1 && (matches[0] === lock.home) === (id === "home")
      && matches[0].id === id && matches[0].package === pkg && matches[0].signerSha256 === cert;
  });
}

export function javaSource(namespace: "network.awai.platform" | "network.itonami.app") {
  const allowed = observations.filter(([from]) => namespace === "network.itonami.app"
    ? from === "agent" : from !== "agent");
  const roles = [...new Set(allowed.flat())];
  return `// Generated from awai-os/android/agent-home/design/session-publishers.mts.
package ${namespace};

import android.content.Context;
import android.content.pm.ApplicationInfo;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import java.security.MessageDigest;

public final class SessionPublishers {
    private SessionPublishers() {}

    private static boolean pinned(String name, String digest) {
${roles.map(role => {
  const [, pkg, digest] = publishers[role];
  return `        if ("${pkg}".equals(name)) return
            "${digest}".equals(digest);`;
}).join("\n")}
        return false;
    }

    static boolean accepts(String self, String ownDigest, String peer, String peerDigest) {
        if (!pinned(self, ownDigest) || !pinned(peer, peerDigest)) return false;
        return ${allowed.map(([from, to]) => `("${publishers[from][1]}".equals(self) && "${publishers[to][1]}".equals(peer))`).join("\n            || ")};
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

${namespace === "network.awai.platform" ? `    // Only for the calendar visibility receipt. Home still verifies the
    // installed Yotei APK against its full offline approval via AccountGate.
    static boolean calendarHome(Context context) {
        String name = "network.awai.home";
        try { return pinned(name, current(context.getPackageManager(), name)); }
        catch (Exception unavailable) { return false; }
    }

` : ""}    public static boolean trusted(Context context, String peer) {
        try {
            String self = context.getPackageName();
            PackageManager pm = context.getPackageManager();
            return accepts(self, current(pm, self), peer, current(pm, peer));
        } catch (Exception unavailable) { return false; }
    }
}
`;
}


// Local preflight for the agent profile only. A successful result says nothing about installed bytes.
if (import.meta.main) {
  const {readFileSync} = await import("node:fs");
  if (process.argv.length !== 3) throw Error("Usage: node design/session-publishers.mts STANDARD_APPS_LOCK");
  const rolePinsMatch = checkSessionPublishers(JSON.parse(readFileSync(process.argv[2], "utf8")));
  console.log(JSON.stringify({rolePinsMatch, scope:"lock-only"}));
  if (!rolePinsMatch) process.exitCode = 1;
}

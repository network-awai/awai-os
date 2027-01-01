package network.awai.platform;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import android.content.res.AssetManager;
import java.nio.file.Files;
import java.nio.file.Path;

/** The calendar added from the Store: opened by the app that carries the reviewed list, for the reviewed file only. */
public final class CalendarCases {
    private static final byte[] PUBLISHER = {1}, OTHER = {2};
    private static Path apk;

    private static PackageInfo calendar(byte[] signer, long version, String... permissions) {
        PackageInfo app = new PackageInfo();
        app.packageName = AccountGate.YOTEI;
        app.version = version;
        app.requestedPermissions = permissions;
        app.applicationInfo.sourceDir = apk.toString();
        app.signingInfo = new SigningInfo(new Signature(signer));
        return app;
    }

    private static void expect(LaunchRule.Outcome wanted, String host, PackageInfo app, String list, String what) {
        PackageManager packages = new PackageManager();
        if (app != null) packages.installed.put(AccountGate.YOTEI, app);
        AssetManager assets = new AssetManager();
        if (list != null) assets.files.put("calendar-approvals.json", list);
        LaunchRule.Outcome got = AccountGate.launch(new Context(host, packages, assets), AccountGate.YOTEI);
        if (got != wanted) throw new AssertionError(host + ", " + what + ": " + got);
    }

    public static void main(String[] args) throws Exception {
        apk = Files.createTempFile("calendar", ".apk");
        try {
            byte[] reviewed = "the reviewed calendar".getBytes("UTF-8");
            String list = "{\"schema\": \"awai.android.calendar-approvals.v1\", \"apks\": [{\"versionCode\": 16, \"bytes\": " + reviewed.length
                    + ", \"signerSha256\": \"" + Integrity.sha256(PUBLISHER) + "\", \"sha256\": \"" + Integrity.sha256(reviewed) + "\"}]}";
            for (String host : new String[] {"network.awai.home", AccountGate.STORE}) {
                Files.write(apk, reviewed);
                expect(LaunchRule.Outcome.OPEN, host, calendar(PUBLISHER, 16), list, "the reviewed file");
                expect(LaunchRule.Outcome.STORE_APP, host, calendar(PUBLISHER, 16), null, "no list");
                expect(LaunchRule.Outcome.STORE_APP, host, calendar(OTHER, 16), list, "another signer");
                expect(LaunchRule.Outcome.STORE_APP, host, calendar(PUBLISHER, 17), list, "another version");
                expect(LaunchRule.Outcome.STORE_APP, host, calendar(PUBLISHER, 16, "android.permission.INTERNET"), list, "a permission");
                expect(LaunchRule.Outcome.STORE_APP, host, null, list, "not installed");
                byte[] changed = reviewed.clone();
                changed[0]++;
                Files.write(apk, changed);
                expect(LaunchRule.Outcome.STORE_APP, host, calendar(PUBLISHER, 16), list, "a changed file of the same size");
            }
            System.out.println("OK");
        } finally {
            Files.delete(apk);
        }
    }
}

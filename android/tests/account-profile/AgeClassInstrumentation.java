package network.awai.home;

import android.app.Activity;
import android.app.Instrumentation;
import android.content.Context;
import android.os.Bundle;
import java.nio.charset.StandardCharsets;
import java.util.ArrayList;
import java.util.List;
import network.awai.platform.AccountGate.Action;
import network.awai.platform.AgeClasses;
import network.awai.platform.Integrity;
import network.awai.platform.KeyList;
import org.json.JSONArray;
import org.json.JSONObject;

/**
 * Home's own check of an app's age class (AWAI-4261), without the Store in front of it. Built and signed with throwaway keys by
 * store-fdroid-fixture.mts, which also writes the catalogs. Runs inside the test Home and changes nothing on the device.
 */
public final class AgeClassInstrumentation extends Instrumentation {
    private final List<String> passed = new ArrayList<>();
    private Context home, test;
    private AgeClasses approved;
    private long now;

    @Override public void onCreate(Bundle options) { super.onCreate(options); start(); }

    @Override public void onStart() {
        Bundle result = new Bundle();
        int code = Activity.RESULT_CANCELED;
        try {
            run();
            code = Activity.RESULT_OK;
        } catch (Throwable failed) {
            result.putString("failure", String.valueOf(failed));
        }
        result.putString("passed", String.join(";", passed));
        finish(code, result);
    }

    private void run() throws Exception {
        home = getTargetContext();
        test = getContext();
        now = System.currentTimeMillis() / 1000;
        approved = AgeClasses.load(home);
        KeyList keys = KeyList.verify(read(home, "keys.txt"), read(home, "keys.sig"), read(home, "store-root.der"), now, 0);
        byte[] catalog = read(test, "good.json"), signature = read(test, "good.sig");
        JSONArray apps = new JSONObject(new String(catalog, StandardCharsets.UTF_8)).getJSONArray("apps");
        JSONObject app = null;
        for (int i = 0; i < apps.length(); i++) if ("network.awai.gaka".equals(apps.getJSONObject(i).getString("id"))) app = apps.getJSONObject(i);
        String id = app.getString("id"), digest = app.getJSONArray("artifacts").getJSONObject(0).getString("sha256");
        String signer = app.getJSONArray("artifacts").getJSONObject(0).getString("signerSha256");
        long version = app.getLong("versionCode");

        AccountEligibility.Rule rule = AccountEligibility.rule(id, Action.INSTALL, version, digest, catalog, signature, keys, approved, now);
        check("approved class", rule != null && rule.minimum == AccountProfile.Age.TEEN && rule.countryPolicyVersion == 0);
        check("automatic update has the same rule", AccountEligibility.rule(id, Action.AUTO_UPDATE, version, digest, catalog, signature, keys, approved, now) != null);
        none("another version", id, version + 1, digest, catalog, signature, keys, now);
        none("another file", id, version, digest.replace(digest.charAt(0), digest.charAt(0) == 'a' ? 'b' : 'a'), catalog, signature, keys, now);
        none("an app that is not in the catalog", "network.awai.absent", version, digest, catalog, signature, keys, now);
        byte[] changed = new String(catalog, StandardCharsets.UTF_8).replace("\"minimumAge\":\"13-17\"", "\"minimumAge\":\"18-plus\"").getBytes(StandardCharsets.UTF_8);
        check("the change is a change", !java.util.Arrays.equals(changed, catalog));
        none("class changed after signing", id, version, digest, changed, signature, keys, now);
        none("signed by another key", id, version, digest, catalog, read(test, "other-key.sig"), keys, now);
        none("no catalog", id, version, digest, null, null, keys, now);
        none("no key list", id, version, digest, catalog, signature, null, now);
        none("expired catalog", id, version, digest, catalog, signature, keys, now + 60L * 86400);
        for (String wrong : new String[]{"missing", "lower", "unknown"})
            none("class " + wrong, id, version, digest, read(test, wrong + ".json"), read(test, wrong + ".sig"), keys, now);
        AccountEligibility.Rule higher = AccountEligibility.rule(id, Action.INSTALL, version, digest, read(test, "higher.json"), read(test, "higher.sig"), keys, approved, now);
        check("a higher class than approved counts", higher != null && higher.minimum == AccountProfile.Age.ADULT);

        check("approval is bound to the publisher", approved.allows(id, signer, 13) && !approved.allows(id, signer.replace(signer.charAt(0), signer.charAt(0) == 'a' ? 'b' : 'a'), 18));
        check("too young", !approved.allows(id, signer, 0));
        check("a proposed row is not approved", approved.approvedMinimum("network.awai.murakumo", signer) == -1);
    }

    private void none(String what, String id, long version, String digest, byte[] catalog, byte[] signature, KeyList keys, long at) throws Exception {
        check(what, AccountEligibility.rule(id, Action.INSTALL, version, digest, catalog, signature, keys, approved, at) == null);
    }
    private void check(String what, boolean ok) {
        if (!ok) throw new AssertionError(what);
        passed.add(what);
    }
    private static byte[] read(Context from, String asset) throws Exception { return Integrity.read(from.getAssets().open(asset), 131072); }
}

package network.awai.home;

import java.nio.charset.StandardCharsets;
import java.util.Collections;
import java.util.HashSet;
import java.util.Set;
import network.awai.platform.AccountGate.Action;
import network.awai.platform.AccountGate.Decision;
import network.awai.platform.AgeClasses;
import network.awai.platform.KeyList;
import org.json.JSONArray;
import org.json.JSONObject;

/** OS-reviewed eligibility is independent of Store signing and broker consent. */
final class AccountEligibility {
    // The class of an app travels in the signed catalog entry of the exact version and digest ("minimumAge"). The owner
    // approves the lowest class per package and publisher (AgeClasses), once for all versions.
    // The offline calendar's all-ages, region-neutral baseline lives in AccountGate.
    private static final CountryPolicy COUNTRY_POLICY = null;

    static final class Rule {
        final AccountProfile.Age minimum;
        final int countryPolicyVersion;

        Rule(AccountProfile.Age minimum, int countryPolicyVersion) {
            this.minimum = minimum;
            this.countryPolicyVersion = countryPolicyVersion;
        }
    }

    static final class CountryPolicy {
        final int version;
        final long expiresAt;
        final Set<String> countries;

        CountryPolicy(int version, long expiresAt, Set<String> countries) {
            this.version = version;
            this.expiresAt = expiresAt;
            this.countries = Collections.unmodifiableSet(new HashSet<>(countries));
        }
    }

    private AccountEligibility() {}

    /**
     * The rule for one app, version and digest of the Store, or null when there is no approved class. Home checks the catalog's
     * signature itself. A class that is missing, unknown or lower than the approved one is no class; a higher one counts.
     */
    static Rule rule(String id, Action action, long version, String digest, byte[] catalog, byte[] signature, KeyList keys,
                     AgeClasses approved, long nowSeconds) throws Exception {
        if (action == Action.USE || version <= 0 || digest == null || !digest.matches("[0-9a-f]{64}") || catalog == null
                || catalog.length == 0 || catalog.length > 131072 || keys == null || keys.expiresAt <= nowSeconds
                || !keys.authentic(KeyList.CATALOG, catalog, signature)) return null;
        JSONObject signed = new JSONObject(new String(catalog, StandardCharsets.UTF_8));
        if (!"itonami.store.bundled.v1".equals(signed.getString("schema")) || signed.getLong("expiresAt") <= nowSeconds) return null;
        JSONArray apps = signed.getJSONArray("apps");
        JSONObject app = null;
        for (int i = 0; i < apps.length(); i++) {
            if (!id.equals(apps.getJSONObject(i).getString("id"))) continue;
            if (app != null) return null;
            app = apps.getJSONObject(i);
        }
        if (app == null || app.getLong("versionCode") != version || !(app.opt("minimumAge") instanceof String)) return null;
        JSONObject apk = null;
        JSONArray artifacts = app.getJSONArray("artifacts");
        for (int i = 0; i < artifacts.length(); i++) {
            if (!"android".equals(artifacts.getJSONObject(i).optString("platform"))) continue;
            if (apk != null) return null;
            apk = artifacts.getJSONObject(i);
        }
        if (apk == null || !digest.equals(apk.getString("sha256"))) return null;
        int stated = AgeClasses.minimumAge(app.getString("minimumAge"));
        int lowest = approved.approvedMinimum(id, apk.getString("signerSha256"));
        if (stated < 0 || lowest < 0 || stated < lowest) return null;
        for (AccountProfile.Age age : AccountProfile.Age.values()) if (age.minimumAge == stated) return new Rule(age, 0);
        return null;
    }

    static Decision evaluate(AccountProfile profile, Rule rule, long now) {
        // The provider has no qualified jurisdiction evidence in this release.
        return evaluate(profile, rule, COUNTRY_POLICY, null, now);
    }

    static Decision evaluate(AccountProfile profile, Rule rule, CountryPolicy policy, String verifiedJurisdiction, long now) {
        if (rule == null || rule.minimum == null || rule.countryPolicyVersion < 0) return Decision.UNCLASSIFIED;
        if (profile == null || profile.age == null) return Decision.ACCOUNT_REQUIRED;
        if (profile.age.minimumAge < rule.minimum.minimumAge) return Decision.AGE_RESTRICTED;
        if (rule.countryPolicyVersion == 0) return Decision.ALLOW; // explicitly reviewed region-neutral
        if (policy == null || policy.version != rule.countryPolicyVersion || now >= policy.expiresAt ||
                !AccountProfile.COUNTRIES.contains(verifiedJurisdiction) || !policy.countries.contains(verifiedJurisdiction))
            return Decision.REGION_RESTRICTED;
        return Decision.ALLOW;
    }
}

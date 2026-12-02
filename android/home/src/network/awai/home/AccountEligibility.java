package network.awai.home;

import java.util.Collections;
import java.util.HashSet;
import java.util.Map;
import java.util.Set;
import network.awai.platform.AccountGate.Action;
import network.awai.platform.AccountGate.Decision;

/** OS-reviewed eligibility is independent of Store signing and broker consent. */
final class AccountEligibility {
    // Reviewed rules must bind the product, action, version and digest.
    // No account-gated targets have reviewed rules for this release.
    // The offline calendar's all-ages, region-neutral baseline lives in AccountGate.
    private static final Map<String, Rule> REVIEWED_TARGETS = Collections.emptyMap();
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

    static Rule rule(String id, Action action, long version, String digest) {
        if (version <= 0 || digest == null || !digest.matches("[0-9a-f]{64}")) return null;
        return REVIEWED_TARGETS.get(id + "/" + action.name() + "/" + version + "/" + digest);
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

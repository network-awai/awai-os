package network.awai.inference.broker;

import java.util.Collection;
import java.util.Collections;
import java.util.HashMap;
import java.util.HashSet;
import java.util.Locale;
import java.util.Map;
import java.util.Set;

/**
 * Build-profile-aware Android APK signer certificate SHA-256 pin configuration (AWAI-4309 Slice 10).
 *
 * Security invariants:
 * - Never embeds or accepts production private keys; validates only public certificate SHA-256 pins.
 * - In RELEASE profile, fails closed (admits zero callers / refuses broker binding) whenever the
 *   injected signer pin is missing, malformed, a placeholder (all-0 / all-f), or matches the known
 *   dev-QA debug keystore SHA-256.
 * - In DEV_QA profile, still requires an explicit 64-char hex SHA-256 pin (never wildcard or blank)
 *   for broker allowlists, while allowing dev-QA debug keystores during local emulator verification.
 */
public final class SignerPinConfig {
    public enum BuildProfile {
        DEV_QA,
        RELEASE;

        public static BuildProfile parseFailClosed(String raw) {
            if (raw != null && "dev-qa".equalsIgnoreCase(raw.trim())) {
                return DEV_QA;
            }
            return RELEASE;
        }
    }

    /**
     * SHA-256 fingerprint of the standard local Android dev-QA debug keystore used in emulator QA.
     * Strictly forbidden in RELEASE builds.
     */
    public static final String DEV_QA_DEBUG_SIGNER_SHA256 =
            "1c73b625bebc3e897b27d74e32813c12c34628288f037eed59ec6120d6f65061";

    private static final String PLACEHOLDER_ZERO_SHA256 =
            "0000000000000000000000000000000000000000000000000000000000000000";
    private static final String PLACEHOLDER_FF_SHA256 =
            "ffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffffff";

    private final BuildProfile profile;
    private final Map<String, Set<String>> allowedCallerPins;
    private final String expectedBrokerSignerSha256;
    private final boolean failClosed;
    private final String refusalReason;

    private SignerPinConfig(
            BuildProfile profile,
            Map<String, Set<String>> allowedCallerPins,
            String expectedBrokerSignerSha256,
            boolean failClosed,
            String refusalReason) {
        this.profile = profile;
        this.allowedCallerPins = Collections.unmodifiableMap(allowedCallerPins);
        this.expectedBrokerSignerSha256 = expectedBrokerSignerSha256;
        this.failClosed = failClosed;
        this.refusalReason = refusalReason;
    }

    public static String normalizeSha256(String raw) {
        if (raw == null) {
            return "";
        }
        return raw.trim().replace(":", "").toLowerCase(Locale.ROOT);
    }

    public static boolean isDevQaDebugPin(String sha256) {
        return DEV_QA_DEBUG_SIGNER_SHA256.equals(normalizeSha256(sha256));
    }

    public static boolean isPlaceholderPin(String sha256) {
        String norm = normalizeSha256(sha256);
        return PLACEHOLDER_ZERO_SHA256.equals(norm) || PLACEHOLDER_FF_SHA256.equals(norm);
    }

    /**
     * Validates a single signer SHA-256 pin for the given build profile.
     * Returns null when valid, or a fixed fail-closed refusal code string when invalid.
     */
    public static String validatePinForProfile(BuildProfile profile, String rawPin) {
        BuildProfile effective = profile == null ? BuildProfile.RELEASE : profile;
        String norm = normalizeSha256(rawPin);
        if (norm.isEmpty()) {
            return effective == BuildProfile.RELEASE ? "release-pin-missing" : "dev-qa-pin-missing";
        }
        if ("*".equals(norm) || !CallerIdentity.isSha256Hex(norm)) {
            return effective == BuildProfile.RELEASE ? "release-pin-invalid-format" : "dev-qa-pin-invalid-format";
        }
        if (isPlaceholderPin(norm)) {
            return effective == BuildProfile.RELEASE
                    ? "release-pin-placeholder-forbidden"
                    : "dev-qa-pin-placeholder-forbidden";
        }
        if (effective == BuildProfile.RELEASE && isDevQaDebugPin(norm)) {
            return "release-pin-dev-qa-forbidden";
        }
        return null;
    }

    /**
     * Verifies a broker APK's observed signing certificate SHA-256 against the configured profile
     * and injected pin. In RELEASE profile, a valid non-dev-QA injected pin is mandatory.
     */
    public static boolean isValidBrokerSignerPin(
            BuildProfile profile, String injectedExpectedPin, String observedBrokerCertSha256) {
        BuildProfile effective = profile == null ? BuildProfile.RELEASE : profile;
        String observed = normalizeSha256(observedBrokerCertSha256);
        if (!CallerIdentity.isSha256Hex(observed) || isPlaceholderPin(observed)) {
            return false;
        }
        String injected = normalizeSha256(injectedExpectedPin);
        if (effective == BuildProfile.RELEASE) {
            if (validatePinForProfile(BuildProfile.RELEASE, injected) != null) {
                return false;
            }
            if (isDevQaDebugPin(observed)) {
                return false;
            }
            return injected.equals(observed);
        }
        if (injected.isEmpty()) {
            // DEV_QA without an explicit pin relies on PackageManager.SIGNATURE_MATCH.
            return true;
        }
        if (validatePinForProfile(BuildProfile.DEV_QA, injected) != null) {
            return false;
        }
        return injected.equals(observed);
    }

    /**
     * Builds a SignerPinConfig sharing one injected signer pin across an explicit list of caller packages.
     * Any validation failure produces a fail-closed config with an empty allowlist.
     */
    public static SignerPinConfig forProfile(
            BuildProfile profile, String injectedSignerSha256, Collection<String> allowedPackages) {
        BuildProfile effective = profile == null ? BuildProfile.RELEASE : profile;
        String err = validatePinForProfile(effective, injectedSignerSha256);
        if (err != null) {
            return failClosed(effective, err);
        }
        if (allowedPackages == null || allowedPackages.isEmpty()) {
            return failClosed(effective, "caller-allowlist-empty");
        }
        String normPin = normalizeSha256(injectedSignerSha256);
        Map<String, Set<String>> map = new HashMap<>();
        for (String pkg : allowedPackages) {
            if (pkg == null) {
                return failClosed(effective, "invalid-caller-package");
            }
            String cleanPkg = pkg.trim();
            if (cleanPkg.isEmpty() || "*".equals(cleanPkg)) {
                return failClosed(effective, "invalid-caller-package");
            }
            map.computeIfAbsent(cleanPkg, k -> new HashSet<String>()).add(normPin);
        }
        Map<String, Set<String>> frozen = new HashMap<>();
        for (Map.Entry<String, Set<String>> e : map.entrySet()) {
            frozen.put(e.getKey(), Collections.unmodifiableSet(new HashSet<>(e.getValue())));
        }
        return new SignerPinConfig(effective, frozen, normPin, false, "");
    }

    /**
     * Parses a comma-separated {@code package=sha256} allowlist specification (supporting distinct
     * publisher keys per Android package, e.g. Murakumo IPC vs Drive). Fails closed if any entry
     * is malformed or violates the build profile's pin rules.
     */
    public static SignerPinConfig fromPackagePinSpec(BuildProfile profile, String csvSpec) {
        BuildProfile effective = profile == null ? BuildProfile.RELEASE : profile;
        if (csvSpec == null || csvSpec.trim().isEmpty()) {
            return failClosed(effective, effective == BuildProfile.RELEASE
                    ? "release-pin-missing" : "dev-qa-pin-missing");
        }
        Map<String, Set<String>> map = new HashMap<>();
        String[] entries = csvSpec.split(",");
        for (String entry : entries) {
            String trimmed = entry.trim();
            if (trimmed.isEmpty()) {
                return failClosed(effective, "invalid-pin-spec");
            }
            int eq = trimmed.indexOf('=');
            if (eq <= 0 || eq == trimmed.length() - 1) {
                return failClosed(effective, "invalid-pin-spec");
            }
            String pkg = trimmed.substring(0, eq).trim();
            String pin = trimmed.substring(eq + 1).trim();
            if (pkg.isEmpty() || "*".equals(pkg)) {
                return failClosed(effective, "invalid-caller-package");
            }
            String err = validatePinForProfile(effective, pin);
            if (err != null) {
                return failClosed(effective, err);
            }
            map.computeIfAbsent(pkg, k -> new HashSet<String>()).add(normalizeSha256(pin));
        }
        if (map.isEmpty()) {
            return failClosed(effective, "caller-allowlist-empty");
        }
        Map<String, Set<String>> frozen = new HashMap<>();
        for (Map.Entry<String, Set<String>> e : map.entrySet()) {
            frozen.put(e.getKey(), Collections.unmodifiableSet(new HashSet<>(e.getValue())));
        }
        return new SignerPinConfig(effective, frozen, "", false, "");
    }

    private static SignerPinConfig failClosed(BuildProfile profile, String reason) {
        return new SignerPinConfig(profile, Collections.<String, Set<String>>emptyMap(), "", true, reason);
    }

    public BuildProfile getProfile() {
        return profile;
    }

    public boolean isFailClosed() {
        return failClosed;
    }

    public String getRefusalReason() {
        return refusalReason;
    }

    public String getExpectedBrokerSignerSha256() {
        return expectedBrokerSignerSha256;
    }

    public Map<String, Set<String>> getAllowedCallerPins() {
        return allowedCallerPins;
    }

    public void requireValidOrThrow() {
        if (failClosed) {
            throw new IllegalStateException("signer pin configuration refused (" + profile + "): " + refusalReason);
        }
    }
}

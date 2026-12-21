/*
 * AWAI-4581: dual-tier Enrolled Controller vs Ephemeral AgentLease revocation policy.
 *
 * Separates:
 *   - Enrolled fleet/owner controller keys (dango/caveat-wire-v1 scoped delegation metadata +
 *     ADB public key fingerprint pin, revoked ONLY by explicit owner forget-enrolled-controller
 *     or forget-all action), from
 *   - Ephemeral 30-minute task AgentLease keys (revoked on Stop, Esc x2, expiry, or reboot).
 *
 * Fail-closed invariant:
 *   When ZERO valid (non-revoked, unexpired, valid-digest) enrolled controllers remain in the
 *   currently paired ADB devices, ephemeral revocation falls back to full wipe:
 *   clearAllDebuggingKeys = true, preserveWirelessDebugging = false.
 *
 * No Android framework imports so plain javac/java unit tests cover every case.
 */
package network.awai.agentaccess;

import java.util.ArrayList;
import java.util.Collections;
import java.util.LinkedHashSet;
import java.util.List;
import java.util.Locale;
import java.util.Set;
import java.util.regex.Pattern;

final class EnrolledControllerPolicy {
    static final String DANGO_WIRE = "dango/caveat-wire-v1";
    static final long MAX_ENROLL_TTL_MS = 30L * 24L * 60L * 60L * 1000L;

    private static final Pattern ID_RE = Pattern.compile("^[a-z0-9][a-z0-9._-]{0,79}$");
    private static final Pattern SHA256_RE = Pattern.compile("^[0-9a-f]{64}$");
    private static final Pattern COLON_FP_RE = Pattern.compile("^[0-9A-F]{2}(:[0-9A-F]{2}){15,31}$");

    enum RevocationMode {
        EPHEMERAL_LEASE_ONLY,
        FORGET_SINGLE_CONTROLLER,
        FORGET_ALL
    }

    static final class ControllerRecord {
        final String controllerId;
        final String keyFingerprint;
        final String dangoScopeDigest;
        final String dangoCaveatDigest;
        final long enrolledAtWallMs;
        final long expiresAtWallMs;
        final boolean revoked;

        ControllerRecord(
                String controllerId,
                String keyFingerprint,
                String dangoScopeDigest,
                String dangoCaveatDigest,
                long enrolledAtWallMs,
                long expiresAtWallMs,
                boolean revoked) {
            this.controllerId = controllerId == null ? "" : controllerId.trim();
            this.keyFingerprint = normalizeFingerprint(keyFingerprint);
            this.dangoScopeDigest = dangoScopeDigest == null ? "" : dangoScopeDigest.trim().toLowerCase(Locale.ROOT);
            this.dangoCaveatDigest = dangoCaveatDigest == null ? "" : dangoCaveatDigest.trim().toLowerCase(Locale.ROOT);
            this.enrolledAtWallMs = enrolledAtWallMs;
            this.expiresAtWallMs = expiresAtWallMs;
            this.revoked = revoked;
        }

        boolean isValidRecord() {
            if (!ID_RE.matcher(controllerId).matches()) return false;
            if (keyFingerprint.isEmpty()) return false;
            if (!SHA256_RE.matcher(dangoScopeDigest).matches()) return false;
            if (!SHA256_RE.matcher(dangoCaveatDigest).matches()) return false;
            if (enrolledAtWallMs <= 0L || expiresAtWallMs <= enrolledAtWallMs) return false;
            if (expiresAtWallMs - enrolledAtWallMs > MAX_ENROLL_TTL_MS) return false;
            return true;
        }

        boolean isActiveAt(long nowWallMs) {
            return !revoked && isValidRecord() && nowWallMs >= enrolledAtWallMs && nowWallMs < expiresAtWallMs;
        }

        /** Serializes one record safely (no secrets, PEMs, or raw keys). */
        String serialize() {
            return controllerId + "|"
                    + keyFingerprint + "|"
                    + dangoScopeDigest + "|"
                    + dangoCaveatDigest + "|"
                    + enrolledAtWallMs + "|"
                    + expiresAtWallMs + "|"
                    + (revoked ? "1" : "0");
        }

        static ControllerRecord deserialize(String line) {
            if (line == null || line.isEmpty()) return null;
            String[] parts = line.split("\\|", -1);
            if (parts.length != 7) return null;
            try {
                long enrolled = Long.parseLong(parts[4]);
                long expires = Long.parseLong(parts[5]);
                boolean revoked = "1".equals(parts[6]);
                if (!"0".equals(parts[6]) && !"1".equals(parts[6])) return null;
                ControllerRecord rec = new ControllerRecord(
                        parts[0], parts[1], parts[2], parts[3], enrolled, expires, revoked);
                return rec.isValidRecord() ? rec : null;
            } catch (NumberFormatException ignored) {
                return null;
            }
        }
    }

    static final class RevocationPlan {
        final List<String> fingerprintsToUnpair;
        final List<String> preservedEnrolledFingerprints;
        final boolean clearAllDebuggingKeys;
        final boolean preserveWirelessDebugging;

        RevocationPlan(
                List<String> fingerprintsToUnpair,
                List<String> preservedEnrolledFingerprints,
                boolean clearAllDebuggingKeys,
                boolean preserveWirelessDebugging) {
            this.fingerprintsToUnpair = Collections.unmodifiableList(fingerprintsToUnpair);
            this.preservedEnrolledFingerprints = Collections.unmodifiableList(preservedEnrolledFingerprints);
            this.clearAllDebuggingKeys = clearAllDebuggingKeys;
            this.preserveWirelessDebugging = preserveWirelessDebugging;
        }
    }

    private EnrolledControllerPolicy() {}

    /**
     * Normalizes an ADB fingerprint (colon-hex MD5/SHA256 or bare 64-hex SHA256).
     * Rejects whitespace, PEM headers, private key markers, or arbitrary text (ADR-0093).
     */
    static String normalizeFingerprint(String raw) {
        if (raw == null) return "";
        String trimmed = raw.trim();
        if (trimmed.isEmpty() || trimmed.length() > 128) return "";
        String upper = trimmed.toUpperCase(Locale.ROOT);
        if (upper.contains("PRIVATE") || upper.contains("BEGIN") || upper.contains("OP://")) return "";
        for (int i = 0; i < upper.length(); i++) {
            char ch = upper.charAt(i);
            boolean ok = (ch >= '0' && ch <= '9') || (ch >= 'A' && ch <= 'F') || ch == ':';
            if (!ok) return "";
        }
        if (COLON_FP_RE.matcher(upper).matches()) {
            return upper;
        }
        if (upper.length() == 64 && upper.indexOf(':') < 0) {
            return upper.toLowerCase(Locale.ROOT);
        }
        return "";
    }

    static boolean isValidFingerprint(String raw) {
        return !normalizeFingerprint(raw).isEmpty();
    }

    static List<ControllerRecord> deserializeAll(String stored) {
        if (stored == null || stored.trim().isEmpty()) {
            return Collections.emptyList();
        }
        List<ControllerRecord> out = new ArrayList<>();
        for (String line : stored.split("\\r?\\n")) {
            ControllerRecord rec = ControllerRecord.deserialize(line.trim());
            if (rec != null) out.add(rec);
        }
        return out;
    }

    static String serializeAll(List<ControllerRecord> records) {
        StringBuilder sb = new StringBuilder();
        for (ControllerRecord r : records) {
            if (!r.isValidRecord()) continue;
            if (sb.length() > 0) sb.append('\n');
            sb.append(r.serialize());
        }
        return sb.toString();
    }

    static RevocationPlan planRevocation(
            List<String> pairedFingerprints,
            List<ControllerRecord> enrolled,
            long nowWallMs,
            RevocationMode mode) {
        return planRevocation(pairedFingerprints, enrolled, nowWallMs, mode, null);
    }

    /**
     * Computes the exact fail-closed revocation plan.
     *
     * EPHEMERAL_LEASE_ONLY preserves only active, valid-digest enrolled controllers that are
     * currently paired. If zero such controllers remain, falls back to clearing all keys and
     * turning wireless debugging off.
     */
    static RevocationPlan planRevocation(
            List<String> pairedFingerprints,
            List<ControllerRecord> enrolled,
            long nowWallMs,
            RevocationMode mode,
            String targetControllerId) {
        List<String> pairedRaw = pairedFingerprints == null ? Collections.<String>emptyList() : pairedFingerprints;
        List<ControllerRecord> records = enrolled == null ? Collections.<ControllerRecord>emptyList() : enrolled;

        if (mode == null || mode == RevocationMode.FORGET_ALL) {
            return new RevocationPlan(new ArrayList<>(pairedRaw), Collections.<String>emptyList(), true, false);
        }

        Set<String> activeEnrolledFps = new LinkedHashSet<>();
        for (ControllerRecord r : records) {
            if (r == null || !r.isActiveAt(nowWallMs)) continue;
            if (mode == RevocationMode.FORGET_SINGLE_CONTROLLER
                    && targetControllerId != null
                    && targetControllerId.equals(r.controllerId)) {
                continue;
            }
            activeEnrolledFps.add(r.keyFingerprint);
        }

        List<String> toUnpair = new ArrayList<>();
        List<String> preserved = new ArrayList<>();
        for (String fp : pairedRaw) {
            String norm = normalizeFingerprint(fp);
            if (!norm.isEmpty() && activeEnrolledFps.contains(norm)) {
                preserved.add(fp);
            } else {
                toUnpair.add(fp);
            }
        }

        if (preserved.isEmpty()) {
            // Fail closed: zero valid enrolled controllers remain paired.
            return new RevocationPlan(new ArrayList<>(pairedRaw), Collections.<String>emptyList(), true, false);
        }

        return new RevocationPlan(toUnpair, preserved, false, true);
    }
}

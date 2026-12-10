package network.awai.inference.broker;

import java.util.Objects;

/**
 * Pure-Java Broker-side OS caller identity resolver (AWAI-4309 independent-signer addendum 463ffb14).
 *
 * Security invariants:
 * - Rejects negative UIDs and cross-user UIDs.
 * - Resolves packages for callingUid in the same Android user and UNCONDITIONALLY REJECTS shared
 *   UIDs (packages.length != 1) and unresolvable UIDs (null or empty).
 * - Rejects declaredPackageHint mismatches against the single kernel-attested package.
 * - Extracts ONLY the single current APK contents signer via SigningCertValidator (rejecting
 *   multi-signer APKs and never consulting getSigningCertificateHistory()).
 */
public final class CallerIdentityResolver implements CallerVerifier {
    public static final class CurrentSigners {
        private final boolean multipleSigners;
        private final byte[][] apkContentsSigners;

        public CurrentSigners(boolean multipleSigners, byte[][] apkContentsSigners) {
            this.multipleSigners = multipleSigners;
            this.apkContentsSigners = apkContentsSigners;
        }

        public boolean hasMultipleSigners() {
            return multipleSigners;
        }

        public byte[][] getApkContentsSigners() {
            return apkContentsSigners;
        }
    }

    public interface PlatformLookup {
        boolean isSameAndroidUser(int callingUid);

        String[] getPackagesForUid(int callingUid);

        CurrentSigners getCurrentApkSigners(String packageName);
    }

    private final PlatformLookup lookup;

    public CallerIdentityResolver(PlatformLookup lookup) {
        this.lookup = Objects.requireNonNull(lookup, "lookup");
    }

    @Override
    public CallerIdentity verifyCallingUid(int callingUid, String declaredPackageHint) {
        if (callingUid < 0) {
            return null;
        }
        if (!lookup.isSameAndroidUser(callingUid)) {
            return null;
        }
        String[] uidPackages = lookup.getPackagesForUid(callingUid);
        if (uidPackages == null || uidPackages.length != 1) {
            // Unresolvable UID or shared UID (length > 1) MUST fail closed unconditionally.
            return null;
        }
        String resolvedPackage = uidPackages[0];
        if (resolvedPackage == null || resolvedPackage.trim().isEmpty()) {
            return null;
        }
        resolvedPackage = resolvedPackage.trim();
        if (declaredPackageHint != null && !declaredPackageHint.isEmpty()
                && !declaredPackageHint.equals(resolvedPackage)) {
            return null;
        }
        CurrentSigners signers = lookup.getCurrentApkSigners(resolvedPackage);
        if (signers == null) {
            return null;
        }
        String certSha256 = SigningCertValidator.extractSingleCurrentSignerSha256(
                signers.hasMultipleSigners(), signers.getApkContentsSigners());
        if (certSha256 == null) {
            return null;
        }
        return new CallerIdentity(callingUid, resolvedPackage, certSha256);
    }
}

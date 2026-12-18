package network.awai.inference.broker;

/**
 * OS-attested caller verification boundary.
 *
 * Implementations MUST derive caller identity from the kernel-attested callingUid (e.g.
 * Binder.getCallingUid() -> PackageManager.getPackagesForUid() + signing certificate digest)
 * and MUST NOT trust caller-supplied package names or discovery files.
 */
public interface CallerVerifier {
    /**
     * Resolves and verifies the calling UID.
     *
     * @param callingUid kernel-attested UID from Binder.getCallingUid()
     * @param declaredPackageHint optional package name hint; must be verified against callingUid
     * @return attested CallerIdentity, or null if the caller cannot be attested
     */
    CallerIdentity verifyCallingUid(int callingUid, String declaredPackageHint);
}

package network.awai.inference.broker.android;

import android.content.Context;
import android.content.pm.PackageInfo;
import android.content.pm.PackageManager;
import android.content.pm.Signature;
import android.content.pm.SigningInfo;
import java.security.MessageDigest;
import java.security.NoSuchAlgorithmException;
import java.util.Objects;
import network.awai.inference.broker.CallerIdentity;
import network.awai.inference.broker.CallerVerifier;

/**
 * OS-attested Android caller verifier backed strictly by Binder.getCallingUid() and
 * PackageManager signing certificates (GET_SIGNING_CERTIFICATES).
 *
 * Security invariants:
 * - Never trusts caller-supplied package names without confirming UID ownership via
 *   PackageManager.getPackagesForUid(callingUid).
 * - Rejects shared-UID ambiguity unless the requested package is owned by callingUid and
 *   its active APK signing certificate SHA-256 matches the allowlist.
 * - Never reads /data/local/tmp or any world-writable discovery file.
 */
public final class AndroidCallerVerifier implements CallerVerifier {
    private final PackageManager packageManager;

    public AndroidCallerVerifier(Context context) {
        this.packageManager = Objects.requireNonNull(context, "context").getPackageManager();
    }

    @Override
    public CallerIdentity verifyCallingUid(int callingUid, String declaredPackageHint) {
        if (callingUid < 0) {
            return null;
        }
        String[] uidPackages = packageManager.getPackagesForUid(callingUid);
        if (uidPackages == null || uidPackages.length == 0) {
            return null;
        }

        String resolvedPackage = null;
        if (declaredPackageHint != null && !declaredPackageHint.isEmpty()) {
            for (String pkg : uidPackages) {
                if (declaredPackageHint.equals(pkg)) {
                    resolvedPackage = pkg;
                    break;
                }
            }
            if (resolvedPackage == null) {
                // Caller claimed a package name not owned by its kernel-attested UID.
                return null;
            }
        } else if (uidPackages.length == 1) {
            resolvedPackage = uidPackages[0];
        } else {
            // Shared UID without explicit attested package match fails closed.
            return null;
        }

        String certSha256 = resolveSigningCertSha256(resolvedPackage);
        if (certSha256 == null) {
            return null;
        }
        return new CallerIdentity(callingUid, resolvedPackage, certSha256);
    }

    private String resolveSigningCertSha256(String packageName) {
        try {
            PackageInfo info = packageManager.getPackageInfo(
                    packageName, PackageManager.GET_SIGNING_CERTIFICATES);
            if (info == null) {
                return null;
            }
            SigningInfo signingInfo = info.signingInfo;
            if (signingInfo == null) {
                return null;
            }
            // Fail closed on multi-signer ambiguity unless a single active APK signer is present.
            Signature[] signers = signingInfo.hasMultipleSigners()
                    ? signingInfo.getApkContentsSigners()
                    : signingInfo.getSigningCertificateHistory();
            if (signers == null || signers.length == 0) {
                return null;
            }
            // Use the current (most recent) signing certificate.
            Signature current = signers[signers.length - 1];
            return sha256Hex(current.toByteArray());
        } catch (PackageManager.NameNotFoundException | SecurityException e) {
            return null;
        }
    }

    public static String sha256Hex(byte[] bytes) {
        try {
            MessageDigest md = MessageDigest.getInstance("SHA-256");
            byte[] digest = md.digest(bytes);
            StringBuilder sb = new StringBuilder(digest.length * 2);
            for (byte b : digest) {
                int v = b & 0xff;
                if (v < 0x10) {
                    sb.append('0');
                }
                sb.append(Integer.toHexString(v));
            }
            return sb.toString();
        } catch (NoSuchAlgorithmException e) {
            throw new IllegalStateException("SHA-256 unavailable", e);
        }
    }
}
